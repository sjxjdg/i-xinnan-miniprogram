# 新南社区自建后端（部署方案 B）

Node.js + Express + PostgreSQL 的完整后端，配套小程序兼容层与 Web 管理后台兼容层。
目标：把数据留在自己的电信云主机上，**小程序业务页面 0 改动**。

## 目录结构

```
backend/
├── server.js                 # Express 入口（/api/auth、/api/db、/api/storage、/healthz）
├── config.js                 # 环境变量集中读取
├── db.js                     # pg 连接池 + 事务级身份注入 app.user_id
├── schema.sql                # 26 业务表 + 9 内部管理/规则表 + 4 G2 审批引擎表 + 5 后端表 + 索引（建表，共 44 表）
├── seed.sql                  # 初始化配置数据 + 序列同步
├── rls-optional.sql          # 可选 PG 层 RLS（默认不启用）
├── migration-notes.md        # 云库数据迁移说明（含小区旧名映射）
├── migrations/
│   └── 001_email_otps.sql    # 增量：邮箱验证码表（已并入 schema.sql）
├── src/
│   ├── policies.js           # 逐表权限策略（替代 RLS）：表白名单 / 行级归属 / 字段保护 / 脱敏
│   ├── query.js              # 参数化 SQL 构建器（列名白名单，杜绝拼接注入）
│   ├── tokens.js             # JWT 签发校验 + RefreshToken 哈希
│   ├── users.js              # app_users 读写
│   ├── mailer.js             # SMTP 发送验证码
│   ├── errors.js             # HttpError + asyncRoute
│   ├── middleware/auth.js    # Bearer 解析 + 管理员判定（30s 缓存）
│   └── routes/
│       ├── auth.js           # 微信 code2session / 邮箱 OTP / 刷新 / 登出 / 会话
│       ├── db.js             # 通用数据网关（select/insert/update/delete）
│       └── storage.js        # 私有文件上传 + 短时签名 URL
├── scripts/
│   ├── create-admin.js       # 创建/提升管理员
│   ├── import-cloud-data.js  # 云库 JSON 导出导入（小区名映射 + 序列同步）
│   └── backup.sh             # 每日备份（pg_dump + storage 打包）
├── test/                     # 无需数据库的测试：node test/run.js
├── nginx.conf.example        # Nginx 反代 + HTTPS 示例
├── xinnan-backend.service    # systemd 服务示例
└── .env.example              # 环境变量模板
```

配套的前端文件（在仓库其它目录）：

- `utils/cloud-local.js`：小程序端兼容层，接口与云 SDK 完全一致（auth / database / storage）
- `utils/cloud.js`：切换开关 `USE_SELF_HOSTED` + `LOCAL_API_BASE`
- `web-admin/cloud-local.js` + `web-admin/index.html` 的 `USE_LOCAL_BACKEND` 开关

## 环境要求

| 组件 | 版本 | 说明 |
|---|---|---|
| Node.js | >= 18（推荐 20 LTS） | 需要内置 `fetch` 调微信接口 |
| PostgreSQL | 14+（>= 10 可跑） | 建库时用 `schema.sql` |
| Nginx | 任意稳定版 | 反代 + HTTPS（微信要求 HTTPS） |
| 域名 + ICP 备案 + 证书 | — | 微信「服务器域名」只接受已备案 HTTPS 域名，不接受 IP/端口 |

## 一、数据库初始化（云主机上）

```bash
# 1) 建库与专用账号（密码换成强随机串，不要写进脚本）
sudo -u postgres psql -c "CREATE DATABASE xinnan;"
sudo -u postgres psql -c "CREATE ROLE xinnan_app LOGIN PASSWORD '改成强密码';"
sudo -u postgres psql -d xinnan -f backend/schema.sql
sudo -u postgres psql -d xinnan -f backend/seed.sql
# 可选：启用 PG 层 RLS（先看 rls-optional.sql 头部说明，需要 BYPASSRLS 内部角色的配合）
# sudo -u postgres psql -d xinnan -f backend/rls-optional.sql

# 2) 授权（应用账号只给 DML，不给 DDL / SUPERUSER）
sudo -u postgres psql -d xinnan <<'SQL'
GRANT USAGE ON SCHEMA public, app TO xinnan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO xinnan_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO xinnan_app;
GRANT EXECUTE ON FUNCTION app.current_user_id(), app.is_admin() TO xinnan_app;
ALTER DATABASE xinnan SET timezone TO 'Asia/Shanghai';
SQL
```

> 如果之前已经跑过旧版 `schema.sql`，补跑 `backend/migrations/001_email_otps.sql` 即可。

## 二、安装与配置

```bash
cd /opt/xinnan/backend
npm install --omit=dev
cp .env.example .env
vim .env        # 逐项填写：DATABASE_URL、JWT_SECRET、PUBLIC_BASE_URL、WX_APPID/WX_APPSECRET、SMTP_*、CORS_ORIGINS
chmod 600 .env
```

环境变量要点：

