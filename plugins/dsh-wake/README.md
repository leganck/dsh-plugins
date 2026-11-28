# dsh-wake

Agent 需要等外部状态时（CI、部署、构建），它替会话盯着，条件满足再叫醒会话。

## 它解决什么

## 安装

```text
plugin_manager(action: "install_bundle", target: "<repo>/plugins/dsh-wake/release/dsh-wake-<ver>.tgz")
```

或开发期用 `link:` 指向源码目录（改完重启生效）。完整步骤：[INSTALL.md](INSTALL.md)

## 配置

### 投递方式

`mode` 决定消息怎么进会话：

| 值 | 会话空闲 | 会话忙碌（正在跑一轮） |
| --- | --- | --- |
| `auto`（默认） | 排队，开新一轮 | 压住最新一条，超时后插进当前回合（steer） |
| `queue` | 排队 | 排队（等这一轮结束） |
| `steer` | 排队 | 尽量插进当前回合 |

忙碌时最多压 `BUSY_HOLD_MS`（45 秒）：期间同一个 `key` 的多次触发只保留**最后一条**，超时后把最新那条插进当前回合。这样一次长任务不会把一堆积压消息留到最后才处理，过期的中间状态也不会被当成结论。

`key` 默认等于 `label`。同一会话、同一 `key` 只保留一条待投递消息；不同 `key`（比如部署监视和构建监视）互不影响。

## 用法

### wait_until（推荐）

本机定时探测，条件成立立刻唤醒；**到超时也会唤醒**并带上最后一次探测结果，所以它一定会回来，不会像"脚本卡住"那样让任务悬空。

```text
// 等容器通过健康检查（Compose 有 healthcheck 时最贴切）
wait_until({ dockerContainer: "dsh-embed", until: "healthy", intervalSec: 10, timeoutSec: 900 })

// 本机没跑 docker、docker 在 NAS 上：用 dockerHost 走 ssh
wait_until({ dockerContainer: "dsh-embed", dockerHost: "user@<nas-ip>", until: "healthy" })

// 等容器重启完成（CI 部署后最常用：比 StartedAt 变没变）
wait_until({ dockerContainer: "dsh-embed", dockerHost: "user@<nas-ip>", until: "startedAtChanges", intervalSec: 5 })

// 等接口起来
wait_until({ url: "https://<host>/health", expectStatus: 200, intervalSec: 10, timeoutSec: 600 })

// 等 CI / 等一条命令成功（退出码 0 即满足）
wait_until({ command: "gh run watch --exit-status", intervalSec: 30, timeoutSec: 3600, label: "等 CI" })

// 等文件出现，可选内容匹配
wait_until({ file: "/vol1/1000/Docker/compose/dsh-embed/out/ready.json", grep: "\"ok\":true" })
```

| 参数 | 说明 |
| --- | --- |
| `url` + `expectStatus` / `expectBody` | 期望状态码（默认 200）、正文正则 |
| `command` | 走 shell（Windows 上是 MSYS bash），退出码 0 即满足 |
| `file` + `grep` | 绝对路径；文件出现即满足，`grep` 为正则 |
| `dockerContainer` + `until` | `running`（默认）/ `healthy` / `startedAtChanges`（等到它重启过） |
| `dockerHost` | 配合 `dockerContainer`：本机没有 docker 时用 ssh 目标（如 `user@<nas-ip>`）去查 |
| `intervalSec` | 探测间隔，默认 10，最小 1 |
| `timeoutSec` | 超时，默认 900；到点也唤醒 |
| `label` / `key` / `mode` | 同 `wake_run` |

唤醒消息形如：

```text
监控触发：等 dsh-embed 健康

条件已满足：healthy
（第 3 次探测，用时 24s）
```

超时则带最后一次结果：

```text
监控触发：等 dsh-embed 健康

等待超时：900s 内探测 89 次仍未满足。
最后一次结果：HTTP 503
可以直接去看现状，或换更宽松的判据重试。
```

### wake_run（脚本模式）

后台跑一个脚本，脚本往 stdout 打出一行标记时投进发起会话。会话正忙时按「最新优先」处理，不堆积。

默认标记行：

```text
DSH_WAKE: 3 个 MR 已全部合并，可以创建发版分支
```

两种启动方式：

```text
// ① 直接给 argv（不经过 shell）
wake_run({ argv: ["node", "watch.mjs"], label: "等 MR 合并" })

// ② 给 shell 命令（可用 until/while/管道）
wake_run({ command: "until curl -sf http://127.0.0.1:8080/health; do sleep 5; done; echo DSH_WAKE: health 200" })

// 可选超时：到点终止并唤醒，避免脚本挂住时整轮悬空
wake_run({ command: "gh run watch", timeoutSec: 1800, label: "等 CI" })
```

调完就可以结束本轮。脚本必须由 `wake_run` 启动；用户自己在终端里跑的进程不会唤醒会话。

> **踩过的坑**：不要用 `argv` 传含引号/冒号的正则（实测会被截断成 `"status":`，任何输出都命中、反复误报）。
> 要么改用 `command`，要么让脚本自己打印固定标记（`READY`/`DONE`），`pattern` 只匹配 `^READY`。

### 在页面上看

每次 `wake_run` 都会登记成 DSH 的后台任务（job），所以在右侧「后台任务」面板里能看到：

- 任务名：`唤醒监视：<label>`
- 运行状态、实时输出（脚本打出的每次匹配行）
- 进度行：`等待中` / `已唤醒 N 次`，退出后变成 `exit code: N` 或 `已停止`
- 可以像 bash 后台任务一样直接终止

面板里终止等同于 `wake_stop`，不会再投递唤醒消息。拿不到 `jobs` 服务的部署会退回旧行为（不登记，只唤醒）。

## 排障

```text
一直不唤醒        → 脚本必须由 wake_run/wait_until 启动；退出码非 0 或超时也会唤醒
正则误命中        → 别用 argv 传含引号/冒号的正则；让脚本打固定标记，pattern 匹配 ^READY
```

## 相关

- [INSTALL.md](INSTALL.md)
- 设计/评测文档：[docs/README.md](../../docs/README.md)
