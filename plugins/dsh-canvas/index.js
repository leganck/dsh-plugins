import { copyFile, readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseCanvas } from './lib/parse.js'
import { isInside, projectCanvasDir, sessionCanvasDir } from './lib/location.js'

const SKILL_URL = new URL('./assets/dsh-canvas.md', import.meta.url)
const sessions = new Map()
const latest = { sessionId: '', path: '', revision: 0, error: '' }

export const inject = ['tools', 'skills', 'webServer']
export const name = 'dsh-canvas'

export function apply(ctx) {
  ctx.skills.registerProvider(() => ({
    name: 'dsh-canvas',
    list: () => Promise.resolve([{
      name: 'dsh-canvas',
      description: '把需要反复查看的界面稿写成受限制的 .canvas.jsx。支持组件布局、按钮切换页面和弹窗，不执行任意代码。',
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'dsh-canvas',
      source: 'bundled',
      rank: 600,
      locator: SKILL_URL,
    }]),
    async get() {
      return {
        name: 'dsh-canvas',
        description: '把需要反复查看的界面稿写成受限制的 .canvas.jsx。',
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'dsh-canvas',
        source: 'bundled',
        content: await readFile(SKILL_URL, 'utf8'),
      }
    },
  }))

  const tools = []
  const register = definition => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') tools.push(dispose)
  }
  register(tool('canvas_check', '校验 .canvas.jsx，不打开页面。', checkTool))
  register(tool('canvas_open', '校验 .canvas.jsx，收进当前会话的用户目录并在右侧打开。不写进项目仓库。', openTool))
  register(tool('canvas_share', '用户要求共享时，把画布复制到项目目录 .dsh/canvases。', shareTool))
  ctx.effect(() => () => { for (const dispose of tools.splice(0)) dispose() }, 'dsh-canvas: tools')
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/plugins/dsh-canvas/api', handler }), 'dsh-canvas: api')
}

function tool(name, description, execute) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: String(value?.summary ?? '') }] },
    execute,
  }
}

async function checkTool(args) {
  const checked = await readCanvas(args?.path)
  return { summary: checked.error ? `错误：${checked.error}` : `通过：${checked.path}` }
}

async function openTool(args, exec) {
  const session = sessionFrom(exec)
  const row = bucket(session)
  const checked = await readCanvas(args?.path)
  if (checked.error) return { summary: `错误：${checked.error}` }
  const stored = await adopt(session, checked.path)
  const opened = stored === checked.path ? checked : await readCanvas(stored)
  const previous = row.items.get(opened.path)
  const item = {
    path: opened.path,
    title: titleOf(opened.tree, opened.path),
    tree: opened.tree,
    error: opened.error,
    shared: isInside(projectCanvasDir(session.cwd), opened.path),
    revision: (previous?.revision ?? 0) + 1,
  }
  row.items.set(opened.path, item)
  row.active = opened.path
  row.revision += 1
  latest.sessionId = session.id
  latest.path = opened.path
  latest.error = opened.error
  latest.revision += 1
  return { summary: opened.error ? `错误：${opened.error}` : `已放入当前会话目录并在右侧打开：${opened.path}。当前会话有 ${row.items.size} 份设计稿。` }
}

async function shareTool(args, exec) {
  const session = sessionFrom(exec)
  const row = bucket(session)
  if (!row.cwd) return { summary: '错误：当前会话没有项目目录，不能共享。' }
  const source = resolve(String(args?.path ?? row.active ?? ''))
  if (!source || !(await canSelect(row, source))) return { summary: '错误：这份画布不在当前会话里。' }
  const dir = projectCanvasDir(row.cwd)
  await mkdir(dir, { recursive: true })
  const target = join(dir, basename(source))
  if (resolve(target) !== resolve(source)) await copyFile(source, target)
  const checked = await readCanvas(target)
  row.items.set(target, { path: target, title: titleOf(checked.tree, target), tree: checked.tree, error: checked.error, shared: true, revision: (row.items.get(target)?.revision ?? 0) + 1 })
  return { summary: checked.error ? `错误：${checked.error}` : `已共享到项目目录：${target}` }
}

async function adopt(session, sourcePath) {
  const sessionDir = sessionCanvasDir(session.id)
  const projectDir = projectCanvasDir(session.cwd)
  if (isInside(sessionDir, sourcePath) || isInside(projectDir, sourcePath)) return sourcePath
  await mkdir(sessionDir, { recursive: true })
  const target = resolve(sessionDir, basename(sourcePath))
  await copyFile(sourcePath, target)
  return target
}

