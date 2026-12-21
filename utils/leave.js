// 请休假共享层（内测需求 L1/L2/L4/L5）：天数口径、额度计算、全员台账汇总、规则读取
// 被 pages/leave/leave、pages/leave/summary、pages/staff/staff 共用，避免各页各算一套。
const { cloud } = require('./cloud');

const LEAVE_TYPES = ['事假', '病假', '调休', '年假', '其他'];
// 时长类型：半天（0.5 天，当日） / 超半天（按起止日期含首尾，整天计）
const DURATION_TYPES = ['半天', '超半天'];
const PERIODS = ['上午', '下午'];
const OT_DAYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15'];

// 与 backend/seed.sql、云库 leave_rules 初始化的 3 条规则一致；读取失败时兜底
const DEFAULT_RULES = { comp_ratio: 1, annual_quota: 5, min_unit: 0.5 };
const RULE_META = [
    { key: 'comp_ratio', label: '加班折算补休比例', unit: '倍', desc: '已批准加班 1 天折算的补休天数' },
    { key: 'annual_quota', label: '年假基础额度', unit: '天/年', desc: '年度可休年假参考额度' },
    { key: 'min_unit', label: '最小请假单位', unit: '天', desc: '半天假按 0.5 天计' },
];

const STATUS_CLASS = {
    '待审批': 'badge-pending',
    '已批准': 'badge-done',
    '已驳回': 'badge-rejected',
};

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

// 天数显示：0.5 显示 0.5，整数不带小数
function fmtDays(n) {
    const v = round2(n);
    return v % 1 === 0 ? String(v) : v.toFixed(1);
}

// 起止日期换算天数（含首尾两天），非法区间返回 0
function diffDays(start, end) {
    if (!start || !end || end < start) {
        return 0;
    }
    return Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000) + 1;
}

function todayPlus(days) {
    const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
}

// 本次休假天数：半天固定 0.5；超半天按起止日期（同一天视为 1 天）
function calcLeaveDays(durationType, startDate, endDate) {
    if (durationType === '半天') {
        return 0.5;
    }
    return diffDays(startDate, endDate);
}

function rulesToMap(rows) {
    const map = Object.assign({}, DEFAULT_RULES);
    (Array.isArray(rows) ? rows : []).forEach(row => {
        if (Object.prototype.hasOwnProperty.call(map, row.rule_key)) {
            const v = Number(row.rule_value);
            if (!isNaN(v)) map[row.rule_key] = v;
        }
    });
    return map;
}

// 兼容两种输入：规则行数组（DB 行）或已转换的 map（页面 data 里缓存的规则）
function toRuleMap(rules) {
    if (Array.isArray(rules)) return rulesToMap(rules);
    if (rules && typeof rules === 'object') {
        const map = Object.assign({}, DEFAULT_RULES);
        Object.keys(map).forEach(k => {
            if (rules[k] !== undefined && rules[k] !== null && rules[k] !== '' && !isNaN(Number(rules[k]))) {
                map[k] = Number(rules[k]);
            }
        });
        return map;
    }
    return rulesToMap(null);
}

async function loadRules() {
    const res = await cloud.database
        .from('leave_rules')
        .select('id,rule_key,label,rule_value,unit,description,updated_at')
        .order('id', { ascending: true })
        .limit(20);
    const rows = (!res.error && Array.isArray(res.data)) ? res.data : [];
    return { rows: rows, map: rulesToMap(rows) };
}

