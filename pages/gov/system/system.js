// H1 系统管理（账号/权限/分组/角色） + H2 字典管理
const { cloud } = require('../../../utils/cloud');
const gov = require('../../../utils/gov');
const govPerm = require('../../../utils/perm');

const TABS = [
    { key: 'accounts', label: '账号', mod: 'system' },
    { key: 'roles', label: '角色', mod: 'system' },
    { key: 'groups', label: '分组', mod: 'system' },
    { key: 'permissions', label: '权限', mod: 'system' },
    { key: 'dictionaries', label: '字典', mod: 'dictionaries' },
];

Page({
    data: {
        authState: 'checking',
        adminState: 'checking',
        permState: 'checking',
        staffRoleLabel: '',
        tabs: [],
        activeTab: 'accounts',
        dictTypes: gov.DICT_TYPES,
        modules: gov.MODULES,
        dictTypeIndex: 0,
        roleOptions: [],
        roleKeys: [],
        groupOptions: [],
        groupIds: [],
        accounts: [],
        roles: [],
        groups: [],
        permissions: [],
        dictItems: [],
        permRows: [],
        permRoleIndex: 0,
        // 表单
        newRoleKey: '',
        newRoleLabel: '',
        newGroupName: '',
        newGroupDesc: '',
        newDictLabel: '',
        editingAccount: null,
        busy: false,
        error: '',
        notice: '',
    },

    onShow() {
        // G1：先过管理员门禁，再按角色权限矩阵筛出可见页签（系统管理需 system 读、字典需 dictionaries 读）
        gov.guard(this).then(ok => { if (ok) this.initPermTabs(); });
    },

    initPermTabs() {
        const allowed = TABS.filter(t => gov.can(this._perm, t.mod, 'read'));
        if (allowed.length === 0) {
            this.setData({
                tabs: [],
                permState: 'denied',
                error: gov.denyText(this._perm, 'system', 'read'),
            });
            return;
        }
        const active = allowed.some(t => t.key === this.data.activeTab) ? this.data.activeTab : allowed[0].key;
        this.setData({ tabs: allowed, activeTab: active, permState: 'ok', error: '' });
        this.loadAll();
    },

    // 写操作前校验对应模块的编辑权限
    allowWrite(moduleKey) {
        if (gov.can(this._perm, moduleKey, 'write')) return true;
        this.setData({ error: gov.denyText(this._perm, moduleKey, 'write'), notice: '' });
        return false;
    },

    onSignedIn() {
        getApp().resetSession();
        this.onShow();
    },

    noop() {},

    switchTab(e) {
        this.setData({ activeTab: e.currentTarget.dataset.key, error: '', notice: '' });
    },

    onDictTypeChange(e) {
        this.setData({ dictTypeIndex: Number(e.detail.value) });
        this.loadDictItems();
    },

    onPermRoleChange(e) {
        this.setData({ permRoleIndex: Number(e.detail.value) });
        this.refreshPermRows();
    },

    async loadAll() {
        await Promise.all([
            this.loadRoles(), this.loadGroups(), this.loadAccounts(),
            this.loadPermissions(), this.loadDictItems(),
        ]);
    },

    async loadRoles() {
        const r = await cloud.database.from('staff_roles')
            .select('id,role_key,label,description,sort_order,active')
            .order('sort_order', { ascending: true }).limit(50);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '角色加载失败') }); return; }
        const rows = Array.isArray(r.data) ? r.data : [];
        this.setData({
            roles: rows,
            roleOptions: rows.map(x => x.label),
            roleKeys: rows.map(x => x.role_key),
        });
        this.refreshPermRows();
    },

    async loadGroups() {
        const r = await cloud.database.from('admin_groups')
            .select('id,group_name,description,created_at')
            .order('id', { ascending: true }).limit(50);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '分组加载失败') }); return; }
        const rows = Array.isArray(r.data) ? r.data : [];
        this.setData({
            groups: rows,
            groupOptions: ['未分组'].concat(rows.map(x => x.group_name)),
            groupIds: [0].concat(rows.map(x => x.id)),
        });
    },

    async loadAccounts() {
        const r = await cloud.database.from('admins')
            .select('id,user_id,name,status,role,group_id,created_at')
            .order('created_at', { ascending: false }).limit(100);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '账号加载失败') }); return; }
        const rows = Array.isArray(r.data) ? r.data : [];
        const groupName = id => {
            const g = this.data.groups.find(x => String(x.id) === String(id));
            return g ? g.group_name : '未分组';
        };
        const roleLabel = key => {
            const k = govPerm.normalizeRoleKey(key, this.data.roles);
            const x = this.data.roles.find(y => y.role_key === k);
            return x ? x.label : (k || '办事员');
        };
        this.setData({
            accounts: rows.map(x => ({
                id: x.id,
                name: x.name || '工作人员',
                status: x.status,
                role: govPerm.normalizeRoleKey(x.role, this.data.roles),
                roleLabel: roleLabel(x.role),
                groupName: groupName(x.group_id),
                groupId: x.group_id || 0,
                created: gov.shortDate(x.created_at),
            })),
        });
    },

    async loadPermissions() {
        const r = await cloud.database.from('staff_permissions')
            .select('id,role_key,module_key,can_read,can_write,can_audit')
            .limit(100);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '权限加载失败') }); return; }
        this.setData({ permissions: Array.isArray(r.data) ? r.data : [] });
        this.refreshPermRows();
    },

    // WXML 不能直接调方法，权限清单预先算好写入 data
    refreshPermRows() {
        const roleKey = this.data.roleKeys[this.data.permRoleIndex];
        const rows = this.data.modules.map(m => {
            const p = this.data.permissions.find(x => x.role_key === roleKey && x.module_key === m.key);
            return {
                key: m.key, label: m.label,
                id: p ? p.id : null,
                can_read: p ? !!p.can_read : false,
                can_write: p ? !!p.can_write : false,
                can_audit: p ? !!p.can_audit : false,
            };
        });
        this.setData({ permRows: rows });
    },

    async loadDictItems() {
        const type = this.data.dictTypes[this.data.dictTypeIndex];
        const r = await cloud.database.from('dictionaries')
            .select('id,dict_type,dict_key,dict_label,sort_order,active')
            .eq('dict_type', type)
            .order('sort_order', { ascending: true }).limit(100);
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '字典加载失败') }); return; }
        this.setData({ dictItems: Array.isArray(r.data) ? r.data : [] });
    },

    /* ---------- H1 账号：改角色 / 改分组 ---------- */
    openAccountEditor(e) {
        const id = Number(e.currentTarget.dataset.id);
        const acc = this.data.accounts.find(x => x.id === id);
        if (!acc) return;
        this.setData({
            editingAccount: {
                id: acc.id, name: acc.name,
                roleIndex: Math.max(0, this.data.roleKeys.indexOf(govPerm.normalizeRoleKey(acc.role, this.data.roles))),
                groupIndex: Math.max(0, this.data.groupIds.indexOf(Number(acc.groupId))),
            },
        });
    },

    closeAccountEditor() { this.setData({ editingAccount: null }); },

    onAccountRoleChange(e) {
        this.setData({ 'editingAccount.roleIndex': Number(e.detail.value) });
    },

    onAccountGroupChange(e) {
        this.setData({ 'editingAccount.groupIndex': Number(e.detail.value) });
    },

    async saveAccount() {
        const ed = this.data.editingAccount;
        if (!ed) return;
        if (!this.allowWrite('system')) return;
        this.setData({ busy: true, error: '' });
        const role = this.data.roleKeys[ed.roleIndex] || 'clerk';
        const gid = this.data.groupIds[ed.groupIndex] || 0;
        const r = await cloud.database.from('admins')
            .update({ role, group_id: gid || null })
            .eq('id', ed.id).select('id');
        this.setData({ busy: false });
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '保存失败') }); return; }
        this.setData({ editingAccount: null, notice: '已保存角色与分组' });
        this.loadAccounts();
    },

    /* ---------- H1 角色 / 分组 / 权限 ---------- */
    onRoleKeyInput(e) { this.setData({ newRoleKey: e.detail.value }); },
    onRoleLabelInput(e) { this.setData({ newRoleLabel: e.detail.value }); },
    onGroupNameInput(e) { this.setData({ newGroupName: e.detail.value }); },
    onGroupDescInput(e) { this.setData({ newGroupDesc: e.detail.value }); },

    async addRole() {
        if (!this.allowWrite('system')) return;
        const key = this.data.newRoleKey.trim();
        const label = this.data.newRoleLabel.trim();
        if (!key || !label) { this.setData({ error: '请填写角色标识与名称' }); return; }
        const r = await cloud.database.from('staff_roles')
            .insert({ role_key: key, label, description: '', sort_order: this.data.roles.length + 1, active: true })
            .select('id');
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '新增角色失败') }); return; }
        this.setData({ newRoleKey: '', newRoleLabel: '', error: '', notice: '角色已新增' });
        this.loadRoles();
    },

    async addGroup() {
        if (!this.allowWrite('system')) return;
        const name = this.data.newGroupName.trim();
        if (!name) { this.setData({ error: '请填写分组名称' }); return; }
        const r = await cloud.database.from('admin_groups')
            .insert({ group_name: name, description: this.data.newGroupDesc.trim() }).select('id');
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '新增分组失败') }); return; }
        this.setData({ newGroupName: '', newGroupDesc: '', error: '', notice: '分组已新增' });
        this.loadGroups();
    },

    // 切换权限矩阵单元格（读/写/审批）
    async togglePermission(e) {
        if (!this.allowWrite('system')) return;
        const { id, field } = e.currentTarget.dataset;
        const row = this.data.permissions.find(x => String(x.id) === String(id));
        if (!row) return;
        const patch = {};
        patch[field] = !row[field];
        const r = await cloud.database.from('staff_permissions')
            .update(patch).eq('id', row.id).select('id');
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '权限更新失败') }); return; }
        this.setData({
            permissions: this.data.permissions.map(x => String(x.id) === String(id) ? Object.assign({}, x, patch) : x),
            notice: '权限已更新', error: '',
        });
    },

    /* ---------- H2 字典 ---------- */
    onDictLabelInput(e) { this.setData({ newDictLabel: e.detail.value }); },

    async addDictItem() {
        if (!this.allowWrite('dictionaries')) return;
        const label = this.data.newDictLabel.trim();
        if (!label) { this.setData({ error: '请填写字典项名称' }); return; }
        const type = this.data.dictTypes[this.data.dictTypeIndex];
        const r = await cloud.database.from('dictionaries')
            .insert({
                dict_type: type, dict_key: label, dict_label: label,
                sort_order: this.data.dictItems.length + 1, active: true,
            }).select('id');
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '新增字典项失败（可能已存在）') }); return; }
        this.setData({ newDictLabel: '', error: '', notice: '字典项已新增' });
        this.loadDictItems();
    },

    async toggleDictItem(e) {
        if (!this.allowWrite('dictionaries')) return;
        const id = Number(e.currentTarget.dataset.id);
        const item = this.data.dictItems.find(x => x.id === id);
        if (!item) return;
        const active = item.active === false;
        const r = await cloud.database.from('dictionaries')
            .update({ active }).eq('id', id).select('id');
        if (r.error) { this.setData({ error: gov.errorMessage(r.error, '状态更新失败') }); return; }
        this.setData({
            dictItems: this.data.dictItems.map(x => x.id === id ? Object.assign({}, x, { active }) : x),
            notice: active ? '已启用' : '已停用', error: '',
        });
    },
});
