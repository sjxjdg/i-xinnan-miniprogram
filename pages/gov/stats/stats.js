// H8 人口数据统计：按居民小组/性别/小区/年龄段/民族/文化程度/参保情况等多维度统计
// 说明：现有兼容层只支持 select/eq/order/limit，聚合在前端完成（单次最多 1000 行）。
const { cloud } = require('../../../utils/cloud');
const gov = require('../../../utils/gov');

const DIMENSIONS = [
    '居民小组', '性别', '小区', '年龄段', '民族',
    '文化程度', '参保情况', '人口状态', '信息来源',
];

Page({
    data: {
        authState: 'checking',
        adminState: 'checking',
        dimensions: DIMENSIONS,
        dimensionIndex: 0,
        total: 0,
        rows: [],
        loading: false,
        error: '',
    },

    onShow() {
        gov.guard(this, 'stats', 'read').then(ok => { if (ok) this.loadPopulation(); });
    },

    onSignedIn() { getApp().resetSession(); this.onShow(); },

    onDimensionChange(e) {
        this.setData({ dimensionIndex: Number(e.detail.value) });
        this.compute();
    },

    async loadPopulation() {
        this.setData({ loading: true, error: '' });
        const r = await cloud.database.from('population')
            .select('id,name,gender,birth_date,age,nation,education,marital,community,resident_group,insurance,population_status,info_source,created_at')
            .order('id', { ascending: false }).limit(1000);
        this.setData({ loading: false });
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '人口数据加载失败') }); return; }
        this._population = Array.isArray(r.data) ? r.data : [];
        this.compute();
    },

    compute() {
        const rows = this._population || [];
        const dimension = this.data.dimensions[this.data.dimensionIndex];
        this.setData({
            total: rows.length,
            rows: gov.groupBy(rows, dimension),
        });
    },
});
