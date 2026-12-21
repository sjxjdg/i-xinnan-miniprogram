// 自建后端兼容层（小程序端）
// 接口形状与 @tencent-ai/workbuddy-cloud-sdk 完全一致：cloud.auth / cloud.database / cloud.storage
// 业务页面与 utils/*.js 的 109 处调用无需任何改动；切换开关在 utils/cloud.js。
//
// 约定：
//   - 令牌存 wx storage（key: xn_backend_session_v1），只存后端签发的 JWT，不存 session_key
//   - 所有方法返回 Promise<{ data, error }>，永不 reject（与 SDK 的返回习惯一致）
//   - 网络失败 / 401 也转成 { data: null, error: { code, message } }

const TOKEN_KEY = 'xn_backend_session_v1';

function createLocalCloud(options) {
    const baseUrl = String((options && options.baseUrl) || '').replace(/\/+$/, '');
    let refreshing = null;

    function getStored() {
        try {
            return wx.getStorageSync(TOKEN_KEY) || null;
        } catch (e) {
            return null;
        }
    }

    function saveSession(payload) {
        if (!payload || !payload.accessToken) return;
        const prev = getStored() || {};
        const next = {
            user: payload.user || prev.user || null,
            accessToken: payload.accessToken,
            refreshToken: payload.refreshToken || prev.refreshToken || '',
            expiresAt: payload.expiresAt || 0,
        };
        try {
            wx.setStorageSync(TOKEN_KEY, next);
        } catch (e) {
            // 存储失败不阻断登录流程
        }
    }

    function clearStored() {
        try {
            wx.removeStorageSync(TOKEN_KEY);
        } catch (e) {
            // ignore
        }
    }

    function rawRequest(opts) {
        return new Promise((resolve) => {
            wx.request({
                url: opts.url,
                method: opts.method || 'GET',
                data: opts.data,
                header: opts.header || {},
                timeout: opts.timeout || 15000,
                success: (res) => resolve({ statusCode: res.statusCode, body: res.data }),
                fail: (err) => resolve({ statusCode: 0, body: null, failMsg: (err && err.errMsg) || 'request:fail' }),
            });
        });
    }

    function jsonHeaders(token) {
        const h = { 'content-type': 'application/json' };
        if (token) h.Authorization = 'Bearer ' + token;
        return h;
    }

    function networkError() {
        return { data: null, error: { code: 'NETWORK', message: '网络连接失败，请检查网络后重试' } };
    }

    function normalizeBody(res, path) {
        if (res.statusCode === 0) return networkError();
        const b = res.body;
        if (b && typeof b === 'object' && Object.prototype.hasOwnProperty.call(b, 'data') && Object.prototype.hasOwnProperty.call(b, 'error')) {
            return b;
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
            return { data: b, error: null };
        }
        return { data: null, error: { code: 'HTTP_' + res.statusCode, message: '请求失败（' + res.statusCode + '）' } };
    }

    async function tryRefresh(refreshToken) {
        if (!refreshToken) return false;
        if (refreshing) return refreshing;
        refreshing = (async () => {
            const res = await rawRequest({
                url: baseUrl + '/api/auth/refresh',
                method: 'POST',
                data: { refreshToken: refreshToken },
                header: jsonHeaders(''),
            });
            const body = normalizeBody(res, '/api/auth/refresh');
            if (!body.error && body.data && body.data.accessToken) {
                saveSession(body.data);
                return true;
            }
            if (res.statusCode === 401 || res.statusCode === 403) {
                clearStored();
            }
            return false;
        })();
        try {
            return await refreshing;
        } finally {
            refreshing = null;
        }
    }

    // 取一个可用的 AccessToken（快过期时先刷新）
    async function ensureAuth() {
        const s = getStored();
        if (!s || !s.accessToken) return '';
        if (!s.expiresAt || s.expiresAt - Date.now() > 60 * 1000) return s.accessToken;
        const ok = await tryRefresh(s.refreshToken);
        return ok ? (getStored() || {}).accessToken || '' : '';
    }

    // 带鉴权的 JSON 请求：401 时自动刷新一次并重放
    async function authedRequest(path, method, body) {
        const token = await ensureAuth();
        let res = await rawRequest({
            url: baseUrl + path,
            method: method || 'POST',
            data: body,
            header: jsonHeaders(token),
        });
        if (res.statusCode === 401) {
            const s = getStored();
            const ok = s && s.refreshToken ? await tryRefresh(s.refreshToken) : false;
            if (ok) {
                const next = getStored() || {};
                res = await rawRequest({
                    url: baseUrl + path,
                    method: method || 'POST',
                    data: body,
                    header: jsonHeaders(next.accessToken || ''),
                });
                return normalizeBody(res, path);
            }
            clearStored();
            return { data: null, error: { code: 'signed-out', message: '登录已过期，请重新登录' } };
        }
        return normalizeBody(res, path);
    }

    /* ======================= auth ======================= */
    const auth = {
        async signInWithWechat(code, appid) {
            const res = await rawRequest({
                url: baseUrl + '/api/auth/wechat',
                method: 'POST',
                data: { code: code, appid: appid || '' },
                header: jsonHeaders(''),
            });
            const body = normalizeBody(res, '/api/auth/wechat');
            if (!body.error && body.data && body.data.accessToken) {
                saveSession(body.data);
                return { data: { user: body.data.user, session: body.data.user }, error: null };
            }
            return { data: null, error: body.error || { code: 'WX_LOGIN_FAILED', message: '微信登录失败，请重试' } };
        },

        async sendOtp(payload) {
            const res = await rawRequest({
                url: baseUrl + '/api/auth/otp/send',
                method: 'POST',
                data: { email: (payload && payload.email) || '' },
                header: jsonHeaders(''),
            });
            return normalizeBody(res, '/api/auth/otp/send');
        },

        async verifyOtp(payload) {
            const p = payload || {};
            const res = await rawRequest({
                url: baseUrl + '/api/auth/otp/verify',
                method: 'POST',
                data: { email: p.email, verificationId: p.verificationId, token: p.token },
                header: jsonHeaders(''),
            });
            const body = normalizeBody(res, '/api/auth/otp/verify');
            if (!body.error && body.data && body.data.accessToken) {
                saveSession(body.data);
                return { data: { user: body.data.user, session: body.data.user }, error: null };
            }
            return { data: null, error: body.error || { code: 'OTP_FAILED', message: '登录失败，请重试' } };
        },

        async getSession() {
            const s = getStored();
            if (!s || !s.accessToken || !s.user) {
                return { data: null, error: null };
            }
            // AccessToken 过期但 RefreshToken 还有效：先刷新再返回
            if (s.expiresAt && s.expiresAt - Date.now() <= 60 * 1000) {
                const ok = await tryRefresh(s.refreshToken);
                if (!ok) {
                    return { data: null, error: null };
                }
            }
            const latest = getStored() || s;
            return { data: { user: latest.user, accessToken: latest.accessToken, expiresAt: latest.expiresAt }, error: null };
        },

        async getUser() {
            const res = await authedRequest('/api/auth/user', 'GET');
            if (res.error) {
                return { data: null, error: res.error };
            }
            return { data: res.data, error: null };
        },

        async signOut() {
            const s = getStored();
            if (s && s.refreshToken) {
                try {
                    await rawRequest({
                        url: baseUrl + '/api/auth/signout',
                        method: 'POST',
                        data: { refreshToken: s.refreshToken },
                        header: jsonHeaders(s.accessToken || ''),
                    });
                } catch (e) {
                    // 忽略网络失败，仍然清除本地登录态
                }
            }
            clearStored();
            return { data: { ok: true }, error: null };
        },
    };

    /* ======================= database ======================= */
    class Query {
        constructor(table) {
            this.table = table;
            this.action = 'select';
            this.columns = null;
            this.returning = null;
            this.filters = [];
            this.orders = [];
            this.limitValue = null;
            this.payload = null;
            this.mode = null;
        }

        select(cols) {
            if (this.action === 'select') {
                this.columns = cols || '*';
            } else {
                this.returning = cols || '*';
            }
            return this;
        }

        insert(rows) {
            this.action = 'insert';
            this.payload = rows;
            return this;
        }

        update(patch) {
            this.action = 'update';
            this.payload = patch;
            return this;
        }

        delete() {
            this.action = 'delete';
            return this;
        }

        eq(column, value) {
            this.filters.push({ column: column, op: 'eq', value: value });
            return this;
        }

        neq(column, value) {
            this.filters.push({ column: column, op: 'neq', value: value });
            return this;
        }

        gt(column, value) {
            this.filters.push({ column: column, op: 'gt', value: value });
            return this;
        }

        gte(column, value) {
            this.filters.push({ column: column, op: 'gte', value: value });
            return this;
        }

        lt(column, value) {
            this.filters.push({ column: column, op: 'lt', value: value });
            return this;
        }

        lte(column, value) {
            this.filters.push({ column: column, op: 'lte', value: value });
            return this;
        }

        in(column, values) {
            this.filters.push({ column: column, op: 'in', value: Array.isArray(values) ? values : [values] });
            return this;
        }

        order(column, opts) {
            this.orders.push({ column: column, ascending: !(opts && opts.ascending === false) });
            return this;
        }

        limit(n) {
            this.limitValue = n;
            return this;
        }

        single() {
            this.mode = 'one';
            return this;
        }

        maybeSingle() {
            this.mode = 'maybe';
            return this;
        }

        // 让实例可直接 await
        then(onFulfilled, onRejected) {
            return this._exec().then(onFulfilled, onRejected);
        }

        async _exec() {
            const path = '/api/db/' + encodeURIComponent(this.table) + '/' + this.action;
            let body;
            if (this.action === 'select') {
                body = {
                    columns: this.columns || '*',
                    filters: this.filters,
                    orders: this.orders,
                };
                if (this.limitValue != null) body.limit = this.limitValue;
            } else if (this.action === 'insert') {
                body = { rows: this.payload, returning: this.returning };
            } else if (this.action === 'update') {
                body = { patch: this.payload, filters: this.filters, returning: this.returning };
            } else {
                body = { filters: this.filters, returning: this.returning };
            }
            let result;
            try {
                result = await authedRequest(path, 'POST', body);
            } catch (e) {
                result = { data: null, error: { code: 'CLIENT_ERROR', message: (e && e.message) || '请求失败' } };
            }
            if (this.mode && result && !result.error) {
                const rows = Array.isArray(result.data) ? result.data : [];
                if (this.mode === 'maybe') {
                    result = { data: rows.length > 0 ? rows[0] : null, error: null };
                } else if (this.mode === 'one') {
                    result = rows.length === 1
                        ? { data: rows[0], error: null }
                        : { data: null, error: { code: 'NOT_SINGLE', message: rows.length === 0 ? '没有找到记录' : '查询到多条记录' } };
                }
            }
            return result;
        }
    }

    const database = {
        from(table) {
            return new Query(table);
        },
    };

    /* ======================= storage ======================= */
    const storage = {
        userPath(userId, rel) {
            const a = String(userId == null ? '' : userId).replace(/^\/+|\/+$/g, '');
            const b = String(rel == null ? '' : rel).replace(/^\/+/, '');
            return a + '/' + b;
        },

        async upload(path, data, opts) {
            const token = await ensureAuth();
            if (!token) {
                return { data: null, error: { code: 'signed-out', message: '请先登录' } };
            }
            const contentType = (opts && opts.contentType) || 'application/octet-stream';
            const res = await rawRequest({
                url: baseUrl + '/api/storage/upload?path=' + encodeURIComponent(path),
                method: 'POST',
                data: data,
                header: { 'content-type': contentType, Authorization: 'Bearer ' + token },
                timeout: 60000,
            });
            if (res.statusCode === 401) {
                return { data: null, error: { code: 'signed-out', message: '登录已过期，请重新登录' } };
            }
            return normalizeBody(res, '/api/storage/upload');
        },

        async createSignedUrl(path, expiresIn) {
            const res = await authedRequest('/api/storage/signed-url', 'POST', {
                path: path,
                expiresIn: expiresIn || 600,
            });
            if (res.error) {
                return { data: null, error: res.error };
            }
            const d = res.data || {};
            return { data: { signedUrl: d.signedUrl, expiresAt: d.expiresAt }, error: null };
        },
    };

    return { auth: auth, database: database, storage: storage, baseUrl: baseUrl };
}

module.exports = { createLocalCloud, TOKEN_KEY };
