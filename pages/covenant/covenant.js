// A1 居民公约：12 篇按篇收录 + 关键词检索，关联行为清单
const { COVENANT_CHAPTERS } = require('../../utils/communityData');

function filterChapters(keyword) {
    const kw = (keyword || '').trim().toLowerCase();
    if (!kw) {
        return COVENANT_CHAPTERS;
    }
    return COVENANT_CHAPTERS.filter(item => {
        const haystack = (item.title + item.points + item.clauses + (item.articles || []).join('')).toLowerCase();
        return haystack.indexOf(kw) !== -1;
    });
}

Page({
    data: {
        keyword: '',
        chapters: COVENANT_CHAPTERS,
        filteredChapters: COVENANT_CHAPTERS,
        expandedId: null,
    },

    onInput(event) {
        const keyword = event.detail.value;
        this.setData({ keyword: keyword, filteredChapters: filterChapters(keyword) });
    },

    clearKeyword() {
        this.setData({ keyword: '', filteredChapters: COVENANT_CHAPTERS });
    },

    toggleChapter(event) {
        const id = Number(event.currentTarget.dataset.id);
        this.setData({ expandedId: this.data.expandedId === id ? null : id });
    },

    goRules() {
        wx.navigateTo({ url: '/pages/rules/rules' });
    },
});
