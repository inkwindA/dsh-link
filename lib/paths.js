/**
 * Path confinement. Two guards exist:
 *
 * - `RootGuard` serves the host: every request resolves a target inside one of
 *   the configured workspace roots, follows symlinks, and then verifies
 *   canonical containment before any read or mutation.
 * - `resolveLocalPath` serves the controller's sync engine: a local source must
 *   live under the calling session's workspace or an explicit `localRoots`
 *   entry, so a remote plan cannot pull arbitrary local files into a push.
 * @module dsh-link/paths
 */

import { basename } from 'node:path'
import { LinkError } from './errors.js'

export class RootGuard {
  /**
   * @param {{ctx: any, roots: string[], logger?: {warn: Function}}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.roots = options.roots
    this.logger = options.logger
    /** @type {Map<string, {name: string, configuredPath: string, path: string, target: any}>} */
    this.cache = new Map()
    this.names = buildNames(options.roots)
  }

  requireFs() {
    const fs = this.ctx.get('fs')
    if (!fs) throw new LinkError('fs_unavailable', 'filesystem service is not mounted')
    return fs
  }

  /** List configured roots with availability, resolving each lazily. */
  async list() {
    const fs = this.requireFs()
    const result = []
    for (const [index, configuredPath] of this.roots.entries()) {
      const name = this.names[index]
      try {
        const target = await fs.resolve(configuredPath)
        result.push({ name, path: fs.processPath(target), available: true })
      } catch (error) {
        result.push({ name, path: configuredPath, available: false, reason: String(error?.message ?? error) })
      }
    }
    return result
  }

  /**
   * @param {string | number | undefined} ref root name, index, or configured path
   */
  async ensureRoot(ref) {
    const fs = this.requireFs()
    const index = this.indexFor(ref)
    const configuredPath = this.roots[index]
    const cached = this.cache.get(configuredPath)
    if (cached) return cached
    let target
    try {
      target = await fs.resolve(configuredPath)
    } catch (error) {
      throw new LinkError('root_unavailable', `workspace root is unavailable: ${error?.message ?? error}`)
    }
    const record = {
      name: this.names[index],
      configuredPath,
      path: fs.processPath(target),
      target,
    }
    this.cache.set(configuredPath, record)
    return record
  }

  /** @param {string | number | undefined} ref */
  indexFor(ref) {
    if (ref === undefined || ref === null || ref === '' || ref === '.') return 0
    if (typeof ref === 'number') {
      if (ref >= 0 && ref < this.roots.length) return ref
      throw new LinkError('not_found', 'unknown workspace root index')
    }
    const text = String(ref)
    const byName = this.names.indexOf(text)
    if (byName >= 0) return byName
    const byPath = this.roots.indexOf(text)
    if (byPath >= 0) return byPath
    throw new LinkError('not_found', `unknown workspace root "${text}"`)
  }

  /**
   * Resolve a path inside a root and verify canonical containment.
   * @param {string} relative
   * @param {{root?: string | number, forWrite?: boolean, signal?: AbortSignal}} [options]
   */
  async resolve(relative, options = {}) {
    const fs = this.requireFs()
    const root = await this.ensureRoot(options.root)
    let rel = relative === undefined || relative === null || relative === '' ? '.' : String(relative)
    if (rel.includes('\0')) throw new LinkError('bad_request', 'path contains a NUL byte')
    if (rel.length > 4096) throw new LinkError('bad_request', 'path is too long')
    if (options.forWrite) {
      let info
      try {
        info = await fs.lstat(rel, { cwd: root.path })
      } catch {
        info = undefined
      }
      if (info?.type === 'symlink') {
        throw new LinkError('path_outside_root', 'refusing to write through a symbolic link')
      }
      if (info && info.type !== 'file' && info.type !== 'directory') {
        throw new LinkError('not_a_file', 'target is not a regular file or directory')
      }
    }
    const target = await fs.resolve(rel, { cwd: root.path })
    if (!fs.contains(root.target, target)) {
      throw new LinkError('path_outside_root', 'path resolves outside the workspace root')
    }
    return { root, target, path: fs.processPath(target) }
  }

  /** @param {{path: string}} root */
  policy(root) {
    return { mode: 'workspace-write', workspaceRoot: root.path }
  }
}

/**
 * Resolve a local controller path for sync. Allowed when it is inside the
 * calling session's workspace or one of `localRoots`.
 * @param {{ctx: any, exec: any, requested: string, localRoots?: string[], forWrite?: boolean}} options
 */
export async function resolveLocalPath(options) {
  const fs = options.ctx.get('fs')
  if (!fs) throw new LinkError('fs_unavailable', 'filesystem service is not mounted')
  const requested = String(options.requested ?? '.')
  if (requested.includes('\0')) throw new LinkError('bad_request', 'path contains a NUL byte')
  const cwd = options.exec?.agent?.session?.header?.cwd
  const target = await fs.resolve(requested, cwd ? { cwd } : undefined)
  const allowed = []
  if (typeof cwd === 'string' && cwd.length > 0) {
    try {
      allowed.push(await fs.resolve(cwd))
    } catch {
      // A missing session workspace simply grants nothing.
    }
  }
  for (const entry of options.localRoots ?? []) {
    try {
      allowed.push(await fs.resolve(entry))
    } catch {
      // A missing configured root grants nothing.
    }
  }
  if (!allowed.some(root => fs.contains(root, target))) {
    throw new LinkError(
      'local_path_outside_root',
      'local path is outside the session workspace and the configured localRoots',
    )
  }
  const path = fs.processPath(target)
  return {
    target,
    path,
    policy: { mode: 'workspace-write', workspaceRoot: path },
  }
}

/** @param {string[]} roots */
function buildNames(roots) {
  const seen = new Map()
  return roots.map(path => {
    const base = basename(path) || 'root'
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    return count === 1 ? base : `${base}#${count}`
  })
}
