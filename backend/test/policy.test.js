// 校验 policies.js 的列清单与 schema.sql 1:1 对齐，策略字段完整
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { COLUMNS, POLICIES } = require('../src/policies');

function parseSchema() {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
    // 注意：schema.sql 为 CRLF 行尾，JS 正则的 . 不匹配 \r，故用 /--.*/ 而非 /--.*$/
    const body = raw.split('\n').map(l => l.replace(/--.*/, '')).join('\n');
    const out = {};
    const re = /CREATE\s+TABLE\s+(?:public\.)?(\w+)\s*\((.*?)\);/gs;
    let m;
    while ((m = re.exec(body))) {
        const cols = [];
        // 表级约束行内部含逗号，切分前整行剔除（CHECK / UNIQUE / PRIMARY KEY ...）
        const block = m[2].replace(/^\s*(CONSTRAINT|CHECK|UNIQUE|PRIMARY\s+KEY|FOREIGN\s+KEY)\b.*$/gm, '');
        // 列定义里的 numeric(4,1) 等类型带括号逗号，需按顶层逗号切分
        const parts = [];
        let buf = '', depth = 0;
        for (const ch of block) {
            if (ch === '(') depth++;
            if (ch === ')') depth--;
            if (ch === ',' && depth === 0) { parts.push(buf); buf = ''; } else buf += ch;
        }
        parts.push(buf);
        for (const line of parts) {
            const t = line.trim();
            if (!t) continue;
            const word = t.split(/\s+/)[0];
            if (['CONSTRAINT', 'CHECK', 'UNIQUE', 'PRIMARY', 'FOREIGN'].includes(word.toUpperCase())) continue;
            cols.push(word);
        }
        out[m[1]] = cols;
    }
    return out;
}

