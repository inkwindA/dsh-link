/**
 * Controller-side client. Every request is signed with the per-peer secret and
 * every TLS connection is pinned to the certificate fingerprint recorded at
 * pairing time. Plain HTTP is allowed only when the peer was deliberately
 * paired that way; the pairing exchange still protects the long-term secret.
 * @module dsh-link/client
 */

import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import {
  createEcdhKeyPair,
  derivePairingKey,
  deriveSharedSecret,
  exportPublicKey,
  importPublicKey,
  isPairingCode,
  normalizePairingCode,
  openJson,
  pairingCodeHash,
  signRequest,
} from './crypto.js'
import { LinkError } from './errors.js'
import {
  formatAddress,
  normalizeFingerprint,
  parseAddress,
  randomHex,
  sha256Hex,
  timingSafeEqualStr,
} from './util.js'

const MAX_RESPONSE_BYTES = 64 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

export class LinkClient {
  /**
   * @param {{ctx: any, config: any, store: any, secrets: any, logger?: {warn: Function}}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.config = options.config
    this.store = options.store
    this.secrets = options.secrets
    this.logger = options.logger
  }

  /** @param {string | undefined} ref */
  peer(ref) {
    const peer = this.store.getPeer(ref)
    if (!peer) throw new LinkError('not_found', 'unknown peer; pair one with /link add')
    return peer
  }

  /**
   * Read the remote certificate fingerprint without trusting it yet.
   * @param {string} addressText
   */
  async probe(addressText) {
    const address = parseAddress(addressText, { defaultPort: 47821 })
    const response = await this.transport({
      address,
      method: 'GET',
      path: '/',
      headers: {},
      allowAnyCertificate: true,
      timeoutMs: 8000,
    })
    return {
      address: formatAddress(address),
      scheme: address.scheme,
      fingerprint: response.fingerprint,
      statusCode: response.statusCode,
    }
  }

  /**
   * Pair with a host using a one-time code shown by `/link pair`.
   * @param {{address: string, code: string, pin?: string, name?: string, allowAnyCertificate?: boolean}} request
   */
  async pair(request) {
    const address = parseAddress(request.address, { defaultPort: this.config.listen.port })
    if (!isPairingCode(request.code)) throw new LinkError('invalid_argument', 'pairing code must be 16 characters')
    const code = normalizePairingCode(request.code)
    const pin = request.pin ? normalizeFingerprint(request.pin) : ''
    if (address.scheme === 'http' && pin) {
      throw new LinkError('invalid_argument', 'a certificate fingerprint cannot be used with plain HTTP')
    }
    if (address.scheme === 'http' && !request.allowAnyCertificate && !isLoopback(address.host)) {
      throw new LinkError('invalid_argument', 'plain HTTP pairing requires --allow-any-cert; prefer TLS')
    }
    if (!pin && !request.allowAnyCertificate && !isLoopback(address.host)) {
      throw new LinkError(
        'invalid_argument',
        'a certificate fingerprint is required; run /link probe <address> and pass --pin <fingerprint>',
      )
    }
    if (!this.secrets.available) {
      throw new LinkError('credentials_unavailable', 'credential service is not mounted; cannot store the peer secret')
    }
    const keyPair = createEcdhKeyPair()
    const body = Buffer.from(JSON.stringify({
      code,
      clientId: this.store.deviceId,
      clientName: this.store.deviceName,
      clientPublicKey: exportPublicKey(keyPair.publicKey),
    }), 'utf8')
    const response = await this.transport({
      address,
      method: 'POST',
      path: '/v1/pair',
      headers: { 'content-type': 'application/json' },
      body,
      pin,
      allowAnyCertificate: pin.length === 0,
      timeoutMs: 20_000,
    })
    const payload = parseEnvelope(response)
    if (payload.ok === false && payload.error) {
      throw new LinkError(String(payload.error.code ?? 'protocol'), String(payload.error.message ?? 'pairing failed'))
    }
    const result = payload.result
    if (!result || typeof result !== 'object') throw new LinkError('protocol', 'pairing response is empty')
    if (result.protocol !== 1) throw new LinkError('protocol', `unsupported protocol ${String(result.protocol)}`)
    const observedFingerprint = response.fingerprint
    const declaredFingerprint = normalizeFingerprint(result.serverFingerprint)
    if (observedFingerprint && declaredFingerprint && !timingSafeEqualStr(observedFingerprint, declaredFingerprint)) {
      throw new LinkError('protocol', 'pairing response fingerprint does not match the TLS certificate')
    }
    if (pin && observedFingerprint && !timingSafeEqualStr(pin, observedFingerprint)) {
      throw new LinkError('protocol', 'server certificate fingerprint does not match the pinned value')
    }
    let serverPublicKey
    try {
      serverPublicKey = importPublicKey(String(result.serverPublicKey ?? ''))
    } catch {
      throw new LinkError('protocol', 'pairing response has no usable public key')
    }
    const shared = deriveSharedSecret(keyPair.privateKey, serverPublicKey)
    const key = derivePairingKey(shared, pairingCodeHash(code))
    let sealed
    try {
      sealed = openJson(key, result.box)
    } catch {
      throw new LinkError('protocol', 'could not open the pairing response')
    }
    if (
      sealed.peerId !== result.peerId
      || sealed.keyId !== result.keyId
      || typeof sealed.secret !== 'string'
      || Buffer.from(sealed.secret, 'base64').length !== 32
    ) {
      throw new LinkError('protocol', 'pairing response is inconsistent')
    }
    const name = sanitizeName(request.name) || result.serverName || address.host
    const peer = {
      id: result.peerId,
      keyId: result.keyId,
      name,
      address: formatAddress(address),
      scheme: address.scheme,
      host: address.host,
      port: address.port,
      fingerprint: observedFingerprint || declaredFingerprint,
      grants: Array.isArray(result.grants) ? result.grants : ['read'],
      createdAt: Date.now(),
    }
    await this.secrets.write(peer.id, { secret: sealed.secret, keyId: peer.keyId, side: 'client' })
    this.store.addPeer(peer)
    return peer
  }

