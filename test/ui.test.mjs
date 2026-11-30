import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { browseDirectory, mergeConfig, pickDirectory } from '../lib/ui.js'

test('mergeConfig preserves unknown fields and merges nested sections', () => {
  const current = {
    role: 'client',
    deviceName: 'mac',
    listen: { host: '127.0.0.1', port: 47821 },
    tls: { mode: 'self-signed', certFile: '/tmp/cert.pem' },
    limits: { maxFileBytes: 1024 },
    grants: { default: ['read'], requireApproval: ['exec'] },
    sync: { verify: 'auto', allowDelete: false },
  }
  const next = mergeConfig(current, {
    role: 'host',
    listen: { port: 5000 },
    grants: { default: ['read', 'write'] },
    workspaceRoots: ['/tmp/work'],
    sync: { allowDelete: true },
  })
  assert.equal(next.role, 'host')
  assert.equal(next.listen.host, '127.0.0.1')
  assert.equal(next.listen.port, 5000)
  assert.equal(next.tls.mode, 'self-signed')
  assert.equal(next.tls.certFile, '/tmp/cert.pem')
  assert.deepEqual(next.grants.default, ['read', 'write'])
  assert.deepEqual(next.grants.requireApproval, ['exec'])
  assert.deepEqual(next.sync, { verify: 'auto', allowDelete: true })
  assert.deepEqual(next.limits, { maxFileBytes: 1024 })
  assert.deepEqual(next.workspaceRoots, ['/tmp/work'])
})

test('the package exposes a client module and a settings-page manifest', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings'))
  assert.ok(pkg.files.includes('client.js'))
})

test('the browser bundle parses', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.doesNotThrow(() => new Function(source))
  assert.match(source, /settings\.section/)
  assert.match(source, /settings\.section\.icon/)
})


test('pickDirectory uses the native capability', async () => {
  const runtime = {
    ctx: {
      get: name => (name === 'directoryPicker'
        ? { capability: () => ({ kind: 'native', pick: async () => '/tmp/work' }) }
        : undefined),
    },
  }
  assert.deepEqual(await pickDirectory(runtime), { kind: 'native', path: '/tmp/work' })
})

test('pickDirectory returns null when the native chooser is cancelled', async () => {
  const runtime = {
    ctx: {
      get: name => (name === 'directoryPicker'
        ? { capability: () => ({ kind: 'native', pick: async () => null }) }
        : undefined),
    },
  }
  assert.deepEqual(await pickDirectory(runtime), { kind: 'native', path: null })
})

test('browseDirectory lists one level through the browse capability', async () => {
  const listing = {
    path: '/tmp/work',
    home: '/Users/example',
    crumbs: [{ name: '/', path: '/', hidden: false }],
    entries: [{ name: 'src', path: '/tmp/work/src', hidden: false }],
    truncated: false,
  }
  const runtime = {
    ctx: {
      get: name => (name === 'directoryPicker'
        ? { capability: () => ({ kind: 'browse', list: async () => listing }) }
        : undefined),
    },
  }
  const result = await browseDirectory(runtime, { path: '/tmp/work' })
  assert.equal(result.kind, 'browse')
  assert.deepEqual(result.listing, listing)
})

test('pickDirectory fails closed without a mounted picker', async () => {
  await assert.rejects(
    pickDirectory({ ctx: { get: () => undefined } }),
    error => error.code === 'unavailable',
  )
})
