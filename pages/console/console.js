// 工作人员独立后台：公告管理 / 活动管理（二维码签到）/ 积分管理（手动加分）/ 记录（兑换记录、排名导出）
const { COMMUNITIES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, toMessage } = require('../../utils/auth');
const pointsLib = require('../../utils/points');
const adminLib = require('../../utils/admin');
const drawQrcode = require('weapp-qrcode-canvas-2d');
const { normalizeRedeemCode, isValidRedeemCode } = require('../../utils/redeem-code');
const permLib = require('../../utils/perm');

const QR_PREFIX = 'XNAN|ACT|';
const AWARD_TYPES = ['邮箱', '手机号', '房号'];

// G1：内部管理端入口按「角色 × 模块」权限过滤（与页面内 gov.guard 使用同一份权限矩阵）
const GOV_ENTRIES = [
    { key: 'system', label: '系统管理', icon: '系', url: '/pages/gov/system/system', mod: 'system' },
    { key: 'ledger', label: '户籍台账', icon: '籍', url: '/pages/gov/ledger/ledger', mod: 'household' },
    { key: 'migration', label: '迁入迁出', icon: '迁', url: '/pages/gov/migration/migration', mod: 'migration' },
    { key: 'stats', label: '人口统计', icon: '统', url: '/pages/gov/stats/stats', mod: 'stats' },
    { key: 'insurance', label: '保险台账', icon: '保', url: '/pages/gov/insurance/insurance', mod: 'household' },
];
const PARTY_ENTRIES = [
    { key: 'party', label: '党建台账', icon: '党', url: '/pages/party/party', mod: 'party' },
];
const LEAVE_ENTRIES = [
    { key: 'ot', label: '加班登记', icon: '加', url: '/pages/leave/leave?menu=overtime', mod: 'leave' },
    { key: 'leave', label: '休假申请', icon: '休', url: '/pages/leave/leave?menu=leave', mod: 'leave' },
    { key: 'summary', label: '假期台账', icon: '账', url: '/pages/leave/summary', mod: 'leave' },
];
const TYPE_KEYS = { '邮箱': 'email', '手机号': 'phone', '房号': 'room' };

function randomCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
}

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
        adminState: 'checking', // checking | approved | pending | none
        staffRoleLabel: '',
        canManageAdmins: false,
        govEntries: [],
        leaveEntries: [],
        partyEntries: [],
        activeTab: 'announcements', // announcements | activities | records | parking | admins（records=积分记录：加分+核销+兑换/排名）
        communities: COMMUNITIES,
        // 停车管理
        parkingSpaces: [],
        parkingCards: [],
        parkingRecords: [],
        // 管理员认证审批
        admins: [],
        // 公告
        announcements: [],
        annTitle: '',
        annContent: '',
        publishing: false,
        // 活动
        activities: [],
        actTitle: '',
        actPoints: '10',
        actMax: '',
        actDate: '',
        actTime: '',
        deadlineDate: '',
        deadlineTime: '',
        creating: false,
        qrShow: null, // { title, code, text }
        // 积分（手动加分）
        awardTypes: AWARD_TYPES,
        awardTypeIndex: 0,
        awardCommunityIndex: 0,
        awardValue: '',
        awardAmount: '',
        awardNote: '',
        awarding: false,
        awardError: '',
        awardResult: '',
        // 记录
        redemptions: [],
        leaderboard: [],
        loadingRecords: false,
        recordsError: '',
        // 凭据核销（输码自动匹配）
        redeemCodeInput: '',
        redeemCodeReady: false,
        redeemLooking: false,
        redeemVerifying: false,
        redeemSearched: false,
        redeemMatch: null,
        // 积分规则配置（A7）
        pointConfigs: [],
        configLoading: false,
        configError: '',
        // 消息中心推送（A4）
        notifyCategories: ['公示', '审核', '兑换', '系统'],
        notifyCategoryIndex: 0,
        notifyTitle: '',
        notifyContent: '',
        notifyLink: '',
        notifyRecipient: '',
        notifying: false,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.checkAdmin();
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.checkAdmin();
            }
        });
    },

    // 管理后台仅对已通过认证的管理员开放
    async checkAdmin() {
        this.setData({ adminState: 'checking' });
        const status = await adminLib.getMyAdminStatus(this.data.session);
        this.setData({ adminState: status });
        if (status === 'approved') {
            // G1：按角色权限矩阵过滤「内部管理」入口
            const ctx = await permLib.loadPerms(this.data.session);
            this._perm = ctx;
            this.setData({
                staffRoleLabel: ctx.roleLabel || '',
                canManageAdmins: permLib.can(ctx, 'system', 'write'),
                govEntries: GOV_ENTRIES.filter(x => permLib.can(ctx, x.mod, 'read')),
                leaveEntries: LEAVE_ENTRIES.filter(x => permLib.can(ctx, x.mod, 'read')),
                partyEntries: PARTY_ENTRIES.filter(x => permLib.can(ctx, x.mod, 'read')),
            });
            this.loadAll();
        }
    },

    async loadAll() {
        this.loadAnnouncements();
        this.loadActivities();
        this.loadRecords();
        this.loadParking();
        this.loadAdmins();
        this.loadPointConfigs();
    },

    /* ================= 管理员认证审批 ================= */
    async loadAdmins() {
        const result = await cloud.database.from('admins')
            .select('id,user_id,name,status,created_at,reviewed_at')
            .order('created_at', { ascending: false })
            .limit(50);
        if (result.error) {
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            admins: rows.map(row => ({
                id: row.id,
                name: row.name || '工作人员',
                status: row.status || '待审核',
                statusClass: row.status === '已通过' ? 'badge-done' : (row.status === '已驳回' ? 'badge-rejected' : 'badge-pending'),
                date: (row.created_at || '').slice(0, 10),
            })),
        });
    },

    async reviewAdmin(event) {
        // G1：管理员审批会写入 admins 角色/状态，需「系统管理」编辑权限
        if (!this.data.canManageAdmins) {
            wx.showToast({ title: permLib.denyMessage(this._perm, '系统管理', 'write'), icon: 'none', duration: 2500 });
            return;
        }
        const id = event.currentTarget.dataset.id;
        const action = event.currentTarget.dataset.action; // approve | reject
        const status = action === 'approve' ? '已通过' : '已驳回';
        const update = await cloud.database.from('admins')
            .update({ status: status, reviewed_at: new Date().toISOString() })
            .eq('id', id)
            .select('id,status');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        wx.showToast({
            title: update.error || affected.length === 0 ? '操作未成功' : (status === '已通过' ? '已通过认证' : '已驳回'),
            icon: update.error || affected.length === 0 ? 'none' : 'success',
        });
        this.loadAdmins();
    },

    switchTab(event) {
        const tab = event.currentTarget.dataset.tab;
        this.setData({ activeTab: tab });
        if (tab === 'rules') {
            this.loadPointConfigs();
        }
    },

    /* ================= 消息中心推送（A4） ================= */
    onNotifyCategoryChange(event) {
        this.setData({ notifyCategoryIndex: Number(event.detail.value) });
    },

    handleNotifyTitle(event) {
        this.setData({ notifyTitle: event.detail.value });
    },

    handleNotifyContent(event) {
        this.setData({ notifyContent: event.detail.value });
    },

    handleNotifyLink(event) {
        this.setData({ notifyLink: event.detail.value });
    },

    handleNotifyRecipient(event) {
        this.setData({ notifyRecipient: event.detail.value });
    },

    async publishNotification() {
        if (this.data.notifying) {
            return;
        }
        const title = (this.data.notifyTitle || '').trim();
        if (!title) {
            wx.showToast({ title: '请输入消息标题', icon: 'none' });
            return;
        }
        this.setData({ notifying: true });
        const recipient = (this.data.notifyRecipient || '').trim() || 'all';
        const result = await cloud.database.from('notifications').insert({
            recipient: recipient,
            category: this.data.notifyCategories[this.data.notifyCategoryIndex],
            title: title,
            content: (this.data.notifyContent || '').trim(),
            link: (this.data.notifyLink || '').trim(),
        }).select('id');
        if (result.error) {
            this.setData({ notifying: false });
            wx.showToast({ title: toMessage(result.error, '发布失败，请检查管理员权限'), icon: 'none' });
            return;
        }
        wx.showToast({ title: recipient === 'all' ? '已推送到消息中心' : '已定向推送', icon: 'success' });
        this.setData({ notifying: false, notifyTitle: '', notifyContent: '', notifyLink: '', notifyRecipient: '' });
    },

    /* ================= 积分规则配置（A7） ================= */
    async loadPointConfigs() {
        this.setData({ configLoading: true, configError: '' });
        const result = await cloud.database.from('point_config')
            .select('id,config_key,label,config_value,unit,description')
            .order('id', { ascending: true })
            .limit(50);
        if (result.error) {
            this.setData({ configLoading: false, configError: toMessage(result.error, '积分规则加载失败') });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            configLoading: false,
            pointConfigs: rows.map(row => ({
                id: row.id,
                key: row.config_key,
                label: row.label,
                value: String(row.config_value == null ? '' : row.config_value),
                unit: row.unit || '',
                description: row.description || '',
            })),
        });
    },

    handleConfigValue(event) {
        const id = Number(event.currentTarget.dataset.id);
        const value = event.detail.value;
        const configs = this.data.pointConfigs.map(item => item.id === id ? Object.assign({}, item, { value: value }) : item);
        this.setData({ pointConfigs: configs });
    },

    async saveConfig(event) {
        const id = Number(event.currentTarget.dataset.id);
        const item = this.data.pointConfigs.find(row => row.id === id);
        if (!item) {
            return;
        }
        const value = (item.value || '').trim();
        if (value === '') {
            wx.showToast({ title: '配置值不能为空', icon: 'none' });
            return;
        }
        const result = await cloud.database.from('point_config')
            .update({ config_value: value, updated_at: new Date().toISOString() })
            .eq('id', id)
            .select('id');
        const updated = result.error ? [] : (Array.isArray(result.data) ? result.data : []);
        if (updated.length === 0) {
            wx.showToast({ title: toMessage(result.error, '保存失败，请检查管理员权限'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '已保存', icon: 'success' });
        this.loadPointConfigs();
    },

    /* ================= 停车管理 ================= */
    async loadParking() {
        const [spaceRes, cardRes, recordRes] = await Promise.all([
            cloud.database.from('parking_info').select('id,community,total_spaces,free_spaces,updated_at').order('community', { ascending: true }).limit(20),
            cloud.database.from('parking_cards').select('id,plate_no,community,months,amount,status,reviewed_at,created_at').order('created_at', { ascending: false }).limit(30),
            cloud.database.from('parking_records').select('id,plate_no,community,entry_at,exit_at,hours,amount,status').order('created_at', { ascending: false }).limit(30),
        ]);
        if (spaceRes.error) {
            return;
        }
        const fmtTime = iso => (iso ? iso.slice(5, 16).replace('T', ' ') : '');
        this.setData({
            parkingSpaces: (Array.isArray(spaceRes.data) ? spaceRes.data : []).map(row => ({
                id: row.id,
                community: row.community,
                total: row.total_spaces,
                free: row.free_spaces,
                updated: fmtTime(row.updated_at),
            })),
            parkingCards: (Array.isArray(cardRes.data) ? cardRes.data : []).map(row => ({
                id: row.id,
                plate: row.plate_no,
                community: row.community,
                months: row.months,
                amount: row.amount,
                status: row.status,
                statusClass: row.status === '已通过' ? 'badge-done' : (row.status === '已驳回' ? 'badge-rejected' : 'badge-pending'),
                reviewed: fmtTime(row.reviewed_at),
            })),
            parkingRecords: (Array.isArray(recordRes.data) ? recordRes.data : []).map(row => ({
                id: row.id,
                plate: row.plate_no,
                community: row.community,
                range: fmtTime(row.entry_at) + (row.exit_at ? ' → ' + fmtTime(row.exit_at) : ' 入场'),
                hours: row.hours || '',
                amount: row.amount || '',
                status: row.status,
                statusClass: row.status === '已支付' ? 'badge-done' : (row.status === '待支付' ? 'badge-pending' : 'badge-progress'),
            })),
        });
    },

    // 修改剩余车位：输入框失焦即保存
    async handleSpaceSave(event) {
        const id = event.currentTarget.dataset.id;
        const value = parseInt(event.detail.value, 10);
        const row = this.data.parkingSpaces.find(item => item.id === id);
        if (!row || !Number.isFinite(value) || value < 0 || value > row.total || value === row.free) {
            this.loadParking(); // 非法输入回显原值
            return;
        }
        const update = await cloud.database
            .from('parking_info')
            .update({ free_spaces: value, updated_at: new Date().toISOString() })
            .eq('id', id)
            .select('id');
        if (update.error) {
            wx.showToast({ title: toMessage(update.error, '保存失败'), icon: 'none' });
            this.loadParking();
            return;
        }
        wx.showToast({ title: '已保存', icon: 'success' });
        this.loadParking();
    },

    async handleCardReview(event) {
        const id = event.currentTarget.dataset.id;
        const action = event.currentTarget.dataset.action;
        const status = action === 'approve' ? '已通过' : '已驳回';
        const update = await cloud.database
            .from('parking_cards')
            .update({ status: status, reviewed_at: new Date().toISOString() })
            .eq('id', id)
            .eq('status', '待审核')
            .select('id');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        wx.showToast({
            title: update.error || affected.length === 0 ? '操作未成功' : (status === '已通过' ? '月卡已通过' : '已驳回'),
            icon: update.error || affected.length === 0 ? 'none' : 'success',
        });
        this.loadParking();
    },

    /* ================= 公告管理 ================= */
    async loadAnnouncements() {
        const result = await cloud.database.from('announcements')
            .select('id,title,content,active,created_at')
            .order('created_at', { ascending: false })
            .limit(30);
        if (result.error) {
            wx.showToast({ title: toMessage(result.error, '公告加载失败'), icon: 'none' });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            announcements: rows.map(row => ({
                id: row.id,
                title: row.title,
                content: row.content || '',
                active: !!row.active,
                date: (row.created_at || '').slice(0, 10),
            })),
        });
    },

    handleAnnTitle(event) {
        this.setData({ annTitle: event.detail.value });
    },

    handleAnnContent(event) {
        this.setData({ annContent: event.detail.value });
    },

    async publishAnnouncement() {
        if (this.data.publishing) {
            return;
        }
        const title = (this.data.annTitle || '').trim();
        if (title === '') {
            wx.showToast({ title: '请填写公告标题', icon: 'none' });
            return;
        }
        this.setData({ publishing: true });
        const session = this.data.session;
        const insert = await cloud.database.from('announcements').insert({
            title: title,
            content: (this.data.annContent || '').trim(),
            active: true,
            created_by: (session && session.user && session.user.email) || '',
        }).select('id');
        this.setData({ publishing: false });
        if (insert.error) {
            wx.showToast({ title: toMessage(insert.error, '发布失败'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '公告已发布', icon: 'success' });
        this.setData({ annTitle: '', annContent: '' });
        this.loadAnnouncements();
    },

    async toggleAnnouncement(event) {
        const { id, active } = event.currentTarget.dataset;
        await cloud.database.from('announcements').update({ active: !active }).eq('id', id).select('id');
        this.loadAnnouncements();
    },

    async removeAnnouncement(event) {
        const id = event.currentTarget.dataset.id;
        const confirmed = await new Promise(resolve => {
            wx.showModal({ title: '删除公告', content: '删除后不可恢复，确定？', success: res => resolve(!!res.confirm) });
        });
        if (!confirmed) {
            return;
        }
        await cloud.database.from('announcements').delete().eq('id', id);
        this.loadAnnouncements();
    },

    /* ================= 活动管理 ================= */
    async loadActivities() {
        const [activitiesResult, checkinsResult, signupsResult] = await Promise.all([
            cloud.database.from('activities')
                .select('id,title,points,checkin_code,checkout_code,status,created_at,activity_time,max_enrollment,signup_deadline,need_signup')
                .order('created_at', { ascending: false })
                .limit(20),
            cloud.database.from('activity_checkins')
                .select('activity_id,checkin_type')
                .limit(500),
            cloud.database.from('activity_signups')
                .select('activity_id,owner_name')
                .limit(1000),
        ]);
        if (activitiesResult.error) {
            wx.showToast({ title: toMessage(activitiesResult.error, '活动加载失败'), icon: 'none' });
            return;
        }
        const checkins = checkinsResult.error ? [] : (Array.isArray(checkinsResult.data) ? checkinsResult.data : []);
        const signups = signupsResult.error ? [] : (Array.isArray(signupsResult.data) ? signupsResult.data : []);
        const rows = Array.isArray(activitiesResult.data) ? activitiesResult.data : [];
        this.setData({
            activities: rows.map(row => ({
                id: row.id,
                title: row.title,
                points: row.points,
                checkinCode: row.checkin_code,
                checkoutCode: row.checkout_code,
                status: row.status || '进行中',
                activityTimeText: row.activity_time ? formatDateTime(row.activity_time) : '',
                maxEnrollment: row.max_enrollment || 0,
                signupDeadlineText: row.signup_deadline ? formatDateTime(row.signup_deadline) : '',
                needSignup: !!row.need_signup,
                signupCount: signups.filter(s => s.activity_id === row.id).length,
                signupNames: signups.filter(s => s.activity_id === row.id).map(s => s.owner_name || '住户').slice(0, 10).join('、'),
                checkinCount: checkins.filter(c => c.activity_id === row.id && c.checkin_type === '签到').length,
                checkoutCount: checkins.filter(c => c.activity_id === row.id && c.checkin_type === '签退').length,
            })),
        });
    },

    handleActTitle(event) {
        this.setData({ actTitle: event.detail.value });
    },

    handleActPoints(event) {
        this.setData({ actPoints: event.detail.value });
    },

    handleActMax(event) {
        this.setData({ actMax: event.detail.value });
    },

    // 活动时间 / 报名截止：date + time 两个 picker
    onActDateChange(event) {
        this.setData({ actDate: event.detail.value });
    },

    onActTimeChange(event) {
        this.setData({ actTime: event.detail.value });
    },

    onDeadlineDateChange(event) {
        this.setData({ deadlineDate: event.detail.value });
    },

    onDeadlineTimeChange(event) {
        this.setData({ deadlineTime: event.detail.value });
    },

    // 本地时间字符串 → ISO（东八区）；未填返回 null
    toIso(dateStr, timeStr) {
        if (!dateStr || !timeStr) {
            return null;
        }
        return dateStr + 'T' + timeStr + ':00+08:00';
    },

    async createActivity() {
        if (this.data.creating) {
            return;
        }
        const title = (this.data.actTitle || '').trim();
        const points = Math.floor(Number(this.data.actPoints));
        if (title === '' || !Number.isFinite(points) || points <= 0) {
            wx.showToast({ title: '请填写活动名称和有效积分', icon: 'none' });
            return;
        }
        const maxRaw = Math.floor(Number(this.data.actMax));
        const maxEnrollment = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : null;
        const activityTime = this.toIso(this.data.actDate, this.data.actTime);
        const signupDeadline = this.toIso(this.data.deadlineDate, this.data.deadlineTime);
        if (signupDeadline && activityTime && signupDeadline > activityTime) {
            wx.showToast({ title: '报名截止时间不能晚于活动时间', icon: 'none' });
            return;
        }
        // 填了任一报名设置即要求先报名才能签到
        const needSignup = !!(maxEnrollment || signupDeadline);
        this.setData({ creating: true });
        const session = this.data.session;
        const insert = await cloud.database.from('activities').insert({
            title: title,
            points: points,
            checkin_code: randomCode(),
            checkout_code: randomCode(),
            status: '进行中',
            created_by: (session && session.user && session.user.email) || '',
            activity_time: activityTime,
            max_enrollment: maxEnrollment,
            signup_deadline: signupDeadline,
            need_signup: needSignup,
        }).select('id');
        this.setData({ creating: false });
        if (insert.error) {
            wx.showToast({ title: toMessage(insert.error, '创建失败'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '活动已创建', icon: 'success' });
        this.setData({ actTitle: '', actPoints: '10', actMax: '', actDate: '', actTime: '', deadlineDate: '', deadlineTime: '' });
        this.loadActivities();
    },

    async endActivity(event) {
        const id = event.currentTarget.dataset.id;
        const confirmed = await new Promise(resolve => {
            wx.showModal({ title: '结束活动', content: '结束后居民不能再签到签退，确定？', success: res => resolve(!!res.confirm) });
        });
        if (!confirmed) {
            return;
        }
        await cloud.database.from('activities').update({ status: '已结束' }).eq('id', id).select('id');
        this.loadActivities();
    },

    // 展示签到/签退二维码弹层（canvas-2d 绘制，内容为约定字符串，居民扫码或手动输码）
    showQr(event) {
        const { id, type } = event.currentTarget.dataset;
        const activity = this.data.activities.find(item => item.id === id);
        if (!activity) {
            return;
        }
        const code = type === '签到' ? activity.checkinCode : activity.checkoutCode;
        const text = QR_PREFIX + activity.id + '|' + (type === '签到' ? 'IN' : 'OUT') + '|' + code;
        this.setData({
            qrShow: {
                title: activity.title + ' · ' + type + '码 ' + code,
                code: code,
                text: text,
            },
        });
        // 等弹层 canvas 渲染完成再绘制
        wx.nextTick(() => this.drawActivityQr(text));
    },

    drawActivityQr(text) {
        const query = wx.createSelectorQuery().in(this);
        query.select('#qr-canvas')
            .fields({ node: true, size: true })
            .exec(async res => {
                if (!res || !res[0] || !res[0].node) {
                    return;
                }
                try {
                    await drawQrcode({
                        canvas: res[0].node,
                        canvasId: 'qr-canvas',
                        width: 260,
                        padding: 20,
                        background: '#ffffff',
                        foreground: '#000000',
                        text: text,
                    });
                } catch (e) {
                    // 二维码绘制失败时仍展示签到码，居民可手动输入
                }
            });
    },

    closeQr() {
        this.setData({ qrShow: null });
    },

    noop() {
        // 阻止冒泡占位
    },

    /* ================= 积分管理（手动加分） ================= */
    onAwardTypeChange(event) {
        this.setData({ awardTypeIndex: Number(event.detail.value), awardError: '', awardValue: '' });
    },

    onAwardCommunityChange(event) {
        this.setData({ awardCommunityIndex: Number(event.detail.value), awardError: '' });
    },

    handleAwardValue(event) {
        this.setData({ awardValue: event.detail.value, awardError: '' });
    },

    handleAwardAmount(event) {
        this.setData({ awardAmount: event.detail.value, awardError: '' });
    },

    handleAwardNote(event) {
        this.setData({ awardNote: event.detail.value, awardError: '' });
    },

    async submitAward() {
        if (this.data.awarding) {
            return;
        }
        const type = TYPE_KEYS[AWARD_TYPES[this.data.awardTypeIndex]];
        const amount = Math.floor(Number(this.data.awardAmount));
        let toValue = (this.data.awardValue || '').trim();
        if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toValue)) {
            this.setData({ awardError: '请输入正确的邮箱' });
            return;
        }
        if (type === 'phone' && !/^1\d{10}$/.test(toValue)) {
            this.setData({ awardError: '请输入正确的 11 位手机号' });
            return;
        }
        if (type === 'room') {
            toValue = COMMUNITIES[this.data.awardCommunityIndex] + pointsLib.ROOM_SEPARATOR + toValue;
            if (!toValue.split(pointsLib.ROOM_SEPARATOR)[1]) {
                this.setData({ awardError: '请输入房号，如 2 栋 301' });
                return;
            }
        }
        if (!Number.isFinite(amount) || amount <= 0) {
            this.setData({ awardError: '请输入加分数量' });
            return;
        }
        const note = (this.data.awardNote || '').trim() || '活动参与奖励';
        this.setData({ awarding: true, awardError: '' });
        const session = this.data.session;
        const insert = await pointsLib.createTransfer({
            fromName: '工作人员',
            toType: type,
            toValue: toValue,
            amount: amount,
            note: '活动加分：' + note,
        });
        this.setData({ awarding: false });
        if (insert.error) {
            this.setData({ awardError: toMessage(insert.error, '加分失败，请重试') });
            return;
        }
        this.setData({
            awardResult: '已创建加分单：' + this.describeTarget(type, toValue) + ' +' + amount + ' 分（对方打开「积分中心」自动入账）',
            awardValue: '',
            awardAmount: '',
            awardNote: '',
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

    /* ================= 记录（兑换记录 / 排名 / 导出） ================= */
    async loadRecords() {
        this.setData({ loadingRecords: true, recordsError: '' });
        const [redemptionsResult, stats] = await Promise.all([
            cloud.database.from('redemptions')
                // 凭据码不下发到工作人员端：核销时由住户出示、数据库比对（id 用于定位记录，不涉码）
                .select('id,owner_name,goods_name,points_cost,donated,status,created_at')
                .order('created_at', { ascending: false })
                .limit(100),
            pointsLib.getHouseholdStats(),
        ]);
        if (redemptionsResult.error) {
            this.setData({ loadingRecords: false, recordsError: toMessage(redemptionsResult.error, '兑换记录加载失败') });
            return;
        }
        const rows = Array.isArray(redemptionsResult.data) ? redemptionsResult.data : [];
        const leaderboard = stats.error ? [] : stats.leaderboard.slice(0, 20);
        this.setData({
            loadingRecords: false,
            redemptions: rows.map(row => ({
                id: row.id,
                owner: row.owner_name || '—',
                goods: row.goods_name,
                cost: row.points_cost,
                donated: !!row.donated,
                status: row.status || '待核销',
                statusClass: (row.status === '已核销' || row.status === '无需核销') ? 'badge-done' : 'badge-pending',
                date: (row.created_at || '').slice(0, 10),
            })),
            leaderboard: leaderboard.map(item => ({
                house: (item.house || '').split(pointsLib.ROOM_SEPARATOR).join(' '),
                total: item.total,
                rank: item.rank,
            })),
        });
    },

    /* ===== 凭据核销（输码自动匹配） ===== */
    handleRedeemCodeInput(event) {
        const code = normalizeRedeemCode(event.detail.value);
        this.setData({ redeemCodeInput: code, redeemCodeReady: isValidRedeemCode(code), redeemSearched: false, redeemMatch: null });
    },

    // 输入兑换码查找对应兑换记录（新码 8 位字母数字，历史 6 位数字码仍兼容）
    async lookupRedeemCode() {
        const code = this.data.redeemCodeInput;
        if (!isValidRedeemCode(code) || this.data.redeemLooking) {
            return;
        }
        this.setData({ redeemLooking: true, redeemSearched: false, redeemMatch: null });
        const result = await cloud.database.from('redemptions')
            .select('id,owner_name,goods_name,points_cost,donated,status,created_at')
            .eq('redeem_code', code)
            .order('created_at', { ascending: false })
            .limit(1);
        this.setData({ redeemLooking: false });
        if (result.error) {
            wx.showToast({ title: toMessage(result.error, '查找失败，请重试'), icon: 'none' });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        if (rows.length === 0) {
            this.setData({ redeemSearched: true, redeemMatch: null });
            return;
        }
        const row = rows[0];
        this.setData({
            redeemSearched: true,
            redeemMatch: {
                id: row.id,
                owner: row.owner_name || '—',
                goods: row.goods_name,
                cost: row.points_cost,
                donated: !!row.donated,
                status: row.status || '待核销',
                statusClass: (row.status === '已核销' || row.status === '无需核销') ? 'badge-done' : 'badge-pending',
            },
        });
    },

    // 确认核销：数据库端再校验一次码与状态，防止重复核销
    async confirmRedeemMatch() {
        const item = this.data.redeemMatch;
        if (!item || item.status !== '待核销' || this.data.redeemVerifying) {
            return;
        }
        this.setData({ redeemVerifying: true });
        const session = this.data.session;
        const update = await cloud.database.from('redemptions')
            .update({
                status: '已核销',
                verified_at: new Date().toISOString(),
                verified_by: (session && session.user && session.user.email) || (session && session.user && String(session.user.id)) || '管理员',
            })
            .eq('id', item.id)
            .eq('redeem_code', this.data.redeemCodeInput)
            .eq('status', '待核销')
            .select('id,status');
        this.setData({ redeemVerifying: false });
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (update.error) {
            wx.showToast({ title: toMessage(update.error, '核销未成功，请重试'), icon: 'none' });
        } else if (affected.length === 0) {
            wx.showToast({ title: '核销未成功（记录状态已变化）', icon: 'none' });
        } else {
            wx.showToast({ title: '已核销，可发放物品', icon: 'success' });
            this.setData({ redeemCodeInput: '', redeemCodeReady: false, redeemSearched: false, redeemMatch: null });
            this.loadRecords();
        }
    },

    // 导出 CSV 到剪贴板（微信端无服务端文件生成，粘贴到 Excel 即可用；文件导出为待办）
    exportRedemptions() {
        const lines = ['日期,住户,商品,积分,类型,核销状态'];
        for (const item of this.data.redemptions) {
            lines.push([item.date, item.owner, item.goods, item.cost, item.donated ? '捐赠' : '自领', item.status].join(','));
        }
        this.copyCsv(lines, '兑换记录');
    },

    exportLeaderboard() {
        const lines = ['排名,家庭户,总积分'];
        for (const item of this.data.leaderboard) {
            lines.push([item.rank, item.house, item.total].join(','));
        }
        this.copyCsv(lines, '积分排名');
    },

    copyCsv(lines, label) {
        if (lines.length <= 1) {
            wx.showToast({ title: '暂无数据可导出', icon: 'none' });
            return;
        }
        wx.setClipboardData({
            data: lines.join('\n'),
            success: () => wx.showToast({ title: label + '已复制，粘贴到 Excel 即可', icon: 'none' }),
        });
    },
});
