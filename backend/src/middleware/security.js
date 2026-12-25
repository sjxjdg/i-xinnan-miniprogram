// 安全中间件：HTTP 安全响应头 + 登录失败限流（防暴力破解）
const crypto = require('crypto');
const { HttpError } = require('../errors');

/* ---------------- HTTP 安全头 ---------------- */
function securityHeaders(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0'); // 现代浏览器由 CSP 接管，避免旧审计器引入风险
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    // 后台是原生 JS + 内联样式/脚本，CSP 需放行 inline 与同域接口
    res.setHeader('Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; " +
        "frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
    // HTTPS 入口下强制 HSTS；HTTP 访问时浏览器会忽略该头
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
}

/* ---------------- 登录失败限流 ---------------- */
// 双维度：同一账号（防伪造 X-Forwarded-For 绕过）+ 同一账号/IP 组合
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILS = 8;
const buckets = new Map();

function get(key) {
    const v = buckets.get(key);
    if (v && v.exp > Date.now()) return v;
    if (v) buckets.delete(key);
    return { n: 0, exp: Date.now() + WINDOW_MS };
}
function blocked(req, username) {
    const u = String(username || '').trim().toLowerCase();
    const ip = String(req.ip || '');
    return get('u:' + u).n >= MAX_FAILS || get('ui:' + u + '|' + ip).n >= MAX_FAILS;
}
function fail(req, username) {
    const u = String(username || '').trim().toLowerCase();
    const ip = String(req.ip || '');
    for (const k of ['u:' + u, 'ui:' + u + '|' + ip]) {
        const b = get(k);
        b.n += 1;
        b.exp = Date.now() + WINDOW_MS;
        buckets.set(k, b);
    }
}
function success(req, username) {
    const u = String(username || '').trim().toLowerCase();
    const ip = String(req.ip || '');
    buckets.delete('u:' + u);
    buckets.delete('ui:' + u + '|' + ip);
}
// 惰性清理，避免长期运行内存增长
setInterval(() => {
    const now = Date.now();
    for (const [k, v] of buckets) if (v.exp <= now) buckets.delete(k);
}, 60000).unref();

function assertNotBlocked(req, username) {
    if (blocked(req, username)) {
        throw new HttpError(429, 'LOGIN_RATE_LIMITED', '尝试次数过多，请 10 分钟后再试');
    }
}

/* ---------------- 登录 KDF 并发闸门 ---------------- */
// scrypt 是 CPU 密集型：若 8 个 scrypt 同时跑满 8 核，会把 Node 主线程（事件循环）饿死，
// 导致 healthz/数据接口在登录洪峰下 P95 从 23ms 劣化到 563ms。
// 限制同时进行的 KDF 数量，留足 CPU 给事件循环；多余登录请求在内存中快速排队。
const MAX_KDF = 3;
let kdfRunning = 0;
const kdfQueue = [];
function withKdfSlot(fn) {
    if (kdfRunning >= MAX_KDF) {
        return new Promise(resolve => kdfQueue.push(() => resolve(withKdfSlot(fn))));
    }
    kdfRunning += 1;
    return Promise.resolve().then(fn).finally(() => {
        kdfRunning -= 1;
        const next = kdfQueue.shift();
        if (next) next();
    });
}

/* ---------------- 成功凭据短缓存 ---------------- */
// 同一 (账号, 密码, 存储哈希) 2 秒内复用一次成功校验，避免重复昂贵 KDF 形成 CPU 洪泛。
// 只缓存成功结果；key 为 SHA-256，不存明文密码。仍逐请求走失败限流与 token 签发。
const kdfCache = new Map();
function cachedVerify(username, password, storedHash, verify) {
    const key = crypto.createHash('sha256')
        .update(String(username) + '\0' + String(password) + '\0' + String(storedHash))
        .digest('hex');
    const hit = kdfCache.get(key);
    if (hit && hit > Date.now()) return Promise.resolve(true);
    if (kdfCache.size > 500) {
        const now = Date.now();
        for (const [k, exp] of kdfCache) if (exp <= now) kdfCache.delete(k);
    }
    return withKdfSlot(async () => {
        const ok = await verify();
        if (ok) kdfCache.set(key, Date.now() + 2000);
        return ok;
    });
}

/* ---------------- OTP 发送串行化 ---------------- */
// 单进程部署下按 email 互斥，把「SELECT COUNT 检查 + INSERT」变成串行临界区，
// 消除并发 check-then-insert 竞态（8 个并发曾全部越过每小时上限）。
// 相比 INSERT...SELECT+派生表方案不会在并发下产生 InnoDB 死锁。
// 若将来多实例部署，应换成计数器表或 Redis 原子递增。
const otpLocks = new Map();
function withOtpLock(key, fn) {
    const k = String(key);
    const prev = otpLocks.get(k) || Promise.resolve();
    let release;
    const gate = new Promise(r => { release = r; });
    const chain = prev.then(() => gate);
    otpLocks.set(k, chain);
    return prev.then(fn).finally(() => {
        release();
        if (otpLocks.get(k) === chain) otpLocks.delete(k);
    });
}

module.exports = { securityHeaders, assertNotBlocked, fail, success, blocked, withOtpLock, withKdfSlot, cachedVerify };