// 休假/加班申请前置校验；返回空串表示通过
function validateLeave(input) {
    const durationType = input.durationType || '超半天';
    const startDate = input.startDate || '';
    const endDate = input.endDate || '';
    const leaveType = input.leaveType || '事假';
    const days = Number(input.days) || 0;
    if (!startDate || !endDate) return '请选择起止日期';
    if (endDate < startDate) return '结束日期不能早于开始日期';
    if (durationType === '半天') {
        if (startDate !== endDate) return '半天假限同一天，请把结束日期选为与开始日期相同';
        if (!input.startPeriod) return '请选择半天时段（上午 / 下午）';
    }
    if (days <= 0) return '请选择有效的休假日期';
    const minUnit = Number(input.minUnit) || 0.5;
    if (days < minUnit) return '最小请假单位为 ' + fmtDays(minUnit) + ' 天';
    if (leaveType === '调休') {
        const remain = Number(input.compDays) || 0;
        if (remain + 1e-9 < days) {
            return '调休额度不足：本次 ' + fmtDays(days) + ' 天，可用补休 ' + fmtDays(remain) + ' 天（仅审批通过的加班计入），请先登记加班并待审批通过';
        }
    }
    return '';
}

// 我的补休额度 = 本人已批准加班天数 × 折算比例 − 本人已批准调休天数
function computeCompDays(uid, leaves, overtimes, rules) {
    const map = toRuleMap(rules);
    const ratio = map.comp_ratio;
    let comp = 0;
    (overtimes || []).forEach(row => {
        if (row.owner_id === uid && row.status === '已批准') {
            comp += (Number(row.days) || 0) * ratio;
        }
    });
    (leaves || []).forEach(row => {
        if (row.owner_id === uid && row.leave_type === '调休' && row.status === '已批准') {
            comp -= Number(row.days) || 0;
        }
    });
    return round2(comp);
}

// 全员假期统计台账：按 姓名+小区 汇总
//   累计已休 = 已批准休假合计（含各类假）
//   累计补休 = 已批准加班 × 折算比例（仅审批通过的加班才算有效）
//   剩余天数 = 累计补休 − 已批准调休天数
function summarizeStaff(leaves, overtimes, rules) {
    const map = toRuleMap(rules);
    const ratio = map.comp_ratio;
    const table = {};
    function ensure(name, community) {
        const key = String(name || '未填写') + '|' + String(community || '');
        if (!table[key]) {
            table[key] = {
                key: key,
                name: String(name || '未填写'),
                community: community || '未填写',
                taken: 0,
                otApproved: 0,
                compDays: 0,
                compUsed: 0,
                remaining: 0,
                leaveCount: 0,
                leavePending: 0,
                otCount: 0,
                otPending: 0,
            };
        }
        return table[key];
    }
    (leaves || []).forEach(row => {
        const p = ensure(row.staff_name, row.community);
        p.leaveCount += 1;
        if (row.status === '待审批') p.leavePending += 1;
        if (row.status === '已批准') {
            const d = Number(row.days) || 0;
            p.taken += d;
            if (row.leave_type === '调休') p.compUsed += d;
        }
    });
    (overtimes || []).forEach(row => {
        const p = ensure(row.staff_name, row.community);
        p.otCount += 1;
        if (row.status === '待审批') p.otPending += 1;
        if (row.status === '已批准') {
            p.otApproved += Number(row.days) || 0;
        }
    });
    return Object.keys(table).map(k => {
        const p = table[k];
        p.taken = round2(p.taken);
        p.otApproved = round2(p.otApproved);
        p.compDays = round2(p.otApproved * ratio);
        p.compUsed = round2(p.compUsed);
        p.remaining = round2(p.compDays - p.compUsed);
        p.takenText = fmtDays(p.taken);
        p.compDaysText = fmtDays(p.compDays);
        p.compUsedText = fmtDays(p.compUsed);
        p.remainingText = fmtDays(p.remaining);
        p.pendingTotal = p.leavePending + p.otPending;
        p.remainingClass = p.remaining < 0 ? 'badge-rejected' : 'badge-done';
        return p;
    }).sort((a, b) => (b.remaining - a.remaining) || a.name.localeCompare(b.name, 'zh-CN'));
}

module.exports = {
    LEAVE_TYPES, DURATION_TYPES, PERIODS, OT_DAYS,
    DEFAULT_RULES, RULE_META, STATUS_CLASS,
    round2, fmtDays, diffDays, todayPlus, calcLeaveDays,
    rulesToMap, toRuleMap, loadRules, validateLeave, computeCompDays, summarizeStaff,
};
