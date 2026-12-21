// H3 户籍台账：建卡日期 / 所属单位 / 户口簿编号 / 户主信息 / 属地 / 经办人
const { cloud } = require('../../../utils/cloud');
const gov = require('../../../utils/gov');

const EMPTY_FORM = {
    card_date: '', unit: '', household_no: '', householder: '',
    householder_id_card: '', jurisdiction: '', community: '', operator: '', note: '',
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
        error: '',
        notice: '',
    },

    onShow() {
        // G1：需「户籍台账」模块读权限（人房/台账只对授权角色开放）
        gov.guard(this, 'household', 'read').then(ok => {
            if (!ok) return;
            this.setData({ form: Object.assign({}, EMPTY_FORM, { card_date: gov.today() }) });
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
        const r = await cloud.database.from('household_ledger')
            .select('id,card_date,unit,household_no,householder,householder_id_card,jurisdiction,community,operator,note,created_at')
            .order('created_at', { ascending: false }).limit(100);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '台账加载失败') }); return; }
        const rows = Array.isArray(r.data) ? r.data : [];
        const items = rows.map(x => ({
            id: x.id,
            cardDate: gov.shortDate(x.card_date),
            unit: x.unit || '',
            householdNo: x.household_no || '',
            householder: x.householder || '',
            idCardMasked: gov.maskIdCard(x.householder_id_card),
            householderIdCard: x.householder_id_card || '',
            jurisdiction: x.jurisdiction || '',
            community: x.community || '',
            operator: x.operator || '',
            note: x.note || '',
        }));
        this.setData({ items });
        this.applyFilter();
    },

    applyFilter() {
        const kw = this.data.keyword.trim().toLowerCase();
        const filtered = kw
            ? this.data.items.filter(x =>
                (x.householdNo + x.householder + x.unit + x.community).toLowerCase().indexOf(kw) >= 0)
            : this.data.items;
        this.setData({ filtered });
    },

    onKeyword(e) { this.setData({ keyword: e.detail.value }); this.applyFilter(); },

    onInput(e) {
        const field = e.currentTarget.dataset.field;
        this.setData({ ['form.' + field]: e.detail.value });
    },

    onDateChange(e) { this.setData({ 'form.card_date': e.detail.value }); },

    onCommunityChange(e) {
        this.setData({ 'form.community': this.data.communityOptions[Number(e.detail.value)] || '' });
    },

    openCreate() {
        this.setData({
            showForm: true, editingId: null, error: '', notice: '',
            form: Object.assign({}, EMPTY_FORM, { card_date: gov.today() }),
        });
    },

    openEdit(e) {
        const id = Number(e.currentTarget.dataset.id);
        const x = this.data.items.find(y => y.id === id);
        if (!x) return;
        this.setData({
            showForm: true, editingId: id, error: '', notice: '',
            form: {
                card_date: x.cardDate, unit: x.unit, household_no: x.householdNo,
                householder: x.householder, householder_id_card: x.householderIdCard,
                jurisdiction: x.jurisdiction, community: x.community,
                operator: x.operator, note: x.note,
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
        if (!f.household_no.trim() || !f.householder.trim()) {
            this.setData({ error: '户口簿编号与户主信息为必填' });
            return;
        }
        const payload = {
            card_date: f.card_date || gov.today(),
            unit: f.unit.trim(),
            household_no: f.household_no.trim(),
            householder: f.householder.trim(),
            householder_id_card: f.householder_id_card.trim(),
            jurisdiction: f.jurisdiction.trim(),
            community: f.community,
            operator: f.operator.trim(),
            note: f.note.trim(),
        };
        this.setData({ busy: true, error: '' });
        let r;
        if (this.data.editingId) {
            r = await cloud.database.from('household_ledger')
                .update(payload).eq('id', this.data.editingId).select('id');
        } else {
            r = await cloud.database.from('household_ledger').insert(payload).select('id');
        }
        this.setData({ busy: false });
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '保存失败（户口簿编号可能重复）') }); return; }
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
            title: '删除台账',
            content: '确认删除这条户籍台账记录？',
            success(res) {
                if (!res.confirm) return;
                cloud.database.from('household_ledger').delete().eq('id', id).then(r => {
                    if (r.error) { self.setData({ error: gov.errorMessage(r.error, '删除失败') }); return; }
                    self.setData({ notice: '已删除' });
                    self.loadItems();
                });
            },
        });
    },
});
