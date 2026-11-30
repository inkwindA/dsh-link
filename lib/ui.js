/**
 * Local settings API for the DSH Web GUI.
 *
 * These routes live on the GUI's own `ctx.webServer`, not on the remote link
 * listener. Every request is admitted through `ctx.connection`, so it carries
 * the same browser-session, Host, and Origin checks as the Host `/api` routes.
 * They never expose peer secrets: state contains metadata only, and pairing
 * codes are returned only to the authenticated local browser.
 * @module dsh-link/ui
 */

import { LinkError, asLinkError } from './errors.js'
import { resolveConfig } from './config.js'
import { readBody } from './server.js'
import { networkInterfaces } from 'node:os'
import { isPlainObject } from './util.js'

const PREFIX = '/dsh-link/ui'
const MAX_BODY_BYTES = 1024 * 1024

/**
 * @param {any} ctx injected child context with `webServer` and `connection`
 * @param {any} runtime plugin runtime
 */
export function registerUi(ctx, runtime) {
  if (typeof ctx.webServer?.register !== 'function' || typeof ctx.connection?.admit !== 'function') return
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: (req, res) => {
        void handle(ctx, runtime, req, res)
      },
    }),
    'dsh-link: settings API',
  )
}

/**
 * @param {any} ctx
 * @param {any} runtime
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
async function handle(ctx, runtime, req, res) {
  try {
    const admission = ctx.connection.admit(req)
    if ('rejection' in admission) {
      send(res, admission.rejection, {
        ok: false,
        error: { code: admission.rejection === 401 ? 'unauthorized' : 'forbidden', message: 'settings API is not authorized' },
      })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === `${PREFIX}/state`) {
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'GET required' } })
        return
      }
      send(res, 200, { ok: true, result: snapshot(runtime) })
      return
    }
    if (url.pathname === `${PREFIX}/action`) {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'POST required' } })
        return
      }
      const contentType = String(req.headers['content-type'] ?? '')
      if (!contentType.includes('application/json')) {
        send(res, 415, { ok: false, error: { code: 'bad_request', message: 'application/json required' } })
        return
      }
      const raw = await readBody(req, MAX_BODY_BYTES)
      let body
      try {
        body = JSON.parse(raw.toString('utf8'))
      } catch {
        throw new LinkError('bad_request', 'request body is not valid JSON')
      }
      if (!isPlainObject(body) || typeof body.action !== 'string') {
        throw new LinkError('bad_request', 'action is required')
      }
      const payload = isPlainObject(body.payload) ? body.payload : body
      const result = await runAction(runtime, body.action, payload)
      send(res, 200, { ok: true, result })
      return
    }
    send(res, 404, { ok: false, error: { code: 'not_found', message: 'unknown settings endpoint' } })
  } catch (error) {
    const link = asLinkError(error)
    const message = link.code === 'internal' ? 'settings API failed' : link.message
    send(res, link.status, { ok: false, error: { code: link.code, message, retryable: link.retryable } })
  }
}

/**
 * @param {any} runtime
 * @param {string} action
 * @param {Record<string, any>} payload
 */
