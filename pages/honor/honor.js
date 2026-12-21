// A6 积分红黑榜公示：按文档口径「季度加分≥10 或年度累计加分≥20 列入红榜；
// 季度扣分≥5 或年度扣分≥10 列入黑榜」，门槛全部读 point_config，另附家庭户累计积分排名。
const { cloud } = require('../../utils/cloud');
const pointsLib = require('../../utils/points');

// 兑换支出、转赠/转入属于积分流转，不计入加扣分核定
function isScoreReason(reason) {
    return !/兑换|转赠|积分转入/.test(String(reason || ''));
}

// 按 points_records 流水聚合本季度 / 本年度的家庭户加分、扣分（绝对值）
async function loadPeriodStats(ownerHouse) {
    const [pointsResult, residentsResult] = await Promise.all([
        cloud.database.from('points_records').select('owner_id,delta,reason,created_at').limit(1000),
        cloud.database.from('residents').select('owner_id,community,room,status').eq('status', '已认证').limit(500),
    ]);
    if (pointsResult.error || residentsResult.error) {
        return null;
    }
    const houses = Object.assign({}, ownerHouse || {});
    (Array.isArray(residentsResult.data) ? residentsResult.data : []).forEach(row => {
        if (row.owner_id) {
            houses[row.owner_id] = row.community + '|' + row.room;
        }
    });
    const now = new Date();
    const year = now.getFullYear();
    const quarterStart = new Date(year, Math.floor(now.getMonth() / 3) * 3, 1).getTime();
    const yearStart = new Date(year, 0, 1).getTime();
    const agg = {};
    const bucket = house => {
        if (!agg[house]) {
            agg[house] = { qPlus: 0, qMinus: 0, yPlus: 0, yMinus: 0 };
        }
        return agg[house];
    };
    (Array.isArray(pointsResult.data) ? pointsResult.data : []).forEach(row => {
        const delta = Number(row.delta);
        if (!Number.isFinite(delta) || delta === 0 || !row.owner_id || !isScoreReason(row.reason)) {
            return;
        }
        const ts = row.created_at ? new Date(row.created_at).getTime() : NaN;
        if (!Number.isFinite(ts)) {
            return;
        }
        const inYear = ts >= yearStart;
        const inQuarter = inYear && ts >= quarterStart;
        if (!inYear) {
            return;
        }
        const house = houses[row.owner_id] || '个人·' + String(row.owner_id).slice(0, 8);
        const item = bucket(house);
        if (delta > 0) {
            item.yPlus += delta;
            if (inQuarter) item.qPlus += delta;
        } else {
            item.yMinus += -delta;
            if (inQuarter) item.qMinus += -delta;
        }
    });
    return agg;
}

Page({
    data: {
        baseScore: 80,
        redPlus: 10,
        redYearPlus: 20,
        blackMinus: 5,
        blackYearMinus: 10,
        redList: [],
        blackList: [],
        ranking: [],
        periodLabel: '',
        approx: false,
        loading: true,
        error: '',
    },

    async onLoad() {
        // 读取后台配置门槛（失败则用文档默认值）
        try {
            const cfg = await cloud.database.from('point_config')
                .select('config_key,config_value').limit(50);
            if (!cfg.error && Array.isArray(cfg.data)) {
                const map = {};
                cfg.data.forEach(row => { map[row.config_key] = row.config_value; });
                const patch = {};
                if (map.base_score !== undefined) patch.baseScore = Number(map.base_score) || 80;
                if (map.red_quarter_plus !== undefined) patch.redPlus = Number(map.red_quarter_plus) || 10;
                if (map.red_year_plus !== undefined) patch.redYearPlus = Number(map.red_year_plus) || 20;
                if (map.black_quarter_minus !== undefined) patch.blackMinus = Number(map.black_quarter_minus) || 5;
                if (map.black_year_minus !== undefined) patch.blackYearMinus = Number(map.black_year_minus) || 10;
                this.setData(patch);
            }
        } catch (ignore) {
            // 配置读取失败静默降级到默认值
        }
        const now = new Date();
        this.setData({ periodLabel: now.getFullYear() + ' 年第 ' + (Math.floor(now.getMonth() / 3) + 1) + ' 季度 / ' + now.getFullYear() + ' 年度' });
        this.loadRanking();
    },

    async loadRanking() {
        this.setData({ loading: true, error: '' });
        const stats = await pointsLib.getHouseholdStats();
        if (stats.error) {
            this.setData({ loading: false, error: stats.error });
            return;
        }
        const base = this.data.baseScore;
        const period = await loadPeriodStats(stats.ownerHouse);
        const approx = !period; // 流水不可读时降级为累计口径
        const ranking = (stats.leaderboard || []).slice(0, 30).map(item => ({
            rank: item.rank,
            house: item.house.replace('|', ' '),
            key: item.house,
            total: item.total,
            diff: item.total - base,
        }));
        const list = approx ? ranking : (stats.leaderboard || []).map(item => ({
            rank: item.rank,
            house: item.house.replace('|', ' '),
            key: item.house,
            total: item.total,
            diff: item.total - base,
        }));
        const redList = [];
        const blackList = [];
        list.forEach(item => {
            const p = approx
                ? { qPlus: Math.max(0, item.diff), qMinus: Math.max(0, -item.diff), yPlus: Math.max(0, item.diff), yMinus: Math.max(0, -item.diff) }
                : (period[item.key] || { qPlus: 0, qMinus: 0, yPlus: 0, yMinus: 0 });
            const redWhy = [];
            if (p.qPlus >= this.data.redPlus) redWhy.push('季度加分 ' + p.qPlus);
            if (p.yPlus >= this.data.redYearPlus) redWhy.push('年度累计加分 ' + p.yPlus);
            if (redWhy.length > 0) redList.push(Object.assign({}, item, { why: redWhy.join(' / ') }));
            const blackWhy = [];
            if (p.qMinus >= this.data.blackMinus) blackWhy.push('季度扣分 ' + p.qMinus);
            if (p.yMinus >= this.data.blackYearMinus) blackWhy.push('年度扣分 ' + p.yMinus);
            if (blackWhy.length > 0) blackList.push(Object.assign({}, item, { why: blackWhy.join(' / ') }));
        });
        blackList.sort((a, b) => a.total - b.total);
        redList.sort((a, b) => b.total - a.total);
        this.setData({ loading: false, approx: approx, ranking: ranking, redList: redList, blackList: blackList });
    },

    goRules() {
        wx.navigateTo({ url: '/pages/rules/rules' });
    },
});
