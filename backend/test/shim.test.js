// 小程序兼容层单测（mock wx.request，不依赖网络）：验证链式 API 序列化、令牌存储、刷新重试
const assert = require('assert');
const path = require('path');

module.exports = async function () {
    const store = {};
    const calls = [];
    let handler = () => ({ statusCode: 404, data: null });

    global.wx = {
        getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''; },
        setStorageSync(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
        removeStorageSync(k) { delete store[k]; },
        request(opts) {
            const pathname = String(opts.url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
            calls.push({
                path: pathname,
                method: opts.method || 'GET',
                body: opts.data,
                auth: (opts.header && opts.header.Authorization) || '',
            });
            setImmediate(() => {
                const r = handler(pathname, opts);
                if (r && r.fail) return opts.fail({ errMsg: 'request:fail' });
                opts.success({ statusCode: r.statusCode, data: r.data });
            });
        },
    };

    const { createLocalCloud } = require(path.join(__dirname, '..', '..', 'utils', 'cloud-local.js'));
    const cloud = createLocalCloud({ baseUrl: 'https://api.test' });

    // 1) 未登录：getSession 空
    let r = await cloud.auth.getSession();
    assert.strictEqual(r.data, null);

    // 2) 微信登录：存 token，返回 user
    handler = (p) => {
        if (p === '/api/auth/wechat') {
            return {
                statusCode: 200,
                data: { data: { user: { id: 'wx_u1', email: null, name: '' }, accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 3600 * 1000 }, error: null },
            };
        }
        return { statusCode: 404, data: null };
    };
    r = await cloud.auth.signInWithWechat('code123', 'wxappid');
    assert.ok(!r.error && r.data.user.id === 'wx_u1');
    r = await cloud.auth.getSession();
    assert.strictEqual(r.data.user.id, 'wx_u1');

    // 3) 链式 select：列/过滤/排序/limit 正确序列化，带 Bearer
    let captured = null;
    handler = (p, opts) => {
        if (p === '/api/db/complaints/select') {
            captured = opts.data;
            return { statusCode: 200, data: { data: [{ id: 1, contact: '138****1111' }], error: null } };
        }
        return { statusCode: 404, data: null };
    };
    r = await cloud.database.from('complaints').select('id,contact').eq('community', 'X').order('created_at', { ascending: false }).limit(5);
    assert.ok(!r.error && r.data[0].id === 1);
    assert.strictEqual(captured.columns, 'id,contact');
    assert.deepStrictEqual(captured.filters, [{ column: 'community', op: 'eq', value: 'X' }]);
    assert.deepStrictEqual(captured.orders, [{ column: 'created_at', ascending: false }]);
    assert.strictEqual(captured.limit, 5);
    assert.strictEqual(calls[calls.length - 1].auth, 'Bearer at1');
    assert.strictEqual(calls[calls.length - 1].method, 'POST');

    // 4) maybeSingle：数组 -> 单对象
    handler = () => ({ statusCode: 200, data: { data: [{ id: 9, title: '活动' }], error: null } });
    r = await cloud.database.from('activities').select('id,title').eq('id', 9).maybeSingle();
    assert.strictEqual(r.data.title, '活动');

    // 5) insert().select('id')：returning 传递给后端
    let insBody = null;
    handler = (p, opts) => {
        if (p === '/api/db/redemptions/insert') {
            insBody = opts.data;
            return { statusCode: 200, data: { data: [{ id: 77 }], error: null } };
        }
        return { statusCode: 404, data: null };
    };
    r = await cloud.database.from('redemptions').insert({ goods_name: '抽纸' }).select('id');
    assert.strictEqual(r.data[0].id, 77);
    assert.strictEqual(insBody.returning, 'id');
    assert.strictEqual(insBody.rows.goods_name, '抽纸');

    // 6) 业务错误原样返回（如 403）
    handler = () => ({ statusCode: 403, data: { data: null, error: { code: 'FORBIDDEN', message: '无权修改该记录' } } });
    r = await cloud.database.from('complaints').update({ status: '已处理' }).eq('id', 1).select('id');
    assert.ok(r.error && r.error.code === 'FORBIDDEN' && r.data === null);

    // 7) Storage：userPath / createSignedUrl
    assert.strictEqual(cloud.storage.userPath('wx_u1', 'faces/a.jpg'), 'wx_u1/faces/a.jpg');
    handler = (p) => {
        if (p === '/api/storage/signed-url') {
            return { statusCode: 200, data: { data: { signedUrl: 'https://api.test/api/storage/file?t=abc', expiresAt: Date.now() + 600000 }, error: null } };
        }
        return { statusCode: 404, data: null };
    };
    r = await cloud.storage.createSignedUrl('wx_u1/faces/a.jpg', 600);
    assert.strictEqual(r.data.signedUrl, 'https://api.test/api/storage/file?t=abc');

    // 8) AccessToken 过期 -> 自动刷新后请求携带新令牌
    store['xn_backend_session_v1'] = { user: { id: 'wx_u1' }, accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() - 1000 };
    handler = (p) => {
        if (p === '/api/auth/refresh') {
            return { statusCode: 200, data: { data: { user: { id: 'wx_u1' }, accessToken: 'at2', refreshToken: 'rt2', expiresAt: Date.now() + 3600 * 1000 }, error: null } };
        }
        if (p === '/api/db/goods/select') {
            return { statusCode: 200, data: { data: [{ id: 1, name: '抽纸' }], error: null } };
        }
        return { statusCode: 404, data: null };
    };
    r = await cloud.database.from('goods').select('id,name');
    assert.ok(!r.error && r.data[0].name === '抽纸');
    assert.strictEqual(calls[calls.length - 1].auth, 'Bearer at2');

    // 9) 服务端 401 -> 刷新一次并重放请求
    store['xn_backend_session_v1'] = { user: { id: 'wx_u1' }, accessToken: 'stale', refreshToken: 'rt2', expiresAt: Date.now() + 3600 * 1000 };
    handler = (p, opts) => {
        if (p === '/api/auth/refresh') {
            return { statusCode: 200, data: { data: { user: { id: 'wx_u1' }, accessToken: 'fresh', refreshToken: 'rt3', expiresAt: Date.now() + 3600 * 1000 }, error: null } };
        }
        if (p === '/api/db/goods/select') {
            if (opts.header.Authorization === 'Bearer stale') {
                return { statusCode: 401, data: { data: null, error: { code: 'TOKEN_INVALID', message: '登录已过期' } } };
            }
            return { statusCode: 200, data: { data: [{ id: 2, name: '洗洁精' }], error: null } };
        }
        return { statusCode: 404, data: null };
    };
    r = await cloud.database.from('goods').select('id,name');
    assert.ok(!r.error && r.data[0].name === '洗洁精');

    // 10) 登出清本地
    handler = () => ({ statusCode: 200, data: { data: { ok: true }, error: null } });
    await cloud.auth.signOut();
    r = await cloud.auth.getSession();
    assert.strictEqual(r.data, null);

    // 11) 网络失败 -> error 而不是 reject
    store['xn_backend_session_v1'] = { user: { id: 'wx_u1' }, accessToken: 'at9', refreshToken: 'rt9', expiresAt: Date.now() + 3600 * 1000 };
    handler = () => ({ fail: true });
    r = await cloud.database.from('goods').select('id');
    assert.ok(r.error && r.error.code === 'NETWORK');

    delete global.wx;
};
