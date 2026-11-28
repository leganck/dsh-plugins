// 扫全部 git blob 内容（历史里的每一个版本），确认没有敏感字面量残留
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const list = execFileSync('git', ['cat-file', '--batch-check', '--batch-all-objects'], { maxBuffer: 256 * 1024 * 1024 })
  .toString('utf8')
  .split('\n')
  .map((l) => l.split(' '))
  .filter((parts) => parts[1] === 'blob')
  .map((parts) => parts[0])

const patterns = [
  [/192\.168\.(?:10\.10|50\.112|1\.10)/g, '内网 IP'],
  [new RegExp(['laili' + 'qiang'], 'g'), '个人姓名'],
  [new RegExp(['mqtja' + 'vnz'], 'g'), '本机用户名'],
  [/(?:dsh-embed|magpie|mon|git)\.taek\.site/g, '内部域名'],
  [/C:[\\/]+Users[\\/]+[A-Za-z][A-Za-z0-9._-]*/g, '本机用户路径'],
  [/\b(?:CHGJ|SPLAT)-\d{3,}\b/g, '工单号'],
  [new RegExp(['sk-xxgba' + '-' + 'rkelzn380287'], 'g'), '真实密钥'],
  [/[A-Za-z0-9._%+-]+@outlook\.com/gi, '真实邮箱'],
]

let hits = 0
const found = new Map()
const CHUNK = 800
for (let i = 0; i < list.length; i += CHUNK) {
  const slice = list.slice(i, i + CHUNK)
  const out = execFileSync('git', ['cat-file', '--batch'], {
    input: slice.join('\n'),
    maxBuffer: 512 * 1024 * 1024,
  }).toString('latin1')
  for (const [re, label] of patterns) {
    const m = out.match(re)
    if (m) {
      hits += m.length
      found.set(label, (found.get(label) ?? 0) + m.length)
    }
  }
}

// ── 身份检查：提交/标签的作者与提交者不能是真名真邮箱 ──
const ALLOWED_IDENT = /^dsh-plugins <dev@example\.com>$/
const idents = new Set()
for (const line of execFileSync('git', ['log', '--all', '--format=%an <%ae>|%cn <%ce>'], { encoding: 'utf8' })
  .split('\n').filter(Boolean)) {
  for (const part of line.split('|')) idents.add(part.trim())
}
for (const line of execFileSync('git', ['for-each-ref', '--format=%(taggername) %(taggeremail)', 'refs/tags'],
  { encoding: 'utf8' }).split('\n').filter(Boolean)) {
  idents.add(line.trim())
}
const badIdents = [...idents].filter((x) => x && x !== '<>' && !ALLOWED_IDENT.test(x))
if (badIdents.length) {
  console.log('  ❌ 提交/标签身份仍非通用值：')
  for (const x of badIdents.slice(0, 8)) console.log('     ', x)
  hits += badIdents.length
  found.set('提交身份', badIdents.length)
}

console.log(`扫描 blob ${list.length} 个`)
if (hits === 0) {
  console.log('✅ 历史里没有残留')
} else {
  for (const [label, n] of found) console.log(`  ❌ ${label}: ${n} 处`)
  process.exit(1)
}
