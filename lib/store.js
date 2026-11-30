/**
 * Plugin-owned state (peers, trusted controllers, sync bases, task counters).
 *
 * Secrets never live here. They are stored through the credential service as
 * `grant` records under `dsh-link/peer-<id>`; this module only keeps metadata
 * that is safe to read and log.
 * @module dsh-link/store
 */

import { renameSync } from 'node:fs'
import { dirname } from 'node:path'
import { LinkError } from './errors.js'
import {
  ensureDir,
  randomId,
  readJsonFileSync,
  writeFileAtomic,
} from './util.js'

const STATE_VERSION = 1
const SECRET_TTL_MS = 30_000

/** @returns {Record<string, any>} */
function emptyState() {
  return {
    version: STATE_VERSION,
    deviceId: undefined,
    deviceName: undefined,
    peers: {},
    trusted: {},
    defaultPeer: null,
    syncBases: {},
    taskUsage: {},
  }
}

export class LinkStore {
  /**
   * @param {{path: string, deviceName?: string, logger?: {warn: Function, info?: Function}}} options
   */
  constructor(options) {
    this.path = options.path
    this.defaultDeviceName = options.deviceName
    this.logger = options.logger
    /** @type {Record<string, any>} */
    this.state = emptyState()
    /** @type {Promise<void>} */
    this.writeQueue = Promise.resolve()
    this.loaded = false
  }

  load() {
    let parsed
    try {
      parsed = readJsonFileSync(this.path)
    } catch (error) {
      const backup = `${this.path}.corrupt-${Date.now()}`
      try {
        // Keep the damaged file for inspection instead of silently deleting it.
        renameSync(this.path, backup)
      } catch {
        // ignore: a failed backup must not block startup
      }
      this.logger?.warn?.(`dsh-link: state file was unreadable (${error.message}); moved to ${backup}`)
      parsed = undefined
    }
    if (parsed && typeof parsed === 'object') {
      this.state = { ...emptyState(), ...parsed }
      this.state.peers = objectOr(parsed.peers)
      this.state.trusted = objectOr(parsed.trusted)
      this.state.syncBases = objectOr(parsed.syncBases)
      this.state.taskUsage = objectOr(parsed.taskUsage)
    }
    this.state.version = STATE_VERSION
    if (typeof this.state.deviceId !== 'string' || this.state.deviceId.length === 0) {
      this.state.deviceId = randomId('d')
    }
    if (typeof this.state.deviceName !== 'string' || this.state.deviceName.length === 0) {
      this.state.deviceName = this.defaultDeviceName ?? 'dsh-link'
    }
    this.loaded = true
    this.save()
    return this.state
  }

  /** Queue a durable write; failures are logged, not thrown at callers. */
  save() {
    const snapshot = JSON.stringify(this.state, null, 2)
    const path = this.path
    this.writeQueue = this.writeQueue
      .then(async () => {
        await ensureDir(dirname(path))
        await writeFileAtomic(path, snapshot, 0o600)
      })
      .catch(error => {
        this.logger?.warn?.(`dsh-link: could not persist state: ${error.message}`)
      })
    return this.writeQueue
  }

  get deviceId() {
    return this.state.deviceId
  }

  get deviceName() {
    return this.state.deviceName
  }

  /** @param {string} [name] */
  setDeviceName(name) {
    if (typeof name === 'string' && name.length > 0) {
      this.state.deviceName = name
      this.save()
    }
  }

  listPeers() {
    return Object.values(this.state.peers)
  }

  /**
   * Resolve by id or display name; omitted selects the default peer.
   * @param {string | undefined} ref
   */
  getPeer(ref) {
    if (typeof ref === 'string' && ref.length > 0) {
      const direct = this.state.peers[ref]
      if (direct) return direct
      const lower = ref.toLowerCase()
      return this.listPeers().find(peer => String(peer.name ?? '').toLowerCase() === lower)
        ?? this.listPeers().find(peer => String(peer.id).toLowerCase().startsWith(lower))
    }
    if (this.state.defaultPeer && this.state.peers[this.state.defaultPeer]) {
      return this.state.peers[this.state.defaultPeer]
    }
    const peers = this.listPeers()
    return peers.length === 1 ? peers[0] : undefined
  }

  /** @param {Record<string, any>} peer */
  addPeer(peer) {
    this.state.peers[peer.id] = peer
    if (!this.state.defaultPeer) this.state.defaultPeer = peer.id
    this.save()
    return peer
  }