| 变量 | 说明 |
|---|---|
| `DATABASE_URL` | `postgres://xinnan_app:密码@127.0.0.1:5432/xinnan` |
| `JWT_SECRET` | 至少 32 字节随机串：`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `PUBLIC_BASE_URL` | 备案 HTTPS 域名，如 `https://api.example.com`（签名文件链接用它拼） |
| `WX_APPID` / `WX_APPSECRET` | 小程序后台 → 开发管理 → 开发设置。**AppSecret 只能放这里，绝不进小程序前端** |
| `SMTP_*` | 邮箱验证码发信；未配置时本地联调可 `OTP_DEV_MODE=true`（验证码打到日志并随响应返回 devCode） |
| `CORS_ORIGINS` | 管理后台来源（逗号分隔）；同域部署可不填 |
| `STORAGE_DIR` | 私有文件目录（默认 `./storage`），**必须放在 Nginx 不给静态暴露的位置** |

## 三、初始化管理员

```bash
# 用微信登录一次后，在日志/数据库里找到 openid，或者直接用邮箱管理员账号
node scripts/create-admin.js <openid 或 email:你的邮箱> 物业管理员
```

管理员判定实时查 `admins`（`status='已通过'`），30 秒缓存。之后可在后台继续审批其他管理员。

## 四、启动

```bash
# 前台试跑
node server.js
curl http://127.0.0.1:3000/healthz    # -> {"ok":true,...}

# 正式用 systemd（改 User / 路径 / node 路径后）
sudo cp xinnan-backend.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now xinnan-backend
journalctl -u xinnan-backend -f
```

Nginx：参考 `nginx.conf.example`（反代 127.0.0.1:3000，可顺带托管 `/admin/` 后台），
`certbot --nginx -d api.example.com` 申请证书。

## 五、把小程序切到自建后端

1. `utils/cloud.js`：
   ```js
   const USE_SELF_HOSTED = true;
   const LOCAL_API_BASE = 'https://api.example.com';
   ```
2. 微信公众平台 → 开发管理 → 开发设置 → **服务器域名**：`request 合法域名` 填 `https://api.example.com`
   （上传走 `wx.request`，**不需要**配 uploadFile 域名）。
3. 重新编译上传体验版即可。业务页面与 `utils/*.js` 无需任何改动。

> 切换前建议先用开发者工具勾「不校验合法域名」，把 `LOCAL_API_BASE` 先指向 `http://公网IP:3000` 联调；
> 备案通过后再切 HTTPS 域名。

## 六、Web 管理后台切换

`web-admin/index.html` 顶部：

```js
const USE_LOCAL_BACKEND = true;
const LOCAL_BACKEND_BASE = 'https://api.example.com';
```

后台是纯静态文件，建议放到 `https://api.example.com/admin/`（与后端同域，省掉 CORS 配置；若不同域，把后台域名加入 `.env` 的 `CORS_ORIGINS`）。
后台登录用邮箱验证码，所以务必配好 `SMTP_*`。

## 七、数据迁移（云库 → 自建库）

1. 云库无直连凭据，无法 `pg_dump`；按 `migration-notes.md` 用 `SELECT json_agg(to_jsonb(t))` 逐表导出成 `<表名>.json` 放进一个目录；
2. `node scripts/import-cloud-data.js ./data`（脚本自动做小区旧名→正式名映射、字段过滤、保留旧 id、同步序列）；
3. 核对 `migration-notes.md` 第四节的自检 SQL。

## 八、备份

```bash
# crontab -e 加一行：每天 03:30 备份，保留 14 天
30 3 * * * BACKUP_DIR=/var/backups/xinnan /bin/bash /opt/xinnan/backend/scripts/backup.sh >> /var/log/xinnan-backup.log 2>&1
```

## 九、接口清单

