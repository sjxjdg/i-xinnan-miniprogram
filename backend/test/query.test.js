// SQL 构建器单测：参数化、列白名单、注入拦截、掩码
const assert = require('assert');
const q = require('../src/query');
const { applyMask } = require('../src/policies');

module.exports = async function () {
    // select：列/条件/排序/limit 全部参数化
    const s = q.buildSelect('complaints', {
        columns: 'id,community,contact',
        filters: [{ column: 'community', op: 'eq', value: '金地山湖城（金地湖山大境）' }, { column: 'id', op: 'gte', value: 10 }],
        orders: [{ column: 'created_at', ascending: false }],
        limit: 50,
    });
    assert.ok(s.sql.indexOf('SELECT "id", "community", "contact" FROM public."complaints"') === 0, s.sql);
    assert.ok(s.sql.indexOf('"community" = $1 AND "id" >= $2') > 0, s.sql);
    assert.ok(s.sql.indexOf('ORDER BY "created_at" DESC LIMIT 50') > 0, s.sql);
    assert.deepStrictEqual(s.params, ['金地山湖城（金地湖山大境）', 10]);

    // limit 上限
    const huge = q.buildSelect('goods', { columns: '*', filters: [], orders: [], limit: 999999 });
    assert.ok(/LIMIT 2000$/.test(huge.sql), huge.sql);

    // or 组
    const n = q.buildSelect('notifications', {
        columns: 'id,title',
        filters: [{ or: [{ column: 'recipient', op: 'eq', value: 'all' }, { column: 'recipient', op: 'eq', value: 'wx_1' }] }],
        orders: [], limit: 10,
    });
    assert.ok(n.sql.indexOf('WHERE ("recipient" = $1 OR "recipient" = $2)') > 0, n.sql);
    assert.deepStrictEqual(n.params, ['all', 'wx_1']);

    // 注入拦截：非法列 / 非法表 / 非法比较符
    assert.throws(() => q.buildSelect('complaints', { columns: 'id; DROP TABLE admins', filters: [], orders: [], limit: 1 }), /非法字段/);
    assert.throws(() => q.buildSelect('app_users', { columns: '*', filters: [], orders: [], limit: 1 }), /数据表不存在/);
    assert.throws(() => q.buildSelect('goods', { columns: '*', filters: [{ column: 'id', op: 'raw', value: 1 }], orders: [], limit: 1 }), /不支持的比较符/);
    assert.throws(() => q.buildSelect('goods', { columns: '*', filters: [], orders: [{ column: 'id" DESC; --', ascending: true }], limit: 1 }), /非法字段/);

    // insert：缺列写 DEFAULT，不覆盖数据库默认值
    const ins = q.buildInsert('activities', [{ title: '清洁日', points: 10, checkin_code: '1', checkout_code: '2' }, { title: '义诊', points: 5 }]);
    assert.ok(ins.sql.indexOf('INSERT INTO public."activities"') === 0, ins.sql);
    assert.ok(ins.sql.indexOf('DEFAULT') > 0, ins.sql);
    assert.ok(ins.sql.indexOf('($1, $2, $3, $4)') > 0, ins.sql);
    assert.deepStrictEqual(ins.params, ['清洁日', 10, '1', '2', '义诊', 5]);

    // insert 非法列
    assert.throws(() => q.buildInsert('goods', [{ name: 'x', evil: 1 }]), /非法字段/);

    // update / delete 按主键
    const upd = q.buildUpdateByPk('complaints', 'id', [1, 2], { reply: '已处理', status: '已处理' });
    assert.ok(upd.sql.indexOf('UPDATE public."complaints" SET "reply" = $1, "status" = $2 WHERE "id" = ANY($3::bigint[])') === 0, upd.sql);
    assert.deepStrictEqual(upd.params, ['已处理', '已处理', [1, 2]]);

    const del = q.buildDeleteByPk('profiles', 'user_id', ['email:a@b.c']);
    assert.ok(del.sql.indexOf('ANY($1::text[])') > 0, del.sql);

    // 掩码：非本人非管理员脱敏，本人/管理员不脱敏
    const row = { id: 1, owner_id: 'wx_a', contact: '张先生 13800001111', phone: '13800001111' };
    const masked = applyMask('complaints', row, { id: 'wx_b' }, false);
    assert.strictEqual(masked.contact, '张先生 138****1111');
    const owner = applyMask('complaints', row, { id: 'wx_a' }, false);
    assert.strictEqual(owner.contact, '张先生 13800001111');
    const admin = applyMask('complaints', row, { id: 'wx_b' }, true);
    assert.strictEqual(admin.contact, '张先生 13800001111');

    const resRow = { id: 1, owner_id: 'wx_a', phone: '13800001111' };
    assert.strictEqual(applyMask('residents', resRow, { id: 'wx_b' }, false).phone, '138****1111');
    assert.strictEqual(applyMask('residents', resRow, { id: 'wx_a' }, false).phone, '13800001111');
};
