import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  BUSY_HOLD_MS,
  COALESCE_MS,
  DELIVER_RETRY_MS,
  IDLE_POLL_MS,
  POLL_MS,
  buildShellArgv,
  readShellExit,
  brokenProbeReason,
  buildWakeText,
  compilePattern,
  createWakeHost,
  matchLine,
  normalizeProbeSpec,
  parseDockerState,
  resolveExecutable,
  stripTerminalControls,
} from './index.js'

function fakeClock() {
  let current = 1_000_000
  /** @type {Array<{ id: number, at: number, fn: () => unknown }>} */
  const timers = []
  let nextId = 1
  return {
    now: () => current,
    schedule(fn, ms) {
      const id = nextId++
      timers.push({ id, at: current + ms, fn })
      return id
    },
    clearSchedule(id) {
      const index = timers.findIndex((item) => item.id === id)
      if (index >= 0) timers.splice(index, 1)
    },
    async advance(ms) {
      current += ms
      const due = timers.filter((item) => item.at <= current).sort((a, b) => a.at - b.at)
      for (const item of due) {
        const index = timers.indexOf(item)
        if (index < 0) continue
        timers.splice(index, 1)
        await item.fn()
      }
    },
  }
}

function fakeProcess() {
  let done
  const finished = new Promise((resolve) => {
    done = resolve
  })
  const streams = {
    stdout: { text: '', offset: 0 },
    stderr: { text: '', offset: 0 },
  }
  return {
    terminated: false,
    done: finished,
    collected: {
      stdout: reader('stdout'),
      stderr: reader('stderr'),
    },
    terminate() {
      this.terminated = true
    },
    push(which, text) {
      streams[which].text += text
    },
    exit(outcome) {
      done(outcome)
    },
  }

  function reader(which) {
    return {
      readFrom(from) {
        const text = streams[which].text.slice(from - streams[which].offset)
        const next = from + text.length
        streams[which].text = ''
        streams[which].offset = next
        return { text, nextOffset: next }
      },
    }
  }
}

function harness(options = {}) {
  const clock = fakeClock()
  const spawned = []
  const prompts = []
  const state = { running: options.running === true }
  let failsLeft = options.failPrompt === true ? Infinity : Number(options.failPrompt || 0)
  const host = createWakeHost({
    spawn(spec) {
      const proc = fakeProcess()
      spawned.push({ spec, proc })
      return proc
    },
    async prompt(request) {
      prompts.push(request)
      if (failsLeft > 0) {
        failsLeft -= 1
        throw new Error('session gone')
      }
    },
    resolveCwd: (requested) => requested || path.resolve('work'),
    status: () => (state.running ? 'running' : 'idle'),
    jobs: options.jobs ? () => options.jobs : undefined,
    now: clock.now,
    schedule: clock.schedule,
    clearSchedule: clock.clearSchedule,
    http: options.http,
    readFile: options.readFile,
    shell: options.shell,
  })
  return { clock, spawned, prompts, host, state }
}

/** 最小 job 注册表替身：记录 spec，并同步调用 run() 拿到生产者句柄。 */
function fakeJobs() {
  const entries = []
  return {
    entries,
    start(spec) {
      const id = `wake-${entries.length + 1}`
      const entry = { id, spec, appended: [], progress: [], cancelled: null }
      entries.push(entry)
      entry.hooks = spec.run({
        id,
        append(text, options) {
          entry.appended.push({ text, options })
        },
        updateProgress(line) {
          entry.progress.push(line)
        },
      })
      return id
    },
  }
}

async function drain(clock) {
  await clock.advance(POLL_MS)
  await clock.advance(COALESCE_MS)
}

test('终端控制符不会拆开唤醒行', () => {
  const cleaned = stripTerminalControls('\u001b[32mDSH_WAKE: 已合并\u001b[0m\r\n')
  const { re } = compilePattern()
  assert.equal(matchLine(re, cleaned.trim()), '已合并')
})

test('默认正则取 DSH_WAKE 后面的文本', () => {
  const { re } = compilePattern()
  assert.equal(matchLine(re, 'DSH_WAKE: 已合并'), '已合并')
  assert.equal(matchLine(re, 'noise'), null)
})

