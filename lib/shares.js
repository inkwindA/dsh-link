/**
 * Per-session share links. A token authorizes one remote session only, is
 * bound to one trusted controller, and expires. Tokens are stored hashed; the
 * plaintext exists only in the returned link.
 * @module dsh-link/shares
 */

import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { b64u, ensureDir, randomId, readJsonFile, sha256Hex, writeFileAtomic } from './util.js'
import { LinkError } from './errors.js'

const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MIN_TTL_MS = 60 * 1000

export class ShareStore {
  /**
   * @param {{path: string, ttlMs?: number, logger?: {warn: Function}}} options
   */
  constructor(options) {
    this.path = options.path
    this.defaultTtlMs = options.ttlMs ?? 24 * 60 * 60 * 1000
    this.logger = options.logger
    /** @type {Record<string, any>[]} */
    this.records = []
    this.writeQueue = Promise.resolve()
    this.ready = this.load()
  }

  async load() {
    try {
      const parsed = await readJsonFile(this.path)
      if (parsed && Array.isArray(parsed.shares)) {
        this.records = parsed.shares.filter(record => record && typeof record.tokenHash === 'string')
        this.prune()
      }
    } catch (error) {
      this.logger?.warn?.(`dsh-link: could not read share store: ${String(error)}`)
    }
  }

  prune() {
    const now = Date.now()
    const cutoff = now - 7 * 24 * 60 * 60 * 1000
    this.records = this.records.filter(record => {
      if (record.expiresAt > now && record.revokedAt === undefined) return true
      return (record.revokedAt ?? record.expiresAt) > cutoff
    })
  }

  /**
   * @param {{sessionId: string, peerId: string, mode?: 'read'|'write', ttlMs?: number}} input
   */
  async create(input) {
    await this.ready
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
    const peerId = typeof input.peerId === 'string' ? input.peerId.trim() : ''
    if (!sessionId) throw new LinkError('bad_request', 'sessionId is required')
    if (!peerId) throw new LinkError('bad_request', 'peerId is required')
    const mode = input.mode === 'read' ? 'read' : input.mode === 'write' ? 'write' : undefined
    if (!mode) throw new LinkError('bad_request', 'mode must be read or write')
    const ttlMs = Math.max(MIN_TTL_MS, Math.min(Number(input.ttlMs ?? this.defaultTtlMs), MAX_TTL_MS))
    const token = b64u(randomBytes(24))
    const now = Date.now()
    const record = {
      id: randomId('s'),
      tokenHash: sha256Hex(token),
      sessionId,
      peerId,
      mode,
      createdAt: now,
      expiresAt: now + ttlMs,
    }
    this.records.push(record)
    this.prune()
    await this.save()
    return { record: publicRecord(record), token }
  }

  /** @param {{token: string, peerId: string}} input */
  async open(input) {
    await this.ready
    const token = typeof input.token === 'string' ? input.token : ''
    if (!token) return undefined
    const hash = sha256Hex(token)
    const record = this.records.find(item => item.tokenHash === hash)
    if (!record) return undefined
    if (record.peerId !== input.peerId) return undefined
    if (record.revokedAt !== undefined) return undefined
    if (record.expiresAt <= Date.now()) return undefined
    record.lastUsedAt = Date.now()
    return publicRecord(record)
  }

  async list() {
    await this.ready
    return this.records.map(publicRecord)
  }

  async revoke(id) {
    await this.ready
    const record = this.records.find(item => item.id === id)
    if (!record) return undefined
    if (record.revokedAt === undefined) {
      record.revokedAt = Date.now()
      await this.save()
    }
    return publicRecord(record)
  }

  async save() {
    const payload = JSON.stringify({ version: 1, shares: this.records }, null, 2)
    this.writeQueue = this.writeQueue.then(async () => {
      await ensureDir(dirname(this.path))
      await writeFileAtomic(this.path, payload, 0o600)
    })
    await this.writeQueue
  }
}

/** @param {string} stateFile */
export function shareFilePath(stateFile) {
  return join(dirname(stateFile), 'shares.json')
}

/** @param {Record<string, any>} record */
export function publicRecord(record) {
  return {
    id: record.id,
    sessionId: record.sessionId,
    peerId: record.peerId,
    mode: record.mode,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    ...(record.lastUsedAt === undefined ? {} : { lastUsedAt: record.lastUsedAt }),
    ...(record.revokedAt === undefined ? {} : { revokedAt: record.revokedAt }),
  }
}
