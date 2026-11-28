# docs 索引

本仓库是插件集合。服务端（storage-hub、review-service）的设计、表结构、评测与部署文档
在服务端仓库，不在这里。

## 协议

| 文档 | 内容 |
|---|---|
| [index-protocol.md](index-protocol.md) | 插件与自托管索引服务之间的 HTTP 契约：端点、鉴权、错误码 |

## 使用

| 文档 | 内容 |
|---|---|
| [code-index-usage.md](code-index-usage.md) | code-index 使用指南：什么时候用、传什么、坏了怎么办 |
| [ops/local-pitfalls.md](ops/local-pitfalls.md) | 安装与环境的坑：生效时机、构建缓存、版本号 |

## 评测

| 文档 | 内容 |
|---|---|
| [eval/code-search.md](eval/code-search.md) | 代码检索正确率：Recall@K / MRR，向量 vs 混合 vs +rerank |

## archive/

已实施的历史计划，保留供追溯、不再维护，见 [archive/README.md](archive/README.md)。
