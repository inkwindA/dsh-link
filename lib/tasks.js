/**
 * Remote task delegation. A task is an ordinary DSH session created in the
 * requested workspace, forced to `workspace-write`, denied interactive/meta
 * tools, and given an approval policy of `never`. The session stays visible in
 * the host's own history; the controller only receives a bounded transcript.
 * @module dsh-link/tasks
 */

import { randomUUID } from 'node:crypto'
import { LinkError, asLinkError } from './errors.js'
import { clampInt, randomId, truncateText } from './util.js'

const DENY_TOOLS = [
  'ask_user_question',
  'exit_plan_mode',
  'plugin_manager',
  'schedule_create',
  'schedule_edit',
  'schedule_delete',
  'subagent',
  'workflow',
  'link_list',
  'link_read',
  'link_write',
  'link_edit',
  'link_delete',
  'link_sync_plan',
  'link_sync_apply',
  'link_task_start',
  'link_task_poll',
  'link_task_cancel',
  'link_exec',
  'link_audit',
]
const RETENTION_MS = 6 * 60 * 60 * 1000
const MAX_RETAINED = 32
const MAX_PROMPT_BYTES = 64 * 1024
const MAX_RESULT_BYTES = 64 * 1024

export class TaskManager {
  /**
   * @param {{ctx: any, config: any, store: any, guard: any, logger?: {warn: Function, info?: Function}}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.config = options.config
    this.store = options.store
    this.guard = options.guard
    this.logger = options.logger
    /** @type {Map<string, any>} */
    this.tasks = new Map()
  }

  /**
   * @param {string} peerId
   * @param {{prompt: string, root?: string | number, timeoutMs?: number}} params
   */
  async start(peerId, params) {
    if (!this.config.task.enabled) throw new LinkError('forbidden', 'remote tasks are disabled on this host')
    const agents = this.ctx.get('agents')
    if (!agents) throw new LinkError('agents_unavailable', 'agent service is not mounted')
    const prompt = String(params?.prompt ?? '')
    if (prompt.trim().length === 0) throw new LinkError('bad_request', 'prompt is empty')
    if (Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) throw new LinkError('too_large', 'prompt is too large')
    const running = [...this.tasks.values()].filter(task => task.peerId === peerId && task.status === 'running')
    if (running.length >= this.config.task.maxConcurrent) {
      throw new LinkError('busy', `only ${this.config.task.maxConcurrent} concurrent task(s) are allowed`)
    }
    const slot = this.store.takeTaskSlot(peerId, this.config.task.dailyTaskLimit)
    if (!slot.allowed) {
      throw new LinkError('rate_limited', `daily task limit reached for ${slot.date}`)
    }
    const slotDate = slot.date

    const root = await this.guard.ensureRoot(params?.root)
    const taskId = randomId('t')
    const sessionId = randomUUID()
    const timeoutMs = clampInt(params?.timeoutMs ?? this.config.task.maxDurationMs, 10_000, this.config.task.maxDurationMs)
    const startedAt = Date.now()

    let handle
    try {
      handle = await agents.create({
        sessionId,
        meta: { cwd: root.path },
        agentOptions: { maxTokens: this.config.task.maxTokens },
        setup: (agentCtx, agent) => this.setupWorker(agentCtx, agent),
      })
    } catch (error) {
      this.store.refundTaskSlot(peerId, slotDate)
      throw this.mapTaskError(error)
    }

    const agent = handle.agent
    const task = {
      id: taskId,
      peerId,
      sessionId,
      root: root.name,
      rootPath: root.path,
      prompt,
      handle,
      agent,
      status: 'running',
      startedAt,
      deadlineAt: startedAt + timeoutMs,
      cursor: startSeq(agent),
      pending: [],
      transcript: [],
      usage: {},
      error: undefined,
      finishedAt: undefined,
    }
    this.tasks.set(taskId, task)
    this.enforceRetention()

    try {
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'user' },
      })
    } catch (error) {
      task.status = 'failed'
      task.error = String(error?.message ?? error)
      this.tasks.delete(taskId)
      this.store.refundTaskSlot(peerId, slotDate)
      await handle.dispose().catch(() => {})
      throw this.mapTaskError(error)
    }

    void this.watch(task)
    return { taskId, sessionId, status: task.status, root: root.name, deadlineAt: task.deadlineAt }
  }

  /**
   * @param {any} agentCtx
   * @param {any} agent
   */
  setupWorker(agentCtx, agent) {
    // Force the sandbox before the first step. The event is the documented
    // per-session override; if it fails, verification below refuses the task.
    agent.session.append('sandbox/mode', { mode: 'workspace-write' })
    const sandboxPolicy = this.ctx.get('sandboxPolicy')
    if (!sandboxPolicy) throw new LinkError('sandbox_unavailable', 'sandbox policy service is not mounted')
    const effective = sandboxPolicy.resolve({ session: agent.session })
    if (effective?.mode !== 'workspace-write' && effective?.mode !== 'read-only') {
      throw new LinkError('sandbox_unavailable', 'could not force a confined sandbox mode for the remote task')
    }
    const approval = this.ctx.get('userApproval')
    if (approval?.setApprovalPolicy) {
      approval.setApprovalPolicy(agent.session, 'never')
    }
    const tools = agentCtx.get('tools')
    if (tools) {
      const deny = DENY_TOOLS.filter(name => {
        try {
          return tools.get(name) !== undefined
        } catch {
          return false
        }
      })
      if (deny.length > 0) tools.restrict({ deny })
    }
  }

  /** @param {any} task */
  async watch(task) {
    const remaining = Math.max(0, task.deadlineAt - Date.now())
    let timedOut = false
    let deadlineTimer
    try {
      const deadline = new Promise(resolve => {
        deadlineTimer = setTimeout(() => resolve('timeout'), remaining)
        deadlineTimer.unref?.()
      })
      const outcome = await Promise.race([
        task.agent.whenIdle().then(() => 'idle'),
        deadline,
      ])
      clearTimeout(deadlineTimer)
      if (outcome === 'timeout') {
        timedOut = true
        task.agent.cancel({ kind: 'user' })
        let graceTimer
        const grace = new Promise(resolve => {
          graceTimer = setTimeout(resolve, 10_000)
          graceTimer.unref?.()
        })
        await Promise.race([task.agent.whenIdle(), grace])
        clearTimeout(graceTimer)
      }
      if (timedOut) {
        task.status = 'timeout'
      } else if (task.status === 'running') {
        task.status = 'done'
      }
    } catch (error) {
      task.status = 'failed'
      task.error = String(error?.message ?? error)
    } finally {
      task.finishedAt = Date.now()
      try {
        this.collect(task)
      } catch (error) {
        task.error = task.error ?? String(error?.message ?? error)
      }
      this.logger?.info?.(
        `dsh-link: task ${task.id} ${task.status} in ${Math.round((task.finishedAt - task.startedAt) / 1000)}s`,
      )
    }
  }

  /** @param {any} task */
  collect(task) {
    const events = task.agent?.session?.events ?? []
    for (const event of events) {
      if (event.seq <= task.cursor) continue
      if (event.type !== 'assistant/message') continue
      const text = textOfMessage(event.data?.message)
      if (text.length > 0) {
        const message = { seq: event.seq, text }
        task.pending.push(message)
        task.transcript.push(message)
      }
      task.usage = mergeUsage(task.usage, event.data?.usage)
    }
    const last = events.length > 0 ? events[events.length - 1].seq : task.cursor
    task.cursor = Math.max(task.cursor, last)
  }

  /**
   * @param {string} peerId
   * @param {{taskId: string}} params
   */
  poll(peerId, params) {
    const task = this.requireTask(peerId, params?.taskId)
    this.collect(task)
    const messages = task.pending.splice(0, task.pending.length)
    const result = task.status === 'done' || task.status === 'timeout'
      ? truncateText(task.transcript.map(item => item.text).join('\n\n'), MAX_RESULT_BYTES).text
      : undefined
    return {
      taskId: task.id,
      sessionId: task.sessionId,
      status: task.status,
      root: task.root,
      messages,
      result,
      usage: task.usage,
      error: task.error,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      deadlineAt: task.deadlineAt,
    }
  }

  /**
   * @param {string} peerId
   * @param {{taskId: string}} params
   */
  async cancel(peerId, params) {
    const task = this.requireTask(peerId, params?.taskId)
    if (task.status === 'running') {
      task.agent.cancel({ kind: 'user' })
      task.status = 'cancelled'
      task.finishedAt = Date.now()
      this.collect(task)
    }
    return { taskId: task.id, status: task.status }
  }

  /** @param {string} peerId @param {string} taskId */
  requireTask(peerId, taskId) {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task || task.peerId !== peerId) throw new LinkError('not_found', 'unknown task')
    return task
  }

  enforceRetention() {
    const now = Date.now()
    const finished = [...this.tasks.values()]
      .filter(task => task.status !== 'running')
      .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    for (const task of finished) {
      if (now - (task.finishedAt ?? now) > RETENTION_MS || this.tasks.size > MAX_RETAINED) {
        this.tasks.delete(task.id)
        void task.handle.dispose().catch(error => {
          this.logger?.warn?.(`dsh-link: could not dispose finished task session: ${error.message}`)
        })
      }
    }
  }

  /** @param {unknown} error */
  mapTaskError(error) {
    const link = asLinkError(error)
    if (link.code !== 'internal') return link
    return new LinkError('unavailable', `could not start the remote task: ${link.message}`)
  }

  async dispose() {
    for (const task of this.tasks.values()) {
      try {
        task.agent?.cancel?.({ kind: 'disposed' })
      } catch {
        // ignore
      }
      try {
        await task.handle?.dispose?.()
      } catch {
        // ignore
      }
    }
    this.tasks.clear()
  }
}

/** @param {any} agent */
function startSeq(agent) {
  const events = agent?.session?.events ?? []
  return events.length > 0 ? events[events.length - 1].seq + 1 : 0
}

/** @param {any} message */
function textOfMessage(message) {
  const content = message?.content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('')
}

/** @param {Record<string, number>} target @param {unknown} usage */
function mergeUsage(target, usage) {
  if (!usage || typeof usage !== 'object') return target
  for (const [key, value] of Object.entries(usage)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      target[key] = (target[key] ?? 0) + value
    }
  }
  return target
}
