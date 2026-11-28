# dsh-plugins

DeepSeek Harness（DSH）的插件集合，加一个可自托管的**代码索引 + 经验库**服务端。

| 组成 | 是什么 | 目录 |
|---|---|---|
| `dsh-code-index` | 仓库检索：本地切片 + 本地 FTS + 远端向量 | [plugins/dsh-code-index](plugins/dsh-code-index/) |
| `dsh-memory-archive` | 会话原文归档 + 经验抽取接线 | [plugins/dsh-memory-archive](plugins/dsh-memory-archive/) |
| `dsh-report` | GitLab 提交同步 + 统计 + AI 报告 | [plugins/dsh-report](plugins/dsh-report/) |
| `dsh-wake` | 等条件 / 跑脚本，满足后唤醒会话 | [plugins/dsh-wake](plugins/dsh-wake/) |
| `storage-hub` | 服务端：代码索引 + 经验库 + 控制台 | [server/storage-hub](server/storage-hub/) |
| `review-service` | MR 评审服务（可选） | [server/review-service](server/review-service/) |

## 快速开始

**装插件**：走 `plugin_manager` 的 `install_bundle`，target 优先传 `release/` 里的 `.tgz`
（`.tgz` 是实体安装、与源码目录解耦；目录形式是 `link:` 软链，删源码就静默失效）。

```text
plugin_manager(action: "install_bundle", target: "<绝对路径>/plugins/dsh-xxx/release/dsh-xxx-<ver>.tgz")
```

没有现成 tgz 就在插件目录跑 `node build-release.mjs`。前置条件与安装期依赖见
[docs/ops/local-pitfalls.md](docs/ops/local-pitfalls.md)。

**起服务端**（有 docker 的机器 / NAS）：

```bash
cd server/storage-hub && docker compose up -d      # 详见 server/storage-hub/README.md
```

**验证**：`plugin_manager(action:"list_bundles")` 看 installed/enabled/version；
控制台 `GET /health` 看 `ready`。各插件完整安装步骤见 `plugins/*/INSTALL.md`。

## 目录结构

```text
plugins/            四个 DSH 插件（README + INSTALL + cordis.patch.yml）
server/             storage-hub（索引/经验服务端）、review-service、exp-pipeline（实验）
market/             插件源索引（Discover 添加用）
docs/               设计 / 评测 / 运维文档，索引见 docs/README.md
scripts/            构建、部署、评测、PII 扫描、文档检查
.gitea/ .github/    CI（Gitea 为主；GitHub 仅镜像构建）
```

## 多插件仓库约定（新增插件照做即可）

1. `plugins/<name>/` 至少含：`package.json`（`name` 用 `dsh-*`、`dsh.bundle.patch`、
   `repository.directory`、`engines.node`、`license`）、`cordis.patch.yml`、`index.js`、
   `README.md`、`test.mjs`；
2. `package.json` 补 `dsh.market`（`title`/`description` 用本地化对象、`category`、`labels`、`icon`）——
   插件源与 Discover 直接读它，**不用改生成器**；
3. `scripts.test` 不许依赖机器路径：需要仓库就用 `scripts/ci-fixture.mjs` 兜底（`--repo` 仍优先）；
4. 有发布物就声明 `scripts.release`；没有留空（`pnpm release` skipped，不算失败）；
5. README 结构固定六段（它解决什么 / 安装 / 配置 / 用法 / 排障 / 相关），≤110 行；
   安装细节只写在 `INSTALL.md`，README 只给一条命令 + 链接。

## 自测与门禁

```bash
pnpm test                       # 插件自测
pnpm market:check               # 插件源与 plugins/* 是否一致
node scripts/check-readme.mjs   # README 结构/行数预算/失效链接
python scripts/check-docs-links.py
node scripts/scan-pii.mjs       # 个人信息/内网地址/工单号/密钥
node scripts/scan-pii-history.mjs  # 同上，扫全部历史 blob 与提交身份
```

- pre-commit 拦：PII、真实提交身份（必须 `dsh-plugins <dev@example.com>`）
- Gitea CI：`.gitea/workflows/{pii-scan,docs-check}.yml`
- 索引插件的测试需要仓库时，不传 `--repo` 会自动建确定性夹具仓库（`scripts/ci-fixture.mjs`）

## 密钥扫描

```bash
git config core.hooksPath .githooks     # 每个克隆做一次
```

| 层 | 文件 | 行为 |
|---|---|---|
| 本地 pre-commit | `.githooks/pre-commit` | 只扫本次新增行；`sk-` / `glpat-` / `ghp_` / `AKIA` / 私钥头 / 长 token 赋值即阻断 |
| CI | `.github/workflows/secret-scan.yml` + `.gitleaks.toml` | push/PR 扫全历史（删掉也算泄露） |

误报：测试夹具放 `tests/` 或 `test*.mjs`（白名单已覆盖）；其它情况加到 `.gitleaks.toml` 的
`allowlists`。**不要**用 `--no-verify` 绕过真实凭据。

## 插件源（market）

用户在 **Plugins → Discover → 添加源** 填：

```text
https://<git-host>/<org>/dsh-plugins/raw/branch/main/market/index.json
```

生成器自动发现 `plugins/*`：版本取 `package.json`、commit 取 HEAD、文案取 `dsh.market`。
新增插件不用改生成器。`pnpm market` 重新生成，`pnpm market:check` 比对（CI 用）。
详见 [market/README.md](market/README.md)。

## 版本与 tag 约定

```text
插件：<plugin>-v<major>.<minor>.<patch>    例 code-index-v0.18.0
服务端：server-v<major>.<minor>.<patch>   例 server-v0.18.0
tag 打在 main；镜像由 CI 按 tag 构建推 GHCR
```

## 更多

- 设计 / 评测 / 运维文档：[docs/README.md](docs/README.md)
- 仓库为什么这么分：[docs/design/repo-layout.md](docs/design/repo-layout.md)
- 本机环境的坑：[docs/ops/local-pitfalls.md](docs/ops/local-pitfalls.md)
- 分发与镜像：[docs/ops/distribution.md](docs/ops/distribution.md)
