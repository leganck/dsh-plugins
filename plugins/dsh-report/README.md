# dsh-report

把 GitLab 提交拉成本地库，出统计与人读得懂的报告（周/月/季/年）。

## 它解决什么

### 与 workbench 的关系

本插件把 workbench 的「报告」功能迁到 DSH：统计口径（`buildRealtimeAnalytics` 等）、
报告模板/写作契约、`report_*` 工具语义保持一致；UI 结构按 DSH 平台重排（不是逐像素复刻）。
统计页与 workbench 的差异计划见 [docs/STATS-PARITY-PLAN.md](docs/STATS-PARITY-PLAN.md)。

## 安装

```text
plugin_manager(action: "install_bundle", target: "<repo>/plugins/dsh-report/release/dsh-report-<ver>.tgz")
```

完整步骤：[INSTALL.md](INSTALL.md)

## 配置

| 位置 | 内容 |
|---|---|
| 设置 →「工作报告」 | GitLab 地址/Token、同步仓库范围、提交作者别名、时区/默认报告类型、模板与写作指引 |
| `<dataDir>/report.db` | 本地提交、报告、同步任务（SQLite WAL） |
| `<dataDir>/author-aliases.json` | 提交作者别名 |
| `<dataDir>/prompts.json` | 模板/写作指引覆盖 |
| DSH 凭据库 | `dsh-report/gitlab-token`（不落明文） |

机器相关配置默认值在 `cordis.patch.yml` 的 `dsh-report` 行；用户 profile 的补丁层可覆盖。

## 用法

### 数据口径

- 日期一律 `YYYY-MM-DD`，按本机时区取 `00:00–23:59:59`；统计默认「不含合并和拣选」。
- 同步：`GET /projects/:id/repository/commits` 分页拉取，逐提交取 detail（stats）与 branch refs；
  merge / cherry-pick 标记按 commit message 逐条解析；大范围覆盖该区间本地数据。
- 生成：host 创建一个 DSH 会话，提示模型按 `report_brief → report_stats → report_commits →
  report_update` 链路工作；别名会写进提示，报告落 `reports` 表。

## 排障

```text
同步不到提交      → 检查连接（/gitlab/connections）与 token 权限
报告人不对        → 先配 author-aliases（同一人多邮箱/多名字）
```

## 相关

### 开发

```sh
node scripts/build-client.mjs   # client-src/*.js → lib/client.js
node test/run.mjs               # 单元/集成测试（node:test）
node build-release.mjs          # npm pack → release/*.tgz + SHA256SUMS.txt
```

目录：

```text
index.js            Host 入口（配置/服务/工具/HTTP 注册）
lib/                Host：db / gitlab / sync / api / tools / domain / services
lib/client.js       浏览器半（由 client-src 生成，勿手改）
client-src/         客户端源码（01 起分文件，99-apply 注册槽位）
test/               node:test 用例
docs/               设计与对齐计划
```

- 设计/评测文档：[docs/README.md](../../docs/README.md)