  /**
   * @param {string | undefined} ref
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {{timeoutMs?: number, signal?: AbortSignal}} [options]
   */
  async call(ref, method, params = {}, options = {}) {
    const peer = this.peer(ref)
    const secret = await this.secrets.read(peer.id)
    if (!secret) throw new LinkError('unknown_peer', 'stored peer secret is missing; pair again')
    const body = Buffer.from(JSON.stringify({ method, params }), 'utf8')
    const bodyHash = sha256Hex(body)
    const timestamp = Date.now()
    const nonce = randomHex(16)
    const signature = signRequest(secret.secret, {
      method: 'POST',
      path: '/v1/rpc',
      timestamp,
      nonce,
      bodyHash,
    })
    const address = {
      scheme: peer.scheme ?? 'https',
      host: peer.host,
      port: peer.port,
    }
    const response = await this.transport({
      address,
      method: 'POST',
      path: '/v1/rpc',
      headers: {
        'content-type': 'application/json',
        authorization: `DSHLink ${peer.id}.${peer.keyId}.${signature}`,
        'x-dshlink-ts': String(timestamp),
        'x-dshlink-nonce': nonce,
        'x-dshlink-body-sha256': bodyHash,
      },
      body,
      pin: peer.fingerprint,
      timeoutMs: options.timeoutMs ?? this.config.limits.requestTimeoutMs,
      signal: options.signal,
    })
    const envelope = parseEnvelope(response)
    if (envelope.ok === false && envelope.error) {
      const error = new LinkError(String(envelope.error.code ?? 'internal'), String(envelope.error.message ?? 'request failed'), {
        retryable: envelope.error.retryable === true,
      })
      throw error
    }
    return envelope.result
  }

  /** @param {string | undefined} ref */
  async hello(ref) {
    return this.call(ref, 'hello', {}, { timeoutMs: 8000 })
  }

