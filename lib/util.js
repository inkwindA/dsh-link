/**
 * Dependency-free helpers: ids, digests, addresses, globs, atomic files.
 * @module dsh-link/util
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fsp, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { isIP } from 'node:net'

/** @param {number} bytes */
export function randomHex(bytes) {
  return randomBytes(bytes).toString('hex')
}

/** @param {string} prefix */
export function randomId(prefix) {
  return `${prefix}_${randomBytes(8).toString('hex')}`
}

/** @param {string | Buffer | Uint8Array} input */
export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex')
}

/** @param {Buffer | Uint8Array} buf */
export function b64u(buf) {
  return Buffer.from(buf).toString('base64url')
}

/** @param {string} str */
export function unb64u(str) {
  return Buffer.from(str, 'base64url')
}

/** @param {string} p */
export function expandHome(p) {
  if (typeof p !== 'string' || p.length === 0) return p
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

/**
 * Normalize a certificate fingerprint to lowercase hex without separators.
 * @param {string | {fingerprint256?: string} | undefined} value
 */
export function normalizeFingerprint(value) {
  const raw = typeof value === 'string' ? value : value?.fingerprint256
  if (typeof raw !== 'string') return ''
  return raw.replaceAll(':', '').replaceAll(' ', '').toLowerCase()
}

/** @param {string} a @param {string} b */
export function timingSafeEqualStr(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** @param {string} host */
export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost') return true
  if (h === '::1') return true
  if (h.startsWith('::ffff:')) return isLoopbackHost(h.slice(7))
  return /^127\./.test(h) && isIP(h) === 4
}

/** @param {string} host */
export function isWildcardHost(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '')
  return h === '' || h === '0.0.0.0' || h === '::' || h === '::0' || h === '::ffff:0.0.0.0'
}

/** @param {string} host */
export function isIpLiteral(host) {
  return isIP(String(host).replace(/^\[|\]$/g, '')) !== 0
}

/** Strip the IPv4-mapped prefix Node uses for dual-stack sockets. */
export function normalizeRemoteAddress(address) {
  if (typeof address !== 'string') return ''
  return address.startsWith('::ffff:') ? address.slice(7) : address
}

/**
 * Parse `host:port`, `[v6]:port`, or a full `http(s)://` URL.
 * Rejects credentials, paths, and unknown schemes.
 * @param {string} input
 * @param {{defaultPort?: number}} [options]
 */
export function parseAddress(input, options = {}) {
  const defaultPort = options.defaultPort ?? 47821
  const text = String(input ?? '').trim()
  if (text.length === 0) throw new Error('address is empty')
  let scheme = 'https'
  let authority = text
  if (text.includes('://')) {
    let url
    try {
      url = new URL(text)
    } catch {
      throw new Error('invalid address URL')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('address must use http(s)')
    if (url.username || url.password) throw new Error('address must not contain credentials')
    if (url.pathname !== '/' || url.search || url.hash) throw new Error('address must not contain a path')
    scheme = url.protocol.slice(0, -1)
    authority = url.host
  }
  let host
  let portText
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']')
    if (end < 0) throw new Error('invalid IPv6 address')
    host = authority.slice(1, end)
    const rest = authority.slice(end + 1)
    if (rest.startsWith(':')) portText = rest.slice(1)
    else if (rest.length > 0) throw new Error('invalid address')
  } else {
    const last = authority.lastIndexOf(':')
    if (last > 0 && authority.indexOf(':') === last) {
      host = authority.slice(0, last)
      portText = authority.slice(last + 1)
    } else {
      host = authority
    }
  }
  if (!host) throw new Error('address has no host')
  if (!isIpLiteral(host) && host.toLowerCase() !== 'localhost') throw new Error('address must use an IP literal or localhost')
  let port = defaultPort
  if (portText !== undefined) {
    port = Number(portText)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid port')
  }
  return { scheme, host, port }
}

/** @param {{scheme: string, host: string, port: number}} address */
export function formatAddress(address) {
  const host = address.host.includes(':') ? `[${address.host}]` : address.host
  return `${address.scheme}://${host}:${address.port}`
}

