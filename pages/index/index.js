const { WEATHER, COMMUNITIES, communityShort, COMMUNITY_MAP } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth } = require('../../utils/auth');
const { resolveIdentity, guestIdentity } = require('../../utils/identity');

// 登录后自动判身份（utils/identity.js）：工作人员 > 商户 > 户主 > 居民 > 访客
// 各家只显示自己的板块；积分相关入口统一收进「积分中心」，不在首页平铺
const ROLE_FEATURE_KEYS = {
    staff: ['complaint', 'payment', 'access', 'resident', 'booking', 'parking', 'points', 'complaintList', 'messages', 'merchant'],
    merchant: ['merchant', 'complaint', 'payment', 'access', 'booking', 'parking', 'points', 'complaintList', 'messages'],
    owner: ['complaint', 'payment', 'access', 'resident', 'booking', 'parking', 'points', 'complaintList', 'messages'],
    resident: ['complaint', 'payment', 'access', 'resident', 'booking', 'parking', 'points', 'complaintList', 'messages'],
    guest: ['points', 'resident', 'merchant', 'complaint', 'complaintList'],
};

// 首页只保留非积分入口；积分服务（商城/活动/公约/清单/指南/红黑榜/卡包）全部收进积分中心
const ALL_FEATURES = [
    { key: 'complaint', icon: '/images/icons/complaint.png', text: '投诉建议', path: '/pages/complaint/complaint' },
    { key: 'payment', icon: '/images/icons/payment.png', text: '物业缴费', path: '/pages/payment/payment' },
    { key: 'access', icon: '/images/icons/access.png', text: '门禁·访客', path: '/pages/access/access' },
    { key: 'resident', icon: '/images/icons/resident.png', text: '住户认证', path: '/pages/resident/resident' },
    { key: 'booking', icon: '/images/icons/booking.png', text: '功能室预约', path: '/pages/booking/booking' },
    { key: 'parking', icon: '/images/icons/parking.png', text: '停车场', path: '/pages/parking/parking' },
    { key: 'points', icon: '/images/icons/points.png', text: '积分中心', path: '/pages/points/points' },
    { key: 'complaintList', icon: '/images/icons/complaint-list.png', text: '投诉公示', path: '/pages/complaint-list/complaint-list' },
    { key: 'messages', icon: '/images/icons/messages.png', text: '消息中心', path: '/pages/messages/messages' },
    { key: 'merchant', icon: '/images/icons/merchant.png', text: '商户认证', path: '/pages/merchant/merchant' },
];

const MAP_MARKERS = COMMUNITY_MAP.markers.map(marker => Object.assign({}, marker, {
    callout: { content: marker.title, display: 'BYCLICK', padding: 6, borderRadius: 6 },
}));

Page({
    data: {
        weather: WEATHER,
        communities: [],
        communityIndex: 0,
        community: '',
        communityShort: '',
        communityMenuOpen: false,
        authState: 'checking',
        identity: guestIdentity(),
        features: [],
        mapCenter: COMMUNITY_MAP.center,
        mapScale: COMMUNITY_MAP.scale,
        mapMarkers: MAP_MARKERS,
        mapCircles: COMMUNITY_MAP.circles,
        announcements: [],
    },

    onLoad() {
        this.applyFeatures(guestIdentity());
    },

    onShow() {
        const communities = COMMUNITIES;
        const index = wx.getStorageSync('communityIndex') || 0;
        const safeIndex = index >= 0 && index < communities.length ? index : 0;
        this.setData({
            communities: communities,
            communityIndex: safeIndex,
            community: communities[safeIndex],
            communityShort: communityShort(communities[safeIndex]),
        });
        this.loadAnnouncements();
        this.refreshIdentity();
    },

    // 登录态变化后重新判身份并刷新板块（登录在「我的」页完成，回到首页自动生效）
    async refreshIdentity() {
        const session = await restoreAuth(this);
        const identity = session ? await resolveIdentity(session) : guestIdentity();
        this.applyFeatures(identity);
    },

    applyFeatures(identity) {
        const keys = ROLE_FEATURE_KEYS[identity.key] || ROLE_FEATURE_KEYS.guest;
        const features = keys.map(key => ALL_FEATURES.find(item => item.key === key)).filter(Boolean);
        this.setData({ identity: identity, features: features });
    },

    async loadAnnouncements() {
        const result = await cloud.database
            .from('announcements')
            .select('id,title,content')
            .eq('active', true)
            .order('created_at', { ascending: false })
            .limit(5);
        if (result.error) {
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            announcements: rows.map(row => ({
                id: row.id,
                text: row.title + (row.content ? '｜' + row.content : ''),
            })),
        });
    },

    toggleCommunityMenu() {
        this.setData({ communityMenuOpen: !this.data.communityMenuOpen });
    },

    pickCommunity(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (!Number.isInteger(index) || index < 0 || index >= this.data.communities.length) {
            return;
        }
        wx.setStorageSync('communityIndex', index);
        this.setData({
            communityIndex: index,
            community: this.data.communities[index],
            communityShort: communityShort(this.data.communities[index]),
            communityMenuOpen: false,
        });
    },

    handleFeatureTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        const feature = this.data.features[index];
        if (!feature) {
            return;
        }
        wx.navigateTo({
            url: feature.path,
            fail: () => {
                wx.showToast({ title: '页面暂未开放', icon: 'none' });
            },
        });
    },

    goStaff() {
        wx.navigateTo({
            url: '/pages/staff/staff',
            fail: () => wx.showToast({ title: '页面暂未开放', icon: 'none' }),
        });
    },

    goConsole() {
        wx.navigateTo({
            url: '/pages/console/console',
            fail: () => wx.showToast({ title: '页面暂未开放', icon: 'none' }),
        });
    },

    onMapMarkerTap(event) {
        const markerId = event.detail && event.detail.markerId;
        const marker = COMMUNITY_MAP.markers.find(item => item.id === markerId);
        if (marker) {
            wx.showToast({ title: marker.title, icon: 'none' });
        }
    },

    openNavigation() {
        const target = COMMUNITY_MAP.navTarget || COMMUNITY_MAP.center;
        wx.openLocation({
            latitude: target.latitude,
            longitude: target.longitude,
            name: target.name || '新南社区党群服务中心',
            address: target.address || '东莞市黄江镇·新南社区',
            scale: 15,
        });
    },
});
