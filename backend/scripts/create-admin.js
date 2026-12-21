#!/usr/bin/env node
// 创建/提升管理员：node scripts/create-admin.js <openid或email:xx@yy> [姓名]
// 用法示例：
//   node scripts/create-admin.js oXXXX_微信openid 张三
//   node scripts/create-admin.js email:boss@example.com 物业管理员
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

async function main() {
    const userId = String(process.argv[2] || '').trim();
    const name = String(process.argv[3] || '管理员').trim() || '管理员';
    if (!userId) {
        console.error('用法: node scripts/create-admin.js <openid或email:xx@yy> [姓名]');
        process.exit(1);
    }
    const { rows } = await db.query(
        `INSERT INTO public.admins (user_id, name, status, reviewed_at)
         VALUES ($1, $2, '已通过', now())
         ON CONFLICT (user_id) DO UPDATE
           SET status = '已通过', name = EXCLUDED.name, reviewed_at = now(), reviewer_note = NULL
         RETURNING id, user_id, name, status`,
        [userId, name]
    );
    console.log('已设为管理员:', rows[0]);
    await db.pool.end();
}

main().catch((e) => {
    console.error('失败:', e.message);
    process.exit(1);
});