async function runAction(runtime, action, payload) {
  switch (action) {
    case 'state':
      return snapshot(runtime)
    case 'config':
      return saveConfig(runtime, payload.config)
    case 'pair': {
      requireHost(runtime)
      const pairing = runtime.server.createPairing()
      await audit(runtime, 'pair', 'ok')
      return pairing
    }
    case 'probe': {
      requireClient(runtime)
      return runtime.client.probe(requiredString(payload.address, 'address'))
    }
    case 'add': {
      requireClient(runtime)
      const peer = await runtime.client.pair({
        address: requiredString(payload.address, 'address'),
        code: requiredString(payload.code, 'code'),
        pin: typeof payload.pin === 'string' ? payload.pin : undefined,
        name: typeof payload.name === 'string' ? payload.name : undefined,
        allowAnyCertificate: payload.allowAnyCertificate === true,
      })
      await audit(runtime, 'add', 'ok', peer.id)
      return peer
    }
    case 'remove': {
      requireClient(runtime)
      const peer = await runtime.client.removePeer(requiredString(payload.peer, 'peer'))
      await audit(runtime, 'remove', 'ok', peer.id)
      return { id: peer.id, name: peer.name }
    }
    case 'use': {
      requireClient(runtime)
      const peer = runtime.client.peer(requiredString(payload.peer, 'peer'))
      runtime.store.setDefaultPeer(peer.id)
      await audit(runtime, 'use', 'ok', peer.id)
      return { id: peer.id, name: peer.name }
    }
    case 'setAddress': {
      requireClient(runtime)
      const peer = await runtime.client.setAddress(
        requiredString(payload.peer, 'peer'),
        requiredString(payload.address, 'address'),
      )
      await audit(runtime, 'setAddress', 'ok', peer.id)
      return peer
    }
    case 'approve': {
      requireHost(runtime)
      const entry = runtime.approvals.approve(requiredString(payload.id, 'id'))
      await audit(runtime, 'approve', 'ok', entry.peerId)
      return { id: entry.id, status: entry.status }
    }
    case 'deny': {
      requireHost(runtime)
      const entry = runtime.approvals.deny(requiredString(payload.id, 'id'))
      await audit(runtime, 'deny', 'ok', entry.peerId)
      return { id: entry.id, status: entry.status }
    }
    case 'revoke': {
      requireHost(runtime)
      const ref = requiredString(payload.peer, 'peer')
      const trusted = runtime.store.listTrusted().find(item => item.id === ref || item.name === ref)
      if (!trusted) throw new LinkError('not_found', 'unknown paired controller')
      await runtime.server.revoke(trusted.id)
      await audit(runtime, 'revoke', 'ok', trusted.id)
      return { id: trusted.id, name: trusted.name }
    }
    case 'audit': {
      const count = Math.max(1, Math.min(Number(payload.count ?? 50), 200))
      return { entries: await runtime.audit.tail(count) }
    }
    case 'sessions': {
      requireClient(runtime)
      const peer = peerRef(runtime, payload.peer)
      return runtime.client.call(peer.id, 'session.list', {}, { timeoutMs: 20_000 })
    }
    case 'transcript': {
      requireClient(runtime)
      const peer = peerRef(runtime, payload.peer)
      return runtime.client.call(peer.id, 'session.read', {
        sessionId: requiredString(payload.sessionId, 'sessionId'),
      }, { timeoutMs: 20_000 })
    }
    case 'prompt': {
      requireClient(runtime)
      const peer = peerRef(runtime, payload.peer)
      return runtime.client.call(peer.id, 'session.prompt', {
        sessionId: requiredString(payload.sessionId, 'sessionId'),
        text: requiredString(payload.text, 'text'),
      }, { timeoutMs: 30_000 })
    }
    case 'createShare': {
      requireHost(runtime)
      const sessionId = requiredString(payload.sessionId, 'sessionId')
      const query = runtime.ctx.get?.('sessionQuery')
      if (!query || typeof query.readTitleSnapshot !== 'function') {
        throw new LinkError('unsupported', 'session history is unavailable on this host')
      }
      let observation
      try {
        observation = await query.readTitleSnapshot(sessionId)
      } catch {
        throw new LinkError('not_found', 'session not found')
      }
      if (!observation?.session || observation.session.origin === 'subagent') {
        throw new LinkError('not_found', 'session cannot be shared')
      }
      const cwd = observation.session.cwd
      if (!cwd) throw new LinkError('not_found', 'session has no working directory')
      try {
        await runtime.guard.resolve(cwd, {})
      } catch {
        throw new LinkError('forbidden', 'session is outside workspaceRoots')
      }
      const trusted = runtime.store.listTrusted()
      const target = payload.peer
        ? trusted.find(peer => peer.id === payload.peer || peer.name === payload.peer)
        : trusted[trusted.length - 1]
      if (!target) throw new LinkError('bad_request', 'pair a controller first')
      const mode = payload.mode === 'read' || payload.mode === 'write'
        ? payload.mode
        : runtime.config.share.defaultMode
      const ttlMs = payload.ttlMs === undefined ? runtime.config.share.ttlMs : Number(payload.ttlMs)
      const { record, token } = await runtime.shares.create({
        sessionId,
        peerId: target.id,
        mode,
        ttlMs,
      })
      await audit(runtime, 'share', 'ok', target.id)
      return {
        id: record.id,
        link: buildShareLink(target.id, token),
        mode: record.mode,
        expiresAt: record.expiresAt,
        peer: { id: target.id, name: target.name },
      }
    }
    case 'shares': {
      requireHost(runtime)
      const query = runtime.ctx.get?.('sessionQuery')
      const trusted = runtime.store.listTrusted()
      const records = await runtime.shares.list()
      const shares = []
      for (const record of records) {
        if (record.revokedAt !== undefined) continue
        if (record.expiresAt <= Date.now()) continue
        let title
        if (query && typeof query.readTitle === 'function') {
          try { title = (await query.readTitle(record.sessionId))?.title } catch {}
        }
        shares.push({
          ...record,
          title: title ?? record.sessionId,
          peerName: trusted.find(peer => peer.id === record.peerId)?.name ?? record.peerId,
        })
      }
      return { shares }
    }
    case 'revokeShare': {
      requireHost(runtime)
      const record = await runtime.shares.revoke(requiredString(payload.id, 'id'))
      if (!record) throw new LinkError('not_found', 'share not found')
      await audit(runtime, 'revokeShare', 'ok', record.peerId)
      return record
    }
    case 'shareOpen': {
      requireClient(runtime)
      const peer = peerRef(runtime, payload.peer)
      return runtime.client.call(peer.id, 'share.open', {
        token: requiredString(payload.token, 'token'),
      }, { timeoutMs: 20_000 })
    }
    case 'shareRead': {
      requireClient(runtime)
      const peer = peerRef(runtime, payload.peer)
      return runtime.client.call(peer.id, 'share.read', {
        token: requiredString(payload.token, 'token'),
      }, { timeoutMs: 20_000 })
    }
    case 'sharePrompt': {
      requireClient(runtime)
      const peer = peerRef(runtime, payload.peer)
      return runtime.client.call(peer.id, 'share.prompt', {
        token: requiredString(payload.token, 'token'),
        text: requiredString(payload.text, 'text'),
      }, { timeoutMs: 30_000 })
    }
    case 'pickDirectory':
      return pickDirectory(runtime, payload)
    case 'browseDirectory':
      return browseDirectory(runtime, payload)
    default:
      throw new LinkError('bad_request', `unknown action "${action}"`)
  }
}

