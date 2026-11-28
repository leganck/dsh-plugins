# docs 索引

本目录只放**仍然有效**的文档。已实施完的一次性文档、被取代的分析稿、过期截图都不留在这里
（需要时从 git 历史取回）。最后整理：近期。

## 现行（改动代码前先看）

| 文档 | 内容 | 状态 |
|---|---|---|
| [schema-v2.md](schema-v2.md) | storage-hub v2 表设计：14 表 + 2 个 FTS、STRICT/外键、重置重建策略 | **契约**，代码注释多处引用 |
| [plan-storage-hub.md](plan-storage-hub.md) | storage-hub 架构 v3（两类资产：代码索引 / 经验库） | 架构说明，已按此实现 |
| [architecture-storage-hub.svg](architecture-storage-hub.svg) | 上面的架构图 | — |
| [code-index-usage.md](code-index-usage.md) | code-index 使用指南：什么时候用、传什么、坏了怎么办 | 消费侧手册 |
| [design-server-fts.md](design-server-fts.md) | 服务端词法通道（FTS5 trigram + RRF 融合）为什么做、怎么分 | 已实施，`server.py` 注释引用 |

## 设计（已落地，看取舍理由用）

| 文档 | 内容 |
|---|---|
| [design/admin-console-ia.md](design/admin-console-ia.md) | 控制台信息架构：「进入标签页看不到终点」的成因与三层改法 |
| [design/admin-visual-hierarchy.md](design/admin-visual-hierarchy.md) | 视觉层级：「看不到重点」的量化诊断 + 五条设计规则（字体 4 档/灰不是信息色/数字成组/列数 ≤6） |
| [design/experience-pipeline.md](design/experience-pipeline.md) | 容器内 LLM 经验提纯 + 经验类型分类的计划与实现 |

## 评测（有数字的口径，改检索/抽取前先复跑）

| 文档 | 内容 |
|---|---|
| [eval/code-search.md](eval/code-search.md) | 代码检索正确率：Recall@K / MRR，向量 vs 混合 vs +rerank |
| [eval/experience-extraction.md](eval/experience-extraction.md) | 经验抽取量化评测：Garbage Rate / Recall / 失败与截断归因 |

## 截图

`screenshots/` 是**现行**控制台与部署的线上截图（1440 宽的 CDP 截屏）：

```text
admin-search.png     检索（独立 tab）
admin-stats.png      统计（页头三指标 + 结论条）
admin-memories.png   经验库（有真实数据）
admin-llm-card.png   模型页·经验抽取配置卡
```

## 空索引库

删/迁过仓库后旧库会留下 `chunks=0` 的空壳：`code_index_status path=…` 确认，再
`code_index path=… mode=full` 重建。历史上那份一次性扫描报告已归档，成因就在这一段。

## archive/

已实施或已并入新规划的历史计划，保留供追溯、不再维护，见 [archive/README.md](archive/README.md)。

- [design/storage-hub-internals.md](design/storage-hub-internals.md) —— 血统模型、快照作用域、冷启动复用、kNN 选型、性能坑
- [design/review-service-notes.md](design/review-service-notes.md) —— review-service 实测记录
- [design/repo-layout.md](design/repo-layout.md) —— 仓库为什么这么分
- [ops/local-pitfalls.md](ops/local-pitfalls.md) —— 本机环境的坑（安装/生效时机/构建缓存）
- [ops/distribution.md](ops/distribution.md) —— 镜像变体、GHCR 发布、三种安装方式
