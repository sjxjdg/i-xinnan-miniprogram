# i新南 · 社区物业微信小程序（交接仓库）

这是「i新南」微信小程序的**完整交接快照**：源码 + 自建后端 + 网页后台 + 需求档案 + 工作日志 + 任务对话历史。

## 🤖 接手 AI 请先读

**`AI_HANDOFF.md`** — 项目定位、技术栈、当前状态、未完成边界、易踩的坑、阅读顺序。
然后按其中的阅读顺序看 `docs/`、`conversation/`，最后才改代码。

## 目录

| 路径 | 说明 |
|---|---|
| `AI_HANDOFF.md` | **交接总纲，第一次来必读** |
| `docs/` | 小程序项目档案（事实源）、两份实施排期表 |
| `conversation/` | 对话历史提炼：01 用户消息 / 02 助手关键回复 / 03 时间线决策 |
| `.workbuddy/memory/` | 5 份按日工作日志 |
| `pages/` `utils/` `components/` `images/` | 小程序原生源码 |
| `app.js` `app.json` `app.wxss` `sitemap.json` `project.config.json` | 小程序工程配置（appid 已脱敏） |
| `backend/` | 自建后端 Node.js + Express + PostgreSQL（schema/seed/rls + 源码 + 测试） |
| `web-admin/` | 单文件网页后台 |

## 快速事实

- 微信原生小程序，8 个小区，居民端 + 工作人员端 + 内部管理端。
- 当前走 WorkBuddy 云服务（BaaS）；自建后端代码已备好但开关 `USE_SELF_HOSTED=false`。
- 云库与后端双轨，任何表结构改动需同步五处（详见 AI_HANDOFF.md）。
- 最近工作：2026-12-18 A 档查漏补缺；2026-12-21 打包交接。
- ⚠️ 密钥与真实 AppID 不在本仓库；`project.config.json` 的 appid 是占位符，需填回真实值才能编译上传。

## 合规

项目涉及身份证/户籍/参保/人脸等敏感个人信息，以及物业缴费、党建内容。类目资质、隐私指引、审核规范**以微信官方最新规则为准**。
