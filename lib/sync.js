/**
 * Pure sync planning and application. `planSync` decides what to copy given
 * three manifests (local, remote, last-synced base); `applyPlan` performs the
 * decided copies through injected local/remote adapters.
 * @module dsh-link/sync
 */

/**
 * @typedef {{path: string, type?: string, size?: number, version?: unknown, sha256?: string, skipped?: string}} Entry
 * @typedef {{sha256?: string, size?: number, version?: unknown}} BaseEntry
 * @typedef {{op: 'put' | 'delete' | 'backup', direction: 'push' | 'pull', path: string, reason?: string}} Op
 */

/**
 * @param {Entry[]} localEntries
 * @param {Entry[]} remoteEntries
 * @param {Record<string, BaseEntry>} base
 * @param {{direction?: 'push' | 'pull' | 'both', allowDelete?: boolean, conflictPolicy?: 'fail' | 'keep-both' | 'prefer-local' | 'prefer-remote', stamp?: string}} [options]
 */
export function planSync(localEntries, remoteEntries, base, options = {}) {
  const direction = options.direction ?? 'both'
  if (!['push', 'pull', 'both'].includes(direction)) throw new Error('invalid sync direction')
  const allowDelete = options.allowDelete === true
  const conflictPolicy = options.conflictPolicy ?? 'fail'
  const stamp = options.stamp ?? String(Date.now())
  const local = toMap(localEntries)
  const remote = toMap(remoteEntries)

  /** @type {Op[]} */
  const ops = []
  /** @type {{path: string, reason: string, local?: Entry, remote?: Entry}[]} */
  const conflicts = []
  /** @type {{path: string, reason: string}[]} */
  const skipped = []
  const stats = { add: 0, update: 0, delete: 0, conflict: 0, skipped: 0 }

  const paths = new Set([...local.keys(), ...remote.keys(), ...Object.keys(base ?? {})])
  for (const path of [...paths].sort()) {
    const left = local.get(path)
    const right = remote.get(path)
    const ancestor = base?.[path]

    if (direction === 'push') {
      planOneWay({ path, source: left, target: right, direction: 'push', allowDelete, ops, skipped, stats })
      continue
    }
    if (direction === 'pull') {
      planOneWay({ path, source: right, target: left, direction: 'pull', allowDelete, ops, skipped, stats })
      continue
    }

    planTwoWay({
      path,
      left,
      right,
      base: ancestor,
      allowDelete,
      conflictPolicy,
      stamp,
      ops,
      conflicts,
      skipped,
      stats,
    })
  }

  stats.conflict = conflicts.length
  stats.skipped = skipped.length
  const priority = { backup: 0, delete: 1, put: 2 }
  ops.sort((a, b) => priority[a.op] - priority[b.op] || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { ops, conflicts, skipped, stats, direction, allowDelete, conflictPolicy }
}

/**
 * @param {{
 *   path: string,
 *   source?: Entry,
 *   target?: Entry,
 *   direction: 'push' | 'pull',
 *   allowDelete: boolean,
 *   ops: Op[],
 *   skipped: {path: string, reason: string}[],
 *   stats: {add: number, update: number, delete: number, conflict: number, skipped: number},
 * }} input
 */
function planOneWay(input) {
  const { path, source, target, direction } = input
  if (source && !target) {
    input.ops.push({ op: 'put', direction, path, reason: 'missing-target' })
    input.stats.add += 1
    return
  }
  if (!source && target) {
    if (!input.allowDelete) {
      input.skipped.push({ path, reason: 'delete-disabled' })
      return
    }
    input.ops.push({ op: 'delete', direction, path, reason: 'missing-source' })
    input.stats.delete += 1
    return
  }
  if (source && target && !sameEntry(source, target)) {
    input.ops.push({ op: 'put', direction, path, reason: 'content-differs' })
    input.stats.update += 1
  }
}

/**
 * @param {{
 *   path: string,
 *   left?: Entry,
 *   right?: Entry,
 *   base?: BaseEntry,
 *   allowDelete: boolean,
 *   conflictPolicy: string,
 *   stamp: string,
 *   ops: Op[],
 *   conflicts: {path: string, reason: string, local?: Entry, remote?: Entry}[],
 *   skipped: {path: string, reason: string}[],
 *   stats: {add: number, update: number, delete: number, conflict: number, skipped: number},
 * }} input
 */
function planTwoWay(input) {
  const { path, left, right, base } = input

  if (left && right && sameEntry(left, right)) return
  if (!left && !right) return

  if (!base) {
    if (left && right) {
      resolveConflict(input, 'both-added')
      return
    }
    if (left) {
      input.ops.push({ op: 'put', direction: 'push', path, reason: 'remote-missing' })
      input.stats.add += 1
      return
    }
    input.ops.push({ op: 'put', direction: 'pull', path, reason: 'local-missing' })
    input.stats.add += 1
    return
  }

  const leftState = !left ? 'deleted' : sameEntry(left, base) ? 'same' : 'changed'
  const rightState = !right ? 'deleted' : sameEntry(right, base) ? 'same' : 'changed'

  if (leftState === 'same' && rightState === 'same') return

  if (leftState === 'same' && rightState === 'changed') {
    input.ops.push({ op: 'put', direction: 'pull', path, reason: 'remote-changed' })
    input.stats.update += 1
    return
  }
  if (leftState === 'changed' && rightState === 'same') {
    input.ops.push({ op: 'put', direction: 'push', path, reason: 'local-changed' })
    input.stats.update += 1
    return
  }
  if (leftState === 'same' && rightState === 'deleted') {
    if (!input.allowDelete) {
      input.skipped.push({ path, reason: 'delete-disabled' })
      return
    }
    input.ops.push({ op: 'delete', direction: 'pull', path, reason: 'remote-deleted' })
    input.stats.delete += 1
    return
  }
  if (leftState === 'deleted' && rightState === 'same') {
    if (!input.allowDelete) {
      input.skipped.push({ path, reason: 'delete-disabled' })
      return
    }
    input.ops.push({ op: 'delete', direction: 'push', path, reason: 'local-deleted' })
    input.stats.delete += 1
    return
  }
  if (leftState === 'deleted' && rightState === 'deleted') return
  if (leftState === 'changed' && rightState === 'changed' && left && right && sameEntry(left, right)) return

  resolveConflict(input, `${leftState}/${rightState}`)
}

/** @param {any} input @param {string} reason */
function resolveConflict(input, reason) {
  const { path, left, right, ops } = input
  if (input.conflictPolicy === 'prefer-local') {
    if (left) {
      ops.push({ op: 'put', direction: 'push', path, reason: 'prefer-local' })
      input.stats.update += 1
    } else if (right && input.allowDelete) {
      ops.push({ op: 'delete', direction: 'push', path, reason: 'prefer-local-delete' })
      input.stats.delete += 1
    } else {
      input.skipped.push({ path, reason: 'prefer-local-needs-delete' })
    }
    return
  }
  if (input.conflictPolicy === 'prefer-remote') {
    if (right) {
      ops.push({ op: 'put', direction: 'pull', path, reason: 'prefer-remote' })
      input.stats.update += 1
    } else if (left && input.allowDelete) {
      ops.push({ op: 'delete', direction: 'pull', path, reason: 'prefer-remote-delete' })
      input.stats.delete += 1
    } else {
      input.skipped.push({ path, reason: 'prefer-remote-needs-delete' })
    }
    return
  }
  if (input.conflictPolicy === 'keep-both') {
    if (left) ops.push({ op: 'backup', direction: 'push', path, reason: 'conflict-copy' })
    if (right) ops.push({ op: 'backup', direction: 'pull', path, reason: 'conflict-copy' })
    input.conflicts.push({ path, reason, local: left, remote: right, resolution: 'keep-both', suffix: input.stamp })
    return
  }
  input.conflicts.push({ path, reason, local: left, remote: right })
}

/** @param {Entry[]} entries */
function toMap(entries) {
  const map = new Map()
  for (const entry of entries ?? []) {
    if (entry && typeof entry.path === 'string') map.set(entry.path, entry)
  }
  return map
}

/** @param {Entry} a @param {Entry | BaseEntry} b */
export function sameEntry(a, b) {
  if (!a || !b) return false
  if (typeof a.sha256 === 'string' && typeof b.sha256 === 'string') return a.sha256 === b.sha256
  if (typeof a.version !== 'undefined' && typeof b.version !== 'undefined') {
    return String(a.version) === String(b.version) && a.size === b.size
  }
  return false
}

/**
 * Execute a plan through injected adapters. Backups run first so a later put
 * cannot destroy the losing side of a conflict.
 *
 * @param {{
 *   plan: ReturnType<typeof planSync>,
 *   local: {read(path: string): Promise<string>, write(path: string, content: string): Promise<void>, delete(path: string): Promise<void>},
 *   remote: {read(path: string): Promise<string>, write(path: string, content: string): Promise<void>, delete(path: string): Promise<void>},
 *   suffix?: string,
 *   signal?: AbortSignal,
 *   onProgress?: (event: {path: string, op: string, direction: string, ok: boolean, error?: string}) => void,
 * }} options
 */
export async function applyPlan(options) {
  const { plan, local, remote } = options
  const suffix = options.suffix ?? new Date().toISOString().replace(/[:.]/g, '-')
  let applied = 0
  let bytes = 0
  /** @type {{path: string, op: string, direction: string, error: string}[]} */
  const failed = []
  for (const op of plan.ops) {
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('aborted')
    try {
      if (op.op === 'put') {
        const source = op.direction === 'push' ? local : remote
        const target = op.direction === 'push' ? remote : local
        const content = await source.read(op.path)
        bytes += Buffer.byteLength(content)
        await target.write(op.path, content)
      } else if (op.op === 'delete') {
        const target = op.direction === 'push' ? remote : local
        await target.delete(op.path)
      } else if (op.op === 'backup') {
        const source = op.direction === 'push' ? local : remote
        const target = op.direction === 'push' ? remote : local
        const content = await source.read(op.path)
        bytes += Buffer.byteLength(content)
        await target.write(`${op.path}.conflict-${suffix}`, content)
      } else {
        throw new Error(`unknown sync op ${op.op}`)
      }
      applied += 1
      options.onProgress?.({ path: op.path, op: op.op, direction: op.direction, ok: true })
    } catch (error) {
      const message = String(error?.message ?? error)
      failed.push({ path: op.path, op: op.op, direction: op.direction, error: message })
      options.onProgress?.({ path: op.path, op: op.op, direction: op.direction, ok: false, error: message })
    }
  }
  return { applied, failed, bytes, suffix }
}

/**
 * Fold the applied plan into a new base manifest. Only successful operations
 * update the base; failures keep the previous entry so the next plan retries.
 * @param {Record<string, BaseEntry>} base
 * @param {ReturnType<typeof planSync>} plan
 * @param {{local: Map<string, Entry>, remote: Map<string, Entry>}} manifests
 * @param {{failed: {path: string, op: string}[]}} result
 */
export function nextBase(base, plan, manifests, result) {
  const failed = new Set(result.failed.map(item => item.path))
  const next = { ...base }
  for (const op of plan.ops) {
    if (failed.has(op.path)) continue
    if (op.op === 'backup') continue
    if (op.op === 'delete') {
      delete next[op.path]
      continue
    }
    const targetSide = op.direction === 'push' ? manifests.remote : manifests.local
    const entry = targetSide.get(op.path)
    if (!entry) delete next[op.path]
    else next[op.path] = { sha256: entry.sha256, size: entry.size, version: entry.version }
  }
  return next
}
