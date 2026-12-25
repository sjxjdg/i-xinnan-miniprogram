// 用户读写：app_users 表（openid 为主键；邮箱用户 id 形如 email:xxx@yy）
// MySQL 8.0：ON CONFLICT ... RETURNING -> ON DUPLICATE KEY UPDATE + 二次 SELECT
const db = require('../db');

function toPublicUser(row) {
    if (!row) return null;
    return {
        id: row.openid,
        email: row.email || null,
        name: row.email ? String(row.email).split('@')[0] : '',
        provider: String(row.openid).startsWith('email:') ? 'email' : 'wechat',
    };
}

async function findOrCreateWechatUser(openid, sessionKey, unionid) {
    await db.query(
        `INSERT INTO app_users (openid, unionid, session_key, last_login_at)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           session_key = VALUES(session_key),
           unionid = COALESCE(VALUES(unionid), unionid),
           last_login_at = NOW()`,
        [String(openid), unionid || null, sessionKey || null]
    );
    const { rows } = await db.query('SELECT * FROM app_users WHERE openid = ? LIMIT 1', [String(openid)]);
    return toPublicUser(rows[0]);
}

async function findOrCreateEmailUser(email) {
    const normalized = String(email).trim().toLowerCase();
    const id = 'email:' + normalized;
    await db.query(
        `INSERT INTO app_users (openid, email, last_login_at)
         VALUES (?, ?, NOW())
         ON DUPLICATE KEY UPDATE last_login_at = NOW()`,
        [id, normalized]
    );
    const { rows } = await db.query('SELECT * FROM app_users WHERE openid = ? LIMIT 1', [id]);
    return toPublicUser(rows[0]);
}

async function findById(id) {
    const { rows } = await db.query('SELECT * FROM app_users WHERE openid = ? LIMIT 1', [String(id)]);
    return toPublicUser(rows[0] || null);
}

async function isActive(id) {
    const { rows } = await db.query('SELECT status FROM app_users WHERE openid = ? LIMIT 1', [String(id)]);
    return !!rows[0] && rows[0].status === '正常';
}

module.exports = { toPublicUser, findOrCreateWechatUser, findOrCreateEmailUser, findById, isActive };
