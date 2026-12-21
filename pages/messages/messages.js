// A4 消息中心：公示 + 审核 + 兑换等通知统一列表
const { cloud } = require('../../utils/cloud');
const { restoreAuth, toMessage } = require('../../utils/auth');

const CATEGORIES = ['全部', '公示', '审核', '兑换', '系统'];

Page({
    data: {
        authState: 'checking',
        categories: CATEGORIES,
        categoryIndex: 0,
        messages: [],
        loading: false,
        error: '',
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadMessages();
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadMessages();
            }
        });
    },

    onCategoryChange(event) {
        const index = Number(event.detail.value);
        this.setData({ categoryIndex: index });
        this.renderMessages(this.data.rawMessages || []);
    },

    async loadMessages() {
        this.setData({ loading: true, error: '' });
        const result = await cloud.database.from('notifications')
            .select('id,recipient,category,title,content,link,created_at')
            .order('created_at', { ascending: false })
            .limit(50);
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '消息加载失败') });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        const rawMessages = rows.map(row => ({
            id: row.id,
            category: row.category || '系统',
            title: row.title || '',
            content: row.content || '',
            link: row.link || '',
            date: (row.created_at || '').slice(0, 16).replace('T', ' '),
            scope: (row.recipient && row.recipient !== 'all') ? '仅我可见' : '全员',
            categoryClass: this.categoryClass(row.category),
        }));
        this.setData({ loading: false, rawMessages: rawMessages });
        this.renderMessages(rawMessages);
    },

    renderMessages(raw) {
        const category = CATEGORIES[this.data.categoryIndex];
        const filtered = category === '全部' ? raw : raw.filter(item => item.category === category);
        this.setData({ messages: filtered });
    },

    categoryClass(category) {
        if (category === '公示') {
            return 'badge-progress';
        }
        if (category === '审核') {
            return 'badge-pending';
        }
        if (category === '兑换') {
            return 'badge-done';
        }
        return 'badge';
    },

    openMessage(event) {
        const link = event.currentTarget.dataset.link;
        if (!link) {
            return;
        }
        wx.navigateTo({
            url: link,
            fail: () => wx.showToast({ title: '页面暂未开放', icon: 'none' }),
        });
    },
});
