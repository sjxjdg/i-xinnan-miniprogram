// 发送邮箱验证码（SMTP）。未配置 SMTP 且 OTP_DEV_MODE=true 时把验证码打到日志，便于本地联调。
const nodemailer = require('nodemailer');
const config = require('../config');

let transporter = null;

function getTransporter() {
    if (transporter) return transporter;
    if (!config.smtp.host || !config.smtp.user || !config.smtp.pass) {
        return null;
    }
    transporter = nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: { user: config.smtp.user, pass: config.smtp.pass },
    });
    return transporter;
}

async function sendOtpEmail(email, code) {
    const tx = getTransporter();
    if (!tx) {
        if (config.otpDevMode && !config.isProd) {
            console.log('[mailer][DEV] 验证码(未配置 SMTP，仅日志输出): ' + email + ' -> ' + code);
            return { devMode: true };
        }
        throw new Error('邮件服务未配置（请填写 .env 的 SMTP_*）');
    }
    await tx.sendMail({
        from: config.smtp.from || config.smtp.user,
        to: email,
        subject: '【新南社区】邮箱登录验证码',
        text: '你的验证码是 ' + code + '，10 分钟内有效。若非本人操作请忽略本邮件。',
    });
    return { devMode: false };
}

module.exports = { sendOtpEmail };
