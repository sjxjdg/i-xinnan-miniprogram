// 新南社区自建后端入口：Express + PostgreSQL
// 路由：/api/auth（登录）、/api/db（数据网关）、/api/storage（文件）、/healthz
const express = require('express');
const cors = require('cors');
const config = require('./config');
const db = require('./db');
const { HttpError } = require('./src/errors');

const app = express();
app.disable('x-powered-by');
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

app.use('/api/auth', require('./src/routes/auth'));
app.use('/api/db', require('./src/routes/db'));
app.use('/api/storage', require('./src/routes/storage'));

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
    // PostgreSQL 错误码
    if (err && err.code) {
        if (err.code === '23505') {
            return res.status(409).json({ data: null, error: { code: 'CONFLICT', message: '数据已存在（可能重复提交）' } });
        }
        if (err.code === '23503') {
            return res.status(400).json({ data: null, error: { code: 'FK_VIOLATION', message: '关联数据不存在' } });
        }
        if (err.code === '23502') {
            return res.status(400).json({ data: null, error: { code: 'NOT_NULL', message: '缺少必填字段: ' + (err.column || '') } });
        }
        if (err.code === '22P02') {
            return res.status(400).json({ data: null, error: { code: 'BAD_INPUT', message: '参数格式不正确' } });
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
