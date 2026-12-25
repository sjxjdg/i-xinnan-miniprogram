// 文件存储（替代云存储）：私有目录落盘 + 短时签名 URL，禁止 Nginx 直接暴露 storage 目录
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db');
const { requireAuth, optionalAuth, attachAdmin } = require('../middleware/auth');
const { HttpError, asyncRoute } = require('../errors');

const router = express.Router();

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const EXT_TO_TYPE = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

// 规范化相对路径并做穿越防护；返回 posix 风格相对路径
function safeRelative(input) {
    const raw = String(input || '').replace(/\\/g, '/');
    if (!raw || raw.indexOf('\0') >= 0) throw new HttpError(400, 'BAD_PATH', '文件路径不合法');
    const norm = path.posix.normalize(raw);
    if (norm.startsWith('/') || norm === '.' || norm === '..' || norm.startsWith('../') || norm.indexOf('/../') >= 0) {
        throw new HttpError(400, 'BAD_PATH', '文件路径不合法');
    }
    return norm;
}

function fullPathOf(rel) {
    const full = path.resolve(config.storageDir, rel);
    const root = path.resolve(config.storageDir);
    if (full !== root && !full.startsWith(root + path.sep)) {
        throw new HttpError(400, 'BAD_PATH', '文件路径不合法');
    }
    return full;
}

/* ---------------- 上传（raw body，Content-Type 即文件 MIME） ---------------- */
router.post('/upload', requireAuth, express.raw({ type: '*/*', limit: config.maxUploadBytes }), asyncRoute(async (req, res) => {
    const rel = safeRelative(req.query.path);
    const uid = req.user.id;
    // 只能写自己目录：<uid>/...
    if (rel !== uid && !rel.startsWith(uid + '/')) {
        throw new HttpError(403, 'FORBIDDEN', '只能上传到自己的文件目录');
    }
    const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ALLOWED_TYPES.indexOf(contentType) < 0) {
        throw new HttpError(400, 'UNSUPPORTED_TYPE', '仅支持 jpg / png / webp 图片');
    }
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || buf.length === 0) {
        throw new HttpError(400, 'EMPTY_FILE', '上传内容为空');
    }
    const full = fullPathOf(rel);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    await fs.promises.writeFile(full, buf);
    await db.query(
        `INSERT INTO storage_objects (owner_id, bucket, object_key, content_type, size_bytes)
         VALUES (?, 'default', ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           content_type = VALUES(content_type),
           size_bytes = VALUES(size_bytes),
           owner_id = VALUES(owner_id)`,
        [uid, rel, contentType, buf.length]
    );
    res.json({ data: { path: rel, size: buf.length }, error: null });
}));

/* ---------------- 短时签名 URL ---------------- */
function signPayload(rel, expiresAt, uid) {
    const body = Buffer.from(JSON.stringify({ p: rel, e: expiresAt, u: uid })).toString('base64url');
    const sig = crypto.createHmac('sha256', config.jwtSecret).update(body).digest('base64url');
    return body + '.' + sig;
}

function baseUrlOf(req) {
    if (config.publicBaseUrl) return config.publicBaseUrl;
    // 反向代理 / 公网隧道下优先用转发头还原外部协议，
    // 否则签名 URL 会拼成内网 http://10.0.0.3:3000，手机端根本打不开。
    const fwd = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const proto = (fwd === 'https' || fwd === 'http') ? fwd : req.protocol;
    return proto + '://' + req.get('host');
}

router.post('/signed-url', optionalAuth, attachAdmin, asyncRoute(async (req, res) => {
    if (!req.user) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
    const rel = safeRelative(req.body && req.body.path);
    const expiresIn = Math.min(Math.max(Number(req.body && req.body.expiresIn) || 600, 30), 3600);
    // 允许：文件归属本人 或 管理员
    const isOwnerPath = rel === req.user.id || rel.startsWith(req.user.id + '/');
    if (!isOwnerPath && !req.isAdmin) {
        throw new HttpError(403, 'FORBIDDEN', '无权访问该文件');
    }
    // 文件必须真实存在于对象表（防止对任意路径签名）
    const found = await db.query('SELECT owner_id FROM storage_objects WHERE object_key = ? LIMIT 1', [rel]);
    if (found.rows.length === 0) {
        throw new HttpError(404, 'FILE_NOT_FOUND', '文件不存在');
    }
    if (!req.isAdmin && found.rows[0].owner_id !== req.user.id) {
        throw new HttpError(403, 'FORBIDDEN', '无权访问该文件');
    }
    const expiresAt = Date.now() + expiresIn * 1000;
    const token = signPayload(rel, expiresAt, req.user.id);
    const signedUrl = baseUrlOf(req) + '/api/storage/file?t=' + encodeURIComponent(token);
    res.json({ data: { signedUrl: signedUrl, expiresAt: expiresAt }, error: null });
}));

/* ---------------- 读取签名文件（<image src> 直接访问，无需 Authorization 头） ---------------- */
router.get('/file', asyncRoute(async (req, res) => {
    const token = String(req.query.t || '');
    const dot = token.lastIndexOf('.');
    if (dot <= 0) throw new HttpError(400, 'BAD_TOKEN', '链接无效');
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = crypto.createHmac('sha256', config.jwtSecret).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new HttpError(403, 'BAD_TOKEN', '链接无效');
    }
    let payload;
    try {
        payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch (e) {
        throw new HttpError(400, 'BAD_TOKEN', '链接无效');
    }
    if (!payload || typeof payload.p !== 'string' || Number(payload.e) < Date.now()) {
        throw new HttpError(403, 'LINK_EXPIRED', '链接已过期');
    }
    const rel = safeRelative(payload.p);
    const full = fullPathOf(rel);
    let stat;
    try {
        stat = await fs.promises.stat(full);
    } catch (e) {
        throw new HttpError(404, 'FILE_NOT_FOUND', '文件不存在');
    }
    const meta = await db.query('SELECT content_type FROM storage_objects WHERE object_key = ? LIMIT 1', [rel]);
    const type = (meta.rows[0] && meta.rows[0].content_type) || EXT_TO_TYPE[path.extname(full).toLowerCase()] || 'application/octet-stream';
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(full).pipe(res);
}));

module.exports = router;
