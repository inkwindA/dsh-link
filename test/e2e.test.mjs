import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createNetServer } from 'node:net'
import { promises as fsp } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { AuditLog } from '../lib/audit.js'
import { ApprovalQueue } from '../lib/approvals.js'
import { LinkClient } from '../lib/client.js'
import { resolveConfig } from '../lib/config.js'
import { ExecRunner } from '../lib/exec.js'
import { RootGuard } from '../lib/paths.js'
import { LinkServer } from '../lib/server.js'
import { LinkService } from '../lib/service.js'
import { LinkStore, SecretStore } from '../lib/store.js'
import { TaskManager } from '../lib/tasks.js'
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

function createCtx(services, logger) {
  const effects = []
  const ctx = {
    ...services,
    get: name => services[name],
    on: () => () => {},
    effect: fn => {
      const disposer = fn()
      effects.push(disposer)
      return disposer
    },
    inject: (_names, callback) => callback(ctx),
    logger,
    async dispose() {
      for (const disposer of effects.reverse()) await disposer?.()
    },
  }
  return ctx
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

async function freePort() {
  const server = createNetServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

test('client role registers tools and commands without a listener', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-link-apply-'))
  const logger = createLogger()
  const tools = createTools()
  const commands = createCommands()
  const ctx = createCtx({
    fs: createFakeFs(),
    credentials: createCredentials(),
    tools,
    commands,
  }, logger)
  try {
    apply(ctx, {
      role: 'client',
      stateFile: join(directory, 'state.json'),
      audit: { path: join(directory, 'audit.jsonl') },
    })
    assert.equal(tools.definitions.size, 14)
    assert.ok(tools.definitions.has('link_peers'))
    assert.ok(tools.definitions.has('link_sync_apply'))
    assert.equal(commands.definitions.length, 1)
    const status = await commands.definitions[0].handler({ rawInput: 'status' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /role: client/)
    const peers = await commands.definitions[0].handler({ rawInput: 'peers' })
    assert.match(peers.text, /No peers/)
  } finally {
    await ctx.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test('pairing, signed RPC, path confinement, sync manifest, and audit over TLS', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-link-e2e-'))
  const workspace = join(directory, 'work')
  await fsp.mkdir(join(workspace, 'sub'), { recursive: true })
  await fsp.writeFile(join(workspace, 'a.txt'), 'alpha\nbeta\n', 'utf8')
  await fsp.writeFile(join(workspace, 'sub', 'b.txt'), 'bravo\n', 'utf8')
  const logger = createLogger()
  const ctx = createCtx({
    fs: createFakeFs(),
    credentials: createCredentials(),
    sandboxPolicy: {
      resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }),
    },
  }, logger)
  const port = await freePort()
  const { config } = resolveConfig({
    role: 'both',
    listen: { host: '127.0.0.1', port },
    tls: { mode: 'self-signed' },
    workspaceRoots: [workspace],
    localRoots: [workspace],
    grants: { default: ['read', 'write', 'sync', 'task', 'exec'], requireApproval: [] },
    exec: { enabled: false },
    task: { enabled: true },
    stateFile: join(directory, 'state.json'),
    audit: { path: join(directory, 'audit.jsonl') },
  })
  const store = new LinkStore({ path: config.stateFile, deviceName: 'test-host', logger })
  store.load()
  const secrets = new SecretStore({ ctx, logger })
  const audit = new AuditLog({ path: config.audit.path, maxBytes: 1024 * 1024, keep: 2, logger })
  const guard = new RootGuard({ ctx, roots: config.workspaceRoots, logger })
  const approvals = new ApprovalQueue({ ttlMs: 60_000 })
  const exec = new ExecRunner({ ctx, config, guard, logger })
  const tasks = new TaskManager({ ctx, config, store, guard, logger })
  let server
  const service = new LinkService({
    ctx,
    config,
    store,
    audit,
    guard,
    tasks,
    exec,
    approvals,
    serverInfo: () => server?.serverInfo() ?? { name: 'test-host', fingerprint: '', address: '' },
    logger,
  })
  server = new LinkServer({ ctx, config, store, secrets, audit, service, logger })
  const client = new LinkClient({ ctx, config, store, secrets, logger })
  try {
    await server.start()
    await server.ready
    assert.equal(server.status().state, 'listening')
    const pairing = server.createPairing()
    assert.match(pairing.code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/)
    assert.ok(pairing.fingerprint.length > 20)

    const peer = await client.pair({
      address: pairing.address,
      code: pairing.code,
      pin: pairing.fingerprint,
      name: 'test-host',
    })
    assert.equal(peer.name, 'test-host')
    assert.deepEqual(peer.grants, ['read', 'write', 'sync', 'task', 'exec'])

    const hello = await client.call(peer.id, 'hello')
    assert.equal(hello.protocol, 1)
    assert.ok(hello.roots.some(root => root.available))

    const list = await client.call(peer.id, 'fs.list', { path: '.' })
    assert.ok(list.entries.some(entry => entry.name === 'a.txt'))
    const read = await client.call(peer.id, 'fs.read', { path: 'a.txt', limit: 1 })
    assert.equal(read.content, 'alpha')
    assert.equal(read.totalLines, 2)

    const created = await client.call(peer.id, 'fs.write', { path: 'new.txt', content: 'hello\n' })
    assert.equal(created.operation, 'create')
    assert.equal(await fsp.readFile(join(workspace, 'new.txt'), 'utf8'), 'hello\n')

    const edited = await client.call(peer.id, 'fs.edit', { path: 'new.txt', oldString: 'hello', newString: 'hi' })
    assert.ok(edited.version)
    assert.equal(await fsp.readFile(join(workspace, 'new.txt'), 'utf8'), 'hi\n')

    const deleted = await client.call(peer.id, 'fs.delete', { path: 'new.txt' })
    assert.equal(deleted.deleted, true)
    await assert.rejects(fsp.stat(join(workspace, 'new.txt')))

    const manifest = await client.call(peer.id, 'sync.manifest', { path: '.' })
    assert.ok(manifest.entries.length >= 2)
    assert.ok(manifest.entries.every(entry => typeof entry.sha256 === 'string'))

    await assert.rejects(
      client.call(peer.id, 'fs.read', { path: '../escape.txt' }),
      error => error.code === 'path_outside_root',
    )
    await assert.rejects(
      client.call(peer.id, 'fs.write', { path: '../escape.txt', content: 'nope' }),
      error => error.code === 'path_outside_root',
    )
    await assert.rejects(
      client.call(peer.id, 'exec', { command: 'echo hi' }),
      error => error.code === 'forbidden',
    )
    await assert.rejects(
      client.call(peer.id, 'task.start', { prompt: 'do work' }),
      error => error.code === 'agents_unavailable',
    )
    await assert.rejects(
      client.call(peer.id, 'no.such.method'),
      error => error.code === 'unsupported',
    )

    const auditTail = await client.call(peer.id, 'audit.tail', { count: 20 })
    assert.ok(auditTail.entries.length > 0)
    assert.ok(auditTail.entries.every(entry => entry.peerId === peer.id))

    await assert.rejects(
      client.pair({ address: pairing.address, code: pairing.code, pin: 'ff'.repeat(32), name: 'bad' }),
      error => error.code === 'tls_error' || error.code === 'unreachable' || error.code === 'protocol',
    )
  } finally {
    await server.close()
    await audit.flush()
    await ctx.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})
