// 通用数据网关：替代云库的 cloud.database().from()，协议与小程序兼容层一一对应
// 所有写操作：先按策略判定 → 强制归属本人 → 踢掉受保护字段 → 再执行（全部参数化 SQL）
const express = require('express');
const db = require('../../db');
const { optionalAuth, attachAdmin, hasPerm } = require('../middleware/auth');
const { getPolicy, getColumns, applyMask } = require('../policies');
const q = require('../query');
const { HttpError, asyncRoute } = require('../errors');

const router = express.Router();
// 所有 /api/db 路由都走：可选登录 + 管理员判定（结果挂到 req.user / req.isAdmin）
router.use(optionalAuth, attachAdmin);

function tableOf(req) {
    const table = String(req.params.table || '');
    const policy = getPolicy(table);
    if (!policy) throw new HttpError(404, 'TABLE_NOT_FOUND', '数据表不存在: ' + table);
    return { table, policy };
}

function requireUser(req) {
    if (!req.user) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
    return req.user;
}

function normalizeFilters(value) {
    if (value == null) return [];
    if (!Array.isArray(value)) throw new HttpError(400, 'BAD_FILTER', 'filters 必须是数组');
    return value;
}

function normalizeReturning(table, value) {
    if (value == null || value === '') return null;
    return q.parseColumns(table, value);
}

// MySQL 8.0 不支持 RETURNING：写操作执行后按主键二次查询，保持与云库/PG 版相同的返回契约
async function readBack(table, pk, ids, cols, req, isAdmin, mask) {
    if (!ids || ids.length === 0) return [];
    const sel = q.buildSelectByPk(table, pk, ids, cols);
    const r = await db.query(sel.sql, sel.params);
    return mask ? r.rows.map(x => applyMask(table, x, req.user, isAdmin)) : r.rows;
}

// G1：按 policies.module 声明校验角色权限矩阵（未声明 module 的表沿用原有策略）
function checkModulePerm(req, policy, action) {
    const need = policy.module && policy.module[action];
    if (!need) return;
    const parts = String(need).split(':');
    const mod = parts[0];
    const kind = parts[1] || (action === 'read' ? 'read' : 'write');
    if (!req.isAdmin) throw new HttpError(403, 'FORBIDDEN', '仅内部工作人员可操作');
    if (!hasPerm(req, mod, kind)) {
        const label = { read: '查看', write: '编辑', audit: '审批' }[kind] || kind;
        throw new HttpError(403, 'NO_PERMISSION', '当前角色缺少「' + mod + '」模块的' + label + '权限');
    }
}

/* ---------------- 查询 ---------------- */
router.post('/:table/select', asyncRoute(async (req, res) => {
    const { table, policy } = tableOf(req);
    const body = req.body || {};
    const isAdmin = !!req.isAdmin;
    const read = policy.read;

    if (read === 'admin') {
        if (!isAdmin) throw new HttpError(403, 'FORBIDDEN', '仅管理员可访问');
    } else if (read !== 'public') {
        requireUser(req);
    }
    checkModulePerm(req, policy, 'read');

    const filters = normalizeFilters(body.filters).slice();
    const orders = Array.isArray(body.orders) ? body.orders : [];

    // 行级约束（客户端传来的 filters 只会被 AND 叠加，无法绕过）
    if ((read === 'own' || read === 'own_or_admin') && !isAdmin) {
        filters.push({ column: policy.owner, op: 'eq', value: req.user.id });
    }
    if (read === 'notifications' && !isAdmin) {
        filters.push({
            or: [
                { column: 'recipient', op: 'eq', value: 'all' },
                { column: 'recipient', op: 'eq', value: req.user.id },
            ],
        });
    }
    // 投诉可见性：普通用户只能看到「工作人员发布的公示投诉」和「自己提交的投诉」；管理员看全部
    if (read === 'complaint_visibility' && !isAdmin) {
        filters.push({
            or: [
                { column: 'is_public', op: 'eq', value: true },
                { column: policy.owner, op: 'eq', value: req.user.id },
            ],
        });
    }
    // G2 审批引擎可见性：有请休假读权限的管理员看全部实例；其他人只看自己发起的
    if (read === 'approval_instances' && !(isAdmin && hasPerm(req, 'leave', 'read'))) {
        filters.push({ column: 'applicant_id', op: 'eq', value: req.user.id });
    }
    // 审批任务：有请休假读权限的管理员看全部；否则只看「指派给本角色」或「本人已处理」的任务
    if (read === 'approval_tasks' && !(isAdmin && hasPerm(req, 'leave', 'read'))) {
        filters.push({
            or: [
                { column: 'approver_role', op: 'eq', value: req.staffRole || '-' },
                { column: 'approver_id', op: 'eq', value: req.user.id },
            ],
        });
    }

    const built = q.buildSelect(table, {
        columns: body.columns || '*',
        filters: filters,
        orders: orders,
        limit: body.limit,
    });
    const result = await db.query(built.sql, built.params);
    const rows = result.rows.map(r => applyMask(table, r, req.user, isAdmin));
    res.json({ data: rows, error: null });
}));

