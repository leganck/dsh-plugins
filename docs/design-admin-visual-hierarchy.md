# 控制台视觉层级重构：「看不到重点」的量化诊断与设计

> 用户反馈：**看不到重点，很多元素信息都放到一起了**。
> 这句感受是可以量化的：不是「信息多」，而是**信息等权**。下面是 CDP 实测数据、五条设计规则、
> 改前改后对照（真实渲染截图），以及落到 `ADMIN_HTML` 的实施映射。

对照产物：
- 改前：[admin-scopes-before-1440.png](mockups/admin-scopes-before-1440.png)
- 改后（原型）：[admin-scopes-after-1440.png](mockups/admin-scopes-after-1440.png)
- 原型源码：[mockups/admin-scopes-new.html](mockups/admin-scopes-new.html)（可直接改数据看效果）

---

## 1. 量化诊断（Edge CDP 实测，1440×900）

### 代码索引 tab

| 指标 | 实测 | 含义 |
|---|---|---|
| 可见元素 | 275 | — |
| 可交互元素 | **45** | 一屏 45 个可点，注意力被摊平 |
| 文本叶子 | 142 | — |
| 字号分布 | **12.5px 占 83 个（58%）**，其余 11 / 11.5 / 12 / 13 | 几乎全部同字号 → **没有层级** |
| 文本颜色 | 7 种，其中 **faint 45 + muted 28 = 73 个（51%）** | 一半文字是灰的 → 重点被灰淹没 |
| 表格列数 | **12 列** | 每行 6 个数字 + 2 个文字按钮并列 |

### 经验库 tab

| 指标 | 实测 | 含义 |
|---|---|---|
| 文本叶子 | 44，其中 faint 17（**39%**） | 同上 |
| 大数字 | **7 个 18–19px 并列**（待裁决 0 / 待退役 0 / 待补向量 0 / 命中 0 / 采纳率 — / 条目总数 0 / 待退役 0） | 7 个同级焦点 = 没有焦点 |
| 空态占位 | **20 个** faint/empty 框 | 空页面还在制造视觉噪声 |
| 卡片 | 6 张等权重堆叠 | 没有主次 |

**一句话结论**：同一字号（12.5px）+ 一半灰色 + 12 列平铺 + 7 个同级大数字 + 6 张等权卡片 ——
眼睛找不到落点，所以"看不到重点"。

---

## 2. 五条设计规则

| 规则 | 具体约束 | 解决的问题 |
|---|---|---|
| **R1 一屏一个焦点** | 每 tab：≤1 个页面标题、≤3 个指标、≤1 个主按钮；其余进侧栏 / 折叠 / `⋯` 菜单 | 45 个可交互元素摊平注意力 |
| **R2 字号只留 4 档** | 11.5（单位/时间）· 13（正文）· 20（页面标题）· 24（指标）；**禁用 12.5 这种半档** | 58% 文本同字号 |
| **R3 灰不是信息色** | faint 只用于单位/时间/分隔；**总数、状态、结论等"唯一信息"必须用正文色** | 51% 文本发灰 |
| **R4 数字要成组** | 同类数字只允许两种形态：3 个指标卡，或表格一列；**不允许 7 个同权大数字** | 经验库 tab 7 个并列数字 |
| **R5 表格列 ≤6** | 其余信息进行详情抽屉（namespace / 指纹 / 占用 / 块均向量） | 12 列平铺 |

外加两条信息架构约束（上一份 [design-admin-console-ia.md](design-admin-console-ia.md) 已详述）：
列表有 sticky 收尾底栏；每页有且只有一个终点区块。

---

## 3. 改前 → 改后（同一份真实数据渲染）

