-- ============================================================================
-- 新南社区 · 自建后端可选 RLS 策略（纵深防御，默认不必启用）
-- 在 schema.sql / seed.sql 之后按需执行：
--   psql -U postgres -d xinnan -f backend/rls-optional.sql
--
-- ⚠️ 使用前提（不满足则策略形同虚设）
-- 1. 应用连接角色 xinnan_app 不能是表 owner，也不能有 SUPERUSER / BYPASSRLS。
--    表 owner 默认绕过 RLS —— 所以本文件对每张表都执行 FORCE ROW LEVEL SECURITY。
-- 2. 每个请求事务必须先 SELECT set_config('app.user_id', '<openID>', true)，
--    否则 app.current_user_id() 返回 NULL，私有数据全部不可见（fail-closed，安全）。
-- 3. 已按「生产前收紧」原则把云库的共管策略（qual=true 任意登录可改）收紧为
--    管理员策略；与云库 1:1 的原策略保留在项目档案中备查。
-- 4. 管理维护（导出/修复数据）请用 BYPASSRLS 角色，或临时 DISABLE ROW LEVEL
--    SECURITY，完成后记得恢复。
--
-- 主鉴权仍在 Node 中间件：每个接口强制按 owner_id 过滤 + 管理员校验。
-- RLS 只是第二道防线，别把它当唯一门禁。
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. 强制 RLS（对 owner 也生效）
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'activities','activity_checkins','activity_signups','admins','announcements',
        'bills','bookings','complaints','goods','jielong_entries','jielongs',
        'leave_requests','merchants','notifications','overtimes','parking_cards',
        'parking_info','parking_records','parking_vehicles','point_config',
        'points_records','profiles','redemptions','residents','transfers','visits',
        'app_users','auth_sessions','storage_objects','admin_audit_log','email_otps',
        'dictionaries','staff_roles','admin_groups','staff_permissions',
        'household_ledger','population','migration_records','data_io_logs','leave_rules',
        'approval_flows','approval_steps','approval_instances','approval_tasks',
        'insurance_records','party_highlights','party_rosters','party_learning'
    ] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 1. 公开可读表（对应云库 qual=true 的 SELECT 策略）
--    ⚠️ profiles 刻意不在此列：见第 5 节 all_own（本人读写）。
--       PG 同 cmd 多策略为 OR 关系，若同时挂 USING(true)，本人限制会被架空。
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'activities','activity_checkins','activity_signups','admins','announcements',
        'bookings','goods','jielong_entries','jielongs','leave_requests',
        'merchants','overtimes','parking_cards','parking_info','parking_records',
        'point_config','points_records','redemptions','residents'
    ] LOOP
        EXECUTE format(
            'CREATE POLICY sel_public ON public.%I FOR SELECT USING (true)', t
        );
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. 私有表：仅本人读写（云库 bills / visits / parking_vehicles）
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['bills','visits','parking_vehicles'] LOOP
        EXECUTE format(
            'CREATE POLICY sel_own ON public.%I FOR SELECT USING (owner_id = app.current_user_id())', t
        );
        EXECUTE format(
            'CREATE POLICY ins_own ON public.%I FOR INSERT WITH CHECK (owner_id = app.current_user_id())', t
        );
        EXECUTE format(
            'CREATE POLICY upd_own ON public.%I FOR UPDATE USING (owner_id = app.current_user_id()) WITH CHECK (owner_id = app.current_user_id())', t
        );
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. 本人可写表（owner_id 列）：INSERT / UPDATE 限本人
--    complaints 等状态更新由管理员策略（第 6 节）放行
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'activity_checkins','activity_signups','bookings',
        'jielong_entries','jielongs','leave_requests','merchants','overtimes',
        'parking_cards','parking_records','points_records','redemptions','residents'
    ] LOOP
        EXECUTE format(
            'CREATE POLICY ins_own ON public.%I FOR INSERT WITH CHECK (owner_id = app.current_user_id())', t
        );
        EXECUTE format(
            'CREATE POLICY upd_own ON public.%I FOR UPDATE USING (owner_id = app.current_user_id()) WITH CHECK (owner_id = app.current_user_id())', t
        );
    END LOOP;
