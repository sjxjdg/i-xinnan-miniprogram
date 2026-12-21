// 兑换凭据码工具（2026-12-08 起：8 位「数字 + 大写字母」混合码）
// 字符集剔除了易混淆的 I / O / 0 / 1，减少工作人员手工输码出错。
// 32^8 ≈ 1.1e12 组合，重复概率可忽略。
const CODE_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

// 生成 8 位兑换码，如 "K7M2QX9B"
function generateRedeemCode() {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i += 1) {
        code += CODE_CHARSET.charAt(Math.floor(Math.random() * CODE_CHARSET.length));
    }
    return code;
}

// 输入归一化：转大写、去掉空格/连字符等非字母数字、截断到 8 位
// 兼容历史 6 位纯数字码（不补齐、不改变长度）
function normalizeRedeemCode(value) {
    return String(value || '')
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '')
        .slice(0, CODE_LENGTH);
}

// 是否为合法兑换码（新码 8 位；历史 6 位纯数字码仍放行）
function isValidRedeemCode(code) {
    const value = String(code || '');
    return (value.length === CODE_LENGTH && /^[0-9A-Z]+$/.test(value)) || /^[0-9]{6}$/.test(value);
}

module.exports = { generateRedeemCode, normalizeRedeemCode, isValidRedeemCode, CODE_LENGTH };
