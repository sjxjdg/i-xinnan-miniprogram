// 路由级集成测试：用假的 db 模块替换真实连接池（不连 PostgreSQL），验证鉴权/行级归属/字段保护/脱敏
const assert = require('assert');
const http = require('http');

module.exports = async function () {
    process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:5432/none';
    process.env.JWT_SECRET = 'test_secret_0123456789abcdef0123456789abcdef';
    process.env.PUBLIC_BASE_URL = 'https://api.test';
    process.env.WX_APPID = 'wx_test_appid';
    process.env.WX_APPSECRET = 'wx_test_secret';
    process.env.CORS_ORIGINS = 'https://admin.test';

    const dbCalls = [];
    const fixtures = {};
    // G1 角色权限：admin_openid=系统管理员（全权）；clerk_openid=办事员（无系统/审批权限）
    const staffRoles = { admin_openid: 'sysadmin', clerk_openid: 'clerk' };
    const MODULES = ['household', 'population', 'migration', 'stats', 'dictionaries', 'system', 'leave', 'party', 'monitor', 'community'];
    function permRow(module_key, can_read, can_write, can_audit) {
        return { module_key, can_read, can_write, can_audit };
    }
    const permTable = {
        sysadmin: MODULES.map(m => permRow(m, true, true, true)),
        clerk: [
            permRow('household', true, true, false), permRow('population', true, true, false),
            permRow('migration', true, true, false), permRow('stats', true, false, false),
            permRow('dictionaries', true, false, false), permRow('system', false, false, false),
            permRow('leave', true, true, false), permRow('party', true, true, false),
            permRow('monitor', true, false, false), permRow('community', true, true, false),
        ],
    };

    const fakeDb = {
        async query(sql, params) {
            dbCalls.push({ sql, params });
            if (/SELECT role FROM public\.admins WHERE user_id = \$1 AND status = '已通过'/.test(sql)) {
                const role = staffRoles[params[0]];
                return { rows: role ? [{ role }] : [], rowCount: role ? 1 : 0 };
            }
            if (/FROM public\.staff_permissions WHERE role_key = \$1/.test(sql)) {
                const rows = permTable[params[0]] || [];
                return { rows, rowCount: rows.length };
            }
            let m = /^SELECT \* FROM public\."(\w+)" WHERE/.exec(sql);
            if (m) {
                const rows = fixtures[m[1]] || [];
                return { rows, rowCount: rows.length };
            }
            m = /^SELECT .* FROM public\."(\w+)"/.exec(sql);
            if (m) {
                const rows = fixtures[m[1]] || [];
                return { rows, rowCount: rows.length };
            }
            m = /^INSERT INTO public\."(\w+)"/.exec(sql);
            if (m) return { rows: [{ id: 100 }], rowCount: 1 };
            m = /^UPDATE public\."(\w+)"/.exec(sql);
            if (m) return { rows: [{ id: 1 }], rowCount: 1 };
            m = /^DELETE FROM public\."(\w+)"/.exec(sql);
            if (m) return { rows: [{ id: 1 }], rowCount: 1 };
            return { rows: [], rowCount: 0 };
        },
        pool: { end: async () => {} },
        withUser: async () => ({}),
    };

    // 在任何 require('../db') 之前把假实现塞进 require 缓存
    const dbPath = require.resolve('../db.js');
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

    const { signAccess } = require('../src/tokens');
    const tokenA = signAccess({ id: 'user_a' }).token;
    const tokenB = signAccess({ id: 'user_b' }).token;
    const tokenAdmin = signAccess({ id: 'admin_openid' }).token;
    const tokenClerk = signAccess({ id: 'clerk_openid' }).token;

    const app = require('../server');
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;

    async function call(pathname, body, token) {
        const headers = { 'content-type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        const res = await fetch(base + pathname, {
            method: body === undefined ? 'GET' : 'POST',
            headers: headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: res.status, json: await res.json() };
    }

    try {
        // 1) 公开表匿名可读
        fixtures.goods = [{ id: 1, name: '抽纸' }];
        let r = await call('/api/db/goods/select', { columns: 'id,name' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.json.data[0].name, '抽纸');

        // 2) 私有表匿名被拒 401
        r = await call('/api/db/bills/select', { columns: '*' });
        assert.strictEqual(r.status, 401);
        assert.strictEqual(r.json.error.code, 'UNAUTHENTICATED');

        // 3) own 行过滤：SQL 里自动追加 owner_id = 当前用户
        fixtures.bills = [{ id: 1, owner_id: 'user_a', amount: 1 }];
        r = await call('/api/db/bills/select', { columns: '*' }, tokenA);
        assert.strictEqual(r.status, 200);
        let last = dbCalls[dbCalls.length - 1];
        assert.ok(/"owner_id" = \$1/.test(last.sql) && last.params[0] === 'user_a', last.sql);

        // 4) 内部表不在白名单 -> 404
        r = await call('/api/db/app_users/select', { columns: '*' }, tokenAdmin);
        assert.strictEqual(r.status, 404);
        assert.strictEqual(r.json.error.code, 'TABLE_NOT_FOUND');

        // 5) insert：强制归属本人 + 强制安全默认值（伪造 status/owner 被覆盖）
        fixtures.residents = [];
        r = await call('/api/db/residents/insert', {
            rows: { community: 'X', room: '1', name: 'n', phone: '13800001111', role: '业主', status: '已认证', face_status: '已录入', owner_id: 'hacker' },
        }, tokenA);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(/^INSERT INTO public\."residents"/.test(last.sql), last.sql);
        assert.ok(last.params.includes('待审核'), 'status 应被强制为待审核');
        assert.ok(last.params.includes('未录入'), 'face_status 应被强制为未录入');
        assert.ok(last.params.includes('user_a'), 'owner_id 应被强制为当前用户');
        assert.ok(!last.params.includes('hacker'), '伪造的 owner_id 不应进入参数');

        // 6) 积分流水不允许 update / delete
        r = await call('/api/db/points_records/update', {
            patch: { delta: 999 }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenA);
        assert.strictEqual(r.status, 403);

        // 7) 管理员专属表：普通用户被拒
        r = await call('/api/db/goods/update', {
            patch: { name: '改名' }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenA);
        assert.strictEqual(r.status, 403);

        // 8) 管理员放行
        fixtures.goods = [{ id: 1, name: '抽纸' }];
        r = await call('/api/db/goods/update', {
            patch: { name: 'VIP抽纸' }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenAdmin);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(/^UPDATE public\."goods" SET "name" = \$1 WHERE "id" = ANY\(\$2::bigint\[\]\)/.test(last.sql), last.sql);

        // 9) 受保护字段：本人也不能改审核状态
        fixtures.residents = [{ id: 1, owner_id: 'user_a', status: '待审核', name: '张三' }];
        r = await call('/api/db/residents/update', {
            patch: { status: '已认证' }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenA);
        assert.strictEqual(r.status, 403);

        // 10) 本人改普通字段放行；改别人记录被拒
        r = await call('/api/db/residents/update', {
            patch: { name: '张四' }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenA);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(/"name" = \$1/.test(last.sql) && last.params[0] === '张四', last.sql);
        r = await call('/api/db/residents/update', {
            patch: { name: '黑客' }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenB);
        assert.strictEqual(r.status, 403);

        // 11) 转赠领取：待领取记录允许他人按规则领取，但 to_owner 必须是本人
        fixtures.transfers = [{ id: 5, from_owner: 'user_a', status: '待领取' }];
        r = await call('/api/db/transfers/update', {
            patch: { status: '已领取', to_owner: 'user_b', claimed_at: '2026-12-15T00:00:00.000Z' },
            filters: [{ column: 'id', op: 'eq', value: 5 }],
        }, tokenB);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        r = await call('/api/db/transfers/update', {
            patch: { status: '已领取', to_owner: 'user_c', claimed_at: '2026-12-15T00:00:00.000Z' },
            filters: [{ column: 'id', op: 'eq', value: 5 }],
        }, tokenB);
        assert.strictEqual(r.status, 403);

        // 12) 读取脱敏：非本人看不到完整手机号，本人与管理员可见
        fixtures.residents = [{ id: 2, owner_id: 'user_a', phone: '13800001111' }];
        r = await call('/api/db/residents/select', { columns: 'id,owner_id,phone' }, tokenB);
        assert.strictEqual(r.json.data[0].phone, '138****1111');
        r = await call('/api/db/residents/select', { columns: 'id,owner_id,phone' }, tokenA);
        assert.strictEqual(r.json.data[0].phone, '13800001111');
        r = await call('/api/db/residents/select', { columns: 'id,owner_id,phone' }, tokenAdmin);
        assert.strictEqual(r.json.data[0].phone, '13800001111');

        // 13) 存储签名：不能给别人的路径签名；路径穿越被拦
        r = await call('/api/storage/signed-url', { path: 'user_b/faces/a.jpg' }, tokenA);
        assert.strictEqual(r.status, 403);
        r = await call('/api/storage/signed-url', { path: '../secret.txt' }, tokenA);
        assert.strictEqual(r.status, 400);

        // 14) 未知接口 404
        r = await call('/api/nope', {});
        assert.strictEqual(r.status, 404);

        // 15) 投诉可见性：普通用户仅见公示投诉+本人投诉；工作人员看全部且提交强制公示
        fixtures.complaints = [{ id: 1, owner_id: 'user_b', is_public: true, status: '待处理' }];
        r = await call('/api/db/complaints/select', { columns: '*' }, tokenA);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(/"is_public" = \$1 OR "owner_id" = \$2/.test(last.sql), last.sql);
        r = await call('/api/db/complaints/select', { columns: '*' }, tokenAdmin);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(!/"is_public" =/.test(last.sql), last.sql);
        r = await call('/api/db/complaints/insert', {
            rows: { community: 'X', category: '环境卫生', contact: '13800001111', content: '楼道长期堆放杂物请处理', is_public: true },
        }, tokenA);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(last.params.includes(false), '居民投诉必须强制非公示');
        assert.ok(!last.params.includes(true), '居民侧不得出现 is_public=true');
        r = await call('/api/db/complaints/insert', {
            rows: { community: 'X', category: '环境卫生', contact: '13800001111', content: '工作人员公示内容测试', is_public: false },
        }, tokenAdmin);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(last.params.includes(true), '工作人员投诉必须强制公示');

        // 16) G1 角色权限矩阵：办事员无 system 权限（不能改管理员/角色），无 leave:audit（不能直接审批）
        fixtures.admins = [{ id: 9, user_id: 'user_a', status: '已通过', role: 'clerk' }];
        r = await call('/api/db/admins/update', {
            patch: { role: 'sysadmin' }, filters: [{ column: 'id', op: 'eq', value: 9 }],
        }, tokenClerk);
        assert.strictEqual(r.status, 403, JSON.stringify(r.json));
        assert.strictEqual(r.json.error.code, 'NO_PERMISSION');
        r = await call('/api/db/leave_requests/update', {
            patch: { status: '已批准' }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenClerk);
        assert.strictEqual(r.status, 403, JSON.stringify(r.json));
        r = await call('/api/db/data_io_logs/select', { columns: '*' }, tokenClerk);
        assert.strictEqual(r.status, 403, JSON.stringify(r.json));
        // 管家台账：办事员有 household 写权限，放行
        fixtures.household_ledger = [{ id: 1, community: 'X' }];
        r = await call('/api/db/household_ledger/update', {
            patch: { note: '核对' }, filters: [{ column: 'id', op: 'eq', value: 1 }],
        }, tokenClerk);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));

        // 17) G1 自助申请管理员：不得自填 role / group_id（insertClear 剔除）
        r = await call('/api/db/admins/insert', {
            rows: { user_id: 'user_b', name: '申请人', role: 'sysadmin', group_id: 1 },
        }, tokenB);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(!last.params.includes('sysadmin'), '自助申请不得写入 role=sysadmin');
        assert.ok(last.params.includes('待审核'), '自助申请强制待审核');

        // 18) G2 审批引擎：实例仅申请人本人或具 leave 读权限者可见；任务更新需 leave:audit
        r = await call('/api/db/approval_instances/select', { columns: '*' }, tokenA);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(/"applicant_id" = \$1/.test(last.sql) && last.params[0] === 'user_a', last.sql);
        fixtures.approval_tasks = [{ id: 3, instance_id: 1, approver_role: 'leader', status: '待审批' }];
        r = await call('/api/db/approval_tasks/update', {
            patch: { status: '已通过' }, filters: [{ column: 'id', op: 'eq', value: 3 }],
        }, tokenClerk);
        assert.strictEqual(r.status, 403, JSON.stringify(r.json));
        r = await call('/api/db/approval_tasks/update', {
            patch: { status: '已通过' }, filters: [{ column: 'id', op: 'eq', value: 3 }],
        }, tokenAdmin);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        // 审批实例插入：仅内部工作人员可建；applicant_id 强制为本人，默认状态审批中
        r = await call('/api/db/approval_instances/insert', {
            rows: { flow_key: 'leave', biz_table: 'leave_requests', biz_id: 7, applicant_id: 'hacker', status: '已通过' },
        }, tokenA);
        assert.strictEqual(r.status, 403, '普通居民不能创建审批实例');
        r = await call('/api/db/approval_instances/insert', {
            rows: { flow_key: 'leave', biz_table: 'leave_requests', biz_id: 7, applicant_id: 'hacker', status: '已通过' },
        }, tokenClerk);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        last = dbCalls[dbCalls.length - 1];
        assert.ok(last.params.includes('clerk_openid'), 'applicant_id 应强制为当前用户');
        assert.ok(!last.params.includes('hacker'), '伪造 applicant_id 不应进入参数');
        assert.ok(last.params.includes('审批中'), '实例状态应强制为审批中');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
};