test('非法正则不启动进程', () => {
  const { spawned, host } = harness()
  assert.throws(
    () => host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], pattern: '(' }),
    /无效正则/,
  )
  assert.equal(spawned.length, 0)
})

test('空 argv 不启动进程', () => {
  const { spawned, host } = harness()
  assert.throws(() => host.start({ sessionId: 'session-a', argv: [] }), /argv 不能为空/)
  assert.equal(spawned.length, 0)
})

test('没有标记行不投递', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'] })
  spawned[0].proc.push('stdout', 'still waiting\n')
  await drain(clock)
  assert.equal(prompts.length, 0)
})

test('DSH_WAKE 投递捕获文本、会话和 queue', async () => {
  const { clock, spawned, prompts, host } = harness()
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: '等合并' })
  spawned[0].proc.push('stdout', 'noise\nDSH_WAKE: 3 个 MR 已合并\n')
  await drain(clock)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionId, 'session-a')
  assert.equal(prompts[0].mode, 'queue')
  assert.deepEqual(prompts[0].content, [{
    type: 'text',
    text: buildWakeText('等合并', '3 个 MR 已合并'),
  }])
  assert.equal(host.status({ sessionId: 'session-a', runId: run.id })[0].wakeCount, 1)
})

test('1 秒内多行只投递最后一行', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'] })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 第一条\nDSH_WAKE: 第二条\n')
  await drain(clock)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /第二条/)
  assert.doesNotMatch(prompts[0].content[0].text, /第一条/)
})

test('stderr 不触发', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'] })
  spawned[0].proc.push('stderr', 'DSH_WAKE: 不该唤醒\n')
  await drain(clock)
  assert.equal(prompts.length, 0)
})

test('非 0 退出唤醒一次并带 stderr', async () => {
  const { clock, spawned, prompts, host } = harness()
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'] })
  spawned[0].proc.push('stderr', 'boom\n')
  await clock.advance(POLL_MS)
  spawned[0].proc.exit({ exitCode: 2, signal: null })
  await run.finished
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /退出码 2/)
  assert.match(prompts[0].content[0].text, /boom/)
})

test('退出时还没轮询到的标记行也算命中', async () => {
  const { spawned, prompts, host } = harness()
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: '等合并' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 已经合并\n')
  spawned[0].proc.exit({ exitCode: 0, signal: null })
  await run.finished
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /已经合并/)
  assert.doesNotMatch(prompts[0].content[0].text, /没有打出唤醒行/)
})

test('终端正常退出没有退出码时，匹配过就不再补发', async () => {
  const { spawned, prompts, host } = harness()
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: '自检' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 已合并\n')
  spawned[0].proc.exit({ exitCode: null, signal: null })
  await run.finished
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /已合并/)
  assert.doesNotMatch(prompts[0].content[0].text, /信号/)
})

test('0 退出且没有标记行也唤醒一次', async () => {
  const { spawned, prompts, host } = harness()
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'] })
  spawned[0].proc.exit({ exitCode: 0, signal: null })
  await run.finished
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /没有打出唤醒行/)
})

test('wake_stop 终止进程且不再投递', async () => {
  const { clock, spawned, prompts, host } = harness()
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'] })
  host.stop({ sessionId: 'session-a', runId: run.id })
  assert.equal(spawned[0].proc.terminated, true)
  spawned[0].proc.push('stdout', 'DSH_WAKE: 太晚了\n')
  spawned[0].proc.exit({ exitCode: null, signal: 'SIGTERM' })
  await run.finished
  await clock.advance(POLL_MS + COALESCE_MS)
  assert.equal(prompts.length, 0)
  assert.equal(host.status({ runId: run.id })[0].status, 'stopped')
})

test('同一会话超过 8 个进行中任务时拒绝', () => {
  const { spawned, host } = harness()
  for (let index = 0; index < 8; index += 1) {
    host.start({ sessionId: 'session-a', argv: ['node', `watch-${index}.mjs`] })
  }
  assert.throws(
    () => host.start({ sessionId: 'session-a', argv: ['node', 'watch-extra.mjs'] }),
    /最多 8/,
  )
  assert.equal(spawned.length, 8)
})

