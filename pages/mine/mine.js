const { restoreAuth, getPoints, signOut } = require('../../utils/auth');
const { cloud } = require('../../utils/cloud');
const identityLib = require('../../utils/identity');

// 可切换的展示身份（仅改变首页板块展示，真实权限以账号认证为准）
const ROLE_OPTIONS = [
    { key: 'staff', label: '工作人员' },
    { key: 'merchant', label: '商户' },
    { key: 'owner', label: '户主' },
    { key: 'resident', label: '居民' },
    { key: 'guest', label: '访客' },
];

Page({
    data: {
        authState: 'checking',
        session: null,
        displayName: '游客',
        avatarText: '客',
        avatarUrl: '',
        points: 0,
        // 身份切换（展示层）
        identity: identityLib.guestIdentity(),
        roleOptions: ROLE_OPTIONS,
        menuGroups: [
            {
                key: 'service',
                items: [
                    { key: 'complaint', text: '投诉建议', path: '/pages/complaint/complaint' },
                    { key: 'complaint-list', text: '投诉公示 · 处理进度', path: '/pages/complaint-list/complaint-list' },
                    { key: 'payment', text: '物业缴费', path: '/pages/payment/payment' },
                    { key: 'access', text: '门禁 · 停车 · 访客', path: '/pages/access/access' },
                    { key: 'booking', text: '功能室预约', path: '/pages/booking/booking' },
                ],
            },
            {
                key: 'staff',
                items: [
                    { key: 'staff', text: '工作人员端（投诉处理 / 休假管理）', path: '/pages/staff/staff' },
                ],
            },
        ],
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.applySession(session);
                this.loadPoints();
                this.loadAvatar();
                this.loadIdentity(session);
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.applySession(session);
                this.loadPoints();
                this.loadAvatar();
                this.loadIdentity(session);
            }
        });
    },

    // 加载当前展示身份（含真实身份对比，供切换卡片显示）
    async loadIdentity(session) {
        const identity = await identityLib.resolveIdentity(session);
        this.setData({ identity: identity });
    },

    // 切换展示身份：写本地覆盖 → 刷新当前页卡片 → 首页 onShow 时自动按新身份展示
    handleSwitchRole(event) {
        const key = event.currentTarget.dataset.key;
        if (ROLE_OPTIONS.findIndex(item => item.key === key) < 0) {
            return;
        }
        const isAuto = key === (this.data.identity.manualKey === 'auto' ? this.data.identity.key : this.data.identity.manualKey);
        if (isAuto) {
            identityLib.clearManualIdentity();
        } else {
            identityLib.setManualIdentity(key);
        }
        const session = this.data.session;
        if (session) {
            this.loadIdentity(session);
        }
        wx.showToast({
            title: isAuto ? '已恢复自动识别' : '已切换，首页生效',
            icon: 'none',
        });
    },

    // 恢复自动识别
    handleResetRole() {
        identityLib.clearManualIdentity();
        const session = this.data.session;
        if (session) {
            this.loadIdentity(session);
        }
        wx.showToast({ title: '已恢复自动识别身份', icon: 'none' });
    },

    // 显示名规则：已认证住户 → 姓氏 + 称谓（先生/女士，旧数据无称谓显示"住户"）；未认证 → 游客
    applySession(session) {
        this.setData({ displayName: '游客', avatarText: '客' });
        this.loadDisplayName(session);
    },

    async loadDisplayName(session) {
        const result = await cloud.database
            .from('residents')
            .select('name,gender')
            .eq('owner_id', String(session.user.id))
            .eq('status', '已认证')
            .order('created_at', { ascending: false })
            .limit(1);
        if (result.error) {
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        if (rows.length === 0 || !(rows[0].name || '').trim()) {
            return;
        }
        const surname = Array.from(rows[0].name.trim())[0] || '';
        const honorific = rows[0].gender === '先生' || rows[0].gender === '女士' ? rows[0].gender : '住户';
        const display = surname + honorific;
        this.setData({
            displayName: display,
            avatarText: surname || '客',
        });
    },

    // 头像展示走短时签名 URL（私有目录），每次进入页面重新换取
    async loadAvatar() {
        const session = this.data.session;
        if (!session || !session.user) {
            return;
        }
        const result = await cloud.database
            .from('profiles')
            .select('avatar_path')
            .eq('user_id', String(session.user.id))
            .limit(1);
        if (result.error) {
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        const avatarPath = rows.length > 0 ? (rows[0].avatar_path || '') : '';
        if (avatarPath === '') {
            return;
        }
        const signed = await cloud.storage.createSignedUrl(avatarPath, 600);
        const url = signed && signed.data && signed.data.signedUrl
            ? signed.data.signedUrl
            : (typeof signed === 'string' ? signed : '');
        if (url) {
            this.setData({ avatarUrl: url });
        }
    },

    async loadPoints() {
        const result = await getPoints();
        if (!result.error) {
            this.setData({ points: result.total });
        }
    },

    handleMenuTap(event) {
        const groupIndex = Number(event.currentTarget.dataset.group);
        const itemIndex = Number(event.currentTarget.dataset.index);
        const group = this.data.menuGroups[groupIndex];
        const menuItem = group && Array.isArray(group.items) ? group.items[itemIndex] : null;
        if (!menuItem || !menuItem.path) {
            wx.showToast({ title: '该功能暂未接入', icon: 'none' });
            return;
        }
        wx.navigateTo({
            url: menuItem.path,
            fail: () => {
                wx.showToast({ title: '页面暂未开放', icon: 'none' });
            },
        });
    },

    async handleSignOut() {
        const confirmed = await new Promise(resolve => {
            wx.showModal({
                title: '退出登录',
                content: '退出后将无法查看缴费、访客等个人数据，确认退出吗？',
                success: res => resolve(!!res.confirm),
                fail: () => resolve(false),
            });
        });
        if (!confirmed) {
            return;
        }
        identityLib.clearManualIdentity();
        this.setData({ identity: identityLib.guestIdentity() });
        await signOut(this);
    },
});
