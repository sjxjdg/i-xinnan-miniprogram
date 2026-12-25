/* 自建后端兼容层（浏览器版，供 web-admin/index.html 使用）
 * 提供与 WorkBuddy 云 SDK 相同的 cloud.auth / cloud.database 子集：
 *   cloud.auth.signInWithPassword / sendOtp / verifyOtp / signOut / getSession / getUser
 *   cloud.database.from(table).select().eq().order().limit().maybeSingle() / insert() / update() / delete()
 * 令牌存 localStorage；所有方法返回 Promise<{ data, error }>。
 */
(function (global) {
    'use strict';

    var KEY = 'xn_admin_session_v1';

    function getStored() {
        try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; }
    }
    function saveStored(s) {
        try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
    }
    function clearStored() {
        try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    }

    function createLocalCloud(options) {
        var baseUrl = String((options && options.baseUrl) || '').replace(/\/+$/, '');
        var refreshing = null;

        function raw(path, method, body, token) {
            var headers = { 'Content-Type': 'application/json' };
            if (token) headers.Authorization = 'Bearer ' + token;
            var init = { method: method || 'GET', headers: headers };
            if (body !== undefined && method !== 'GET') init.body = JSON.stringify(body || {});
            return fetch(baseUrl + path, init).then(function (res) {
                return res.text().then(function (txt) {
                    var data = null;
                    try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = txt; }
                    return { statusCode: res.status, body: data };
                });
            }).catch(function () {
                return { statusCode: 0, body: null };
            });
        }

        function normalize(res) {
            if (res.statusCode === 0) return { data: null, error: { code: 'NETWORK', message: '网络连接失败，请检查网络后重试' } };
            var b = res.body;
            if (b && typeof b === 'object' && Object.prototype.hasOwnProperty.call(b, 'data') && Object.prototype.hasOwnProperty.call(b, 'error')) return b;
            if (res.statusCode >= 200 && res.statusCode < 300) return { data: b, error: null };
            return { data: null, error: { code: 'HTTP_' + res.statusCode, message: '请求失败（' + res.statusCode + '）' } };
        }

        function issueSession(d) {
            saveStored({
                user: d.user,
                accessToken: d.accessToken,
                refreshToken: d.refreshToken || '',
                expiresAt: d.expiresAt || 0,
            });
        }

        function tryRefresh() {
            var s = getStored();
            if (!s || !s.refreshToken) return Promise.resolve(false);
            if (refreshing) return refreshing;
            refreshing = raw('/api/auth/refresh', 'POST', { refreshToken: s.refreshToken }, '')
                .then(function (res) {
                    var body = normalize(res);
                    if (!body.error && body.data && body.data.accessToken) {
                        issueSession(body.data);
                        return true;
                    }
                    if (res.statusCode === 401 || res.statusCode === 403) clearStored();
                    return false;
                })
                .then(function (ok) { refreshing = null; return ok; }, function () { refreshing = null; return false; });
            return refreshing;
        }

        function authed(path, method, body) {
            var s = getStored();
            var token = s && s.accessToken ? s.accessToken : '';
            var needRefresh = s && s.expiresAt && s.expiresAt - Date.now() < 60000 && s.refreshToken;
            var pre = needRefresh ? tryRefresh() : Promise.resolve(true);
            return pre.then(function () {
                var latest = getStored() || {};
                return raw(path, method, body, latest.accessToken || token);
            }).then(function (res) {
                if (res.statusCode !== 401) return normalize(res);
                return tryRefresh().then(function (ok) {
                    if (!ok) {
                        clearStored();
                        return { data: null, error: { code: 'signed-out', message: '登录已过期，请重新登录' } };
                    }
                    var latest = getStored() || {};
                    return raw(path, method, body, latest.accessToken || '').then(normalize);
                });
            });
        }

        var auth = {
            signInWithPassword: function (payload) {
                var p = payload || {};
                return raw('/api/auth/admin/login', 'POST', {
                    username: p.username || '', password: p.password || '',
                }, '').then(function (res) {
                    var body = normalize(res);
                    if (!body.error && body.data && body.data.accessToken) {
                        issueSession(body.data);
                        return { data: { user: body.data.user }, error: null };
                    }
                    return { data: null, error: body.error || { code: 'LOGIN_FAILED', message: '登录失败，请重试' } };
                });
            },
            sendOtp: function (payload) {
                return raw('/api/auth/otp/send', 'POST', { email: (payload && payload.email) || '' }, '').then(normalize);
            },
            verifyOtp: function (payload) {
                var p = payload || {};
                return raw('/api/auth/otp/verify', 'POST', {
                    email: p.email, verificationId: p.verificationId, token: p.token,
                }, '').then(function (res) {
                    var body = normalize(res);
                    if (!body.error && body.data && body.data.accessToken) {
                        issueSession(body.data);
                        return { data: { user: body.data.user }, error: null };
                    }
                    return { data: null, error: body.error || { code: 'OTP_FAILED', message: '登录失败，请重试' } };
                });
            },
            signOut: function () {
                var s = getStored();
                var done = s && s.refreshToken
                    ? raw('/api/auth/signout', 'POST', { refreshToken: s.refreshToken }, s.accessToken || '')
                    : Promise.resolve(null);
                return done.then(function () { clearStored(); return { data: { ok: true }, error: null }; });
            },
            getSession: function () {
                var s = getStored();
                if (!s || !s.accessToken || !s.user) return Promise.resolve({ data: null, error: null });
                // 后台页面长时间停留：过期先刷新一次
                if (s.expiresAt && s.expiresAt - Date.now() < 60000 && s.refreshToken) {
                    return tryRefresh().then(function (ok) {
                        if (!ok) return { data: null, error: null };
                        var latest = getStored() || s;
                        return { data: { user: latest.user }, error: null };
                    });
                }
                return Promise.resolve({ data: { user: s.user }, error: null });
            },
            getUser: function () {
                return authed('/api/auth/user', 'GET').then(function (r) {
                    return r.error ? { data: null, error: r.error } : { data: r.data, error: null };
                });
            },
        };

        function Query(table) {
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
        Query.prototype.select = function (cols) {
            if (this.action === 'select') this.columns = cols || '*'; else this.returning = cols || '*';
            return this;
        };
        Query.prototype.insert = function (rows) { this.action = 'insert'; this.payload = rows; return this; };
        Query.prototype.update = function (patch) { this.action = 'update'; this.payload = patch; return this; };
        Query.prototype.delete = function () { this.action = 'delete'; return this; };
        Query.prototype.eq = function (c, v) { this.filters.push({ column: c, op: 'eq', value: v }); return this; };
        Query.prototype.order = function (c, opts) { this.orders.push({ column: c, ascending: !(opts && opts.ascending === false) }); return this; };
        Query.prototype.limit = function (n) { this.limitValue = n; return this; };
        Query.prototype.maybeSingle = function () { this.mode = 'maybe'; return this; };
        Query.prototype.single = function () { this.mode = 'one'; return this; };
        Query.prototype.then = function (ok, fail) { return this._exec().then(ok, fail); };
        Query.prototype._exec = function () {
            var path = '/api/db/' + encodeURIComponent(this.table) + '/' + this.action;
            var body;
            if (this.action === 'select') {
                body = { columns: this.columns || '*', filters: this.filters, orders: this.orders };
                if (this.limitValue != null) body.limit = this.limitValue;
            } else if (this.action === 'insert') {
                body = { rows: this.payload, returning: this.returning };
            } else if (this.action === 'update') {
                body = { patch: this.payload, filters: this.filters, returning: this.returning };
            } else {
                body = { filters: this.filters, returning: this.returning };
            }
            var self = this;
            return authed(path, 'POST', body).then(function (result) {
                if (self.mode && result && !result.error) {
                    var rows = Array.isArray(result.data) ? result.data : [];
                    if (self.mode === 'maybe') return { data: rows.length ? rows[0] : null, error: null };
                    if (self.mode === 'one') {
                        return rows.length === 1
                            ? { data: rows[0], error: null }
                            : { data: null, error: { code: 'NOT_SINGLE', message: rows.length === 0 ? '没有找到记录' : '查询到多条记录' } };
                    }
                }
                return result;
            });
        };

        var database = { from: function (table) { return new Query(table); } };

        return { auth: auth, database: database, baseUrl: baseUrl };
    }

    global.XNCloud = { createLocalCloud: createLocalCloud };
})(typeof window !== 'undefined' ? window : this);
