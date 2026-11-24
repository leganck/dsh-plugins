# magpie on NAS（官方镜像 + Traefik 访问）

NAS 上跑 magpie，给 storage-hub 提供 OpenAI 兼容的 LLM 入口（经验抽取等），
服务端不再依赖 Windows 机器上的 magpie。

**用官方镜像 `ghcr.io/yetone/magpie`，不自己打包。**
官方镜像本身就是「无桌面终端版」（Debian slim，只带 CLI + 浏览器 UI），
不需要 webkit2gtk，也不需要自己编译二进制。

## 访问方式

| 用途 | 地址 | 鉴权 |
|---|---|---|
| **Web UI** | `https://<magpie-host>/?k=<MAGPIE_WEB_KEY>` | Traefik basic auth（用户 `admin`）+ 官方页面自带的 `?k=` |
| **gateway（API）** | 容器间 `http://magpie:3425/v1` | magpie gateway key（`Authorization: Bearer sk-...`） |

- 路由与证书沿用本机 Traefik 的 docker provider + dnspod（与 `<host>` 同一套），
  只需 compose labels，**不改 Traefik 配置文件**
- gateway **不发布宿主端口**，只走 `gateway` 网络给其它容器用

## 关键配置（对应官方文档 /docs/docker）

| 项 | 值 |
|---|---|
| 镜像 | `ghcr.io/yetone/magpie:0.1.3850`（与 Windows 端同版本，数据兼容；也可用 `latest`/`stable`/`daily`） |
| 启动命令 | `web --addr 0.0.0.0:3430 --no-open`（不带 `web` 就只跑 gateway，只能命令行配） |
| 端口 | `3425` gateway、`3430` 浏览器 UI（反代只需 3430，它也响应 `/v1`） |
| 数据卷 | `./config` → `/config`（官方布局：`magpie/ home/ cache/ data/ state/`） |
| 用户 | 非 root `uid 65532` → 宿主要 `chown -R 65532:65532 config` |
| 健康检查 | 镜像自带 `HEALTHCHECK`（`magpie healthcheck`），`docker ps` 显示 healthy |

> 之前我用 `magpie-linux-amd64` + 自建 Dockerfile 也能跑，但那是**桌面版二进制**，
> 动态链接 `libwebkit2gtk-4.1`，得在容器里装一整套 GUI 库、还要 Xvfb 之类；
> 官方镜像 169MB、无需任何 GUI 依赖，直接替换掉。

## 凭据放哪（NAS 的 `deploy/magpie/`，600 权限）

| 文件 | 内容 |
|---|---|
| `.env` | `MAGPIE_WEB_BASICAUTH=admin:$$apr1$$...`（`$` 要写成 `$$`）+ `MAGPIE_WEB_KEY` |
| `.webui-password` | Web UI 明文密码 |
| `gateway.key` | 给 storage-hub 用的 gateway key |

## 发 gateway key

```bash
docker exec magpie magpie gateway-key add "nas-storage-hub"   # 打印 sk-...（默认不过期）
docker exec magpie magpie gateway-key list                    # 看状态/额度/有效期
docker exec magpie magpie gateway-key issue --ttl 720h --name x  # 需要限时的用这个（TTL 上限 30 天）
```

拿到新 key 后填进 storage-hub「模型 → 经验抽取 → API Key」（base URL 保持 `http://magpie:3425/v1`）。

## 数据从哪来

从 Windows 端 `D:\DevTools\Scoop\persist\magpie-ai-beta\data`
只拷了配置与凭据（`providers.json / logins.json / settings.json / plugin-*`），
放到 `./config/magpie/`（官方布局里 magpie 自己的文件就在这一层），没拷 cache / usage / backups。

⚠️ **Windows 端 7 个模型，NAS 端目前只暴露 1 个**（`auto/deepseek-v4.1-flash`）：
其余 provider 的登录态在 Windows 走系统密钥链，跨机器拷不过来，
需要在 `https://<magpie-host>` 的 **Providers** 里重新登录或填 API Key。

## WebDAV 同步（与 Windows 端共用一份配置）

**地址要用 NAS 自己的 LAN 入口，不要用公网域名。**

```text
✗ https://dav.dsh-plugins.fnos.net:443/备份
  容器里报：dial tcp: lookup dav.dsh-plugins.fnos.net on 127.0.0.11:53: no such host
  原因：容器用 Docker 内嵌 DNS（127.0.0.11），转发到宿主的 192.168.10.3；
        这个名字的记录只在另一个网段的 DNS（192.168.50.233）里，NAS 这边查不到
✓ http://<nas-ip>:5005/备份
  fnOS 自带 WebDAV：5005 是 http、5006 是 https（PROPFIND 都返回 207）；
        走 LAN 直连 → 不依赖 DNS / DDNS / 证书，也不吃公网回环
```

改地址：

```bash
docker exec magpie magpie webdav set address=http://<nas-ip>:5005/备份
# 或者直接改 /vol1/1000/Docker/compose/magpie/config/magpie/sync.json 的 url 字段（官方镜像里没有 python3）
```

**NAS 端是"跟随者"**：`magpie webdav follow on` —— 每 3 分钟拉一次服务器的配置，
不把自己的（只有一个模型的）配置推上去覆盖 Windows 那份。

### 另一个坑：服务器上的备份文件被写坏

即使 DNS 通了，同步还会报：

```text
the file magpie/magpie.magpie-backup on the WebDAV server is a magpie backup cut short
or damaged (14680064 bytes): a write to it was interrupted
```

修复（在**写了这份备份的那台机器**上——这里是 Windows）：

```powershell
magpie.exe webdav upload     # 用本机配置覆盖坏文件；旧的会留在 sync 文件夹里
magpie.exe webdav now        # 确认 ✓ synced
```

然后 NAS 上 `docker exec magpie magpie webdav follow on && docker exec magpie magpie webdav now`，
状态里会出现 `✓ synced` + `Replaced here by newer ones from another computer: providers, settings, agents' models`。

> 同步成功后 NAS 的模型从 1 个变成 6 个（`auto/glm-5.3`、`auto/glm-5.3-flash`、`auto/deepseek-v4.1-flash`、
> `zcode/GLM-5.4`、`zcode/GLM-5.3`、`zcode/GLM-5.3-Flash`）。
> 但 `zcode/*` 调用报 `ZCode: 身份验证失败`——那些 provider 的登录态在 Windows 走系统密钥链，
> 同步带不过来，要在 NAS 的供应商页面重新登录。

## 启停与排障

```bash
cd /vol1/1000/Docker/compose/magpie
docker compose up -d            # 官方镜像，秒级；不带 build
docker compose logs -f magpie
docker compose pull && docker compose up -d    # 升级

docker exec -it magpie bash     # 进容器（magpie 已在 PATH 上）
docker ps --filter name=magpie  # 看 healthy
curl -sk -o /dev/null -w '%{http_code}\n' https://<magpie-host>/                     # 401
curl -sk -o /dev/null -w '%{http_code}\n' -u admin:<密码> \
     "https://<magpie-host>/?k=<MAGPIE_WEB_KEY>"                                      # 200/303
```

`restart: unless-stopped` —— 开机/重启后自动拉起。
