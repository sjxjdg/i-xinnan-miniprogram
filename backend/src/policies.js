// 逐表权限策略（替代云库 RLS）：表白名单 + 列白名单 + 行级归属 + 字段保护
// 任何人都不允许访问未在此处登记的表（含 app_users / auth_sessions / email_otps 等内部表）。

// 每张表的真实列（与 backend/schema.sql 1:1，测试会反向解析 schema.sql 校验）
const COLUMNS = {
    activities: ['id', 'title', 'points', 'checkin_code', 'checkout_code', 'status', 'created_by', 'created_at', 'activity_time', 'max_enrollment', 'signup_deadline', 'need_signup'],
    activity_checkins: ['id', 'activity_id', 'owner_id', 'owner_name', 'checkin_type', 'points', 'created_at'],
    activity_signups: ['id', 'activity_id', 'owner_id', 'owner_name', 'created_at'],
    admins: ['id', 'user_id', 'name', 'status', 'reviewer_note', 'created_at', 'reviewed_at', 'role', 'group_id'],
    announcements: ['id', 'title', 'content', 'active', 'created_by', 'created_at'],
    bills: ['id', 'owner_id', 'community', 'room', 'item', 'period', 'amount', 'status', 'paid_at', 'created_at'],
    bookings: ['id', 'owner_id', 'owner_name', 'community', 'room', 'book_date', 'time_slot', 'name', 'contact', 'status', 'created_at'],
    complaints: ['id', 'owner_id', 'owner_name', 'community', 'category', 'contact', 'content', 'status', 'reply', 'created_at', 'is_public'],
    goods: ['id', 'name', 'points_cost', 'stock', 'description', 'created_at', 'category'],
    jielong_entries: ['id', 'owner_id', 'jielong_id', 'name', 'note', 'created_at'],
    jielongs: ['id', 'owner_id', 'owner_name', 'title', 'description', 'community', 'deadline', 'closed', 'created_at'],
    leave_requests: ['id', 'owner_id', 'owner_name', 'staff_name', 'community', 'start_date', 'end_date', 'reason', 'status', 'approver_note', 'created_at', 'leave_type', 'days', 'duration_type', 'start_period', 'end_period', 'approved_by', 'approved_at'],
    merchants: ['id', 'owner_id', 'shop_name', 'category', 'contact', 'phone', 'address', 'status', 'reviewer_note', 'created_at', 'reviewed_at'],
    notifications: ['id', 'recipient', 'category', 'title', 'content', 'link', 'created_at'],
    overtimes: ['id', 'owner_id', 'owner_name', 'staff_name', 'community', 'ot_date', 'days', 'reason', 'status', 'approver_note', 'created_at', 'approved_by', 'approved_at'],
    parking_cards: ['id', 'owner_id', 'plate_no', 'community', 'months', 'amount', 'status', 'approver_note', 'reviewed_at', 'created_at'],
    parking_info: ['id', 'community', 'total_spaces', 'free_spaces', 'note', 'updated_at'],
    parking_records: ['id', 'owner_id', 'plate_no', 'community', 'entry_at', 'exit_at', 'hours', 'amount', 'status', 'paid_at', 'created_at'],
    parking_vehicles: ['id', 'owner_id', 'plate_no', 'community', 'owner_name', 'created_at'],
    point_config: ['id', 'config_key', 'label', 'config_value', 'unit', 'description', 'updated_at'],
    points_records: ['id', 'owner_id', 'delta', 'reason', 'created_at'],
    profiles: ['user_id', 'nickname', 'avatar_path', 'updated_at'],
    redemptions: ['id', 'owner_id', 'owner_name', 'goods_id', 'goods_name', 'points_cost', 'donated', 'created_at', 'redeem_code', 'status', 'verified_at', 'verified_by'],
    residents: ['id', 'owner_id', 'owner_name', 'community', 'room', 'name', 'phone', 'role', 'status', 'reviewer_note', 'face_path', 'face_status', 'face_uploaded_at', 'created_at', 'gender'],
    transfers: ['id', 'from_owner', 'from_name', 'to_type', 'to_value', 'to_owner', 'amount', 'note', 'status', 'created_at', 'claimed_at'],
    visits: ['id', 'owner_id', 'community', 'visitor_name', 'visitor_phone', 'plate', 'visit_date', 'code', 'status', 'created_at'],
    // 内测需求新增（2026-12-17，列顺序与 schema.sql 1:1）
    dictionaries: ['id', 'dict_type', 'dict_key', 'dict_label', 'sort_order', 'active', 'created_at'],
    staff_roles: ['id', 'role_key', 'label', 'description', 'sort_order', 'active', 'created_at'],
    admin_groups: ['id', 'group_name', 'description', 'created_at'],
    staff_permissions: ['id', 'role_key', 'module_key', 'can_read', 'can_write', 'can_audit'],
    household_ledger: ['id', 'card_date', 'unit', 'household_no', 'householder', 'householder_id_card', 'jurisdiction', 'community', 'operator', 'note', 'created_by', 'created_at'],
    population: ['id', 'name', 'id_card', 'gender', 'birth_date', 'age', 'nation', 'education', 'marital', 'community', 'resident_group', 'insurance', 'population_status', 'info_source', 'contact', 'address', 'household_no', 'owner_id', 'created_at'],
    migration_records: ['id', 'direction', 'person_name', 'id_card', 'population_id', 'migrate_date', 'origin_address', 'reason', 'category', 'destination', 'community', 'operator', 'owner_id', 'created_at'],
    data_io_logs: ['id', 'actor_id', 'action', 'table_name', 'row_count', 'detail', 'created_at'],
    leave_rules: ['id', 'rule_key', 'label', 'rule_value', 'unit', 'description', 'updated_at'],
    // G2 审批引擎（2026-12-17）
    approval_flows: ['id', 'flow_key', 'label', 'module_key', 'description', 'active', 'created_at'],
    approval_steps: ['id', 'flow_key', 'applicant_role', 'tier', 'min_days', 'max_days', 'step_order', 'approver_role', 'label'],
    approval_instances: ['id', 'flow_key', 'biz_table', 'biz_id', 'title', 'applicant_id', 'applicant_name', 'applicant_role', 'days', 'summary', 'status', 'current_step', 'total_steps', 'created_at', 'finished_at'],
    approval_tasks: ['id', 'instance_id', 'step_order', 'step_label', 'approver_role', 'approver_id', 'approver_name', 'status', 'comment', 'created_at', 'acted_at'],
    // A 档补缺（2026-12-18，H5 保险台账 + P2/P3/P4 党建台账）
    insurance_records: ['id', 'policy_no', 'insurance_type', 'insured_name', 'id_card', 'start_date', 'end_date', 'operator', 'community', 'note', 'created_by', 'created_at'],
    party_highlights: ['id', 'metric_key', 'label', 'value', 'unit', 'period', 'description', 'created_at'],
    party_rosters: ['id', 'category', 'name', 'role', 'unit', 'quantity', 'note', 'created_at'],
    party_learning: ['id', 'title', 'category', 'summary', 'content', 'publisher', 'published_date', 'status', 'created_at'],
};

