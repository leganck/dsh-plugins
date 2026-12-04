# dsh-canvas

独立、需要反复查看的界面稿写成 `.canvas.jsx`。不要用它写普通说明。

## 写法

根节点只能有一个。只能使用这些组件：`Stack`、`Row`、`Grid`、`H1`、`H2`、`H3`、`Text`、`Card`、`CardHeader`、`CardBody`、`Divider`、`Table`、`Button`、`Select`、`TextInput`、`DateInput`、`Dialog`、`Checkbox`、`Toggle`、`Pill`、`Callout`、`When`、`State`。

`State` 提供初始值。按钮和输入框的动作只能是 `set`、`toggle`、`push`、`pop`、`reset`，不能写函数。

```jsx
<Stack gap={16}>
  <State initial={{page: "清单", open: false}} />
  <Button onClick={["set", "page", "数据"]}>设备数据</Button>
  <When state="page" equals="清单"><Text>设备清单</Text></When>
  <When state="open" equals={true}><Card><CardHeader>批量划拨</CardHeader></Card></When>
</Stack>
```

页面切换和弹窗都用 `When`。弹窗内容放进 `Dialog`，它盖在画布上层，不挤在正文里。日期用 `DateInput`，不要用文本框假装日期。`Grid` 的 `columns` 可以是数字或列宽字符串。`style` 只允许 `marginTop`、`width`、`minHeight`、`flex`。

`Table` 用 `filters={[{column: 1, state: "status", match: "equals"}]}` 按状态筛选，用 `sortState="sort"` 读取当前排序。给需要记住的键加 `persist={["status"]}`。

## 工具

先写文件，再调用 `canvas_check`。需要打开时调用 `canvas_open`。插件会把稿子收进用户目录的当前会话文件夹 `~/.dsh/canvases/<会话 id>/`，不要写进项目仓库。只有用户明确要求共享时才调用 `canvas_share`，那一份才会复制到项目的 `.dsh/canvases/`。画板出现在右侧栏；同一会话的设计稿列在里面，点开后查看。用户引用了某个 `id` 时，只改对应组件。
