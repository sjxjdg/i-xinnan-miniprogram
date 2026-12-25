// 新南社区自建后端入口：Express + MySQL 8.0
// 路由：/api/auth（登录）、/api/db（数据网关）、/api/storage（文件）、/healthz
const express = require('express');
const compression = require('compression');
const cors = require('cors');
const config = require('./config');
const db = require('./db');
const { HttpError, asyncRoute } = require('./src/errors');
const { requireAuth, attachAdmin } = require('./src/middleware/auth');
const { securityHeaders } = require('./src/middleware/security');

const app = express();
app.disable('x-powered-by');
// 统一安全响应头（CSP / HSTS / 点击劫持 / MIME 嗅探等）
app.use(securityHeaders);
// gzip：后台页面约 90KB，公网隧道/手机网络下压缩后仅约 15KB
app.use(compression({ threshold: 1024 }));
// 部署在 Nginx 反向代理之后：信任代理头，req.ip 才能拿到真实客户端 IP（OTP 限流用）
app.set('trust proxy', 1);

// CORS：只放行 .env 里列出的管理后台来源
app.use(cors({
    origin: function (origin, cb) {
        if (!origin) return cb(null, true); // 小程序 wx.request 没有 Origin
        if (config.corsOrigins.indexOf(origin) >= 0) return cb(null, true);
        return cb(null, false);
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
}));

// JSON 请求体（文件上传路由自己用 raw，跳过 JSON 解析）
app.use(function (req, res, next) {
    if (req.path === '/api/storage/upload') return next();
    return express.json({ limit: '1mb' })(req, res, next);
});

// 访问日志（不打印 Authorization / body）
app.use(function (req, res, next) {
    const start = Date.now();
    res.on('finish', function () {
        console.log('[' + new Date().toISOString() + '] ' + req.method + ' ' + req.originalUrl.split('?')[0] + ' ' + res.statusCode + ' ' + (Date.now() - start) + 'ms');
    });
    next();
});

app.get('/healthz', async function (req, res) {
    try {
        await db.query('SELECT 1');
        res.json({ ok: true, time: new Date().toISOString() });
    } catch (e) {
        res.status(500).json({ ok: false, error: 'database unreachable' });
    }
});

// 手机测试页聚合接口：一次请求返回数据概览，避免公网隧道下多次往返。
// 6 表 COUNT(*) 全表扫描较重，做 3 秒短缓存：概览数据实时性要求低，
// 但能把高并发下的 DB 压力降一个数量级（认证仍逐请求校验，不缓存用户身份）。
const summaryCache = { at: 0, stats: null, news: null };
app.get('/api/mobile/summary', requireAuth, attachAdmin, asyncRoute(async (req, res) => {
    const now = Date.now();
    if (!summaryCache.stats || now - summaryCache.at > 3000) {
        const tables = ['dictionaries', 'goods', 'points_records', 'residents', 'admins', 'announcements'];
        const sql = tables.map(t => "SELECT '" + t + "' AS t, COUNT(*) AS n FROM `" + t + "`").join(' UNION ALL ');
        const stats = await db.query(sql);
        const news = await db.query('SELECT * FROM announcements ORDER BY id DESC LIMIT 3');
        summaryCache.stats = stats.rows;
        summaryCache.news = news.rows;
        summaryCache.at = now;
    }
    res.json({
        data: {
            stats: summaryCache.stats,
            news: summaryCache.news,
            user: req.user,
            isAdmin: !!req.isAdmin,
            role: req.staffRole || '',
            engine: 'MySQL 8.0.29',
        },
        error: null,
    });
}));

app.use('/api/auth', require('./src/routes/auth'));
app.use('/api/db', require('./src/routes/db'));
app.use('/api/storage', require('./src/routes/storage'));

// 部署适配：与后端同域托管 Web 管理后台（/admin/），不配置 ADMIN_DIR 时行为与原版完全一致
if (config.adminDir) {
    app.use('/admin', express.static(config.adminDir));
}

// 404
app.use(function (req, res) {
    res.status(404).json({ data: null, error: { code: 'NOT_FOUND', message: '接口不存在' } });
});

// 统一错误处理：业务错误带 status/code；数据库约束错误转成可读提示；其余 500 不外泄细节
app.use(function (err, req, res, next) {
    if (res.headersSent) return next(err);
    if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ data: null, error: { code: 'TOO_LARGE', message: '请求体过大' } });
    }
    if (err && err.status && err.code && err.code !== 'entity.parse.failed') {
        if (err instanceof HttpError) {
            return res.status(err.status).json({ data: null, error: { code: err.code, message: err.message } });
        }
        return res.status(err.status).json({ data: null, error: { code: String(err.code || 'ERROR'), message: err.message || '请求失败' } });
    }
    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ data: null, error: { code: 'BAD_JSON', message: '请求体不是合法 JSON' } });
    }
    // MySQL 错误码（mysql2: err.code 字符串 / err.errno 数字）
    if (err && (err.code || err.errno)) {
        const code = String(err.code || '');
        const errno = Number(err.errno || 0);
        if (code === 'ER_DUP_ENTRY' || errno === 1062) {
            return res.status(409).json({ data: null, error: { code: 'CONFLICT', message: '数据已存在（可能重复提交）' } });
        }
        if (code === 'ER_NO_REFERENCED_ROW_2' || errno === 1452) {
            return res.status(400).json({ data: null, error: { code: 'FK_VIOLATION', message: '关联数据不存在' } });
        }
        if (code === 'ER_BAD_NULL_ERROR' || code === 'ER_NO_DEFAULT_FOR_FIELD' || errno === 1048 || errno === 1364) {
            return res.status(400).json({ data: null, error: { code: 'NOT_NULL', message: '缺少必填字段' } });
        }
        if (code === 'ER_TRUNCATED_WRONG_VALUE' || code === 'ER_DATA_TOO_LONG' || errno === 1406 || errno === 1265) {
            return res.status(400).json({ data: null, error: { code: 'BAD_INPUT', message: '参数格式或长度不正确' } });
        }
    }
    console.error('[unhandled]', err && err.stack ? err.stack : err);
    res.status(500).json({ data: null, error: { code: 'INTERNAL_ERROR', message: '服务器开小差了，请稍后重试' } });
});

if (require.main === module) {
    app.listen(config.port, function () {
        console.log('[xinnan-backend] listening on :' + config.port + ' (' + config.env + ')');
    });
}

module.exports = app;
