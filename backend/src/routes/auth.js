// 登录相关接口：微信 code2session / 邮箱验证码 OTP / 会话 / 刷新 / 登出
const express = require('express');
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db');
const users = require('../users');
const { sendOtpEmail } = require('../mailer');
const { verifyPasswordAsync } = require('../password');
const { signAccess, signRefresh, verifyRefresh, hashToken, hashCode } = require('../tokens');
const { requireAuth } = require('../middleware/auth');
const { assertNotBlocked, fail: noteLoginFail, success: noteLoginSuccess, withOtpLock, cachedVerify } = require('../middleware/security');
const { HttpError, asyncRoute } = require('../errors');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;

async function issueTokens(user, req) {
    const access = signAccess(user);
    const refresh = signRefresh(user);
    await db.query(
        `INSERT INTO auth_sessions (user_openid, token_hash, user_agent, expires_at)
         VALUES (?, ?, ?, FROM_UNIXTIME(? / 1000.0))`,
        [user.id, hashToken(refresh.token), (req.headers['user-agent'] || '').slice(0, 300), refresh.expiresAt]
    );
    return {
        user: user,
        accessToken: access.token,
        refreshToken: refresh.token,
        expiresAt: access.expiresAt,
    };
}

function ok(res, data) {
    res.json({ data: data, error: null });
}

/* ---------------- 微信登录：wx.login 的 code -> openid ---------------- */
// 官方文档：小程序「登录」/「登录态与 session」（auth.code2Session），以微信官方文档为准
router.post('/wechat', asyncRoute(async (req, res) => {
    const code = req.body && req.body.code;
    if (!code || typeof code !== 'string') {
        throw new HttpError(400, 'BAD_BODY', '缺少 code');
    }
    if (!config.wxAppId || !config.wxAppSecret) {
        throw new HttpError(503, 'WX_NOT_CONFIGURED', '服务端未配置微信 AppID / AppSecret');
    }
    const url = 'https://api.weixin.qq.com/sns/jscode2session?appid=' + encodeURIComponent(config.wxAppId) +
        '&secret=' + encodeURIComponent(config.wxAppSecret) +
        '&js_code=' + encodeURIComponent(code) + '&grant_type=authorization_code';
    let payload;
    try {
        const resp = await fetch(url, { method: 'GET' });
        payload = await resp.json();
    } catch (e) {
        throw new HttpError(502, 'WX_UNREACHABLE', '微信服务暂时不可用，请稍后重试');
    }
    if (payload.errcode || !payload.openid) {
        throw new HttpError(400, 'WX_LOGIN_FAILED', '微信登录失败：' + (payload.errmsg || '未返回 openid'));
    }
    // session_key 只落库，绝不下发前端
    const user = await users.findOrCreateWechatUser(payload.openid, payload.session_key, payload.unionid);
    const tokens = await issueTokens(user, req);
    ok(res, tokens);
}));

/* ---------------- 管理后台账密登录（无需验证码） ---------------- */
// 账号存 admin_accounts（scrypt 加盐哈希），登录后要求 user_id 在 admins 白名单且已通过，
// 签发的仍是同一套 JWT（attachAdmin 会据此加载角色权限矩阵）。
router.post('/admin/login', asyncRoute(async (req, res) => {
    const username = String((req.body && req.body.username) || '').trim();
    const password = String((req.body && req.body.password) || '');
    if (!username || !password) throw new HttpError(400, 'BAD_BODY', '请输入账号和密码');
    assertNotBlocked(req, username);
    const found = await db.query(
        'SELECT username, password_hash, user_id FROM admin_accounts WHERE username = ? LIMIT 1', [username]
    );
    const acc = found.rows[0];
    // 异步 scrypt（libuv 线程池）+ 并发闸门 + 成功凭据 2 秒缓存：
    // 不阻塞事件循环、不让 KDF 占满 CPU，也不对重复登录反复做昂贵哈希
    const valid = acc
        ? await cachedVerify(username, password, acc.password_hash, () => verifyPasswordAsync(password, acc.password_hash))
        : false;
    if (!valid) {
        noteLoginFail(req, username);
        throw new HttpError(401, 'BAD_CREDENTIALS', '账号或密码错误');
    }
    const adm = await db.query(
        "SELECT role FROM admins WHERE user_id = ? AND status = '已通过' LIMIT 1", [acc.user_id]
    );
    if (adm.rows.length === 0) throw new HttpError(403, 'NOT_ADMIN', '该账号不是已通过的工作人员账号');
    const user = await users.findById(acc.user_id) || {
        id: acc.user_id,
        email: String(acc.user_id).startsWith('email:') ? acc.user_id.slice(6) : null,
    };
    noteLoginSuccess(req, username);
    ok(res, await issueTokens(user, req));
}));

