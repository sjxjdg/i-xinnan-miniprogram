// 停车场：车位余量（管理员维护）、住户车辆登记、月卡申请、临时停车缴费
const { COMMUNITIES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, addPoints, toMessage } = require('../../utils/auth');

const HOURLY_RATE = 5;   // 临时停车 5 元/小时
const DAILY_CAP = 40;    // 单次封顶 40 元
const MONTHLY_PRICE = 300; // 月卡 300 元/月

const PARK_STATUS_CLASS = {
    '停车中': 'badge-progress',
    '待支付': 'badge-pending',
    '已支付': 'badge-done',
};
const CARD_STATUS_CLASS = {
    '待审核': 'badge-pending',
    '已通过': 'badge-done',
    '已驳回': 'badge-rejected',
};

// 车牌校验：普通牌 7 位 / 新能源 8 位（汉字开头）
function isValidPlate(plate) {
    return /^[\u4e00-\u9fa5][A-HJ-NP-Z][A-HJ-NP-Z0-9]{5,6}$/.test(plate);
}

Page({
    data: {
        authState: 'checking',
        communities: COMMUNITIES,
        communityIndex: 0,
        spaceRows: [],
        vehicles: [],
        cards: [],
        records: [],
        // 车辆登记表单
        plateInput: '',
        vehicleCommunityIndex: 0,
        adding: false,
        // 月卡表单
        monthOptions: [1, 2, 3, 6, 12],
        monthIndex: 0,
        cardPlateIndex: 0,
        cardPrice: MONTHLY_PRICE,
        cardSubmitting: false,
        // 临时停车
        entryPlateIndex: 0,
        entryCommunityIndex: 0,
        entering: false,
        payingId: null,
        loading: true,
        error: '',
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadAll();
            } else {
                this.setData({ loading: false });
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) this.loadAll();
        });
    },

    /* ===== 数据加载 ===== */
    async loadAll() {
        this.setData({ loading: true, error: '' });
        const [spaceRes, vehicleRes, cardRes, recordRes] = await Promise.all([
            cloud.database.from('parking_info').select('id,community,total_spaces,free_spaces,note,updated_at').order('community', { ascending: true }).limit(20),
            cloud.database.from('parking_vehicles').select('id,plate_no,community,owner_name,created_at').order('created_at', { ascending: false }).limit(20),
            cloud.database.from('parking_cards').select('id,plate_no,community,months,amount,status,approver_note,reviewed_at,created_at').order('created_at', { ascending: false }).limit(20),
            cloud.database.from('parking_records').select('id,plate_no,community,entry_at,exit_at,hours,amount,status,paid_at,created_at').order('created_at', { ascending: false }).limit(30),
        ]);
        if (spaceRes.error) {
            this.setData({ loading: false, error: toMessage(spaceRes.error, '停车信息加载失败'), spaceRows: [] });
            return;
        }
        const fmtTime = iso => (iso ? iso.slice(5, 16).replace('T', ' ') : '');
        this.setData({
            loading: false,
            spaceRows: (Array.isArray(spaceRes.data) ? spaceRes.data : []).map(row => ({
                id: row.id,
                community: row.community,
                total: row.total_spaces,
                free: row.free_spaces,
                note: row.note || '',
                full: row.free_spaces <= 0,
                updated: fmtTime(row.updated_at),
            })),
            vehicles: (Array.isArray(vehicleRes.data) ? vehicleRes.data : []).map(row => ({
                id: row.id,
                plate: row.plate_no,
                community: row.community,
                owner: row.owner_name || '',
                date: (row.created_at || '').slice(0, 10),
            })),
            cards: (Array.isArray(cardRes.data) ? cardRes.data : []).map(row => ({
                id: row.id,
                plate: row.plate_no,
                community: row.community,
                months: row.months,
                amount: row.amount,
                status: row.status,
                statusClass: CARD_STATUS_CLASS[row.status] || 'badge-pending',
                note: row.approver_note || '',
                date: (row.created_at || '').slice(0, 10),
            })),
            records: (Array.isArray(recordRes.data) ? recordRes.data : []).map(row => ({
                id: row.id,
                plate: row.plate_no,
                community: row.community,
                entryIso: row.entry_at,
                entry: fmtTime(row.entry_at),
                exit: row.exit_at ? fmtTime(row.exit_at) : '',
                hours: row.hours || '',
                amount: row.amount,
                status: row.status,
                statusClass: PARK_STATUS_CLASS[row.status] || 'badge-pending',
            })),
        }, () => {
            // 有车时同步月卡/临停表单的车牌选项
            const plates = this.data.vehicles.map(item => item.plate);
            this.setData({
                cardPlateIndex: Math.min(this.data.cardPlateIndex, Math.max(plates.length - 1, 0)),
                entryPlateIndex: Math.min(this.data.entryPlateIndex, Math.max(plates.length - 1, 0)),
            });
        });
    },

    plateOptions() {
        return this.data.vehicles.map(item => item.plate);
    },

    /* ===== 车辆登记 ===== */
    handlePlateInput(event) {
        this.setData({ plateInput: event.detail.value.toUpperCase() });
    },

    onVehicleCommunityChange(event) {
        this.setData({ vehicleCommunityIndex: Number(event.detail.value) });
    },

    async handleAddVehicle() {
        if (this.data.adding) return;
        const plate = (this.data.plateInput || '').trim();
        if (!isValidPlate(plate)) {
            wx.showToast({ title: '请输入正确车牌，如 粤S12345', icon: 'none' });
            return;
        }
        this.setData({ adding: true });
        const insert = await cloud.database
            .from('parking_vehicles')
            .insert({
                plate_no: plate,
                community: COMMUNITIES[this.data.vehicleCommunityIndex],
            })
            .select('id');
        this.setData({ adding: false });
        if (insert.error) {
            const msg = toMessage(insert.error, '登记失败');
            wx.showToast({ title: /duplicate|unique/i.test(msg) ? '该车牌已登记过' : msg, icon: 'none' });
            return;
        }
        wx.showToast({ title: '登记成功', icon: 'success' });
        this.setData({ plateInput: '' });
        this.loadAll();
    },

    async handleRemoveVehicle(event) {
        const id = event.currentTarget.dataset.id;
        const vehicle = this.data.vehicles.find(item => item.id === id);
        if (!vehicle) return;
        const confirmed = await new Promise(resolve => {
            wx.showModal({ title: '删除车辆', content: '确定删除 ' + vehicle.plate + ' 的登记吗？', success: res => resolve(!!res.confirm) });
        });
        if (!confirmed) return;
        const del = await cloud.database.from('parking_vehicles').delete().eq('id', id).select('id');
        if (del.error) {
            wx.showToast({ title: toMessage(del.error, '删除失败'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '已删除', icon: 'success' });
        this.loadAll();
    },

    /* ===== 月卡 ===== */
    onMonthChange(event) {
        const monthIndex = Number(event.detail.value);
        this.setData({ monthIndex: monthIndex, cardPrice: this.data.monthOptions[monthIndex] * MONTHLY_PRICE });
    },

    onCardPlateChange(event) {
        this.setData({ cardPlateIndex: Number(event.detail.value) });
    },

    async handleApplyCard() {
        if (this.data.cardSubmitting) return;
        const plates = this.plateOptions();
        if (plates.length === 0) {
            wx.showToast({ title: '请先在上方登记车辆', icon: 'none' });
            return;
        }
        const plate = plates[this.data.cardPlateIndex];
        const months = this.data.monthOptions[this.data.monthIndex];
        const confirmed = await new Promise(resolve => {
            wx.showModal({
                title: '申请月卡',
                content: plate + ' · ' + months + ' 个月 · 金额 ¥' + (months * MONTHLY_PRICE) + '，提交后由管理员审核',
                success: res => resolve(!!res.confirm),
            });
        });
        if (!confirmed) return;
        this.setData({ cardSubmitting: true });
        const vehicle = this.data.vehicles.find(item => item.plate === plate);
        const insert = await cloud.database
            .from('parking_cards')
            .insert({
                plate_no: plate,
                community: vehicle ? vehicle.community : COMMUNITIES[0],
                months: months,
                amount: months * MONTHLY_PRICE,
            })
            .select('id');
        this.setData({ cardSubmitting: false });
        if (insert.error) {
            wx.showToast({ title: toMessage(insert.error, '申请失败'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '已提交审核', icon: 'success' });
        this.loadAll();
    },

    /* ===== 临时停车 ===== */
    onEntryPlateChange(event) {
        this.setData({ entryPlateIndex: Number(event.detail.value) });
    },

    onEntryCommunityChange(event) {
        this.setData({ entryCommunityIndex: Number(event.detail.value) });
    },

    async handleEntry() {
        if (this.data.entering) return;
        const plates = this.plateOptions();
        if (plates.length === 0) {
            wx.showToast({ title: '请先登记车辆', icon: 'none' });
            return;
        }
        const plate = plates[this.data.entryPlateIndex];
        const active = this.data.records.find(item => item.plate === plate && item.status === '停车中');
        if (active) {
            wx.showToast({ title: plate + ' 已在场，无需重复入场', icon: 'none' });
            return;
        }
        this.setData({ entering: true });
        const insert = await cloud.database
            .from('parking_records')
            .insert({
                plate_no: plate,
                community: COMMUNITIES[this.data.entryCommunityIndex],
                entry_at: new Date().toISOString(),
                status: '停车中',
            })
            .select('id');
        this.setData({ entering: false });
        if (insert.error) {
            wx.showToast({ title: toMessage(insert.error, '入场登记失败'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '入场登记成功', icon: 'success' });
        this.loadAll();
    },

    // 出场结算：按小时计费（不足 1 小时按 1 小时），单次封顶
    async handleExit(event) {
        const id = event.currentTarget.dataset.id;
        const record = this.data.records.find(item => item.id === id);
        if (!record || record.status !== '停车中') return;
        const entryAt = new Date(record.entryIso).getTime();
        const hours = Math.max(1, Math.ceil((Date.now() - entryAt) / 3600000));
        const amount = Math.min(hours * HOURLY_RATE, DAILY_CAP);
        const confirmed = await new Promise(resolve => {
            wx.showModal({
                title: '出场结算',
                content: record.plate + ' 共停放 ' + hours + ' 小时，费用 ¥' + amount + '（¥' + HOURLY_RATE + '/小时，封顶 ¥' + DAILY_CAP + '）',
                success: res => resolve(!!res.confirm),
            });
        });
        if (!confirmed) return;
        const update = await cloud.database
            .from('parking_records')
            .update({ exit_at: new Date().toISOString(), hours: hours, amount: amount, status: '待支付' })
            .eq('id', id)
            .eq('status', '停车中')
            .select('id');
        if (update.error || !Array.isArray(update.data) || update.data.length === 0) {
            wx.showToast({ title: '结算未成功，请重试', icon: 'none' });
        } else {
            wx.showToast({ title: '已出闸，请缴费', icon: 'success' });
        }
        this.loadAll();
    },

    async handlePay(event) {
        const id = event.currentTarget.dataset.id;
        if (this.data.payingId) return;
        const record = this.data.records.find(item => item.id === id);
        if (!record || record.status !== '待支付') return;
        const confirmed = await new Promise(resolve => {
            wx.showModal({
                title: '确认缴费',
                content: record.plate + ' 停车 ' + record.hours + ' 小时，金额 ¥' + record.amount,
                success: res => resolve(!!res.confirm),
            });
        });
        if (!confirmed) return;
        this.setData({ payingId: id });
        const update = await cloud.database
            .from('parking_records')
            .update({ status: '已支付', paid_at: new Date().toISOString() })
            .eq('id', id)
            .eq('status', '待支付')
            .select('id');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (affected.length === 0) {
            wx.showToast({ title: '缴费未成功，请重试', icon: 'none' });
        } else {
            await addPoints(20, '停车缴费');
            wx.showToast({ title: '缴费成功，积分 +20', icon: 'success' });
        }
        this.setData({ payingId: null });
        this.loadAll();
    },
});
