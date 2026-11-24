/**
 * Recursive manifest builder over `ctx.fs`. It only lists directories and
 * hashes regular files up to the configured cap; it never follows a symlink out
 * of the root because directory entries come from the resolved root target.
 * @module dsh-link/manifest
 */

import { isExcluded, sha256Hex } from './util.js'

/**
 * @param {{
 *   fs: any,
 *   rootTarget: any,
 *   exclude?: string[],
 *   hashMode?: 'auto' | 'hash',
 *   reuse?: Record<string, {size?: number, version?: unknown, sha256?: string}>,
 *   maxEntries?: number,
 *   maxDepth?: number,
 *   maxFileBytes?: number,
 *   signal?: AbortSignal,
 * }} options
 */
export async function buildManifest(options) {
  const fs = options.fs
  const exclude = options.exclude ?? []
  const hashMode = options.hashMode ?? 'auto'
  const reuse = options.reuse ?? {}
  const maxEntries = options.maxEntries ?? 50_000
  const maxDepth = options.maxDepth ?? 32
  const maxFileBytes = options.maxFileBytes ?? 4 * 1024 * 1024
  const signal = options.signal
  const entries = []
  let truncated = false
  let tooLarge = 0
  let unreadable = 0

  /** @type {{rel: string, target: any, depth: number}[]} */
  const stack = [{ rel: '', target: options.rootTarget, depth: 0 }]
  while (stack.length > 0) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    const directory = stack.pop()
    const children = await fs.listDir(directory.target)
    for (const child of children) {
      const rel = directory.rel ? `${directory.rel}/${child.name}` : child.name
      const isDirectory = child.type === 'directory'
      if (isExcluded(exclude, rel, isDirectory)) continue
      if (isDirectory) {
        if (directory.depth + 1 <= maxDepth) {
          stack.push({ rel, target: child.target, depth: directory.depth + 1 })
        }
        continue
      }
      if (child.type !== 'file') continue
      const entry = {
        path: rel,
        type: 'file',
        size: child.size,
        version: safeVersion(child.version),
      }
      const prior = reuse[rel]
      if (
        hashMode === 'auto'
        && prior
        && typeof prior.sha256 === 'string'
        && prior.size === child.size
        && String(prior.version) === String(entry.version)
      ) {
        entry.sha256 = prior.sha256
      } else if (typeof child.size === 'number' && child.size > maxFileBytes) {
        entry.skipped = 'too_large'
        tooLarge += 1
      } else {
        try {
          const bytes = await fs.readBytes(child.target, signal, maxFileBytes)
          entry.sha256 = sha256Hex(bytes)
          entry.size = bytes.length
        } catch (error) {
          entry.skipped = 'unreadable'
          entry.reason = String(error?.message ?? error).slice(0, 200)
          unreadable += 1
        }
      }
      entries.push(entry)
      if (entries.length >= maxEntries) {
        truncated = true
        return { entries: sortEntries(entries), truncated, tooLarge, unreadable }
      }
    }
  }
  return { entries: sortEntries(entries), truncated, tooLarge, unreadable }
}

/** @param {{path: string}[]} entries */
function sortEntries(entries) {
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** @param {unknown} value */
export function safeVersion(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return String(value)
  }
}