test('投递失败记在状态里，不改投别的会话', async () => {
  const { clock, spawned, prompts, host } = harness({ failPrompt: true })
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'] })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 失败\n')
  await drain(clock)
  assert.equal(prompts[0].sessionId, 'session-a')
  assert.match(host.status({ runId: run.id })[0].lastError, /session gone/)
})

test('投递失败会按间隔重试，成功后不再发', async () => {
  const { clock, spawned, prompts, host } = harness({ failPrompt: 1 })
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: '等合并' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 已合并\n')
  await drain(clock)
  assert.equal(prompts.length, 1)
  assert.match(host.status({ sessionId: 'session-a' })[0].lastError, /session gone/)
  await clock.advance(DELIVER_RETRY_MS)
  assert.equal(prompts.length, 2)
  assert.equal(host.status({ sessionId: 'session-a' })[0].wakeCount, 1)
  assert.equal(host.status({ sessionId: 'session-a' })[0].lastError, '')
})

test('会话中途变空闲时不再干等满 45 秒', async () => {
  const { clock, spawned, prompts, host, state } = harness({ running: true })
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: '等构建' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 构建完成\n')
  await drain(clock)
  assert.equal(prompts.length, 0)
  state.running = false
  await clock.advance(IDLE_POLL_MS)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].mode, 'queue')
})

test('会话忙碌时同一 key 只留最新一条，超时后插进当前回合', async () => {
  const { clock, spawned, prompts, host } = harness({ running: true })
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: 'dev1 部署监视' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 5.0.57 启动失败\n')
  await drain(clock)
  assert.equal(prompts.length, 0, '忙碌时先压住，不往队列里堆')

  spawned[0].proc.push('stdout', 'DSH_WAKE: 5.0.58 启动失败\n')
  await drain(clock)
  assert.equal(prompts.length, 0, '仍然只保留一条待投递')

  await clock.advance(BUSY_HOLD_MS)
  assert.equal(prompts.length, 1, '超时后只发一条')
  assert.equal(prompts[0].mode, 'steer', '忙碌时插进当前回合而不是排队')
  assert.match(prompts[0].content[0].text, /5\.0\.58 启动失败/, '投递的是最新那条')
})

test('会话空闲时仍然排队开新一轮', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: 'dev1' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 构建完成\n')
  await drain(clock)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].mode, 'queue')
})

test('显式 queue 时忙碌也只排队', async () => {
  const { clock, spawned, prompts, host } = harness({ running: true })
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], mode: 'queue' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 有结果\n')
  await drain(clock)
  await clock.advance(BUSY_HOLD_MS)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].mode, 'queue')
})

test('先报匹配行再非 0 退出时不再补发退出通知', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: 'dev1' })
  spawned[0].proc.push('stdout', 'DSH_WAKE: 部署异常 status=3\n')
  await drain(clock)
  assert.equal(prompts.length, 1)
  spawned[0].proc.exit({ exitCode: 1 })
  await drain(clock)
  assert.equal(prompts.length, 1, '同一次监听不再追加一条重复消息')
})

test('注册为后台任务：归属会话、可看输出、可结算', async () => {
  const jobs = fakeJobs()
  const { clock, spawned, prompts, host } = harness({ jobs })
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: 'dev1 部署监视' })

  assert.equal(jobs.entries.length, 1)
  assert.equal(jobs.entries[0].spec.kind, 'wake')
  assert.equal(jobs.entries[0].spec.owner, 'session-a')
  assert.match(jobs.entries[0].spec.label, /唤醒监视：dev1 部署监视/)
  assert.equal(run.jobId, 'wake-1')
  assert.deepEqual(jobs.entries[0].progress, ['等待中'])

  spawned[0].proc.push('stdout', 'DSH_WAKE: 5.0.57 启动失败\n')
  await drain(clock)
  assert.equal(prompts.length, 1)
  assert.deepEqual(
    jobs.entries[0].appended.map((item) => item.options?.channel),
    ['log'],
    '面板输出走 log 通道，不进模型消费游标',
  )
  assert.ok(jobs.entries[0].progress.includes('已唤醒 1 次'))

  spawned[0].proc.exit({ exitCode: 0 })
  await drain(clock)
  const outcome = await jobs.entries[0].hooks.done
  assert.equal(outcome.status, 'completed')
})

