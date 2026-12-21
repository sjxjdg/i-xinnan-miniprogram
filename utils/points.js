// 积分体系公共逻辑：家庭户聚合、积分转赠（邮箱/手机号/房号三选一）、待领取积分入账
const { cloud } = require('./cloud');
const { addPoints, toMessage } = require('./auth');

const ROOM_SEPARATOR = '|'; // transfers.to_value 中「小区|房号」的连接符

// 我已认证的住户记录（最多 20 条，覆盖多小区认证场景）
async function loadMyResidents(session) {
    if (!session || !session.user) {
        return [];
    }
    const result = await cloud.database
        .from('residents')
        .select('community,room,name,phone,status')
        .eq('owner_id', session.user.id)
        .eq('status', '已认证')
        .limit(20);
    if (result.error) {
        return [];
    }
    return Array.isArray(result.data) ? result.data : [];
}

// 家庭户 = 我的已认证记录中第一条的小区+房号（一个账号可认证多套房，主户取第一条）
function pickHousehold(residents) {
    if (!residents || residents.length === 0) {
        return null;
    }
    const first = residents[0];
    return { community: first.community, room: first.room };
}

// 全社区积分（登录用户可读所有积分流水）：按 owner_id 汇总个人积分，再按认证房号归户
// 返回 { houseTotal: 户总分, rank: 户排名(1 起), leaderboard: [ {house, total, rank} ], myTotal }
async function getHouseholdStats() {
    const [pointsResult, residentsResult] = await Promise.all([
        cloud.database.from('points_records').select('owner_id,delta').limit(1000),
        cloud.database.from('residents').select('owner_id,community,room,name,phone,status').eq('status', '已认证').limit(500),
    ]);
    if (pointsResult.error || residentsResult.error) {
        return { error: (pointsResult.error && pointsResult.error.message) || (residentsResult.error && residentsResult.error.message) || '积分统计失败' };
    }
    const pointsRows = Array.isArray(pointsResult.data) ? pointsResult.data : [];
    const residentRows = Array.isArray(residentsResult.data) ? residentsResult.data : [];
    // 个人积分
    const byOwner = {};
    for (const row of pointsRows) {
        const delta = Number(row.delta);
        if (!Number.isFinite(delta) || !row.owner_id) {
            continue;
        }
        byOwner[row.owner_id] = (byOwner[row.owner_id] || 0) + delta;
    }
    // 归户：同一「小区|房号」下所有认证成员积分相加；无认证记录的按个人计
    const houseTotals = {};
    const ownerHouse = {};
    for (const row of residentRows) {
        if (!row.owner_id) {
            continue;
        }
        ownerHouse[row.owner_id] = row.community + ROOM_SEPARATOR + row.room;
    }
    for (const ownerId of Object.keys(byOwner)) {
        const house = ownerHouse[ownerId] || '个人·' + ownerId.slice(0, 8);
        houseTotals[house] = (houseTotals[house] || 0) + byOwner[ownerId];
    }
    const leaderboard = Object.keys(houseTotals)
        .map(house => ({ house: house, total: houseTotals[house] }))
        .sort((a, b) => b.total - a.total)
        .map((item, index) => ({ house: item.house, total: item.total, rank: index + 1 }));
    return { leaderboard: leaderboard, houseTotals: houseTotals, ownerHouse: ownerHouse, ownerPoints: byOwner };
}

// 发起积分转赠（或后台手动加分）：接收人邮箱/手机号/房号三选一
// 手机号与房号会尝试通过已认证住户解析出对方 owner_id，解析不到则进入「待领取」
async function createTransfer(options) {
    const { fromName, toType, toValue, amount, note } = options;
    const payload = {
        from_name: fromName || '',
        to_type: toType,
        to_value: toValue,
        to_owner: null,
        amount: amount,
        note: note || '',
        status: '待领取',
    };
    // 通过住户认证解析接收人
    if (toType === 'phone' || toType === 'room') {
        const query = cloud.database
            .from('residents')
            .select('owner_id')
            .eq('status', '已认证')
            .limit(1);
        const resolved = toType === 'phone'
            ? await query.eq('phone', toValue)
            : await query.eq('community', toValue.split(ROOM_SEPARATOR)[0]).eq('room', toValue.split(ROOM_SEPARATOR)[1]);
        if (!resolved.error && Array.isArray(resolved.data) && resolved.data.length > 0) {
            payload.to_owner = resolved.data[0].owner_id;
        }
    }
    const result = await cloud.database.from('transfers').insert(payload).select('id');
    return result;
}

// 领取属于我的待领取积分：
// 匹配规则：to_owner 是我 / to_value 等于我的邮箱 / 等于我认证的手机号 / 等于我认证的小区|房号
// 返回实际入账笔数
async function claimPendingTransfers(session) {
    if (!session || !session.user) {
        return 0;
    }
    const uid = session.user.id;
    const myEmail = (session.user.email || '').trim();
    const myResidents = await loadMyResidents(session);
    const result = await cloud.database
        .from('transfers')
        .select('id,from_name,to_type,to_value,amount,note')
        .eq('status', '待领取')
        .limit(50);
    if (result.error) {
        return 0;
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    let claimed = 0;
    for (const row of rows) {
        const matched =
            row.to_owner === uid ||
            (row.to_type === 'email' && myEmail !== '' && row.to_value === myEmail) ||
            myResidents.some(r =>
                (row.to_type === 'phone' && row.to_value === r.phone) ||
                (row.to_type === 'room' && row.to_value === r.community + ROOM_SEPARATOR + r.room));
        if (!matched) {
            continue;
        }
        const update = await cloud.database
            .from('transfers')
            .update({ status: '已领取', to_owner: uid, claimed_at: new Date().toISOString() })
            .eq('id', row.id)
            .eq('status', '待领取')
            .select('id');
        const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
        if (affected.length === 0) {
            continue; // 被别人先领走或失败，跳过
        }
        await addPoints(Number(row.amount) || 0, (row.note || '积分转入') + '（来自' + (row.from_name || '邻居') + '）');
        claimed += 1;
    }
    return claimed;
}

module.exports = { loadMyResidents, pickHousehold, getHouseholdStats, createTransfer, claimPendingTransfers, ROOM_SEPARATOR, toMessage };
