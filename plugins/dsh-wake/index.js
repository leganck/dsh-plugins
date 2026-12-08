/**
 * dsh-wake — 后台脚本打出一行标记后唤醒发起会话。
 *
 * Agent 调 wake_run 后可以结束本轮。脚本必须由本插件启动；stdout 命中正则时，
 * 用 sessionController.prompt({ mode: 'queue' }) 把这一行投进发起会话。
 */
import crypto from 'node:crypto'
import { statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

export const name = 'dsh-wake'
export const inject = ['tools', 'subprocess', 'sessionController', 'shell', 'sandboxPolicy']

export const DEFAULT_PATTERN = '^DSH_WAKE:[ \\t]*(.*)$'
export const MAX_RUNS_PER_SESSION = 8
export const COALESCE_MS = 1000
export const POLL_MS = 200
export const MESSAGE_LIMIT = 16 * 1024
export const STDERR_TAIL = 4 * 1024
export const GRACE_MS = 5000
export const COLLECT_BYTES = 1024 * 1024
/** 投递方式：auto = 空闲排队、忙碌插话；queue = 只排队；steer = 尽量插话。 */
export const DEFAULT_MODE = 'auto'
export const MODES = ['auto', 'queue', 'steer']
/** 忙碌时同一 key 最多压这么久，之后把最新一条插进正在跑的回合。 */
export const BUSY_HOLD_MS = 45_000
/** 忙碌等待期间复查会话是否已经空闲，空了就马上排队，不再干等满 BUSY_HOLD_MS。 */
export const IDLE_POLL_MS = 1000
/** 唤醒投递失败后的重试间隔和次数。失败不再丢弃。 */
export const DELIVER_RETRY_MS = 5000
export const DELIVER_ATTEMPTS = 3
/** wait_until：两次探测之间的默认/最短间隔。 */
export const PROBE_INTERVAL_SEC = 10
export const PROBE_MIN_INTERVAL_SEC = 1
/** wait_until：默认超时（15 分钟），到点也会唤醒，不会静默挂着。 */
export const PROBE_TIMEOUT_SEC = 900
/** wait_until 支持的条件种类。 */
export const PROBE_KINDS = ['url', 'command', 'file', 'docker']

const CONTINUE = '请按这段消息继续；不要在本轮里 sleep 等待。'

export function apply(ctx) {
  const host = createWakeHost({
    spawn: (spec) => spawnScript(ctx, spec),
    shell: (command, cwd) => runShell(ctx, command, cwd),
    prompt: (request, signal) => ctx.sessionController.prompt(request, signal),
    resolveCwd: (requested, sessionId) => resolveCwd(ctx, requested, sessionId),
    status: (sessionId) => sessionStatus(ctx, sessionId),
    jobs: () => ctx.get?.('jobs'),
  })
  ctx.effect(() => {
    const disposeTools = registerTools(ctx, host)
    return () => {
      host.dispose()
      disposeTools()
    }
  }, 'dsh-wake')
}

export function compilePattern(source) {
  const text = source === undefined || source === null || source === '' ? DEFAULT_PATTERN : String(source)
  try {
    return { pattern: text, re: new RegExp(text) }
  } catch (error) {
    throw new Error(`无效正则：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 有捕获组用第一个捕获；没有就用整行。未命中返回 null。 */
export function matchLine(re, line) {
  re.lastIndex = 0
  const found = re.exec(line)
  if (!found) return null
  return found.length > 1 && found[1] !== undefined ? found[1] : found[0]
}

export function buildWakeText(label, body) {
  return clipBytes(`监控触发：${label}\n\n${body}\n\n${CONTINUE}`, MESSAGE_LIMIT)
}

export function clipBytes(text, max) {
  const value = String(text ?? '')
  const buf = Buffer.from(value)
  if (buf.length <= max) return value
  let end = max
  while (end > 0 && (buf[end] & 0b11000000) === 0b10000000) end -= 1
  return `${buf.subarray(0, end).toString('utf8')}…`
}

/** 去掉终端转义、回车覆盖和退格，只留脚本实际打印的文本。 */
export function stripTerminalControls(text) {
  let value = String(text ?? '')
  value = value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
  value = value.replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
  value = value.replace(/\u001b[()][0-9A-Za-z]/g, '')
  value = value.replace(/[\u0000-\u0008\u000b-\u001a\u001c-\u001f]/g, '')
  const lines = value.split('\n')
  return lines.map((line) => {
    let out = ''
    for (const char of line) {
      if (char === '\r') out = ''
      else if (char === '\b') out = out.slice(0, -1)
      else out += char
    }
    return out
  }).join('\n')
}

export function tailBytes(text, max) {
  const value = String(text ?? '')
  const buf = Buffer.from(value)
  if (buf.length <= max) return value
  let start = buf.length - max
  while (start < buf.length && (buf[start] & 0b11000000) === 0b10000000) start += 1
  return buf.subarray(start).toString('utf8')
}

/**
 * @param {object} deps
 * @param {(spec: object) => object} deps.spawn
 * @param {(request: object, signal: AbortSignal) => Promise<unknown>} deps.prompt
 * @param {(requested: string | undefined, sessionId: string) => string} [deps.resolveCwd]
 * @param {(sessionId: string) => 'idle' | 'running'} [deps.status]
 * @param {() => { start: (spec: object) => unknown } | undefined} [deps.jobs]
 * @param {() => number} [deps.now]
 * @param {(fn: () => void | Promise<void>, ms: number) => unknown} [deps.schedule]
 * @param {(timer: unknown) => void} [deps.clearSchedule]
 * @param {(url: string, init: object) => Promise<{ status: number, text: () => Promise<string> }>} [deps.http]
 * @param {(file: string) => Promise<string>} [deps.readFile]
 */
export function createWakeHost(deps) {
  const now = deps.now ?? (() => Date.now())
  const schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms))
  const clearSchedule = deps.clearSchedule ?? ((timer) => clearTimeout(timer))
  const resolveDirectory = deps.resolveCwd ?? (() => process.cwd())
  const resolveJobs = deps.jobs ?? (() => undefined)
  const sessionState = deps.status ?? (() => 'idle')
  const http = deps.http ?? ((url, init) => fetch(url, init))
  const readFile = deps.readFile ?? ((file) => fs.readFile(file, 'utf8'))
  /** @type {Map<string, any>} */
  const runs = new Map()
  /** 同一会话同一 key 只留最新一条，避免一轮长任务压住一堆积压消息。 */
  const heldByKey = new Map()

  function runningCount(sessionId) {
    let count = 0
    for (const run of runs.values()) {
      if (run.sessionId === sessionId && run.status === 'running') count += 1
    }
    return count
  }

  function start(input) {
    const sessionId = String(input?.sessionId ?? '').trim()
    if (!sessionId) throw new Error('无法确定发起会话')
    const argv = launchArgv(input)
    const { re } = compilePattern(input?.pattern)
    if (runningCount(sessionId) >= MAX_RUNS_PER_SESSION) {
      throw new Error(`同一会话同时最多 ${MAX_RUNS_PER_SESSION} 个后台脚本`)
    }
    const cwd = resolveDirectory(input?.cwd, sessionId)
    if (!path.isAbsolute(cwd)) throw new Error('cwd 必须是绝对路径')
    const label = String(input?.label ?? '').trim() || path.basename(argv[0])
    const key = String(input?.key ?? '').trim() || label
    const mode = normalizeMode(input?.mode)
    const timeoutMs = secToMs(input?.timeoutSec, 0, { min: 1, allowZero: true })
    const abort = new AbortController()
    const id = `wake_${Math.floor(now()).toString(36)}_${crypto.randomBytes(3).toString('hex')}`
    let finish = () => {}
    const finished = new Promise((resolve) => {
      finish = resolve
    })
    const run = {
      id,
      sessionId,
      argv,
      cwd,
      label,
      key,
      mode,
      re,
      job: null,
      jobId: null,
      handle: null,
      abort,
      status: 'running',
      startedAt: new Date(now()).toISOString(),
      stdoutOffset: 0,
      stderrOffset: 0,
      stdoutBuffer: '',
      stdoutText: '',
      stderrText: '',
      wakeCount: 0,
      matched: false,
      lastMatch: '',
      lastError: '',
      exitCode: null,
      signal: null,
      stopped: false,
      closed: false,
      pendingText: null,
      coalesceTimer: null,
      pollTimer: null,
      finished,
      _finish: finish,
    }
    const launch = () => {
      if (run.handle) return
      run.handle = deps.spawn({
        argv,
        cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: COLLECT_BYTES },
          stderr: { maxBytes: COLLECT_BYTES },
        },
        graceMs: GRACE_MS,
        signal: abort.signal,
      })
      armPoll(run)
      run.handle.done.then(
        (outcome) => settle(run, outcome),
        (error) => settle(run, { exitCode: null, signal: null, error }),
      )
    }
    runs.set(id, run)
    // 注册成 DSH 后台任务：右侧「后台任务」面板可见、能看输出、能直接终止。
    if (!registerJob(run, launch)) launch()
    if (run.job) run.job.updateProgress('等待中')
    // 可选超时：到点终止脚本并唤醒，避免脚本挂住时整轮任务悬空。
    if (timeoutMs > 0) {
      run.timeoutMs = timeoutMs
      run.timeoutTimer = schedule(() => {
        run.timeoutTimer = null
        if (run.closed || run.status !== 'running') return
        run.timedOut = true
        const stderr = run.stderrText.trim()
        const body = [`等待超过 ${Math.round(timeoutMs / 1000)} 秒，已终止脚本。`, stderr ? `stderr 末尾：\n${stderr}` : '']
          .filter(Boolean).join('\n')
        enqueue(run, buildWakeText(run.label, body), undefined, `${run.key}#timeout`)
        stopRun(run)
      }, timeoutMs)
    }
    return publicRun(run)
  }

  /**
   * wait_until：等一个条件成立（不需要写脚本、不用记标记协议）。
   *
   * 定时探测，成立立即唤醒；到超时也会唤醒并带上最后一次探测结果——
   * 也就是说它**一定会回来**，不会像「脚本卡住」那样让整轮悬空。
   */
  function startPoll(input) {
    const sessionId = String(input?.sessionId ?? '').trim()
    if (!sessionId) throw new Error('无法确定发起会话')
    const probe = normalizeProbeSpec(input)
    if (runningCount(sessionId) >= MAX_RUNS_PER_SESSION) {
      throw new Error(`同一会话同时最多 ${MAX_RUNS_PER_SESSION} 个后台任务`)
    }
    const cwd = resolveDirectory(input?.cwd, sessionId)
    if (!path.isAbsolute(cwd)) throw new Error('cwd 必须是绝对路径')
    const label = String(input?.label ?? '').trim() || probe.title
    const key = String(input?.key ?? '').trim() || label
    const mode = normalizeMode(input?.mode)
    const abort = new AbortController()
    const id = `wake_${Math.floor(now()).toString(36)}_${crypto.randomBytes(3).toString('hex')}`
    let finish = () => {}
    const finished = new Promise((resolve) => {
      finish = resolve
    })
    const run = {
      id,
      sessionId,
      kind: 'poll',
      argv: [],
      cwd,
      label,
      key,
      mode,
      probe,
      re: null,
      job: null,
      jobId: null,
      handle: null,
      abort,
      status: 'running',
      startedAt: new Date(now()).toISOString(),
      stdoutText: '',
      stderrText: '',
      wakeCount: 0,
      matched: false,
      lastMatch: '',
      lastError: '',
      exitCode: null,
      signal: null,
      stopped: false,
      closed: false,
      pendingText: null,
      coalesceTimer: null,
      pollTimer: null,
      probeTimer: null,
      timeoutTimer: null,
      probes: 0,
      lastProbe: '',
      baseline: null,
      deadline: now() + probe.timeoutMs,
      finished,
      _finish: finish,
    }
    runs.set(id, run)
    if (!registerJob(run, () => {})) {
      /* 没有 jobs 服务也照常探测 */
    }
    if (run.job) run.job.updateProgress('等待条件成立')
    run.timeoutTimer = schedule(() => {
      run.timeoutTimer = null
      finishPoll(run, 'timeout')
    }, probe.timeoutMs)
    armProbe(run, 0)
    return publicRun(run)
  }

  function armProbe(run, delay) {
    if (run.closed || run.probeTimer) return
    run.probeTimer = schedule(() => {
      run.probeTimer = null
      void executeProbe(run)
    }, delay)
  }

  async function executeProbe(run) {
    if (run.closed) return
    run.probes += 1
    let result
    try {
      result = await evaluateProbe(run)
    } catch (error) {
      result = { ok: false, detail: errorText(error) }
    }
    if (run.closed) return
    run.lastProbe = String(result?.detail ?? '')
    if (run.job) {
      try {
        run.job.updateProgress(`第 ${run.probes} 次探测：${clipBytes(run.lastProbe, 60)}`)
      } catch {
        /* 进度只是观察面 */
      }
    }
    if (result?.ok) {
      finishPoll(run, 'matched')
      return
    }
    if (result?.broken) {
      finishPoll(run, 'broken')
      return
    }
    if (now() >= run.deadline) {
      finishPoll(run, 'timeout')
      return
    }
    armProbe(run, run.probe.intervalMs)
  }

  async function evaluateProbe(run) {
    const spec = run.probe
    if (spec.kind === 'url') {
      let response
      try {
        response = await http(spec.url, {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(Math.min(30_000, Math.max(5000, spec.intervalMs * 2))),
        })
      } catch (error) {
        return { ok: false, detail: `请求失败：${errorText(error)}` }
      }
      const status = Number(response?.status ?? 0)
      if (status !== spec.expectStatus) return { ok: false, detail: `HTTP ${status}` }
      if (spec.expectBody) {
        let text = ''
        try {
          text = String((await response.text?.()) ?? '')
        } catch {
          text = ''
        }
        if (!new RegExp(spec.expectBody).test(text)) {
          return { ok: false, detail: `HTTP ${status}，但正文未匹配 /${spec.expectBody}/` }
        }
      }
      return { ok: true, detail: `HTTP ${status}` }
    }
    if (spec.kind === 'file') {
      let text
      try {
        text = String(await readFile(spec.file))
      } catch (error) {
        return { ok: false, detail: `读不到文件：${errorText(error)}` }
      }
      if (spec.grep && !new RegExp(spec.grep).test(text)) {
        return { ok: false, detail: `文件在，但未匹配 /${spec.grep}/` }
      }
      return { ok: true, detail: '文件就绪' }
    }
    const outcome = spec.kind === 'command'
      ? await runShellProbe(run, spec.command)
      : await runProbeCommand(run, spec.argv)
    const stderr = String(outcome.stderr ?? '').trim()
    const stdout = String(outcome.stdout ?? '').trim()
    if (spec.kind === 'command') {
      const broken = brokenProbeReason([outcome.error ? errorText(outcome.error) : '', stderr, stdout].filter(Boolean).join('\n'))
      if (broken) return { ok: false, broken: true, detail: broken }
      // 启动失败必须立刻停。空的 "File not found:" 也是启动失败，不是服务还没起来。
      if (/^File not found:\s*$/i.test([outcome.error ? errorText(outcome.error) : '', stderr, stdout].join('\n')) && !stdout) {
        return { ok: false, broken: true, detail: 'File not found: 探测命令没有启动' }
      }
      if (outcome.exitCode === 0) return { ok: true, detail: stdout ? clipBytes(stdout, 200) : '命令退出码 0' }
      const why = outcome.error ? errorText(outcome.error) : `退出码 ${outcome.exitCode ?? outcome.signal ?? '未知'}`
      const extra = [stderr, stdout].filter(Boolean).join('\n')
      return { ok: false, detail: `${why}${extra ? `：${clipBytes(extra, 200)}` : ''}` }
    }
    const state = parseDockerState(outcome.stdout)
    if (!state) {
      const hint = /docker_engine|pipe|Cannot connect|connect to the docker API/i.test(stderr)
        ? '（本机没有可用的 docker 守护进程：给 dockerHost 指到跑 docker 的机器，或改用 url/command 条件）'
        : ''
      return { ok: false, detail: `docker inspect 无输出${stderr ? `：${clipBytes(stderr, 140)}` : ''}${hint}` }
    }
    if (spec.until === 'running') {
      return state.running ? { ok: true, detail: '容器在运行' } : { ok: false, detail: '容器未运行' }
    }
    if (spec.until === 'healthy') {
      if (!state.running) return { ok: false, detail: '容器未运行' }
      if (state.health === 'healthy') return { ok: true, detail: 'healthy' }
      return { ok: false, detail: `health=${state.health || '无健康检查'}` }
    }
    if (!run.baseline) {
      run.baseline = state.startedAt
      return { ok: false, detail: `基线 StartedAt=${state.startedAt || '未知'}` }
    }
    if (state.startedAt && state.startedAt !== run.baseline) {
      return { ok: true, detail: `已重启：${run.baseline} → ${state.startedAt}` }
    }
    return { ok: false, detail: '容器尚未重启' }
  }

  /** 命令探测走宿主 shell，和 ops_bash 同一条路。没有 shell 时才退回自己起进程。 */
  async function runShellProbe(run, command) {
    if (typeof deps.shell !== 'function') return runProbeCommand(run, buildShellArgv(command))
    try {
      const result = await deps.shell(command, run.cwd)
      return {
        exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : result?.ok === false ? 1 : 0,
        signal: result?.signal ?? null,
        error: result?.error ?? null,
        stdout: String(result?.stdout ?? ''),
        stderr: String(result?.stderr ?? ''),
      }
    } catch (error) {
      return { exitCode: null, signal: null, error, stdout: '', stderr: '' }
    }
  }

  /** 跑一次短命令（探测用），拿到 stdout/stderr/退出码。 */
  async function runProbeCommand(run, argv) {
    let handle
    try {
      handle = deps.spawn({
        argv,
        cwd: run.cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 64 * 1024 },
          stderr: { maxBytes: 64 * 1024 },
        },
        graceMs: GRACE_MS,
        signal: run.abort.signal,
      })
    } catch (error) {
      return { exitCode: null, signal: null, error, stdout: '', stderr: '' }
    }
    run.probeHandle = handle
    const outcome = await Promise.resolve(handle?.done).then(
      (value) => value ?? {},
      (error) => ({ exitCode: null, signal: null, error }),
    )
    const read = (which) => {
      try {
        const reader = handle?.collected?.[which]
        if (!reader || typeof reader.readFrom !== 'function') return ''
        const read0 = reader.readFrom(0)
        return String(read0?.text ?? '')
      } catch {
        return ''
      }
    }
    return {
      exitCode: outcome?.exitCode ?? null,
      signal: outcome?.signal ?? null,
      error: outcome?.error ?? null,
      stdout: read('stdout'),
      stderr: read('stderr') || String(run.stderrText || ''),
    }
  }

  function finishPoll(run, reason) {
    if (run.closed) return
    try { run.abort.abort() } catch { /* 已经取消 */ }
    try { run.probeHandle?.terminate?.() } catch { /* 探测进程可能已经退出 */ }
    if (run.probeTimer) clearSchedule(run.probeTimer)
    run.probeTimer = null
    if (run.timeoutTimer) clearSchedule(run.timeoutTimer)
    run.timeoutTimer = null
    if (run.coalesceTimer) {
      clearSchedule(run.coalesceTimer)
      run.coalesceTimer = null
    }
    run.closed = true
    run.status = run.stopped ? 'stopped' : reason === 'matched' ? 'matched' : reason === 'broken' ? 'failed' : 'timeout'
    const elapsed = Math.max(0, Math.round((now() - Date.parse(run.startedAt)) / 1000))
    if (!run.stopped) {
      if (reason === 'matched') {
        run.exitCode = 0
        run.matched = true
        run.lastMatch = run.lastProbe
        enqueue(
          run,
          buildWakeText(run.label, `条件已满足：${run.lastProbe || '—'}\n（第 ${run.probes} 次探测，用时 ${elapsed}s）`),
          run.lastProbe,
          `${run.key}#result`,
        )
      } else if (reason === 'broken') {
        run.exitCode = 1
        enqueue(
          run,
          buildWakeText(
            run.label,
            `探测命令本身失败，已停止等待（不是条件未满足）。\n${run.lastProbe || '无'}\n请改探测命令后再等。`,
          ),
          undefined,
          `${run.key}#result`,
        )
      } else {
        run.exitCode = 1
        run.timedOut = true
        const budget = Math.round(run.probe.timeoutMs / 1000)
        enqueue(
          run,
          buildWakeText(
            run.label,
            `等待超时：${budget}s 内探测 ${run.probes} 次仍未满足。\n最后一次结果：${run.lastProbe || '无'}\n`
            + '可以直接去看现状，或换更宽松的判据重试。',
          ),
          undefined,
          `${run.key}#result`,
        )
      }
    } else {
      run.exitCode = 1
    }
    settleJob(run)
    run._finish(publicRun(run))
  }

  /**
   * 把这次监听登记进 ctx.jobs。拿不到 jobs 服务，或归属会话不满足注册条件时
   * 返回 false，由调用方照常启动进程（行为与旧版一致）。
   */
  function registerJob(run, launch) {
    const jobs = resolveJobs()
    if (!jobs || typeof jobs.start !== 'function') return false
    try {
      let jobDone
      const done = new Promise((resolve) => {
        jobDone = resolve
      })
      run.jobDone = done
      run._finishJob = jobDone
      run.jobId = String(jobs.start({
        kind: 'wake',
        label: `唤醒监视：${run.label}`,
        owner: run.sessionId,
        run(job) {
          run.job = job
          launch()
          return {
            cancel: (reason) => {
              run.stopReason = String(reason ?? '')
              stopRun(run)
            },
            done,
          }
        },
      }))
      return true
    } catch (error) {
      run.lastError = error instanceof Error ? error.message : String(error)
      return false
    }
  }

  function armPoll(run) {
    if (run.closed || run.pollTimer) return
    run.pollTimer = schedule(() => {
      run.pollTimer = null
      poll(run)
    }, POLL_MS)
  }

  function poll(run) {
    if (run.closed) return
    readStream(run, 'stdout')
    readStream(run, 'stderr')
    armPoll(run)
  }

  function readStream(run, which) {
    const reader = run.handle?.collected?.[which]
    if (!reader || typeof reader.readFrom !== 'function') return
    const offsetKey = which === 'stdout' ? 'stdoutOffset' : 'stderrOffset'
    const read = reader.readFrom(run[offsetKey])
    const text = String(read?.text ?? '')
    run[offsetKey] = Number(read?.nextOffset ?? run[offsetKey] + text.length)
    if (!text) return
    if (which === 'stderr') {
      run.stderrText = tailBytes(run.stderrText + text, STDERR_TAIL)
      return
    }
    const visible = stripTerminalControls(text)
    run.stdoutText = tailBytes(run.stdoutText + visible, COLLECT_BYTES)
    run.stdoutBuffer += visible
    const parts = run.stdoutBuffer.split(/\r?\n/)
    run.stdoutBuffer = parts.pop() ?? ''
    for (const line of parts) onLine(run, line)
  }

  function onLine(run, line) {
    const text = matchLine(run.re, line)
    if (text === null || run.stopped || run.closed) return
    // 同步一份到后台任务面板：log 通道只给观察者看，不进模型的消费游标。
    if (run.job) {
      try {
        run.job.append(`${text}\n`, { channel: 'log' })
      } catch {
        /* 面板输出只是观察面，失败不影响唤醒 */
      }
    }
    run.pendingText = text
    if (run.coalesceTimer) return
    run.coalesceTimer = schedule(() => {
      run.coalesceTimer = null
      const latest = run.pendingText
      run.pendingText = null
      if (latest === null || run.stopped) return
      enqueue(run, buildWakeText(run.label, latest), latest)
    }, COALESCE_MS)
  }

  /**
   * 攒一条最新的：空闲立刻投递；忙碌时同一 key 只保留最后一条，
   * 最多压 BUSY_HOLD_MS，超时后插入正在跑的回合。
   */
  function enqueue(run, text, match, key = run.key) {
    const slot = `${run.sessionId}\u0000${key}`
    const existing = heldByKey.get(slot)
    if (existing) {
      existing.text = text
      existing.match = match
      existing.run = run
      return
    }
    const entry = { key: slot, run, text, match, timer: null, attempts: 0, heldAt: now() }
    heldByKey.set(slot, entry)
    if (sessionState(run.sessionId) !== 'running') {
      void flush(entry)
      return
    }
    armHold(entry)
  }

  /** 忙碌时每秒看一次：会话已经空闲就马上排队，否则最多压到 BUSY_HOLD_MS 再插话。 */
  function armHold(entry) {
    if (entry.timer) clearSchedule(entry.timer)
    entry.timer = schedule(() => {
      entry.timer = null
      if (heldByKey.get(entry.key) !== entry) return
      const running = sessionState(entry.run.sessionId) === 'running'
      if (!running || now() - entry.heldAt >= BUSY_HOLD_MS) {
        void flush(entry)
        return
      }
      armHold(entry)
    }, IDLE_POLL_MS)
  }

  async function flush(entry) {
    if (heldByKey.get(entry.key) !== entry) return
    if (entry.timer) {
      clearSchedule(entry.timer)
      entry.timer = null
    }
    heldByKey.delete(entry.key)
    const running = sessionState(entry.run.sessionId) === 'running'
    const wanted = entry.run.mode === 'queue' ? 'queue' : 'steer'
    const ok = await deliver(entry.run, entry.text, entry.match, running ? wanted : 'queue')
    if (ok || entry.run.stopped || entry.attempts + 1 >= DELIVER_ATTEMPTS) return
    entry.attempts += 1
    entry.heldAt = now()
    heldByKey.set(entry.key, entry)
    entry.timer = schedule(() => {
      entry.timer = null
      void flush(entry)
    }, DELIVER_RETRY_MS)
  }

  async function deliver(run, text, match, mode = 'queue') {
    const request = {
      requestId: `${run.id}-${run.wakeCount + 1}`,
      sessionId: run.sessionId,
      mode,
      content: [{ type: 'text', text }],
    }
    try {
      await deps.prompt(request, AbortSignal.timeout(20_000))
      run.wakeCount += 1
      if (match !== undefined) {
        run.matched = true
        run.lastMatch = match
      }
      run.lastError = ''
      if (run.job) {
        try {
          run.job.updateProgress(`已唤醒 ${run.wakeCount} 次`)
        } catch {
          /* 进度行只是观察面 */
        }
      }
      return true
    } catch (error) {
      run.lastError = error instanceof Error ? error.message : String(error)
      return false
    }
  }

  async function settle(run, outcome) {
    if (run.closed) return
    if (run.pollTimer) clearSchedule(run.pollTimer)
    run.pollTimer = null
    if (run.timeoutTimer) clearSchedule(run.timeoutTimer)
    run.timeoutTimer = null
    // 先读完已经到达的输出。closed 置位后 onLine 会丢掉标记行。
    readStream(run, 'stdout')
    readStream(run, 'stderr')
    flushPartial(run)
    run.closed = true
    if (run.coalesceTimer) {
      clearSchedule(run.coalesceTimer)
      run.coalesceTimer = null
    }
    run.exitCode = outcome?.exitCode ?? readShellExit(run.stdoutText)
    run.signal = outcome?.signal ?? null
    if (outcome?.error) run.lastError = String(outcome.error?.message ?? outcome.error)
    if (!run.stopped) {
      const stderr = run.stderrText.trim()
      const pendingMatch = run.pendingText !== null
      if (pendingMatch) {
        const latest = run.pendingText
        run.pendingText = null
        enqueue(run, buildWakeText(run.label, latest), latest)
      }
      const reported = run.matched || pendingMatch
      const cleanExit = run.exitCode === 0 || (run.exitCode === null && !run.signal && !outcome?.error)
      if (cleanExit) {
        if (!reported) {
          enqueue(run, buildWakeText(run.label, '脚本已结束，没有打出唤醒行。'), undefined, `${run.key}#status`)
        }
      } else if (reported && !stderr) {
        // 匹配行已经报过异常，退出码本身没有新信息：不再单独补一条。
      } else {
        const reason = run.exitCode !== null && run.exitCode !== undefined
          ? `脚本已退出，退出码 ${run.exitCode}。`
          : run.signal
            ? `脚本已退出，信号 ${run.signal}。`
            : run.lastError
              ? `脚本已退出：${run.lastError}`
              : '脚本已退出，没有退出码，也没有输出。'
        const tail = tailBytes(run.stdoutText.trim(), 500).trim()
        const body = [reason, stderr, tail && tail !== stderr ? `最后输出：\n${tail}` : ''].filter(Boolean).join('\n')
        enqueue(run, buildWakeText(run.label, body), undefined, `${run.key}#status`)
      }
    }
    run.status = run.stopped ? 'stopped' : 'exited'
    settleJob(run)
    run._finish(publicRun(run))
  }

  /** 把终态写给后台任务面板，并结算 job 的 done。 */
  function settleJob(run) {
    if (!run.job || typeof run._finishJob !== 'function') return
    const cleanExit = run.exitCode === 0 || (run.exitCode === null && !run.signal && !run.lastError)
    const status = run.stopped ? 'killed' : run.timedOut || run.status === 'timeout' ? 'failed' : cleanExit ? 'completed' : 'failed'
    const detail = run.stopped
      ? run.stopReason || '已停止'
      : run.timedOut || run.status === 'timeout'
        ? (run.kind === 'poll' ? '条件未满足，超时' : '等待超时，已终止')
        : run.exitCode === null
          ? (run.lastError || `信号 ${run.signal || '未知'}`)
          : `exit code: ${run.exitCode}`
    try {
      run.job.append(`${status}：${detail}\n`, { channel: 'log' })
      run.job.updateProgress('')
    } catch {
      /* 结算写失败不影响唤醒结果 */
    }
    const finish = run._finishJob
    run._finishJob = null
    finish({ status, detail })
  }

  function flushPartial(run) {
    if (!run.stdoutBuffer) return
    const line = run.stdoutBuffer
    run.stdoutBuffer = ''
    onLine(run, line)
  }

  function stop(input) {
    const sessionId = String(input?.sessionId ?? '').trim()
    const runId = String(input?.runId ?? '').trim()
    const targets = []
    for (const run of runs.values()) {
      if (sessionId && run.sessionId !== sessionId) continue
      if (runId && run.id !== runId) continue
      if (run.status !== 'running') continue
      targets.push(run)
    }
    if (runId && targets.length === 0) throw new Error(`没有进行中的任务：${runId}`)
    for (const run of targets) stopRun(run)
    return targets.map((run) => run.id)
  }

  function stopRun(run) {
    run.stopped = true
    run.pendingText = null
    if (run.coalesceTimer) clearSchedule(run.coalesceTimer)
    run.coalesceTimer = null
    for (const [slot, entry] of heldByKey) {
      if (entry.run !== run) continue
      if (entry.timer) clearSchedule(entry.timer)
      heldByKey.delete(slot)
    }
    // 轮询型任务没有子进程：清掉定时器并直接结算。
    if (run.kind === 'poll') {
      if (run.probeTimer) clearSchedule(run.probeTimer)
      run.probeTimer = null
      if (run.timeoutTimer) clearSchedule(run.timeoutTimer)
      run.timeoutTimer = null
      finishPoll(run, 'stopped')
      return
    }
    try {
      run.abort.abort()
    } catch {
      /* 已经取消 */
    }
    try {
      run.handle?.terminate?.()
    } catch (error) {
      run.lastError = error instanceof Error ? error.message : String(error)
    }
  }

  function status(input) {
    const sessionId = String(input?.sessionId ?? '').trim()
    const runId = String(input?.runId ?? '').trim()
    const items = []
    for (const run of runs.values()) {
      if (sessionId && run.sessionId !== sessionId) continue
      if (runId && run.id !== runId) continue
      items.push(publicRun(run))
    }
    if (runId && items.length === 0) throw new Error(`没有找到任务：${runId}`)
    return items
  }

  function dispose() {
    for (const run of runs.values()) {
      if (run.status === 'running') stopRun(run)
    }
    for (const entry of heldByKey.values()) {
      if (entry.timer) clearSchedule(entry.timer)
    }
    heldByKey.clear()
  }

  return {
    start,
    startPoll,
    stop,
    stopRun,
    status,
    dispose,
    /** 测试用：立刻读一次已经到点的输出，不等轮询。 */
    poll(id) {
      const run = runs.get(id)
      if (!run) throw new Error(`没有找到任务：${id}`)
      poll(run)
    },
  }
}

