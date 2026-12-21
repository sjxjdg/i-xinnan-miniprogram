// 身份判定与切换（展示层）
// 自动判定：登录后并行查 admins / merchants / residents（优先级 管理员>商户>户主>居民>访客）
// 手动切换：仅覆盖「首页展示哪个板块」，服务端 RLS 仍按 auth.uid() 校验，前端切换不会越权
const { cloud } = require('./cloud');
const permLib = require('./perm');

const ROLE_META = {
    staff: { key: 'staff', label: '工作人员', desc: '已进入工作人员工作台' },
    merchant: { key: 'merchant', label: '商户', desc: '商户身份已认证' },
    owner: { key: 'owner', label: '户主', desc: '已认证业主' },
    resident: { key: 'resident', label: '居民', desc: '已认证住户' },
    guest: { key: 'guest', label: '访客', desc: '完成认证后解锁更多服务' },
};

const ROLE_KEYS = ['staff', 'merchant', 'owner', 'resident', 'guest'];
const MANUAL_KEY = 'manualIdentityKey';

function guestIdentity() {
    return Object.assign({}, ROLE_META.guest, {
        isAdmin: false,
        staff: null,
        isMerchant: false,
        isOwner: false,
        isResident: false,
        merchant: null,
        resident: null,
        signedIn: false,
        autoKey: 'guest',
        autoLabel: '访客',
        manualKey: 'auto',
        isPreview: false,
    });
}

// 手动选择的身份：'auto' 表示跟随自动判定；其余为 ROLE_KEYS 之一
function getManualIdentity() {
    try {
        const value = wx.getStorageSync(MANUAL_KEY);
        return ROLE_KEYS.indexOf(value) >= 0 ? value : 'auto';
    } catch (e) {
        return 'auto';
    }
}

function setManualIdentity(key) {
    const value = (key === 'auto' || ROLE_KEYS.indexOf(key) >= 0) ? key : 'auto';
    wx.setStorageSync(MANUAL_KEY, value);
}

function clearManualIdentity() {
    setManualIdentity('auto');
}

// 真实身份（不受手动切换影响）
async function resolveAutoIdentity(session) {
    if (!session || !session.user || !session.user.id) {
        return guestIdentity();
    }
    const uid = String(session.user.id);
    const [adminRes, merchantRes, residentRes] = await Promise.all([
        cloud.database.from('admins').select('status')
            .eq('user_id', uid).eq('status', '已通过').limit(1),
        cloud.database.from('merchants').select('shop_name,category,contact,phone,status,reviewer_note')
            .eq('owner_id', uid).eq('status', '已认证')
            .order('created_at', { ascending: false }).limit(1),
        cloud.database.from('residents').select('community,room,name,role,status,face_status')
            .eq('owner_id', uid).eq('status', '已认证')
            .order('created_at', { ascending: false }).limit(20),
    ]);

    const isAdmin = !adminRes.error && Array.isArray(adminRes.data) && adminRes.data.length > 0;
    // G1：工作人员身份附带角色与权限矩阵（页面按模块权限显隐入口）
    const staff = isAdmin ? await permLib.loadPerms(session) : null;
    const merchant = !merchantRes.error && Array.isArray(merchantRes.data) && merchantRes.data.length > 0
        ? merchantRes.data[0] : null;
    const residents = !residentRes.error && Array.isArray(residentRes.data) ? residentRes.data : [];
    const resident = residents.length > 0 ? residents[0] : null;
    const isOwner = residents.some(row => row.role === '业主');
    const isResident = residents.length > 0;
    const isMerchant = !!merchant;

    let key = 'guest';
    if (isAdmin) {
        key = 'staff';
    } else if (isMerchant) {
        key = 'merchant';
    } else if (isOwner) {
        key = 'owner';
    } else if (isResident) {
        key = 'resident';
    }

    return Object.assign({}, ROLE_META[key], {
        isAdmin,
        staff,
        isMerchant,
        isOwner,
        isResident,
        merchant,
        resident,
        signedIn: true,
    });
}

// 展示身份：自动判定 + 手动覆盖（仅在已登录时允许覆盖）
async function resolveIdentity(session) {
    const auto = await resolveAutoIdentity(session);
    const manualKey = getManualIdentity();
    if (!auto.signedIn || manualKey === 'auto' || !ROLE_META[manualKey]) {
        return Object.assign({}, auto, {
            autoKey: auto.key,
            autoLabel: auto.label,
            manualKey: 'auto',
            isPreview: false,
        });
    }
    const meta = ROLE_META[manualKey];
    return Object.assign({}, auto, {
        key: manualKey,
        label: meta.label,
        desc: meta.desc,
        isAdmin: manualKey === 'staff',
        isMerchant: manualKey === 'merchant',
        isOwner: manualKey === 'owner',
        isResident: manualKey === 'resident' || manualKey === 'owner',
        autoKey: auto.key,
        autoLabel: auto.label,
        manualKey: manualKey,
        isPreview: manualKey !== auto.key,
    });
}

module.exports = {
    resolveIdentity,
    resolveAutoIdentity,
    guestIdentity,
    getManualIdentity,
    setManualIdentity,
    clearManualIdentity,
    ROLE_META,
    ROLE_KEYS,
};
