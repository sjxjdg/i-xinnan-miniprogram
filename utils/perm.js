// G1 角色与权限体系（小程序端）：读取当前管理员账号的角色、分组与「角色 × 模块」权限矩阵
// 服务端为准：自建后端 policies.js module 校验 + 云库 RLS staff_can()；这里用于界面入口/按钮的显隐与提交前校验。
const { cloud } = require('./cloud');

const ROLE_FALLBACK = {
    leader: { label: '班子领导' },
    clerk: { label: '办事员' },
    sysadmin: { label: '系统管理员' },
    secretary: { label: '书记' },
};

// 角色标识归一：兼容历史数据把中文角色名（如「办事员」）写进 admins.role 的情况
function normalizeRoleKey(role, roles) {
    const raw = String(role == null ? '' : role).trim();
    const list = Array.isArray(roles) ? roles : [];
    if (list.some(r => r.role_key === raw)) return raw;
    const byLabel = list.find(r => r.label === raw);
    if (byLabel) return byLabel.role_key;
    if (ROLE_FALLBACK[raw]) return raw;
    for (const k of Object.keys(ROLE_FALLBACK)) {
        if (ROLE_FALLBACK[k].label === raw) return k;
    }
    return 'clerk';
}

const cache = { key: '', val: null };

function clearPermCache() {
    cache.key = '';
    cache.val = null;
}

// 加载当前登录管理员的角色权限；未登录/非管理员返回 isAdmin:false
async function loadPerms(session, force) {
    const uid = String((session && session.user && session.user.id) || '');
    if (!uid) {
        return { isAdmin: false, role: '', roleLabel: '', groupId: null, perms: {}, modules: [] };
    }
    if (!force && cache.key === uid && cache.val) return cache.val;

    const adminRes = await cloud.database
        .from('admins')
        .select('role,group_id,status')
        .eq('user_id', uid)
        .limit(1);
    const adminRows = (!adminRes.error && Array.isArray(adminRes.data)) ? adminRes.data : [];
    if (adminRows.length === 0) {
        const none = { isAdmin: false, role: '', roleLabel: '', groupId: null, perms: {}, modules: [] };
        cache.key = uid;
        cache.val = none;
        return none;
    }

    const roleRes = await cloud.database
        .from('staff_roles')
        .select('role_key,label,active')
        .limit(50);
    const roles = (!roleRes.error && Array.isArray(roleRes.data)) ? roleRes.data : [];
    const role = normalizeRoleKey(adminRows[0].role, roles);
    const roleRow = roles.find(r => r.role_key === role);

    const permRes = await cloud.database
        .from('staff_permissions')
        .select('role_key,module_key,can_read,can_write,can_audit')
        .eq('role_key', role)
        .limit(50);
    const rows = (!permRes.error && Array.isArray(permRes.data)) ? permRes.data : [];
    const perms = {};
    // MySQL TINYINT(1) 经 mysql2 返回数字 1/0，PostgreSQL 返回 true/false，此处统一兼容
    const flag = (v) => v === true || v === 1 || v === '1';
    for (const row of rows) {
        perms[row.module_key] = {
            read: flag(row.can_read),
            write: flag(row.can_write),
            audit: flag(row.can_audit),
        };
    }
    const val = {
        isAdmin: true,
        role,
        roleLabel: (roleRow && roleRow.label) || (ROLE_FALLBACK[role] && ROLE_FALLBACK[role].label) || role,
        groupId: adminRows[0].group_id || null,
        perms,
        modules: Object.keys(perms),
    };
    cache.key = uid;
    cache.val = val;
    return val;
}

// action: 'read' | 'write' | 'audit'
function can(ctx, moduleKey, action) {
    if (!ctx || !ctx.isAdmin) return false;
    const p = ctx.perms && ctx.perms[moduleKey];
    if (!p) return false;
    if (action === 'write') return p.write === true;
    if (action === 'audit') return p.audit === true;
    return p.read === true;
}

const ACTION_LABEL = { read: '查看', write: '编辑', audit: '审批' };

// 统一的无权限文案：ctx 可为 loadPerms 结果，也可直接传角色名
function denyMessage(ctx, moduleLabel, action) {
    const role = (ctx && ctx.roleLabel) || ctx || '当前角色';
    return '当前角色「' + role + '」无「' + (moduleLabel || '该模块') + '」的' + (ACTION_LABEL[action] || '查看') + '权限，请联系系统管理员在「系统管理 → 权限矩阵」中调整';
}

module.exports = {
    ROLE_FALLBACK, loadPerms, clearPermCache, normalizeRoleKey, can, denyMessage,
};
