// 全员假期统计台账（内测需求 L5）：累计已休 / 累计补休 / 剩余天数 + 额度规则配置
const { cloud } = require('../../utils/cloud');
const gov = require('../../utils/gov');
const leaveLib = require('../../utils/leave');

Page({
    data: {
        authState: 'checking',
        adminState: 'checking',
        loading: false,
        error: '',
        search: '',
        allRows: [],
        rows: [],
        totals: { people: 0, taken: '0', compDays: '0', compUsed: '0', remaining: '0', pending: 0 },
        rules: [],
        savingKey: '',
        ruleError: '',
        canEditRules: false,
    },

    onShow() {
        // G1：查看需 leave 读权限；修改额度规则需 system 写权限（与 RLS / 后端 policies 对齐）
        gov.guard(this, 'leave', 'read').then(ok => {
            if (!ok) return;
            this.setData({ canEditRules: gov.can(this._perm, 'system', 'write') });
            this.loadAll();
        });
    },

    onSignedIn() { getApp().resetSession(); this.onShow(); },

    async loadAll() {
        this.setData({ loading: true, error: '' });
        const [leaveRes, otRes, rulesObj] = await Promise.all([
            cloud.database
                .from('leave_requests')
                .select('id,owner_id,staff_name,leave_type,community,start_date,end_date,days,duration_type,status,created_at')
                .order('created_at', { ascending: false })
                .limit(1000),
            cloud.database
                .from('overtimes')
                .select('id,owner_id,staff_name,community,ot_date,days,status,created_at')
                .order('created_at', { ascending: false })
                .limit(1000),
            leaveLib.loadRules(),
        ]);
        if (leaveRes.error || otRes.error) {
            this.setData({ loading: false, error: gov.errorMessage(leaveRes.error || otRes.error, '假期台账加载失败') });
            return;
        }
        const leaveRows = Array.isArray(leaveRes.data) ? leaveRes.data : [];
        const otRows = Array.isArray(otRes.data) ? otRes.data : [];
        const rulesMap = rulesObj.map;
        const rows = leaveLib.summarizeStaff(leaveRows, otRows, rulesMap);
        const totals = {
            people: rows.length,
            taken: leaveLib.fmtDays(rows.reduce((s, r) => s + r.taken, 0)),
            compDays: leaveLib.fmtDays(rows.reduce((s, r) => s + r.compDays, 0)),
            compUsed: leaveLib.fmtDays(rows.reduce((s, r) => s + r.compUsed, 0)),
            remaining: leaveLib.fmtDays(rows.reduce((s, r) => s + r.remaining, 0)),
            pending: rows.reduce((s, r) => s + r.leavePending + r.otPending, 0),
        };
        // 规则行（按 RULE_META 顺序展示，缺项用默认值补齐）
        const rules = leaveLib.RULE_META.map(meta => {
            const row = (rulesObj.rows || []).find(x => x.rule_key === meta.key);
            return {
                id: row ? row.id : null,
                key: meta.key,
                label: meta.label,
                desc: meta.desc,
                unit: meta.unit,
                value: String(rulesMap[meta.key] != null ? rulesMap[meta.key] : leaveLib.DEFAULT_RULES[meta.key]),
            };
        });
        this.setData({ loading: false, allRows: rows, rules, totals });
        this.applyFilter();
    },

    // 差额/补足：全员台账与规则以「已批准」口径为准
    applyFilter() {
        const kw = (this.data.search || '').trim();
        const all = this.data.allRows || [];
        this.setData({
            rows: kw === '' ? all : all.filter(r => r.name.indexOf(kw) >= 0 || r.community.indexOf(kw) >= 0),
        });
    },

    onSearchInput(event) {
        this.setData({ search: event.detail.value });
        this.applyFilter();
    },

    onRuleInput(event) {
        const index = Number(event.currentTarget.dataset.index);
        this.setData({ ['rules[' + index + '].value']: event.detail.value, ruleError: '' });
    },

    async saveRule(event) {
        if (!this.data.canEditRules) {
            this.setData({ ruleError: gov.denyText(this._perm, 'system', 'write') || '仅系统管理员可修改额度规则' });
            return;
        }
        const index = Number(event.currentTarget.dataset.index);
        const rule = this.data.rules[index];
        if (!rule) return;
        const v = Number(rule.value);
        if (rule.value === '' || isNaN(v) || v < 0) {
            this.setData({ ruleError: rule.label + ' 需要填写不小于 0 的数字' });
            return;
        }
        if (rule.key === 'comp_ratio' && v <= 0) {
            this.setData({ ruleError: '加班折算补休比例必须大于 0' });
            return;
        }
        if (rule.key === 'min_unit' && v > 1) {
            this.setData({ ruleError: '最小请假单位不能大于 1 天' });
            return;
        }
        if (this.data.savingKey) return;
        this.setData({ savingKey: rule.key, ruleError: '' });
        let result;
        if (rule.id) {
            result = await cloud.database
                .from('leave_rules')
                .update({ rule_value: v, updated_at: new Date().toISOString() })
                .eq('id', rule.id)
                .select('id');
        } else {
            result = await cloud.database
                .from('leave_rules')
                .insert({ rule_key: rule.key, label: rule.label, rule_value: v, unit: rule.unit, description: rule.desc })
                .select('id');
        }
        const affected = result.error ? [] : (Array.isArray(result.data) ? result.data : []);
        if (result.error || affected.length === 0) {
            this.setData({ savingKey: '', ruleError: gov.errorMessage(result.error, '规则保存失败，请稍后重试') });
            return;
        }
        this.setData({ savingKey: '' });
        wx.showToast({ title: '规则已保存', icon: 'success' });
        this.loadAll();
    },
});