function publicRun(run) {
  return {
    id: run.id,
    sessionId: run.sessionId,
    kind: run.kind ?? 'script',
    status: run.status,
    argv: [...run.argv],
    cwd: run.cwd,
    label: run.label,
    key: run.key,
    mode: run.mode,
    jobId: run.jobId,
    startedAt: run.startedAt,
    wakeCount: run.wakeCount,
    lastMatch: run.lastMatch,
    lastError: run.lastError,
    exitCode: run.exitCode,
    signal: run.signal,
    timedOut: run.timedOut === true,
    ...(run.probe ? {
      probe: {
        kind: run.probe.kind,
        title: run.probe.title,
        intervalSec: Math.round(run.probe.intervalMs / 1000),
        timeoutSec: Math.round(run.probe.timeoutMs / 1000),
        probes: run.probes,
        lastProbe: run.lastProbe,
      },
    } : {}),
    finished: run.finished,
  }
}

function normalizeMode(value) {
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_MODE
  const mode = String(value).trim()
  if (!MODES.includes(mode)) throw new Error(`无效投递方式：${mode}（可用：${MODES.join(' / ')}）`)
  return mode
}

function normalizeArgv(value) {
  if (!Array.isArray(value) || value.length === 0) throw new Error('argv 不能为空')
  const argv = value.map((item) => {
    if (typeof item !== 'string' || !item.trim()) throw new Error('argv 的每一项都必须是非空字符串')
    return item
  })
  return argv
}

