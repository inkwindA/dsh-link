/**
 * Configuration resolution. This plugin deliberately does not export a
 * schemastery `Config`: the bundle is dependency-free, so validation lives
 * here and runs during activation. Invalid security-relevant values throw,
 * which fails this plugin row closed instead of starting a weaker listener.
 * @module dsh-link/config
 */

import { homedir, hostname } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { LinkError } from './errors.js'
import {
  assertAbsolutePath,
  asStringArray,
  clampInt,
  expandHome,
  isLoopbackHost,
  isWildcardHost,
} from './util.js'

export const CAPABILITIES = ['read', 'write', 'sync', 'task', 'exec', 'session', 'session.send']
export const ROLES = ['off', 'client', 'host', 'both']

export const DEFAULT_EXCLUDES = [
  '**/.git/**',
  '**/.hg/**',
  '**/.svn/**',
  '**/node_modules/**',
  '**/.DS_Store',
  '**/.dsh-link/**',
]

/**
 * @param {Record<string, unknown>} raw
 * @param {{env?: Record<string, string | undefined>}} [options]
 */
export function resolveConfig(raw = {}, options = {}) {
  const env = options.env ?? process.env
  const warnings = []
  const input = raw && typeof raw === 'object' ? raw : {}

  const role = stringOr(input.role, 'client')
  if (!ROLES.includes(role)) {
    throw new LinkError('config_invalid', `role must be one of ${ROLES.join(', ')}`)
  }

  const dshHome = expandHome(stringOr(env.DSH_HOME, join(homedir(), '.dsh')))
  const stateDir = join(dshHome, 'dsh-link')
  const deviceName = stringOr(input.deviceName, hostname())

  const listenInput = objectOr(input.listen, {})
  const listenHost = stringOr(listenInput.host, '127.0.0.1')
  if (isWildcardHost(listenHost)) {
    throw new LinkError('config_invalid', 'listen.host must name one interface address, not a wildcard address')
  }
  const listenPort = clampInt(listenInput.port ?? 47821, 1, 65535)
  if (listenPort === 1) {
    throw new LinkError('config_invalid', 'listen.port must be an integer between 1 and 65535')
  }

  const tlsInput = objectOr(input.tls, {})
  const tlsMode = stringOr(tlsInput.mode, 'self-signed')
  if (!['self-signed', 'files', 'off'].includes(tlsMode)) {
    throw new LinkError('config_invalid', 'tls.mode must be self-signed, files, or off')
  }
  const tlsCertFile = tlsInput.certFile ? expandHome(String(tlsInput.certFile)) : undefined
  const tlsKeyFile = tlsInput.keyFile ? expandHome(String(tlsInput.keyFile)) : undefined
  if (tlsMode === 'files' && (!tlsCertFile || !tlsKeyFile)) {
    throw new LinkError('config_invalid', 'tls.mode "files" requires tls.certFile and tls.keyFile')
  }

  const allowInsecure = input.allowInsecure === true
  const workspaceRoots = asStringArray(input.workspaceRoots).map(path => assertAbsolutePath(path, 'workspaceRoots entry'))
  const localRoots = asStringArray(input.localRoots).map(path => assertAbsolutePath(path, 'localRoots entry'))

  const grantsInput = objectOr(input.grants, {})
  const defaultGrants = normalizeCapabilities(grantsInput.default ?? ['read'], 'grants.default')
  const requireApproval = normalizeCapabilities(grantsInput.requireApproval ?? ['exec'], 'grants.requireApproval', { allowEmpty: true })

  const limitsInput = objectOr(input.limits, {})
  const limits = {
    maxBodyBytes: clampInt(limitsInput.maxBodyBytes ?? 8 * 1024 * 1024, 64 * 1024, 64 * 1024 * 1024),
    maxFileBytes: clampInt(limitsInput.maxFileBytes ?? 4 * 1024 * 1024, 1024, 32 * 1024 * 1024),
    maxConcurrent: clampInt(limitsInput.maxConcurrent ?? 8, 1, 64),
    maxManifestEntries: clampInt(limitsInput.maxManifestEntries ?? 50_000, 100, 500_000),
    maxDepth: clampInt(limitsInput.maxDepth ?? 32, 1, 128),
    requestTimeoutMs: clampInt(limitsInput.requestTimeoutMs ?? 30_000, 1000, 120_000),
    pairingTtlMs: clampInt(limitsInput.pairingTtlMs ?? 10 * 60 * 1000, 60_000, 60 * 60 * 1000),
    approvalTtlMs: clampInt(limitsInput.approvalTtlMs ?? 5 * 60 * 1000, 30_000, 60 * 60 * 1000),
    ratePerMinute: clampInt(limitsInput.ratePerMinute ?? 600, 10, 60_000),
  }

  const syncInput = objectOr(input.sync, {})
  const verify = stringOr(syncInput.verify, 'auto')
  if (!['auto', 'hash'].includes(verify)) {
    throw new LinkError('config_invalid', 'sync.verify must be auto or hash')
  }
  const sync = {
    verify,
    allowDelete: syncInput.allowDelete === true,
    exclude: asStringArray(syncInput.exclude).length > 0 ? asStringArray(syncInput.exclude) : [...DEFAULT_EXCLUDES],
    conflictPolicy: normalizeEnum(syncInput.conflictPolicy, ['fail', 'keep-both', 'prefer-local', 'prefer-remote'], 'fail'),
  }

  const taskInput = objectOr(input.task, {})
  const task = {
    enabled: taskInput.enabled !== false,
    maxConcurrent: clampInt(taskInput.maxConcurrent ?? 1, 1, 8),
    maxDurationMs: clampInt(taskInput.maxDurationMs ?? 30 * 60 * 1000, 30_000, 6 * 60 * 60 * 1000),
    dailyTaskLimit: clampInt(taskInput.dailyTaskLimit ?? 20, 1, 10_000),
    maxTokens: clampInt(taskInput.maxTokens ?? 32_768, 256, 1_000_000),
    waitMs: clampInt(taskInput.waitMs ?? 0, 0, 60_000),
  }

  const shareInput = objectOr(input.share, {})
  const share = {
    defaultMode: normalizeEnum(shareInput.defaultMode, ['read', 'write'], 'write'),
    ttlMs: clampInt(shareInput.ttlMs ?? 24 * 60 * 60 * 1000, 60_000, 30 * 24 * 60 * 60 * 1000),
  }

  const execInput = objectOr(input.exec, {})
  const exec = {
    enabled: execInput.enabled === true,
    allowUnsandboxed: execInput.allowUnsandboxed === true,
    timeoutMs: clampInt(execInput.timeoutMs ?? 120_000, 1000, 30 * 60 * 1000),
    maxOutputBytes: clampInt(execInput.maxOutputBytes ?? 256 * 1024, 1024, 4 * 1024 * 1024),
  }

  const toolsInput = objectOr(input.tools, {})
  const tools = { enabled: toolsInput.enabled !== false }

  const auditInput = objectOr(input.audit, {})
  const audit = {
    path: resolvePath(expandHome(stringOr(auditInput.path, join(stateDir, 'audit.jsonl')))),
    maxBytes: clampInt(auditInput.maxBytes ?? 10 * 1024 * 1024, 64 * 1024, 1024 * 1024 * 1024),
    keep: clampInt(auditInput.keep ?? 5, 1, 20),
  }

  const stateFile = resolvePath(expandHome(stringOr(input.stateFile, join(stateDir, 'state.json'))))

  const wantsHost = role === 'host' || role === 'both'
  const wantsClient = role === 'client' || role === 'both'

  if (wantsHost) {
    if (workspaceRoots.length === 0) {
      throw new LinkError('config_invalid', 'role "host" requires at least one workspaceRoots entry')
    }
    if (!isLoopbackHost(listenHost) && tlsMode === 'off' && !allowInsecure) {
      throw new LinkError(
        'config_invalid',
        'refusing a non-loopback listener without TLS; set tls.mode, or allowInsecure: true to accept the risk',
      )
    }
    if (!isLoopbackHost(listenHost) && !allowInsecure) {
      warnings.push('listener is reachable beyond loopback; keep the port behind ZeroTier or a firewall')
    }
    if (tlsMode === 'off' && allowInsecure) {
      warnings.push('TLS is disabled; traffic is only protected by the network layer')
    }
  }
  if (wantsClient && localRoots.length === 0) {
    warnings.push('no localRoots configured; sync sources default to the calling session workspace')
  }

  return {
    config: {
      role,
      deviceName,
      stateFile,
      listen: { host: listenHost, port: listenPort },
      tls: { mode: tlsMode, certFile: tlsCertFile, keyFile: tlsKeyFile },
      allowInsecure,
      workspaceRoots,
      localRoots,
      grants: { default: defaultGrants, requireApproval },
      limits,
      sync,
      task,
      share,
      exec,
      tools,
      audit,
      pairingTtlMs: limits.pairingTtlMs,
      approvalTtlMs: limits.approvalTtlMs,
    },
    warnings,
  }
}

/** @param {unknown} value @param {string} fallback */
function stringOr(value, fallback) {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

/** @param {unknown} value @param {Record<string, unknown>} fallback */
function objectOr(value, fallback) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback
}

/** @param {unknown} value @param {string[]} allowed @param {string} fallback */
function normalizeEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

/**
 * @param {unknown} value
 * @param {string} label
 * @param {{allowEmpty?: boolean}} [options]
 */
function normalizeCapabilities(value, label, options = {}) {
  if (!Array.isArray(value)) {
    throw new LinkError('config_invalid', `${label} must be an array of capabilities`)
  }
  const result = [...new Set(value.map(item => String(item)))]
  for (const item of result) {
    if (!CAPABILITIES.includes(item)) {
      throw new LinkError('config_invalid', `${label} contains unknown capability "${item}"`)
    }
  }
  if (result.length === 0 && !options.allowEmpty) {
    throw new LinkError('config_invalid', `${label} must grant at least one capability`)
  }
  return result
}
