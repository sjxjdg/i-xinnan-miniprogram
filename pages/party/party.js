// P2 党建亮点数量 + P3 基础信息清单 + P4 党建学习专栏（内测 A 档补缺）
// 三张台账表共用 party 模块权限；数字卡片复用 G3 基建组件 stat-card。
const { cloud } = require('../../utils/cloud');
const gov = require('../../utils/gov');

const TABLES = {
    highlights: 'party_highlights',
    rosters: 'party_rosters',
    learning: 'party_learning',
};
const ROSTER_CATEGORIES = ['全部', '驻点团队', '支委兼职委员', '双报到统计'];
const FORM_FIELDS = {
    highlights: ['label', 'value', 'unit', 'period', 'description'],
    rosters: ['category', 'name', 'role', 'unit', 'quantity', 'note'],
    learning: ['title', 'category', 'summary', 'content', 'publisher', 'published_date', 'status'],
};

function emptyForm(kind) {
    const form = {};
    FORM_FIELDS[kind].forEach(k => { form[k] = ''; });
    if (kind === 'highlights') form.value = '0';
    if (kind === 'learning') form.published_date = gov.today();
    return form;
}

Page({
    data: {
        authState: 'checking',
        adminState: 'checking',
        tab: 'highlights',
        canWrite: false,
        highlights: [],
        rosters: [],
        learning: [],
        filteredRosters: [],
        rosterCategories: ROSTER_CATEGORIES,
        rosterCategoryIndex: 0,
        expandedId: null,
        showForm: false,
        formKind: '',
        editingId: null,
        form: {},
        busy: false,
        error: '',
        notice: '',
    },

    onShow() {
        gov.guard(this, 'party', 'read').then(ok => {
            if (!ok) return;
            this.setData({ canWrite: gov.can(this._perm, 'party', 'write') });
            this.loadAll();
        });
    },

    onSignedIn() { getApp().resetSession(); this.onShow(); },

    async loadAll() {
        const [h, r, l] = await Promise.all([
            cloud.database.from(TABLES.highlights).select('id,metric_key,label,value,unit,period,description').order('id', { ascending: true }).limit(50),
            cloud.database.from(TABLES.rosters).select('id,category,name,role,unit,quantity,note,created_at').order('created_at', { ascending: false }).limit(100),
            cloud.database.from(TABLES.learning).select('id,title,category,summary,content,publisher,published_date,status,created_at').order('published_date', { ascending: false }).limit(100),
        ]);
        const err = h.error || r.error || l.error;
        if (err) { this.setData({ error: gov.errorMessage(err, '党建台账加载失败') }); return; }
        const highlights = (Array.isArray(h.data) ? h.data : []).map(x => ({
            id: x.id, metricKey: x.metric_key, label: x.label || '',
            value: String(x.value == null ? 0 : x.value), unit: x.unit || '个',
            period: x.period || '', description: x.description || '',
        }));
        const rosters = (Array.isArray(r.data) ? r.data : []).map(x => ({
            id: x.id, category: x.category || '', name: x.name || '', role: x.role || '',
            unit: x.unit || '', quantity: x.quantity == null ? '' : String(x.quantity),
            note: x.note || '',
        }));
        const learning = (Array.isArray(l.data) ? l.data : []).map(x => ({
            id: x.id, title: x.title || '', category: x.category || '学习专栏',
            summary: x.summary || '', content: x.content || '', publisher: x.publisher || '',
            publishedDate: gov.shortDate(x.published_date), status: x.status || '已发布',
        }));
        this.setData({ highlights, rosters, learning });
        this.applyRosterFilter();
    },

    switchTab(e) { this.setData({ tab: e.currentTarget.dataset.tab, expandedId: null, error: '' }); },

    applyRosterFilter() {
        const cat = ROSTER_CATEGORIES[this.data.rosterCategoryIndex];
        this.setData({
            filteredRosters: cat === '全部' ? this.data.rosters : this.data.rosters.filter(x => x.category === cat),
        });
    },

    onRosterCategory(e) { this.setData({ rosterCategoryIndex: Number(e.detail.value) }); this.applyRosterFilter(); },

    toggleArticle(e) {
        const id = Number(e.currentTarget.dataset.id);
        this.setData({ expandedId: this.data.expandedId === id ? null : id });
    },

    onInput(e) {
        const field = e.currentTarget.dataset.field;
        this.setData({ ['form.' + field]: e.detail.value });
    },

    onDateChange(e) { this.setData({ 'form.published_date': e.detail.value }); },

    openForm(e) {
        if (!this.data.canWrite) { this.setData({ error: gov.denyText(this._perm, 'party', 'write') }); return; }
        const kind = e.currentTarget.dataset.kind;
        const id = e.currentTarget.dataset.id ? Number(e.currentTarget.dataset.id) : null;
        let form = emptyForm(kind);
        const list = this.data[kind];
        if (id && list) {
            const row = list.find(x => x.id === id);
            if (row) {
                form = {};
                FORM_FIELDS[kind].forEach(k => {
                    const map = { value: 'value', quantity: 'quantity', published_date: 'publishedDate' };
                    form[k] = String(row[map[k] || k] == null ? '' : row[map[k] || k]);
                });
            }
        }
        this.setData({ showForm: true, formKind: kind, editingId: id, form, error: '', notice: '' });
    },

    closeForm() { this.setData({ showForm: false, formKind: '', editingId: null, error: '' }); },

    async submitForm() {
        if (!gov.can(this._perm, 'party', 'write')) {
            this.setData({ error: gov.denyText(this._perm, 'party', 'write') });
            return;
        }
        const kind = this.data.formKind;
        const f = this.data.form;
        const payload = {};
        FORM_FIELDS[kind].forEach(k => { payload[k] = String(f[k] == null ? '' : f[k]).trim(); });
        if (kind === 'highlights') {
            payload.value = Number(payload.value) || 0;
            if (!payload.label) { this.setData({ error: '指标名称为必填' }); return; }
        } else if (kind === 'rosters') {
            if (!payload.category || !payload.name) { this.setData({ error: '类别与名称为必填' }); return; }
            payload.quantity = payload.quantity === '' ? null : (Number(payload.quantity) || 0);
        } else {
            if (!payload.title) { this.setData({ error: '标题为必填' }); return; }
            payload.published_date = payload.published_date || null;
        }
        this.setData({ busy: true, error: '' });
        let r;
        if (this.data.editingId) {
            r = await cloud.database.from(TABLES[kind]).update(payload).eq('id', this.data.editingId).select('id');
        } else {
            if (kind === 'highlights') {
                payload.metric_key = 'custom_' + Date.now(); // 新增指标自动生成唯一 key
            }
            r = await cloud.database.from(TABLES[kind]).insert(payload).select('id');
        }
        this.setData({ busy: false });
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '保存失败') }); return; }
        this.setData({ showForm: false, formKind: '', editingId: null, notice: '已保存' });
        this.loadAll();
    },

    removeItem(e) {
        if (!gov.can(this._perm, 'party', 'write')) {
            this.setData({ error: gov.denyText(this._perm, 'party', 'write') });
            return;
        }
        const kind = e.currentTarget.dataset.kind;
        const id = Number(e.currentTarget.dataset.id);
        const self = this;
        wx.showModal({
            title: '删除记录',
            content: '确认删除这条党建台账记录？',
            success(res) {
                if (!res.confirm) return;
                cloud.database.from(TABLES[kind]).delete().eq('id', id).then(r => {
                    if (r.error) { self.setData({ error: gov.errorMessage(r.error, '删除失败') }); return; }
                    self.setData({ notice: '已删除' });
                    self.loadAll();
                });
            },
        });
    },
});