/** 秒 → 毫秒；非法/越界时回落默认值。0 表示"不超时"（仅 wake_run 允许）。 */
export function secToMs(value, fallbackSec, { min = 1, allowZero = false } = {}) {
  if (value === undefined || value === null || value === '') return fallbackSec * 1000
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) throw new Error(`秒数必须是非负数字：${value}`)
  if (num === 0 && allowZero) return 0
  return Math.max(min, num) * 1000
}

/**
 * `command` 这种字符串形式要走 shell。Windows 上用 MSYS 的 bash（与本机 ops_bash 一致），
 * 其余平台用 /bin/sh；这样 `until curl -sf …; do sleep 5; done` 这类写法才能用。
 */
export function buildShellArgv(command) {
  const text = String(command ?? '')
  if (!text.trim()) throw new Error('command 不能为空')
  // 终端退出经常不带退出码。包一层后，输出最后一行是 DSH_WAKE_EXIT:N，结算时能读到。
  const wrapped = `${text}\n__dsh_wake_status=$?\nprintf 'DSH_WAKE_EXIT:%s\\n' "$__dsh_wake_status"\nexit "$__dsh_wake_status"\n`
  if (process.platform === 'win32') return ['bash', '-lc', wrapped]
  return ['/bin/sh', '-c', wrapped]
}

