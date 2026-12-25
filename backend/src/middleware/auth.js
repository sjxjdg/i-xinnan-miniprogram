// 鉴权中间件：解析 Bearer AccessToken -> req.user；加载管理员标记与角色权限矩阵
// -> req.isAdmin / req.staffRole / req.staffPerms（G1 角色与权限体系）
const db = require('../../db');
const { verifyAccess } = require('../tokens');
const { HttpError } = require('../errors');

function extractToken(req) {
    const h = req.headers.authorization || '';
    if (h.indexOf('Bearer ') === 0) return h.slice(7).trim();
    return '';
}

function parseUser(req, required) {
    const token = extractToken(req);
    if (!token) {
        if (required) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
        req.user = null;
        return;
    }
    try {
        const payload = verifyAccess(token);
        req.user = { id: String(payload.sub), email: payload.email || null };
    } catch (e) {
        if (required) throw new HttpError(401, 'TOKEN_INVALID', '登录已过期，请重新登录');
        req.user = null;
    }
}

// 必须登录
function requireAuth(req, res, next) {
    try {
        parseUser(req, true);
        next();
    } catch (e) {
        next(e);
    }
}

// 可选登录（公开读表匿名可访问，但登录用户能拿到自己的行与不脱敏数据）
function optionalAuth(req, res, next) {
    try {
        parseUser(req, false);
        next();
    } catch (e) {
        next(e);
    }
}

// 管理员 / 角色权限缓存（30 秒）：G1 权限矩阵变更后最多 30 秒生效
const staffCache = new Map();
async function loadStaff(uid) {
    const key = String(uid);
    const hit = staffCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.val;
    const adminRes = await db.query(
        "SELECT role FROM admins WHERE user_id = ? AND status = '已通过' LIMIT 1",
        [key]
    );
    const isAdmin = adminRes.rows.length > 0;
    const role = isAdmin ? String(adminRes.rows[0].role || 'clerk') : '';
    const perms = {};
    if (isAdmin) {
        const permRes = await db.query(
            'SELECT module_key, can_read, can_write, can_audit FROM staff_permissions WHERE role_key = ?',
            [role]
        );
        // MySQL TINYINT(1) 返回 0/1，PG 返回 true/false，统一兼容
        const flag = (v) => v === true || v === 1 || v === '1';
        for (const row of permRes.rows) {
            perms[row.module_key] = {
                read: flag(row.can_read),
                write: flag(row.can_write),
                audit: flag(row.can_audit),
            };
        }
    }
    const val = { isAdmin, role, perms };
    staffCache.set(key, { val, exp: Date.now() + 30 * 1000 });
    return val;
}

async function checkAdmin(uid) {
    const staff = await loadStaff(uid);
    return staff.isAdmin;
}

function invalidateAdminCache(uid) {
    if (uid) staffCache.delete(String(uid)); else staffCache.clear();
}

// 需挂在 requireAuth / optionalAuth 之后；未登录时不查库
async function attachAdmin(req, res, next) {
    try {
        if (req.user) {
            const staff = await loadStaff(req.user.id);
            req.isAdmin = staff.isAdmin;
            req.staffRole = staff.role;
            req.staffPerms = staff.perms;
        } else {
            req.isAdmin = false;
            req.staffRole = '';
            req.staffPerms = {};
        }
        next();
    } catch (e) {
        next(e);
    }
}

// G1：判断当前请求角色是否具备某模块权限（kind: read | write | audit）
function hasPerm(req, moduleKey, kind) {
    if (!req || !req.isAdmin) return false;
    const p = req.staffPerms && req.staffPerms[moduleKey];
    if (!p) return false;
    if (kind === 'audit') return p.audit === true;
    if (kind === 'write') return p.write === true;
    return p.read === true;
}

module.exports = {
    requireAuth, optionalAuth, attachAdmin, checkAdmin, invalidateAdminCache,
    extractToken, hasPerm, loadStaff,
};
