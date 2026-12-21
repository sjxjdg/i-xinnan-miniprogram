// 统一错误类型：status -> HTTP 状态码，code -> 机器可读错误码，message -> 可直接展示的中文提示
class HttpError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'HttpError';
        this.status = status;
        this.code = code;
    }
}

// 包装 async 路由，异常交给全局错误处理中间件
function asyncRoute(fn) {
    return function (req, res, next) {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
}

module.exports = { HttpError, asyncRoute };