/** 从终端输出末尾取出包壳写入的退出码。没有就返回 null。 */
export function readShellExit(text) {
  const found = String(text ?? '').match(/DSH_WAKE_EXIT:(-?\d+)\s*$/)
  return found ? Number(found[1]) : null
}

/** wake_run 的启动参数：argv 与 command 二选一（command 走 shell）。 */
export function launchArgv(input = {}) {
  const hasArgv = Array.isArray(input?.argv) && input.argv.length > 0
  const hasCommand = input?.command !== undefined && input?.command !== null && String(input.command).trim() !== ''
  if (hasArgv && hasCommand) throw new Error('argv 与 command 只能给一个')
  if (hasCommand) return buildShellArgv(input.command)
  return normalizeArgv(input?.argv)
}

function errorText(error) {
  if (error instanceof Error) return error.message
  return String(error ?? '未知错误')
}

/**
 * 探测进程自己起不来（脚本不存在、命令不存在），不是「条件还没满足」。
 * 这种失败要立刻停，不能把超时时间耗完。
 */
export function brokenProbeReason(text) {
  const value = String(text ?? '').trim()
  if (!value) return ''
  if (/MODULE_NOT_FOUND|Cannot find module|ENOENT|No such file|File not found|not recognized as|CommandNotFoundException|不是内部或外部命令|不会被识别为|无法将.+识别为/i.test(value)) {
    return clipBytes(value, 300)
  }
  return ''
}

