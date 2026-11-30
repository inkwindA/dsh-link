/**
 * Host RPC dispatcher. Every method maps to one capability, every path is
 * resolved through the root guard, and every filesystem mutation carries the
 * workspace sandbox policy.
 * @module dsh-link/service
 */

import { LinkError } from './errors.js'
import {
  deleteTarget,
  editTextTarget,
  listTarget,
  mapFsError,
  readTextTarget,
  statTarget,
  writeTextTarget,
} from './fsops.js'
import { buildManifest } from './manifest.js'
import { lineWindow } from './util.js'
import { basename, isAbsolute, relative } from 'node:path'
import { randomUUID } from 'node:crypto'

const PROTOCOL = 1

export class LinkService {
  /**
   * @param {{
   *   ctx: any,
   *   config: any,
   *   store: any,
   *   audit: any,
   *   guard: any,
   *   tasks: any,
   *   exec: any,
   *   approvals: any,
   *   serverInfo: () => {name: string, fingerprint: string, address: string},
   *   logger?: {warn: Function},
   * }} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.config = options.config
    this.store = options.store
    this.audit = options.audit
    this.guard = options.guard
    this.tasks = options.tasks
    this.shares = options.shares
    this.exec = options.exec
    this.approvals = options.approvals
    this.serverInfo = options.serverInfo
    this.logger = options.logger
  }

  /**
   * @param {any} peer trusted peer record
   * @param {string} method
   * @param {Record<string, any>} params
   * @param {{signal?: AbortSignal, ip?: string}} [context]
   */
  async handle(peer, method, params, context = {}) {
    const input = params && typeof params === 'object' ? params : {}
    const isShare = method.startsWith('share.')
    const capability = isShare ? undefined : capabilityFor(method)
    if (!isShare) {
      if (!capability) throw new LinkError('unsupported', `unknown method "${method}"`, { status: 501 })
      if (!Array.isArray(peer.grants) || !peer.grants.includes(capability)) {
        throw new LinkError('capability_denied', `peer is not granted the ${capability} capability`)
      }
    }

    switch (method) {
      case 'hello':
        return this.hello(peer)
      case 'ping':
        return { ok: true, time: Date.now() }
      case 'roots.list':
        return this.rootsList()
      case 'session.list':
        return this.sessionList(input, context.signal)
      case 'session.read':
        return this.sessionRead(input, context.signal)
      case 'session.prompt':
        return this.sessionPrompt(input, context.signal)
      case 'share.open':
        return this.shareOpen(peer, input)
      case 'share.read':
        return this.shareRead(peer, input, context.signal)
      case 'share.prompt':
        return this.sharePrompt(peer, input, context.signal)
      case 'fs.stat':
        return this.fsStat(input, context.signal)
      case 'fs.list':
        return this.fsList(input, context.signal)
      case 'fs.read':
        return this.fsRead(input, context.signal)
      case 'fs.write':
        return this.fsWrite(input, context.signal)
      case 'fs.edit':
        return this.fsEdit(input, context.signal)
      case 'fs.delete':
        return this.fsDelete(input, context.signal)
      case 'sync.manifest':
        return this.syncManifest(input, context.signal)
      case 'task.start':
        return this.tasks.start(peer.id, input)
      case 'task.poll':
        return this.tasks.poll(peer.id, input)
      case 'task.cancel':
        return this.tasks.cancel(peer.id, input)
      case 'exec':
        return this.execCommand(peer, input, context)
      case 'approval.status':
        return this.approvalStatus(peer, input)
      case 'audit.tail':
        return this.auditTail(peer, input)
      default:
        throw new LinkError('unsupported', `unknown method "${method}"`, { status: 501 })
    }
  }

  async hello(peer) {
    const info = this.serverInfo()
    const roots = await this.guard.list()
    return {
      protocol: PROTOCOL,
      serverName: this.config.deviceName,
      fingerprint: info.fingerprint,
      address: info.address,
      capabilities: peer.grants,
      roots: roots.map(root => ({ name: root.name, path: root.path, available: root.available })),
      peer: { id: peer.id, name: peer.name, grants: peer.grants },
      time: Date.now(),
    }
  }

  async rootsList() {
    return { roots: await this.guard.list() }
  }

  async fsStat(params, signal) {
    const resolved = await this.guard.resolve(params.path, { root: params.root, signal })
    const info = await statTarget(this.requireFs(), resolved.target)
    return info ? { exists: true, ...info, path: params.path } : { exists: false, path: params.path }
  }

