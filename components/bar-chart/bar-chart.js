// G3 图表基建：轻量横向条形图（无需 canvas/图表库，纯 WXML 渲染，适合人口统计与大屏指标排行）
// items: [{ label, count|value, percent? }]；percent 缺省时按最大值相对换算；maxItems 限制展示条数（其余归入「其他」）
Component({
    options: {
        styleIsolation: 'apply-shared',
    },
    properties: {
        items: { type: Array, value: [] },
        unit: { type: String, value: '人' },
        color: { type: String, value: '#2a5bd7' },
        maxItems: { type: Number, value: 12 },
        showRank: { type: Boolean, value: true },
        emptyText: { type: String, value: '暂无可统计数据' },
    },
    data: {
        bars: [],
    },
    observers: {
        'items, maxItems, unit': function () {
            this.rebuild();
        },
    },
    lifetimes: {
        attached() {
            this.rebuild();
        },
    },
    methods: {
        rebuild() {
            const raw = Array.isArray(this.data.items) ? this.data.items : [];
            const unit = this.data.unit || '';
            const maxItems = Math.max(1, Number(this.data.maxItems) || 12);
            let list = raw.map(x => ({
                label: String((x && (x.label != null ? x.label : x.name)) || '未填写'),
                count: Number((x && (x.count != null ? x.count : x.value)) || 0),
                percent: x && x.percent != null ? Number(x.percent) : null,
            })).filter(x => x.count > 0 || x.percent != null);

            if (list.length > maxItems) {
                const head = list.slice(0, maxItems - 1);
                const rest = list.slice(maxItems - 1);
                const restCount = rest.reduce((acc, x) => acc + x.count, 0);
                const restPercent = rest.reduce((acc, x) => acc + (x.percent || 0), 0);
                head.push({ label: '其他（' + rest.length + ' 项）', count: restCount, percent: rest.length ? Math.round(restPercent) : null });
                list = head;
            }
            const maxCount = list.reduce((m, x) => Math.max(m, x.count), 0) || 1;
            const bars = list.map((x, i) => {
                const pct = x.percent != null ? Math.max(0, Math.min(100, x.percent)) : Math.round(x.count * 100 / maxCount);
                return {
                    rank: i + 1,
                    label: x.label,
                    count: x.count,
                    valueText: x.count + (unit ? ' ' + unit : ''),
                    percent: pct,
                    percentText: x.percent != null ? pct + '%' : '',
                };
            });
            this.setData({ bars });
        },
    },
});
