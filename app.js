const { cloud } = require('./utils/cloud');

App({
    globalData: {},

    // 全局登录态缓存：登录或退出后必须调用 resetSession() 重置
    ensureSession() {
        if (!this.sessionPromise) {
            this.sessionPromise = cloud.auth.getSession();
        }
        return this.sessionPromise;
    },

    resetSession() {
        this.sessionPromise = null;
    },
});
