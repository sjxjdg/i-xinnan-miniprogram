// 管理员认证：工作人员端（staff）与管理后台（console）的准入校验
// 规则：admins 表按 user_id（登录身份 id）匹配；「已通过」才能进入；
//      未通过者可提交申请（待审核），由已通过的管理员在后台审批。
const { cloud } = require('./cloud');

// 返回 'approved' | 'pending' | 'none'
async function getMyAdminStatus(session) {
    if (!session || !session.user || session.user.id === undefined || session.user.id === null) {
        return 'none';
    }
    const result = await cloud.database
        .from('admins')
        .select('id,user_id,name,status')
        .eq('user_id', String(session.user.id))
        .limit(1);
    if (result.error) {
        // 查询失败按未认证处理，避免误放行
        return 'none';
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    if (rows.length === 0) {
        return 'none';
    }
    return rows[0].status === '已通过' ? 'approved' : 'pending';
}

// 提交管理员认证申请（本人插入待审核记录；重复申请由 user_id 唯一约束拦截）
async function applyAdmin(session, name) {
    const display = (name || '').trim() ||
        (session && session.user && session.user.email) ||
        (session && session.user && session.user.name) ||
        '工作人员';
    return cloud.database.from('admins').insert({
        user_id: String(session.user.id),
        name: display,
        status: '待审核',
    }).select('id');
}

module.exports = { getMyAdminStatus, applyAdmin };