  async fsList(params, signal) {
    const resolved = await this.guard.resolve(params.path, { root: params.root, signal })
    const info = await statTarget(this.requireFs(), resolved.target)
    if (!info) throw new LinkError('not_found', 'directory does not exist')
    if (info.type !== 'directory') throw new LinkError('not_a_file', 'target is not a directory')
    const all = await listTarget(this.requireFs(), resolved.target)
    const entries = all.slice(0, 5000)
    return {
      path: params.path,
      root: resolved.root.name,
      entries,
      truncated: all.length > entries.length,
    }
  }

  async fsRead(params, signal) {
    const resolved = await this.guard.resolve(params.path, { root: params.root, signal })
    const info = await statTarget(this.requireFs(), resolved.target)
    if (!info) throw new LinkError('not_found', 'file does not exist')
    if (info.type !== 'file') throw new LinkError('not_a_file', 'target is not a regular file')
    const { text } = await readTextTarget(this.requireFs(), resolved.target, this.config.limits.maxFileBytes, signal)
    const window = lineWindow(text, params.offset ?? 1, params.limit ?? 2000)
    return {
      path: params.path,
      root: resolved.root.name,
      size: info.size,
      ...window,
    }
  }

  async fsWrite(params, signal) {
    if (typeof params.content !== 'string') throw new LinkError('bad_request', 'content must be a string')
    if (Buffer.byteLength(params.content) > this.config.limits.maxFileBytes) {
      throw new LinkError('too_large', 'content exceeds the file size cap')
    }
    const resolved = await this.guard.resolve(params.path, { root: params.root, forWrite: true, signal })
    const expected = writeIntent(params)
    try {
      const outcome = await writeTextTarget(this.requireFs(), resolved.target, params.content, {
        expected,
        signal,
        policy: this.guard.policy(resolved.root),
      })
      return {
        path: params.path,
        root: resolved.root.name,
        operation: outcome.operation,
        version: serializeVersion(outcome.version),
        bytes: Buffer.byteLength(params.content),
      }
    } catch (error) {
      throw mapFsError(error, resolved.root.path)
    }
  }

  async fsEdit(params, signal) {
    if (typeof params.oldString !== 'string' || params.oldString.length === 0) {
      throw new LinkError('bad_request', 'oldString must be a non-empty string')
    }
    if (typeof params.newString !== 'string') throw new LinkError('bad_request', 'newString must be a string')
    if (Buffer.byteLength(params.oldString) > this.config.limits.maxFileBytes
      || Buffer.byteLength(params.newString) > this.config.limits.maxFileBytes) {
      throw new LinkError('too_large', 'edit strings exceed the file size cap')
    }
    const resolved = await this.guard.resolve(params.path, { root: params.root, forWrite: true, signal })
    const expected = params.expectedVersion !== undefined
      ? { version: params.expectedVersion }
      : undefined
    try {
      const outcome = await editTextTarget(
        this.requireFs(),
        resolved.target,
        { oldString: params.oldString, newString: params.newString, replaceAll: params.replaceAll === true },
        { expected, signal, policy: this.guard.policy(resolved.root) },
      )
      return {
        path: params.path,
        root: resolved.root.name,
        version: serializeVersion(outcome.version),
        before: outcome.before,
        after: outcome.after,
      }
    } catch (error) {
      throw mapFsError(error, resolved.root.path)
    }
  }

  async fsDelete(params, signal) {
    const resolved = await this.guard.resolve(params.path, { root: params.root, forWrite: true, signal })
    const expected = params.expectedVersion !== undefined
      ? { version: params.expectedVersion }
      : undefined
    try {
      await deleteTarget(this.requireFs(), resolved.target, {
        expected,
        signal,
        policy: this.guard.policy(resolved.root),
      })
      return { path: params.path, root: resolved.root.name, deleted: true }
    } catch (error) {
      throw mapFsError(error, resolved.root.path)
    }
  }

  async syncManifest(params, signal) {
    const fs = this.requireFs()
    const resolved = await this.guard.resolve(params.path ?? '.', { root: params.root, signal })
    const info = await statTarget(fs, resolved.target)
    if (!info) throw new LinkError('not_found', 'directory does not exist')
    if (info.type !== 'directory') throw new LinkError('not_a_file', 'manifest root must be a directory')
    const manifest = await buildManifest({
      fs,
      rootTarget: resolved.target,
      exclude: this.config.sync.exclude,
      hashMode: 'hash',
      maxEntries: this.config.limits.maxManifestEntries,
      maxDepth: this.config.limits.maxDepth,
      maxFileBytes: this.config.limits.maxFileBytes,
      signal,
    })
    return {
      root: resolved.root.name,
      path: params.path ?? '.',
      entries: manifest.entries,
      truncated: manifest.truncated,
      tooLarge: manifest.tooLarge,
      unreadable: manifest.unreadable,
    }
  }

