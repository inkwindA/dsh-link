/**
 * Minimal POSIX fs backend used by the end-to-end test. It implements just
 * enough of the `ctx.fs` contract to exercise the link server and client
 * without booting a DSH Harness.
 */
import { promises as fsp, realpathSync } from 'node:fs'
import { dirname, join, resolve as resolvePath, sep } from 'node:path'

function fsError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function canonical(path) {
  let current = resolvePath(path)
  const rest = []
  for (;;) {
    try {
      const real = realpathSync(current)
      return rest.length ? join(real, ...rest.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolvePath(path)
      rest.push(current.slice(parent.length).replace(/^[/\\]/, ''))
      current = parent
    }
  }
}

function target(path) {
  return { key: path, displayPath: path }
}

async function versionOf(path) {
  const info = await fsp.stat(path)
  return `${info.mtimeMs}:${info.size}`
}

export function createFakeFs() {
  const fs = {
    async resolve(path, options = {}) {
      const base = options.cwd ?? '/'
      return target(canonical(resolvePath(base, String(path))))
    },
    processPath(value) {
      return value.displayPath
    },
    contains(parent, child) {
      const p = parent.displayPath
      const c = child.displayPath
      return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep)
    },
    async stat(value) {
      try {
        const info = await fsp.stat(value.displayPath)
        return {
          type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other',
          size: info.isFile() ? info.size : undefined,
          version: `${info.mtimeMs}:${info.size}`,
        }
      } catch (error) {
        if (error.code === 'ENOENT') return undefined
        throw error
      }
    },
    async lstat(path, options = {}) {
      const full = resolvePath(options.cwd ?? '/', path)
      try {
        const info = await fsp.lstat(full)
        return {
          type: info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other',
          size: info.isFile() ? info.size : undefined,
          version: `${info.mtimeMs}:${info.size}`,
        }
      } catch (error) {
        if (error.code === 'ENOENT') return undefined
        throw error
      }
    },
    async listDir(value) {
      const entries = await fsp.readdir(value.displayPath, { withFileTypes: true })
      const result = []
      for (const entry of entries) {
        const child = join(value.displayPath, entry.name)
        const info = await fsp.lstat(child)
        result.push({
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
          target: target(child),
          size: entry.isFile() ? info.size : undefined,
          version: `${info.mtimeMs}:${info.size}`,
        })
      }
      return result
    },
    async readBytes(value, signal, maxBytes) {
      const info = await fsp.stat(value.displayPath)
      if (info.size > maxBytes) throw fsError('FS_TOO_LARGE', 'file exceeds the read cap')
      return fsp.readFile(value.displayPath)
    },
    async writeText(value, content, expected, signal, policy) {
      void policy
      let exists = true
      try {
        await fsp.access(value.displayPath)
      } catch {
        exists = false
      }
      if (expected?.kind === 'createIfAbsent' && exists) {
        throw fsError('FS_NOT_OBSERVED', 'file already exists')
      }
      if (expected?.kind === 'replaceIfVersion') {
        if (!exists) throw fsError('FS_STALE_VERSION', 'file is missing')
        const current = await versionOf(value.displayPath)
        if (String(current) !== String(expected.version)) throw fsError('FS_STALE_VERSION', 'file changed')
      }
      const before = exists ? await fsp.readFile(value.displayPath, 'utf8') : null
      await fsp.mkdir(dirname(value.displayPath), { recursive: true })
      await fsp.writeFile(value.displayPath, content, 'utf8')
      return {
        operation: exists ? 'update' : 'create',
        version: await versionOf(value.displayPath),
        before,
        after: content,
      }
    },
    async editText(value, edit, expected) {
      const text = await fsp.readFile(value.displayPath, 'utf8')
      if (expected && String(await versionOf(value.displayPath)) !== String(expected.version)) {
        throw fsError('FS_STALE_VERSION', 'file changed')
      }
      const parts = text.split(edit.oldString)
      const count = parts.length - 1
      if (count === 0) throw fsError('FS_EDIT_NOT_FOUND', 'oldString was not found')
      if (count > 1 && !edit.replaceAll) throw fsError('FS_AMBIGUOUS_EDIT', 'oldString occurs more than once')
      const next = edit.replaceAll ? parts.join(edit.newString) : text.replace(edit.oldString, edit.newString)
      await fsp.writeFile(value.displayPath, next, 'utf8')
      return { version: await versionOf(value.displayPath), before: text, after: next }
    },
    async deleteFile(value, expected) {
      if (expected && String(await versionOf(value.displayPath)) !== String(expected.version)) {
        throw fsError('FS_STALE_VERSION', 'file changed')
      }
      await fsp.unlink(value.displayPath)
      return { before: null }
    },
  }
  return fs
}