END $$;

-- 3.1 投诉可见性（2026-12-17）：公示投诉（工作人员提交）+ 本人投诉 仅本人/管理员可见其余
--     与云库 complaints_read_visible / complaints_insert_own / complaints_update_admin 保持一致
CREATE POLICY sel_visible ON public.complaints FOR SELECT
    USING (is_public = true
        OR owner_id = app.current_user_id()
        OR app.is_admin());
CREATE POLICY ins_own ON public.complaints FOR INSERT
    WITH CHECK (owner_id = app.current_user_id()
        AND (is_public = false OR app.is_admin()));
CREATE POLICY upd_admin ON public.complaints FOR UPDATE
    USING (app.is_admin()) WITH CHECK (app.is_admin());

-- 4. 可删除自己的记录
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['activity_signups','jielong_entries','jielongs'] LOOP
        EXECUTE format(
            'CREATE POLICY del_own ON public.%I FOR DELETE USING (owner_id = app.current_user_id())', t
        );
    END LOOP;
END $$;

-- 5. 特殊写策略
CREATE POLICY ins_own ON public.transfers FOR INSERT
    WITH CHECK (from_owner = app.current_user_id());
CREATE POLICY sel_related ON public.transfers FOR SELECT
    USING (from_owner = app.current_user_id()
        OR to_owner = app.current_user_id()
        OR status = '待领取');
CREATE POLICY upd_claim ON public.transfers FOR UPDATE
    USING (status = '待领取' OR from_owner = app.current_user_id() OR to_owner = app.current_user_id());

CREATE POLICY sel_own ON public.notifications FOR SELECT
    USING (recipient = 'all' OR recipient = app.current_user_id());

CREATE POLICY all_own ON public.profiles FOR ALL
    USING (user_id = app.current_user_id())
    WITH CHECK (user_id = app.current_user_id());

CREATE POLICY ins_own ON public.admins FOR INSERT
    WITH CHECK (user_id = app.current_user_id());

-- ---------------------------------------------------------------------------
-- 6. 管理员专用写（app.is_admin()，替代云库 qual=true 的共管策略）
--    覆盖：商品/公告/积分配置/车位余量/核销/审批/状态流转
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'activities','announcements','goods','point_config','parking_info',
        'dictionaries','staff_roles','admin_groups','staff_permissions',
        'household_ledger','population','migration_records','data_io_logs','leave_rules',
        'insurance_records','party_highlights','party_rosters','party_learning'
    ] LOOP
        EXECUTE format(
            'CREATE POLICY adm_all ON public.%I FOR ALL USING (app.is_admin()) WITH CHECK (app.is_admin())', t
        );
    END LOOP;
END $$;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'admins','merchants','redemptions','complaints','leave_requests',
        'overtimes','parking_cards','residents','parking_records','bookings'
    ] LOOP
        EXECUTE format(
            'CREATE POLICY adm_upd ON public.%I FOR UPDATE USING (app.is_admin()) WITH CHECK (app.is_admin())', t
        );
    END LOOP;
END $$;

CREATE POLICY adm_del ON public.goods FOR DELETE USING (app.is_admin());
CREATE POLICY adm_ins ON public.notifications FOR INSERT WITH CHECK (app.is_admin());
CREATE POLICY adm_del ON public.announcements FOR DELETE USING (app.is_admin());

-- ---------------------------------------------------------------------------
-- 6.1 G2 审批引擎表（与云库 approval_* 策略 / 后端 policies.js 保持同一口径）
--     流程/步骤：登录可读、仅系统管理员可维护；实例：申请人本人或具请休假读权限者可见；
--     任务：具请休假读权限者可见、具审批权限者（can_audit）可更新留痕
-- ---------------------------------------------------------------------------
CREATE POLICY sel_flow ON public.approval_flows FOR SELECT
    USING (app.current_user_id() IS NOT NULL OR active = true);
