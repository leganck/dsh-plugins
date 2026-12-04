# dsh-plugins

DeepSeek Harness（DSH）的插件集合。全部可以独立使用；其中两个插件可选地连接一个
自托管索引服务，协议见 [docs/index-protocol.md](docs/index-protocol.md)，服务端不在本仓库。

| 插件 | 是什么 | 是否需要服务端 |
|---|---|---|
| [dsh-code-index](plugins/dsh-code-index/) | 仓库检索：本地切片 + 本地全文检索 + 可选远端向量 | 可选 |
| [dsh-memory-archive](plugins/dsh-memory-archive/) | 会话原文归档 + 经验抽取接线 | 抽取时需要 |
| [dsh-report](plugins/dsh-report/) | GitLab 提交同步 + 统计 + 报告 | 不需要 |
| [dsh-wake](plugins/dsh-wake/) | 等条件 / 跑脚本，满足后唤醒会话 | 不需要 |
| [dsh-canvas](plugins/dsh-canvas/) | 受限制的界面画布：布局、页面切换和弹窗 | 不需要 |

## 快速开始

用 `plugin_manager` 的 `install_bundle` 安装，target 传 `release/` 里的 `.tgz`
（实体安装，与源码目录解耦；传目录会变成软链，删源码就静默失效）。

```text
plugin_manager(action: "install_bundle", target: "<绝对路径>/plugins/dsh-xxx/release/dsh-xxx-<ver>.tgz")
```

没有现成 tgz 就在插件目录跑 `node build-release.mjs`。安装前置条件与常见坑见
[docs/ops/local-pitfalls.md](docs/ops/local-pitfalls.md)，各插件的完整步骤见 `plugins/*/INSTALL.md`。

验证：`plugin_manager(action:"list_bundles")` 看 installed / enabled / version。

## 可选：自托管索引服务

`dsh-code-index` 的远端向量检索、`dsh-memory-archive` 的经验抽取需要一个实现
[索引协议](docs/index-protocol.md) 的服务端。在插件设置里填服务端地址和 API Key 即可，
留空则只用本地能力。服务端（storage-hub）在独立仓库，自行部署。

## 目录结构

```text
plugins/     五个插件（各自 README + INSTALL + cordis.patch.yml）
market/      插件源索引（Discover 添加用）
docs/        协议、设计与运维文档，索引见 docs/README.md
scripts/     构建、夹具、文档与敏感信息检查
.github/     CI：测试、发版、密钥扫描
```

## 新增插件的约定

1. `plugins/<name>/` 至少含 `package.json`（`name` 用 `dsh-*`、`dsh.bundle.patch`、
   `engines.node`、`license`）、`cordis.patch.yml`、`index.js`、`README.md`、`test.mjs`；
2. `package.json` 补 `dsh.market`（`title` / `description` / `category` / `labels` / `icon`），
   插件源直接读它，不用改生成器；
3. 测试不许依赖本机路径，需要仓库时用 `scripts/ci-fixture.mjs` 兜底；
4. README 固定六段（它解决什么 / 安装 / 配置 / 用法 / 排障 / 相关），安装细节只写在 `INSTALL.md`。

## 自测与门禁

```bash
pnpm test                          # 全部插件自测
pnpm market:check                  # 插件源与 plugins/* 是否一致
node scripts/check-readme.mjs      # README 结构、行数预算、失效链接
python scripts/check-docs-links.py # 文档相对链接
node scripts/scan-pii.mjs          # 个人信息、内网地址、密钥
```

提交前钩子（`git config core.hooksPath .githooks`，每个克隆做一次）会拦敏感信息和
非通用的提交身份。CI 另有全历史密钥扫描（`.github/workflows/secret-scan.yml`）。

## 插件源与版本

Discover 里添加源：`https://raw.githubusercontent.com/leganck/dsh-plugins/main/market/index.json`。
`pnpm market` 重新生成，`pnpm market:check` 比对。详见 [market/README.md](market/README.md)。

```text
tag：<plugin>-v<major>.<minor>.<patch>    例 code-index-v0.18.0，打在 main 上
```

## 更多

- [docs/index-protocol.md](docs/index-protocol.md) — 插件与索引服务的接口约定
- [docs/README.md](docs/README.md) — 文档索引
- [docs/ops/local-pitfalls.md](docs/ops/local-pitfalls.md) — 安装与环境的坑
