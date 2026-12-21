-- ============================================================================
-- 新南社区 · 自建后端初始化数据
-- 在 schema.sql 之后执行：psql -U postgres -d xinnan -f backend/seed.sql
-- 只放「配置类」数据；住户/账单/投诉等含个人信息的数据不走脚本，走数据迁移。
-- 全部用 ON CONFLICT DO NOTHING，可重复执行。
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. 车位余量（8 个小区）
-- ⚠️ 重要：云库 parking_info 里仍是旧占位名（新南花园/南湖雅苑/翠竹苑…），
--    与前端 utils/constants.js 的正式名称不一致。本脚本按正式名称初始化。
--    若从云库迁移停车相关数据，需先做名称映射（见 backend/migration-notes.md）。
-- ---------------------------------------------------------------------------
INSERT INTO public.parking_info (community, total_spaces, free_spaces, note) VALUES
    ('金地山湖城（金地湖山大境）', 200, 86, '地下车库 B1-B2 层'),
    ('黄江中信凯旋城（红树山）',   150, 52, '地面+地下车位'),
    ('黄江碧桂园（碧桂园翡翠山）', 120, 38, '地面车位为主'),
    ('锦绣香江花园（班芙春天）',   100, 25, '地面车位'),
    ('叁悦花园（保利）',           180, 71, '地下车库 A 区'),
    ('梅塘农民公寓（梅塘花园）',   140, 44, '地下+地面'),
    ('卧龙名苑（霖峰壹山境）',     160, 63, '立体车库'),
    ('悦湖花园（富基）',           220, 95, '地下车库 C1-C3 层')
ON CONFLICT (community) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. 积分商城商品（9 件，取自云库）
-- ---------------------------------------------------------------------------
INSERT INTO public.goods (name, points_cost, stock, description, category) VALUES
    ('环保垃圾袋（一卷）', 50,  100, '物业服务中心领取', '日用品'),
    ('抽纸（一包）',       80,  80,  '物业服务中心领取', '日用品'),
    ('洗洁精（一瓶）',     150, 50,  '物业服务中心领取', '日用品'),
    ('雨伞（一把）',       200, 30,  '物业服务中心领取', '日用品'),
    ('洗手液（一瓶）',     260, 30,  '物业服务中心领取', '日用品'),
    ('5斤装大米（一袋）',  500, 20,  '数量有限，先到先得', '粮油食品'),
    ('洗衣液（一瓶）',     180, 40,  '物业服务中心领取', '日用品'),
    ('保温杯（一个）',     400, 20,  '物业服务中心领取', '家居用品'),
    ('十斤装面粉（一袋）', 300, 25,  '数量有限，先到先得', '粮油食品')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. 积分规则配置（8 项，取自云库）
-- ---------------------------------------------------------------------------
INSERT INTO public.point_config (config_key, label, config_value, unit, description) VALUES
    ('base_score',          '基础分',              '80',    '分',    '基础分清单8项合计，达标计分'),
    ('red_quarter_plus',    '红榜季度加分门槛',    '10',   '分',    '季度加分≥10列入红榜'),
    ('red_year_plus',       '红榜年度累计门槛',    '20',   '分',    '年度累计加分≥20列入红榜'),
    ('black_quarter_minus', '黑榜季度扣分门槛',    '5',    '分',    '季度扣分≥5列入黑榜'),
    ('black_year_minus',    '黑榜年度累计门槛',    '10',   '分',    '年度扣分≥10列入黑榜'),
    ('exchange_threshold',  '兑换资格门槛',        '80',   '分',    '平均每季积分80以上可享兑换'),
    ('exchange_deadline',   '积分兑换截止',        '12-01','月-日', '当年积分次年12月1日前兑换，逾期清零'),
    ('cash_per_point',      '积分现金价值',        '1',    '元/分', '约3小时服务≈1积分≈1元，社区自定')
ON CONFLICT (config_key) DO NOTHING;

-- 3.05 P2 党建亮点数量指标（3 项，与云库 2026-12-18 初始化一致；值为 0 表示待后台台账录入）
INSERT INTO public.party_highlights (metric_key, label, value, unit, period, description) VALUES
    ('brand',    '一企一品牌',   0, '个', '2026', '企业党建品牌数量，由后台台账维护'),
    ('position', '一阵地一特色', 0, '个', '2026', '党群阵地特色数量'),
    ('station',  '一驻点一亮点', 0, '个', '2026', '驻点团队亮点数量')
