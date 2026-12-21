// G2 审批引擎（小程序端共享层）：分级逐级 + 状态机 + 审批留痕
// 表：approval_flows（流程）/ approval_steps（分级规则）/ approval_instances（实例）/ approval_tasks（任务=留痕）
// 状态机：实例 审批中 → 已通过 / 已驳回 / 已撤回；任务 待审批 → 已通过 / 已驳回
// 规则：按「申请人角色 + 天数区间」匹配步骤组（具体角色优先于 '*'，同角色取区间最窄组），按 step_order 逐级审批；
//       每步只能由对应 approver_role（或系统管理员代批）处理；全部通过后回写业务表为「已批准」，任一驳回回写「已驳回」。
const { cloud } = require('./cloud');

const INSTANCE_STATUS = { PENDING: '审批中', APPROVED: '已通过', REJECTED: '已驳回', WITHDRAWN: '已撤回' };
const TASK_STATUS = { PENDING: '待审批', APPROVED: '已通过', REJECTED: '已驳回' };
const ROLE_LABELS = { leader: '分管领导', secretary: '书记', sysadmin: '系统管理员', clerk: '办事员' };

function roleLabel(key) {
    return ROLE_LABELS[key] || key || '';
}

function toNum(v, dft) {
    const n = Number(v);
    return isNaN(n) ? (dft || 0) : n;
}

function normStep(row) {
    return {
        flow_key: row.flow_key || '',
        applicant_role: row.applicant_role || '*',
        tier: row.tier || 'default',
        min_days: toNum(row.min_days, 0),
        max_days: row.max_days == null || row.max_days === '' ? null : toNum(row.max_days, 0),
        step_order: toNum(row.step_order, 1),
        approver_role: row.approver_role || 'leader',
        label: row.label || '',
    };
}

// 选出命中的一组步骤（纯函数，便于自测）
function resolveSteps(allSteps, applicantRole, days) {
    const d = toNum(days, 0);
    const list = (Array.isArray(allSteps) ? allSteps : []).map(normStep);
    const matched = list.filter(s => (s.applicant_role === applicantRole || s.applicant_role === '*')
        && d >= s.min_days && (s.max_days == null || d <= s.max_days));
    if (matched.length === 0) return [];
    const specific = matched.filter(s => s.applicant_role === applicantRole);
    const pool = specific.length > 0 ? specific : matched;
    const groups = {};
    for (const s of pool) {
        const key = s.applicant_role + '|' + s.tier;
        if (!groups[key]) groups[key] = [];
        groups[key].push(s);
    }
    let best = null;
    let bestWidth = Infinity;
    for (const key of Object.keys(groups)) {
        const g = groups[key];
        const width = g[0].max_days == null ? Number.MAX_SAFE_INTEGER : (g[0].max_days - g[0].min_days);
        if (width < bestWidth) {
            bestWidth = width;
            best = g;
        }
    }
    return (best || []).sort((a, b) => a.step_order - b.step_order);
}

async function loadSteps(flowKey) {
    const r = await cloud.database
        .from('approval_steps')
        .select('flow_key,applicant_role,tier,min_days,max_days,step_order,approver_role,label')
        .eq('flow_key', flowKey)
        .order('step_order', { ascending: true })
        .limit(50);
    if (r.error) return { steps: [], error: r.error };
    return { steps: Array.isArray(r.data) ? r.data : [], error: null };
}

// 创建审批实例 + 各步骤任务（任务一次生成，按 order 逐级激活，未到步骤的审批无效）
async function createApproval(opts) {
    const o = opts || {};
    const applicant = o.applicant || {};
    const days = toNum(o.days, 0);
    const flowRes = await loadSteps(o.flowKey);
    if (flowRes.error) return { error: flowRes.error };
    const steps = resolveSteps(flowRes.steps, applicant.role, days);
    if (steps.length === 0) {
        return { error: { message: '未找到匹配的审批流程规则，请联系系统管理员配置审批步骤' } };
    }
    const ins = await cloud.database
        .from('approval_instances')
        .insert({
            flow_key: o.flowKey,
            biz_table: o.bizTable,
            biz_id: o.bizId,
            title: o.title || '',
            applicant_id: String(applicant.id || ''),
            applicant_name: o.applicantName || '',
            applicant_role: applicant.role || 'clerk',
            days: days,
            summary: o.summary || '',
            status: INSTANCE_STATUS.PENDING,
            current_step: 1,
            total_steps: steps.length,
        })
        .select('id');
    if (ins.error || !Array.isArray(ins.data) || ins.data.length === 0) {
        return { error: ins.error || { message: '审批实例创建失败' } };
    }
    const instanceId = ins.data[0].id;
    for (const step of steps) {
        const t = await cloud.database
            .from('approval_tasks')
            .insert({
                instance_id: instanceId,
                step_order: step.step_order,
                step_label: step.label || (roleLabel(step.approver_role) + '审批'),
                approver_role: step.approver_role,
                status: TASK_STATUS.PENDING,
            })
            .select('id');
        if (t.error) {
            // 任务创建失败：实例标记撤回，避免孤儿审批卡住业务
            await cloud.database.from('approval_instances')
                .update({ status: INSTANCE_STATUS.WITHDRAWN, finished_at: new Date().toISOString() })
                .eq('id', instanceId).select('id');
            return { error: t.error };
        }
    }
    return { error: null, instanceId, totalSteps: steps.length, steps };
}

