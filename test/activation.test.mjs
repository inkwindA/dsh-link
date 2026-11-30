import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { SecretStore } from '../lib/store.js'
import { createFakeFs } from './helpers/fake-fs.mjs'

function createLogger() {
  const warnings = []
  return {
    warnings,
    info() {},
    warn(message) {
      warnings.push(String(message))
    },
  }
}

function createCredentials() {
  const records = new Map()
  return {
    records,
    async readRecord(key) {
      return records.get(key)
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return next
    },
    async deleteRecord(key) {
      records.delete(key)
    },
  }
}

function createTools() {
  return {
    definitions: new Map(),
    register(definition) {
      this.definitions.set(definition.name, definition)
    },
    get(name) {
      return this.definitions.get(name)
    },
    restrict() {},
  }
}

function createCommands() {
  return {
    definitions: [],
    register(definition) {
      this.definitions.push(definition)
    },
  }
}

test('apply reaches tools and commands only through inject', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-link-inject-'))
  const tools = createTools()
  const commands = createCommands()
  const services = {
    fs: createFakeFs(),
    credentials: createCredentials(),
  }
  const injected = []
  const effects = []
  const ctx = {
    get: name => services[name],
    on: () => () => {},
    effect: fn => {
      const disposer = fn()
      effects.push(disposer)
      return disposer
    },
    inject: (names, callback) => {
      injected.push(names.join(','))
      const child = {
        ...ctx,
        ...(names.includes('tools') ? { tools } : {}),
        ...(names.includes('commands') ? { commands } : {}),
      }
      callback(child)
    },
    logger: createLogger(),
  }
  try {
    apply(ctx, {
      role: 'client',
      stateFile: join(directory, 'state.json'),
      audit: { path: join(directory, 'audit.jsonl') },
    })
    assert.ok(injected.includes('tools'))
    assert.ok(injected.includes('commands'))
    assert.equal(tools.definitions.size, 14)
    assert.equal(commands.definitions.length, 1)
    const status = await commands.definitions[0].handler({ rawInput: 'status' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /role: client/)
  } finally {
    for (const disposer of effects.reverse()) await disposer?.()
    await rm(directory, { recursive: true, force: true })
  }
})

test('SecretStore reads credentials through ctx.get, never a bare property', async () => {
  const records = new Map()
  const credentials = {
    async readRecord(key) {
      return records.get(key)
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return next
    },
    async deleteRecord(key) {
      records.delete(key)
    },
  }
  const ctx = { get: name => (name === 'credentials' ? credentials : undefined) }
  const secrets = new SecretStore({ ctx })
  assert.equal(secrets.available, true)
  const secret = Buffer.alloc(32, 3).toString('base64')
  await secrets.write('p1', { secret, keyId: 'k1', side: 'client' })
  assert.deepEqual(await secrets.read('p1'), { secret, keyId: 'k1', side: 'client' })
  await secrets.delete('p1')
  assert.equal(await secrets.read('p1'), undefined)

  const missing = new SecretStore({ ctx: { get: () => undefined } })
  assert.equal(missing.available, false)
  await assert.rejects(missing.read('p1'), error => error.code === 'credentials_unavailable')
})
