// MySQL 8.0 连接池（mysql2）+ 事务兼容层
// db.query() 返回与 pg 一致的 { rows, insertId, affectedRows }，上层无需感知驱动差异。
const mysql = require('mysql2/promise');
const config = require('./config');

const pool = mysql.createPool({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.name,
    waitForConnections: true,
    connectionLimit: config.pgPoolMax,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: '+08:00',
    allowPublicKeyRetrieval: true, // 本机回环；兼容 caching_sha2_password 账号
    multipleStatements: false,
});

async function query(text, params) {
    const [rows, fields] = await pool.query(text, params || []);
    if (Array.isArray(fields)) return { rows: Array.isArray(rows) ? rows : [] };
    return { rows: [], insertId: rows.insertId, affectedRows: rows.affectedRows, changedRows: rows.changedRows };
}

/**
 * 事务里执行 fn(client)。MySQL 没有 PG 的 set_config，身份注入改由应用层
 * routes/db.js 强制写 owner_id 完成（策略与 PG 版一致），这里保留事务语义与
 * client.query 的 pg 兼容签名。
 */
async function withUser(uid, fn) {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const client = {
            query: async (text, params) => {
                const [rows, fields] = await conn.query(text, params || []);
                return Array.isArray(fields) ? { rows } : { rows: [], insertId: rows.insertId, affectedRows: rows.affectedRows };
            },
            uid: uid,
        };
        const result = await fn(client);
        await conn.commit();
        return result;
    } catch (err) {
        try { await conn.rollback(); } catch (e) { /* ignore */ }
        throw err;
    } finally {
        conn.release();
    }
}

module.exports = { pool, withUser, query };
