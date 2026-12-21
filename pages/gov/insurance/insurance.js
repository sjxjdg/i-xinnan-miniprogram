// H5 保险台账：投保编号 / 险种 / 投保人 / 起止时间 / 经办人
const { cloud } = require('../../../utils/cloud');
const gov = require('../../../utils/gov');

const EMPTY_FORM = {
    policy_no: '', insurance_type: '', insured_name: '', id_card: '',
    start_date: '', end_date: '', operator: '', community: '', note: '',
};

Page({
    data: {
        authState: 'checking',
        adminState: 'checking',
        items: [],
        filtered: [],
        keyword: '',
        communityOptions: [],
        showForm: false,
        editingId: null,
        form: Object.assign({}, EMPTY_FORM),
        busy: false,
        canWrite: false,
        error: '',
        notice: '',
    },

    onShow() {
        // H5 属户籍人口主数据，沿用 household 模块权限（云库 RLS 与后端 policies 同口径）
        gov.guard(this, 'household', 'read').then(ok => {
            if (!ok) return;
            this.setData({
                canWrite: gov.can(this._perm, 'household', 'write'),
                form: Object.assign({}, EMPTY_FORM, { start_date: gov.today() }),
            });
            this.loadCommunities();
            this.loadItems();
        });
    },

    onSignedIn() { getApp().resetSession(); this.onShow(); },

    async loadCommunities() {
        const rows = await gov.loadDict('小区信息');
        this.setData({ communityOptions: rows.map(x => x.dict_label) });
    },

    async loadItems() {
        const r = await cloud.database.from('insurance_records')
            .select('id,policy_no,insurance_type,insured_name,id_card,start_date,end_date,operator,community,note,created_at')
            .order('created_at', { ascending: false }).limit(100);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '保险台账加载失败') }); return; }
        const rows = Array.isArray(r.data) ? r.data : [];
        const items = rows.map(x => ({
            id: x.id,
            policyNo: x.policy_no || '',
            insuranceType: x.insurance_type || '',
            insuredName: x.insured_name || '',
            idCard: x.id_card || '',
            idCardMasked: gov.maskIdCard(x.id_card),
            startDate: gov.shortDate(x.start_date),
            endDate: gov.shortDate(x.end_date),
            operator: x.operator || '',
            community: x.community || '',
            note: x.note || '',
        }));
        this.setData({ items });
        this.applyFilter();
    },

    applyFilter() {
        const kw = this.data.keyword.trim().toLowerCase();
        const filtered = kw
            ? this.data.items.filter(x =>
                (x.policyNo + x.insuranceType + x.insuredName + x.community + x.operator).toLowerCase().indexOf(kw) >= 0)
            : this.data.items;
        this.setData({ filtered });
    },

    onKeyword(e) { this.setData({ keyword: e.detail.value }); this.applyFilter(); },

    onInput(e) {
        const field = e.currentTarget.dataset.field;
        this.setData({ ['form.' + field]: e.detail.value });
    },

    onDateChange(e) {
        const field = e.currentTarget.dataset.field;
        this.setData({ ['form.' + field]: e.detail.value });
    },

    onCommunityChange(e) {
        this.setData({ 'form.community': this.data.communityOptions[Number(e.detail.value)] || '' });
    },

    openCreate() {
        if (!this.data.canWrite) { this.setData({ error: gov.denyText(this._perm, 'household', 'write') }); return; }
        this.setData({
            showForm: true, editingId: null, error: '', notice: '',
            form: Object.assign({}, EMPTY_FORM, { start_date: gov.today() }),
        });
    },

    openEdit(e) {
        if (!this.data.canWrite) { this.setData({ error: gov.denyText(this._perm, 'household', 'write') }); return; }
        const id = Number(e.currentTarget.dataset.id);
        const x = this.data.items.find(y => y.id === id);
        if (!x) return;
        this.setData({
            showForm: true, editingId: id, error: '', notice: '',
            form: {
                policy_no: x.policyNo, insurance_type: x.insuranceType, insured_name: x.insuredName,
                id_card: x.idCard, start_date: x.startDate, end_date: x.endDate,
                operator: x.operator, community: x.community, note: x.note,
            },
        });
    },

    closeForm() { this.setData({ showForm: false, editingId: null, error: '' }); },

    async submitForm() {
        if (!gov.can(this._perm, 'household', 'write')) {
            this.setData({ error: gov.denyText(this._perm, 'household', 'write') });
            return;
        }
        const f = this.data.form;
        if (!f.policy_no.trim() || !f.insured_name.trim()) {
            this.setData({ error: '投保编号与投保人为必填' });
            return;
        }
        if (f.end_date && f.start_date && f.end_date < f.start_date) {
            this.setData({ error: '终止时间不能早于起始时间' });
            return;
        }
        const payload = {
            policy_no: f.policy_no.trim(),
            insurance_type: f.insurance_type.trim(),
            insured_name: f.insured_name.trim(),
            id_card: f.id_card.trim(),
            start_date: f.start_date || gov.today(),
            end_date: f.end_date || null,
            operator: f.operator.trim(),
            community: f.community,
            note: f.note.trim(),
            created_by: String((this.data.session && this.data.session.user && this.data.session.user.id) || ''),
        };
        this.setData({ busy: true, error: '' });
        let r;
        if (this.data.editingId) {
            delete payload.created_by;
            r = await cloud.database.from('insurance_records')
                .update(payload).eq('id', this.data.editingId).select('id');
        } else {
            r = await cloud.database.from('insurance_records').insert(payload).select('id');
        }
        this.setData({ busy: false });
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '保存失败（投保编号可能重复）') }); return; }
        this.setData({ showForm: false, editingId: null, notice: '已保存' });
        this.loadItems();
    },

    async removeItem(e) {
        if (!gov.can(this._perm, 'household', 'write')) {
            this.setData({ error: gov.denyText(this._perm, 'household', 'write') });
            return;
        }
        const id = Number(e.currentTarget.dataset.id);
        const self = this;
        wx.showModal({
            title: '删除保险台账',
            content: '确认删除这条投保记录？',
            success(res) {
                if (!res.confirm) return;
                cloud.database.from('insurance_records').delete().eq('id', id).then(r => {
                    if (r.error) { self.setData({ error: gov.errorMessage(r.error, '删除失败') }); return; }
                    self.setData({ notice: '已删除' });
                    self.loadItems();
                });
            },
        });
    },
});
