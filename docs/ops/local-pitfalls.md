# 本机环境的坑（安装 / 生效时机 / 构建缓存）

> 从根 README 迁出（2026-11-28）。这些是环境相关的经验，装一次踩一次，不属于上手路径。

### 生效时机（实测，别搞混）

| 动作 | 结果 |
|---|---|
| 装**新** bundle | `application: "applied"` —— **HMR 热生效，不用重启** |
| **替换**已安装包（换 target 路径 / 目录↔tarball） | `application: "restart-required"` —— 要重启才加载新一代模块 |
| 改已加载插件的**代码** | 必须重启（cordis 不会重新 import 已加载模块） |
| 改 profile 补丁层（加/改行） | 补丁层本身热加载；**新增行**的插件通常要重启 |

### 本机踩过的坑（写在这里省时间）

1. **`approvedBuilds` 只在"待决定"时传。** 授权按包名**持久**保存在 profile 的
   `pnpm-workspace.yaml`（`allowBuilds`）。已经批准过的名字再传一次 → 服务端直接拒绝
   `<1s` 返回 `error.code: "stale-approval"`（`packageResult` 键整体缺失，pnpm 根本没跑）。
   正确做法：**重试时不带 `approvedBuilds`**。
2. **service 侧安装有空闲超时上界。** `plugin-manager` 的 `idleTimeoutMs` 默认 **600000 ms**：
   600 秒内没有任何捕获输出即被终止，`kind: "timeout"`、`application: "failed"`，并回滚
   manifest 与 lockfile。带生命周期脚本的重依赖包会撞上它（历史上 `onnxruntime-node` 的
   `postinstall` 就这样把安装拖到超时）。**缓解**：让它先跑一次，把构建产物落进 pnpm store；
   命中缓存的脚本不再执行，第二次重试通常 2 秒内干净退出。该值可在补丁层给 `plugin-manager` 行调大。
3. **重依赖不该写进 `package.json`（前两条的根治办法）。** 上面 1、2 两条都是"插件带着
   几百 MB 原生依赖"派生出来的。code-index **0.10.0 起直接把本地模型整个删掉**：
   `dependencies` 为空，安装期零下载、零审批；需要 AST 切块时只按需装 parser 组（约 61 MB）。
   **新增重依赖时请先问"它能不能按需装，或者干脆放到服务端"。**

4. **同一个版本号装了不同内容 → `error.code: "ambiguous-install"`。** 实测：改了 tarball 内容
   但 `package.json` 里版本仍是 `0.3.0`，pnpm 判定 `Already up to date`（什么都没重装），
   管理器随即报 `ambiguous-install`、`changed: false` 并**保护性地拒绝**（什么都没被破坏）。
   正确做法：**改了内容就升版本号**（`0.3.0 → 0.3.1`）。这个报错是对的——同版本号本该同内容。

装完**用返回字段判定**，不要只看插件自己的标记：

```
install_bundle → application / warnings / pendingBuilds   （机器可读回执）
```

补充验证（本 profile **没有** `cordis_*` 工具，所以拿不到 `cordis_inspect_query`）：

```powershell
# 装载与激活状态
plugin_manager(action: "list_bundles")   # installed / enabled / version
plugin_manager(action: "list_plugins")   # moduleName 是包名还是 file:// ；fiberPhase 是否 active

# 插件自己写的加载记录（含宿主 pid 与 node 版本，用来区分 app 与测试进程）
Get-Content "$env:USERPROFILE\.dsh\code-index\_boot.log"           # 索引插件
Get-Content "$env:USERPROFILE\.dsh\archive\_loaded.json" -Raw      # 记忆插件

# 索引插件的端到端验证（从安装后的包路径跑，含 roots 白名单断言，不跑模型）
node plugins/dsh-code-index/verify-install.mjs
```