/* ---------------- 新增 ---------------- */
router.post('/:table/insert', asyncRoute(async (req, res) => {
    const { table, policy } = tableOf(req);
    if (policy.insert === 'none') throw new HttpError(403, 'FORBIDDEN', '该表不允许新增');
    const user = requireUser(req);
    const isAdmin = !!req.isAdmin;
    if (policy.insert === 'admin' && !isAdmin) {
        throw new HttpError(403, 'FORBIDDEN', '仅管理员可新增');
    }
    checkModulePerm(req, policy, 'insert');
    const body = req.body || {};
    const raw = body.rows;
    const rowsIn = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [raw] : null);
    if (!rowsIn || rowsIn.length === 0) throw new HttpError(400, 'BAD_BODY', 'insert 数据为空');
    if (rowsIn.length > 200) throw new HttpError(400, 'BAD_BODY', '单次最多插入 200 行');

    const cols = getColumns(table);
    const prepared = rowsIn.map(input => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
            throw new HttpError(400, 'BAD_BODY', 'insert 的每一行必须是对象');
        }
        const row = {};
        for (const k of Object.keys(input)) {
            if (cols.indexOf(k) < 0) throw new HttpError(400, 'BAD_COLUMN', '非法字段: ' + k);
            if (input[k] !== undefined) row[k] = input[k];
        }
        // 归属列强制为当前登录用户，忽略客户端伪造值（开放给登录用户的表与管理员专属内部表都适用）
        if (policy.owner && (policy.insert === 'auth' || policy.insert === 'admin')) {
            row[policy.owner] = user.id;
        }
        // 强制剔除提权字段（如自助申请管理员时自填 role / group_id）
        if (policy.insertClear) {
            for (const k of policy.insertClear) delete row[k];
        }
        // 强制默认值：防止伪造审核状态 / 核销状态 / 时间戳
        if (policy.insertDefaults) {
            for (const k of Object.keys(policy.insertDefaults)) {
                row[k] = policy.insertDefaults[k];
            }
        }
        // 投诉公示标记按提交人身份由服务端决定：工作人员提交=公示，其他用户=仅本人及工作人员可见
        if (policy.publicByAdmin) {
            row.is_public = isAdmin;
        }
        // 枚举白名单：不在允许列表里的值回落到默认值
        if (policy.insertAllowed) {
            for (const k of Object.keys(policy.insertAllowed)) {
                if (policy.insertAllowed[k].indexOf(row[k]) < 0) {
                    row[k] = policy.insertDefaults && k in policy.insertDefaults
                        ? policy.insertDefaults[k]
                        : policy.insertAllowed[k][0];
                }
            }
        }
        return row;
    });

    const built = q.buildInsert(table, prepared);
    const returning = normalizeReturning(table, body.returning);
    const result = await db.query(built.sql, built.params);
    const pk = policy.pk || 'id';
    let ids;
    if (pk === 'id' && result.insertId) {
        const n = result.affectedRows || prepared.length;
        ids = Array.from({ length: n }, (_, i) => Number(result.insertId) + i);
    } else {
        ids = prepared.map(r => r[pk]).filter(v => v !== undefined && v !== null);
    }
    res.json({ data: await readBack(table, pk, ids, returning, req, isAdmin, false), error: null });
}));

/* ---------------- 更新 ---------------- */
function canUpdateTransfer(row, uid, patch) {
    if (row.from_owner === uid) return true;
    // 领取他人转赠：仅限「待领取」且只能改成「已领取 + 归属本人」
    if (row.status !== '待领取') return false;
    const allowedKeys = ['status', 'to_owner', 'claimed_at'];
    const keys = Object.keys(patch);
    if (!keys.every(k => allowedKeys.indexOf(k) >= 0)) return false;
    return patch.status === '已领取' && String(patch.to_owner) === String(uid);
}