ON CONFLICT (metric_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3.1 内测需求：字典项（47 项，9 类）— 与云库 2026-12-17 初始化一致
-- ---------------------------------------------------------------------------
INSERT INTO public.dictionaries (dict_type, dict_key, dict_label, sort_order) VALUES
    ('户口类型','农业户口','农业户口',1),('户口类型','非农业户口','非农业户口',2),('户口类型','居民户口','居民户口',3),('户口类型','集体户口','集体户口',4),
    ('文化程度','小学','小学',1),('文化程度','初中','初中',2),('文化程度','高中/中专','高中/中专',3),('文化程度','大专','大专',4),('文化程度','本科','本科',5),('文化程度','研究生及以上','研究生及以上',6),('文化程度','其他','其他',7),
    ('婚姻状况','未婚','未婚',1),('婚姻状况','已婚','已婚',2),('婚姻状况','离异','离异',3),('婚姻状况','丧偶','丧偶',4),
    ('居民小组','第一居民小组','第一居民小组',1),('居民小组','第二居民小组','第二居民小组',2),('居民小组','第三居民小组','第三居民小组',3),('居民小组','第四居民小组','第四居民小组',4),('居民小组','第五居民小组','第五居民小组',5),
    ('小区信息','金地山湖城（金地湖山大境）','金地山湖城（金地湖山大境）',1),('小区信息','黄江中信凯旋城（红树山）','黄江中信凯旋城（红树山）',2),('小区信息','黄江碧桂园（碧桂园翡翠山）','黄江碧桂园（碧桂园翡翠山）',3),('小区信息','锦绣香江花园（班芙春天）','锦绣香江花园（班芙春天）',4),('小区信息','叁悦花园（保利）','叁悦花园（保利）',5),('小区信息','梅塘农民公寓（梅塘花园）','梅塘农民公寓（梅塘花园）',6),('小区信息','卧龙名苑（霖峰壹山境）','卧龙名苑（霖峰壹山境）',7),('小区信息','悦湖花园（富基）','悦湖花园（富基）',8),
    ('民族','汉族','汉族',1),('民族','壮族','壮族',2),('民族','满族','满族',3),('民族','回族','回族',4),('民族','苗族','苗族',5),('民族','土家族','土家族',6),('民族','其他','其他',7),
    ('人口状态','常住','常住',1),('人口状态','暂住','暂住',2),('人口状态','迁出','迁出',3),('人口状态','注销','注销',4),
    ('信息来源','户籍台账','户籍台账',1),('信息来源','入户调查','入户调查',2),('信息来源','公安数据','公安数据',3),('信息来源','自主申报','自主申报',4),
    ('参保情况','城镇职工医保','城镇职工医保',1),('参保情况','城乡居民医保','城乡居民医保',2),('参保情况','未参保','未参保',3),('参保情况','其他','其他',4)
ON CONFLICT (dict_type, dict_key) DO NOTHING;

-- 3.2 内测需求：角色（班子领导 / 办事员 / 系统管理员）
INSERT INTO public.staff_roles (role_key, label, description, sort_order) VALUES
    ('leader','班子领导','社区班子领导，可查看全部数据并审批（分管领导）',1),
    ('clerk','办事员','日常业务经办，可录入与维护台账',2),
    ('sysadmin','系统管理员','账号、权限、分组与字典维护',3),
    ('secretary','书记','社区书记，分级审批终审与全局查看',4)
ON CONFLICT (role_key) DO NOTHING;

-- 3.3 G1 角色 × 模块权限矩阵（4 角色 × 10 模块 = 40 项；community=社区运营，G4 后台模块权限）
INSERT INTO public.staff_permissions (role_key, module_key, can_read, can_write, can_audit) VALUES
    ('sysadmin','household',true,true,true),('sysadmin','population',true,true,true),('sysadmin','migration',true,true,true),('sysadmin','stats',true,true,true),('sysadmin','dictionaries',true,true,true),('sysadmin','system',true,true,true),('sysadmin','leave',true,true,true),('sysadmin','party',true,true,true),('sysadmin','monitor',true,true,true),('sysadmin','community',true,true,true),
    ('leader','household',true,false,true),('leader','population',true,false,true),('leader','migration',true,false,true),('leader','stats',true,false,false),('leader','dictionaries',true,false,false),('leader','system',true,false,false),('leader','leave',true,false,true),('leader','party',true,false,false),('leader','monitor',true,false,false),('leader','community',true,true,false),
    ('clerk','household',true,true,false),('clerk','population',true,true,false),('clerk','migration',true,true,false),('clerk','stats',true,false,false),('clerk','dictionaries',true,false,false),('clerk','system',false,false,false),('clerk','leave',true,true,false),('clerk','party',true,true,false),('clerk','monitor',true,false,false),('clerk','community',true,true,false),
    ('secretary','household',true,true,true),('secretary','population',true,true,true),('secretary','migration',true,true,true),('secretary','stats',true,false,true),('secretary','dictionaries',true,false,false),('secretary','system',true,false,false),('secretary','leave',true,true,true),('secretary','party',true,true,true),('secretary','monitor',true,false,true),('secretary','community',true,true,true)
ON CONFLICT (role_key, module_key) DO NOTHING;

-- 3.5 G2 审批引擎：流程定义（请假 / 加班）
INSERT INTO public.approval_flows (flow_key, label, module_key, description, active) VALUES
    ('leave', '请休假审批', 'leave', '办事员半天→分管领导；超半天→分管领导+书记逐级；班子领导→书记', true),
    ('overtime', '加班审批', 'leave', '加班登记逐级审批，通过后计入补休额度', true)
ON CONFLICT (flow_key) DO NOTHING;

-- 3.6 G2 审批引擎：分级步骤规则（对应 L3 三条分级审批规则；tier 仅区分天数分支）
--     匹配口径：具体 applicant_role 优先于 '*'；同角色下取天数区间最窄的一组；按 step_order 逐级
INSERT INTO public.approval_steps (flow_key, applicant_role, tier, min_days, max_days, step_order, approver_role, label) VALUES
    -- 请假：办事员半天（0~0.5 天）→ 分管领导（班子领导）
    ('leave','clerk','half',0,0.5,1,'leader','分管领导审批'),
    -- 请假：办事员超半天（>0.5 天）→ 分管领导 → 书记 逐级
    ('leave','clerk','over',0.5,NULL,1,'leader','分管领导审批'),
    ('leave','clerk','over',0.5,NULL,2,'secretary','书记审批'),
    -- 请假：班子领导本人请假（0~0.5 仍走书记；超半天同样逐级由书记终审）
    ('leave','leader','half',0,0.5,1,'secretary','书记审批'),
    ('leave','leader','over',0.5,NULL,1,'secretary','书记审批'),
    -- 请假：书记 / 系统管理员 / 其他角色兜底 → 分管领导审批
    ('leave','*','default',0,NULL,1,'leader','分管领导审批'),
    -- 加班：办事员 → 分管领导；班子领导 → 书记；其余兜底 → 分管领导
    ('overtime','clerk','default',0,NULL,1,'leader','分管领导审批'),
    ('overtime','leader','default',0,NULL,1,'secretary','书记审批'),
    ('overtime','secretary','default',0,NULL,1,'leader','分管领导审批'),
    ('overtime','*','default',0,NULL,1,'leader','分管领导审批')
ON CONFLICT (flow_key, applicant_role, tier, step_order) DO NOTHING;

-- 3.4 内测需求：请休假额度规则（L5，与云库初始化一致）
INSERT INTO public.leave_rules (rule_key, label, rule_value, unit, description) VALUES
    ('comp_ratio', '加班折算补休比例', 1,  '倍',   '已批准加班 1 天折算的补休天数'),
    ('annual_quota', '年假基础额度', 5,  '天/年', '年度可休年假天数，仅作台账参考'),
    ('min_unit', '最小请假单位', 0.5, '天',   '半天假按 0.5 天计')
ON CONFLICT (rule_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. 首个管理员（占位，需你手动替换）
--    不预置真实 openID：admins.user_id 必须是微信登录返回的 openID 字符串。
--    上线前用管理后台或 psql 手动插入一条 status='已通过' 的记录，
--    否则工作人员端 / 管理后台会一直显示「申请管理员」。
--    ⚠️ 切勿把 openID / 密钥硬编码进小程序前端。
-- ---------------------------------------------------------------------------
-- INSERT INTO public.admins (user_id, name, status)
-- VALUES ('<你的openID>', '初始管理员', '已通过')
-- ON CONFLICT (user_id) DO NOTHING;

COMMIT;

-- ---------------------------------------------------------------------------
-- 5. 序列同步（数据迁移后必须执行！）
--    迁移时显式插入了旧 id，identity 序列不会自动前进，不同步会导致后续
--    INSERT 报 duplicate key。此段独立执行（不在上面的事务里）。
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
    seq text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'activities','activity_checkins','activity_signups','admins','announcements',
        'bills','bookings','complaints','goods','jielong_entries','jielongs',
        'leave_requests','merchants','notifications','overtimes','parking_cards',
        'parking_info','parking_records','parking_vehicles','point_config',
        'points_records','redemptions','residents','transfers','visits',
        'auth_sessions','storage_objects','admin_audit_log',
        'dictionaries','staff_roles','admin_groups','staff_permissions',
        'household_ledger','population','migration_records','data_io_logs','leave_rules',
        'approval_flows','approval_steps','approval_instances','approval_tasks',
        'insurance_records','party_highlights','party_rosters','party_learning'
    ] LOOP
        seq := pg_get_serial_sequence('public.' || t, 'id');
        IF seq IS NOT NULL THEN
            EXECUTE format(
                'SELECT setval(%L, GREATEST(COALESCE((SELECT MAX(id) FROM public.%I), 0) + 1, 1), false)',
                seq, t
            );
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. 自检查询（预期：26 张业务表 + 4 张后端表 = 30 张）
-- ---------------------------------------------------------------------------
-- SELECT count(*) AS table_count FROM information_schema.tables
--  WHERE table_schema='public' AND table_type='BASE TABLE';
-- SELECT 'parking_info' AS t, count(*) FROM public.parking_info
-- UNION ALL SELECT 'goods', count(*) FROM public.goods
-- UNION ALL SELECT 'point_config', count(*) FROM public.point_config;
-- 预期：8 / 9 / 8
