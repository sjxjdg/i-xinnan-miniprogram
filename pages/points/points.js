// 积分中心：家庭户积分、积分转赠（邮箱/手机号/房号）、转赠记录、待领取入账
const { COMMUNITIES } = require('../../utils/constants');
const { restoreAuth, getPoints, addPoints, toMessage } = require('../../utils/auth');
const { cloud } = require('../../utils/cloud');
const pointsLib = require('../../utils/points');

const TRANSFER_TYPES = ['邮箱', '手机号', '房号'];
const TYPE_KEYS = { '邮箱': 'email', '手机号': 'phone', '房号': 'room' };

// 积分相关入口统一收进积分中心，首页不再平铺
const POINT_SERVICES = [
    { key: 'mall', icon: '/images/icons/points.png', text: '积分商城', path: '/pages/mall/mall' },
    { key: 'activity', icon: '/images/icons/activity.png', text: '社区活动', path: '/pages/activity/activity' },
    { key: 'honor', icon: '/images/icons/honor.png', text: '积分红黑榜', path: '/pages/honor/honor' },
    { key: 'covenant', icon: '/images/icons/covenant.png', text: '居民公约', path: '/pages/covenant/covenant' },
    { key: 'rules', icon: '/images/icons/rules.png', text: '行为清单', path: '/pages/rules/rules' },
    { key: 'guide', icon: '/images/icons/guide.png', text: '办事指南', path: '/pages/guide/guide' },
    { key: 'wallet', icon: '/images/icons/wallet.png', text: '凭证卡包', path: '/pages/wallet/wallet' },
];

