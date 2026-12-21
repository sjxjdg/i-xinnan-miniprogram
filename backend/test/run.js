// 轻量测试入口（无第三方测试框架）：node test/run.js
const path = require('path');

(async () => {
    const files = ['policy.test.js', 'query.test.js', 'routes.test.js', 'shim.test.js'];
    let failed = 0;
    for (const f of files) {
        try {
            const fn = require(path.join(__dirname, f));
            await fn();
            console.log('[PASS] ' + f);
        } catch (e) {
            failed++;
            console.error('[FAIL] ' + f + '\n' + ((e && e.stack) || e));
        }
    }
    if (failed > 0) {
        console.error('\n' + failed + ' 个测试文件失败');
        process.exit(1);
    }
    console.log('\n全部测试通过');
})();