所有接口返回 `{ data, error }`，`error` 形如 `{ code, message }`；除 `POST /api/auth/*` 与公开读表外都要 `Authorization: Bearer <accessToken>`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/healthz` | 数据库连通性检查 |
| POST | `/api/auth/wechat` | `{code}` → code2session → 注册/登录，返回 `{user, accessToken, refreshToken, expiresAt}` |
| POST | `/api/auth/otp/send` | `{email}` → `{verificationId, isExistingUser}`（10 分钟有效，同邮箱 5 次/小时） |
| POST | `/api/auth/otp/verify` | `{email, verificationId, token}` → 登录令牌 |
| POST | `/api/auth/refresh` | `{refreshToken}` → 轮换新令牌（旧 refresh 立即吊销） |
| POST | `/api/auth/signout` | `{refreshToken}` → 吊销 |
| GET | `/api/auth/user` · `/api/auth/session` | 当前用户 |
| POST | `/api/db/:table/select` | `{columns, filters:[{column,op,value}], orders:[{column,ascending}], limit}`，`op` 支持 eq/neq/in/gt/gte/lt/lte/is |
| POST | `/api/db/:table/insert` | `{rows, returning}`，自动注入归属与安全默认值 |
| POST | `/api/db/:table/update` | `{patch, filters, returning}`，先预检归属再按主键更新 |
| POST | `/api/db/:table/delete` | `{filters, returning}`，必须带过滤条件 |
| POST | `/api/storage/upload?path=<uid>/...` | raw body，Content-Type 为图片 MIME，只能写自己目录 |
| POST | `/api/storage/signed-url` | `{path, expiresIn}` → `{signedUrl}`（默认 600 秒，最长 3600） |
| GET | `/api/storage/file?t=<token>` | 校验签名并过期时间后读文件（供 `<image src>` 直接用） |

### 权限模型（与云库 RLS 的差异，务必知悉）

| 类别 | 表 | 读 | 写 |
|---|---|---|---|
| 公开配置 | goods / announcements / activities / point_config / parking_info / activity_checkins / activity_signups / jielongs / jielong_entries | 匿名可读 | 仅管理员（除活动报名/签到、投诉提交、接龙由登录用户写入） |
| 投诉可见性 | complaints | 工作人员（`is_public=true` 公示投诉）全员可读；非公示投诉仅发起人本人与管理员可读（普通用户列表仅返回公示投诉 + 本人提交） | 仅管理员（提交时服务端按身份写 `is_public`：工作人员=公示，居民=非公示） |
| 登录可读、本人可写 | residents / merchants / parking_cards / parking_records / bookings / leave_requests / overtimes | 登录可读 | 仅本人或管理员；审核状态类字段(`status`/`reviewer_note`/`approver_note`/`reviewed_at`)本人不可改 |
| 仅本人可读 | bills / visits / parking_vehicles / profiles / admins(本人那条) | 本人或管理员 | 本人或管理员 |
| 仅管理员可写 | goods / announcements / activities / point_config / parking_info / complaints / redemptions / leave_requests / overtimes 的更新 | — | 仅管理员 |
| 日志流水 | points_records | 登录可读（排行榜） | 仅登录插入本人，**不可改不可删** |
| 转赠 | transfers | 登录可读 | 本人可改自己的；他人仅可按规则领取（`待领取 → 已领取` 且 `to_owner=自己`） |
| 内部表 | app_users / auth_sessions / email_otps / storage_objects / admin_audit_log | 不对外开放 | 不对外开放 |
| 内部管理（仅管理员） | dictionaries / staff_roles / admin_groups / staff_permissions / leave_rules / data_io_logs | 仅管理员 | 仅管理员 |
| 内部管理（脱敏） | household_ledger（`householder_id_card`） / population（`id_card`、`contact`） / migration_records（`id_card`） | 仅管理员，脱敏返回 | 仅管理员 |

比云库 RLS 收紧的地方（云库是共管策略，任何登录用户可改）：
- 投诉回复、请假/加班审批、月卡审批、商户/住户审核、核销、商品/公告/活动/积分配置 → **全部仅管理员**
- 新增住户/商户/管理员/月卡/请假/加班时 `status` 强制待审核，**防止前端伪造自己通过审核**
- 读取投诉联系方式、其他住户手机号时对非本人非管理员**脱敏**
- 积分流水不可改不可删

## 十、测试

```bash
cd backend && npm install && npm test
```

4 组测试均不需要数据库：`policy`（列清单与 schema.sql 对齐、策略完整性）、`query`（SQL 参数化/注入拦截/脱敏）、`routes`（用假 db 验证 401/403/401 归属/字段保护/脱敏，共 18 个场景）、`shim`（小程序兼容层链式 API 序列化、令牌刷新重试、登出）。
另：**尚未在真实 PostgreSQL 上跑过端到端**（本机无 PG），部署到云主机后按上面步骤实跑验证。

## 十一、安全与边界清单

- [必须] `.env` 权限 600，不进 Git（`.gitignore` 已排除）；AppSecret / 数据库密码 / JWT_SECRET 只在服务端
- [必须] `storage/` 目录不能被 Nginx 直接静态暴露（否则人脸照绕开签名 URL）
- [必须] 微信后台「服务器域名」配置备案 HTTPS 域名；ICP 备案与小程序自身备案相互独立
- [必须] 提审前在《用户隐私保护指引》声明收集『人脸照片』等敏感个人信息并单独同意（以微信官方最新规则为准）
- [已知] 积分由前端写入流水（`points_records` insert），当前版本无法阻止客户端伪造加分 → 生产前建议把加分/扣分收敛为服务端函数；当前已限制不可改不可删
- [已知] 真实微信支付未接入（缴费仍是演示）；接入需企业主体 + 商户号，支付签名只能在服务端，官方文档见「微信支付商户平台文档」
- [已知] 邮箱 OTP 依赖 SMTP；未配置 SMTP 时生产环境会返回「邮件服务未配置」
- [未验证] 未在真实 PostgreSQL / 真机上联调，云主机到位后先跑 `node server.js` + `/healthz` 再切 `USE_SELF_HOSTED`
