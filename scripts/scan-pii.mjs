#!/usr/bin/env node
/**
 * scan-pii.mjs —— 扫仓库里不该公开的「个人信息 / 内网地址 / 业务材料指纹」。
 *
 * 为什么不用 gitleaks：它只认密钥。内网 IP、本机用户路径、工单号、内部域名、客户名
 * 它一概不报，而这些恰恰是本仓库最常带出去的东西（文档里粘命令、评测材料是真实会话）。
 *
 * 用法：
 *   node scripts/scan-pii.mjs            # 扫所有 git 跟踪文件
 *   node scripts/scan-pii.mjs --staged   # 只扫暂存区（pre-commit 用）
 *   node scripts/scan-pii.mjs --json     # 机器可读
 *
 * 豁免写在 .piiignore（JSON）：
 *   { "paths": ["docs/example.md"], "patterns": ["192\\.168\\.x\\.x"], "notes": {...} }
 * 路径豁免请写理由——它会被当成"我知道这里有问题但接受"。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
const argv = new Set(process.argv.slice(2))
const stagedOnly = argv.has('--staged')
const asJson = argv.has('--json')

/** 占位符/示例域名/本机回环：这些是脱敏后的正确形态，不算命中。 */
const ALLOW = {
  domains: new Set(['example.com', 'example.org', 'example.net', 'corp.com', 'corp.example', 'x.com', 'y.com',
    'bar.com', 'x.test', 'test', 'localhost', 'invalid']),
  users: new Set(['<user>', 'you', 'public', 'default', 'username', 'user']),
  ips: [/^192\.168\.x\.x$/, /^10\.x\.x\.x$/, /^192\.0\.2\./, /^198\.51\.100\./, /^203\.0\.113\./, /^127\.0\.0\.1$/, /^0\.0\.0\.0$/],
  secrets: new Set(['sk-local-fake-3456', 'sk-test', 'sk-xxx', 'changeme', 'password', 'test', 'x', 'admin', '***', 'fake-api-key', 'fake-admin-pw']),
}

const RULES = [
  {
    id: 'private-ip',
    label: '内网 IP',
    re: /\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.(?:\d{1,3})\.(?:\d{1,3})(?:\.\d{1,3})?\b/g,
    keep: (m, _g, line, index) => {
      // 版本号里也会出现 10.3.5.147 这种四段数字（nvidia-curand-cu12==10.3.5.147），不算 IP
      const before = String(line).slice(Math.max(0, index - 2), index)
      if (before.includes('==') || before.endsWith('=')) return false
      return !ALLOW.ips.some((re) => re.test(m))
    },
    why: '内网拓扑不对外；换成 <nas-ip> 或用 CI secret/vars',
  },
  {
    id: 'user-path',
    label: '本机用户路径',
    re: /[A-Za-z]:[\\/]+Users[\\/]+([A-Za-z0-9._-]+)/g,
    keep: (m, g) => !ALLOW.users.has(String(g).toLowerCase()),
    why: '暴露本机账号名；换成 <user>',
  },
  {
    id: 'email',
    label: '真实邮箱',
    re: /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
    keep: (m, g) => ![...ALLOW.domains].some((d) => String(g).toLowerCase() === d || String(g).toLowerCase().endsWith(`.${d}`)),
    why: '换成 @example.com',
  },
  {
    id: 'internal-host',
    label: '内部域名',
    re: /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:taek\.site|fnos\.net)\b/g,
    why: '换成 <host>；脚本里改用环境变量',
  },
  {
    id: 'secret',
    label: '形似密钥',
    re: /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|oc_sk_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16})\b/g,
    keep: (m) => !ALLOW.secrets.has(m),
    why: '密钥类一律不进仓库（测试也用假值）',
  },
  {
    id: 'secret-assign',
    label: '硬编码口令',
    re: /(?:password|passwd|passphrase|api[_-]?key|secret|token)\s*[:=]\s*['"]([^'"]{6,})['"]/gi,
    keep: (m, g) => {
      const v = String(g).toLowerCase()
      if (v.includes('$')) return false
      return !ALLOW.secrets.has(v) && !/^(good|bad|fake|super|test|dummy)[-_]?/.test(v)
    },
    why: '口令走环境变量/凭据库',
  },
  {
    id: 'personal-name',
    label: '个人姓名/账号',
    // 名字用拼接构造：规则文件自身不命中，也不会被批量替换污染
    re: new RegExp('\\b(?:' + ['legan' + 'ck', 'laili' + 'qiang', 'an' + 'cong'].join('|') + ')\\b|安聪', 'g'),
    // 公开仓库自己的 GitHub 地址不是泄露：索引的 source.url 必须是这个 canonical URL
    keep: (_hit, _g, line) => !/(?:raw\.githubusercontent|github)\.com\/leganck\/dsh-plugins/.test(String(line)),
    why: '换成 dsh-plugins contributors / <user>',
  },
  {
    id: 'ticket',
    label: '工单/内部单号',
    re: /\b(?:CHGJ|SPLAT|SRE|DEVOPS)-\d{3,}\b/g,
    why: '内部单号会暴露客户与流程；示例用 DEMO-123',
  },
]