/*
 * read  : public 匿名可读 | auth 登录可读全部 | own 仅本人行 | own_or_admin 本人或管理员 | notifications 定向消息 | complaint_visibility 公示投诉+本人+管理员 | approval_instances 审批实例 | approval_tasks 审批任务 | admin
 * insert: auth 登录可写（强制归属为本人） | admin
 * update: own_or_admin | transfers 特例 | admin | none
 * delete: own_or_admin | admin | none
 * owner : 归属列（update/delete/own 读 都按此列比对当前用户 id）
 * pk    : 主键列（默认 id；profiles 是 user_id）
 * insertDefaults : 新增时强制覆盖的字段（防止伪造审核状态/核销状态）
 * insertAllowed  : 新增时允许的枚举值（不在其中则回落默认值）
 * protectedCols  : 非管理员更新时不可修改的列（管理员不受限）
 * publicByAdmin  : 新增时按提交人是否管理员强制写 is_public（工作人员提交=公示，居民提交=仅本人及工作人员可见）
 * mask           : 非本人且非管理员读取时脱敏的列
 * module         : G1 角色权限（按 staff_permissions 权限矩阵二次校验）按动作声明所需模块：
 *                  'household' = 该模块 can_write（read 动作取 can_read）；'leave:audit' 可显式指定 can_audit
 * insertClear    : 新增时强制剔除的字段（防止自填角色/分组等提权字段）
 */