/** 每种条件在入参里的字段名（docker 的字段是 dockerContainer）。 */
export const PROBE_FIELDS = { url: 'url', command: 'command', file: 'file', docker: 'dockerContainer' }

/**
 * 把 wait_until 的入参规整成一个可执行的探测描述。
 * 四种条件互斥，只认一个；缺条件或给多个都直接报错（错误信息里带用法）。
 */
export function normalizeProbeSpec(input = {}) {
  const picked = PROBE_KINDS.filter((kind) => {
    const value = input[PROBE_FIELDS[kind]]
    return value !== undefined && value !== null && String(value).trim() !== ''
  })
  if (picked.length === 0) {
    throw new Error('wait_until 需要一个条件：url / command / file / dockerContainer（四选一）')
  }
  if (picked.length > 1) {
    throw new Error(`wait_until 的条件只能给一个，收到：${picked.join(' / ')}`)
  }
  const kind = picked[0]
  const base = {
    kind,
    intervalMs: secToMs(input.intervalSec, PROBE_INTERVAL_SEC, { min: PROBE_MIN_INTERVAL_SEC }),
    timeoutMs: secToMs(input.timeoutSec, PROBE_TIMEOUT_SEC),
  }
  if (kind === 'url') {
    const url = String(input.url).trim()
    if (!/^https?:\/\//i.test(url)) throw new Error('url 必须以 http:// 或 https:// 开头')
    const expectStatus = input.expectStatus === undefined || input.expectStatus === null
      ? 200
      : Number(input.expectStatus)
    if (!Number.isInteger(expectStatus)) throw new Error('expectStatus 必须是整数')
    let expectBody = null
    if (input.expectBody !== undefined && String(input.expectBody).trim() !== '') {
      expectBody = String(input.expectBody)
      try {
        new RegExp(expectBody)
      } catch (error) {
        throw new Error(`expectBody 不是合法正则：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { ...base, url, expectStatus, expectBody, title: `等 ${url} 返回 ${expectStatus}` }
  }
  if (kind === 'command') {
    const command = String(input.command).trim()
    return { ...base, command, argv: buildShellArgv(command), title: `等命令成功：${clipBytes(command, 60)}` }
  }
  if (kind === 'file') {
    const file = String(input.file).trim()
    if (!path.isAbsolute(file)) throw new Error('file 必须是绝对路径')
    let grep = null
    if (input.grep !== undefined && String(input.grep).trim() !== '') {
      grep = String(input.grep)
      try {
        new RegExp(grep)
      } catch (error) {
        throw new Error(`grep 不是合法正则：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { ...base, file, grep, title: `等文件就绪：${file}` }
  }
  const container = String(input.dockerContainer).trim()
  const until = String(input.until ?? 'running').trim()
  if (!['running', 'healthy', 'startedAtChanges'].includes(until)) {
    throw new Error(`until 只能是 running / healthy / startedAtChanges，收到：${until}`)
  }
  const dockerHost = String(input.dockerHost ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9_.@:-]*$/.test(container)) {
    throw new Error(`容器名不合法：${container}`)
  }
  if (dockerHost && !/^[A-Za-z0-9_.:@-]+$/.test(dockerHost)) {
    throw new Error(`dockerHost 只接受 ssh 目标（如 user@host），收到：${dockerHost}`)
  }
  const dockerFormat = '{{.State.Running}}|{{.State.StartedAt}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}'
  // 远程：ssh 会把参数拼成一条命令交给远端 shell，format 里的 | 会被当管道 —— 所以整体加单引号。
  const argv = dockerHost
    ? ['ssh', '-o', 'BatchMode=yes', dockerHost, `docker inspect --format '${dockerFormat}' ${container}`]
    : ['docker', 'inspect', '--format', dockerFormat, container]
  return {
    ...base,
    container,
    until,
    dockerHost: dockerHost || null,
    argv,
    title: `等容器 ${container} ${until}${dockerHost ? `（${dockerHost}）` : ''}`,
  }
}

/** 把 docker inspect 的输出解析成可比较的状态。 */
export function parseDockerState(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const [running = '', startedAt = '', health = ''] = raw.split('|').map((part) => part.trim())
  return { running: running === 'true', startedAt, health }
}


/**
 * 用管道启动，和 ops_bash 同一条路。
 * 终端（node-pty）在 Windows 上会直接报 File not found，监视还没开始就退出。
 */
async function runShell(ctx, command, cwd) {
  const shell = ctx.shell
  if (!shell || typeof shell.execute !== 'function') throw new Error('宿主 shell 不可用')
  let policy
  try { policy = ctx.sandboxPolicy?.resolve?.() } catch { policy = undefined }
  const execution = await shell.execute({
    command: String(command),
    workdir: cwd,
    timeoutMs: 60_000,
    onExpiry: 'kill',
    ...(policy ? { sandboxPolicy: policy } : {}),
  })
  const result = typeof execution?.result === 'function' ? await execution.result() : execution
  const read = (reader) => {
    try { return String(reader?.readFrom?.(0)?.text ?? '') } catch { return '' }
  }
  return {
    exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : result?.status === 'killed' ? null : 0,
    signal: result?.signal ?? null,
    error: result?.error ?? null,
    stdout: read(execution?.collected?.stdout) || String(result?.stdout?.text ?? ''),
    stderr: read(execution?.collected?.stderr) || String(result?.stderr?.text ?? ''),
  }
}

function spawnScript(ctx, spec) {
  const subprocess = ctx.subprocess
  // 终端（node-pty）在 Windows 上经常直接报 File not found，监视还没开始就退出。
  // 管道启动和 ops_bash 同一条路，命令能真正跑起来。
  if (typeof subprocess.spawn === 'function') {
    return subprocess.spawn({
      ...spec,
      env: { ...process.env, PYTHONUNBUFFERED: '1', ...(spec.env ?? {}) },
    })
  }
  if (typeof subprocess.spawnTerminal !== 'function') return subprocess.spawn(spec)
  // node-pty 不查 PATH，argv[0] 必须是绝对路径，否则 Windows 上报 File not found。
  const argv = [...spec.argv]
  argv[0] = resolveExecutable(argv[0], spec.env ?? process.env)
  let terminal
  const ready = subprocess.spawnTerminal({
    argv,
    cwd: spec.cwd,
    env: spec.env,
    rows: 24,
    cols: 120,
    terminalType: 'dumb',
    graceMs: spec.graceMs,
    signal: spec.signal,
  }).then((handle) => {
    terminal = handle
  })
  const chunks = []
  let offset = 0
  ready.then(() => {
    terminal.output.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    })
  }).catch(() => {})
  return {
    collected: {
      stdout: {
        readFrom(from) {
          const all = Buffer.concat(chunks)
          const start = Math.max(0, from)
          const text = all.subarray(start).toString('utf8')
          offset = all.length
          return { text, nextOffset: offset }
        },
      },
      stderr: { readFrom: () => ({ text: '', nextOffset: 0 }) },
    },
    done: ready.then(() => terminal.done),
    terminate() {
      ready.then(() => terminal?.terminate()).catch(() => {})
    },
  }
}

/**
 * 把 `bash` / `node` / `python` 解析成绝对路径。终端启动不会自己查 PATH。
 * Windows 上优先 .exe，避免落到 .cmd 垫片。
 */
export function resolveExecutable(command, env = process.env) {
  const name = String(command ?? '').trim()
  if (!name) throw new Error('command 不能为空')
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    if (isFile(name)) return name
    throw new Error(`File not found: ${name}`)
  }
  const pathValue = env.PATH ?? env.Path ?? ''
  const extensions = process.platform === 'win32' ? ['.exe', '.com', '.bat', '.cmd', ''] : ['']
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of extensions) {
      if (ext && name.toLowerCase().endsWith(ext)) continue
      const candidate = path.join(dir, name + ext)
      if (isFile(candidate)) return candidate
    }
  }
  throw new Error(`File not found: ${name}`)
}

