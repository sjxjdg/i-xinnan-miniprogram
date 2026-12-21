const { COMMUNITIES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, toMessage } = require('../../utils/auth');
const { getMyAdminStatus } = require('../../utils/admin');

const STATUS_CLASS = {
    '待处理': 'badge-pending',
    '处理中': 'badge-progress',
    '已处理': 'badge-done',
};

// 公示页不展示完整联系方式，只保留前 2 位便于管理人员核对
function maskContact(contact) {
    if (!contact) {
        return '已登记';
    }
    if (contact.length <= 2) {
        return contact + '****';
    }
    return contact.slice(0, 2) + '****';
}

Page({
    data: {
        authState: 'checking',
        communities: COMMUNITIES,
        communityIndex: -1,
        complaints: [],
        loading: true,
        error: '',
        isStaff: false,
        currentUid: '',
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadForSession(session);
            } else {
                this.setData({ loading: false });
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadForSession(session);
            }
        });
    },

    async loadForSession(session) {
        // 角色只影响提示文案：数据可见范围由云库 RLS / 后端策略统一过滤
        const status = await getMyAdminStatus(session);
        const uid = session && session.user && session.user.id !== undefined ? String(session.user.id) : '';
        this.setData({ isStaff: status === 'approved', currentUid: uid });
        this.loadComplaints();
    },

    onCommunityChange(event) {
        const index = Number(event.currentTarget ? event.currentTarget.dataset.index : event.detail.value);
        this.setData({ communityIndex: index });
        this.loadComplaints();
    },

    onAllChange() {
        this.setData({ communityIndex: -1 });
        this.loadComplaints();
    },

    async loadComplaints() {
        this.setData({ loading: true, error: '' });
        let query = cloud.database
            .from('complaints')
            .select('id,owner_id,community,category,content,contact,status,reply,is_public,created_at')
            .order('created_at', { ascending: false })
            .limit(50);
        // 选了具体小区则按小区筛选；未选则显示全部
        if (this.data.communityIndex >= 0) {
            query = query.eq('community', COMMUNITIES[this.data.communityIndex]);
        }
        const result = await query;
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '加载失败，请稍后重试'), complaints: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        const uid = this.data.currentUid;
        this.setData({
            loading: false,
            complaints: rows.map(row => {
                const isPublic = row.is_public === true;
                return {
                    id: row.id,
                    community: row.community || '',
                    category: row.category || '',
                    content: row.content || '',
                    contact: row.contact || '',
                    status: row.status || '待处理',
                    statusClass: STATUS_CLASS[row.status] || 'badge-pending',
                    reply: row.reply || '',
                    contactMasked: maskContact(row.contact || ''),
                    date: (row.created_at || '').slice(0, 10),
                    isOwn: !!uid && String(row.owner_id || '') === uid,
                    isPublic: isPublic,
                    visibilityText: isPublic ? '公开公示' : '仅本人及工作人员可见',
                };
            }),
        });
    },
});
