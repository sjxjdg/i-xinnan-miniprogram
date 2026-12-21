const { COMMUNITIES, POINT_RULES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, getPoints, addPoints, toMessage } = require('../../utils/auth');

function monthNow() {
    const date = new Date();
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + ' 月';
}

const STATUS_CLASS = {
    '待缴费': 'badge-pending',
    '已缴费': 'badge-done',
};

Page({
    data: {
        authState: 'checking',
        communities: COMMUNITIES,
        communityIndex: 0,
        room: '',
        myRooms: [],
        bills: [],
        points: 0,
        loading: true,
        error: '',
        generating: false,
        payingId: null,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadBills();
                this.loadMyRooms(session);
            } else {
                this.setData({ loading: false });
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadBills();
                this.loadMyRooms(session);
            }
        });
    },

    onCommunityChange(event) {
        this.setData({ communityIndex: Number(event.detail.value) });
    },

    handleRoom(event) {
        this.setData({ room: event.detail.value });
    },

    // 自动匹配住户认证绑定的房号（仅「已认证」记录，按小区+房号去重）
    async loadMyRooms(session) {
        if (!session || !session.user) {
            return;
        }
        const result = await cloud.database
            .from('residents')
            .select('community,room')
            .eq('owner_id', session.user.id)
            .eq('status', '已认证')
            .limit(20);
        if (result.error) {
            return; // 匹配失败不打扰缴费主流程，仍可手动填写
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        const seen = new Set();
        const myRooms = [];
        for (const row of rows) {
            const key = row.community + '|' + row.room;
            if (seen.has(key) || !row.room) {
                continue;
            }
            seen.add(key);
            myRooms.push({ community: row.community, room: row.room });
        }
        this.setData({ myRooms: myRooms });
    },

    // 点选认证房号：自动填入房号并联动小区选择器
    handlePickRoom(event) {
        const item = this.data.myRooms[Number(event.currentTarget.dataset.index)];
        if (!item) {
            return;
        }
        const communityIndex = this.data.communities.indexOf(item.community);
        this.setData({
            room: item.room,
            communityIndex: communityIndex >= 0 ? communityIndex : this.data.communityIndex,
        });
        wx.showToast({ title: '已填入认证房号', icon: 'none' });
    },

    // 演示账单：真实环境由物业系统对接生成，这里由居民手动生成一条演示账单
    async handleGenerate() {
        if (this.data.generating) {
            return;
        }
        const room = (this.data.room || '').trim();
        if (room === '') {
            wx.showToast({ title: '请填写房号，如 3 栋 1201', icon: 'none' });
            return;
        }
        this.setData({ generating: true });
        const insert = await cloud.database
            .from('bills')
            .insert({
                community: COMMUNITIES[this.data.communityIndex],
                room: room,
                item: '物业费（演示账单）',
                period: monthNow(),
                amount: 128.0,
                status: '待缴费',
            })
            .select('id');
        if (insert.error) {
            wx.showToast({ title: toMessage(insert.error, '生成失败'), icon: 'none' });
        }
        this.setData({ generating: false });
        this.loadBills();
    },

    async loadBills() {
        this.setData({ loading: true, error: '' });
        const [billsResult, pointsResult] = await Promise.all([
            cloud.database
                .from('bills')
                .select('id,community,room,item,period,amount,status,paid_at,created_at')
                .order('created_at', { ascending: false })
                .limit(50),
            getPoints(),
        ]);
        if (billsResult.error) {
            this.setData({ loading: false, error: toMessage(billsResult.error, '账单加载失败'), bills: [] });
            return;
        }
        const rows = Array.isArray(billsResult.data) ? billsResult.data : [];
        this.setData({
            loading: false,
            bills: rows.map(row => ({
                id: row.id,
                community: row.community,
                room: row.room,
                item: row.item,
                period: row.period,
                amount: row.amount,
                status: row.status,
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
                date: (row.created_at || '').slice(0, 10),
            })),
            points: pointsResult.error ? this.data.points : pointsResult.total,
        });
    },

    async handlePay(event) {
        const id = event.currentTarget.dataset.id;
        if (this.data.payingId) {
            return;
        }
        const bill = this.data.bills.find(item => item.id === id);
        if (!bill || bill.status === '已缴费') {
            return;
        }
        const confirmed = await new Promise(resolve => {
            wx.showModal({
                title: '确认缴费',
                content: bill.community + ' ' + bill.room + ' · ' + bill.item + ' ' + bill.period + '，金额 ¥' + bill.amount,
                success: res => resolve(!!res.confirm),
                fail: () => resolve(false),
            });
        });
        if (!confirmed) {
            return;
        }
        this.setData({ payingId: id });
        const update = await cloud.database
            .from('bills')
            .update({ status: '已缴费', paid_at: new Date().toISOString() })
            .eq('id', id)
            .select('id,status');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (update.error || affected.length === 0) {
            wx.showToast({ title: '缴费未成功，请重试', icon: 'none' });
        } else {
            await addPoints(POINT_RULES.payment, '物业缴费');
            wx.showToast({ title: '缴费成功，积分 +' + POINT_RULES.payment, icon: 'success' });
        }
        this.setData({ payingId: null });
        this.loadBills();
    },
});
