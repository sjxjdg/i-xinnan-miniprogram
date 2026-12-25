// 内测需求「户籍人口信息管理」共享层：管理员门禁 + G1 角色权限、字典、脱敏、统计分组
// 仅内部管理端使用；所有表在云库/自建后端的 RLS 与 policies.js 中均限定「已通过」管理员，并按角色权限矩阵二次校验。
const { cloud } = require('./cloud');
const { restoreAuth, toMessage } = require('./auth');
const adminLib = require('./admin');
const permLib = require('./perm');

// 字典类型（与 backend/seed.sql 初始化的 9 类一致）
const DICT_TYPES = [
    '户口类型', '文化程度', '婚姻状况', '居民小组', '小区信息',
    '民族', '人口状态', '信息来源', '参保情况',
];

// 权限模块（与 staff_permissions 初始化的 10 个 module_key 一致；G1 增加 community=社区运营，G4 后台模块复用）
const MODULES = [
    { key: 'community', label: '社区运营' },
    { key: 'household', label: '户籍台账' },
    { key: 'population', label: '人口信息' },
    { key: 'migration', label: '迁入迁出' },
    { key: 'stats', label: '人口统计' },
    { key: 'dictionaries', label: '字典管理' },
    { key: 'leave', label: '请休假' },
    { key: 'party', label: '党建大屏' },
    { key: 'monitor', label: '监控预览' },
    { key: 'system', label: '系统管理' },
];

const MODULE_LABELS = {};
for (const m of MODULES) MODULE_LABELS[m.key] = m.label;

const AGE_BUCKETS = [
    { label: '0-17 岁', min: 0, max: 17 },
    { label: '18-35 岁', min: 18, max: 35 },
    { label: '36-59 岁', min: 36, max: 59 },
    { label: '60 岁及以上', min: 60, max: 200 },
];

// 内部管理端统一门禁：登录 + 已通过管理员 + 角色权限矩阵（G1）
// moduleKey 可省略（只校验管理员）；action: 'read'（默认）| 'write' | 'audit'
// 通过后 page._perm 为权限上下文，页面可用 gov.can(this._perm, '模块', '动作') 判断按钮显隐
async function guard(page, moduleKey, action) {
    const session = await restoreAuth(page);
    if (!session) {
        page.setData({ adminState: 'none', permState: 'checking' });
        return false;
    }
    page.setData({ adminState: 'checking', permState: 'checking' });
    const status = await adminLib.getMyAdminStatus(session);
    page.setData({ adminState: status });
    if (status !== 'approved') {
        page.setData({ permState: 'none' });
        return false;
    }
    const ctx = await permLib.loadPerms(session);
    page._perm = ctx;
    page.setData({ staffRole: ctx.role, staffRoleLabel: ctx.roleLabel, staffGroupId: ctx.groupId || 0 });
    const act = action || 'read';
    if (moduleKey && !permLib.can(ctx, moduleKey, act)) {
        page.setData({
            permState: 'denied',
            error: permLib.denyMessage(ctx, MODULE_LABELS[moduleKey] || moduleKey, act),
        });
        return false;
    }
    page.setData({ permState: 'ok' });
    return true;
}

// 页面内按钮/操作前校验（不通过时返回 false，可配合 wx.showToast 提示）
function can(ctx, moduleKey, action) {
    return permLib.can(ctx, moduleKey, action || 'read');
}

function denyText(ctx, moduleKey, action) {
    return permLib.denyMessage(ctx, MODULE_LABELS[moduleKey] || moduleKey, action || 'read');
}

// 读取某类字典项（active=true，按 sort_order）
async function loadDict(dictType) {
    const result = await cloud.database
        .from('dictionaries')
        .select('id,dict_type,dict_key,dict_label,sort_order,active')
        .eq('dict_type', dictType)
        .order('sort_order', { ascending: true })
        .limit(100);
    if (result.error) return [];
    const rows = Array.isArray(result.data) ? result.data : [];
    // MySQL TINYINT(1) 返回 1/0，PostgreSQL 返回 true/false，统一排除「明确未启用」的行
    return rows.filter(r => r.active !== false && r.active !== 0 && r.active !== '0');
}

// 身份证号脱敏：前 6 后 4
function maskIdCard(v) {
    const s = String(v == null ? '' : v);
    if (!s) return '';
    if (s.length < 10) return s[0] + '***';
    return s.slice(0, 6) + '********' + s.slice(-4);
}

function today() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function shortDate(iso) {
    return String(iso == null ? '' : iso).slice(0, 10);
}

// 按维度对人口行分组计数，返回 [{ label, count, percent }]，按 count 降序
function groupBy(rows, dimension) {
    const counter = {};
    for (const row of rows) {
        let label;
        if (dimension === '年龄段') {
            const age = Number(row.age) || ageFromBirth(row.birth_date);
            const bucket = AGE_BUCKETS.find(b => age >= b.min && age <= b.max);
            label = bucket ? bucket.label : '未知';
        } else {
            const key = {
                '居民小组': 'resident_group', '性别': 'gender', '小区': 'community',
                '民族': 'nation', '文化程度': 'education', '参保情况': 'insurance',
                '人口状态': 'population_status', '信息来源': 'info_source',
            }[dimension] || 'community';
            label = String(row[key] || '').trim() || '未填写';
        }
        counter[label] = (counter[label] || 0) + 1;
    }
    const total = rows.length || 1;
    return Object.keys(counter)
        .map(label => ({ label, count: counter[label], percent: Math.round(counter[label] * 100 / total) }))
        .sort((a, b) => b.count - a.count);
}

function ageFromBirth(birth) {
    if (!birth) return -1;
    const d = new Date(birth);
    if (isNaN(d.getTime())) return -1;
    const now = new Date();
    let age = now.getFullYear() - d.getFullYear();
    if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) age--;
    return age;
}

// 统一错误文案
function errorMessage(error, fallback) {
    return toMessage(error, fallback || '操作失败，请稍后重试');
}

module.exports = {
    DICT_TYPES, MODULES, MODULE_LABELS, AGE_BUCKETS,
    guard, can, denyText, loadDict, maskIdCard, today, shortDate, groupBy, errorMessage,
};