  async execCommand(peer, params, context) {
    const payload = {
      command: params.command,
      workdir: params.workdir,
      timeoutMs: params.timeoutMs,
      root: params.root,
    }
    if (this.config.grants.requireApproval.includes('exec')) {
      const approvalId = params.approvalId
      if (approvalId !== undefined) {
        const consumed = this.approvals.consume({
          id: String(approvalId),
          peerId: peer.id,
          capability: 'exec',
          payload,
        })
        if (!consumed) {
          throw new LinkError('approval_required', 'approval is unknown, expired, already used, or for different parameters')
        }
      } else {
        const pending = this.approvals.request({
          peerId: peer.id,
          capability: 'exec',
          payload,
          summary: `exec: ${String(params.command ?? '').slice(0, 200)}`,
        })
        await this.audit?.log?.({
          peerId: peer.id,
          action: 'approval.request',
          capability: 'exec',
          approvalId: pending.id,
          summary: `exec: ${String(params.command ?? '').slice(0, 200)}`,
        })
        return {
          pending: true,
          approvalId: pending.id,
          expiresAt: pending.expiresAt,
          message: 'the host must approve this command with /link approve <id>; retry with approvalId',
        }
      }
    }
    const result = await this.exec.run(payload, { signal: context.signal })
    await this.audit?.log?.({
      peerId: peer.id,
      action: 'exec.run',
      command: String(params.command ?? '').slice(0, 200),
      workdir: result.workdir,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
    })
    return result
  }

  approvalStatus(peer, params) {
    const status = this.approvals.status(String(params.approvalId ?? ''))
    if (status.status === 'unknown') throw new LinkError('not_found', 'unknown approval')
    return status
  }

  async auditTail(peer, params) {
    const count = Math.max(1, Math.min(Number(params.count ?? 50), 200))
    const entries = await this.audit.tail(count * 3)
    return {
      entries: entries.filter(entry => entry.peerId === peer.id).slice(-count),
    }
  }

  /**
   * List top-level sessions whose working directory is inside a configured
   * workspace root. Titles come from the log-backed title projection.
   * @param {Record<string, any>} params
   * @param {AbortSignal | undefined} signal
   */
  async sessionList(params, signal) {
    const query = this.requireSessionQuery()
    const records = await query.listSessions(signal)
    const allowed = []
    for (const record of records) {
      const header = record?.header
      if (!header || typeof header.id !== 'string' || !header.cwd) continue
      if (header.origin === 'subagent') continue
      if (!(await this.sessionAllowed(header.cwd, signal))) continue
      allowed.push(record)
    }
    allowed.sort((left, right) => (right.header.createdAt ?? 0) - (left.header.createdAt ?? 0))
    const selected = allowed.slice(0, 100)
    const titleById = new Map()
    if (selected.length > 0 && typeof query.readTitleSnapshots === 'function') {
      try {
        const results = await query.readTitleSnapshots(selected.map(record => record.header.id), signal)
        for (const result of results) {
          const value = result?.value ?? result
          const id = value?.session?.id
          const title = value?.title?.title
          if (typeof id === 'string' && typeof title === 'string' && title) titleById.set(id, title)
        }
      } catch {
        // Titles are presentation only; fall back to cwd + id.
      }
    }
    return {
      sessions: selected.map(record => {
        const header = record.header
        const cwd = this.displayCwd(header.cwd)
        return {
          id: header.id,
          title: titleById.get(header.id) ?? `${basename(header.cwd) || 'session'} · ${header.id.slice(0, 8)}`,
          cwd,
          live: record.live === true,
          persisted: record.persisted === true,
          createdAt: header.createdAt,
        }
      }),
    }
  }

  /**
   * Read one session's transcript as compact user/assistant/tool entries.
   * @param {Record<string, any>} params
   * @param {AbortSignal | undefined} signal
   */
  async sessionRead(params, signal) {
    return this.readSessionCore(sessionIdOf(params), signal)
  }

