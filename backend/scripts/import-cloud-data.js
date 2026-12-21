#!/usr/bin/env node
// 云库数据导入：node scripts/import-cloud-data.js <导出目录> [--replace]
//
// 导出目录里每张表一个 <表名>.json（JSON 数组）。导出 SQL（在云库执行）：
//   SELECT json_agg(to_jsonb(t) ORDER BY t.id) FROM public.<表名> t;
// 注意：profiles 没有 id 列，导出时改为 ORDER BY t.user_id。
//
// 脚本做的事：
//   1) 按白名单过滤字段（多余字段丢弃，防脏数据）
//   2) 把旧小区名替换成正式名（见 COMMUNITY_RENAME）
//   3) 分批 INSERT ... ON CONFLICT DO NOTHING（保留原 id，关联不断）
//   4) 全部导完后同步 identity 序列（不跑会撞主键）
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { COLUMNS } = require('../src/policies');
const { buildInsert } = require('../src/query');

const COMMUNITY_RENAME = {
    '新南花园': '金地山湖城（金地湖山大境）',
    '南湖雅苑': '黄江中信凯旋城（红树山）',
    '翠竹苑': '黄江碧桂园（碧桂园翡翠山）',
    '金桂小区': '锦绣香江花园（班芙春天）',
    '梅林新村': '叁悦花园（保利）',
    '梧桐苑': '梅塘农民公寓（梅塘花园）',
    '玉兰公寓': '卧龙名苑（霖峰壹山境）',
    '海棠湾': '悦湖花园（富基）',
};
const COMMUNITY_TABLES = ['parking_info', 'residents', 'bills', 'complaints', 'bookings', 'jielongs', 'leave_requests', 'overtimes', 'parking_cards', 'parking_records', 'parking_vehicles', 'visits'];
const BATCH = 200;

async function importTable(client, table, rows, replace) {
    const cols = COLUMNS[table];
    if (!cols) {
        console.log('  [skip] ' + table + ' 不在白名单');
        return 0;
    }
    const clean = rows.map(input => {
        const row = {};
        for (const k of Object.keys(input || {})) {
            if (cols.indexOf(k) < 0) continue; // 丢弃未知字段
            row[k] = input[k];
        }
        if (COMMUNITY_TABLES.indexOf(table) >= 0 && row.community && COMMUNITY_RENAME[row.community]) {
            row.community = COMMUNITY_RENAME[row.community];
        }
        return row;
    });
    if (replace) {
        await client.query('DELETE FROM public."' + table + '"');
    }
    let inserted = 0;
    for (let i = 0; i < clean.length; i += BATCH) {
        const batch = clean.slice(i, i + BATCH);
        const built = buildInsert(table, batch);
        try {
            const r = await client.query(built.sql + ' ON CONFLICT DO NOTHING', built.params);
            inserted += r.rowCount;
        } catch (e) {
            // parking_info 等有唯一约束的表：旧数据插入冲突时跳过单行重试
            console.log('  [warn] ' + table + ' 批量插入失败（' + e.message + '），改为逐行重试');
            for (const row of batch) {
                try {
                    const one = buildInsert(table, [row]);
                    const r = await client.query(one.sql + ' ON CONFLICT DO NOTHING', one.params);
                    inserted += r.rowCount;
                } catch (e2) {
                    console.log('  [skip] ' + table + ' 行无法导入: ' + e2.message);
                }
            }
        }
    }
    return inserted;
}

async function resetSequences(client) {
    for (const table of Object.keys(COLUMNS)) {
        if (COLUMNS[table].indexOf('id') < 0) continue;
        await client.query(
            `SELECT setval(pg_get_serial_sequence('public.${table}', 'id'),
               GREATEST(COALESCE((SELECT MAX(id) FROM public."${table}"), 0) + 1, 1), false)`
        );
    }
    console.log('[ok] identity 序列已同步');
}

async function main() {
    const dir = process.argv[2];
    const replace = process.argv.indexOf('--replace') >= 0;
    if (!dir || !fs.existsSync(dir)) {
        console.error('用法: node scripts/import-cloud-data.js <导出目录> [--replace]');
        process.exit(1);
    }
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    console.log('发现 ' + files.length + ' 个 JSON 文件，replace=' + replace);
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.user_id', 'migration', true)");
        for (const file of files) {
            const table = path.basename(file, '.json');
            const rows = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
            if (!Array.isArray(rows)) {
                console.log('[skip] ' + file + ' 不是数组');
                continue;
            }
            const n = await importTable(client, table, rows, replace);
            console.log('[ok] ' + table + ': 导入 ' + n + ' / ' + rows.length + ' 行');
        }
        await resetSequences(client);
        await client.query('COMMIT');
        console.log('全部完成。请再跑一次 seed.sql 末尾的序列同步与自检查询做二次确认。');
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
        await db.pool.end();
    }
}

main().catch((e) => {
    console.error('导入失败:', e.message);
    process.exit(1);
});
