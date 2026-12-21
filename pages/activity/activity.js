// 社区活动：签到 + 签退都完成后自动发放积分
// 签到方式：扫工作人员后台展示的二维码（内容 XNAN|ACT|<活动id>|<IN|OUT>|<码>），或手动输入签到码
const { cloud } = require('../../utils/cloud');
const { restoreAuth, addPoints, toMessage } = require('../../utils/auth');

const QR_PREFIX = 'XNAN|ACT|';

// ISO 时间 → 'MM-DD HH:mm' 本地展示
function formatDateTime(iso) {
    const date = new Date(iso);
    if (isNaN(date.getTime())) {
        return '';
    }
    const pad = n => String(n).padStart(2, '0');
    return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

Page({
    data: {
        authState: 'checking',
        activities: [],
        loading: true,
        error: '',
        actingId: null,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadActivities();
            } else {
                this.setData({ loading: false });
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadActivities();
            }
        });
    },

    async loadActivities() {
        this.setData({ loading: true, error: '' });
        const session = this.data.session;
        const [activitiesResult, checkinsResult, signupsResult] = await Promise.all([
            cloud.database.from('activities')
                .select('id,title,points,checkin_code,checkout_code,status,created_at,activity_time,max_enrollment,signup_deadline,need_signup')
                .order('created_at', { ascending: false })
                .limit(20),
            cloud.database.from('activity_checkins')
                .select('activity_id,checkin_type')
                .eq('owner_id', session.user.id)
                .limit(100),
            cloud.database.from('activity_signups')
                .select('activity_id,owner_id')
                .limit(1000),
        ]);
        if (activitiesResult.error) {
            this.setData({ loading: false, error: toMessage(activitiesResult.error, '活动加载失败'), activities: [] });
            return;
        }
        const myCheckins = checkinsResult.error ? [] : (Array.isArray(checkinsResult.data) ? checkinsResult.data : []);
        const signups = signupsResult.error ? [] : (Array.isArray(signupsResult.data) ? signupsResult.data : []);
        const rows = Array.isArray(activitiesResult.data) ? activitiesResult.data : [];
        if (rows.length > 0) {
            // 诊断日志：确认服务端返回的行里是否带签到码字段（vConsole 可见）
            console.log('[XNAN] activity row:', JSON.stringify(rows[0]));
        }
        this.setData({
            loading: false,
            activities: rows.map(row => {
                const hasCheckin = myCheckins.some(c => c.activity_id === row.id && c.checkin_type === '签到');
                const hasCheckout = myCheckins.some(c => c.activity_id === row.id && c.checkin_type === '签退');
                const mySignups = signups.filter(s => s.activity_id === row.id);
                const hasSignup = mySignups.some(s => s.owner_id === session.user.id);
                const signupCount = mySignups.length;
                const maxEnrollment = row.max_enrollment || 0;
                const deadlinePassed = row.signup_deadline ? new Date(row.signup_deadline).getTime() < Date.now() : false;
                const signupFull = maxEnrollment > 0 && signupCount >= maxEnrollment;
                const needSignup = !!row.need_signup;
                return {
                    id: row.id,
                    title: row.title,
                    points: row.points,
                    checkinCode: row.checkin_code,
                    checkoutCode: row.checkout_code,
                    status: row.status || '进行中',
                    statusClass: row.status === '已结束' ? 'badge-done' : 'badge-progress',
                    activityTimeText: row.activity_time ? formatDateTime(row.activity_time) : '',
                    maxEnrollment: maxEnrollment,
                    signupDeadlineText: row.signup_deadline ? formatDateTime(row.signup_deadline) : '',
                    needSignup: needSignup,
                    hasSignup: hasSignup,
                    signupCount: signupCount,
                    signupClosed: deadlinePassed,
                    signupFull: signupFull,
                    canSignup: needSignup && !hasSignup && !deadlinePassed && !signupFull && row.status !== '已结束',
                    hasCheckin: hasCheckin,
                    hasCheckout: hasCheckout,
                    completed: hasCheckin && hasCheckout,
                };
            }),
        });
    },

    // 报名活动：写入 activity_signups（唯一索引防重复）
    async signup(event) {
        const id = event.currentTarget.dataset.id;
        const activity = this.data.activities.find(item => item.id === id);
        if (!activity || !activity.canSignup) {
            return;
        }
        if (activity.signupFull) {
            wx.showToast({ title: '报名人数已满', icon: 'none' });
            return;
        }
        if (activity.signupClosed) {
            wx.showToast({ title: '报名已截止', icon: 'none' });
            return;
        }
        this.setData({ actingId: id + 'signup' });
        const session = this.data.session;
        const insert = await cloud.database.from('activity_signups').insert({
            activity_id: id,
            owner_id: session.user.id,
            owner_name: (session.user.name || session.user.email || '住户'),
        }).select('id');
        this.setData({ actingId: null });
        if (insert.error) {
            const message = insert.error && /duplicate|unique/i.test(insert.error.message || '')
                ? '已报名过本活动'
                : toMessage(insert.error, '报名未成功，请重试');
            wx.showToast({ title: message, icon: 'none' });
            return;
        }
        wx.showToast({ title: '报名成功！活动当天记得签到', icon: 'success' });
        this.loadActivities();
    },

    // 取消报名（未截止时）
    async cancelSignup(event) {
        const id = event.currentTarget.dataset.id;
        const activity = this.data.activities.find(item => item.id === id);
        if (!activity || !activity.hasSignup || activity.signupClosed || activity.hasCheckin) {
            return;
        }
        const confirmed = await new Promise(resolve => {
            wx.showModal({ title: '取消报名', content: '确定取消报名「' + activity.title + '」？', success: res => resolve(!!res.confirm) });
        });
        if (!confirmed) {
            return;
        }
        const del = await cloud.database.from('activity_signups')
            .delete()
            .eq('activity_id', id)
            .eq('owner_id', this.data.session.user.id);
        if (del.error) {
            wx.showToast({ title: toMessage(del.error, '取消未成功'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '已取消报名', icon: 'none' });
        this.loadActivities();
    },

    // 点击签到/签退：先尝试扫码，取消则转手动输入签到码
    handleSign(event) {
        const { id, type } = event.currentTarget.dataset;
        wx.scanCode({
            onlyFromCamera: false,
            success: res => this.applyScanned(id, type, res.result),
            fail: () => this.promptManualCode(id, type),
        });
    },

    applyScanned(activityId, type, raw) {
        const text = (raw || '').trim();
        if (text.indexOf(QR_PREFIX) === 0) {
            const parts = text.split('|');
            // XNAN|ACT|<活动id>|<IN|OUT>|<签到码>
            const scannedType = parts[3] === 'OUT' ? '签退' : '签到';
            if (String(parts[2]) !== String(activityId) || scannedType !== type) {
                wx.showToast({ title: '二维码与当前操作不匹配', icon: 'none' });
                return;
            }
            this.doCheckin(activityId, type, parts[4] || '');
            return;
        }
        // 非约定格式二维码，把内容当作签到码尝试
        this.doCheckin(activityId, type, text);
    },

    promptManualCode(activityId, type) {
        wx.showModal({
            title: type === '签到' ? '输入活动签到码' : '输入活动签退码',
            editable: true,
            placeholderText: '工作人员界面会展示 6 位码（需基础库 ≥2.17.1，以官方文档核实）',
            success: res => {
                if (res.confirm && res.content) {
                    this.doCheckin(activityId, type, res.content.trim());
                }
            },
        });
    },

    async doCheckin(activityId, type, code) {
        const activity = this.data.activities.find(item => item.id === activityId);
        if (!activity || activity.status !== '进行中') {
            wx.showToast({ title: '活动不在进行中', icon: 'none' });
            return;
        }
        // 需报名的活动：未报名不能签到
        if (activity.needSignup && !activity.hasSignup) {
            wx.showToast({ title: '请先报名本活动，再签到', icon: 'none' });
            return;
        }
        const expected = type === '签到' ? activity.checkinCode : activity.checkoutCode;
        if (!activity.checkinCode) {
            wx.showToast({ title: '活动数据缺少签到码', icon: 'none' });
            return;
        }
        if (code !== expected) {
            wx.showToast({ title: type + '码不正确', icon: 'none' });
            return;
        }
        if (type === '签到' && activity.hasCheckin) {
            wx.showToast({ title: '本活动已签到，无需重复', icon: 'none' });
            return;
        }
        if (type === '签退' && !activity.hasCheckin) {
            wx.showToast({ title: '请先完成签到，再签退', icon: 'none' });
            return;
        }
        this.setData({ actingId: activityId + type });
        const insert = await cloud.database.from('activity_checkins').insert({
            activity_id: activityId,
            checkin_type: type,
            owner_name: (this.data.session.user.name || ''),
            points: 0,
        }).select('id');
        const affected = insert.error ? [] : Array.isArray(insert.data) ? insert.data : [];
        this.setData({ actingId: null });
        if (insert.error || affected.length === 0) {
            const message = insert.error && /duplicate|unique/i.test(insert.error.message || '')
                ? '本活动已' + type + '，无需重复'
                : toMessage(insert.error, type + '未成功，请重试');
            wx.showToast({ title: message, icon: 'none' });
            return;
        }
        // 签退成功 = 签到 + 签退完整参与 → 发放积分（仅此时发一次，重复签退会被唯一索引拦截）
        if (type === '签退') {
            const award = await addPoints(activity.points, '完整参与活动「' + activity.title + '」');
            if (award.error) {
                wx.showToast({ title: type + '成功，积分发放失败请联系工作人员', icon: 'none' });
            } else {
                wx.showToast({ title: '完整参与！积分 +' + activity.points, icon: 'success' });
            }
        } else {
            wx.showToast({ title: '签到成功，活动结束后记得签退', icon: 'none' });
        }
        this.loadActivities();
    },
});
