# 索引服务协议（插件 ↔ storage-hub）

`dsh-code-index` 与 `dsh-memory-archive` 可以把向量检索和经验抽取委托给一个
自托管的索引服务（storage-hub）。**这是运行时的 HTTP 契约，不是源码依赖**：
插件仓不包含服务端，服务端地址由用户在插件设置里配置，留空即只用本地能力。

本文是双方唯一共享的约定。服务端实现见独立仓库 `dsh-server`（可私有部署）。

## 连接

- Base URL 由用户配置，例如 `https://<your-host>`。
- 鉴权：`Authorization: Bearer <api-key>`。未配置 key 时不发送该头。
- key 由服务端签发，明文只在创建时返回一次，服务端只存 sha256。
- 请求体支持 gzip；客户端按 `Content-Encoding: gzip` 发送批量上传。

## dsh-code-index 使用的端点

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/v1/namespaces/sync` | 增量同步：服务端计算 canonical namespace，返回缺失块 |
| POST | `/v1/namespaces/resolve` | 由 repoId + 指纹 + scope 解析 namespace |
| POST | `/v1/namespaces/{ns}/chunks` | 上传缺失块正文（幂等） |
| POST | `/v1/namespaces/{ns}/embed` | 触发后台嵌入 |
| GET | `/v1/namespaces/{ns}/status` | 覆盖率、积压、限速、暂停状态 |
| POST | `/v1/search` | 向量 + 词法混合检索 |
| POST | `/v1/admin/pause` `/resume` `/rate` | 嵌入治理 |
| POST | `/v1/lineages/{id}/adopt` | 跨血统复用已有向量 |
| GET | `/health` | 探活（免鉴权，只返回最小字段） |

### `POST /v1/namespaces/sync`

```jsonc
// 请求
{ "repoId": "...", "chunkFp": "...", "scope": { "kind": "branch", "ref": "main" },
  "mode": "diff", "tag": "<embedding-model-tag>", "revision": 12,
  "upsert": [ { "hash": "...", "path": "...", "start": 1, "end": 40 } ],
  "remove": [ "<hash>" ] }
// 响应
{ "revision": 13, "namespace": "...", "unchanged": false,
  "missing": ["<hash>"], "chunks": 1200, "vectors": 1180, "coverage": 0.98 }
```

`revision` 冲突返回 `409`；`chunkFp` 不一致返回 `400`。

### `POST /v1/search`

```jsonc
// 请求
{ "namespace": "...", "query": "...", "k": 8, "tag": "<embedding-model-tag>" }
// 或多作用域
{ "namespaces": [ { "namespace": "...", "weight": 1.0 } ], "query": "...", "k": 8 }
// 响应
{ "hits": [ { "hash": "...", "path": "...", "start": 1, "end": 40,
              "score": 0.0, "rrf": 0.83, "namespace": "..." } ],
  "ms": { "embed": 20, "knn": 5 }, "coverage": 0.98 }
```

`score` 是余弦相似度，纯词法命中为 0；排序依据是 `rrf`。
`tag` 必须与同步时一致，换模型后旧向量不参与检索。

## dsh-memory-archive 使用的端点

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/v1/exp/extract` | 提交一段会话，服务端抽取候选经验 |
| POST | `/v1/exp/import` | 导入已确认的经验 |
| POST | `/v1/admin/exp/replay` | 重放历史抽取 |

未配置 LLM 或未启用抽取时，`/v1/exp/extract` 返回 `200` 且 `skipped: true`，
**不是错误**——插件应静默跳过，不重试、不报错。

## 错误约定

| 状态 | 含义 | 客户端处理 |
|---|---|---|
| 400 | 请求不合法（`error` 字段给出原因，如 `bad-scope`） | 修正后重发 |
| 401 | 缺 key 或 key 无效 | 提示用户配置 |
| 404 | namespace 不存在 | 重新 sync |
| 409 | revision 冲突 | 重新拉取 status 后重试 |
| 507 | 服务端存储达到上限 | 停止上传并提示 |

## 版本

协议随服务端 `server-v*` 演进。插件只依赖上表所列字段；服务端可以加字段，
不得删除或改变已有字段的含义。破坏性变更必须升主版本并在两侧同时标注。