test('后台任务被面板终止时结算为 killed', async () => {
  const jobs = fakeJobs()
  const { spawned, host } = harness({ jobs })
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: 'dev1' })

  jobs.entries[0].hooks.cancel('cancelled by the user')
  assert.equal(spawned[0].proc.terminated, true)
  spawned[0].proc.exit({ exitCode: null, signal: 'SIGTERM' })
  const outcome = await jobs.entries[0].hooks.done
  assert.equal(outcome.status, 'killed')
  assert.match(outcome.detail, /cancelled by the user/)
})

// ---------------------------------------------------------------- wait_until

const tick = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

test('wait_until 只接受一个条件，给多个或给错直接报错', () => {
  assert.throws(() => normalizeProbeSpec({}), /需要一个条件/)
  assert.throws(() => normalizeProbeSpec({ url: 'http://x', command: 'true' }), /只能给一个/)
  assert.throws(() => normalizeProbeSpec({ url: 'ftp://x' }), /http/)
  assert.throws(() => normalizeProbeSpec({ file: 'rel/done' }), /绝对路径/)
  assert.throws(() => normalizeProbeSpec({ dockerContainer: 'c', until: 'nope' }), /until/)
})

test('docker inspect 输出按 | 切分', () => {
  assert.deepEqual(parseDockerState('true|2026-11-24T08:00:00Z|healthy'), {
    running: true, startedAt: '2026-11-24T08:00:00Z', health: 'healthy',
  })
  assert.deepEqual(parseDockerState('false|2026-11-24T08:00:00Z|'), {
    running: false, startedAt: '2026-11-24T08:00:00Z', health: '',
  })
  assert.equal(parseDockerState(''), null)
})

test('resolveExecutable 把 PATH 里的命令解析成绝对路径', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-wake-'))
  const file = path.join(dir, process.platform === 'win32' ? 'bash.exe' : 'bash')
  writeFileSync(file, '')
  const found = resolveExecutable('bash', { PATH: dir, Path: dir })
  assert.equal(found, file)
  assert.throws(() => resolveExecutable('missing-tool', { PATH: dir, Path: dir }), /File not found: missing-tool/)
})

test('command 走 shell（Windows 用 bash，其余 /bin/sh）', () => {
  const argv = buildShellArgv('echo DSH_WAKE: hi')
  assert.match(argv.at(-1), /echo DSH_WAKE: hi/)
  assert.match(argv.at(-1), /DSH_WAKE_EXIT/)
  assert.ok(argv[0] === 'bash' || argv[0] === '/bin/sh')
  assert.equal(readShellExit('noise\nDSH_WAKE_EXIT:2\n'), 2)
  assert.equal(readShellExit('还在跑'), null)
})

test('没有退出码、没有信号时带上真实错误', async () => {
  const { spawned, prompts, host } = harness()
  const run = host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: '等构建' })
  spawned[0].proc.exit({ exitCode: null, signal: null, error: new Error('File not found: bash') })
  await run.finished
  assert.match(prompts[0].content[0].text, /File not found: bash/)
  assert.doesNotMatch(prompts[0].content[0].text, /信号 未知/)
})

test('终端没有退出码时从 DSH_WAKE_EXIT 恢复，并带上最后输出', async () => {
  const { spawned, prompts, host } = harness()
  host.start({ sessionId: 'session-a', argv: ['node', 'watch.mjs'], label: '等构建' })
  spawned[0].proc.push('stdout', 'node: command not found\nDSH_WAKE_EXIT:127\n')
  spawned[0].proc.exit({ exitCode: null, signal: null })
  await tick()
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /退出码 127/)
  assert.match(prompts[0].content[0].text, /command not found/)
  assert.doesNotMatch(prompts[0].content[0].text, /信号 未知/)
})

