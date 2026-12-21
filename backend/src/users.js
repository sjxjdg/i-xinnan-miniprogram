// 用户读写：app_users 表（openid 为主键；邮箱用户 id 形如 email:xxx@yy）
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
    const { rows } = await db.query(
        `INSERT INTO public.app_users (openid, unionid, session_key, last_login_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (openid) DO UPDATE
           SET session_key = EXCLUDED.session_key,
               unionid = COALESCE(EXCLUDED.unionid, public.app_users.unionid),
               last_login_at = now()
         RETURNING *`,
        [String(openid), unionid || null, sessionKey || null]
    );
    return toPublicUser(rows[0]);
}

async function findOrCreateEmailUser(email) {
    const normalized = String(email).trim().toLowerCase();
    const id = 'email:' + normalized;
    const { rows } = await db.query(
        `INSERT INTO public.app_users (openid, email, last_login_at)
         VALUES ($1, $2, now())
         ON CONFLICT (openid) DO UPDATE SET last_login_at = now()
         RETURNING *`,
        [id, normalized]
    );
    return toPublicUser(rows[0]);
}

async function findById(id) {
    const { rows } = await db.query('SELECT * FROM public.app_users WHERE openid = $1 LIMIT 1', [String(id)]);
    return toPublicUser(rows[0] || null);
}

async function isActive(id) {
    const { rows } = await db.query('SELECT status FROM public.app_users WHERE openid = $1 LIMIT 1', [String(id)]);
    return !!rows[0] && rows[0].status === '正常';
}

module.exports = { toPublicUser, findOrCreateWechatUser, findOrCreateEmailUser, findById, isActive };
