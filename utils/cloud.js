// 云服务客户端：全应用唯一实例。
// 两种数据源二选一，业务代码零改动：
//   1) false（默认）：WorkBuddy 云服务（@tencent-ai/workbuddy-cloud-sdk）
//   2) true：自建后端（utils/cloud-local.js 兼容层，接口形状与 SDK 一致）
// 切换步骤：USE_SELF_HOSTED 改 true → LOCAL_API_BASE 填手机可访问的 HTTPS 地址 → 正式发布时再配 request 合法域名。
// 云主机已部署好自建后端（MySQL 8.0.29），业务页面零改动。
// 真机调试/开发者工具默认「不校验合法域名、TLS 版本及 HTTPS 证书」，故测试阶段无需备案域名。
// 注意：LOCAL_API_BASE 必须是手机能访问的地址，不能填云主机内网 IP（10.0.0.3）。
// 当前由 scripts/serveo-guard.js 在公网隧道地址变化时自动同步本行；正式上架改成备案域名即可。

const USE_SELF_HOSTED = true;
const LOCAL_API_BASE = 'https://fbcc66c326c6a4c0-220-154-68-236.serveousercontent.com';

let cloud;
let publicConfig;

if (USE_SELF_HOSTED) {
    const { createLocalCloud } = require('./cloud-local');
    cloud = createLocalCloud({ baseUrl: LOCAL_API_BASE });
    publicConfig = { endpoint: LOCAL_API_BASE };
} else {
    const { createMiniProgramWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk/miniprogram');
    const { createDiagnosticWx } = require('./workbuddy-cloud-diagnostics');

    publicConfig = {
        endpoint: 'https://mp-api.app.workbuddy.host',
        publishableKey: 'wbpk_11asObXIZDPi2PuV14WDxu_FkJS0HPv467n7R7A0ntM7uKt62fojpPg',
        workBuddyOAuthClientId: 'cb_jq6QyEPkOkJXPcpz0JxS_wbapp_11asObXIZDPi2PuV14WDxu',
    };

    cloud = createMiniProgramWorkBuddyCloud({
        endpoint: publicConfig.endpoint,
        publishableKey: publicConfig.publishableKey,
        workBuddyOAuthClientId: publicConfig.workBuddyOAuthClientId,
        wx: createDiagnosticWx(wx),
    });
}

module.exports = { cloud, publicConfig };
