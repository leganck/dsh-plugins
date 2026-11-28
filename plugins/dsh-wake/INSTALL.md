# dsh-wake 安装

## 前置

- DSH 已安装并在目标 profile 里启用 `plugin-manager`（需在 profile 补丁层把
  `tool-plugin-manager` 置为 `disabled: false`，重启应用后生效）
- Node ≥ 20（插件无第三方依赖，安装期不需要构建）

## 安装

```text
plugin_manager(action: "install_bundle", target: "<repo>/plugins/dsh-wake/release/dsh-wake-<ver>.tgz")
```

没有 tgz 时先在插件目录构建：

```bash
cd plugins/dsh-wake && npm pack && mkdir -p release && mv dsh-wake-*.tgz release/
```

开发期可以直接 `link:` 到源码目录（改完必须重启应用才生效，cordis 不会重新 import 已加载模块）。

## 验证

```text
plugin_manager(action: "list_bundles")      # 状态 installed / enabled / version
plugin_manager(action: "list_plugins")      # fiberPhase 应为 active
```

然后在会话里让 Agent 用一次 `wait_until`（例如等一个 URL 返回 200）确认工具可用。

## 卸载

```text
plugin_manager(action: "set_plugin", target: "include:dsh-wake", enabled: false)
```
