const { COMMUNITIES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, toMessage } = require('../../utils/auth');
const adminLib = require('../../utils/admin');

const STATUS_CLASS = {
    '待处理': 'badge-pending',
    '处理中': 'badge-progress',
    '已处理': 'badge-done',
    '待审批': 'badge-pending',
    '已批准': 'badge-done',
    '已驳回': 'badge-rejected',
    '待审核': 'badge-pending',
    '已认证': 'badge-done',
};

// 请休假共享层（L2/L4/L5）：天数口径、额度计算统一走 utils/leave.js
const leaveLib = require('../../utils/leave');
const approval = require('../../utils/approval');
const permLib = require('../../utils/perm');
const LEAVE_TYPES = leaveLib.LEAVE_TYPES;
const OT_DAYS = leaveLib.OT_DAYS;
const diffDays = leaveLib.diffDays;
const todayPlus = leaveLib.todayPlus;

Page({
    data: {
        authState: 'checking',
        adminState: 'checking', // checking | approved | pending | none
        applyName: '',
        applying: false,
        applyError: '',
        communities: COMMUNITIES,
        communityIndex: 0,
        activeTab: 'complaints', // complaints | leaves | residents | merchants | goods
        complaints: [],
        leaves: [],
        residents: [],
        // 商户认证审核
        merchants: [],
        // 积分商城管理
        goods: [],
        filteredGoods: [],
        goodsSearch: '',
        goodsNameHint: '',
        goodsCategories: ['日用品', '粮油副食', '家居清洁', '家电数码', '其他'],
        goodsCategoryIndex: 0,
        goodsName: '',
        goodsPoints: '',
        goodsStock: '',
        goodsDesc: '',
        editingGoodsId: null, // null=新增模式，非空=编辑该商品
        goodsSubmitting: false,
        loading: false,
        error: '',
        // 请假申请表单
        staffName: '',
        leaveTypes: LEAVE_TYPES,
        leaveTypeIndex: 0,
        leaveStart: todayPlus(0),
        leaveEnd: todayPlus(1),
        leaveDays: diffDays(todayPlus(0), todayPlus(1)),
        leaveReason: '',
        minDate: todayPlus(0),
        leaveSubmitting: false,
        leaveError: '',
        // 调休额度（已批准加班天数 - 已批准调休天数）
        compDays: null,
        // G1 角色权限：审批按钮仅对具备 leave:audit 的角色显示
        canAuditLeave: false,
        staffRoleLabel: '',
        // 加班登记
        overtimes: [],
        otDays: OT_DAYS,
        otDaysIndex: 0,
        otDate: todayPlus(0),
        otReason: '',
        otSubmitting: false,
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

    // 管理员认证通过后才能使用工作人员端
    async checkAdmin() {
        this.setData({ adminState: 'checking' });
        const status = await adminLib.getMyAdminStatus(this.data.session);
        this.setData({ adminState: status });
        if (status === 'approved') {
            // G1：加载角色权限（缓存 30s 级别，仅内存）
            const ctx = await permLib.loadPerms(this.data.session, true);
            this._perm = ctx;
            this.setData({
                canAuditLeave: permLib.can(ctx, 'leave', 'audit'),
                staffRoleLabel: ctx.roleLabel || '',
            });
            this.loadAll();
        }
    },

    handleApplyName(event) {
        this.setData({ applyName: event.detail.value, applyError: '' });
    },

    async submitAdminApply() {
        if (this.data.applying) {
            return;
        }
        const name = (this.data.applyName || '').trim();
        if (name === '') {
            this.setData({ applyError: '请填写姓名，便于管理员核对身份' });
            return;
        }
        this.setData({ applying: true, applyError: '' });
        const insert = await adminLib.applyAdmin(this.data.session, name);
        this.setData({ applying: false });
        if (insert.error) {
            const msg = toMessage(insert.error, '申请提交失败');
            this.setData({ applyError: msg.indexOf('duplicate') >= 0 || msg.indexOf('unique') >= 0 ? '已有申请记录，请等待管理员审核' : msg });
            return;
        }
        wx.showToast({ title: '申请已提交，等待管理员审核', icon: 'none' });
        this.setData({ adminState: 'pending' });
    },

    loadAll() {
        if (this.data.activeTab === 'complaints') {
            this.loadComplaints();
        } else if (this.data.activeTab === 'residents') {
            this.loadResidents();
        } else if (this.data.activeTab === 'merchants') {
            this.loadMerchants();
        } else if (this.data.activeTab === 'goods') {
            this.loadGoods();
        } else {
            this.loadLeaves();
        }
    },

    switchTab(event) {
        const tab = event.currentTarget.dataset.tab;
        if (tab === this.data.activeTab) {
            return;
        }
        this.setData({ activeTab: tab });
        this.loadAll();
    },

    goConsole() {
        wx.navigateTo({ url: '/pages/console/console' });
    },

    onCommunityChange(event) {
        const index = Number(event.detail.value);
        this.setData({ communityIndex: index });
        this.loadAll();
    },

    /* ===== 投诉处理 ===== */
    async loadComplaints() {
        this.setData({ loading: true, error: '' });
        let query = cloud.database
            .from('complaints')
            .select('id,owner_id,community,category,content,contact,status,reply,is_public,created_at')
            .order('created_at', { ascending: false })
            .limit(50);
        query = query.eq('community', COMMUNITIES[this.data.communityIndex]);
        const result = await query;
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '投诉加载失败'), complaints: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            loading: false,
            complaints: rows.map(row => ({
                id: row.id,
                category: row.category || '',
                content: row.content || '',
                contact: row.contact || '',
                status: row.status || '待处理',
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
                reply: row.reply || '',
                date: (row.created_at || '').slice(0, 10),
                isPublic: row.is_public === true,
                visibilityText: row.is_public === true ? '工作人员发布 · 公开公示' : '居民投诉 · 仅本人及工作人员可见',
            })),
        });
    },

    handleComplaintTap(event) {
        const id = event.currentTarget.dataset.id;
        const complaint = this.data.complaints.find(item => item.id === id);
        if (!complaint) {
            return;
        }
        wx.showActionSheet({
            itemList: ['标记为处理中', '标记为已处理', '回复居民'],
            success: res => {
                if (res.tapIndex === 0) {
                    this.updateComplaintStatus(id, '处理中');
                } else if (res.tapIndex === 1) {
                    this.updateComplaintStatus(id, '已处理');
                } else if (res.tapIndex === 2) {
                    this.replyComplaint(id);
                }
            },
        });
    },

    async updateComplaintStatus(id, status) {
        // 更新后带 .select()，RLS 拦截时返回空数组，可区分成功与失败
        const update = await cloud.database
            .from('complaints')
            .update({ status: status })
            .eq('id', id)
            .select('id,status');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (update.error || affected.length === 0) {
            wx.showToast({ title: toMessage(update.error, '更新未成功，请重试'), icon: 'none' });
        } else {
            wx.showToast({ title: '已更新', icon: 'success' });
        }
        this.loadComplaints();
    },

    async replyComplaint(id) {
        // editable 输入框需基础库 ≥2.17.1，以官方文档核实
        const reply = await new Promise(resolve => {
            wx.showModal({
                title: '回复居民',
                editable: true,
                placeholderText: '输入回复内容，居民可在「投诉公示」查看自己的投诉与回复',
                success: res => resolve(res.confirm ? (res.content || '') : null),
                fail: () => resolve(null),
            });
        });
        if (reply === null || reply.trim() === '') {
            return;
        }
        const update = await cloud.database
            .from('complaints')
            .update({ reply: reply.trim(), status: '处理中' })
            .eq('id', id)
            .select('id,reply');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (update.error || affected.length === 0) {
            wx.showToast({ title: toMessage(update.error, '回复未成功，请重试'), icon: 'none' });
        } else {
            wx.showToast({ title: '已回复', icon: 'success' });
        }
        this.loadComplaints();
    },

    /* ===== 休假管理 ===== */
    async loadLeaves() {
        this.setData({ loading: true, error: '' });
        const [leaveRes, otRes, rulesObj] = await Promise.all([
            cloud.database
                .from('leave_requests')
                .select('id,owner_id,staff_name,leave_type,community,start_date,end_date,reason,status,approver_note,created_at,duration_type,start_period,days')
                .order('created_at', { ascending: false })
                .limit(50),
            cloud.database
                .from('overtimes')
                .select('id,owner_id,staff_name,community,ot_date,days,reason,status,approver_note,created_at')
                .order('created_at', { ascending: false })
                .limit(50),
            leaveLib.loadRules(),
        ]);
        if (leaveRes.error || otRes.error) {
            this.setData({ loading: false, error: toMessage(leaveRes.error || otRes.error, '休假记录加载失败'), leaves: [], overtimes: [] });
            return;
        }
        const uid = String((this.data.session && this.data.session.user && this.data.session.user.id) || '');
        const leaveRows = Array.isArray(leaveRes.data) ? leaveRes.data : [];
        const otRows = Array.isArray(otRes.data) ? otRes.data : [];
        // 我的补休额度：统一走共享层（本人已批准加班 × 规则比例 − 本人已批准调休）
        const compDays = leaveLib.computeCompDays(uid, leaveRows, otRows, rulesObj.map);
        this.setData({
            loading: false,
            compDays: compDays,
            leaves: leaveRows.map(row => ({
                id: row.id,
                staffName: row.staff_name,
                leaveType: row.leave_type || '事假',
                community: row.community || '',
                range: (row.start_date || '') + ' ~ ' + (row.end_date || ''),
                days: row.days != null ? leaveLib.fmtDays(row.days) : diffDays(row.start_date, row.end_date),
                reason: row.reason || '',
                status: row.status,
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
                approverNote: row.approver_note || '',
                date: (row.created_at || '').slice(0, 10),
            })),
            overtimes: otRows.map(row => ({
                id: row.id,
                staffName: row.staff_name,
                community: row.community || '',
                otDate: row.ot_date || '',
                days: Number(row.days) || 0,
                reason: row.reason || '',
                status: row.status,
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
                approverNote: row.approver_note || '',
                date: (row.created_at || '').slice(0, 10),
            })),
        });
    },

    handleApprove(event) {
        return this.leaveAct('leave_requests', event.currentTarget.dataset.id, 'approve', '同意');
    },

    handleReject(event) {
        return this.leaveAct('leave_requests', event.currentTarget.dataset.id, 'reject', '人手紧张，请调整时间');
    },

    // G2：审批走引擎（按当前步骤逐级流转，全部通过才回写 已批准），不再直接改状态
    async leaveAct(bizTable, bizId, action, note) {
        if (!this.data.canAuditLeave) {
            wx.showToast({ title: '当前角色「' + (this.data.staffRoleLabel || '') + '」无请休假审批权限', icon: 'none' });
            return;
        }
        const u = this.data.user || {};
        const actor = {
            id: String((this.data.session && this.data.session.user && this.data.session.user.id) || ''),
            name: u.name || u.email || this.data.staffRoleLabel || '工作人员',
            role: (this._perm && this._perm.role) || 'clerk',
        };
        const r = await approval.actOnBiz(bizTable, bizId, action, note, actor);
        if (r.error) {
            wx.showToast({ title: toMessage(r.error, '审批未成功，请重试'), icon: 'none', duration: 2500 });
        } else if (r.done) {
            wx.showToast({ title: r.result || (action === 'approve' ? '已批准' : '已驳回'), icon: 'success' });
        } else {
            wx.showToast({ title: '本级已通过，流转至第 ' + r.nextStep + '/' + r.totalSteps + ' 级', icon: 'none', duration: 2500 });
        }
        this.loadLeaves();
    },

    /* ===== 住户认证审批 ===== */
    async loadResidents() {
        this.setData({ loading: true, error: '' });
        let query = cloud.database
            .from('residents')
            .select('id,community,room,name,phone,role,status,reviewer_note,face_status,created_at')
            .order('created_at', { ascending: false })
            .limit(50);
        query = query.eq('community', COMMUNITIES[this.data.communityIndex]);
        const result = await query;
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '住户申请加载失败'), residents: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            loading: false,
            residents: rows.map(row => ({
                id: row.id,
                community: row.community,
                room: row.room,
                name: row.name,
                phone: row.phone,
                role: row.role || '业主',
                status: row.status || '待审核',
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
                reviewerNote: row.reviewer_note || '',
                faceStatus: row.face_status || '未录入',
                date: (row.created_at || '').slice(0, 10),
            })),
        });
    },

    async handleResidentApprove(event) {
        await this.updateResident(event.currentTarget.dataset.id, '已认证', '信息核对无误');
    },

    async handleResidentReject(event) {
        const note = await new Promise(resolve => {
            wx.showModal({
                title: '驳回原因',
                editable: true,
                placeholderText: '如：房号与登记不符，请补充材料',
                success: res => resolve(res.confirm ? (res.content || '') : null),
                fail: () => resolve(null),
            });
        });
        if (note === null) {
            return;
        }
        await this.updateResident(event.currentTarget.dataset.id, '已驳回', note.trim() || '材料不全');
    },

    async updateResident(id, status, note) {
        // editable showModal 需基础库 ≥2.17.1，以官方文档核实
        const update = await cloud.database
            .from('residents')
            .update({ status: status, reviewer_note: note })
            .eq('id', id)
            .select('id,status');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (update.error || affected.length === 0) {
            wx.showToast({ title: toMessage(update.error, '操作未成功，请重试'), icon: 'none' });
        } else {
            wx.showToast({ title: status === '已认证' ? '已批准' : '已驳回', icon: 'success' });
        }
        this.loadResidents();
    },

    /* ===== 商户认证审核 ===== */
    async loadMerchants() {
        this.setData({ loading: true, error: '' });
        const result = await cloud.database
            .from('merchants')
            .select('id,shop_name,category,contact,phone,address,status,reviewer_note,created_at')
            .order('created_at', { ascending: false })
            .limit(50);
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '商户申请加载失败'), merchants: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        this.setData({
            loading: false,
            merchants: rows.map(row => ({
                id: row.id,
                shopName: row.shop_name || '',
                category: row.category || '',
                contact: row.contact || '',
                phone: row.phone || '',
                address: row.address || '',
                status: row.status || '待审核',
                statusClass: STATUS_CLASS[row.status] || 'badge-pending',
                reviewerNote: row.reviewer_note || '',
                date: (row.created_at || '').slice(0, 10),
            })),
        });
    },

    async handleMerchantApprove(event) {
        await this.updateMerchant(event.currentTarget.dataset.id, '已认证', '资料核对无误');
    },

    async handleMerchantReject(event) {
        const note = await new Promise(resolve => {
            wx.showModal({
                title: '驳回原因',
                editable: true,
                placeholderText: '如：店铺名称与营业执照不符，请重新填写',
                success: res => resolve(res.confirm ? (res.content || '') : null),
                fail: () => resolve(null),
            });
        });
        if (note === null) {
            return;
        }
        await this.updateMerchant(event.currentTarget.dataset.id, '已驳回', note.trim() || '资料不全');
    },

    async updateMerchant(id, status, note) {
        const update = await cloud.database
            .from('merchants')
            .update({ status: status, reviewer_note: note, reviewed_at: new Date().toISOString() })
            .eq('id', id)
            .select('id,status');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (update.error || affected.length === 0) {
            wx.showToast({ title: toMessage(update.error, '操作未成功，请重试'), icon: 'none' });
        } else {
            wx.showToast({ title: status === '已认证' ? '已认证' : '已驳回', icon: 'success' });
        }
        this.loadMerchants();
    },

    handleStaffName(event) {
        this.setData({ staffName: event.detail.value, leaveError: '' });
    },

    onLeaveTypeChange(event) {
        this.setData({ leaveTypeIndex: Number(event.detail.value) });
    },

    handleLeaveReason(event) {
        this.setData({ leaveReason: event.detail.value, leaveError: '' });
    },

    onLeaveStartChange(event) {
        this.setData({ leaveStart: event.detail.value, leaveDays: diffDays(event.detail.value, this.data.leaveEnd) });
    },

    onLeaveEndChange(event) {
        this.setData({ leaveEnd: event.detail.value, leaveDays: diffDays(this.data.leaveStart, event.detail.value) });
    },

    async handleLeaveSubmit() {
        if (this.data.leaveSubmitting) {
            return;
        }
        const staffName = (this.data.staffName || '').trim();
        if (staffName === '') {
            this.setData({ leaveError: '请填写请假人姓名' });
            return;
        }
        if (this.data.leaveEnd < this.data.leaveStart) {
            this.setData({ leaveError: '结束日期不能早于开始日期' });
            return;
        }
        const days = diffDays(this.data.leaveStart, this.data.leaveEnd);
        if (days <= 0) {
            this.setData({ leaveError: '请选择有效的休假日期' });
            return;
        }
        const leaveType = LEAVE_TYPES[this.data.leaveTypeIndex] || '事假';
        if (leaveType === '调休' && (this.data.compDays === null || days > this.data.compDays)) {
            this.setData({ leaveError: '调休额度不足：本次 ' + days + ' 天，剩余 ' + (this.data.compDays === null ? 0 : this.data.compDays) + ' 天，请先登记加班' });
            return;
        }
        this.setData({ leaveSubmitting: true, leaveError: '' });
        const insert = await cloud.database
            .from('leave_requests')
            .insert({
                staff_name: staffName,
                community: COMMUNITIES[this.data.communityIndex],
                leave_type: leaveType,
                start_date: this.data.leaveStart,
                end_date: this.data.leaveEnd,
                days: days,
                reason: (this.data.leaveReason || '').trim(),
                status: '待审批',
            })
            .select('id');
        if (insert.error) {
            this.setData({ leaveSubmitting: false, leaveError: toMessage(insert.error, '提交失败，请稍后重试') });
            return;
        }
        const newId = (Array.isArray(insert.data) && insert.data[0] && insert.data[0].id) || null;
        const uid = String((this.data.session && this.data.session.user && this.data.session.user.id) || '');
        if (newId) {
            await approval.createApproval({
                flowKey: 'leave', bizTable: 'leave_requests', bizId: newId,
                title: '休假申请 · ' + staffName, applicantName: staffName,
                applicant: { id: uid, role: (this._perm && this._perm.role) || 'clerk' },
                days: days, summary: leaveType + ' · ' + this.data.leaveStart + ' ~ ' + this.data.leaveEnd,
            });
        }
        this.setData({ leaveSubmitting: false, staffName: '', leaveReason: '' });
        wx.showToast({ title: '已提交，进入分级审批', icon: 'success' });
        this.loadLeaves();
    },

    /* ===== 加班登记（调休额度来源） ===== */
    onOtDateChange(event) {
        this.setData({ otDate: event.detail.value });
    },

    onOtDaysChange(event) {
        this.setData({ otDaysIndex: Number(event.detail.value) });
    },

    handleOtReason(event) {
        this.setData({ otReason: event.detail.value });
    },

    async handleOtSubmit() {
        if (this.data.otSubmitting) {
            return;
        }
        const staffName = (this.data.staffName || '').trim();
        if (staffName === '') {
            wx.showToast({ title: '请填写加班人姓名', icon: 'none' });
            return;
        }
        this.setData({ otSubmitting: true });
        const insert = await cloud.database
            .from('overtimes')
            .insert({
                staff_name: staffName,
                community: COMMUNITIES[this.data.communityIndex],
                ot_date: this.data.otDate,
                days: Number(OT_DAYS[this.data.otDaysIndex]) || 1,
                reason: (this.data.otReason || '').trim(),
                status: '待审批',
            })
            .select('id');
        this.setData({ otSubmitting: false });
        if (insert.error) {
            wx.showToast({ title: toMessage(insert.error, '加班登记失败，请稍后重试'), icon: 'none' });
            return;
        }
        const newOtId = (Array.isArray(insert.data) && insert.data[0] && insert.data[0].id) || null;
        const uid = String((this.data.session && this.data.session.user && this.data.session.user.id) || '');
        if (newOtId) {
            await approval.createApproval({
                flowKey: 'overtime', bizTable: 'overtimes', bizId: newOtId,
                title: '加班登记 · ' + staffName, applicantName: staffName,
                applicant: { id: uid, role: (this._perm && this._perm.role) || 'clerk' },
                days: Number(OT_DAYS[this.data.otDaysIndex]) || 1,
                summary: this.data.otDate + ' · ' + (Number(OT_DAYS[this.data.otDaysIndex]) || 1) + ' 天',
            });
        }
        this.setData({ otReason: '' });
        wx.showToast({ title: '加班已登记，进入分级审批', icon: 'success' });
        this.loadLeaves();
    },

    handleOtApprove(event) {
        return this.leaveAct('overtimes', event.currentTarget.dataset.id, 'approve', '加班确认，额度已累加');
    },

    handleOtReject(event) {
        return this.leaveAct('overtimes', event.currentTarget.dataset.id, 'reject', '加班记录不实或不予认定');
    },

    /* ===== 积分商城管理 ===== */
    async loadGoods() {
        this.setData({ loading: true, error: '' });
        const result = await cloud.database
            .from('goods')
            .select('id,name,points_cost,stock,description,category')
            .order('created_at', { ascending: false })
            .limit(50);
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '商品加载失败'), goods: [], filteredGoods: [] });
            return;
        }
        this.setData({
            loading: false,
            goods: (Array.isArray(result.data) ? result.data : []).map(row => ({
                id: row.id,
                name: row.name,
                category: row.category || '日用品',
                points: row.points_cost,
                stock: row.stock,
                desc: row.description || '',
            })),
        });
        this.applyGoodsFilter(this.data.goodsSearch);
    },

    // 名称归一化：忽略全角/半角标点差异、空格、大小写（用于重复检测与搜索）
    normalizeGoodsName(name) {
        return (name || '')
            .replace(/\s+/g, '')
            .toLowerCase()
            // 全角 ASCII 区（！（）：；？【】～等）转半角
            .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/[“”]/g, '"')
            .replace(/[‘’]/g, "'")
            .replace(/【/g, '[')
            .replace(/】/g, ']')
            .replace(/、/g, ',')
            .replace(/[—–]/g, '-');
    },

    // 按关键字过滤商品（匹配名称或分类，忽略大小写）
    applyGoodsFilter(search) {
        const keyword = this.normalizeGoodsName(search || '');
        const goods = this.data.goods;
        const filteredGoods = keyword === ''
            ? goods
            : goods.filter(row => this.normalizeGoodsName(row.name).includes(keyword) || (row.category || '').toLowerCase().includes(keyword));
        this.setData({ filteredGoods });
    },

    handleGoodsSearch(event) {
        const value = event.detail.value;
        this.setData({ goodsSearch: value });
        this.applyGoodsFilter(value);
    },

    // 名称重复检测：归一化后比对，返回提示文案，无重复返回空串（编辑时排除自身）
    checkGoodsNameHint(name) {
        const target = this.normalizeGoodsName(name);
        if (target === '') return '';
        const dup = this.data.goods.find(row => this.normalizeGoodsName(row.name) === target && row.id !== this.data.editingGoodsId);
        return dup ? '已存在同名商品「' + dup.name + '」，不能重复上架' : '';
    },

    handleGoodsName(event) {
        const value = event.detail.value;
        this.setData({ goodsName: value, goodsNameHint: this.checkGoodsNameHint(value) });
    },
    handleGoodsPoints(event) { this.setData({ goodsPoints: event.detail.value }); },
    handleGoodsStock(event) { this.setData({ goodsStock: event.detail.value }); },
    handleGoodsDesc(event) { this.setData({ goodsDesc: event.detail.value }); },
    onGoodsCategoryChange(event) { this.setData({ goodsCategoryIndex: Number(event.detail.value) }); },

    // 新增或保存修改（editingGoodsId 区分两种模式）
    async handleGoodsSubmit() {
        if (this.data.goodsSubmitting) return;
        const name = (this.data.goodsName || '').trim();
        const points = parseInt(this.data.goodsPoints, 10);
        const stock = parseInt(this.data.goodsStock, 10);
        if (name === '') { wx.showToast({ title: '请填写商品名称', icon: 'none' }); return; }
        const dupHint = this.checkGoodsNameHint(name);
        if (dupHint) { wx.showToast({ title: dupHint, icon: 'none' }); return; }
        if (!Number.isFinite(points) || points <= 0) { wx.showToast({ title: '兑换积分需为正整数', icon: 'none' }); return; }
        if (!Number.isFinite(stock) || stock < 0) { wx.showToast({ title: '库存需为不小于 0 的整数', icon: 'none' }); return; }
        const payload = {
            name: name,
            category: this.data.goodsCategories[this.data.goodsCategoryIndex],
            points_cost: points,
            stock: stock,
            description: (this.data.goodsDesc || '').trim(),
        };
        this.setData({ goodsSubmitting: true });
        const result = this.data.editingGoodsId
            ? await cloud.database.from('goods').update(payload).eq('id', this.data.editingGoodsId).select('id')
            : await cloud.database.from('goods').insert(payload).select('id');
        this.setData({ goodsSubmitting: false });
        if (result.error) {
            wx.showToast({ title: toMessage(result.error, '保存失败，请重试'), icon: 'none' });
            return;
        }
        wx.showToast({ title: this.data.editingGoodsId ? '商品已更新' : '商品已上架', icon: 'success' });
        this.resetGoodsForm();
        this.loadGoods();
    },

    // 点「编辑」把商品信息填进表单
    handleGoodsEdit(event) {
        const id = event.currentTarget.dataset.id;
        const item = this.data.goods.find(row => row.id === id);
        if (!item) return;
        const categoryIndex = this.data.goodsCategories.indexOf(item.category);
        this.setData({
            editingGoodsId: id,
            goodsName: item.name,
            goodsNameHint: '',
            goodsCategoryIndex: categoryIndex >= 0 ? categoryIndex : 0,
            goodsPoints: String(item.points),
            goodsStock: String(item.stock),
            goodsDesc: item.desc,
        });
        wx.pageScrollTo({ scrollTop: 0, duration: 200 });
    },

    handleGoodsCancelEdit() { this.resetGoodsForm(); },

    resetGoodsForm() {
        this.setData({ editingGoodsId: null, goodsName: '', goodsNameHint: '', goodsCategoryIndex: 0, goodsPoints: '', goodsStock: '', goodsDesc: '' });
    },

    async handleGoodsDelete(event) {
        const id = event.currentTarget.dataset.id;
        const item = this.data.goods.find(row => row.id === id);
        if (!item) return;
        const confirmed = await new Promise(resolve => {
            wx.showModal({ title: '删除商品', content: '确定下架「' + item.name + '」吗？删除后居民端立即不可见。', success: res => resolve(!!res.confirm) });
        });
        if (!confirmed) return;
        const del = await cloud.database.from('goods').delete().eq('id', id).select('id');
        if (del.error) {
            wx.showToast({ title: toMessage(del.error, '删除失败，请重试'), icon: 'none' });
            return;
        }
        wx.showToast({ title: '已下架删除', icon: 'success' });
        this.loadGoods();
    },
});
