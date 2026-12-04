import assert from 'node:assert/strict'
import test from 'node:test'
import { isInside, projectCanvasDir, sessionCanvasDir } from '../lib/location.js'
import { parseCanvas } from '../lib/parse.js'
import { filterRows, reduce } from '../lib/state.js'

const source = `
<Stack gap={16}>
  <State initial={{page: "清单", open: false}} />
  <Button onClick={["set", "page", "数据"]}>设备数据</Button>
  <When state="page" equals="清单">
    <Grid columns={4}><Text>清单</Text></Grid>
  </When>
  <Table headers={["设备", "状态"]} rows={[["SB1", <Pill tone="success">已激活</Pill>]]} />
</Stack>`

test('解析组件树、动作和表格里的组件', () => {
  const tree = parseCanvas(source)
  assert.equal(tree.type, 'Stack')
  assert.equal(tree.children[1].props.onClick[2], '数据')
  assert.equal(tree.children[3].props.rows[0][1].type, 'Pill')
})

test('拒绝函数和未知组件', () => {
  assert.throws(() => parseCanvas('<Button onClick={() => setPage("数据")}>数据</Button>'), /这里需要 \[|字面量|动作/)
  assert.throws(() => parseCanvas('<Modal>内容</Modal>'), /不支持组件/)
})

test('页面切换稿可以通过', () => {
  const source = `<Stack gap={16}>
    <State initial={{page: "list", open: false}} />
    <Button onClick={["set", "page", "detail"]}>Detail</Button>
    <When state="page" equals="list"><Grid columns={4}><Text>List</Text></Grid></When>
    <When state="open" equals={true}><Card id="dialog"><CardHeader>Dialog</CardHeader></Card></When>
  </Stack>`
  assert.equal(parseCanvas(source).type, 'Stack')
})

test('会话目录在用户主目录，项目目录只给共享', () => {
  const home = 'C:/Users/me'
  const dir = sessionCanvasDir('sess/1', home)
  assert.equal(dir.replace(/\\/g, '/'), 'C:/Users/me/.dsh/canvases/sess_1')
  assert.equal(isInside(dir, dir + '/a.canvas.jsx'), true)
  assert.equal(isInside(dir, 'C:/repo/a.canvas.jsx'), false)
  assert.equal(projectCanvasDir('C:/repo').replace(/\\/g, '/'), 'C:/repo/.dsh/canvases')
})

test('状态动作', () => {
  assert.equal(reduce({ page: '清单' }, ['set', 'page', '数据']).page, '数据')
  assert.equal(reduce({ open: false }, ['toggle', 'open']).open, true)
  assert.deepEqual(reduce({}, ['push', 'picked', 'SB1']).picked, ['SB1'])
  assert.deepEqual(filterRows([['SB1', '已激活']], { filters: [{ column: 1, state: 'status', match: 'equals' }] }, { status: '已激活' }).length, 1)
})