const POLICIES = {
    activities: { read: 'public', insert: 'admin', update: 'admin', delete: 'admin' },
    activity_checkins: { read: 'public', insert: 'auth', update: 'admin', delete: 'admin', owner: 'owner_id' },
    activity_signups: { read: 'public', insert: 'auth', update: 'admin', delete: 'own_or_admin', owner: 'owner_id' },
    admins: {
        read: 'own_or_admin', insert: 'auth', update: 'admin', delete: 'admin', owner: 'user_id',
        insertDefaults: { status: '待审核', reviewer_note: null, reviewed_at: null },
        insertClear: ['role', 'group_id'],
        module: { update: 'system', delete: 'system' },
    },
    announcements: { read: 'public', insert: 'admin', update: 'admin', delete: 'admin' },
    bills: {
        read: 'own_or_admin', insert: 'auth', update: 'own_or_admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待缴费', paid_at: null },
    },
    bookings: {
        read: 'auth', insert: 'auth', update: 'own_or_admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待确认' },
    },
    complaints: {
        read: 'complaint_visibility', insert: 'auth', update: 'admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待处理', reply: '', is_public: false }, publicByAdmin: true, mask: ['contact'],
    },
    goods: { read: 'public', insert: 'admin', update: 'admin', delete: 'admin' },
    jielong_entries: { read: 'public', insert: 'auth', update: 'own_or_admin', delete: 'own_or_admin', owner: 'owner_id' },
    jielongs: {
        read: 'public', insert: 'auth', update: 'own_or_admin', delete: 'own_or_admin', owner: 'owner_id',
        insertDefaults: { closed: false },
    },
    leave_requests: {
        read: 'auth', insert: 'auth', update: 'admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待审批', approver_note: null, approved_by: null, approved_at: null },
        protectedCols: ['status', 'approver_note', 'approved_by', 'approved_at'],
        module: { update: 'leave:audit', delete: 'leave:audit' },
    },
    merchants: {
        read: 'auth', insert: 'auth', update: 'own_or_admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待审核', reviewer_note: null, reviewed_at: null },
        protectedCols: ['status', 'reviewer_note', 'reviewed_at'],
    },
    notifications: { read: 'notifications', insert: 'admin', update: 'admin', delete: 'admin' },
    overtimes: {
        read: 'auth', insert: 'auth', update: 'admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待审批', approver_note: null, approved_by: null, approved_at: null },
        protectedCols: ['status', 'approver_note', 'approved_by', 'approved_at'],
        module: { update: 'leave:audit', delete: 'leave:audit' },
    },
    parking_cards: {
        read: 'auth', insert: 'auth', update: 'own_or_admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待审核', approver_note: null, reviewed_at: null },
        protectedCols: ['status', 'approver_note', 'reviewed_at'],
    },
    parking_info: { read: 'public', insert: 'admin', update: 'admin', delete: 'admin' },
    parking_records: {
        read: 'auth', insert: 'auth', update: 'own_or_admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '停车中', exit_at: null, hours: null, amount: null, paid_at: null },
    },
    parking_vehicles: { read: 'own_or_admin', insert: 'auth', update: 'own_or_admin', delete: 'own_or_admin', owner: 'owner_id' },
    point_config: { read: 'public', insert: 'admin', update: 'admin', delete: 'admin' },
    points_records: { read: 'auth', insert: 'auth', update: 'none', delete: 'none', owner: 'owner_id' },
    profiles: { read: 'own_or_admin', insert: 'auth', update: 'own_or_admin', delete: 'own_or_admin', owner: 'user_id', pk: 'user_id' },
    redemptions: {
        read: 'auth', insert: 'auth', update: 'admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待核销', verified_at: null, verified_by: null, donated: false },
        insertAllowed: { status: ['待核销', '无需核销'] },
    },
    residents: {
        read: 'auth', insert: 'auth', update: 'own_or_admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待审核', face_status: '未录入', reviewer_note: null },
        protectedCols: ['status', 'reviewer_note'], mask: ['phone'],
    },
    transfers: {
        read: 'auth', insert: 'auth', update: 'transfers', delete: 'admin', owner: 'from_owner',
        insertDefaults: { status: '待领取', claimed_at: null },
    },
    visits: {
        read: 'own_or_admin', insert: 'auth', update: 'own_or_admin', delete: 'admin', owner: 'owner_id',
        insertDefaults: { status: '待生效' },
    },
    // 内测需求：内部管理端表，配置类公开读、写仅管理员；人口/台账类仅管理员可读
    dictionaries: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { read: 'dictionaries', insert: 'dictionaries', update: 'dictionaries', delete: 'dictionaries' },
    },
    staff_roles: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { insert: 'system', update: 'system', delete: 'system' },
    },
    admin_groups: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { insert: 'system', update: 'system', delete: 'system' },
    },
    staff_permissions: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { insert: 'system', update: 'system', delete: 'system' },
    },
    household_ledger: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin', mask: ['householder_id_card'],
        module: { read: 'household', insert: 'household', update: 'household', delete: 'household' },
    },
    population: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin', mask: ['id_card', 'contact'],
        module: { read: 'population', insert: 'population', update: 'population', delete: 'population' },
    },
    migration_records: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin', mask: ['id_card'],
        module: { read: 'migration', insert: 'migration', update: 'migration', delete: 'migration' },
    },
    data_io_logs: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { read: 'system', insert: 'system', update: 'system', delete: 'system' },
    },
    leave_rules: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { read: 'leave', insert: 'system', update: 'system', delete: 'system' },
    },
    // G2 审批引擎：流程与步骤由系统管理员维护；实例/任务按「本人或具请休假读/审权限者」可见
    approval_flows: {
        read: 'auth', insert: 'admin', update: 'admin', delete: 'admin',
        module: { insert: 'system', update: 'system', delete: 'system' },
    },
    approval_steps: {
        read: 'auth', insert: 'admin', update: 'admin', delete: 'admin',
        module: { insert: 'system', update: 'system', delete: 'system' },
    },
    approval_instances: {
        read: 'approval_instances', insert: 'admin', update: 'approval_instances_update', delete: 'none',
        owner: 'applicant_id',
        insertDefaults: { status: '审批中', finished_at: null },
    },
    approval_tasks: {
        read: 'approval_tasks', insert: 'admin', update: 'approval_tasks_update', delete: 'none',
        insertDefaults: { status: '待审批', approver_id: null, approver_name: null, comment: null, acted_at: null },
        module: { update: 'leave:audit' },
    },
    // A 档补缺：H5 保险台账（户籍模块）+ P2/P3/P4 党建台账（党建模块）
    insurance_records: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin', mask: ['id_card'],
        module: { read: 'household', insert: 'household', update: 'household', delete: 'household' },
    },
    party_highlights: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { read: 'party', insert: 'party', update: 'party', delete: 'party' },
    },
    party_rosters: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { read: 'party', insert: 'party', update: 'party', delete: 'party' },
    },
    party_learning: {
        read: 'admin', insert: 'admin', update: 'admin', delete: 'admin',
        module: { read: 'party', insert: 'party', update: 'party', delete: 'party' },
    },
};