/**
 * Open the host's directory picker. Native backends open the OS chooser and
 * resolve one path; browse backends return the first listing so the page can
 * render an in-app browser.
 * @param {any} runtime
 * @param {Record<string, any>} payload
 */
export async function pickDirectory(runtime, payload = {}) {
  const picker = runtime.ctx.get('directoryPicker')
  if (!picker || typeof picker.capability !== 'function') {
    throw new LinkError('unavailable', 'directory picker is not mounted in this profile')
  }
  const capability = picker.capability()
  if (capability?.kind === 'native') {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 120_000)
    timer.unref?.()
    try {
      const path = await capability.pick(controller.signal)
      return { kind: 'native', path: path ?? null }
    } catch (error) {
      if (error?.name === 'AbortError') return { kind: 'native', path: null, cancelled: true }
      throw new LinkError('bad_request', `directory picker failed: ${error?.message ?? error}`)
    } finally {
      clearTimeout(timer)
    }
  }
  if (capability?.kind === 'browse') {
    const path = typeof payload.path === 'string' && payload.path.length > 0 ? payload.path : undefined
    return { kind: 'browse', listing: await browseListing(capability, path) }
  }
  throw new LinkError('unsupported', 'this host has no supported directory picker')
}

/**
 * @param {any} runtime
 * @param {Record<string, any>} payload
 */
export async function browseDirectory(runtime, payload = {}) {
  const picker = runtime.ctx.get('directoryPicker')
  if (!picker || typeof picker.capability !== 'function') {
    throw new LinkError('unavailable', 'directory picker is not mounted in this profile')
  }
  const capability = picker.capability()
  if (capability?.kind !== 'browse') {
    throw new LinkError('unsupported', 'this host uses a native directory picker')
  }
  const path = typeof payload.path === 'string' && payload.path.length > 0 ? payload.path : undefined
  return { kind: 'browse', listing: await browseListing(capability, path) }
}

/** @param {any} capability @param {string | undefined} path */
async function browseListing(capability, path) {
  try {
    return await capability.list(path)
  } catch (error) {
    throw new LinkError('bad_request', `cannot list directory: ${error?.message ?? error}`)
  }
}

/** @param {any} runtime */
function snapshot(runtime) {
  const config = runtime.config
  const isHost = config.role === 'host' || config.role === 'both'
  const isClient = config.role === 'client' || config.role === 'both'
  return {
    version: '0.3.0',
    role: config.role,
    device: { id: runtime.store.deviceId, name: runtime.store.deviceName },
    capabilities: { host: isHost, client: isClient },
    listener: isHost && runtime.server ? runtime.server.status() : null,
    peers: runtime.store.listPeers().map(peer => ({
      id: peer.id,
      name: peer.name,
      address: peer.address,
      grants: peer.grants ?? [],
      fingerprint: peer.fingerprint ?? '',
      default: runtime.store.state.defaultPeer === peer.id,
    })),
    trusted: runtime.store.listTrusted().map(peer => ({
      id: peer.id,
      name: peer.name,
      grants: peer.grants ?? [],
      createdAt: peer.createdAt,
    })),
    approvals: runtime.approvals.list(),
    localAddresses: listLocalAddresses(),
    config: {
      role: config.role,
      deviceName: config.deviceName,
      listen: { host: config.listen.host, port: config.listen.port },
      tls: { mode: config.tls.mode, hasFiles: Boolean(config.tls.certFile && config.tls.keyFile) },
      allowInsecure: config.allowInsecure,
      workspaceRoots: [...config.workspaceRoots],
      localRoots: [...config.localRoots],
      grants: {
        default: [...config.grants.default],
        requireApproval: [...config.grants.requireApproval],
      },
      share: { defaultMode: config.share.defaultMode, ttlMs: config.share.ttlMs },
      sync: {
        verify: config.sync.verify,
        allowDelete: config.sync.allowDelete,
        conflictPolicy: config.sync.conflictPolicy,
      },
      task: {
        enabled: config.task.enabled,
        maxConcurrent: config.task.maxConcurrent,
        maxDurationMs: config.task.maxDurationMs,
        dailyTaskLimit: config.task.dailyTaskLimit,
      },
      exec: { enabled: config.exec.enabled, allowUnsandboxed: config.exec.allowUnsandboxed },
      limits: {
        maxBodyBytes: config.limits.maxBodyBytes,
        maxFileBytes: config.limits.maxFileBytes,
        maxConcurrent: config.limits.maxConcurrent,
        ratePerMinute: config.limits.ratePerMinute,
      },
    },
  }
}