CREATE POLICY adm_flow ON public.approval_flows FOR INSERT WITH CHECK (app.staff_can('system', 'write'));
CREATE POLICY upd_flow ON public.approval_flows FOR UPDATE USING (app.staff_can('system', 'write')) WITH CHECK (app.staff_can('system', 'write'));
CREATE POLICY del_flow ON public.approval_flows FOR DELETE USING (app.staff_can('system', 'write'));

CREATE POLICY sel_step ON public.approval_steps FOR SELECT
    USING (app.current_user_id() IS NOT NULL);
CREATE POLICY adm_step ON public.approval_steps FOR INSERT WITH CHECK (app.staff_can('system', 'write'));
CREATE POLICY upd_step ON public.approval_steps FOR UPDATE USING (app.staff_can('system', 'write')) WITH CHECK (app.staff_can('system', 'write'));
CREATE POLICY del_step ON public.approval_steps FOR DELETE USING (app.staff_can('system', 'write'));

CREATE POLICY sel_inst ON public.approval_instances FOR SELECT
    USING (applicant_id = app.current_user_id() OR app.staff_can('leave', 'read'));
CREATE POLICY ins_inst ON public.approval_instances FOR INSERT
    WITH CHECK (applicant_id = app.current_user_id());
CREATE POLICY upd_inst_own ON public.approval_instances FOR UPDATE
    USING (applicant_id = app.current_user_id()) WITH CHECK (applicant_id = app.current_user_id());
CREATE POLICY upd_inst_audit ON public.approval_instances FOR UPDATE
    USING (app.staff_can('leave', 'audit')) WITH CHECK (app.staff_can('leave', 'audit'));

CREATE POLICY sel_task ON public.approval_tasks FOR SELECT
    USING (app.staff_can('leave', 'read') OR approver_id = app.current_user_id());
CREATE POLICY ins_task ON public.approval_tasks FOR INSERT
    WITH CHECK (app.staff_can('leave', 'read'));
CREATE POLICY upd_task ON public.approval_tasks FOR UPDATE
    USING (app.staff_can('leave', 'audit')) WITH CHECK (app.staff_can('leave', 'audit'));

-- ---------------------------------------------------------------------------
-- 7. 后端内部表：app_users / auth_sessions / storage_objects / admin_audit_log
--    不建任何终端用户策略（无策略 = 默认拒绝）。
--    ⚠️ 关键：这 4 张表已被第 0 节 FORCE ROW LEVEL SECURITY，应用角色 xinnan_app
--       同样会被拦住，登录(code2session 写 app_users)、刷新令牌、文件元数据全都会失败。
--       因此启用本文件前，后端必须另建一个 BYPASSRLS 的内部角色专用于这 4 张表：
--         CREATE ROLE xinnan_internal LOGIN PASSWORD '<环境变量>';
--         ALTER ROLE xinnan_internal BYPASSRLS;
--         GRANT SELECT, INSERT, UPDATE, DELETE ON
--           public.app_users, public.auth_sessions,
--           public.storage_objects, public.admin_audit_log TO xinnan_internal;
--       Node 后端用两个连接池：业务池(xinnan_app, 受 RLS 约束) +
--       内部池(xinnan_internal, 仅登录/令牌/文件元数据/审计使用)。
--       若嫌双池麻烦，就不要启用本文件，主鉴权放在 Node 中间件即可（默认方案）。
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 8. 权限授予（应用角色；密码从环境变量读取，勿写入脚本）
-- ---------------------------------------------------------------------------
-- GRANT USAGE ON SCHEMA public, app TO xinnan_app;
-- GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO xinnan_app;
-- GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO xinnan_app;
-- GRANT EXECUTE ON FUNCTION app.current_user_id(), app.is_admin() TO xinnan_app;

COMMIT;

-- 自检：应列出 30 张表 relforcerowsecurity = true
-- SELECT relname, relrowsecurity, relforcerowsecurity
--   FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
--   ORDER BY relname;
