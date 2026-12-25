// 管理后台账密：scrypt 加盐哈希（Node 内置 crypto，无第三方依赖）
const crypto = require('crypto');

function hashPassword(pwd) {
    const salt = crypto.randomBytes(16).toString('hex');
    const dk = crypto.scryptSync(String(pwd), salt, 32).toString('hex');
    return 'scrypt$' + salt + '$' + dk;
}

function verifyPassword(pwd, stored) {
    try {
        const parts = String(stored || '').split('$');
        if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return false;
        const dk = crypto.scryptSync(String(pwd), parts[1], 32);
        const expected = Buffer.from(parts[2], 'hex');
        return expected.length === dk.length && crypto.timingSafeEqual(dk, expected);
    } catch (e) {
        return false;
    }
}

// 异步版：scrypt 交给 libuv 线程池，避免同步哈希阻塞 Node 事件循环拖垮其它接口。
// 高并发登录时只是登录请求排队，healthz / 数据接口 / 静态页仍可正常响应。
function verifyPasswordAsync(pwd, stored) {
    return new Promise((resolve) => {
        try {
            const parts = String(stored || '').split('$');
            if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return resolve(false);
            crypto.scrypt(String(pwd), parts[1], 32, (err, dk) => {
                if (err) return resolve(false);
                try {
                    const expected = Buffer.from(parts[2], 'hex');
                    resolve(expected.length === dk.length && crypto.timingSafeEqual(dk, expected));
                } catch (e) { resolve(false); }
            });
        } catch (e) { resolve(false); }
    });
}

module.exports = { hashPassword, verifyPassword, verifyPasswordAsync };
