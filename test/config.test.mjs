import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../lib/config.js'

test('client defaults are safe', () => {
  const { config } = resolveConfig({ role: 'client' })
  assert.equal(config.role, 'client')
  assert.equal(config.listen.host, '127.0.0.1')
  assert.equal(config.listen.port, 47821)
  assert.equal(config.tls.mode, 'self-signed')
  assert.deepEqual(config.grants.default, ['read'])
  assert.deepEqual(config.grants.requireApproval, ['exec'])
  assert.equal(config.exec.enabled, false)
  assert.equal(config.sync.allowDelete, false)
  assert.equal(config.limits.maxConcurrent, 8)
})

test('a wildcard listener is rejected', () => {
  assert.throws(
    () => resolveConfig({ role: 'host', workspaceRoots: ['/tmp'], listen: { host: '0.0.0.0', port: 47821 } }),
    /wildcard/,
  )
  assert.throws(
    () => resolveConfig({ role: 'host', workspaceRoots: ['/tmp'], listen: { host: '::', port: 47821 } }),
    /wildcard/,
  )
})

test('host role requires a workspace root', () => {
  assert.throws(() => resolveConfig({ role: 'host' }), /workspaceRoots/)
})

test('a non-loopback listener without TLS fails closed', () => {
  assert.throws(
    () => resolveConfig({
      role: 'host',
      workspaceRoots: ['/tmp'],
      listen: { host: '10.147.20.5', port: 47821 },
      tls: { mode: 'off' },
    }),
    /without TLS/,
  )
  const { config, warnings } = resolveConfig({
    role: 'host',
    workspaceRoots: ['/tmp'],
    listen: { host: '10.147.20.5', port: 47821 },
    tls: { mode: 'off' },
    allowInsecure: true,
  })
  assert.equal(config.allowInsecure, true)
  assert.ok(warnings.some(warning => warning.includes('TLS is disabled')))
})

test('tls files mode requires both paths', () => {
  assert.throws(
    () => resolveConfig({
      role: 'host',
      workspaceRoots: ['/tmp'],
      tls: { mode: 'files', certFile: '/tmp/cert.pem' },
    }),
    /certFile and tls.keyFile/,
  )
})

test('relative workspace roots are rejected', () => {
  assert.throws(
    () => resolveConfig({ role: 'host', workspaceRoots: ['relative/path'] }),
    /absolute/,
  )
})

test('unknown capabilities are rejected', () => {
  assert.throws(
    () => resolveConfig({ role: 'host', workspaceRoots: ['/tmp'], grants: { default: ['admin'] } }),
    /unknown capability/,
  )
})

test('sync.verify accepts only auto or hash', () => {
  assert.throws(() => resolveConfig({ role: 'client', sync: { verify: 'mtime' } }), /auto or hash/)
  assert.equal(resolveConfig({ role: 'client', sync: { verify: 'hash' } }).config.sync.verify, 'hash')
})

test('role off mounts nothing', () => {
  const { config } = resolveConfig({ role: 'off' })
  assert.equal(config.role, 'off')
})