function canAct(actor, task, role) {
    if (!task || task.status !== TASK_STATUS.PENDING) return false;
    const actorRole = (actor && actor.role) || '';
    return actorRole === task.approver_role || actorRole === 'sysadmin';
}

async function finishBiz(bizTable, bizId, status, note, actor) {
    return cloud.database
        .from(bizTable)
        .update({
            status: status,
            approver_note: note || (status === '已批准' ? '同意' : '不予批准'),
            approved_by: String((actor && actor.id) || ''),
            approved_at: new Date().toISOString(),
        })
        .eq('id', bizId)
        .select('id,status');
}

// 审批一个任务（action: 'approve' | 'reject'）
async function actTask(task, action, comment, actor) {
    const now = new Date().toISOString();
    const actorId = String((actor && actor.id) || '');
    const actorName = (actor && actor.name) || '';
    if (!canAct(actor, task, actor && actor.role)) {
        return { error: { message: '该步骤需「' + roleLabel(task && task.approver_role) + '」审批，当前角色无法操作' } };
    }
    const approve = action === 'approve';
    const note = String(comment || '').trim() || (approve ? '同意' : '不予批准');

    const insRes = await cloud.database
        .from('approval_instances')
        .select('id,flow_key,biz_table,biz_id,title,applicant_id,applicant_name,status,current_step,total_steps')
        .eq('id', task.instance_id)
        .limit(1);
    if (insRes.error || !Array.isArray(insRes.data) || insRes.data.length === 0) {
        return { error: insRes.error || { message: '审批实例不存在' } };
    }
    const instance = insRes.data[0];
    if (instance.status !== INSTANCE_STATUS.PENDING) {
        return { error: { message: '该审批已结束（' + instance.status + '），不能再操作' } };
    }
    if (toNum(task.step_order, 1) !== toNum(instance.current_step, 1)) {
        return { error: { message: '当前处于第 ' + instance.current_step + ' 步，尚未轮到该步骤' } };
    }

    // 1) 任务留痕：操作人 / 意见 / 时间
    const taskUpd = await cloud.database
        .from('approval_tasks')
        .update({
            status: approve ? TASK_STATUS.APPROVED : TASK_STATUS.REJECTED,
            approver_id: actorId,
            approver_name: actorName,
            comment: note,
            acted_at: now,
        })
        .eq('id', task.id)
        .select('id,status');
    if (taskUpd.error) return { error: taskUpd.error };

    const totalSteps = toNum(instance.total_steps, 1);
    const currentStep = toNum(instance.current_step, 1);

    if (!approve) {
        const upd = await cloud.database
            .from('approval_instances')
            .update({ status: INSTANCE_STATUS.REJECTED, finished_at: now })
            .eq('id', instance.id)
            .select('id,status');
        if (upd.error) return { error: upd.error };
        const biz = await finishBiz(instance.biz_table, instance.biz_id, '已驳回', note, actor);
        if (biz.error) return { error: biz.error };
        return { error: null, done: true, result: '已驳回', instanceId: instance.id, stepLabel: task.step_label };
    }

    if (currentStep < totalSteps) {
        // 还有下一步：推进当前步骤，等待下一级审批
        const upd = await cloud.database
            .from('approval_instances')
            .update({ current_step: currentStep + 1 })
            .eq('id', instance.id)
            .select('id,current_step');
        if (upd.error) return { error: upd.error };
        return { error: null, done: false, result: '已通过本级审批', instanceId: instance.id, nextStep: currentStep + 1, totalSteps };
    }

    // 最后一步通过：实例通过 + 回写业务表（此时才生效计入额度/假期）
    const upd = await cloud.database
        .from('approval_instances')
        .update({ status: INSTANCE_STATUS.APPROVED, finished_at: now })
        .eq('id', instance.id)
        .select('id,status');
    if (upd.error) return { error: upd.error };
    const biz = await finishBiz(instance.biz_table, instance.biz_id, '已批准', note, actor);
    if (biz.error) return { error: biz.error };
    return { error: null, done: true, result: '已批准', instanceId: instance.id };
}

