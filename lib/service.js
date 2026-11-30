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
    const capability = capabilityFor(method)
    if (!capability) throw new LinkError('unsupported', `unknown method "${method}"`, { status: 501 })
    if (!Array.isArray(peer.grants) || !peer.grants.includes(capability)) {
      throw new LinkError('capability_denied', `peer is not granted the ${capability} capability`)
    }

    switch (method) {
      case 'hello':
        return this.hello(peer)
      case 'ping':
        return { ok: true, time: Date.now() }
      case 'roots.list':
        return this.rootsList()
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

  requireFs() {
    const fs = this.ctx.get('fs')
    if (!fs) throw new LinkError('fs_unavailable', 'filesystem service is not mounted')
    return fs
  }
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
