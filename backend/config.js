// 环境变量集中读取：任何模块不要直接读 process.env
require('dotenv').config();
const path = require('path');
const crypto = require('crypto');

function required(name, fallback) {
    const v = process.env[name];
    if (v && String(v).trim() !== '') {
        return String(v).trim();
    }
    if (fallback !== undefined) {
        return fallback;
    }
    throw new Error('[config] 缺少必需的环境变量: ' + name);
}

const isProd = (process.env.NODE_ENV || 'development') === 'production';

// 没配 JWT_SECRET 时：生产环境直接报错退出；开发环境生成临时随机串并警告（重启后旧令牌失效）
let jwtSecret = process.env.JWT_SECRET && process.env.JWT_SECRET.trim();
if (!jwtSecret) {
    if (isProd) {
        throw new Error('[config] 生产环境必须设置 JWT_SECRET');
    }
    jwtSecret = crypto.randomBytes(48).toString('hex');
    console.warn('[config] 未设置 JWT_SECRET，已生成临时密钥（仅开发环境有效，重启后登录态失效）');
}
if (jwtSecret.length < 16) {
    throw new Error('[config] JWT_SECRET 长度不足 16 字符');
}

const config = {
    env: process.env.NODE_ENV || 'development',
    isProd: isProd,
    port: Number(process.env.PORT) || 3000,
    databaseUrl: required('DATABASE_URL'),
    pgPoolMax: Number(process.env.PG_POOL_MAX) || 10,
    publicBaseUrl: required('PUBLIC_BASE_URL', '').replace(/\/+$/, ''),
    jwtSecret: jwtSecret,
    accessTokenExpires: process.env.ACCESS_TOKEN_EXPIRES || '2h',
    refreshTokenDays: Number(process.env.REFRESH_TOKEN_DAYS) || 30,
    wxAppId: required('WX_APPID', ''),
    wxAppSecret: required('WX_APPSECRET', ''),
    smtp: {
        host: process.env.SMTP_HOST || '',
        port: Number(process.env.SMTP_PORT) || 465,
        secure: String(process.env.SMTP_SECURE || 'true') !== 'false',
        user: process.env.SMTP_USER || '',
        pass: process.env.SMTP_PASS || '',
        from: process.env.SMTP_FROM || process.env.SMTP_USER || '',
    },
    otpDevMode: String(process.env.OTP_DEV_MODE || 'false') === 'true',
    storageDir: path.resolve(process.env.STORAGE_DIR || path.join(__dirname, 'storage')),
    maxUploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 8) * 1024 * 1024,
    corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
    limits: {
        otpPerEmailPerHour: Number(process.env.OTP_PER_EMAIL_PER_HOUR) || 5,
        otpPerIpPerHour: Number(process.env.OTP_PER_IP_PER_HOUR) || 30,
    },
};

module.exports = config;
