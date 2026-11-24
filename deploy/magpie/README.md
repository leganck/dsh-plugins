# magpie on NAS（gateway 模式 + Traefik 访问）

NAS 上跑 magpie，给 storage-hub 提供 OpenAI 兼容的 LLM 入口（经验抽取等），
服务端不再依赖 Windows 机器上的 magpie。

## 访问方式

| 用途 | 地址 | 鉴权 |
|---|---|---|
| Web UI（浏览器改配置/看账号） | `https://<magpie-host>/?k=<MAGPIE_WEB_KEY>` | Traefik basic auth（用户 `admin`）+ 页面自带 `?k=` |
| gateway（OpenAI 兼容 API） | 容器间 `http://magpie:3425/v1` | magpie gateway key（`Authorization: Bearer sk-...`） |

- Traefik 用的是本机已有的 docker provider + dnspod 证书（与 `<host>` 同一套），
  路由由 compose 里的 labels 声明，**不需要改 Traefik 配置文件**
- gateway **不对公网暴露**（只走 `gateway` 网络，容器间访问）

## 为什么不是直接 `./magpie`

`magpie-linux-amd64` 是 **Wails 桌面程序**，动态链接 `libwebkit2gtk-4.1.so.0`；
即使只跑 gateway 也必须先有这套 GUI 库，否则：

```text
./magpie: error while loading shared libraries: libwebkit2gtk-4.1.so.0: cannot open shared object file
```

所以用容器把依赖包进来，并用官方给的服务器模式启动（官方说明：
「the app's window in a browser, with the gateway — no desktop needed: WSL, a server over SSH」）：

```text
magpie web --gateway --no-open --addr 0.0.0.0:4425
```

**gateway 与 Web UI 必须分开端口**：都写 3425 会互相抢（日志报 `served by another magpie`）。

## 凭据放哪（都在 NAS 的 `deploy/magpie/` 目录，600 权限）

| 文件 | 内容 |
|---|---|
| `.env` | `MAGPIE_WEB_BASICAUTH=admin:$$apr1$$...`（Traefik basic auth，`$` 要写成 `$$`）+ `MAGPIE_WEB_KEY` |
| `.webui-password` | Web UI 的明文密码（测试/找回来源） |
| `gateway.key` | 给 storage-hub 用的 gateway key（`sk-...`） |

> `.env` 里的 htpasswd 必须把 `$` 转义成 `$$`，否则 compose 会把它当变量插值，
> shell 里 `set -a; . .env` 会直接报 `apr1: unbound variable`。

## 发 gateway key（TTL 上限 30 天）

```bash
docker exec magpie sh -c 'cd /magpie && ./magpie gateway-key issue --ttl 720h --name nas-storage-hub --json'
docker exec magpie sh -c 'cd /magpie && ./magpie gateway-key list'
```

到期（`expires`）前重签一次，然后把新 key 填进
storage-hub「模型 → 经验抽取 → API Key」（或直接改 `gateway.key` 后 PUT 配置）。

## 数据目录

`./data` → 容器 `/magpie/data`（magpie 用「可执行文件同级 data」）。
从 Windows 端 `D:\DevTools\Scoop\persist\magpie-ai-beta\data` 只拷了配置与凭据
（`providers.json / logins.json / settings.json / plugin-*`），没拷 cache / usage / backups。

⚠️ **Windows 端 7 个模型，NAS 端目前只暴露 1 个**（`auto/deepseek-v4.1-flash`）：
其余 provider 的登录态在 Windows 走系统密钥链，跨机器拷不过来，
要在 Web UI 里重新登录或填 API Key。

## 启停与排障

```bash
cd /vol1/1000/Docker/compose/magpie
docker compose up -d                 # 首次会 build 镜像（装 webkit 依赖，几分钟）
docker compose logs -f magpie
docker compose down

curl -sk -o /dev/null -w '%{http_code}\n' https://<magpie-host>/                    # 期望 401
curl -sk -o /dev/null -w '%{http_code}\n' -u admin:<密码> \
     "https://<magpie-host>/?k=<MAGPIE_WEB_KEY>"                                     # 期望 200/303
```

`restart: unless-stopped` —— 开机/重启后自动拉起。
