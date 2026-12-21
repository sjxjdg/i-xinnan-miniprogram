// 令牌签发与校验：AccessToken（JWT 无状态）+ RefreshToken（JWT + 数据库哈希，可吊销）
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');

function signAccess(user) {
    const token = jwt.sign(
        { sub: String(user.id), email: user.email || null, typ: 'access' },
        config.jwtSecret,
        { expiresIn: config.accessTokenExpires, issuer: 'xinnan-backend' }
    );
    const decoded = jwt.decode(token);
    return { token, expiresAt: decoded && decoded.exp ? decoded.exp * 1000 : Date.now() + 2 * 3600 * 1000 };
}

function signRefresh(user) {
    const jti = crypto.randomUUID();
    const token = jwt.sign(
        { sub: String(user.id), typ: 'refresh', jti: jti },
        config.jwtSecret,
        { expiresIn: config.refreshTokenDays + 'd', issuer: 'xinnan-backend' }
    );
    return { token, jti, expiresAt: Date.now() + config.refreshTokenDays * 24 * 3600 * 1000 };
}

function verifyAccess(token) {
    const payload = jwt.verify(token, config.jwtSecret, { issuer: 'xinnan-backend' });
    if (payload.typ !== 'access') throw new Error('token type mismatch');
    return payload;
}

function verifyRefresh(token) {
    const payload = jwt.verify(token, config.jwtSecret, { issuer: 'xinnan-backend' });
    if (payload.typ !== 'refresh') throw new Error('token type mismatch');
    return payload;
}

// 数据库只存 RefreshToken 的 SHA-256，泄库也拿不到可用令牌
function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// 邮箱验证码哈希（HMAC 防彩虹表）
function hashCode(verificationId, code) {
    return crypto.createHmac('sha256', config.jwtSecret).update(verificationId + ':' + code).digest('hex');
}

module.exports = { signAccess, signRefresh, verifyAccess, verifyRefresh, hashToken, hashCode };
