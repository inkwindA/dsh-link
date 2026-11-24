/**
 * TLS material for the host listener. `self-signed` generates an EC P-256
 * certificate once with the system `openssl`; `files` uses an existing pair.
 * Controllers pin the certificate fingerprint, so hostnames and public CAs are
 * not required and plain IP addresses work.
 * @module dsh-link/tls
 */

import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { LinkError } from './errors.js'
import { ensureDir, normalizeFingerprint } from './util.js'

const execFileAsync = promisify(execFile)
const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * @param {{mode: 'self-signed' | 'files' | 'off', certFile?: string, keyFile?: string}} tlsConfig
 * @param {{directory?: string, logger?: {info?: Function, warn: Function}}} [options]
 * @returns {Promise<{key?: string, cert?: string, fingerprint: string, source: string, certPath?: string, keyPath?: string}>}
 */
export async function ensureServerTls(tlsConfig, options = {}) {
  if (!tlsConfig || tlsConfig.mode === 'off') {
    return { fingerprint: '', source: 'off' }
  }
  if (tlsConfig.mode === 'files') {
    const cert = await readRequired(tlsConfig.certFile, 'tls.certFile')
    const key = await readRequired(tlsConfig.keyFile, 'tls.keyFile')
    const fingerprint = fingerprintOfPem(cert)
    assertCertificateUsable(cert)
    return { cert, key, fingerprint, source: 'files', certPath: tlsConfig.certFile, keyPath: tlsConfig.keyFile }
  }
  const directory = options.directory
    ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-link', 'tls')
  const certPath = join(directory, 'cert.pem')
  const keyPath = join(directory, 'key.pem')
  await ensureDir(directory)
  const existing = await readPairIfUsable(certPath, keyPath)
  if (existing) {
    return { ...existing, source: 'self-signed', certPath, keyPath }
  }
  const generated = await generateSelfSigned(certPath, keyPath, options.logger)
  return { ...generated, source: 'self-signed', certPath, keyPath }
}

/** @param {string | undefined} path @param {string} label */
async function readRequired(path, label) {
  if (!path) throw new LinkError('tls_unavailable', `${label} is not configured`)
  try {
    return await fsp.readFile(path, 'utf8')
  } catch (error) {
    throw new LinkError('tls_unavailable', `${label} is unreadable: ${error.message}`)
  }
}

/** @param {string} certPem */
function fingerprintOfPem(certPem) {
  try {
    return normalizeFingerprint(new X509Certificate(certPem))
  } catch (error) {
    throw new LinkError('tls_unavailable', `certificate is invalid: ${error.message}`)
  }
}

/** @param {string} certPem */
function assertCertificateUsable(certPem) {
  const cert = new X509Certificate(certPem)
  const expiresAt = new Date(cert.validTo).getTime()
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new LinkError('tls_unavailable', 'certificate has expired')
  }
}

/**
 * @param {string} certPath
 * @param {string} keyPath
 */
async function readPairIfUsable(certPath, keyPath) {
  let cert
  let key
  try {
    cert = await fsp.readFile(certPath, 'utf8')
    key = await fsp.readFile(keyPath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw new LinkError('tls_unavailable', `could not read TLS material: ${error.message}`)
  }
  try {
    const parsed = new X509Certificate(cert)
    const expiresAt = new Date(parsed.validTo).getTime()
    if (!Number.isFinite(expiresAt) || expiresAt - Date.now() < RENEW_BEFORE_MS) return undefined
    return { cert, key, fingerprint: normalizeFingerprint(parsed) }
  } catch {
    return undefined
  }
}

/**
 * @param {string} certPath
 * @param {string} keyPath
 * @param {{info?: Function, warn: Function} | undefined} logger
 */
async function generateSelfSigned(certPath, keyPath, logger) {
  const args = [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '825',
    '-subj',
    '/CN=dsh-link',
  ]
  try {
    await execFileAsync('openssl', args, { timeout: 30_000 })
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new LinkError(
        'tls_unavailable',
        'openssl is not available; install it, provide tls.certFile/tls.keyFile, or (on a trusted overlay network) set tls.mode: off with allowInsecure: true',
      )
    }
    throw new LinkError('tls_unavailable', `could not generate a self-signed certificate: ${sanitizeCommandError(error)}`)
  }
  await fsp.chmod(keyPath, 0o600).catch(() => {})
  await fsp.chmod(certPath, 0o644).catch(() => {})
  const cert = await fsp.readFile(certPath, 'utf8')
  const key = await fsp.readFile(keyPath, 'utf8')
  const fingerprint = fingerprintOfPem(cert)
  logger?.info?.(`dsh-link: generated self-signed certificate (${fingerprint.slice(0, 16)}…)`)
  return { cert, key, fingerprint }
}

/** @param {unknown} error */
function sanitizeCommandError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\s+/g, ' ').slice(0, 300)
}