async function readCanvas(input) {
  const path = resolve(String(input ?? ''))
  try {
    const source = await readFile(path, 'utf8')
    return { path, tree: parseCanvas(source), error: '' }
  } catch (error) {
    return { path, tree: null, error: error.message }
  }
}

async function handler(req, res) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/plugins/dsh-canvas/api/active') {
    json(res, 200, latest)
    return
  }
  if (url.pathname === '/plugins/dsh-canvas/api/session' && req.method === 'GET') {
    json(res, 200, await sessionView(url.searchParams.get('id') ?? ''))
    return
  }
  if (url.pathname === '/plugins/dsh-canvas/api/session' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req))
    const row = sessions.get(String(body.id ?? ''))
    const path = resolve(String(body.path ?? ''))
    if (!row || !(await canSelect(row, path))) {
      json(res, 404, { error: 'not-found' })
      return
    }
    if (!row.items.get(path)?.tree && !row.items.get(path)?.error) {
      const checked = await readCanvas(path)
      row.items.set(path, { path, title: titleOf(checked.tree, path), tree: checked.tree, error: checked.error, revision: 1 })
    }
    row.active = path
    json(res, 200, await sessionView(row.id))
    return
  }
  if (url.pathname === '/plugins/dsh-canvas/api/state' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req))
    const row = sessions.get(String(body.id ?? latest.sessionId))
    const target = (row?.active || '').replace(/\.canvas\.jsx$/, '.canvas.json')
    if (!target) {
      json(res, 404, { error: 'not-found' })
      return
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, JSON.stringify(body.state ?? {}, null, 2))
    json(res, 200, { ok: true })
    return
  }
  json(res, 404, { error: 'not-found' })
}

function sessionFrom(exec) {
  const session = exec?.agent?.session ?? exec?.session ?? {}
  return {
    id: String(session.id ?? session.sessionId ?? exec?.agent?.sessionId ?? ''),
    cwd: String(session.cwd ?? session.header?.cwd ?? exec?.cwd ?? ''),
  }
}

function bucket(session) {
  const id = session.id || 'current'
  let row = sessions.get(id)
  if (!row) {
    row = { id, cwd: session.cwd, revision: 0, active: '', items: new Map() }
    sessions.set(id, row)
  }
  if (session.cwd) row.cwd = session.cwd
  return row
}

async function canSelect(row, path) {
  if (row.items.has(path)) return true
  return isInside(sessionCanvasDir(row.id), path) || isInside(projectCanvasDir(row.cwd), path)
}

async function sessionView(id) {
  const row = sessions.get(id) ?? (id === '' ? sessions.get(latest.sessionId) : undefined)
  for (const draft of await listedDrafts(row)) {
    const existing = row?.items.get(draft.path)
    if (!existing) row?.items.set(draft.path, { path: draft.path, title: titleOf(null, draft.path), tree: null, error: '', shared: draft.shared, revision: 0 })
    else existing.shared = draft.shared
  }
  const items = row ? [...row.items.values()] : []
  const active = items.find(item => item.path === row?.active) ?? items[0] ?? null
  return {
    sessionId: row?.id ?? id,
    revision: row?.revision ?? 0,
    active: active?.path ?? '',
    itemRevision: active?.revision ?? 0,
    error: active?.error ?? '',
    tree: active?.tree ?? null,
    items: items.map(item => ({ path: item.path, title: item.title, error: item.error, shared: Boolean(item.shared) })),
  }
}

async function listedDrafts(row) {
  if (!row) return []
  const roots = [
    { dir: sessionCanvasDir(row.id), shared: false },
    { dir: projectCanvasDir(row.cwd), shared: true },
  ]
  const found = []
  for (const root of roots) {
    if (!root.dir || found.length >= 40) continue
    let entries = []
    try { entries = await readdir(root.dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.canvas.jsx') || found.length >= 40) continue
      found.push({ path: resolve(root.dir, entry.name), shared: root.shared })
    }
  }
  return found
}

function titleOf(tree, filePath) {
  const heading = findNode(tree, 'H1')
  const text = plainText(heading).replace(/\s+/g, ' ').trim()
  return text || basename(filePath).replace(/\.canvas\.jsx$/, '')
}

function findNode(node, type) {
  if (!node || node.type === 'text') return null
  if (node.type === type) return node
  for (const child of node.children ?? []) {
    const found = findNode(child, type)
    if (found) return found
  }
  return null
}

function plainText(node) {
  if (!node) return ''
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(plainText).join('')
}

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8') || '{}'))
    req.on('error', reject)
  })
}