  /**
   * Read one allowed session. Callers are responsible for authorization:
   * broad `session` grants or a per-session share token.
   * @param {string} sessionId
   * @param {AbortSignal | undefined} signal
   */
  async readSessionCore(sessionId, signal) {
    const query = this.requireSessionQuery()
    let snapshot
    try {
      snapshot = await query.readSession(sessionId)
    } catch {
      throw new LinkError('not_found', 'session not found')
    }
    const header = snapshot?.session
    if (!header || header.origin === 'subagent' || !(await this.sessionAllowed(header.cwd, signal))) {
      throw new LinkError('not_found', 'session not found')
    }
    const messages = []
    for (const event of snapshot.events ?? []) {
      const message = transcriptMessage(event)
      if (message) messages.push(message)
    }
    return {
      sessionId,
      title: await this.sessionTitle(query, sessionId, signal),
      cwd: this.displayCwd(header.cwd),
      live: this.ctx.sessions?.get?.(sessionId) !== undefined,
      messages: messages.slice(-200),
    }
  }

  /**
   * Send a text prompt to one session. Routes through the host's session
   * controller so cold sessions resume with their recorded preset and the
   * normal model/queue validation.
   * @param {Record<string, any>} params
   * @param {AbortSignal | undefined} signal
   */
  async sessionPrompt(params, signal) {
    const sessionId = sessionIdOf(params)
    const text = typeof params.text === 'string' ? params.text.trim() : ''
    return this.promptSessionCore(sessionId, text, signal)
  }

  /**
   * Send a prompt to one allowed session. Authorization is the caller's
   * responsibility, as with {@link readSessionCore}.
   * @param {string} sessionId
   * @param {string} text
   * @param {AbortSignal | undefined} signal
   */
  async promptSessionCore(sessionId, text, signal) {
    if (!text) throw new LinkError('bad_request', 'text is required')
    if (text.length > 32_000) throw new LinkError('too_large', 'message exceeds 32000 characters')
    const query = this.requireSessionQuery()
    let observation
    try {
      observation = await query.readTitleSnapshot(sessionId, signal)
    } catch {
      throw new LinkError('not_found', 'session not found')
    }
    const header = observation?.session
    if (!header || header.origin === 'subagent' || !(await this.sessionAllowed(header.cwd, signal))) {
      throw new LinkError('not_found', 'session not found')
    }
    const controller = this.ctx.get?.('sessionController')
    if (!controller || typeof controller.prompt !== 'function') {
      throw new LinkError('unsupported', 'session prompt is unavailable on this host', { status: 501 })
    }
    const admission = signal ?? new AbortController().signal
    try {
      const result = await controller.prompt({
        sessionId,
        content: [{ type: 'text', text }],
        requestId: randomUUID(),
      }, admission)
      return { sessionId, accepted: result?.accepted === true }
    } catch (error) {
      throw new LinkError('session_rejected', error instanceof Error ? error.message : String(error), { status: 409 })
    }
  }

  /** @param {any} peer @param {Record<string, any>} params */
  async shareOpen(peer, params) {
    const record = await this.openShareToken(peer, params)
    const query = this.requireSessionQuery()
    let observation
    try {
      observation = await query.readTitleSnapshot(record.sessionId)
    } catch {
      throw new LinkError('share_invalid', 'share session is no longer available', { status: 403 })
    }
    const header = observation?.session
    if (!header || header.origin === 'subagent' || !(await this.sessionAllowed(header.cwd))) {
      throw new LinkError('share_invalid', 'share session is no longer available', { status: 403 })
    }
    return {
      shareId: record.id,
      sessionId: record.sessionId,
      mode: record.mode,
      expiresAt: record.expiresAt,
      title: observation.title?.title,
      cwd: this.displayCwd(header.cwd),
    }
  }

  /** @param {any} peer @param {Record<string, any>} params @param {AbortSignal | undefined} signal */
  async shareRead(peer, params, signal) {
    const record = await this.openShareToken(peer, params)
    return this.readSessionCore(record.sessionId, signal)
  }

  /** @param {any} peer @param {Record<string, any>} params @param {AbortSignal | undefined} signal */
  async sharePrompt(peer, params, signal) {
    const record = await this.openShareToken(peer, params)
    if (record.mode !== 'write') {
      throw new LinkError('forbidden', 'this share is read-only', { status: 403 })
    }
    const text = typeof params.text === 'string' ? params.text.trim() : ''
    return this.promptSessionCore(record.sessionId, text, signal)
  }

  /** @param {any} peer @param {Record<string, any>} params */
  async openShareToken(peer, params) {
    const token = typeof params.token === 'string' ? params.token.trim() : ''
    if (!token) throw new LinkError('share_invalid', 'share token is required', { status: 403 })
    const shares = this.requireShares()
    const record = await shares.open({ token, peerId: peer.id })
    if (!record) throw new LinkError('share_invalid', 'share link is invalid or expired', { status: 403 })
    return record
  }

  requireShares() {
    if (!this.shares || typeof this.shares.open !== 'function') {
      throw new LinkError('unsupported', 'session sharing is unavailable on this host', { status: 501 })
    }
    return this.shares
  }

