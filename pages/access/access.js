const { COMMUNITIES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, toMessage } = require('../../utils/auth');

const STATUS_CLASS = {
    '待生效': 'badge-pending',
    '生效中': 'badge-progress',
    '已过期': 'badge-done',
};

Page({
    data: {
        authState: 'checking',
        communities: COMMUNITIES,
        communityIndex: 0,
        visitorName: '',
        visitorPhone: '',
        plate: '',
        visitDate: '',
        visits: [],
        loading: true,
        error: '',
        submitting: false,
        formError: '',
    },

    onLoad() {
        const date = new Date();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        this.setData({ visitDate: date.getFullYear() + '-' + month + '-' + day });
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadVisits();
            } else {
                this.setData({ loading: false });
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadVisits();
            }
        });
    },

    onCommunityChange(event) {
        this.setData({ communityIndex: Number(event.detail.value) });
    },

    onVisitDateChange(event) {
        this.setData({ visitDate: event.detail.value });
    },

    handleName(event) {
        this.setData({ visitorName: event.detail.value, formError: '' });
    },

    handlePhone(event) {
        this.setData({ visitorPhone: event.detail.value, formError: '' });
    },

    handlePlate(event) {
        this.setData({ plate: event.detail.value, formError: '' });
    },

    validate() {
        if ((this.data.visitorName || '').trim() === '') {
            return '请填写访客姓名';
        }
        if ((this.data.visitorPhone || '').trim() === '') {
            return '请填写访客手机号';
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
        // 通行码为演示生成规则：XN + 时间戳。对接门禁系统后由物业系统生成真码。
        const code = 'XN' + Date.now().toString().slice(-8);
        const insert = await cloud.database
            .from('visits')
            .insert({
                community: COMMUNITIES[this.data.communityIndex],
                visitor_name: this.data.visitorName.trim(),
                visitor_phone: this.data.visitorPhone.trim(),
                plate: this.data.plate.trim(),
                visit_date: this.data.visitDate,
                code: code,
                status: '待生效',
            })
            .select('id');
        if (insert.error) {
            this.setData({ submitting: false, formError: toMessage(insert.error, '提交失败，请稍后重试') });
            return;
        }
        this.setData({ submitting: false, visitorName: '', visitorPhone: '', plate: '' });
        wx.showToast({ title: '访客登记成功', icon: 'success' });
        this.loadVisits();
    },

    async loadVisits() {
        this.setData({ loading: true, error: '' });
        const result = await cloud.database
            .from('visits')
            .select('id,community,visitor_name,visitor_phone,plate,visit_date,code,status,created_at')
            .order('created_at', { ascending: false })
            .limit(50);
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '访客记录加载失败'), visits: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            loading: false,
            visits: rows.map(row => ({
                id: row.id,
                community: row.community,
                visitorName: row.visitor_name,
                plate: row.plate || '无车',
                visitDate: row.visit_date,
                code: row.code,
                status: row.status,
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
            })),
        });
    },

    handleCopyCode(event) {
        const code = event.currentTarget.dataset.code;
        wx.setClipboardData({
            data: code,
            success: () => wx.showToast({ title: '通行码已复制', icon: 'success' }),
        });
    },
});
