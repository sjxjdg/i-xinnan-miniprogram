const { COMMUNITIES, COMPLAINT_TYPES, POINT_RULES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, addPoints, toMessage } = require('../../utils/auth');
const { getMyAdminStatus } = require('../../utils/admin');

Page({
    data: {
        authState: 'checking',
        communities: COMMUNITIES,
        types: COMPLAINT_TYPES,
        communityIndex: 0,
        typeIndex: -1,
        contact: '',
        content: '',
        submitting: false,
        formError: '',
        success: false,
        complaintPoints: POINT_RULES.complaint,
        isStaff: false,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.refreshRole(session);
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.refreshRole(session);
            }
        });
    },

    // 判断当前登录人是否已通过的工作人员（admins.status=已通过）
    async refreshRole(session) {
        const status = await getMyAdminStatus(session);
        this.setData({ isStaff: status === 'approved' });
    },

    handleContact(event) {
        this.setData({ contact: event.detail.value, formError: '' });
    },

    handleContent(event) {
        this.setData({ content: event.detail.value, formError: '' });
    },

    onCommunityChange(event) {
        this.setData({ communityIndex: Number(event.detail.value) });
    },

    onTypeChange(event) {
        this.setData({ typeIndex: Number(event.detail.value), formError: '' });
    },

    validate() {
        if (this.data.typeIndex < 0) {
            return '请选择投诉类型';
        }
        if ((this.data.contact || '').trim() === '') {
            return '请填写联系方式，便于管理人员回复您';
        }
        if ((this.data.content || '').trim().length < 10) {
            return '请描述具体问题（至少 10 个字）';
        }
        return '';
    },

    async handleSubmit() {
        if (this.data.submitting) {
            return;
        }
        const error = this.validate();
        if (error !== '') {
            this.setData({ formError: error });
            return;
        }
        this.setData({ submitting: true, formError: '' });
        // 工作人员提交 -> 公示（所有人可见）；居民/其他用户提交 -> 仅本人和工作人员可见
        const adminStatus = await getMyAdminStatus(this.data.session);
        const isStaff = adminStatus === 'approved';
        this.setData({ isStaff });
        const community = COMMUNITIES[this.data.communityIndex];
        // 提交投诉：按小区路由，管理人员在「工作人员端」可以看到并回复。
        const insert = await cloud.database
            .from('complaints')
            .insert({
                community: community,
                category: COMPLAINT_TYPES[this.data.typeIndex],
                contact: this.data.contact.trim(),
                content: this.data.content.trim(),
                status: '待处理',
                reply: '',
                is_public: isStaff,
            })
            .select('id');
        if (insert.error) {
            this.setData({ submitting: false, formError: toMessage(insert.error, '提交失败，请稍后重试') });
            return;
        }
        // 成功提交奖励积分（失败不影响投诉本身）
        await addPoints(POINT_RULES.complaint, '提交投诉建议');
        this.setData({ submitting: false, success: true });
        wx.showToast({ title: '已提交，感谢反馈', icon: 'success' });
    },

    goList() {
        wx.redirectTo({ url: '/pages/complaint-list/complaint-list' });
    },

    submitAgain() {
        this.setData({
            success: false,
            typeIndex: -1,
            contact: '',
            content: '',
        });
    },
});
