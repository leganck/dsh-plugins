# code-index 使用指南

索引在跑、但没人查，多半是这三件事：**仓库没建库**、**没显式传 `path`**、**不知道该在什么时候用**。
实现细节看 [plugins/dsh-code-index/README.md](../plugins/dsh-code-index/README.md)。下面的路径都是例子，换成你自己的仓库根。

## 1. 先建库

| 要做的事 | 命令 |
|---|---|
| 看某个目录下哪些仓建了索引 | `node scripts/preindex-common-repos.mjs --root D:/Code/your-projects` |
| 建库 / 增量刷新 | `code_index path=D:/Code/your-projects/your-repo` |
| 看覆盖与新鲜度 | `code_index_status path=D:/Code/your-projects/your-repo` |

没建库时 `code_search` / `code_map` / `code_graph` 都会返回「该目录还没有索引」——不是工具坏了，是没库。
索引库落在 `~/.dsh/code-index/<仓库名>-<路径哈希>/index.db`，按仓库隔离，不进 git。

常用仓没有内置清单。需要时用环境变量 `PREINDEX_COMMON=repo-a,repo-b`，再加 `--common`。

## 2. 什么时候用哪个工具

| 你在做什么 | 用哪个工具 | 参数示例 |
|---|---|---|
| 实现在哪个文件 / 哪个类 | `code_search` | `path=D:/Code/your-projects/your-repo` `query="bill list mapper"` |
| 谁调用了这个方法 | `code_search` + `expand`，或 `code_graph` | `expand=callers`；或 `code_graph symbol=billList direction=in` |
| 改这里会波及哪里 | `code_graph`，或 `code_search expand=impact` | `direction=in type=calls hops=2` |
| 跨仓：A 调了 B 的哪个接口 | 两个仓各查一次 | 仓 A 拿到类名，再用这个名字查仓 B |
| DAO 方法对应哪条 SQL | `code_search expand=mapper` | `query="BillMapper billList"` |
| 同目录还有哪儿这么写 | `code_search current_file=` | `current_file=src/.../BillService.java` |
| 不知道代码在哪 | `code_map` | `path=... depth=2` |
| 查确切字符串（错误码、日志原文） | 不用索引 | 用 grep，比索引准 |

一句话：**问「在哪 / 什么关系」用 `code_search`；问「谁连着我」用 `code_graph`；问「目录长什么样」用 `code_map`；问「这串字在哪」用 grep。**

## 3. `path` 必须是仓库根

工具允许访问的根是工作区根加上会话的当前目录。会话目录经常不是 git 仓库。
不传 `path` 时，检索会落在当前目录上，命中一堆无关文件，还会顺手建出一个空库。

1. `path` 必须是仓库根的绝对路径：有 `.git` 目录，或 git worktree 的 `.git` 文件。
2. 父目录、子目录都不算。
3. 建过一次库后会记住；换会话仍建议显式传，因为默认值取决于当前目录。

| 写法 | 结果 |
|---|---|
| `path=D:/Code/your-projects/your-repo` | 仓库根，正常 |
| `path=D:/Code/your-projects` | 父目录，拒绝 |
| `path=D:/Code/your-projects/your-repo/src` | 子目录，拒绝 |
| 不传 `path` | 不报错，但查的是当前目录，可能建空库 |

## 4. `expand` 四档

`expand` 在 `code_search` 命中之后，按代码自己的边（imports / calls / overrides / mapper / 表）做一跳扩展。

| `expand` | 回答什么 |
|---|---|
| `callers` | 谁在调我 |
| `callees` | 我在调谁 |
| `mapper` | MyBatis 方法对应哪条 SQL、哪张表 |
| `impact` | 上下游和表引用一起摊开 |

每类边最多 5 条、总量最多 20 条、只走 1 跳。没有关联就不出这块。
`code_graph` 是同一套图的纯查询，适合已经有符号名的时候：

```text
code_graph path=D:/Code/your-projects/your-repo symbol=billList direction=in type=calls hops=2 limit=20
```

`direction`：`in` 是谁指向我，`out` 是我指向谁，`both` 是默认。

## 5. 常见失败

| 症状 | 原因 | 处置 |
|---|---|---|
| 「该目录还没有索引」 | 没建过库 | `code_index path=<仓库根>` |
| 「路径不在当前工作空间内」 | 没传 `path`，或传了父目录 / 子目录 | 改传仓库根绝对路径 |
| 脚本说已建库，检索却是空的 | 库在，但 `chunks=0` | `code_index_status` 确认后 `code_index path=… mode=full` |
| 命中一堆同名类 | 跨仓同名，边是按名字匹配的 | `path` 锁到一个仓；低置信度只当线索 |
| 纯中文 query 召回差 | 语义向量对中文标识符弱 | 中英混合，或先用 grep / `code_map` 拿到真实标识符 |
| 只有关键词命中 | 远端向量没通 | 不影响用；只要关键词就 `mode=fts` |

远端向量的地址、鉴权和错误码见 [index-protocol.md](index-protocol.md)。留空则只用本地全文检索。
