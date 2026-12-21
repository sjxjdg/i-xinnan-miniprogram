// 基础常量：分管小区与业务选项。小区名称可在确认后在此处修改。
// 2026-12-08 按社区提供的正式名称替换（括号内为原/俗称）。顺序即下拉默认顺序。
const COMMUNITIES = [
    '金地山湖城（金地湖山大境）',
    '黄江中信凯旋城（红树山）',
    '黄江碧桂园（碧桂园翡翠山）',
    '锦绣香江花园（班芙春天）',
    '叁悦花园（保利）',
    '梅塘农民公寓（梅塘花园）',
    '卧龙名苑（霖峰壹山境）',
    '悦湖花园（富基）',
];

// 简称：去掉「（…）」里的俗称，用于首页天气栏等窄位置展示
function communityShort(name) {
    return String(name || '').replace(/[（(].*?[)）]\s*$/, '').trim() || String(name || '');
}

const COMPLAINT_TYPES = ['环境卫生', '设施维修', '噪音扰民', '停车管理', '安全管理', '其他'];

const ROOMS = ['党群活动室', '阅览室', '棋牌室', '健身室', '多功能厅', '儿童活动室'];

const TIME_SLOTS = ['08:00-10:00', '10:00-12:00', '14:00-16:00', '16:00-18:00', '19:00-21:00'];

// 天气提醒：演示数据。接入真实天气需在服务端调用天气接口，前端只展示提醒文案。
const WEATHER = {
    city: 'i新南',
    date: '今日',
    temp: '18~26℃',
    text: '多云转小雨',
    tip: '今天傍晚有雨，出行请带伞；早晚温差较大，注意添衣。',
};

const POINT_RULES = {
    complaint: 5,
    payment: 20,
    booking: 2,
};

// 社区地图（2026-11-26 按腾讯地图 POI 实测坐标校准，GCJ-02）
// 党群服务中心：田星路13号（22.848735,113.970356）；其余为各小区 POI 点位。
// 2026-12-08 点位标题更新为小区正式名称（与 COMMUNITIES 对齐）。
// 中信凯旋城/梅塘农民公寓/悦湖花园 暂缺可靠坐标，未上图，待现场核实后补。
const COMMUNITY_MAP = {
    center: { latitude: 22.8502, longitude: 113.9793 },
    scale: 12,
    // 「导航打开」的目标点：党群服务中心真实坐标
    navTarget: {
        latitude: 22.848735,
        longitude: 113.970356,
        name: '新南社区党群服务中心',
        address: '东莞市黄江镇田星路13号',
    },
    // 辖区示意圈（约 0.92 km² → 半径 550m，以党群服务中心为圆心）
    circles: [
        {
            latitude: 22.848735,
            longitude: 113.970356,
            radius: 550,
            color: '#3b6ef5aa',
            fillColor: '#3b6ef522',
        },
    ],
    markers: [
        { id: 1, title: '新南社区党群服务中心', latitude: 22.848735, longitude: 113.970356, iconPath: '/images/map-pin-blue.png', width: 24, height: 32 },
        { id: 2, title: '锦绣香江花园', latitude: 22.867599, longitude: 113.988066, iconPath: '/images/map-pin-red.png', width: 24, height: 32 },
        { id: 3, title: '黄江碧桂园', latitude: 22.864301, longitude: 113.984536, iconPath: '/images/map-pin-red.png', width: 24, height: 32 },
        { id: 4, title: '金地山湖城', latitude: 22.858879, longitude: 113.980980, iconPath: '/images/map-pin-red.png', width: 24, height: 32 },
        { id: 5, title: '叁悦花园', latitude: 22.846663, longitude: 113.980449, iconPath: '/images/map-pin-red.png', width: 24, height: 32 },
        { id: 6, title: '新村小区', latitude: 22.846174, longitude: 113.984721, iconPath: '/images/map-pin-red.png', width: 24, height: 32 },
        { id: 7, title: '卧龙名苑', latitude: 22.831689, longitude: 113.982019, iconPath: '/images/map-pin-red.png', width: 24, height: 32 },
    ],
};

module.exports = { COMMUNITIES, communityShort, COMPLAINT_TYPES, ROOMS, TIME_SLOTS, WEATHER, POINT_RULES, COMMUNITY_MAP };
