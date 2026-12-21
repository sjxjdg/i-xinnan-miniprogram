// A3 办事指南 /「一件事」主题服务：一次告知、一表申请、一站办结
const { SERVICE_GUIDES } = require('../../utils/communityData');

Page({
    data: {
        guides: SERVICE_GUIDES,
        expandedId: null,
    },

    toggleGuide(event) {
        const id = event.currentTarget.dataset.id;
        this.setData({ expandedId: this.data.expandedId === id ? null : id });
    },

    goService(event) {
        const path = event.currentTarget.dataset.path;
        if (!path) {
            return;
        }
        wx.navigateTo({
            url: path,
            fail: () => wx.showToast({ title: '页面暂未开放', icon: 'none' }),
        });
    },
});