  /**
   * Check reachability without throwing.
   * @param {string | undefined} ref
   */
  async status(ref) {
    const peer = this.peer(ref)
    const started = Date.now()
    try {
      await this.call(peer.id, 'ping', {}, { timeoutMs: 5000 })
      return { id: peer.id, name: peer.name, online: true, latencyMs: Date.now() - started }
    } catch (error) {
      return {
        id: peer.id,
        name: peer.name,
        online: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Update the stored address after a ZeroTier IP change. A changed
   * fingerprint requires re-pairing, not a silent trust change.
   * @param {string} ref
   * @param {string} addressText
   */
  async setAddress(ref, addressText) {
    const peer = this.peer(ref)
    const address = parseAddress(addressText, { defaultPort: 47821 })
    const probe = await this.probe(addressText)
    const pinned = normalizeFingerprint(peer.fingerprint)
    if (pinned && probe.fingerprint && !timingSafeEqualStr(pinned, probe.fingerprint)) {
      throw new LinkError('protocol', 'the new address presents a different certificate; pair again instead')
    }
    const updated = {
      ...peer,
      address: formatAddress(address),
      scheme: address.scheme,
      host: address.host,
      port: address.port,
    }
    this.store.addPeer(updated)
    return updated
  }

  /** @param {string} ref */
  async removePeer(ref) {
    const peer = this.peer(ref)
    this.store.removePeer(peer.id)
    await this.secrets.delete(peer.id)
    return peer
  }

  /**
   * @param {{
   *   address: {scheme: string, host: string, port: number},
   *   method: string,
   *   path: string,
   *   headers: Record<string, string>,
   *   body?: Buffer,
   *   pin?: string,
   *   allowAnyCertificate?: boolean,
   *   timeoutMs?: number,
   *   signal?: AbortSignal,
   * }} request
   */
  transport(request) {
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const isTls = request.address.scheme !== 'http'
    const options = {
      host: request.address.host,
      port: request.address.port,
      method: request.method,
      path: request.path,
      headers: {
        ...request.headers,
        ...(request.body ? { 'content-length': String(request.body.length) } : {}),
      },
      timeout: timeoutMs,
    }
    if (isTls) {
      options.rejectUnauthorized = false
      options.checkServerIdentity = (_hostname, cert) => {
        if (request.allowAnyCertificate) return undefined
        const observed = normalizeFingerprint(cert)
        if (!request.pin) return new Error('certificate is not pinned')
        if (!timingSafeEqualStr(observed, normalizeFingerprint(request.pin))) {
          return new Error('certificate fingerprint mismatch')
        }
        return undefined
      }
    }
    const send = isTls ? httpsRequest : httpRequest
    return new Promise((resolve, reject) => {
      const req = send(options, res => {
        const socket = res.socket
        let fingerprint = ''
        if (socket && typeof socket.getPeerCertificate === 'function') {
          const cert = socket.getPeerCertificate()
          fingerprint = normalizeFingerprint(cert)
          if (!request.allowAnyCertificate) {
            if (!request.pin) {
              res.destroy()
              reject(new LinkError('tls_error', 'remote certificate is not pinned'))
              return
            }
            if (!timingSafeEqualStr(fingerprint, normalizeFingerprint(request.pin))) {
              res.destroy()
              reject(new LinkError('tls_error', 'remote certificate fingerprint changed'))
              return
            }
          }
        }
        const chunks = []
        let total = 0
        res.on('data', chunk => {
          total += chunk.length
          if (total > MAX_RESPONSE_BYTES) {
            res.destroy()
            reject(new LinkError('too_large', 'remote response exceeds the size cap'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
            fingerprint,
          })
        })
        res.on('error', error => reject(networkError(error)))
      })
      req.on('timeout', () => {
        req.destroy(new LinkError('unreachable', `request timed out after ${timeoutMs} ms`))
      })
      req.on('error', error => reject(networkError(error)))
      if (request.signal) {
        if (request.signal.aborted) {
          req.destroy(new LinkError('aborted', 'request was cancelled'))
        } else {
          request.signal.addEventListener('abort', () => req.destroy(new LinkError('aborted', 'request was cancelled')), { once: true })
        }
      }
      if (request.body) req.write(request.body)
      req.end()
    })
  }
}

/**
 * @param {{statusCode: number, body: Buffer, fingerprint: string}} response
 */
function parseEnvelope(response) {
  let envelope
  try {
    envelope = JSON.parse(response.body.toString('utf8'))
  } catch {
    throw new LinkError('protocol', `remote returned a non-JSON response (HTTP ${response.statusCode})`)
  }
  if (!envelope || typeof envelope !== 'object') throw new LinkError('protocol', 'remote response is malformed')
  if (envelope.ok === false) return envelope
  if (response.statusCode >= 400) {
    throw new LinkError('protocol', `remote returned HTTP ${response.statusCode}`)
  }
  return envelope
}

/** @param {unknown} error */
function networkError(error) {
  if (error instanceof LinkError) return error
  const code = error?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ETIMEDOUT') {
    return new LinkError('unreachable', `cannot reach the peer: ${message}`, { retryable: true })
  }
  if (code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return new LinkError('tls_error', `TLS verification failed: ${message}`)
  }
  return new LinkError('unreachable', message, { retryable: true })
}

/** @param {unknown} value */
function sanitizeName(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 64)
}

/** @param {string} host */
function isLoopback(host) {
  return host === 'localhost' || host === '::1' || /^127\./.test(host)
}
