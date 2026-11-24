/**
 * Pairing and request authentication primitives.
 *
 * Pairing: a short one-time code plus an ephemeral X25519 exchange. The code
 * is mixed into HKDF as salt, so the long-term per-peer secret is wrapped
 * under a key that never crosses the wire in clear text.
 *
 * Requests: HMAC-SHA256 over a canonical string that binds the method, path,
 * timestamp, nonce, and body digest. Verification uses a constant-time compare.
 * @module dsh-link/crypto
 */

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import { b64u, normalizeFingerprint, unb64u } from './util.js'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const PAIRING_BYTES = 10 // 80 bits -> exactly 16 base32 characters

export const PAIRING_CODE_LENGTH = 16

/** Generate a human-readable one-time pairing code, grouped in fours. */
export function generatePairingCode() {
  const bytes = randomBytes(PAIRING_BYTES)
  let value = 0
  let bits = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out.match(/.{1,4}/g).join('-')
}

/**
 * Normalize a user-typed code: case-insensitive, separators removed, and the
 * Crockford look-alike substitutions applied.
 * @param {string} input
 */
export function normalizePairingCode(input) {
  const text = String(input ?? '')
    .toUpperCase()
    .replaceAll('O', '0')
    .replaceAll('I', '1')
    .replaceAll('L', '1')
    .replaceAll('U', 'V')
    .replace(/[^0-9A-Z]/g, '')
  return text
}

/** @param {string} input */
export function isPairingCode(input) {
  const code = normalizePairingCode(input)
  if (code.length !== PAIRING_CODE_LENGTH) return false
  for (const char of code) if (!CROCKFORD.includes(char)) return false
  return true
}

/** @param {string} code */
export function pairingCodeHash(code) {
  return createHmac('sha256', 'dsh-link/pairing-code/v1').update(normalizePairingCode(code)).digest('hex')
}

/** @returns {{publicKey: import('node:crypto').KeyObject, privateKey: import('node:crypto').KeyObject}} */
export function createEcdhKeyPair() {
  return generateKeyPairSync('x25519')
}

/** @param {import('node:crypto').KeyObject} publicKey */
export function exportPublicKey(publicKey) {
  return b64u(publicKey.export({ type: 'spki', format: 'der' }))
}

/** @param {string} text */
export function importPublicKey(text) {
  const der = unb64u(text)
  if (der.length < 32 || der.length > 256) throw new Error('invalid public key')
  return createPublicKey({ key: der, format: 'der', type: 'spki' })
}

/**
 * @param {import('node:crypto').KeyObject} privateKey
 * @param {import('node:crypto').KeyObject} publicKey
 */
export function deriveSharedSecret(privateKey, publicKey) {
  const shared = diffieHellman({ privateKey, publicKey })
  if (shared.length !== 32) throw new Error('unexpected ECDH output')
  return shared
}

/**
 * @param {Buffer} sharedSecret
 * @param {string} codeHash hex digest of the pairing code
 */
export function derivePairingKey(sharedSecret, codeHash) {
  const salt = Buffer.from(codeHash, 'hex')
  return Buffer.from(hkdfSync('sha256', sharedSecret, salt, Buffer.from('dsh-link/pair/v1'), 32))
}

/**
 * @param {Buffer} key
 * @param {unknown} value
 * @returns {{iv: string, tag: string, data: string}}
 */
export function sealJson(key, value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8')
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return { iv: b64u(iv), tag: b64u(cipher.getAuthTag()), data: b64u(data) }
}

/**
 * @param {Buffer} key
 * @param {{iv?: string, tag?: string, data?: string}} box
 */
export function openJson(key, box) {
  if (!box || typeof box.iv !== 'string' || typeof box.tag !== 'string' || typeof box.data !== 'string') {
    throw new Error('malformed sealed payload')
  }
  const iv = unb64u(box.iv)
  const tag = unb64u(box.tag)
  if (iv.length !== 12 || tag.length !== 16) throw new Error('malformed sealed payload')
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(unb64u(box.data)), decipher.final()])
  return JSON.parse(plaintext.toString('utf8'))
}

/**
 * @param {{method: string, path: string, timestamp: number | string, nonce: string, bodyHash: string}} request
 */
export function canonicalRequest(request) {
  return [
    'DSHLink/1',
    String(request.method).toUpperCase(),
    String(request.path),
    String(request.timestamp),
    String(request.nonce),
    String(request.bodyHash),
  ].join('\n')
}

/**
 * @param {string} secretBase64
 * @param {{method: string, path: string, timestamp: number | string, nonce: string, bodyHash: string}} request
 */
export function signRequest(secretBase64, request) {
  const secret = Buffer.from(secretBase64, 'base64')
  if (secret.length !== 32) throw new Error('invalid peer secret')
  return createHmac('sha256', secret).update(canonicalRequest(request)).digest('base64url')
}

/**
 * @param {string} secretBase64
 * @param {{method: string, path: string, timestamp: number | string, nonce: string, bodyHash: string}} request
 * @param {string} signature
 */
export function verifyRequest(secretBase64, request, signature) {
  const expected = Buffer.from(signRequest(secretBase64, request))
  const actual = Buffer.from(String(signature))
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

/**
 * Replay protection: one accepted nonce per peer within the timestamp window.
 */
export class NonceCache {
  /** @param {{ttlMs?: number, maxEntries?: number}} [options] */
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? 5 * 60 * 1000
    this.maxEntries = options.maxEntries ?? 20_000
    /** @type {Map<string, number>} */
    this.entries = new Map()
  }

  /**
   * @param {string} peerId
   * @param {string} nonce
   * @param {number} [now]
   */
  accept(peerId, nonce, now = Date.now()) {
    const key = `${peerId}\u0000${nonce}`
    const expiresAt = this.entries.get(key)
    if (expiresAt !== undefined && expiresAt > now) return false
    this.entries.set(key, now + this.ttlMs)
    if (this.entries.size > this.maxEntries) this.sweep(now)
    return true
  }

  /** @param {number} [now] */
  sweep(now = Date.now()) {
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= now) this.entries.delete(key)
    }
    if (this.entries.size <= this.maxEntries) return
    const excess = this.entries.size - this.maxEntries
    let removed = 0
    for (const key of this.entries.keys()) {
      this.entries.delete(key)
      removed += 1
      if (removed >= excess) break
    }
  }

  clear() {
    this.entries.clear()
  }

  /** @param {string} peerId */
  clearPeer(peerId) {
    const prefix = `${peerId}\u0000`
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key)
    }
  }
}

/** @param {unknown} value */
export function fingerprintOf(value) {
  return normalizeFingerprint(value)
}