/** Non-internal interface addresses, IPv4 first, for the listener picker. */
function listLocalAddresses() {
  const rows = []
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry || entry.internal) continue
      rows.push({ name, address: entry.address, family: String(entry.family) })
    }
  }
  rows.sort((left, right) => {
    const family = (left.family === 'IPv4' ? 0 : 1) - (right.family === 'IPv4' ? 0 : 1)
    if (family !== 0) return family
    if (left.name !== right.name) return left.name < right.name ? -1 : 1
    return left.address < right.address ? -1 : left.address > right.address ? 1 : 0
  })
  return rows
}

/**
 * Merge the editable fields into the current row config and persist through the
 * config editor. Editing an ordinary field restarts this plugin, so the browser
 * response may race the restart; the UI treats a lost response as "reload".
 * @param {any} runtime
 * @param {Record<string, any>} patch
 */
async function saveConfig(runtime, patch) {
  if (!isPlainObject(patch)) throw new LinkError('bad_request', 'config patch is required')
  const entry = runtime.ctx.fiber?.entry
  const editor = runtime.ctx.get('configEditor')
  if (!entry || typeof editor?.edit !== 'function') {
    throw new LinkError(
      'unavailable',
      'configuration editor is not available in this profile; edit the dsh-link row in cordis.patch.yml',
    )
  }
  const current = isPlainObject(entry.options?.config) ? entry.options.config : runtime.config
  const merged = mergeConfig(current, patch)
  resolveConfig(merged)
  await audit(runtime, 'config', 'ok')
  await editor.edit(entry, () => merged)
  return { saved: true, restarting: true }
}

/**
 * @param {Record<string, any>} current
 * @param {Record<string, any>} patch
 */
export function mergeConfig(current, patch) {
  const next = { ...current }
  for (const key of ['role', 'deviceName', 'allowInsecure', 'workspaceRoots', 'localRoots']) {
    if (patch[key] !== undefined) next[key] = patch[key]
  }
  for (const key of ['listen', 'tls', 'grants', 'sync', 'task', 'exec']) {
    if (isPlainObject(patch[key])) next[key] = { ...(isPlainObject(current[key]) ? current[key] : {}), ...patch[key] }
  }
  return next
}

/** @param {any} runtime */
function requireHost(runtime) {
  if (runtime.config.role !== 'host' && runtime.config.role !== 'both') {
    throw new LinkError('forbidden', 'this instance runs as a client; set role: host to manage pairing')
  }
  if (!runtime.server) throw new LinkError('unavailable', 'host listener is not mounted')
}

/** @param {any} runtime */
/** @param {any} runtime @param {unknown} value */
function peerRef(runtime, value) {
  const ref = typeof value === 'string' && value ? value : runtime.store.state.defaultPeer
  if (typeof ref !== 'string' || !ref) throw new LinkError('bad_request', 'peer is required')
  return runtime.client.peer(ref)
}

/** @param {string} peerId @param {string} token */
function buildShareLink(peerId, token) {
  const params = new URLSearchParams({ peer: peerId, token })
  return `dshlink://session?${params.toString()}`
}

function requireClient(runtime) {
  if (runtime.config.role !== 'client' && runtime.config.role !== 'both') {
    throw new LinkError('forbidden', 'this instance runs as a host; set role: client to manage peers')
  }
}

/** @param {unknown} value @param {string} name */
function requiredString(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new LinkError('bad_request', `${name} is required`)
  }
  return value.trim()
}

/** @param {any} runtime @param {string} action @param {string} result @param {string} [peerId] */
async function audit(runtime, action, result, peerId) {
  try {
    await runtime.audit.log({ action: `ui.${action}`, result, ...(peerId ? { peerId } : {}) })
  } catch {
    // Audit failure must not fail the UI action.
  }
}

/** @param {import('node:http').ServerResponse} res @param {number} status @param {unknown} payload */
function send(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}