test('wait_until url：第 2 次探测成功就只唤醒一次', async () => {
  let calls = 0
  const { clock, prompts, host } = harness({
    http: async () => {
      calls += 1
      return { status: calls < 2 ? 500 : 200, text: async () => 'ok' }
    },
  })
  const run = host.startPoll({ sessionId: 's1', url: 'http://x/health', intervalSec: 5, timeoutSec: 60, label: '等健康' })
  assert.equal(run.kind, 'poll')
  await clock.advance(0)
  await tick()
  assert.equal(calls, 1)
  await clock.advance(5000)
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(calls, 2)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /条件已满足：HTTP 200/)
  assert.equal(host.status({ sessionId: 's1' })[0].status, 'matched')
  assert.equal(host.status({ sessionId: 's1' })[0].probe.probes, 2)
})

test('wait_until url 带 expectBody：状态码对但正文不匹配不算满足', async () => {
  const { clock, prompts, host } = harness({
    http: async () => ({ status: 200, text: async () => 'not ready' }),
  })
  host.startPoll({ sessionId: 's1', url: 'http://x', expectBody: '"ready":true', intervalSec: 1, timeoutSec: 3 })
  await clock.advance(0)
  await tick()
  await clock.advance(1000)
  await tick()
  assert.equal(prompts.length, 0)
  assert.match(host.status({ sessionId: 's1' })[0].probe.lastProbe, /未匹配/)
})

test('wait_until 超时也唤醒，并且状态是 timeout', async () => {
  const { clock, prompts, host } = harness({ http: async () => ({ status: 503, text: async () => '' }) })
  host.startPoll({ sessionId: 's1', url: 'http://x', intervalSec: 10, timeoutSec: 20, label: '等接口' })
  await clock.advance(0)
  await tick()
  await clock.advance(20_000)
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(prompts.length, 1, '超时必须唤醒，不能静默挂着')
  assert.match(prompts[0].content[0].text, /等待超时/)
  assert.match(prompts[0].content[0].text, /HTTP 503/)
  assert.equal(host.status({ sessionId: 's1' })[0].status, 'timeout')
})

test('空的 File not found 第一次就停', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.startPoll({ sessionId: 's1', command: 'node watch.mjs', intervalSec: 20, timeoutSec: 2400, label: '等构建' })
  await clock.advance(0)
  await tick()
  spawned[0].proc.exit({ exitCode: null, signal: null, error: new Error('File not found:') })
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(spawned.length, 1)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /探测命令本身失败/)
  assert.equal(host.status({ sessionId: 's1' })[0].status, 'failed')
})

test('命令探测优先走宿主 shell', async () => {
  const calls = []
  const { clock, spawned, prompts, host } = harness({
    shell: async (command) => {
      calls.push(command)
      return { exitCode: 0, stdout: 'started', stderr: '' }
    },
  })
  host.startPoll({ sessionId: 's1', command: 'curl -sf http://svc/health', intervalSec: 20, timeoutSec: 60, label: '等启动' })
  await clock.advance(0)
  await tick()
  await clock.advance(COALESCE_MS)
  assert.deepEqual(calls, ['curl -sf http://svc/health'])
  assert.equal(spawned.length, 0)
  assert.match(prompts[0].content[0].text, /条件已满足：started/)
})

test('探测命令找不到文件时立刻停，不再耗到超时', async () => {
  assert.match(brokenProbeReason('Error: Cannot find module'), /Cannot find module/)
  assert.match(brokenProbeReason("术语 'x' 不会被识别为 cmdlet"), /不会被识别为/)
  assert.equal(brokenProbeReason('still building'), '')
  const { clock, spawned, prompts, host } = harness()
  host.startPoll({ sessionId: 's1', command: 'node missing.mjs', intervalSec: 30, timeoutSec: 2400, label: '等构建' })
  await clock.advance(0)
  await tick()
  spawned[0].proc.push('stderr', "Error: Cannot find module 'D:\\\\work\\\\missing.mjs'")
  spawned[0].proc.exit({ exitCode: 1 })
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /探测命令本身失败/)
  assert.equal(host.status({ sessionId: 's1' })[0].status, 'failed')
  assert.equal(spawned[0].proc.terminated, true)
})

test('wait_until command：退出码 0 即满足', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.startPoll({ sessionId: 's1', command: 'test -f /tmp/done', intervalSec: 5, timeoutSec: 60, label: '等文件' })
  await clock.advance(0)
  await tick()
  assert.equal(spawned.length, 1)
  assert.match(spawned[0].spec.argv.at(-1), /^test -f \/tmp\/done/)
  spawned[0].proc.exit({ exitCode: 0 })
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /条件已满足/)
})

