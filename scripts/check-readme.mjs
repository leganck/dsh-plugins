#!/usr/bin/env node
/**
 * check-readme.mjs —— README 的结构与预算检查。
 *
 * 为什么需要它：README 一度承担了 README + 设计文档 + 变更日志 + 验证报告四种角色，
 * 越写越长、每个文件重复讲同一件事。这里把「一个文件对一个读者负责」变成机器可查的规则。
 *
 * 规则：
 *   1. 行数预算：根 README ≤130、服务 README ≤300、插件 README ≤170、INSTALL ≤320
 *   2. 插件 README 必须有六段：它解决什么 / 安装 / 配置 / 用法 / 排障 / 相关
 *   3. 安装细节不许写在插件 README（必须指向 INSTALL.md）
 *   4. 禁止历史内容：日期(20xx-xx-xx)、版本标题(## 0.14.0)、「历史口径」「已删除」「已完成」
 *   5. 禁止失效外链：不存在的组织 github.com/dsh-plugins/、占位地址 <git-host>
 *
 * 豁免：文件头带 `<!-- check-readme: skip -->` 的跳过。
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const BUDGET = [
  [/^README\.md$/, 130],
  [/^docs\/README\.md$/, 120],
  [/^server\/[^/]+\/README\.md$/, 300],
  [/^plugins\/[^/]+\/README\.md$/, 170],
  [/INSTALL\.md$/, 320],
  [/\.md$/, 400],
]

const PLUGIN_REQUIRED = ['它解决什么', '安装', '配置', '用法', '排障', '相关']

const FORBID = [
  [/\b20\d\d-\d\d-\d\d\b/, '日期：历史记录应进 CHANGELOG/VERIFICATION/docs'],
  [/^## \d+\.\d+\.\d+/m, '版本号标题：变更记录应进 CHANGELOG'],
  [/历史口径|已删除|已停止发布|P\d 已完成/, '历史内容：删掉或搬进 docs/archive'],
  [/github\.com\/dsh-plugins\//, '失效外链：这个组织不存在，用 github.com/leganck/dsh-plugins'],
  [/<git-host>/, '占位地址：公开仓应写真实 GitHub 地址'],
]

const files = execFileSync('git', ['ls-files', '*README.md', '*INSTALL.md'], { encoding: 'utf8' })
  .split('\n').filter(Boolean)

function budgetFor(f) {
  for (const [re, n] of BUDGET) if (re.test(f)) return n
  return null
}

const problems = []
for (const f of files) {
  const text = readFileSync(f, 'utf8')
  if (text.includes('check-readme: skip')) continue
  const isArchive = f.startsWith('docs/archive/')
  const lines = text.split('\n')
  const n = lines.length

  const budget = budgetFor(f)
  if (budget != null && n > budget) problems.push(`${f}: ${n} 行 > 预算 ${budget}`)

  const h2 = lines.filter((l) => /^## /.test(l)).map((l) => l.slice(3).trim())
  if (/^plugins\/[^/]+\/README\.md$/.test(f)) {
    for (const need of PLUGIN_REQUIRED) {
      if (!h2.some((h) => h === need)) problems.push(`${f}: 缺必需章节「${need}」（现有：${h2.join(' / ')}）`)
    }
    addInstallGuard(f, text)
  }

  for (const [re, why] of (isArchive ? [] : FORBID)) {
    const m = text.match(re)
    if (m) {
      const lineNo = text.slice(0, m.index).split('\n').length
      problems.push(`${f}:${lineNo} ${why}（命中：${m[0].slice(0, 40)}）`)
    }
  }
}

function addInstallGuard(f, text) {
  // 安装段里不该出现多行代码块（那是 INSTALL.md 的活）
  const m = text.match(/^## 安装\n([\s\S]*?)(?=\n## )/m)
  if (!m) return
  const body = m[1]
  if (!/INSTALL\.md/.test(body)) problems.push(`${f}: 安装段没有指向 INSTALL.md`)
  const fenceLines = (body.match(/^```/gm) || []).length
  if (fenceLines > 4) problems.push(`${f}: 安装段代码块过多（${fenceLines / 2} 个），细节搬进 INSTALL.md`)
}

if (problems.length === 0) {
  console.log(`✅ README 检查通过（${files.length} 个文件）`)
  process.exit(0)
}
console.log(`❌ README 问题 ${problems.length} 处：`)
for (const p of problems) console.log('   ' + p)
process.exit(1)