// ---------- 文件列表 ----------
let files
if (stagedOnly) {
  files = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter(Boolean)
} else {
  files = execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').map((s) => s.trim()).filter(Boolean)
}

// ---------- 豁免 ----------
let ignore = { paths: [], patterns: [] }
const ignoreFile = path.join(ROOT, '.piiignore')
if (fs.existsSync(ignoreFile)) {
  try {
    ignore = { ...ignore, ...JSON.parse(fs.readFileSync(ignoreFile, 'utf8')) }
  } catch (error) {
    console.error(`.piiignore 解析失败：${error.message}`)
    process.exit(2)
  }
}
const extraAllow = (ignore.patterns || []).map((p) => new RegExp(p))

const BINARY = /\.(png|jpg|jpeg|gif|webp|ico|pdf|zip|tgz|gz|woff2?|ttf|onnx|sqlite|db)$/i
const findings = []

for (const rel of files) {
  if (BINARY.test(rel)) continue
  if ((ignore.paths || []).includes(rel)) continue
  const abs = path.join(ROOT, rel)
  let text
  try {
    const stat = fs.statSync(abs)
    if (stat.size > 4 * 1024 * 1024) continue
    text = fs.readFileSync(abs, 'utf8')
  } catch {
    continue
  }
  if (text.includes('\u0000')) continue
  const lines = text.split(/\r?\n/)
  for (const rule of RULES) {
    lines.forEach((line, index) => {
      rule.re.lastIndex = 0
      let m
      while ((m = rule.re.exec(line)) !== null) {
        const hit = m[0]
        if (rule.keep && !rule.keep(hit, m[1], line, m.index)) break
        if (extraAllow.some((re) => re.test(hit))) break
        findings.push({ rule: rule.id, label: rule.label, file: rel, line: index + 1, match: hit, why: rule.why })
        break
      }
    })
  }
}

// ---------- 输出 ----------
const byRule = new Map()
for (const f of findings) {
  const list = byRule.get(f.rule) ?? []
  list.push(f)
  byRule.set(f.rule, list)
}

if (asJson) {
  console.log(JSON.stringify({ total: findings.length, files: files.length, findings }, null, 2))
} else {
  console.log(`扫描 ${files.length} 个文件${stagedOnly ? '（暂存区）' : ''}：命中 ${findings.length} 处\n`)
  for (const [rule, list] of byRule) {
    const filesHit = new Set(list.map((f) => f.file)).size
    console.log(`── ${list[0].label}（${rule}）${list.length} 处 / ${filesHit} 文件 —— ${list[0].why}`)
    for (const f of list.slice(0, 10)) console.log(`   ${f.file}:${f.line}  ${f.match}`)
    if (list.length > 10) console.log(`   …另有 ${list.length - 10} 处`)
    console.log()
  }
  if (findings.length === 0) console.log('✅ 没有发现需要处理的内容')
}

process.exit(findings.length === 0 ? 0 : 1)