const globCache = new Map()

/** @param {string} glob */
export function globToRegExp(glob) {
  const cached = globCache.get(glob)
  if (cached) return cached
  let re = '^'
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]
    if (char === '*') {
      if (glob[index + 1] === '*') {
        index += 1
        if (glob[index + 1] === '/') {
          index += 1
          re += '(?:.*/)?'
        } else {
          re += '.*'
        }
      } else {
        re += '[^/]*'
      }
    } else if (char === '?') {
      re += '[^/]'
    } else {
      re += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  const compiled = new RegExp(`${re}$`)
  globCache.set(glob, compiled)
  return compiled
}

/** @param {string} pattern @param {string} path */
export function matchGlob(pattern, path) {
  return globToRegExp(pattern).test(path)
}

/** @param {string[]} patterns @param {string} path @param {boolean} [isDirectory] */
export function isExcluded(patterns, path, isDirectory = false) {
  for (const pattern of patterns) {
    if (matchGlob(pattern, path)) return true
    if (isDirectory && (matchGlob(pattern, `${path}/`) || matchGlob(pattern, `${path}/x`))) return true
  }
  return false
}

/**
 * Split a text into a 1-based line window.
 * @param {string} text
 * @param {number} offset 1-based first line
 * @param {number} limit maximum lines
 */
export function lineWindow(text, offset, limit) {
  if (text.length === 0) {
    return { content: '', lineStart: 1, lineEnd: 0, totalLines: 0, truncated: false }
  }
  const lines = text.split('\n')
  if (text.endsWith('\n')) lines.pop()
  const total = lines.length
  const start = Math.max(1, Math.min(Number(offset) || 1, total + 1))
  const end = Math.min(start + Math.max(1, Number(limit) || 2000) - 1, total)
  const content = start <= end ? lines.slice(start - 1, end).join('\n') : ''
  return {
    content,
    lineStart: start,
    lineEnd: end,
    totalLines: total,
    truncated: start > 1 || end < total,
  }
}

/** @param {number} value @param {number} min @param {number} max */
export function clampInt(value, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return min
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

/** @param {number} ms */
export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** @param {unknown} value */
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Deterministic JSON for hashing approvals. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

/** @param {string} text @param {number} maxBytes */
export function truncateText(text, maxBytes) {
  const buffer = Buffer.from(text)
  if (buffer.length <= maxBytes) return { text, truncated: false }
  return { text: buffer.subarray(0, maxBytes).toString('utf8'), truncated: true }
}

/** @param {string} path @param {string} [mode] */
export async function ensureDir(path, mode = 0o700) {
  await fsp.mkdir(path, { recursive: true, mode })
}

/**
 * Atomic file write with an explicit mode. Parent directories are created 0700.
 * @param {string} path
 * @param {string | Buffer} data
 * @param {number} [mode]
 */
export async function writeFileAtomic(path, data, mode = 0o600) {
  const directory = dirname(path)
  await ensureDir(directory)
  const temp = `${path}.${process.pid}.${randomHex(6)}.tmp`
  await fsp.writeFile(temp, data, { mode })
  try {
    await fsp.chmod(temp, mode)
    await fsp.rename(temp, path)
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

/** Read JSON, returning undefined for a missing file. */
export async function readJsonFile(path) {
  try {
    const text = await fsp.readFile(path, 'utf8')
    return JSON.parse(text)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

/** Sync read used during plugin activation; the state file is small. */
export function readJsonFileSync(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

/** @param {string} p */
export function assertAbsolutePath(p, label) {
  if (typeof p !== 'string' || p.length === 0) throw new Error(`${label} must be a non-empty path`)
  if (p.includes('\0')) throw new Error(`${label} contains a NUL byte`)
  if (!isAbsolute(p)) throw new Error(`${label} must be absolute`)
  return normalize(p)
}

/** @param {unknown} value */
export function asStringArray(value) {
  if (!Array.isArray(value)) return []
  return value.filter(item => typeof item === 'string' && item.length > 0)
}

/** @param {number} ms @param {AbortSignal | undefined} signal */
export function abortableSleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('aborted'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
