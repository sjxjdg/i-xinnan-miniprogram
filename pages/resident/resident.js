// 住户认证 + 人脸录入（照片上传方式，工作人员审批制）
const { COMMUNITIES } = require('../../utils/constants');
const { cloud } = require('../../utils/cloud');
const { restoreAuth, toMessage } = require('../../utils/auth');

const ROLES = ['业主', '租户', '家属'];
const GENDERS = ['先生', '女士'];

const STATUS_CLASS = {
    '待审核': 'badge-pending',
    '已认证': 'badge-done',
    '已驳回': 'badge-rejected',
};

Page({
    data: {
        authState: 'checking',
        session: null,
        communities: COMMUNITIES,
        communityIndex: 0,
        roles: ROLES,
        roleIndex: 0,
        genders: GENDERS,
        genderIndex: 0,
        room: '',
        name: '',
        phone: '',
        submitting: false,
        formError: '',
        // 我的认证记录
        myRecords: [],
        loading: false,
        error: '',
        faceUploadingId: null,
    },

    onShow() {
        restoreAuth(this).then(session => {
            if (session) {
                this.loadMyRecords();
            }
        });
    },

    onSignedIn() {
        getApp().resetSession();
        restoreAuth(this).then(session => {
            if (session) {
                this.loadMyRecords();
            }
        });
    },

    /* ===== 我的认证记录 ===== */
    async loadMyRecords() {
        const session = this.data.session;
        if (!session || !session.user) {
            return;
        }
        this.setData({ loading: true, error: '' });
        const result = await cloud.database
            .from('residents')
            .select('id,community,room,name,phone,role,status,reviewer_note,face_path,face_status,created_at')
            .eq('owner_id', session.user.id)
            .order('created_at', { ascending: false })
            .limit(20);
        if (result.error) {
            this.setData({ loading: false, error: toMessage(result.error, '认证记录加载失败'), myRecords: [] });
            return;
        }
        const rows = Array.isArray(result.data) ? result.data : [];
        const records = rows.map(row => ({
            id: row.id,
            community: row.community,
            room: row.room,
            name: row.name,
            phone: row.phone,
            role: row.role || '业主',
            status: row.status || '待审核',
            statusClass: STATUS_CLASS[row.status] || 'badge-pending',
            reviewerNote: row.reviewer_note || '',
            faceStatus: row.face_status || '未录入',
            facePath: row.face_path || '',
            faceUrl: '', // 已录入时通过签名 URL 展示
            date: (row.created_at || '').slice(0, 10),
        }));
        // 为已录入人脸的记录生成短时签名 URL（默认 600 秒，需以 SDK 文档核实）
        for (const record of records) {
            if (record.facePath) {
                try {
                    const signed = await cloud.storage.createSignedUrl(record.facePath, 600);
                    if (signed && signed.data && signed.data.signedUrl) {
                        record.faceUrl = signed.data.signedUrl;
                    } else if (signed && typeof signed === 'string') {
                        record.faceUrl = signed;
                    }
                } catch (e) {
                    record.faceUrl = '';
                }
            }
        }
        this.setData({ loading: false, myRecords: records });
    },

    /* ===== 认证申请表单 ===== */
    onCommunityChange(event) {
        this.setData({ communityIndex: Number(event.detail.value), formError: '' });
    },

    onRoleChange(event) {
        this.setData({ roleIndex: Number(event.detail.value), formError: '' });
    },

    handleRoom(event) {
        this.setData({ room: event.detail.value, formError: '' });
    },

    handleName(event) {
        this.setData({ name: event.detail.value, formError: '' });
    },

    handlePhone(event) {
        this.setData({ phone: event.detail.value, formError: '' });
    },

    onGenderChange(event) {
        this.setData({ genderIndex: Number(event.detail.value), formError: '' });
    },

    async handleSubmit() {
        if (this.data.submitting) {
            return;
        }
        const room = (this.data.room || '').trim();
        const name = (this.data.name || '').trim();
        const phone = (this.data.phone || '').trim();
        if (room === '') {
            this.setData({ formError: '请填写房号，如：3栋2单元501' });
            return;
        }
        if (name === '') {
            this.setData({ formError: '请填写住户姓名' });
            return;
        }
        if (!/^1\d{10}$/.test(phone)) {
            this.setData({ formError: '请填写正确的 11 位手机号' });
            return;
        }
        this.setData({ submitting: true, formError: '' });
        const insert = await cloud.database
            .from('residents')
            .insert({
                community: COMMUNITIES[this.data.communityIndex],
                room: room,
                name: name,
                phone: phone,
                gender: GENDERS[this.data.genderIndex],
                role: ROLES[this.data.roleIndex],
                status: '待审核',
                face_status: '未录入',
            })
            .select('id');
        if (insert.error) {
            this.setData({ submitting: false, formError: toMessage(insert.error, '提交失败，请稍后重试') });
            return;
        }
        this.setData({ submitting: false, room: '', name: '', phone: '' });
        wx.showToast({ title: '已提交，待工作人员审核', icon: 'none' });
        this.loadMyRecords();
    },

    /* ===== 人脸录入（照片上传）===== */
    // 人脸照片属于生物识别敏感个人信息：仅用于门禁对接，存于用户私有目录，展示走短时签名 URL
    handleChooseFace(event) {
        const id = event.currentTarget.dataset.id;
        wx.chooseMedia({
            count: 1,
            mediaType: ['image'],
            sourceType: ['camera', 'album'],
            sizeType: ['compressed'],
            success: res => {
                const file = res.tempFiles && res.tempFiles[0];
                if (file && file.tempFilePath) {
                    this.uploadFace(id, file.tempFilePath);
                }
            },
            fail: () => {
                // 用户取消选择，不提示
            },
        });
    },

    async uploadFace(recordId, tempFilePath) {
        const session = this.data.session;
        if (!session || !session.user) {
            return;
        }
        this.setData({ faceUploadingId: recordId });
        try {
            // 小程序无 File 对象：用 FileSystemManager 读成 ArrayBuffer，需显式传 contentType
            const fs = wx.getFileSystemManager();
            const data = await new Promise((resolve, reject) => {
                fs.readFile({
                    filePath: tempFilePath,
                    success: res => resolve(res.data),
                    fail: reject,
                });
            });
            const path = cloud.storage.userPath(session.user.id, 'faces/' + recordId + '-' + Date.now() + '.jpg');
            const uploaded = await cloud.storage.upload(path, data, {
                contentType: 'image/jpeg',
                metadata: { purpose: 'resident-face' },
            });
            if (uploaded && uploaded.error) {
                throw uploaded.error;
            }
            const update = await cloud.database
                .from('residents')
                .update({
                    face_path: path,
                    face_status: '已录入',
                    face_uploaded_at: new Date().toISOString(),
                })
                .eq('id', recordId)
                .select('id,face_status');
            const affected = update.error ? [] : Array.isArray(update.data) ? update.data : [];
            if (update.error || affected.length === 0) {
                throw update.error || new Error('no-rows');
            }
            wx.showToast({ title: '人脸已录入', icon: 'success' });
            this.setData({ faceUploadingId: null });
            this.loadMyRecords();
        } catch (e) {
            this.setData({ faceUploadingId: null });
            wx.showToast({ title: toMessage(e, '人脸上传未成功，请重试'), icon: 'none' });
        }
    },

    handleCopyPhone(event) {
        wx.setClipboardData({ data: event.currentTarget.dataset.phone });
    },
});
