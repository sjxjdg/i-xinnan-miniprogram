const { COMMUNITIES, ROOMS, TIME_SLOTS, POINT_RULES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, addPoints, toMessage } = require('../../utils/auth');

function todayPlus(days) {
    const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
}

const STATUS_CLASS = {
    '待确认': 'badge-pending',
    '已确认': 'badge-done',
};

Page({
    data: {
        authState: 'checking',
        communities: COMMUNITIES,
        rooms: ROOMS,
        slots: TIME_SLOTS,
        communityIndex: 0,
        roomIndex: 0,
        slotIndex: -1,
        bookDate: todayPlus(1),
        minDate: todayPlus(0),
        maxDate: todayPlus(14),
        name: '',
        contact: '',
        bookings: [],
        loading: false,
        error: '',
        submitting: false,
        formError: '',
        bookingPoints: POINT_RULES.booking,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadBookings();
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadBookings();
            }
        });
    },

    onCommunityChange(event) {
        this.setData({ communityIndex: Number(event.detail.value) });
    },

    onRoomChange(event) {
        this.setData({ roomIndex: Number(event.detail.value) });
        this.loadBookings();
    },

    onDateChange(event) {
        this.setData({ bookDate: event.detail.value });
        this.loadBookings();
    },

    onSlotChange(event) {
        this.setData({ slotIndex: Number(event.detail.value), formError: '' });
    },

    handleName(event) {
        this.setData({ name: event.detail.value, formError: '' });
    },

    handleContact(event) {
        this.setData({ contact: event.detail.value, formError: '' });
    },

    validate() {
        if (this.data.slotIndex < 0) {
            return '请选择预约时段';
        }
        if ((this.data.name || '').trim() === '') {
            return '请填写预约人姓名';
        }
        if ((this.data.contact || '').trim() === '') {
            return '请填写联系电话';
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
        const room = ROOMS[this.data.roomIndex];
        const slot = TIME_SLOTS[this.data.slotIndex];

        // 先查重：同一功能室 + 同一日期 + 同一时段已被占用则拒绝
        const conflict = await cloud.database
            .from('bookings')
            .select('id')
            .match({ room: room, book_date: this.data.bookDate, time_slot: slot })
            .limit(1);
        if (conflict.error) {
            this.setData({ submitting: false, formError: toMessage(conflict.error, '查询预约状态失败，请重试') });
            return;
        }
        if (Array.isArray(conflict.data) && conflict.data.length > 0) {
            this.setData({ submitting: false, formError: '该时段已被预约，请换一个时段' });
            return;
        }

        const insert = await cloud.database
            .from('bookings')
            .insert({
                community: COMMUNITIES[this.data.communityIndex],
                room: room,
                book_date: this.data.bookDate,
                time_slot: slot,
                name: this.data.name.trim(),
                contact: this.data.contact.trim(),
                status: '待确认',
            })
            .select('id');
        if (insert.error) {
            this.setData({ submitting: false, formError: toMessage(insert.error, '预约失败，请稍后重试') });
            return;
        }
        await addPoints(POINT_RULES.booking, '功能室预约');
        this.setData({ submitting: false, name: '', contact: '', slotIndex: -1 });
        wx.showToast({ title: '预约成功，积分 +' + POINT_RULES.booking, icon: 'success' });
        this.loadBookings();
    },

    async loadBookings() {
        this.setData({ loading: true, error: '' });
        const result = await cloud.database
            .from('bookings')
            .select('id,community,room,book_date,time_slot,name,status,created_at')
            .match({ room: ROOMS[this.data.roomIndex], book_date: this.data.bookDate })
            .order('created_at', { ascending: false })
            .limit(50);
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '预约情况加载失败'), bookings: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            loading: false,
            bookings: rows.map(row => ({
                id: row.id,
                community: row.community,
                room: row.room,
                bookDate: row.book_date,
                timeSlot: row.time_slot,
                name: row.name,
                status: row.status,
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
            })),
        });
    },
});