router.post('/:table/update', asyncRoute(async (req, res) => {
    const { table, policy } = tableOf(req);
    if (policy.update === 'none') throw new HttpError(403, 'FORBIDDEN', '该表不允许更新');
    const user = requireUser(req);
    const isAdmin = !!req.isAdmin;
    if (policy.update === 'admin' && !isAdmin) {
        throw new HttpError(403, 'FORBIDDEN', '仅管理员可修改');
    }
    checkModulePerm(req, policy, 'update');
    const body = req.body || {};
    const patch = body.patch;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new HttpError(400, 'BAD_BODY', 'patch 必须是对象');
    }
    const cols = getColumns(table);
    const patchKeys = Object.keys(patch);
    if (patchKeys.length === 0) throw new HttpError(400, 'EMPTY_PATCH', '没有可更新的字段');
    for (const k of patchKeys) {
        if (cols.indexOf(k) < 0) throw new HttpError(400, 'BAD_COLUMN', '非法字段: ' + k);
    }
    const filters = normalizeFilters(body.filters);
    if (filters.length === 0) {
        throw new HttpError(400, 'FILTER_REQUIRED', 'update 必须带过滤条件');
    }

    // 预检：先按 filters 取出可能命中的行，再逐行判定权限
    const sel = q.buildSelect(table, { columns: '*', filters: filters, orders: [], limit: 2000 });
    const found = await db.query(sel.sql, sel.params);
    const rows = found.rows;
    if (rows.length === 0) {
        return res.json({ data: [], error: null });
    }
    if (rows.length >= 2000) {
        throw new HttpError(400, 'TOO_MANY_ROWS', '匹配记录过多，请缩小过滤条件');
    }

    let allowedRows;
    if (policy.update === 'own_or_admin') {
        allowedRows = isAdmin ? rows : rows.filter(r => r[policy.owner] === user.id);
    } else if (policy.update === 'transfers') {
        allowedRows = isAdmin ? rows : rows.filter(r => canUpdateTransfer(r, user.id, patch));
    } else if (policy.update === 'approval_instances_update') {
        // 审批人（leave 审批权限）可推进/驳回全部实例；申请人仅可撤回自己的实例
        const auditor = isAdmin && hasPerm(req, 'leave', 'audit');
        allowedRows = auditor ? rows : rows.filter(r => r.applicant_id === user.id);
    } else if (policy.update === 'approval_tasks_update') {
        // 审批任务只能由具备请休假审批权限的角色更新（已在 checkModulePerm 校验）
        allowedRows = rows;
    } else {
        // 'admin'（已在上面校验过 isAdmin）
        allowedRows = rows;
    }
    if (allowedRows.length === 0) {
        throw new HttpError(403, 'FORBIDDEN', '无权修改该记录');
    }

    // 受保护字段：非管理员即便改自己的行也不能改（如审核状态）
    let cleanPatch = Object.assign({}, patch);
    if (!isAdmin && policy.protectedCols) {
        for (const c of policy.protectedCols) delete cleanPatch[c];
    }
    // 审批实例：非审批人（仅是申请人本人）只能把自己未完成的实例标记为「已撤回」
    if (policy.update === 'approval_instances_update' && !(isAdmin && hasPerm(req, 'leave', 'audit'))) {
        const keys = Object.keys(cleanPatch);
        const onlyWithdraw = keys.length === 1 && keys[0] === 'status' && cleanPatch.status === '已撤回';
        if (!onlyWithdraw) throw new HttpError(403, 'FORBIDDEN', '仅审批人可推进审批，申请人只能撤回');
    }
    if (Object.keys(cleanPatch).length === 0) {
        throw new HttpError(403, 'FORBIDDEN', '这些字段不允许自行修改');
    }

    const pk = policy.pk || 'id';
    const ids = allowedRows.map(r => r[pk]);
    const built = q.buildUpdateByPk(table, pk, ids, cleanPatch);
    const returning = normalizeReturning(table, body.returning);
    await db.query(built.sql, built.params);
    const out = await readBack(table, pk, ids, returning, req, isAdmin, true);
    res.json({ data: out, error: null });
}));

/* ---------------- 删除 ---------------- */
router.post('/:table/delete', asyncRoute(async (req, res) => {
    const { table, policy } = tableOf(req);
    if (policy.delete === 'none') throw new HttpError(403, 'FORBIDDEN', '该表不允许删除');
    const user = requireUser(req);
    const isAdmin = !!req.isAdmin;
    if (policy.delete === 'admin' && !isAdmin) {
        throw new HttpError(403, 'FORBIDDEN', '仅管理员可删除');
    }
    checkModulePerm(req, policy, 'delete');
    const body = req.body || {};
    const filters = normalizeFilters(body.filters);
    if (filters.length === 0) {
        throw new HttpError(400, 'FILTER_REQUIRED', 'delete 必须带过滤条件');
    }
    const sel = q.buildSelect(table, { columns: '*', filters: filters, orders: [], limit: 2000 });
    const found = await db.query(sel.sql, sel.params);
    const rows = found.rows;
    if (rows.length === 0) {
        return res.json({ data: [], error: null });
    }
    if (rows.length >= 2000) {
        throw new HttpError(400, 'TOO_MANY_ROWS', '匹配记录过多，请缩小过滤条件');
    }
    const allowedRows = policy.delete === 'admin' || isAdmin
        ? rows
        : rows.filter(r => r[policy.owner] === user.id);
    if (allowedRows.length === 0) {
        throw new HttpError(403, 'FORBIDDEN', '无权删除该记录');
    }
    const pk = policy.pk || 'id';
    const ids = allowedRows.map(r => r[pk]);
    const built = q.buildDeleteByPk(table, pk, ids);
    const returning = normalizeReturning(table, body.returning);
    await db.query(built.sql, built.params);
    // 删除后无法回读，用预检行按 returning 列裁剪返回
    const out = rows.map(r => {
        if (!returning) return r;
        const o = {};
        for (const c of returning) o[c] = r[c];
        return o;
    });
    res.json({ data: out, error: null });
}));

module.exports = router;