| 项 | 改前 | 改后 |
|---|---|---|
| 表格列 | 12（仓库/类型/引用/块·文件/向量/块均向量/覆盖率/占用/最近同步/命名空间/操作 + 勾选） | **6**（仓库 / 类型·引用 / 覆盖 / 块数 / 最近同步 / 操作） |
| 覆盖信息 | 块·文件、向量、块均向量、覆盖率 4 列各说一半 | **一条进度条 + 100%**，明细进 hover/抽屉 |
| 仓库标识 | 分组行写「仓库名 + repoId + 1 条 · 33,658 块」，数据行再写一遍 repoId | 仓库列两行：**名称 + id**，无重复 |
| 顶级工具 | 检索测试 / 重复血统 / 危险操作 全部堆在页面顶部，占 3 屏高 | 移到**右侧栏**，默认折叠，只留一句说明 + 一个入口 |
| 页头 | 无（第一眼是"检索测试"表单） | **标题 + 一句话目标 + 3 个指标 + 1 个主按钮** |
| 状态结论 | 需要逐行读表才知道有没有缺口 | **一句话结论条**：✅ 已同步完成 · 46,490 块 · 覆盖率 100% · 无待补嵌 |
| 列表收尾 | 左下角 11.5px 灰字 `1–6 / 6`，翻页在卡外 | **sticky 收尾条**：显示 1–6 / 共 6 条 · — 已到底 — · 每页 50 · 1/1 |
| 顶栏元素 | 11 个（ready/model/CUDA/鉴权/更新时间/刷新/暂停/恢复/退出…） | **5 个**（健康 · 模型 · 更新时间 · 刷新 · ⋯） |
| 行操作 | 「用于检索」「删除」两个文字按钮 | 图标 `⌕` + `⋯`（删除进菜单，减少误触） |

---

## 4. 实施映射（都在 `server.py` 的 `ADMIN_HTML`，L305–L3396）

### CSS（新增/替换）

```css
/* 页头三件套 */
.tabhead{display:flex;align-items:flex-end;gap:16px;margin-bottom:14px}
.tabhead h1{margin:0;font-size:20px;font-weight:650}
.kpis{display:flex;gap:34px;border-left:1px solid var(--line);padding-left:22px}
.kpi b{display:block;font-size:24px;font-weight:650;line-height:1.2}
.kpi span{font-size:11.5px;color:var(--unit)}          /* 单位用 faint，数字不用 */

/* 一句话结论 */
.verdict{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:10px;
  background:var(--ok-bg);color:#054f31;font-size:12.5px}

/* 长表卡内滚动（同时修掉 thead sticky 失效） */
.sheet{max-height:calc(100vh - 340px);overflow:auto}
thead th{position:sticky;top:0;z-index:2}

/* 列表收尾（sticky 底栏） */
.listfoot{position:sticky;bottom:0;display:flex;align-items:center;gap:10px;
  padding:10px 16px;background:var(--card);border-top:1px solid var(--line)}

/* 侧栏工具 */
.grid{display:grid;grid-template-columns:1fr 296px;gap:14px;align-items:start}
@media (max-width:1180px){.grid{grid-template-columns:1fr}}
```

### 结构改动（tab-scopes）

1. 顶部插入 `.tabhead`（标题/指标/主按钮）与 `.verdict`（状态结论，由 `/health` + `/v1/scopes` 汇出）
2. 把「检索测试」「重复血统」「危险操作」三张卡移入 `<aside class="aside">`，默认折叠
3. 表格列裁剪到 6 列；`renderScopes()`（L1654）里把「块/文件 + 向量 + 块均向量 + 覆盖率」合并成一个「覆盖」单元格
4. 分页器从卡外 `.scope-pager` 移进卡内 `.listfoot`，并加「— 已到底 —」/「还有 N 条」
5. 经验库 tab 同构：`renderMemStats()` 的 7 个大数字收敛为 **3 个指标**（待裁决 / 已召回 / 已采纳），其余进 `统计` tab

### 风险与守卫

- 纯前端改动，无接口/数据结构变更；`scripts/check-admin-html.py` 校验内联脚本可解析；
- 截图回归：`docs/mockups/` 留了改前基线，改完用同样 1440×900 再截一张对照；
- 可回滚：`git revert` 单个提交。

---

## 5. 验收标准（可量化，用 CDP 直接量）

| 指标 | 现状 | 门槛 |
|---|---|---|
| 每 tab 指标数 | 经验 7 个 | **≤3** |
| 每 tab 主按钮数 | 代码索引 2 个（检索/删除所选） | **≤1** |
| 字号档位 | 5 档（含 12.5 半档） | **4 档**（11.5 / 13 / 20 / 24） |
| 灰字占比 | 51% | **≤35%** |
| 表格列数 | 12 | **≤6** |
| 空态占位框 | 20 | **≤5** |
| 首屏可读结论 | 无 | **有且只有一句**状态结论 |
| 列表终点 | 11.5px 灰字 | **sticky 收尾条 + 已到底标记** |
