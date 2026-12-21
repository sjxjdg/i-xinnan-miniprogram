// A8 电子凭证卡包：兑换凭据码 + 住户认证凭证 + 家庭户凭证聚合
const { cloud } = require('../../utils/cloud');
const { restoreAuth } = require('../../utils/auth');
const pointsLib = require('../../utils/points');

Page({
    data: {
        authState: 'checking',
        loading: false,
        codes: [],
        pendingCount: 0,
        certifications: [],
        household: null,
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
        const uid = String(session.user.id);
        const [redeemResult, residentResult] = await Promise.all([
            cloud.database.from('redemptions')
                .select('id,goods_name,points_cost,redeem_code,status,created_at')
                .eq('owner_id', uid)
                .order('created_at', { ascending: false })
                .limit(30),
            cloud.database.from('residents')
                .select('id,community,room,name,status,face_status')
                .eq('owner_id', uid)
                .order('created_at', { ascending: false })
                .limit(20),
        ]);
        const codes = (redeemResult.error ? [] : (redeemResult.data || [])).map(row => ({
            id: 'r' + row.id,
            kind: '兑换凭据',
            title: row.goods_name || '兑换商品',
            value: row.redeem_code || '',
            sub: (row.points_cost || 0) + ' 积分 · ' + (row.created_at || '').slice(0, 10),
            status: row.status || '待核销',
            statusClass: (row.status === '已核销' || row.status === '无需核销') ? 'badge-done' : 'badge-pending',
            copyable: !!row.redeem_code && row.status === '待核销',
        }));
        const certifications = (residentResult.error ? [] : (residentResult.data || [])).map(row => ({
            id: 'c' + row.id,
            kind: '住户认证',
            title: row.community + ' ' + row.room,
            value: row.name || '',
            sub: '人脸 ' + (row.face_status || '未采集'),
            status: row.status || '',
            statusClass: row.status === '已认证' ? 'badge-done' : 'badge-pending',
            copyable: false,
        }));
        const residents = (residentResult.error ? [] : (residentResult.data || []))
            .filter(row => row.status === '已认证');
        const household = pointsLib.pickHousehold(residents);
        this.setData({
            loading: false,
            codes: codes,
            pendingCount: codes.filter(item => item.status === '待核销').length,
            certifications: certifications,
            household: household,
        });
    },

    copyCode(event) {
        const code = event.currentTarget.dataset.code;
        if (!code) {
            return;
        }
        wx.setClipboardData({
            data: code,
            success: () => wx.showToast({ title: '凭据码已复制', icon: 'success' }),
        });
    },

    copyHousehold() {
        const household = this.data.household;
        if (!household) {
            return;
        }
        const text = household.community + ' ' + household.room;
        wx.setClipboardData({
            data: text,
            success: () => wx.showToast({ title: '家庭户信息已复制', icon: 'success' }),
        });
    },

    goPoints() {
        wx.navigateTo({ url: '/pages/points/points' });
    },
});
