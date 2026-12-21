// 商户认证：提交店铺资料 → 管理员后台审核 → 已认证解锁商户板块
const { restoreAuth, toMessage } = require('../../utils/auth');
const { cloud } = require('../../utils/cloud');

const CATEGORIES = ['餐饮美食', '生活服务', '日用百货', '便民维修', '其他'];

const STATUS_CLASS = {
    '待审核': 'badge-pending',
    '已认证': 'badge-done',
    '已驳回': 'badge-rejected',
};

Page({
    data: {
        authState: 'checking',
        categories: CATEGORIES,
        categoryIndex: 0,
        shopName: '',
        contact: '',
        phone: '',
        address: '',
        submitting: false,
        formError: '',
        myMerchant: null,
        statusClass: '',
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadMyMerchant(session);
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadMyMerchant(session);
            }
        });
    },

    async loadMyMerchant(session) {
        const result = await cloud.database
            .from('merchants')
            .select('shop_name,category,contact,phone,address,status,reviewer_note,created_at')
            .eq('owner_id', String(session.user.id))
            .order('created_at', { ascending: false })
            .limit(1);
        if (result.error) {
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        if (rows.length === 0) {
            this.setData({ myMerchant: null, statusClass: '' });
            return;
        }
        const row = rows[0];
        this.setData({
            myMerchant: {
                shopName: row.shop_name || '',
                category: row.category || '',
                contact: row.contact || '',
                phone: row.phone || '',
                address: row.address || '',
                status: row.status || '待审核',
                reviewerNote: row.reviewer_note || '',
                date: (row.created_at || '').slice(0, 10),
            },
            statusClass: STATUS_CLASS[row.status] || 'badge-pending',
        });
    },

    onCategoryChange(event) {
        this.setData({ categoryIndex: Number(event.detail.value) });
    },
    handleShopName(event) {
        this.setData({ shopName: event.detail.value, formError: '' });
    },
    handleContact(event) {
        this.setData({ contact: event.detail.value, formError: '' });
    },
    handlePhone(event) {
        this.setData({ phone: event.detail.value, formError: '' });
    },
    handleAddress(event) {
        this.setData({ address: event.detail.value, formError: '' });
    },

    async handleSubmit() {
        if (this.data.submitting) {
            return;
        }
        const shopName = (this.data.shopName || '').trim();
        const contact = (this.data.contact || '').trim();
        const phone = (this.data.phone || '').trim();
        if (!shopName) {
            this.setData({ formError: '请填写店铺名称' });
            return;
        }
        if (!contact) {
            this.setData({ formError: '请填写联系人' });
            return;
        }
        if (!/^1\d{10}$/.test(phone)) {
            this.setData({ formError: '请填写正确的 11 位手机号' });
            return;
        }
        this.setData({ submitting: true, formError: '' });
        const result = await cloud.database.from('merchants').insert({
            shop_name: shopName,
            category: CATEGORIES[this.data.categoryIndex],
            contact: contact,
            phone: phone,
            address: (this.data.address || '').trim(),
            status: '待审核',
        }).select('id');
        this.setData({ submitting: false });
        if (result.error) {
            this.setData({ formError: toMessage(result.error, '提交失败，请重试') });
            return;
        }
        wx.showToast({ title: '已提交，等待管理员审核', icon: 'none' });
        this.setData({ shopName: '', contact: '', phone: '', address: '' });
        this.loadMyMerchant(this.data.session);
    },
});
