// 请休假登记管理（内测需求 L1 独立板块 + L2 半天/超半天 + L4 加班审批通过才有效）
// 二级菜单：加班登记 / 休假申请；全员台账与额度规则在 pages/leave/summary（L5）
const { COMMUNITIES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const gov = require('../../utils/gov');
const leaveLib = require('../../utils/leave');
const approval = require('../../utils/approval');

const today = leaveLib.todayPlus(0);

Page({
    data: {
        authState: 'checking',
        adminState: 'checking',
        uid: '',
        loading: false,
        error: '',
        activeMenu: 'overtime', // overtime 加班登记 | leave 休假申请

        staffName: '',
        communities: COMMUNITIES,
        communityIndex: 0,

        // 加班登记（L4）
        overtimes: [],
        otDays: leaveLib.OT_DAYS,
        otDaysIndex: 0,
        otDate: today,
        otReason: '',
        otSubmitting: false,
        minDate: today,

        // 休假申请（L2）
        leaves: [],
        leaveTypes: leaveLib.LEAVE_TYPES,
        leaveTypeIndex: 0,
        durationTypes: leaveLib.DURATION_TYPES,
        durationIndex: 1, // 默认超半天
        startPeriods: leaveLib.PERIODS,
        startPeriodIndex: 0,
        leaveStart: today,
        leaveEnd: today,
        leaveDays: 1,
        leaveDaysText: '1',
        leaveReason: '',
        leaveSubmitting: false,
        leaveError: '',

        // 补休额度（共享层计算，只认已批准加班与已批准调休）
        compDays: null,
        compDaysText: '…',

        // G2 审批引擎：我的待办 + 审批权限（按角色）
        permState: 'checking',
        staffRoleLabel: '',
        canAudit: false,
        myTasks: [],
        taskBusy: false,
    },

    onLoad(options) {
        if (options && (options.menu === 'overtime' || options.menu === 'leave')) {
            this.setData({ activeMenu: options.menu });
        }
    },

    onShow() {
        // G1：需「请休假」模块读权限；审批按钮另需审（can_audit）权限
        gov.guard(this, 'leave', 'read').then(ok => {
            if (ok) {
                const uid = String((this.data.session && this.data.session.user && this.data.session.user.id) || '');
                this.setData({
                    uid: uid,
                    canAudit: gov.can(this._perm, 'leave', 'audit'),
                    staffRoleLabel: (this._perm && this._perm.roleLabel) || '',
                });
                this.loadAll();
            }
        });
    },

    actor() {
        const u = this.data.user || {};
        const role = (this._perm && this._perm.role) || 'clerk';
        return {
            id: this.data.uid,
            name: u.name || u.email || (this._perm && this._perm.roleLabel) || '工作人员',
            role: role,
        };
    },

    onSignedIn() {
        getApp().resetSession();
        this.onShow();
    },

    switchMenu(event) {
        this.setData({ activeMenu: event.currentTarget.dataset.menu });
    },

    onInput(event) {
        const field = event.currentTarget.dataset.field;
        if (!field) return;
        this.setData({ [field]: event.detail.value });
    },

    onCommunityChange(event) {
        this.setData({ communityIndex: Number(event.detail.value) });
    },

    /* ===== 数据加载 ===== */
    async loadAll() {
        this.setData({ loading: true, error: '' });
        const [leaveRes, otRes, rulesObj] = await Promise.all([
            cloud.database
                .from('leave_requests')
                .select('id,owner_id,staff_name,leave_type,community,start_date,end_date,reason,status,approver_note,created_at,duration_type,start_period,days,approved_by,approved_at')
                .order('created_at', { ascending: false })
                .limit(300),
            cloud.database
                .from('overtimes')
                .select('id,owner_id,staff_name,community,ot_date,days,reason,status,approver_note,created_at,approved_by,approved_at')
                .order('created_at', { ascending: false })
                .limit(300),
            leaveLib.loadRules(),
        ]);
        if (leaveRes.error || otRes.error) {
            this.setData({ loading: false, error: gov.errorMessage(leaveRes.error || otRes.error, '请休假记录加载失败'), leaves: [], overtimes: [] });
            return;
        }
        const leaveRows = Array.isArray(leaveRes.data) ? leaveRes.data : [];
        const otRows = Array.isArray(otRes.data) ? otRes.data : [];
        const compDays = leaveLib.computeCompDays(this.data.uid, leaveRows, otRows, rulesObj.map);
        this._leaves = leaveRows;
        this._overtimes = otRows;
        // G2：审批实例进度 + 我的待办任务
        const role = (this._perm && this._perm.role) || 'clerk';
        const [leaveIns, otIns, taskRes] = await Promise.all([
            approval.loadInstancesMap('leave_requests'),
            approval.loadInstancesMap('overtimes'),
            approval.listMyTasks(role),
        ]);
        this._tasks = taskRes.list || [];
        const progress = (map, id) => {
            const inst = map[String(id)];
            if (!inst) return '';
            if (inst.status === '审批中') return '第 ' + inst.current_step + '/' + inst.total_steps + ' 级审批中';
            return '';
        };
        this.setData({
            loading: false,
            compDays: compDays,
            compDaysText: leaveLib.fmtDays(compDays),
            leaves: leaveRows.map(row => {
                const durationType = row.duration_type === '半天' ? '半天' : '超半天';
                return {
                    id: row.id,
                    staffName: row.staff_name,
                    leaveType: row.leave_type || '事假',
                    durationType: durationType,
                    periodText: durationType === '半天' ? (row.start_period || '上午') : '',
                    community: row.community || '',
                    range: (row.start_date || '') + ' ~ ' + (row.end_date || ''),
                    days: leaveLib.fmtDays(row.days != null ? row.days : leaveLib.diffDays(row.start_date, row.end_date)),
                    reason: row.reason || '',
                    status: row.status,
                    statusClass: leaveLib.STATUS_CLASS[row.status] || 'badge-pending',
                    approverNote: row.approver_note || '',
                    date: (row.created_at || '').slice(0, 10),
                    progressText: progress(leaveIns, row.id),
                };
            }),
            myTasks: (taskRes.list || []).map(t => ({
                taskId: t.taskId,
                title: t.title || '请休假申请',
                applicantName: t.applicantName,
                applicantRoleLabel: t.applicantRoleLabel,
                stepLabel: t.stepLabel,
                days: leaveLib.fmtDays(t.days),
                summary: t.summary,
                stepText: '第 ' + t.currentStep + '/' + t.totalSteps + ' 级 · 需「' + t.stepLabel + '」',
                date: t.createdAt,
            })),
            overtimes: otRows.map(row => ({
                id: row.id,
                staffName: row.staff_name,
                community: row.community || '',
                otDate: row.ot_date || '',
                days: leaveLib.fmtDays(row.days),
                reason: row.reason || '',
                status: row.status,
                statusClass: leaveLib.STATUS_CLASS[row.status] || 'badge-pending',
                approverNote: row.approver_note || '',
                date: (row.created_at || '').slice(0, 10),
                progressText: progress(otIns, row.id),
            })),
        });
    },

    /* ===== 休假申请（L2） ===== */
    onLeaveTypeChange(event) {
        this.setData({ leaveTypeIndex: Number(event.detail.value), leaveError: '' });
    },

    onDurationChange(event) {
        const index = Number(event.detail.value);
        const durationType = this.data.durationTypes[index];
        const leaveEnd = durationType === '半天' ? this.data.leaveStart : this.data.leaveEnd;
        const days = leaveLib.calcLeaveDays(durationType, this.data.leaveStart, leaveEnd);
        this.setData({
            durationIndex: index,
            leaveEnd: leaveEnd,
            leaveDays: days,
            leaveDaysText: leaveLib.fmtDays(days),
            leaveError: '',
        });
    },

    onPeriodChange(event) {
        this.setData({ startPeriodIndex: Number(event.detail.value), leaveError: '' });
    },

    onLeaveStartChange(event) {
        const leaveStart = event.detail.value;
        const durationType = this.data.durationTypes[this.data.durationIndex];
        const leaveEnd = durationType === '半天' ? leaveStart : this.data.leaveEnd;
        const days = leaveLib.calcLeaveDays(durationType, leaveStart, leaveEnd);
        this.setData({ leaveStart, leaveEnd, leaveDays: days, leaveDaysText: leaveLib.fmtDays(days), leaveError: '' });
    },

    onLeaveEndChange(event) {
        const leaveEnd = event.detail.value;
        const durationType = this.data.durationTypes[this.data.durationIndex];
        const days = leaveLib.calcLeaveDays(durationType, this.data.leaveStart, leaveEnd);
        this.setData({ leaveEnd, leaveDays: days, leaveDaysText: leaveLib.fmtDays(days), leaveError: '' });
    },

    async submitLeave() {
        if (this.data.leaveSubmitting) return;
        const staffName = (this.data.staffName || '').trim();
        if (staffName === '') {
            this.setData({ leaveError: '请填写请假人姓名' });
            return;
        }
        const durationType = this.data.durationTypes[this.data.durationIndex];
        const leaveType = this.data.leaveTypes[this.data.leaveTypeIndex] || '事假';
        const days = leaveLib.calcLeaveDays(durationType, this.data.leaveStart, this.data.leaveEnd);
        const err = leaveLib.validateLeave({
            durationType: durationType,
            startDate: this.data.leaveStart,
            endDate: this.data.leaveEnd,
            startPeriod: this.data.startPeriods[this.data.startPeriodIndex],
            leaveType: leaveType,
            days: days,
            compDays: this.data.compDays,
            minUnit: leaveLib.DEFAULT_RULES.min_unit,
        });
        if (err) {
            this.setData({ leaveError: err });
            return;
        }
        this.setData({ leaveSubmitting: true, leaveError: '' });
        const insert = await cloud.database
            .from('leave_requests')
            .insert({
                staff_name: staffName,
                community: COMMUNITIES[this.data.communityIndex],
                leave_type: leaveType,
                duration_type: durationType,
                start_date: this.data.leaveStart,
                end_date: this.data.leaveEnd,
                start_period: durationType === '半天' ? this.data.startPeriods[this.data.startPeriodIndex] : null,
                end_period: null,
                days: days,
                reason: (this.data.leaveReason || '').trim(),
                status: '待审批',
            })
            .select('id');
        if (insert.error) {
            this.setData({ leaveSubmitting: false, leaveError: gov.errorMessage(insert.error, '提交失败，请稍后重试') });
            return;
        }
        const newId = (Array.isArray(insert.data) && insert.data[0] && insert.data[0].id) || null;
        // G2：进入分级审批流程（办事员半天→分管领导；超半天→分管领导+书记逐级；班子领导→书记）
        const flow = newId ? await approval.createApproval({
            flowKey: 'leave',
            bizTable: 'leave_requests',
            bizId: newId,
            title: '休假申请 · ' + staffName,
            applicant: { id: this.data.uid, role: (this._perm && this._perm.role) || 'clerk' },
            applicantName: staffName,
            days: days,
            summary: leaveType + ' · ' + durationType + ' · ' + (this.data.leaveStart || '') + ' ~ ' + (this.data.leaveEnd || ''),
        }) : { error: { message: '未取得记录编号' } };
        this.setData({ leaveSubmitting: false, leaveReason: '', leaveDaysText: leaveLib.fmtDays(days) });
        if (flow.error) {
            wx.showToast({ title: '已提交，但审批流创建失败：' + gov.errorMessage(flow.error, '请检查审批流配置'), icon: 'none', duration: 3000 });
        } else {
            wx.showToast({ title: '已提交，进入' + (flow.totalSteps > 1 ? flow.totalSteps + ' 级' : '') + '审批', icon: 'success' });
        }
        this.loadAll();
    },

    /* ===== 加班登记（L4：审批通过后方可登记有效） ===== */
    onOtDateChange(event) {
        this.setData({ otDate: event.detail.value });
    },

    onOtDaysChange(event) {
        this.setData({ otDaysIndex: Number(event.detail.value) });
    },

    async submitOvertime() {
        if (this.data.otSubmitting) return;
        const staffName = (this.data.staffName || '').trim();
        if (staffName === '') {
            wx.showToast({ title: '请填写加班人姓名', icon: 'none' });
            return;
        }
        this.setData({ otSubmitting: true });
        const otDays = Number(leaveLib.OT_DAYS[this.data.otDaysIndex]) || 1;
        const insert = await cloud.database
            .from('overtimes')
            .insert({
                staff_name: staffName,
                community: COMMUNITIES[this.data.communityIndex],
                ot_date: this.data.otDate,
                days: otDays,
                reason: (this.data.otReason || '').trim(),
                status: '待审批',
            })
            .select('id');
        this.setData({ otSubmitting: false });
        if (insert.error) {
            wx.showToast({ title: gov.errorMessage(insert.error, '加班登记失败，请稍后重试'), icon: 'none' });
            return;
        }
        const newId = (Array.isArray(insert.data) && insert.data[0] && insert.data[0].id) || null;
        const flow = newId ? await approval.createApproval({
            flowKey: 'overtime',
            bizTable: 'overtimes',
            bizId: newId,
            title: '加班登记 · ' + staffName,
            applicant: { id: this.data.uid, role: (this._perm && this._perm.role) || 'clerk' },
            applicantName: staffName,
            days: otDays,
            summary: this.data.otDate + ' · ' + otDays + ' 天',
        }) : { error: { message: '未取得记录编号' } };
        this.setData({ otReason: '' });
        if (flow.error) {
            wx.showToast({ title: '已登记，但审批流创建失败：' + gov.errorMessage(flow.error, '请检查审批流配置'), icon: 'none', duration: 3000 });
        } else {
            wx.showToast({ title: '已提交，审批通过后计入补休', icon: 'none' });
        }
        this.loadAll();
    },

    /* ===== G2 审批引擎：按任务/业务记录逐级审批，全部通过才生效 ===== */
    askReject(taskId, bizTable, bizId) {
        const self = this;
        wx.showModal({
            title: '驳回意见',
            editable: true,
            placeholderText: '填写驳回理由（可选）',
            success(res) {
                if (!res.confirm) return;
                self.doAct(taskId, bizTable, bizId, 'reject', (res.content || '').trim() || '不予批准');
            },
        });
    },

    approveTask(e) {
        this.doAct(Number(e.currentTarget.dataset.id), null, null, 'approve', '同意');
    },

    rejectTask(e) {
        this.askReject(Number(e.currentTarget.dataset.id), null, null);
    },

    approveLeave(e) { return this.decide('leave_requests', e.currentTarget.dataset.id, 'approve'); },
    rejectLeave(e) { return this.decide('leave_requests', e.currentTarget.dataset.id, 'reject'); },
    approveOvertime(e) { return this.decide('overtimes', e.currentTarget.dataset.id, 'approve'); },
    rejectOvertime(e) { return this.decide('overtimes', e.currentTarget.dataset.id, 'reject'); },

    decide(bizTable, bizId, action) {
        if (action === 'reject') {
            const self = this;
            wx.showModal({
                title: '驳回意见',
                editable: true,
                placeholderText: '填写驳回理由（可选）',
                success(res) {
                    if (!res.confirm) return;
                    self.doAct(null, bizTable, bizId, 'reject', (res.content || '').trim() || '不予批准');
                },
            });
            return;
        }
        this.doAct(null, bizTable, bizId, 'approve', '同意');
    },

    async doAct(taskId, bizTable, bizId, action, comment) {
        if (this.data.taskBusy) return;
        const actor = this.actor();
        if (!gov.can(this._perm, 'leave', 'audit')) {
            wx.showToast({ title: gov.denyText(this._perm, 'leave', 'audit'), icon: 'none', duration: 2500 });
            return;
        }
        this.setData({ taskBusy: true });
        let r;
        if (taskId) {
            const task = (this._tasks || []).find(t => t.taskId === taskId);
            if (!task) {
                this.setData({ taskBusy: false });
                wx.showToast({ title: '任务已处理或不存在，请刷新', icon: 'none' });
                return;
            }
            const fullTask = {
                id: task.taskId,
                instance_id: task.instanceId,
                step_order: task.currentStep,
                step_label: task.stepLabel,
                approver_role: task.approverRole,
                status: '待审批',
            };
            r = await approval.actTask(fullTask, action, comment, actor);
        } else {
            r = await approval.actOnBiz(bizTable, bizId, action, comment, actor);
        }
        this.setData({ taskBusy: false });
        if (r.error) {
            wx.showToast({ title: gov.errorMessage(r.error, '审批未成功，请重试'), icon: 'none', duration: 2500 });
        } else if (r.done) {
            wx.showToast({ title: r.result || (action === 'approve' ? '已批准' : '已驳回'), icon: 'success' });
        } else {
            wx.showToast({ title: '本级已通过，已流转至第 ' + r.nextStep + '/' + r.totalSteps + ' 级', icon: 'none', duration: 2500 });
        }
        this.loadAll();
    },

    goSummary() {
        wx.navigateTo({ url: '/pages/leave/summary' });
    },
});
