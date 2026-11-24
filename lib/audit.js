/**
 * Append-only JSONL audit log with size rotation. Entries never contain file
 * contents or secret values; they do contain peer ids, source addresses,
 * method names, relative paths, outcomes, and durations.
 * @module dsh-link/audit
 */

import { promises as fsp } from 'node:fs'
import { dirname } from 'node:path'
import { ensureDir } from './util.js'

export class AuditLog {
  /**
   * @param {{path: string, maxBytes?: number, keep?: number, logger?: {warn: Function}}} options
   */
  constructor(options) {
    this.path = options.path
    this.maxBytes = options.maxBytes ?? 10 * 1024 * 1024
    this.keep = options.keep ?? 5
    this.logger = options.logger
    /** @type {Promise<void>} */
    this.queue = Promise.resolve()
  }

  /**
   * @param {Record<string, unknown>} entry
   */
  log(entry) {
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`
    this.queue = this.queue
      .then(() => this.append(line))
      .catch(error => {
        this.logger?.warn?.(`dsh-link: audit write failed: ${error.message}`)
      })
    return this.queue
  }

  /** @param {string} line */
  async append(line) {
    await ensureDir(dirname(this.path))
    await this.rotateIfNeeded()
    await fsp.appendFile(this.path, line, { mode: 0o600 })
  }

  async rotateIfNeeded() {
    let size = 0
    try {
      size = (await fsp.stat(this.path)).size
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    if (size < this.maxBytes) return
    for (let index = this.keep - 1; index >= 1; index -= 1) {
      const from = `${this.path}.${index}`
      const to = `${this.path}.${index + 1}`
      try {
        await fsp.rename(from, to)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    try {
      await fsp.rename(this.path, `${this.path}.1`)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }

  /**
   * Return the last `count` parsed entries.
   * @param {number} [count]
   */
  async tail(count = 50) {
    await this.flush()
    let handle
    try {
      handle = await fsp.open(this.path, 'r')
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    try {
      const { size } = await handle.stat()
      const window = Math.min(size, 256 * 1024)
      const buffer = Buffer.alloc(window)
      await handle.read(buffer, 0, window, size - window)
      const lines = buffer.toString('utf8').split('\n').filter(Boolean)
      const entries = []
      for (const line of lines.slice(-Math.max(1, Math.min(count, 500)))) {
        try {
          entries.push(JSON.parse(line))
        } catch {
          // A partial first line from the read window is expected; skip it.
        }
      }
      return entries
    } finally {
      await handle.close()
    }
  }

  /** Wait for queued writes, then flush the underlying descriptor. */
  async flush() {
    await this.queue
  }
}