// 按业务记录找当前待办任务并处理（供列表上的批准/驳回按钮复用）
async function actOnBiz(bizTable, bizId, action, comment, actor) {
    const insRes = await cloud.database
        .from('approval_instances')
        .select('id,status,current_step,applicant_id')
        .eq('biz_table', bizTable)
        .eq('biz_id', bizId)
        .order('id', { ascending: false })
        .limit(1);
    if (insRes.error) return { error: insRes.error };
    const rows = Array.isArray(insRes.data) ? insRes.data : [];
    if (rows.length === 0) return { error: { message: '未找到该记录的审批实例（历史数据未走审批引擎），请联系系统管理员' } };
    const instance = rows[0];
    if (instance.status !== INSTANCE_STATUS.PENDING) {
        return { error: { message: '该记录审批已结束（' + instance.status + '）' } };
    }
    const taskRes = await cloud.database
        .from('approval_tasks')
        .select('id,instance_id,step_order,step_label,approver_role,status')
        .eq('instance_id', instance.id)
        .eq('step_order', instance.current_step)
        .limit(1);
    if (taskRes.error) return { error: taskRes.error };
    const tasks = Array.isArray(taskRes.data) ? taskRes.data : [];
    if (tasks.length === 0) return { error: { message: '当前步骤审批任务缺失，请联系系统管理员' } };
    return actTask(tasks[0], action, comment, actor);
}

// 待我审批（按角色匹配当前步骤；系统管理员可代批）
async function listMyTasks(role, opts) {
    const taskRes = await cloud.database
        .from('approval_tasks')
        .select('id,instance_id,step_order,step_label,approver_role,approver_id,approver_name,status,comment,created_at,acted_at')
        .eq('status', TASK_STATUS.PENDING)
        .order('created_at', { ascending: false })
        .limit(100);
    if (taskRes.error) return { list: [], error: taskRes.error };
    const tasks = (Array.isArray(taskRes.data) ? taskRes.data : [])
        .filter(t => t.approver_role === role || role === 'sysadmin');
    if (tasks.length === 0) return { list: [], error: null };

    const insRes = await cloud.database
        .from('approval_instances')
        .select('id,flow_key,title,applicant_id,applicant_name,applicant_role,days,summary,status,current_step,total_steps,created_at')
        .order('created_at', { ascending: false })
        .limit(200);
    const instances = (!insRes.error && Array.isArray(insRes.data)) ? insRes.data : [];
    const insMap = {};
    for (const i of instances) insMap[String(i.id)] = i;

    const list = [];
    for (const t of tasks) {
        const ins = insMap[String(t.instance_id)];
        if (!ins || ins.status !== INSTANCE_STATUS.PENDING) continue;
        if (toNum(t.step_order, 1) !== toNum(ins.current_step, 1)) continue;
        list.push({
            taskId: t.id,
            instanceId: t.instance_id,
            stepLabel: t.step_label || (roleLabel(t.approver_role) + '审批'),
            approverRole: t.approver_role,
            applicantName: ins.applicant_name || '',
            applicantRoleLabel: roleLabel(ins.applicant_role),
            title: ins.title || '',
            days: toNum(ins.days, 0),
            summary: ins.summary || '',
            currentStep: toNum(ins.current_step, 1),
            totalSteps: toNum(ins.total_steps, 1),
            createdAt: (ins.created_at || '').slice(0, 10),
        });
    }
    return { list, error: null };
}

// 按业务记录批量取审批实例（用于列表显示「待 xx 审批」进度）
async function loadInstancesMap(bizTable) {
    const r = await cloud.database
        .from('approval_instances')
        .select('id,biz_table,biz_id,status,current_step,total_steps,applicant_id,finished_at')
        .eq('biz_table', bizTable)
        .order('id', { ascending: false })
        .limit(200);
    const map = {};
    if (r.error || !Array.isArray(r.data)) return map;
    for (const i of r.data) {
        const key = String(i.biz_id);
        if (!map[key]) map[key] = i;
    }
    return map;
}

// 某条业务记录的完整审批留痕（按 step_order）
async function loadTrace(bizTable, bizId) {
    const insRes = await cloud.database
        .from('approval_instances')
        .select('id,flow_key,title,applicant_name,applicant_role,days,summary,status,current_step,total_steps,created_at,finished_at')
        .eq('biz_table', bizTable)
        .eq('biz_id', bizId)
        .order('id', { ascending: false })
        .limit(1);
    if (insRes.error) return { error: insRes.error, instance: null, tasks: [] };
    const rows = Array.isArray(insRes.data) ? insRes.data : [];
    if (rows.length === 0) return { error: null, instance: null, tasks: [] };
    const instance = rows[0];
    const taskRes = await cloud.database
        .from('approval_tasks')
        .select('id,instance_id,step_order,step_label,approver_role,approver_id,approver_name,status,comment,created_at,acted_at')
        .eq('instance_id', instance.id)
        .order('step_order', { ascending: true })
        .limit(20);
    return {
        error: taskRes.error || null,
        instance,
        tasks: (!taskRes.error && Array.isArray(taskRes.data)) ? taskRes.data : [],
    };
}

module.exports = {
    INSTANCE_STATUS, TASK_STATUS, ROLE_LABELS, roleLabel,
    resolveSteps, loadSteps, createApproval, actTask, actOnBiz,
    listMyTasks, loadInstancesMap, loadTrace, canAct,
};
