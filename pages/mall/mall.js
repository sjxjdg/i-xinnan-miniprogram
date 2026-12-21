// 积分商城：分类筛选 + 兑换（可选捐赠慈善）+ 兑换记录入 redemptions 表
const { cloud } = require('../../utils/cloud');
const { restoreAuth, getPoints, addPoints, toMessage } = require('../../utils/auth');
const pointsLib = require('../../utils/points');
const { generateRedeemCode } = require('../../utils/redeem-code');

Page({
    data: {
        authState: 'checking',
        points: 0,
        goods: [],
        categories: ['全部'],
        activeCategory: '全部',
        filteredGoods: [],
        loading: true,
        error: '',
        redeemingId: null,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                // 顺手领取属于我的待领取积分（他人转赠 / 后台活动加分）
                pointsLib.claimPendingTransfers(session);
                this.loadPoints();
            }
            this.loadGoods();
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                pointsLib.claimPendingTransfers(session);
                this.loadPoints();
            }
        });
    },

    async loadGoods() {
        this.setData({ loading: true, error: '' });
        const result = await cloud.database
            .from('goods')
            .select('id,name,points_cost,stock,description,category')
            .order('points_cost', { ascending: true })
            .limit(50);
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '商品加载失败'), goods: [], filteredGoods: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        const goods = rows.map(row => ({
            id: row.id,
            name: row.name,
            pointsCost: row.points_cost,
            stock: row.stock,
            description: row.description || '',
            category: row.category || '日用品',
            emoji: this.pickEmoji(row.name),
        }));
        // 分类去重，保持「全部」在最前
        const seen = {};
        const categories = ['全部'];
        for (const item of goods) {
            if (!seen[item.category]) {
                seen[item.category] = true;
                categories.push(item.category);
            }
        }
        this.setData({ loading: false, goods: goods, categories: categories });
        this.applyFilter(this.data.activeCategory, goods);
    },

    pickEmoji(name) {
        if (name.indexOf('纸') >= 0 || name.indexOf('巾') >= 0) {
            return '🧻';
        }
        if (name.indexOf('洗') >= 0) {
            return '🧴';
        }
        if (name.indexOf('垃') >= 0) {
            return '🛍️';
        }
        if (name.indexOf('油') >= 0 || name.indexOf('米') >= 0 || name.indexOf('面粉') >= 0) {
            return '🍚';
        }
        if (name.indexOf('伞') >= 0) {
            return '☂️';
        }
        if (name.indexOf('杯') >= 0) {
            return '🥤';
        }
        return '🎁';
    },

    handleCategory(event) {
        this.applyFilter(event.currentTarget.dataset.category, this.data.goods);
    },

    // list 参数避免依赖 setData 异步后的 this.data（切分类时传当前 goods）
    applyFilter(category, list) {
        const source = list || this.data.goods;
        const filtered = category === '全部'
            ? source
            : source.filter(item => item.category === category);
        this.setData({ activeCategory: category, filteredGoods: filtered });
    },

    async loadPoints() {
        const result = await getPoints();
        if (!result.error) {
            this.setData({ points: result.total });
        }
    },

    async handleRedeem(event) {
        const id = event.currentTarget.dataset.id;
        if (this.data.redeemingId) {
            return;
        }
        if (this.data.authState !== 'signed-in') {
            wx.showToast({ title: '请先登录后再兑换', icon: 'none' });
            return;
        }
        const goods = this.data.goods.find(item => item.id === id);
        if (!goods) {
            return;
        }
        if (this.data.points < goods.pointsCost) {
            wx.showToast({ title: '积分不足，还差 ' + (goods.pointsCost - this.data.points) + ' 分', icon: 'none' });
            return;
        }
        // 兑换方式：自己领取 / 捐赠慈善（自愿，奖品由社区统一捐出）
        const mode = await new Promise(resolve => {
            wx.showActionSheet({
                itemList: ['自己领取（服务中心领取）', '捐赠慈善（自愿捐出该奖品）'],
                success: res => resolve(res.tapIndex === 1 ? 'donate' : 'self'),
                fail: () => resolve(null),
            });
        });
        if (!mode) {
            return;
        }
        const confirmed = await new Promise(resolve => {
            wx.showModal({
                title: mode === 'donate' ? '确认兑换并捐赠' : '确认兑换',
                content: mode === 'donate'
                    ? '使用 ' + goods.pointsCost + ' 积分兑换「' + goods.name + '」并捐赠慈善？感谢您的爱心！'
                    : '使用 ' + goods.pointsCost + ' 积分兑换「' + goods.name + '」？兑换后请到物业服务中心领取。',
                success: res => resolve(!!res.confirm),
                fail: () => resolve(false),
            });
        });
        if (!confirmed) {
            return;
        }
        this.setData({ redeemingId: id });
        // 1) 写兑换记录（含 8 位取货凭据码，数字+大写字母）；2) 扣积分流水（库存由物业线下核销）
        const session = this.data.session;
        const redeemCode = generateRedeemCode();
        const insert = await cloud.database.from('redemptions').insert({
            owner_id: String(session.user.id),
            owner_name: (session && session.user && session.user.name) || (session && session.user && session.user.email) || '',
            goods_id: goods.id,
            goods_name: goods.name,
            points_cost: goods.pointsCost,
            donated: mode === 'donate',
            redeem_code: redeemCode,
            status: mode === 'donate' ? '无需核销' : '待核销',
        }).select('id');
        if (insert.error) {
            this.setData({ redeemingId: null });
            wx.showToast({ title: toMessage(insert.error, '兑换失败，请重试'), icon: 'none' });
            return;
        }
        const deduct = await addPoints(-goods.pointsCost, (mode === 'donate' ? '捐赠兑换' : '兑换') + '「' + goods.name + '」');
        if (deduct.error) {
            this.setData({ redeemingId: null });
            wx.showToast({ title: toMessage(deduct.error, '积分扣减失败，请重试'), icon: 'none' });
            return;
        }
        wx.showToast({ title: mode === 'donate' ? '兑换并捐赠成功，感谢爱心' : '兑换成功', icon: 'success' });
        this.setData({ redeemingId: null });
        this.loadPoints();
        // 自领模式：弹窗展示取货凭据码，工作人员在后台凭此核销
        if (mode === 'self') {
            wx.showModal({
                title: '兑换成功，请保存凭据',
                content: '兑换凭据码：' + redeemCode + '\n\n请到物业服务中心出示此码领取「' + goods.name + '」，工作人员核对后为你发放。（共 8 位字母数字，大小写不限）',
                showCancel: false,
                confirmText: '我知道了',
            });
        } else {
            wx.showModal({
                title: '捐赠成功',
                content: '感谢您的爱心！「' + goods.name + '」将由社区统一捐赠给有需要的家庭。',
                showCancel: false,
                confirmText: '我知道了',
            });
        }
    },

    goPointsCenter() {
        wx.navigateTo({ url: '/pages/points/points' });
    },
});
