/**
 * Host listener: TLS termination, pairing, HMAC authentication, replay and
 * rate limiting, request dispatch, audit. It binds one explicit interface
 * address and retries with backoff, so a ZeroTier interface that comes up
 * after DSH does not brick the plugin row.
 * @module dsh-link/server
 */

import { randomBytes } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { dirname } from 'node:path'
import { LinkError, asLinkError } from './errors.js'
import {
  NonceCache,
  createEcdhKeyPair,
  derivePairingKey,
  deriveSharedSecret,
  exportPublicKey,
  generatePairingCode,
  importPublicKey,
  isPairingCode,
  normalizePairingCode,
  pairingCodeHash,
  sealJson,
  verifyRequest,
} from './crypto.js'
import { ensureServerTls } from './tls.js'
import {
  formatAddress,
  normalizeRemoteAddress,
  randomId,
  sha256Hex,
  timingSafeEqualStr,
} from './util.js'

const PROTOCOL = 1
const MAX_PAIR_ATTEMPTS = 5
const PAIR_WINDOW_MS = 10 * 60 * 1000
const PAIR_MAX_PER_WINDOW = 10
const MAX_CLIENT_NAME = 64

export class LinkServer {
  /**
   * @param {{ctx: any, config: any, store: any, secrets: any, audit: any, service: any, logger: any}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.config = options.config
    this.store = options.store
    this.secrets = options.secrets
    this.audit = options.audit
    this.service = options.service
    this.logger = options.logger
    this.server = undefined
    this.tlsInfo = undefined
    this.state = 'starting'
    this.error = undefined
    this.address = formatAddress({ scheme: 'https', host: this.config.listen.host, port: this.config.listen.port })
    this.pairing = undefined
    this.closed = false
    this.binding = false
    this.retryDelay = 1000
    this.retryTimer = undefined
    this.active = 0
    this.nonces = new NonceCache()
    /** @type {Map<string, {tokens: number, last: number}>} */
    this.buckets = new Map()
    /** @type {Map<string, {count: number, resetAt: number}>} */
    this.pairAttempts = new Map()
    this.ready = undefined
  }

  status() {
    return {
      state: this.state,
      address: this.address,
      fingerprint: this.tlsInfo?.fingerprint ?? '',
      error: this.error,
      active: this.active,
      trusted: this.store.listTrusted().length,
      pairing: this.pairing
        ? { expiresAt: this.pairing.expiresAt, attempts: this.pairing.attempts }
        : undefined,
    }
  }

  serverInfo() {
    return { name: this.config.deviceName, fingerprint: this.tlsInfo?.fingerprint ?? '', address: this.address }
  }

  start() {
    this.ready = this.initialize().catch(error => {
      this.state = 'error'
      this.error = String(error?.message ?? error)
      this.logger?.warn?.(`dsh-link: host listener failed to initialize: ${this.error}`)
    })
    return this.ready
  }

  async initialize() {
    this.tlsInfo = await ensureServerTls(this.config.tls, {
      directory: `${dirname(this.config.stateFile)}/tls`,
      logger: this.logger,
    })
    const tls = this.config.tls.mode !== 'off'
    if (tls && !this.tlsInfo?.cert) throw new LinkError('tls_unavailable', 'TLS material is missing')
    this.address = formatAddress({ scheme: tls ? 'https' : 'http', host: this.config.listen.host, port: this.config.listen.port })
    const handler = (req, res) => {
      void this.handle(req, res)
    }
    this.server = tls
      ? createHttpsServer({ key: this.tlsInfo.key, cert: this.tlsInfo.cert, minVersion: 'TLSv1.2' }, handler)
      : createHttpServer(handler)
    this.server.headersTimeout = 20_000
    this.server.requestTimeout = this.config.limits.requestTimeoutMs + 10_000
    this.server.keepAliveTimeout = 5000
    this.server.maxHeadersCount = 64
    await this.attemptBind()
  }

  async attemptBind() {
    if (this.closed || this.binding || !this.server) return
    this.binding = true
    try {
      await new Promise((resolve, reject) => {
        const onError = error => {
          this.server.off('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          this.server.off('error', onError)
          resolve()
        }
        this.server.once('error', onError)
        this.server.once('listening', onListening)
        this.server.listen(this.config.listen.port, this.config.listen.host)
      })
      this.state = 'listening'
      this.error = undefined
      this.retryDelay = 1000
      this.logger?.info?.(`dsh-link: listening on ${this.address}`)
      this.server.on('error', error => {
        this.logger?.warn?.(`dsh-link: listener error: ${error.message}`)
        this.state = 'degraded'
        this.error = error.message
        this.scheduleRetry()
      })
    } catch (error) {
      this.state = 'degraded'
      this.error = String(error?.message ?? error)
      this.logger?.warn?.(`dsh-link: cannot bind ${this.config.listen.host}:${this.config.listen.port} (${this.error}); retrying`)
      this.scheduleRetry()
    } finally {
      this.binding = false
    }
  }

  scheduleRetry() {
    if (this.closed || this.retryTimer) return
    const delay = this.retryDelay
    this.retryDelay = Math.min(this.retryDelay * 2, 30_000)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.attemptBind()
    }, delay)
    this.retryTimer.unref?.()
  }

  /**
   * Create a one-time pairing code. Only available while the listener is up.
   */
  createPairing() {
    if (this.closed) throw new LinkError('unavailable', 'link server is closed')
    if (this.state !== 'listening') {
      throw new LinkError('unavailable', `listener is ${this.state}${this.error ? `: ${this.error}` : ''}`)
    }
    const code = generatePairingCode()
    this.pairing = {
      codeHash: pairingCodeHash(code),
      expiresAt: Date.now() + this.config.pairingTtlMs,
      attempts: 0,
      boundIp: undefined,
    }
    return {
      code,
      expiresAt: this.pairing.expiresAt,
      fingerprint: this.tlsInfo?.fingerprint ?? '',
      address: this.address,
    }
  }

  /** @param {string} peerId */
  async revoke(peerId) {
    const trusted = this.store.getTrusted(peerId)
    if (!trusted) throw new LinkError('not_found', 'unknown peer')
    this.store.removeTrusted(peerId)
    await this.secrets.delete(peerId)
    this.buckets.delete(peerId)
    this.nonces.clearPeer(peerId)
    return trusted
  }

  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  async handle(req, res) {
    const started = Date.now()
    const ip = normalizeRemoteAddress(req.socket.remoteAddress)
    const url = new URL(req.url ?? '/', 'http://localhost')
    let peer
    let rpcMethod
    try {
      if (this.active >= this.config.limits.maxConcurrent) {
        throw new LinkError('rate_limited', 'too many concurrent requests', { status: 429, retryable: true })
      }
      this.active += 1
      try {
        if (url.pathname === '/v1/pair') {
          if (req.method !== 'POST') throw new LinkError('bad_request', 'pairing requires POST', { status: 405 })
          const result = await this.handlePair(req, ip)
          this.send(res, 200, { ok: true, result })
          await this.audit?.log?.({ action: 'pair', ip, result: 'ok', ms: Date.now() - started })
          return
        }
        if (url.pathname !== '/v1/rpc') throw new LinkError('not_found', 'unknown endpoint', { status: 404 })
        if (req.method !== 'POST') throw new LinkError('bad_request', 'rpc requires POST', { status: 405 })
        const body = await readBody(req, this.config.limits.maxBodyBytes)
        peer = await this.authenticate(req, body)
        let envelope
        try {
          envelope = JSON.parse(body.toString('utf8'))
        } catch {
          throw new LinkError('bad_request', 'request body is not valid JSON')
        }
        if (!envelope || typeof envelope !== 'object' || typeof envelope.method !== 'string') {
          throw new LinkError('bad_request', 'request body must contain a method')
        }
        rpcMethod = envelope.method.slice(0, 128)
        const abort = new AbortController()
        res.on('close', () => {
          if (!res.writableEnded) abort.abort(new Error('client closed the request'))
        })
        const result = await this.service.handle(peer, envelope.method, envelope.params ?? {}, {
          signal: abort.signal,
          ip,
        })
        this.send(res, 200, { ok: true, result })
        await this.audit?.log?.({
          action: 'rpc',
          peerId: peer.id,
          ip,
          method: rpcMethod,
          result: 'ok',
          ms: Date.now() - started,
        })
      } finally {
        this.active = Math.max(0, this.active - 1)
      }
    } catch (error) {
      const link = asLinkError(error)
      const message = link.code === 'internal' ? 'internal error' : link.message
      if (link.status >= 500) this.logger?.warn?.(`dsh-link: request failed: ${link.code} ${link.message}`)
      this.send(res, link.status, {
        ok: false,
        error: { code: link.code, message, retryable: link.retryable },
      })
      await this.audit?.log?.({
        action: url.pathname === '/v1/pair' ? 'pair' : 'rpc',
        peerId: peer?.id,
        ip,
        method: rpcMethod,
        result: 'error',
        code: link.status,
        errorCode: link.code,
        ms: Date.now() - started,
      })
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {string} ip
   */
  async handlePair(req, ip) {
    const now = Date.now()
    const entry = this.pairAttempts.get(ip) ?? { count: 0, resetAt: now + PAIR_WINDOW_MS }
    if (now > entry.resetAt) {
      entry.count = 0
      entry.resetAt = now + PAIR_WINDOW_MS
    }
    entry.count += 1
    this.pairAttempts.set(ip, entry)
    if (entry.count > PAIR_MAX_PER_WINDOW) {
      throw new LinkError('rate_limited', 'too many pairing attempts from this address', { retryable: true })
    }

    const body = await readBody(req, 64 * 1024)
    let request
    try {
      request = JSON.parse(body.toString('utf8'))
    } catch {
      throw new LinkError('bad_request', 'pairing body is not valid JSON')
    }
    const pairing = this.pairing
    if (!pairing || pairing.expiresAt <= now) {
      this.pairing = undefined
      throw new LinkError('unauthorized', 'pairing code is missing or expired')
    }
    pairing.attempts += 1
    if (pairing.attempts > MAX_PAIR_ATTEMPTS) {
      this.pairing = undefined
      throw new LinkError('unauthorized', 'too many pairing attempts; generate a new code')
    }
    if (!isPairingCode(request.code)) throw new LinkError('unauthorized', 'invalid pairing code')
    if (pairingCodeHash(normalizePairingCode(request.code)) !== pairing.codeHash) {
      throw new LinkError('unauthorized', 'invalid pairing code')
    }
    if (pairing.boundIp === undefined) pairing.boundIp = ip
    if (pairing.boundIp !== ip) throw new LinkError('unauthorized', 'pairing code is bound to another address')

    let clientPublicKey
    try {
      clientPublicKey = importPublicKey(String(request.clientPublicKey ?? ''))
    } catch {
      throw new LinkError('bad_request', 'invalid client public key')
    }
    const ephemeral = createEcdhKeyPair()
    const shared = deriveSharedSecret(ephemeral.privateKey, clientPublicKey)
    const key = derivePairingKey(shared, pairing.codeHash)
    const peerId = randomId('p')
    const keyId = randomId('k')
    const secret = randomBytes(32).toString('base64')
    const clientName = sanitizeName(request.clientName)
    const box = sealJson(key, { peerId, keyId, secret, serverName: this.config.deviceName, protocol: PROTOCOL })
    await this.secrets.write(peerId, { secret, keyId, side: 'host' })
    this.store.addTrusted({
      id: peerId,
      keyId,
      name: clientName || 'controller',
      clientId: typeof request.clientId === 'string' ? request.clientId.slice(0, 64) : undefined,
      grants: [...this.config.grants.default],
      boundIp: ip,
      createdAt: Date.now(),
    })
    this.pairing = undefined
    return {
      protocol: PROTOCOL,
      peerId,
      keyId,
      serverName: this.config.deviceName,
      serverFingerprint: this.tlsInfo?.fingerprint ?? '',
      serverPublicKey: exportPublicKey(ephemeral.publicKey),
      grants: [...this.config.grants.default],
      box,
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {Buffer} body
   */
  async authenticate(req, body) {
    const header = req.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('DSHLink ')) {
      throw new LinkError('unauthorized', 'missing link credentials')
    }
    const token = header.slice('DSHLink '.length)
    const first = token.indexOf('.')
    const second = token.indexOf('.', first + 1)
    if (first <= 0 || second <= first) throw new LinkError('unauthorized', 'malformed link credentials')
    const peerId = token.slice(0, first)
    const keyId = token.slice(first + 1, second)
    const signature = token.slice(second + 1)
    const timestamp = Number(req.headers['x-dshlink-ts'])
    const nonce = String(req.headers['x-dshlink-nonce'] ?? '')
    const bodyHash = String(req.headers['x-dshlink-body-sha256'] ?? '')
    if (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > 90_000) {
      throw new LinkError('stale_timestamp', 'request timestamp is outside the accepted window')
    }
    if (nonce.length < 8 || nonce.length > 128) throw new LinkError('unauthorized', 'invalid nonce')
    if (!timingSafeEqualStr(sha256Hex(body), bodyHash)) {
      throw new LinkError('unauthorized', 'body digest mismatch')
    }
    const trusted = this.store.getTrusted(peerId)
    if (!trusted || trusted.keyId !== keyId) throw new LinkError('unknown_peer', 'unknown or revoked peer')
    const secret = await this.secrets.read(peerId)
    if (!secret || secret.keyId !== keyId) throw new LinkError('unknown_peer', 'peer secret is unavailable')
    const ok = verifyRequest(
      secret.secret,
      { method: req.method ?? 'POST', path: req.url ?? '', timestamp, nonce, bodyHash },
      signature,
    )
    if (!ok) throw new LinkError('bad_signature', 'request signature is invalid')
    if (!this.nonces.accept(peerId, nonce)) throw new LinkError('replayed', 'request nonce was already used')
    this.checkRate(peerId)
    return trusted
  }

  /** @param {string} peerId */
  checkRate(peerId) {
    const now = Date.now()
    const burst = this.config.limits.ratePerMinute
    const refillPerMs = burst / 60_000
    const bucket = this.buckets.get(peerId) ?? { tokens: burst, last: now }
    bucket.tokens = Math.min(burst, bucket.tokens + (now - bucket.last) * refillPerMs)
    bucket.last = now
    if (bucket.tokens < 1) {
      this.buckets.set(peerId, bucket)
      throw new LinkError('rate_limited', 'request rate exceeded', { status: 429, retryable: true })
    }
    bucket.tokens -= 1
    this.buckets.set(peerId, bucket)
  }

  /**
   * @param {import('node:http').ServerResponse} res
   * @param {number} status
   * @param {unknown} payload
   */
  send(res, status, payload) {
    if (res.writableEnded || res.destroyed) return
    const body = Buffer.from(JSON.stringify(payload), 'utf8')
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(body.length),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    }
    if (status === 413 || status === 429) headers.connection = 'close'
    res.writeHead(status, headers)
    res.end(body)
  }

  async close() {
    this.closed = true
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    const server = this.server
    this.server = undefined
    this.state = 'off'
    if (server) {
      try {
        server.closeAllConnections?.()
      } catch {
        // ignore
      }
      await new Promise(resolve => {
        try {
          server.close(() => resolve())
        } catch {
          resolve()
        }
        setTimeout(resolve, 1000).unref?.()
      })
    }
    await this.audit?.flush?.()
  }
}

/**
 * Read a request body with a strict byte cap.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes
 */
export function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    const fail = error => {
      req.pause()
      reject(error)
    }
    req.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        fail(new LinkError('too_large', `request body exceeds ${maxBytes} bytes`, { status: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', error => reject(new LinkError('bad_request', error.message)))
  })
}

/** @param {unknown} value */
function sanitizeName(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, MAX_CLIENT_NAME)
}

export { PROTOCOL }