module.exports = async function () {
    const schema = parseSchema();
    const schemaTables = Object.keys(schema).filter(t => COLUMNS[t]);
    // 26 张云库业务表 + 9 张内测需求/请休假表 + 4 张 G2 审批引擎表 + 4 张 A 档补缺表（2026-12-18）
    assert.strictEqual(schemaTables.length, 43, '对外业务表应为 43 张');
    assert.strictEqual(Object.keys(COLUMNS).length, 43, 'COLUMNS 应为 43 张表');

    for (const t of Object.keys(COLUMNS)) {
        assert.ok(schema[t], 'schema.sql 缺少表 ' + t);
        assert.deepStrictEqual(COLUMNS[t], schema[t], '表 ' + t + ' 列清单与 schema.sql 不一致');
        const p = POLICIES[t];
        assert.ok(p, '表 ' + t + ' 缺少权限策略');
        for (const k of ['read', 'insert', 'update', 'delete']) {
            assert.ok(p[k], '表 ' + t + ' 缺少策略字段 ' + k);
        }
        const needOwner = ['own', 'own_or_admin', 'notifications'].includes(p.read) || ['own', 'own_or_admin', 'transfers'].includes(p.update) || p.delete === 'own_or_admin';
        if (needOwner && p.read !== 'notifications') {
            assert.ok(p.owner, '表 ' + t + ' 涉及行级归属但未定义 owner 列');
            assert.ok(COLUMNS[t].includes(p.owner), '表 ' + t + ' 的 owner 列不在字段清单中');
        }
        if (p.protectedCols) {
            for (const c of p.protectedCols) assert.ok(COLUMNS[t].includes(c), t + ' protectedCols 含未知列 ' + c);
        }
        if (p.insertDefaults) {
            for (const c of Object.keys(p.insertDefaults)) assert.ok(COLUMNS[t].includes(c), t + ' insertDefaults 含未知列 ' + c);
        }
        if (p.mask) {
            for (const c of p.mask) assert.ok(COLUMNS[t].includes(c), t + ' mask 含未知列 ' + c);
        }
    }

    // 内部表绝不能出现在白名单（防误开放）
    for (const internal of ['app_users', 'auth_sessions', 'email_otps', 'storage_objects', 'admin_audit_log']) {
        assert.ok(!COLUMNS[internal], internal + ' 不应出现在对外白名单');
        assert.ok(!POLICIES[internal], internal + ' 不应出现在对外策略表');
    }

    // 关键安全断言：敏感表的写操作必须收紧到管理员
    assert.strictEqual(POLICIES.residents.insertDefaults.status, '待审核');
    assert.strictEqual(POLICIES.admins.insertDefaults.status, '待审核');
    assert.strictEqual(POLICIES.merchants.insertDefaults.status, '待审核');
    assert.strictEqual(POLICIES.parking_cards.insertDefaults.status, '待审核');
    assert.strictEqual(POLICIES.leave_requests.insertDefaults.status, '待审批');
    assert.strictEqual(POLICIES.overtimes.insertDefaults.status, '待审批');
    assert.strictEqual(POLICIES.complaints.update, 'admin');
    assert.strictEqual(POLICIES.complaints.read, 'complaint_visibility');
    assert.strictEqual(POLICIES.complaints.publicByAdmin, true);
    assert.strictEqual(POLICIES.complaints.insertDefaults.is_public, false);
    assert.strictEqual(POLICIES.redemptions.update, 'admin');
    assert.strictEqual(POLICIES.points_records.update, 'none');
    assert.strictEqual(POLICIES.points_records.delete, 'none');

    // 内测需求：户籍/人口/迁入迁出/角色配置仅管理员可读写，敏感列必须脱敏
    const internalTables = ['dictionaries', 'staff_roles', 'admin_groups', 'staff_permissions',
        'household_ledger', 'population', 'migration_records', 'data_io_logs', 'leave_rules',
        'insurance_records', 'party_highlights', 'party_rosters', 'party_learning'];
    for (const t of internalTables) {
        const p = POLICIES[t];
        assert.strictEqual(p.read, 'admin', t + ' 不应公开可读');
        for (const k of ['insert', 'update', 'delete']) {
            assert.strictEqual(p[k], 'admin', t + ' 的 ' + k + ' 应仅管理员');
        }
    }
    assert.ok(POLICIES.population.mask.includes('id_card'), 'population.id_card 必须脱敏');
    assert.ok(POLICIES.migration_records.mask.includes('id_card'), 'migration_records.id_card 必须脱敏');

    // G1 角色权限矩阵：内部表按模块二次校验；模块名必须是权限矩阵合法模块，权限取值合法
    const VALID_MODULES = ['household', 'population', 'migration', 'stats', 'dictionaries', 'system', 'leave', 'party', 'monitor', 'community'];
    const VALID_KINDS = ['read', 'write', 'audit'];
    for (const t of Object.keys(POLICIES)) {
        const m = POLICIES[t].module;
        if (!m) continue;
        for (const action of Object.keys(m)) {
            const parts = String(m[action]).split(':');
            assert.ok(VALID_MODULES.includes(parts[0]), t + ' module.' + action + ' 模块非法: ' + m[action]);
            if (parts[1]) assert.ok(VALID_KINDS.includes(parts[1]), t + ' module.' + action + ' 权限类型非法: ' + parts[1]);
        }
    }
    assert.strictEqual(POLICIES.household_ledger.module.read, 'household');
    assert.strictEqual(POLICIES.admins.module.update, 'system', '改管理员/角色必须 system 权限');
    assert.strictEqual(POLICIES.staff_permissions.module.update, 'system');
    assert.deepStrictEqual(POLICIES.admins.insertClear, ['role', 'group_id'], '自助申请管理员不得自填角色');
    assert.strictEqual(POLICIES.leave_requests.module.update, 'leave:audit', '休假审批必须 leave:audit');
    assert.strictEqual(POLICIES.overtimes.module.update, 'leave:audit');

    // G2 审批引擎：实例归属申请人、默认审批中；任务更新需审批权限
    assert.strictEqual(POLICIES.approval_instances.read, 'approval_instances');
    assert.strictEqual(POLICIES.approval_instances.owner, 'applicant_id');
    assert.strictEqual(POLICIES.approval_instances.insertDefaults.status, '审批中');
    assert.strictEqual(POLICIES.approval_instances.delete, 'none');
    assert.strictEqual(POLICIES.approval_tasks.read, 'approval_tasks');
    assert.strictEqual(POLICIES.approval_tasks.module.update, 'leave:audit');
    assert.strictEqual(POLICIES.approval_tasks.delete, 'none');
    assert.strictEqual(POLICIES.approval_steps.module.update, 'system');
};
