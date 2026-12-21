// G3 图表与数字卡片基建：统一指标卡（label + 数值 + 单位 + 说明 + 色调）
// 被人口统计、内部管理概览、党建大屏等复用，避免各页重复写卡片样式。
Component({
    options: {
        styleIsolation: 'apply-shared',
    },
    properties: {
        label: { type: String, value: '' },
        value: { type: String, value: '—' },
        unit: { type: String, value: '' },
        sub: { type: String, value: '' },
        tone: { type: String, value: 'primary' }, // primary | success | warn | danger | neutral
        clickable: { type: Boolean, value: false },
    },
    methods: {
        onTap() {
            if (this.data.clickable) this.triggerEvent('tapcard');
        },
    },
});
