// PostgreSQL 连接池 + 事务级身份注入（替代云库的 auth.uid()）
const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.pgPoolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
    // 空闲连接被数据库断开等情况：记录但不让进程崩溃
    console.error('[db] idle client error:', err.message);
});

/**
 * 在事务里执行 fn(client)。uid 存在时注入 app.user_id（事务级，随 COMMIT/ROLLBACK 消失），
 * 使建表脚本里的 DEFAULT app.current_user_id() 生效；连接池复用下不会串号。
 */
async function withUser(uid, fn) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (uid) {
            await client.query("SELECT set_config('app.user_id', $1, true)", [String(uid)]);
        }
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (e) { /* ignore */ }
        throw err;
    } finally {
        client.release();
    }
}

// 只读/无身份要求的小查询（如健康检查、管理员判定）
async function query(text, params) {
    return pool.query(text, params);
}

module.exports = { pool, withUser, query };