  /** @param {string | undefined} cwd @param {AbortSignal | undefined} signal */
  async sessionAllowed(cwd, signal) {
    if (typeof cwd !== 'string' || !cwd) return false
    try {
      await this.guard.resolve(cwd, { signal })
      return true
    } catch {
      return false
    }
  }

  /** @param {string} cwd */
  displayCwd(cwd) {
    for (const root of this.guard.roots ?? []) {
      if (typeof root !== 'string') continue
      if (cwd === root) return '.'
      const rel = relative(root, cwd)
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel
    }
    return cwd
  }

  /** @param {any} query @param {string} sessionId @param {AbortSignal | undefined} signal */
  async sessionTitle(query, sessionId, signal) {
    try {
      if (typeof query.readTitle === 'function') {
        const title = await query.readTitle(sessionId, signal)
        return title?.title
      }
      const snapshot = await query.readTitleSnapshot(sessionId, signal)
      return snapshot?.title?.title
    } catch {
      return undefined
    }
  }

  requireSessionQuery() {
    const query = this.ctx.get?.('sessionQuery')
    if (!query || typeof query.listSessions !== 'function' || typeof query.readSession !== 'function') {
      throw new LinkError('unsupported', 'session history is unavailable on this host', { status: 501 })
    }
    return query
  }

  requireFs() {
    const fs = this.ctx.get('fs')
    if (!fs) throw new LinkError('fs_unavailable', 'filesystem service is not mounted')
    return fs
  }
}

/** @param {Record<string, any>} params */
function sessionIdOf(params) {
  const id = typeof params.sessionId === 'string' ? params.sessionId.trim() : ''
  if (!id) throw new LinkError('bad_request', 'sessionId is required')
  return id
}

/** @param {any} content */
function messageText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .map(part => part?.type === 'text' && typeof part.text === 'string' ? part.text : '')
    .filter(Boolean)
    .join('\n')
    .trim()
}

/** @param {any} event */
function transcriptMessage(event) {
  const data = event?.data
  if (!data) return undefined
  const base = { seq: event.seq, time: event.time }
  if (event.type === 'user/message') {
    const kind = data.source?.kind
    if (kind !== undefined && kind !== 'user' && kind !== 'retry') return undefined
    const text = messageText(data.content).slice(0, 8_000)
    return text ? { ...base, role: 'user', text } : undefined
  }
  if (event.type === 'assistant/message') {
    const text = messageText(data.message?.content).slice(0, 8_000)
    return text ? { ...base, role: 'assistant', text, ...(data.interrupted === true ? { interrupted: true } : {}) } : undefined
  }
  if (event.type === 'tool/call') {
    const name = typeof data.name === 'string' ? data.name : 'tool'
    const args = typeof data.arguments === 'string' ? data.arguments.slice(0, 600) : ''
    return { ...base, role: 'tool', text: args ? `${name} ${args}` : name, name, tool: true }
  }
  if (event.type === 'tool/result') {
    const text = messageText(data.message?.content).slice(0, 4_000)
    return {
      ...base,
      role: 'tool',
      text: text || (data.error?.reason ?? 'tool result'),
      tool: true,
      ...(data.message?.isError === true || data.error ? { isError: true } : {}),
    }
  }
  return undefined
}

/** @param {string} method */
export function capabilityFor(method) {
  switch (method) {
    case 'hello':
    case 'ping':
    case 'roots.list':
    case 'fs.stat':
    case 'fs.list':
    case 'fs.read':
    case 'approval.status':
    case 'audit.tail':
      return 'read'
    case 'session.list':
    case 'session.read':
      return 'session'
    case 'session.prompt':
      return 'session.send'
    case 'fs.write':
    case 'fs.edit':
    case 'fs.delete':
      return 'write'
    case 'sync.manifest':
      return 'sync'
    case 'task.start':
    case 'task.poll':
    case 'task.cancel':
      return 'task'
    case 'exec':
      return 'exec'
    default:
      return undefined
  }
}

/** @param {Record<string, any>} params */
function writeIntent(params) {
  if (params.create === true) return { kind: 'createIfAbsent' }
  if (params.expectedVersion !== undefined) {
    return { kind: 'replaceIfVersion', version: params.expectedVersion }
  }
  return undefined
}

/** @param {unknown} version */
function serializeVersion(version) {
  if (version === undefined || version === null) return undefined
  if (typeof version === 'string' || typeof version === 'number') return version
  try {
    return JSON.parse(JSON.stringify(version))
  } catch {
    return String(version)
  }
}