  /** @param {string} id */
  removePeer(id) {
    delete this.state.peers[id]
    delete this.state.syncBases[id]
    delete this.state.taskUsage[id]
    if (this.state.defaultPeer === id) {
      const remaining = Object.keys(this.state.peers)
      this.state.defaultPeer = remaining[0] ?? null
    }
    this.save()
  }

  /** @param {string} id */
  setDefaultPeer(id) {
    if (!this.state.peers[id]) throw new LinkError('not_found', 'unknown peer')
    this.state.defaultPeer = id
    this.save()
  }

  /** @param {string} id @param {Record<string, unknown>} patch */
  updatePeer(id, patch) {
    const peer = this.state.peers[id]
    if (!peer) return
    Object.assign(peer, patch)
    this.save()
  }

  listTrusted() {
    return Object.values(this.state.trusted)
  }

  /** @param {string} id */
  getTrusted(id) {
    const record = this.state.trusted[id]
    if (!record || record.revokedAt) return undefined
    return record
  }

  /** @param {Record<string, any>} peer */
  addTrusted(peer) {
    this.state.trusted[peer.id] = peer
    this.save()
    return peer
  }

  /** @param {string} id */
  removeTrusted(id) {
    delete this.state.trusted[id]
    this.save()
  }

  /** @param {string} peerId */
  getSyncBase(peerId) {
    return this.state.syncBases[peerId]
  }

  /** @param {string} peerId @param {{root: string, entries: Record<string, unknown>, updatedAt: number}} base */
  setSyncBase(peerId, base) {
    this.state.syncBases[peerId] = base
    this.save()
  }

  /**
   * Count one task against the peer's daily quota.
   * @param {string} peerId
   * @param {number} dailyLimit
   * @param {Date} [now]
   */
  takeTaskSlot(peerId, dailyLimit, now = new Date()) {
    const date = now.toISOString().slice(0, 10)
    const current = this.state.taskUsage[peerId] ?? { date, count: 0 }
    if (current.date !== date) {
      current.date = date
      current.count = 0
    }
    if (current.count >= dailyLimit) {
      return { allowed: false, used: current.count, date }
    }
    current.count += 1
    this.state.taskUsage[peerId] = current
    this.save()
    return { allowed: true, used: current.count, date }
  }

  /**
   * Return a slot reserved by takeTaskSlot when the task never started.
   * @param {string} peerId
   * @param {string} date
   */
  refundTaskSlot(peerId, date) {
    const current = this.state.taskUsage[peerId]
    if (!current || current.date !== date || current.count <= 0) return
    current.count -= 1
    this.save()
  }
}

export class SecretStore {
  /**
   * @param {{ctx: any, logger?: {warn: Function}}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.logger = options.logger
    /** @type {Map<string, {payload: any, at: number}>} */
    this.cache = new Map()
  }

  get available() {
    return typeof this.credentials()?.readRecord === 'function'
  }

  credentials() {
    return this.ctx.get?.('credentials')
  }

  /** @param {string} peerId */
  key(peerId) {
    return `dsh-link/peer-${peerId}`
  }

  /** @param {unknown} key */
  invalidate(key) {
    if (typeof key !== 'string') return
    const prefix = 'dsh-link/peer-'
    if (key.startsWith(prefix)) this.cache.delete(key.slice(prefix.length))
  }

  /**
   * @param {string} peerId
   * @returns {Promise<{secret: string, keyId: string, side?: string} | undefined>}
   */
  async read(peerId) {
    const credentials = this.credentials()
    if (!credentials) throw new LinkError('credentials_unavailable', 'credential service is not mounted')
    const cached = this.cache.get(peerId)
    const now = Date.now()
    if (cached && now - cached.at < SECRET_TTL_MS) return cached.payload
    const record = await credentials.readRecord(this.key(peerId))
    if (!record || record.kind !== 'grant') return undefined
    const payload = record.payload
    if (!payload || typeof payload.secret !== 'string' || typeof payload.keyId !== 'string') return undefined
    this.cache.set(peerId, { payload, at: now })
    return payload
  }

  /** @param {string} peerId @param {{secret: string, keyId: string, side?: string}} payload */
  async write(peerId, payload) {
    const credentials = this.credentials()
    if (!credentials) throw new LinkError('credentials_unavailable', 'credential service is not mounted')
    await credentials.modifyRecord(this.key(peerId), async () => ({
      kind: 'grant',
      payload,
    }))
    this.cache.delete(peerId)
  }

  /** @param {string} peerId */
  async delete(peerId) {
    const credentials = this.credentials()
    if (!credentials) return
    await credentials.deleteRecord(this.key(peerId))
    this.cache.delete(peerId)
  }
}

/** @param {unknown} value */
function objectOr(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}
