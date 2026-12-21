// A2 三份行为清单：基础分8项 / 加分10项 / 扣分10项，可视化查询
const { BEHAVIOR_LISTS } = require('../../utils/communityData');

Page({
    data: {
        tabs: BEHAVIOR_LISTS.map(item => ({ key: item.key, label: item.label })),
        activeKey: 'base',
        current: BEHAVIOR_LISTS[0],
        keyword: '',
        filteredItems: BEHAVIOR_LISTS[0].items,
        expandedNo: null,
    },

    switchTab(event) {
        const key = event.currentTarget.dataset.key;
        const found = BEHAVIOR_LISTS.find(item => item.key === key);
        if (!found) {
            return;
        }
        this.setData({
            activeKey: key,
            current: found,
            keyword: '',
            filteredItems: found.items,
            expandedNo: null,
        });
    },

    onInput(event) {
        const keyword = event.detail.value;
        const items = this.data.current.items;
        const kw = (keyword || '').trim().toLowerCase();
        const filteredItems = kw
            ? items.filter(item => (item.name + item.detail + item.chapter + (item.evidence || '')).toLowerCase().indexOf(kw) !== -1)
            : items;
        this.setData({ keyword: keyword, filteredItems: filteredItems });
    },

    clearKeyword() {
        this.setData({ keyword: '', filteredItems: this.data.current.items });
    },

    toggleItem(event) {
        const no = Number(event.currentTarget.dataset.no);
        this.setData({ expandedNo: this.data.expandedNo === no ? null : no });
    },

    goCovenant() {
        wx.navigateTo({ url: '/pages/covenant/covenant' });
    },
});
