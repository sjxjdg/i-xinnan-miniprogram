// H6 迁入管理 / H7 迁出管理：合表 migration_records，direction 区分
const { cloud } = require('../../../utils/cloud');
const gov = require('../../../utils/gov');

const CATEGORIES = {
    '迁入': ['购房迁入', '婚迁', '亲属投靠', '工作调动', '其他'],
    '迁出': ['购房迁出', '工作调动', '升学', '其他'],
};

const EMPTY_FORM = {
    person_name: '', id_card: '', migrate_date: '', origin_address: '',
    reason: '', category: '', destination: '', community: '', operator: '',
};

Page({
    data: {
        authState: 'checking',
        adminState: 'checking',
        direction: '迁入',
        categoryOptions: CATEGORIES['迁入'],
        communityOptions: [],
        items: [],
        showForm: false,
        form: Object.assign({}, EMPTY_FORM),
        busy: false,
        error: '',
        notice: '',
    },

    onShow() {
        // G1：需「迁入迁出」模块读权限
        gov.guard(this, 'migration', 'read').then(ok => {
            if (!ok) return;
            this.setData({ form: Object.assign({}, EMPTY_FORM, { migrate_date: gov.today() }) });
            this.loadCommunities();
            this.loadItems();
        });
    },

    onSignedIn() { getApp().resetSession(); this.onShow(); },

    async loadCommunities() {
        const rows = await gov.loadDict('小区信息');
        this.setData({ communityOptions: rows.map(x => x.dict_label) });
    },

    switchDirection(e) {
        const direction = e.currentTarget.dataset.direction;
        this.setData({
            direction,
            categoryOptions: CATEGORIES[direction],
            showForm: false,
            form: Object.assign({}, EMPTY_FORM, { migrate_date: gov.today() }),
            error: '', notice: '',
        });
        this.loadItems();
    },

    async loadItems() {
        const r = await cloud.database.from('migration_records')
            .select('id,direction,person_name,id_card,migrate_date,origin_address,reason,category,destination,community,operator,created_at')
            .eq('direction', this.data.direction)
            .order('migrate_date', { ascending: false }).limit(100);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '记录加载失败') }); return; }
        const rows = Array.isArray(r.data) ? r.data : [];
        this.setData({
            items: rows.map(x => ({
                id: x.id,
                personName: x.person_name || '',
                idCardMasked: gov.maskIdCard(x.id_card),
                idCard: x.id_card || '',
                migrateDate: gov.shortDate(x.migrate_date),
                originAddress: x.origin_address || '',
                destination: x.destination || '',
                reason: x.reason || '',
                category: x.category || '',
                community: x.community || '',
                operator: x.operator || '',
            })),
        });
    },

    onInput(e) {
        this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value });
    },

    onDateChange(e) { this.setData({ 'form.migrate_date': e.detail.value }); },
    onCategoryChange(e) {
        this.setData({ 'form.category': this.data.categoryOptions[Number(e.detail.value)] || '' });
    },
    onCommunityChange(e) {
        this.setData({ 'form.community': this.data.communityOptions[Number(e.detail.value)] || '' });
    },

    openCreate() {
        this.setData({
            showForm: true, error: '', notice: '',
            form: Object.assign({}, EMPTY_FORM, { migrate_date: gov.today() }),
        });
    },

    closeForm() { this.setData({ showForm: false, error: '' }); },

    async submitForm() {
        if (!gov.can(this._perm, 'migration', 'write')) {
            this.setData({ error: gov.denyText(this._perm, 'migration', 'write') });
            return;
        }
        const f = this.data.form;
        if (!f.person_name.trim() || !f.migrate_date) {
            this.setData({ error: '请填写人员姓名与日期' });
            return;
        }
        const payload = {
            direction: this.data.direction,
            person_name: f.person_name.trim(),
            id_card: f.id_card.trim(),
            migrate_date: f.migrate_date,
            origin_address: f.origin_address.trim(),
            reason: f.reason.trim(),
            category: f.category,
            destination: f.destination.trim(),
            community: f.community,
            operator: f.operator.trim(),
        };
        this.setData({ busy: true, error: '' });
        const r = await cloud.database.from('migration_records').insert(payload).select('id');
        this.setData({ busy: false });
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '登记失败') }); return; }
        this.setData({ showForm: false, notice: '已登记' });
        this.loadItems();
    },

    async removeItem(e) {
        if (!gov.can(this._perm, 'migration', 'write')) {
            this.setData({ error: gov.denyText(this._perm, 'migration', 'write') });
            return;
        }
        const id = Number(e.currentTarget.dataset.id);
        const self = this;
        wx.showModal({
            title: '删除登记',
            content: '确认删除这条登记记录？',
            success(res) {
                if (!res.confirm) return;
                cloud.database.from('migration_records').delete().eq('id', id).then(r => {
                    if (r.error) { self.setData({ error: gov.errorMessage(r.error, '删除失败') }); return; }
                    self.setData({ notice: '已删除' });
                    self.loadItems();
                });
            },
        });
    },
});