function isFile(file) {
  try { return statSync(file).isFile() } catch { return false }
}

function sessionStatus(ctx, sessionId) {
  const agents = ctx.get?.('agents')
  const agent = agents?.get?.(sessionId)
  return agent?.status === 'running' ? 'running' : 'idle'
}

function resolveCwd(ctx, requested, sessionId) {
  if (requested !== undefined && requested !== null && String(requested).trim()) {
    const cwd = String(requested)
    if (!path.isAbsolute(cwd)) throw new Error('cwd 必须是绝对路径')
    return cwd
  }
  const directories = ctx.get?.('workingDirectory')
  const sessions = ctx.get?.('sessions')
  if (directories && sessions && typeof directories.get === 'function' && typeof sessions.get === 'function') {
    const session = sessions.get(sessionId)
    if (session) {
      const cwd = directories.get(session)
      if (typeof cwd === 'string' && cwd) return cwd
    }
  }
  return process.cwd()
}

function registerTools(ctx, host) {
  const disposers = []
  const register = (definition) => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  const sessionIdOf = (exec) => {
    const id = exec?.agent?.id
    if (!id) throw new Error('只能在 Agent 会话里调用')
    return String(id)
  }

  register({
    name: 'wake_run',
    description:
      '后台跑一个脚本，stdout 打出标记行（默认 `DSH_WAKE:` 后面的文本）时唤醒当前会话。立刻返回；调完就结束本轮，不要在本轮 sleep 等。\n'
      + '\n'
      + '什么时候用：要等 3 分钟以上、同时等好几件事、或者不确定要等多久（CI、部署、批量跑）。\n'
      + '什么时候别用：预计 2 分钟内就结束的等待 —— 直接在 ops_bash 里阻塞更省一次往返。\n'
      + '只等一个条件（HTTP 200 / 容器重启 / 文件出现 / 命令成功）？优先用 wait_until，不用写脚本。\n'
      + '\n'
      + '配方（command 走 shell，Windows 上是 MSYS bash，可用 until/while/管道）：\n'
      + '  等 CI：{ command: "gh run watch --exit-status; echo DSH_WAKE: CI 结束", label: "等 CI" }\n'
      + '  等文件：{ command: "while [ ! -f /tmp/done ]; do sleep 10; done; echo DSH_WAKE: 就绪" }\n'
      + '  等接口：{ command: "until curl -sf http://127.0.0.1:8080/health; do sleep 5; done; echo DSH_WAKE: health 200" }\n'
      + '\n'
      + '注意：不要用 argv 传含引号/冒号的正则（会被截断，导致任何输出都命中）；要判断的条件复杂就让脚本自己打印固定标记（如 READY），pattern 只匹配 ^READY。',
    parameters: {
      type: 'object',
      properties: {
        argv: {
          type: 'array',
          items: { type: 'string' },
          description: '可执行文件和参数，不经过 shell。例如 ["node", "watch.mjs"]（与 command 二选一）',
        },
        command: {
          type: 'string',
          description: '要跑的 shell 命令（与 argv 二选一）。可用 until/while/管道；结束前记得 echo DSH_WAKE: …',
        },
        cwd: { type: 'string', description: '工作目录，必须是绝对路径；省略则用当前会话工作目录' },
        pattern: {
          type: 'string',
          description: '可选正则。默认 ^DSH_WAKE:[ \\t]*(.*)$。有捕获组时用第一个捕获作为消息',
        },
        label: { type: 'string', description: '唤醒消息里的任务名' },
        key: {
          type: 'string',
          description: '可选。同一 key 只保留最新一条消息（默认用 label）。同一次监听的重复事件不会堆成多条',
        },
        timeoutSec: {
          type: 'number',
          description: '可选超时（秒）。到点终止脚本并唤醒一次，避免脚本挂住时整轮悬空；0/省略 = 不超时',
        },
        mode: {
          type: 'string',
          enum: ['auto', 'queue', 'steer'],
          description: '可选。auto（默认）=会话空闲时开新一轮、忙碌时插进当前回合；queue=只排队等这一轮结束；steer=尽量插进当前回合',
        },
      },
      required: [],
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: renderResult },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const run = host.start({
        sessionId: sessionIdOf(exec),
        argv: input.argv,
        command: input.command,
        cwd: input.cwd,
        pattern: input.pattern,
        label: input.label,
        key: input.key,
        timeoutSec: input.timeoutSec,
        mode: input.mode,
      })
      return { summary: `已后台启动 ${run.label} (${run.id})`, run: withoutFinished(run) }
    },
  })

  register({
    name: 'wait_until',
    description:
      '等一个条件成立后唤醒当前会话。定时探测，条件成立立刻唤醒；到超时也会唤醒并带上最后一次探测结果 —— '
      + '也就是说它一定会回来，不会像"脚本卡住"那样让任务悬空。不用写脚本、不用记标记协议。\n'
      + '\n'
      + '四种条件（四选一）：\n'
      + '  url               等 URL 返回指定状态码，可选 expectBody 正则\n'
      + '  command           跑一条 shell 命令，退出码 0 即满足（等 CI、等文件、等接口都行）\n'
      + '  file              等文件出现，可选 grep 正则\n'
      + '  dockerContainer   等容器 running / healthy / startedAtChanges（重启过）\n'
      + '\n'
      + '配方：\n'
      + '  等容器健康：{ dockerContainer: "dsh-embed", dockerHost: "user@nas", until: "healthy", intervalSec: 10, timeoutSec: 900, label: "等 dsh-embed 健康" }\n'
      + '  等容器重启：{ dockerContainer: "dsh-embed", dockerHost: "user@nas", until: "startedAtChanges", intervalSec: 5, timeoutSec: 600 }\n'
      + '  等接口：    { url: "https://example.com/health", expectStatus: 200, intervalSec: 10, timeoutSec: 600 }\n'
      + '  等 CI：     { command: "gh run watch --exit-status", intervalSec: 30, timeoutSec: 3600, label: "等 CI" }\n'
      + '  等文件：    { file: "/vol1/1000/out/done.json", grep: "ok", intervalSec: 10 }\n'
      + '\n'
      + '调完就结束本轮，等唤醒消息再继续；不要在同一个回合里 sleep 等。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '条件一：要探测的 http(s) 地址' },
        expectStatus: { type: 'number', description: '配合 url。期望状态码，默认 200' },
        expectBody: { type: 'string', description: '配合 url。可选正则，正文匹配才算满足' },
        command: { type: 'string', description: '条件二：shell 命令，退出码 0 即满足' },
        file: { type: 'string', description: '条件三：绝对路径，文件出现即满足' },
        grep: { type: 'string', description: '配合 file。可选正则，文件内容匹配才算满足' },
        dockerContainer: { type: 'string', description: '条件四：容器名' },
        dockerHost: {
          type: 'string',
          description: '配合 dockerContainer。在另一台机器上查 docker 时的 ssh 目标，如 user@<nas-ip>（本机没 docker 时用）',
        },
        until: {
          type: 'string',
          enum: ['running', 'healthy', 'startedAtChanges'],
          description: '配合 dockerContainer。running（默认）/ healthy / startedAtChanges（等到它重启过）',
        },
        intervalSec: { type: 'number', description: '探测间隔（秒），默认 10，最小 1' },
        timeoutSec: { type: 'number', description: '超时（秒），默认 900；到点也唤醒，不会静默挂着' },
        cwd: { type: 'string', description: 'command 的工作目录，绝对路径；省略用当前会话工作目录' },
        label: { type: 'string', description: '唤醒消息里的任务名' },
        key: { type: 'string', description: '可选。同一 key 只保留最新一条消息（默认用 label）' },
        mode: {
          type: 'string',
          enum: ['auto', 'queue', 'steer'],
          description: '可选投递方式，同 wake_run',
        },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: renderResult },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const run = host.startPoll({
        sessionId: sessionIdOf(exec),
        url: input.url,
        expectStatus: input.expectStatus,
        expectBody: input.expectBody,
        command: input.command,
        file: input.file,
        grep: input.grep,
        dockerContainer: input.dockerContainer,
        dockerHost: input.dockerHost,
        until: input.until,
        intervalSec: input.intervalSec,
        timeoutSec: input.timeoutSec,
        cwd: input.cwd,
        label: input.label,
        key: input.key,
        mode: input.mode,
      })
      return {
        summary: `已在等：${run.label}（每 ${run.probe.intervalSec}s 探一次，最多 ${run.probe.timeoutSec}s，${run.id}）`,
        run: withoutFinished(run),
      }
    },
  })

  register({
    name: 'wake_status',
    description: '查看当前会话的后台脚本：状态、已唤醒次数、最近匹配、退出码和最后一次投递错误。',
    parameters: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '任务 ID；不传则列出当前会话全部任务' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          runs: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                status: { type: 'string' },
                wakeCount: { type: 'number' },
                exitCode: { description: '退出码；进程还没退出或终端路径拿不到时省略' },
                lastMatch: { type: 'string' },
                lastError: { type: 'string' },
              },
              required: ['id', 'status', 'wakeCount', 'lastMatch', 'lastError'],
            },
          },
        },
        required: ['runs'],
      },
      render: renderResult,
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const runs = host.status({ sessionId: sessionIdOf(exec), runId: args?.runId }).map(withoutFinished)
      const summary = runs.length
        ? runs.map((run) => {
            const exit = run.exitCode === null ? ' 无退出码' : ` 退出码 ${run.exitCode}`
            const signal = run.signal ? ` 信号 ${run.signal}` : ''
            const probe = run.probe ? ` [等${run.probe.kind}·第${run.probe.probes}次·${run.probe.lastProbe || '未探测'}]` : ''
            const match = run.lastMatch ? ` 最近匹配：${run.lastMatch}` : ' 无匹配'
            const error = run.lastError ? ` 错误：${run.lastError}` : ''
            return `${run.id} ${run.status}${probe} 已唤醒 ${run.wakeCount} 次${exit}${signal}${match}${error}`
          }).join('\n')
        : '当前会话没有后台脚本'
      return { summary, runs }
    },
  })

  register({
    name: 'wake_stop',
    description: '终止一个或当前会话全部后台脚本。只终止，不唤醒会话。',
    parameters: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '任务 ID；不传则终止当前会话全部进行中的任务' },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: renderResult },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const stopped = host.stop({ sessionId: sessionIdOf(exec), runId: args?.runId })
      return { summary: `已终止 ${stopped.length} 个后台脚本`, stopped }
    },
  })

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* 释放失败不影响其余工具 */
      }
    }
  }
}

function withoutFinished(run) {
  const { finished, ...rest } = run
  return rest
}

function renderResult(_args, value) {
  if (value && typeof value.summary === 'string') return [{ type: 'text', text: value.summary }]
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}