function getPolicy(table) {
    return Object.prototype.hasOwnProperty.call(POLICIES, table) ? POLICIES[table] : null;
}

function getColumns(table) {
    return COLUMNS[table] || null;
}

// ---------- 脱敏 ----------
function maskPhone(v) {
    const s = String(v == null ? '' : v);
    if (/^1\d{10}$/.test(s)) {
        return s.slice(0, 3) + '****' + s.slice(7);
    }
    if (s.length <= 2) return s ? s[0] + '*' : s;
    return s.slice(0, 1) + '***' + s.slice(-1);
}

function maskContact(v) {
    const s = String(v == null ? '' : v);
    // 联系方式可能是纯手机号，也可能是「张先生 13800001111」这种混合文本：只对其中手机号打码
    return s.replace(/1\d{10}/g, (m) => m.slice(0, 3) + '****' + m.slice(7));
}

// 身份证号：保留前 6 位（区划码）与后 4 位，中间打码；非标准长度按短串规则
function maskIdCard(v) {
    const s = String(v == null ? '' : v);
    if (s.length < 10) return s ? s[0] + '***' : s;
    return s.slice(0, 6) + '********' + s.slice(-4);
}

const MASKERS = { phone: maskPhone, contact: maskContact, id_card: maskIdCard, householder_id_card: maskIdCard };

// 对一行做列脱敏（原地返回新对象）。仅当 mask 非空、当前用户不是管理员且不是行归属人。
function applyMask(table, row, user, isAdmin) {
    const policy = getPolicy(table);
    if (!policy || !policy.mask || !policy.mask.length || !row) {
        return row;
    }
    const ownerCol = policy.owner;
    const uid = user && user.id;
    const isOwner = ownerCol && uid && row[ownerCol] === uid;
    if (isAdmin || isOwner) {
        return row;
    }
    const out = Object.assign({}, row);
    for (const col of policy.mask) {
        if (out[col] != null && MASKERS[col]) {
            out[col] = MASKERS[col](out[col]);
        }
    }
    return out;
}

module.exports = { COLUMNS, POLICIES, getPolicy, getColumns, applyMask, maskPhone, maskContact };
