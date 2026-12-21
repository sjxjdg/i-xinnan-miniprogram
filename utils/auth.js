// 登录态与积分的公共逻辑
const { cloud } = require('./cloud');

// 页面 onShow 时调用：恢复登录态并写入 page.data（authState / session / user）
// 用 getUser() 做服务端校验：getSession() 只读本地缓存，旧令牌失效时会出现"半登录"卡死
// （vConsole 现象：数据库请求 401 invalid_grant，"session is invalid, expired or issued for another client"）
async function restoreAuth(page) {
    page.setData({ authState: 'checking' });
    const app = getApp();
    try {
        const result = await cloud.auth.getUser();
        const user = result && result.data ? result.data : null;
        if (result.error || !user) {
            throw new Error((result.error && result.error.code) || 'signed-out');
        }
        const sessionResult = await app.ensureSession();
        const session = sessionResult && sessionResult.data ? sessionResult.data : null;
        if (!session) {
            throw new Error('signed-out');
        }
        page.setData({ authState: 'signed-in', session: session, user: user });
        return session;
    } catch (e) {
        // 会话失效/过期：清除本地旧令牌，回到干净的未登录态（登录组件会自动重走微信登录）
        try {
            await cloud.auth.signOut();
        } catch (ignore) {
            // 退出失败也继续清空本地状态
        }
        app.resetSession();
        page.setData({ authState: 'signed-out', session: null, user: null });
        return null;
    }
}

async function signOut(page) {
    try {
        await cloud.auth.signOut();
    } catch (e) {
        // 忽略退出失败，仍然清空本地登录态
    }
    getApp().resetSession();
    if (page) {
        await restoreAuth(page);
    }
}

// 当前用户积分：取最近的积分流水求和（演示规模，不做分页）
async function getPoints() {
    const result = await cloud.database
        .from('points_records')
        .select('delta,reason,created_at')
        .order('created_at', { ascending: false })
        .limit(100);
    if (result.error) {
        return { total: 0, error: result.error };
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    let total = 0;
    for (const row of rows) {
        const delta = Number(row.delta);
        if (Number.isFinite(delta)) {
            total += delta;
        }
    }
    return { total: total, error: null };
}

// 写积分流水（delta 为正为获得，负为消耗）
async function addPoints(delta, reason) {
    return cloud.database.from('points_records').insert({ delta: delta, reason: reason }).select('id');
}

function toMessage(error, fallback) {
    if (error && typeof error === 'object' && typeof error.message === 'string' && error.message !== '') {
        return error.message;
    }
    return fallback;
}

module.exports = { restoreAuth, signOut, getPoints, addPoints, toMessage };
