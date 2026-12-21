// 登录组件：微信一键登录（wx.login 静默授权，自动注册/登录）为主，邮箱验证码为备用。
// 进入组件即自动尝试微信登录；失败时自动展开邮箱表单，也可手动点按钮重试微信登录。
// 依赖 utils/cloud.js 导出的 { cloud }（createMiniProgramWorkBuddyCloud 创建的唯一实例）。

const { cloud } = require('../../utils/cloud');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COUNTDOWN_SECONDS = 60;

// 切屏/组件重建后恢复现场用的本地存储键
const KEY_EMAIL = 'login_panel_email';
const KEY_CHALLENGE = 'login_panel_challenge';
const KEY_CD_UNTIL = 'login_panel_cd_until'; // 倒计时截止时间戳(ms)

Component({
    data: {
        // 微信登录状态
        wxTrying: false,
        wxError: '',
        // 邮箱登录表单是否展开
        showEmail: false,
        email: '',
        code: '',
        sending: false,
        submitting: false,
        countdown: 0,
        tip: '',
        error: '',
    },

    lifetimes: {
        attached() {
            this.alive = true;
            // 不自动登录：由用户自行选择登录方式（点击微信一键登录或使用邮箱验证码）
            // 恢复上次填写的邮箱、已发送的验证码会话与剩余倒计时
            const email = wx.getStorageSync(KEY_EMAIL) || '';
            const challenge = wx.getStorageSync(KEY_CHALLENGE) || null;
            const cdUntil = Number(wx.getStorageSync(KEY_CD_UNTIL)) || 0;
            const remaining = Math.max(0, Math.ceil((cdUntil - Date.now()) / 1000));
            if (challenge && remaining > 0) {
                this.challenge = challenge;
                this.setData({
                    email: email,
                    countdown: remaining,
                    tip: '验证码已发送，请查收邮件',
                    showEmail: true,
                });
                this.startCountdown();
            } else if (email) {
                this.setData({ email: email, showEmail: true });
            }
        },
        detached() {
            this.alive = false;
            this.stopCountdown();
        },
    },

    methods: {
        // 微信一键登录：wx.login 拿 code → 云端换会话（新用户自动注册）
        // auto=true 为进入页面自动尝试（失败静默降级到邮箱表单）；false 为用户手动点击（失败显示错误）
        tryWechatLogin(auto) {
            if (this.data.wxTrying) {
                return;
            }
            this.setData({ wxTrying: true, wxError: '' });
            const finish = (patch) => {
                if (this.alive === false) {
                    return;
                }
                this.setData(Object.assign({ wxTrying: false }, patch || {}));
            };
            wx.login({
                success: ({ code }) => {
                    if (!code) {
                        finish({ wxError: auto ? '' : '微信登录失败，请重试', showEmail: true });
                        return;
                    }
                    const appid = wx.getAccountInfoSync().miniProgram.appId;
                    cloud.auth.signInWithWechat(code, appid).then((result) => {
                        if (this.alive === false) {
                            return;
                        }
                        if (result.error) {
                            const msg = result.error.message || '微信登录失败，请重试';
                            finish({
                                wxError: auto ? '微信快捷登录暂不可用，可用邮箱验证码登录' : msg,
                                showEmail: true,
                            });
                            return;
                        }
                        // 登录成功：刷新全局会话缓存，通知页面
                        getApp().resetSession();
                        finish({});
                        this.triggerEvent('signedin');
                    }).catch(() => {
                        finish({
                            wxError: auto ? '微信快捷登录暂不可用，可用邮箱验证码登录' : '微信登录失败，请重试',
                            showEmail: true,
                        });
                    });
                },
                fail: (err) => {
                    finish({
                        wxError: auto ? '' : (err && err.errMsg ? err.errMsg : '微信登录失败，请重试'),
                        showEmail: true,
                    });
                },
            });
        },

        onWxLoginTap() {
            this.tryWechatLogin(false);
        },

        toggleEmail() {
            this.setData({ showEmail: !this.data.showEmail, error: '', tip: '' });
        },

        onEmailInput(event) {
            const email = event.detail.value;
            wx.setStorageSync(KEY_EMAIL, email);
            this.setData({ email: email, error: '' });
        },

        onCodeInput(event) {
            this.setData({ code: event.detail.value, error: '' });
        },

        async sendCode() {
            if (this.data.sending || this.data.countdown > 0) {
                return;
            }
            const email = (this.data.email || '').trim();
            if (!EMAIL_RE.test(email)) {
                this.setData({ error: '请输入正确的邮箱地址' });
                return;
            }
            this.setData({ sending: true, error: '', tip: '' });
            let sent;
            try {
                sent = await cloud.auth.sendOtp({ email: email });
            } catch (error) {
                sent = { data: null, error: { message: '' } };
            }
            if (this.alive === false) {
                return;
            }
            this.setData({ sending: false });
            if (sent.error) {
                this.setData({ error: sent.error.message || '验证码发送失败，请重试' });
                return;
            }
            this.challenge = {
                email: email,
                verificationId: sent.data.verificationId,
                isExistingUser: sent.data.isExistingUser,
            };
            // 持久化验证码会话与倒计时，切屏/组件重建后可恢复
            wx.setStorageSync(KEY_CHALLENGE, this.challenge);
            wx.setStorageSync(KEY_CD_UNTIL, Date.now() + COUNTDOWN_SECONDS * 1000);
            this.setData({ tip: '验证码已发送，请查收邮件', countdown: COUNTDOWN_SECONDS });
            this.startCountdown();
        },

        async submit() {
            if (this.data.submitting) {
                return;
            }
            const email = (this.data.email || '').trim();
            const code = (this.data.code || '').trim();
            if (!EMAIL_RE.test(email)) {
                this.setData({ error: '请输入正确的邮箱地址' });
                return;
            }
            if (code === '') {
                this.setData({ error: '请输入邮箱收到的验证码' });
                return;
            }
            const pending = this.challenge;
            if (!pending || pending.email !== email) {
                this.setData({ error: '请先获取当前邮箱的验证码' });
                return;
            }
            this.setData({ submitting: true, error: '', tip: '' });
            let completed;
            try {
                completed = await cloud.auth.verifyOtp({
                    email: pending.email,
                    verificationId: pending.verificationId,
                    isExistingUser: pending.isExistingUser,
                    token: code,
                });
            } catch (error) {
                completed = { data: null, error: { message: '' } };
            }
            if (this.alive === false) {
                return;
            }
            this.setData({ submitting: false });
            if (completed.error) {
                this.setData({ error: completed.error.message || '登录失败，请重试' });
                return;
            }
            this.challenge = null;
            // 登录成功，清空本地暂存
            wx.removeStorageSync(KEY_CHALLENGE);
            wx.removeStorageSync(KEY_CD_UNTIL);
            wx.removeStorageSync(KEY_EMAIL);
            getApp().resetSession();
            this.setData({ email: '', code: '', tip: '' });
            this.triggerEvent('signedin');
        },

        startCountdown() {
            this.stopCountdown();
            this.countdownTimer = setInterval(() => {
                const next = this.data.countdown - 1;
                if (next <= 0) {
                    this.stopCountdown();
                    this.setData({ countdown: 0 });
                    // 倒计时结束，验证码会话视为过期，清除暂存
                    wx.removeStorageSync(KEY_CHALLENGE);
                    wx.removeStorageSync(KEY_CD_UNTIL);
                    return;
                }
                this.setData({ countdown: next });
            }, 1000);
        },

        stopCountdown() {
            if (this.countdownTimer) {
                clearInterval(this.countdownTimer);
                this.countdownTimer = null;
            }
        },
    },
});