test('wait_until docker startedAtChanges：先取基线，重启后才满足', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.startPoll({ sessionId: 's1', dockerContainer: 'dsh-embed', until: 'startedAtChanges', intervalSec: 5, timeoutSec: 60 })
  await clock.advance(0)
  await tick()
  spawned[0].proc.push('stdout', 'true|2026-11-24T08:00:00Z|')
  spawned[0].proc.exit({ exitCode: 0 })
  await tick()
  assert.equal(prompts.length, 0, '第一次只记基线')
  assert.match(host.status({ sessionId: 's1' })[0].probe.lastProbe, /基线/)
  await clock.advance(5000)
  await tick()
  spawned[1].proc.push('stdout', 'true|2026-11-24T09:30:00Z|')
  spawned[1].proc.exit({ exitCode: 0 })
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /已重启/)
})

test('wake_stop 能停掉轮询任务并结算', async () => {
  const { clock, prompts, host } = harness({ http: async () => ({ status: 500, text: async () => '' }) })
  const run = host.startPoll({ sessionId: 's1', url: 'http://x', intervalSec: 30, timeoutSec: 300 })
  host.stop({ sessionId: 's1', runId: run.id })
  await clock.advance(60_000)
  assert.equal(prompts.length, 0)
  assert.equal(host.status({ sessionId: 's1' })[0].status, 'stopped')
})

// ------------------------------------------------- wake_run 的 command / timeout

test('wake_run 支持 command（走 shell）', () => {
  const { spawned, host } = harness()
  host.start({ sessionId: 's1', command: 'echo DSH_WAKE: hi', label: '等 CI' })
  assert.match(spawned[0].spec.argv.at(-1), /^echo DSH_WAKE: hi/)
  assert.equal(spawned[0].spec.argv.length, 3)
})

test('wake_run 同时给 argv 和 command 报错', () => {
  const { host } = harness()
  assert.throws(() => host.start({ sessionId: 's1', argv: ['true'], command: 'true' }), /只能给一个/)
})

test('wake_run 超时会终止脚本并唤醒一次', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.start({ sessionId: 's1', argv: ['node', 'watch.mjs'], label: '等构建', timeoutSec: 10 })
  await clock.advance(10_000)
  await clock.advance(COALESCE_MS)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].content[0].text, /等待超过 10 秒/)
  assert.equal(spawned[0].proc.terminated, true)
  // 终止后进程退出，不再补发第二条
  spawned[0].proc.exit({ exitCode: null, signal: 'SIGTERM' })
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(prompts.length, 1)
  assert.equal(host.status({ sessionId: 's1' })[0].status, 'stopped')
})

test('docker 条件给了 dockerHost 就走 ssh', () => {
  const spec = normalizeProbeSpec({ dockerContainer: 'dsh-embed', dockerHost: 'user@nas', until: 'healthy' })
  assert.deepEqual(spec.argv.slice(0, 4), ['ssh', '-o', 'BatchMode=yes', 'user@nas'])
  assert.match(spec.argv[4], /^docker inspect --format '.*\|.*' dsh-embed$/)
  assert.equal(spec.dockerHost, 'user@nas')
  assert.match(spec.title, /user@nas/)
  const local = normalizeProbeSpec({ dockerContainer: 'x' })
  assert.equal(local.argv[0], 'docker')
  assert.equal(local.dockerHost, null)
})

test('docker 探测：本机没有 docker 时给出可执行提示', async () => {
  const { clock, spawned, prompts, host } = harness()
  host.startPoll({ sessionId: 's1', dockerContainer: 'magpie', intervalSec: 1, timeoutSec: 5 })
  await clock.advance(0)
  await tick()
  spawned[0].proc.push('stderr', 'failed to connect to the docker API at npipe:////./pipe/docker_engine')
  spawned[0].proc.exit({ exitCode: 1 })
  await tick()
  const last = host.status({ sessionId: 's1' })[0].probe.lastProbe
  assert.match(last, /dockerHost/)
  await clock.advance(5_000)
  await tick()
  await clock.advance(COALESCE_MS)
  assert.equal(prompts.length, 1, '超时仍要唤醒')
})