/* ---------------- 邮箱验证码：发送 ---------------- */
router.post('/otp/send', asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
        throw new HttpError(400, 'BAD_EMAIL', '请输入正确的邮箱地址');
    }
    const ip = String(req.ip || '').slice(0, 64);
    // 同一邮箱串行化：计数检查 + 插入构成临界区，杜绝并发越过每小时上限。
    // （曾试过 INSERT...SELECT+派生表单语句方案，并发下会触发 InnoDB 死锁，故改用应用层互斥。）
    await withOtpLock(email, async () => {
        const emailCount = await db.query(
            'SELECT COUNT(*) AS n FROM email_otps WHERE email = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)',
            [email]
        );
        if (emailCount.rows[0].n >= config.limits.otpPerEmailPerHour) {
            throw new HttpError(429, 'OTP_RATE_LIMITED', '验证码发送过于频繁，请稍后再试');
        }
        const ipCount = await db.query(
            'SELECT COUNT(*) AS n FROM email_otps WHERE ip = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)',
            [ip]
        );
        if (ipCount.rows[0].n >= config.limits.otpPerIpPerHour) {
            throw new HttpError(429, 'OTP_RATE_LIMITED', '操作过于频繁，请稍后再试');
        }
        // 顺手清理一天前的过期记录
        await db.query('DELETE FROM email_otps WHERE expires_at < DATE_SUB(NOW(), INTERVAL 1 DAY)');

        const verificationId = crypto.randomUUID();
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        await db.query(
            `INSERT INTO email_otps (verification_id, email, code_hash, expires_at, ip)
             VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ${OTP_TTL_MINUTES} MINUTE), ?)`,
            [verificationId, email, hashCode(verificationId, code), ip]
        );
        const existing = await db.query('SELECT 1 FROM app_users WHERE email = ? LIMIT 1', [email]);
        const isExistingUser = existing.rows.length > 0;
        const mailed = await sendOtpEmail(email, code);
        const data = { verificationId: verificationId, isExistingUser: isExistingUser };
        if (mailed.devMode && config.otpDevMode && !config.isProd) {
            data.devCode = code; // 仅本地联调（.env OTP_DEV_MODE=true），生产不返回
        }
        ok(res, data);
    });
}));

/* ---------------- 邮箱验证码：校验并登录 ---------------- */
router.post('/otp/verify', asyncRoute(async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const verificationId = String(body.verificationId || '');
    const code = String(body.token || '').trim();
    if (!EMAIL_RE.test(email) || !verificationId || !/^\d{4,8}$/.test(code)) {
        throw new HttpError(400, 'BAD_BODY', '验证码信息不完整');
    }
    const found = await db.query('SELECT * FROM email_otps WHERE verification_id = ? LIMIT 1', [verificationId]);
    const row = found.rows[0];
    if (!row || row.email !== email) {
        throw new HttpError(400, 'OTP_INVALID', '验证码无效，请重新获取');
    }
    if (row.used === true || row.used === 1 || row.used === '1') {
        throw new HttpError(400, 'OTP_USED', '验证码已使用，请重新获取');
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
        throw new HttpError(400, 'OTP_EXPIRED', '验证码已过期，请重新获取');
    }
    if (row.attempts >= OTP_MAX_ATTEMPTS) {
        throw new HttpError(429, 'OTP_TOO_MANY', '错误次数过多，请重新获取验证码');
    }
    const expected = Buffer.from(row.code_hash, 'utf8');
    const actual = Buffer.from(hashCode(verificationId, code), 'utf8');
    const same = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    if (!same) {
        await db.query('UPDATE email_otps SET attempts = attempts + 1 WHERE verification_id = ?', [verificationId]);
        throw new HttpError(400, 'OTP_WRONG', '验证码不正确');
    }
    // 原子标记已用：并发提交两次只有一次能成功
    const marked = await db.query(
        'UPDATE email_otps SET used = 1 WHERE verification_id = ? AND used = 0',
        [verificationId]
    );
    if (!marked.affectedRows) {
        throw new HttpError(400, 'OTP_USED', '验证码已使用，请重新获取');
    }
    const user = await users.findOrCreateEmailUser(email);
    const tokens = await issueTokens(user, req);
    ok(res, tokens);
}));

/* ---------------- 刷新 AccessToken（同时轮换 RefreshToken） ---------------- */
router.post('/refresh', asyncRoute(async (req, res) => {
    const refreshToken = String((req.body && req.body.refreshToken) || '');
    let payload;
    try {
        payload = verifyRefresh(refreshToken);
    } catch (e) {
        throw new HttpError(401, 'REFRESH_INVALID', '登录已过期，请重新登录');
    }
    const hash = hashToken(refreshToken);
    const found = await db.query(
        `SELECT id, user_openid, expires_at, revoked_at FROM auth_sessions WHERE token_hash = ? LIMIT 1`,
        [hash]
    );
    const session = found.rows[0];
    if (!session || session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) {
        throw new HttpError(401, 'REFRESH_INVALID', '登录已过期，请重新登录');
    }
    await db.query('UPDATE auth_sessions SET revoked_at = NOW() WHERE id = ?', [session.id]);
    const user = await users.findById(payload.sub);
    if (!user) throw new HttpError(401, 'USER_NOT_FOUND', '账号不存在');
    const tokens = await issueTokens(user, req);
    ok(res, tokens);
}));

/* ---------------- 登出：吊销 RefreshToken ---------------- */
router.post('/signout', asyncRoute(async (req, res) => {
    const refreshToken = String((req.body && req.body.refreshToken) || '');
    if (refreshToken) {
        await db.query(
            'UPDATE auth_sessions SET revoked_at = NOW() WHERE token_hash = ? AND revoked_at IS NULL',
            [hashToken(refreshToken)]
        );
    }
    ok(res, { ok: true });
}));

/* ---------------- 当前用户 ---------------- */
router.get('/user', requireAuth, asyncRoute(async (req, res) => {
    const user = await users.findById(req.user.id);
    if (!user) throw new HttpError(401, 'USER_NOT_FOUND', '账号不存在');
    ok(res, user);
}));

router.get('/session', requireAuth, asyncRoute(async (req, res) => {
    const user = await users.findById(req.user.id);
    if (!user) throw new HttpError(401, 'USER_NOT_FOUND', '账号不存在');
    ok(res, { user: user });
}));

module.exports = router;
