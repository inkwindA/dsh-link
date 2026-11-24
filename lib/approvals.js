/**
 * Host-side approval queue for high-impact capabilities. An approval is bound
 * to the exact payload digest and is single-use, so approving one command can
 * never authorize a different one.
 * @module dsh-link/approvals
 */

import { LinkError } from './errors.js'
import { randomId, sha256Hex, stableStringify } from './util.js'

export class ApprovalQueue {
  /**
   * @param {{ttlMs?: number, logger?: {info?: Function}, onChange?: Function}} [options]
   */
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? 5 * 60 * 1000
    this.onChange = options.onChange
    /** @type {Map<string, any>} */
    this.entries = new Map()
  }

  /**
   * @param {{peerId: string, capability: string, payload: unknown, summary: string}} request
   */
  request(request) {
    this.sweep()
    const id = randomId('a')
    const now = Date.now()
    const entry = {
      id,
      peerId: request.peerId,
      capability: request.capability,
      payload: request.payload,
      payloadHash: payloadDigest(request.payload),
      summary: request.summary,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      status: 'pending',
    }
    this.entries.set(id, entry)
    this.onChange?.()
    return { id, expiresAt: entry.expiresAt, payloadHash: entry.payloadHash }
  }

  /** @param {string} id */
  approve(id) {
    const entry = this.requireLive(id)
    if (entry.status !== 'pending') throw new LinkError('conflict', `approval is already ${entry.status}`)
    entry.status = 'approved'
    entry.decidedAt = Date.now()
    this.onChange?.()
    return entry
  }

  /** @param {string} id */
  deny(id) {
    const entry = this.requireLive(id)
    if (entry.status !== 'pending') throw new LinkError('conflict', `approval is already ${entry.status}`)
    entry.status = 'denied'
    entry.decidedAt = Date.now()
    this.onChange?.()
    return entry
  }

  /** @param {string} id */
  status(id) {
    this.sweep()
    const entry = this.entries.get(id)
    if (!entry) return { status: 'unknown' }
    return {
      status: entry.status,
      capability: entry.capability,
      summary: entry.summary,
      expiresAt: entry.expiresAt,
    }
  }

  list() {
    this.sweep()
    return [...this.entries.values()]
      .filter(entry => entry.status === 'pending')
      .map(entry => ({
        id: entry.id,
        peerId: entry.peerId,
        capability: entry.capability,
        summary: entry.summary,
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
      }))
  }

  /**
   * Consume an approval for one exact payload. Returns false when the id is
   * unknown, not approved, expired, belongs to another peer or capability, or
   * was issued for different bytes.
   * @param {{id: string, peerId: string, capability: string, payload: unknown}} request
   */
  consume(request) {
    this.sweep()
    const entry = this.entries.get(String(request.id ?? ''))
    if (!entry) return false
    if (entry.peerId !== request.peerId || entry.capability !== request.capability) return false
    if (entry.status !== 'approved') return false
    if (entry.expiresAt <= Date.now()) return false
    if (entry.payloadHash !== payloadDigest(request.payload)) return false
    this.entries.delete(entry.id)
    this.onChange?.()
    return true
  }

  /** @param {string} id */
  requireLive(id) {
    this.sweep()
    const entry = this.entries.get(String(id))
    if (!entry) throw new LinkError('not_found', 'unknown or expired approval')
    if (entry.expiresAt <= Date.now()) throw new LinkError('not_found', 'approval has expired')
    return entry
  }

  sweep() {
    const now = Date.now()
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now && entry.status === 'pending') entry.status = 'expired'
      if (entry.expiresAt + 60_000 <= now) this.entries.delete(id)
    }
  }

  dispose() {
    this.entries.clear()
  }
}

/** @param {unknown} payload */
export function payloadDigest(payload) {
  return sha256Hex(stableStringify(payload))
}
