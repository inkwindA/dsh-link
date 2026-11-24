/**
 * Thin wrappers over the `ctx.fs` contract with stable error mapping and a
 * text-only read path. Binary targets are rejected explicitly instead of
 * being lossily decoded.
 * @module dsh-link/fsops
 */

import { TextDecoder } from 'node:util'
import { LinkError, asLinkError } from './errors.js'
import { sha256Hex } from './util.js'
import { safeVersion } from './manifest.js'

const utf8 = new TextDecoder('utf-8', { fatal: true })

/**
 * @param {any} fs
 * @param {any} target
 * @param {number} maxBytes
 * @param {AbortSignal | undefined} signal
 */
export async function readTextTarget(fs, target, maxBytes, signal) {
  let bytes
  try {
    bytes = await fs.readBytes(target, signal, maxBytes)
  } catch (error) {
    if (error?.code === 'FS_TOO_LARGE') {
      throw new LinkError('too_large', `file exceeds the ${maxBytes} byte read cap`)
    }
    throw asLinkError(error)
  }
  try {
    return { text: utf8.decode(bytes), bytes: bytes.length }
  } catch {
    throw new LinkError('not_text', 'file is not valid UTF-8; only text files are supported')
  }
}

/**
 * @param {any} fs
 * @param {any} target
 * @param {string} content
 * @param {{expected?: any, signal?: AbortSignal, policy?: any}} [options]
 */
export async function writeTextTarget(fs, target, content, options = {}) {
  return fs.writeText(target, content, options.expected, options.signal, options.policy)
}

/**
 * @param {any} fs
 * @param {any} target
 * @param {{oldString: string, newString: string, replaceAll?: boolean}} edit
 * @param {{expected?: any, signal?: AbortSignal, policy?: any}} [options]
 */
export async function editTextTarget(fs, target, edit, options = {}) {
  return fs.editText(
    target,
    {
      oldString: edit.oldString,
      newString: edit.newString,
      replaceAll: edit.replaceAll === true,
    },
    options.expected,
    options.signal,
    options.policy,
  )
}

/**
 * @param {any} fs
 * @param {any} target
 * @param {{expected?: any, signal?: AbortSignal, policy?: any}} [options]
 */
export async function deleteTarget(fs, target, options = {}) {
  return fs.deleteFile(target, options.expected, options.signal, options.policy)
}

/** @param {any} fs @param {any} target */
export async function statTarget(fs, target) {
  const info = await fs.stat(target)
  if (!info) return undefined
  return { type: info.type, size: info.size, version: safeVersion(info.version) }
}

/** @param {any} fs @param {any} target */
export async function listTarget(fs, target) {
  const entries = await fs.listDir(target)
  return entries.map(entry => ({
    name: entry.name,
    type: entry.type,
    size: entry.size,
    version: safeVersion(entry.version),
  }))
}

/**
 * @param {any} fs
 * @param {any} target
 * @param {number} maxBytes
 * @param {AbortSignal | undefined} signal
 */
export async function hashTarget(fs, target, maxBytes, signal) {
  const bytes = await fs.readBytes(target, signal, maxBytes)
  return { sha256: sha256Hex(bytes), size: bytes.length }
}

/**
 * @param {unknown} error
 * @param {string} [rootPath]
 */
export function mapFsError(error, rootPath) {
  const link = asLinkError(error)
  if (rootPath && typeof link.message === 'string') {
    link.message = link.message.split(rootPath).join('<root>')
  }
  return link
}