Page({
    data: {
        authState: 'checking',
        pointServices: POINT_SERVICES,
        communities: COMMUNITIES,
        transferTypes: TRANSFER_TYPES,
        typeIndex: 0,
        communityIndex: 0,
        toValue: '',
        amount: '',
        note: '',
        submitting: false,
        formError: '',
        // 积分概览
        myPoints: 0,
        household: null,
        householdTotal: null,
        houseRank: null,
        pendingCount: 0,
        // 转赠记录
        records: [],
        // 我的兑换记录（含取货凭据码）
        myRedemptions: [],
        // 积分明细流水
        pointRecords: [],
        loading: false,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadAll(session);
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadAll(session);
            }
        });
    },

    async loadAll(session) {
        this.setData({ loading: true });
        // 1) 领取属于我的待领取积分（活动加分、他人转赠均走此通道）
        const claimed = await pointsLib.claimPendingTransfers(session);
        if (claimed > 0) {
            wx.showToast({ title: '有 ' + claimed + ' 笔积分已入账', icon: 'none' });
        }
        // 2) 我的住户认证（家庭户口径）
        const myResidents = await pointsLib.loadMyResidents(session);
        const household = pointsLib.pickHousehold(myResidents);
        // 3) 积分与全社区归户统计
        const [pointsResult, stats] = await Promise.all([getPoints(), pointsLib.getHouseholdStats()]);
        let householdTotal = null;
        let houseRank = null;
        if (household && !stats.error) {
            const key = household.community + pointsLib.ROOM_SEPARATOR + household.room;
            householdTotal = stats.houseTotals[key] || 0;
            const found = stats.leaderboard.find(item => item.house === key);
            houseRank = found ? found.rank : null;
        }
        // 4) 我的转赠记录（发出的 + 收到的）
        const [sentResult, receivedResult] = await Promise.all([
            cloud.database.from('transfers').select('from_name,to_type,to_value,amount,note,status,created_at')
                .eq('from_owner', session.user.id).order('created_at', { ascending: false }).limit(20),
            cloud.database.from('transfers').select('from_name,to_type,to_value,amount,note,status,created_at')
                .eq('to_owner', session.user.id).order('created_at', { ascending: false }).limit(20),
        ]);
        const records = []
            .concat(sentResult.error ? [] : sentResult.data || [])
            .concat(receivedResult.error ? [] : receivedResult.data || [])
            .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
            .slice(0, 30)
            .map(row => ({
                toLabel: this.describeTarget(row.to_type, row.to_value),
                amount: row.amount,
                note: row.note || '',
                status: row.status || '',
                statusClass: row.status === '已领取' ? 'badge-done' : 'badge-pending',
                date: (row.created_at || '').slice(0, 10),
            }));
        // 5) 我的兑换记录（凭据码自查）与积分明细流水（住户端积分功能统一入口）
        const [redeemResult, flowResult] = await Promise.all([
            cloud.database.from('redemptions')
                .select('goods_name,points_cost,donated,redeem_code,status,created_at')
                .eq('owner_id', String(session.user.id))
                .order('created_at', { ascending: false })
                .limit(20),
            cloud.database.from('points_records')
                .select('delta,reason,created_at')
                .eq('owner_id', session.user.id)
                .order('created_at', { ascending: false })
                .limit(20),
        ]);
        const myRedemptions = redeemResult.error ? [] : (Array.isArray(redeemResult.data) ? redeemResult.data : []).map(row => ({
            goods: row.goods_name,
            cost: row.points_cost,
            donated: !!row.donated,
            code: row.redeem_code || '',
            status: row.status || '待核销',
            statusClass: (row.status === '已核销' || row.status === '无需核销') ? 'badge-done' : 'badge-pending',
            date: (row.created_at || '').slice(0, 10),
        }));
        // 待核销（还没领取）的排前面，并汇总待领取凭据码
        myRedemptions.sort((a, b) => {
            const pa = a.status === '待核销' ? 0 : 1;
            const pb = b.status === '待核销' ? 0 : 1;
            return pa !== pb ? pa - pb : (b.date || '').localeCompare(a.date || '');
        });
        const pendingCodes = myRedemptions.filter(item => item.code && item.status === '待核销').map(item => item.code);
        const pointRecords = flowResult.error ? [] : (Array.isArray(flowResult.data) ? flowResult.data : []).map(row => {
            const delta = Number(row.delta) || 0;
            return {
                delta: delta,
                deltaText: (delta > 0 ? '+' : '') + delta,
                deltaClass: delta >= 0 ? 'flow-in' : 'flow-out',
                reason: row.reason || '',
                date: (row.created_at || '').slice(0, 10),
            };
        });
        this.setData({
            loading: false,
            myPoints: pointsResult.error ? this.data.myPoints : pointsResult.total,
            household: household,
            householdTotal: householdTotal,
            houseRank: houseRank,
            records: records,
            myRedemptions: myRedemptions,
            pendingCount: pendingCodes.length,
            pendingCodesText: pendingCodes.join('、'),
            pointRecords: pointRecords,
        });
    },

    // 复制全部待领取凭据码
    copyPendingCodes() {
        if (!this.data.pendingCodesText) {
            return;
        }
        wx.setClipboardData({
            data: this.data.pendingCodesText,
            success: () => wx.showToast({ title: '已复制待领取码', icon: 'success' }),
        });
    },

    describeTarget(type, value) {
        if (type === 'email') {
            return '邮箱 ' + value;
        }
        if (type === 'phone') {
            return '手机 ' + value;
        }
        const parts = (value || '').split(pointsLib.ROOM_SEPARATOR);
        return parts.length === 2 ? parts[0] + ' ' + parts[1] : value;
    },

    /* ===== 快捷入口与凭据 ===== */
    goPointService(event) {
        const index = Number(event.currentTarget.dataset.index);
        const service = POINT_SERVICES[index];
        if (!service) {
            return;
        }
        wx.navigateTo({
            url: service.path,
            fail: () => wx.showToast({ title: '页面暂未开放', icon: 'none' }),
        });
    },

    goMall() {
        wx.navigateTo({ url: '/pages/mall/mall' });
    },

    goActivity() {
        wx.navigateTo({ url: '/pages/activity/activity' });
    },

    copyRedeemCode(event) {
        const code = event.currentTarget.dataset.code;
        if (!code) {
            return;
        }
        wx.setClipboardData({
            data: code,
            success: () => wx.showToast({ title: '凭据码已复制', icon: 'none' }),
        });
    },

    /* ===== 转赠表单 ===== */
    onTypeChange(event) {
        this.setData({ typeIndex: Number(event.detail.value), formError: '', toValue: '' });
    },

    onCommunityChange(event) {
        this.setData({ communityIndex: Number(event.detail.value), formError: '' });
    },

    handleToValue(event) {
        this.setData({ toValue: event.detail.value, formError: '' });
    },

    handleAmount(event) {
        this.setData({ amount: event.detail.value, formError: '' });
    },

    handleNote(event) {
        this.setData({ note: event.detail.value, formError: '' });
    },

    async handleSubmit() {
        if (this.data.submitting) {
            return;
        }
        const type = TYPE_KEYS[TRANSFER_TYPES[this.data.typeIndex]];
        const amount = Math.floor(Number(this.data.amount));
        let toValue = (this.data.toValue || '').trim();
        if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toValue)) {
            this.setData({ formError: '请输入正确的接收人邮箱' });
            return;
        }
        if (type === 'phone' && !/^1\d{10}$/.test(toValue)) {
            this.setData({ formError: '请输入正确的 11 位手机号（需对方已完成住户认证）' });
            return;
        }
        if (type === 'room') {
            toValue = COMMUNITIES[this.data.communityIndex] + pointsLib.ROOM_SEPARATOR + toValue;
            if (!toValue.split(pointsLib.ROOM_SEPARATOR)[1]) {
                this.setData({ formError: '请输入对方房号，如 2 栋 301' });
                return;
            }
        }
        if (!Number.isFinite(amount) || amount <= 0) {
            this.setData({ formError: '请输入要转赠的积分数量' });
            return;
        }
        if (amount > this.data.myPoints) {
            this.setData({ formError: '积分不足，当前可用 ' + this.data.myPoints + ' 分' });
            return;
        }
        this.setData({ submitting: true, formError: '' });
        const session = this.data.session;
        const myName = (session && session.user && session.user.name) || (session && session.user && session.user.email) || '邻居';
        // 1) 写转赠单；2) 立即扣减我的积分（对方领取后入账）
        const transfer = await pointsLib.createTransfer({
            fromName: myName,
            toType: type,
            toValue: toValue,
            amount: amount,
            note: (this.data.note || '').trim() || '积分转赠',
        });
        if (transfer.error) {
            this.setData({ submitting: false, formError: toMessage(transfer.error, '转赠失败，请重试') });
            return;
        }
        const deduct = await addPoints(-amount, '转赠积分给 ' + this.describeTarget(type, toValue));
        if (deduct.error) {
            this.setData({ submitting: false, formError: toMessage(deduct.error, '积分扣减失败，请重试') });
            return;
        }
        wx.showToast({ title: '转赠成功，待对方领取', icon: 'success' });
        this.setData({ submitting: false, toValue: '', amount: '', note: '' });
        this.loadAll(session);
    },
});
