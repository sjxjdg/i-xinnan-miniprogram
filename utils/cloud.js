// 云服务客户端：全应用唯一实例。
// 两种数据源二选一，业务代码零改动：
//   1) false（默认）：WorkBuddy 云服务（@tencent-ai/workbuddy-cloud-sdk）
//   2) true：自建后端（utils/cloud-local.js 兼容层，接口形状与 SDK 一致）
// 切换步骤：USE_SELF_HOSTED 改 true → LOCAL_API_BASE 填备案 HTTPS 域名 → 微信后台配置 request 合法域名。

const USE_SELF_HOSTED = false;
const LOCAL_API_BASE = 'https://api.example.com';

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
