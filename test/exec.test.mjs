import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalQueue } from '../lib/approvals.js'
import { resolveConfig } from '../lib/config.js'
import { ExecRunner } from '../lib/exec.js'
import { RootGuard } from '../lib/paths.js'
import { LinkService } from '../lib/service.js'
import { createFakeFs } from './helpers/fake-fs.mjs'

function createShell() {
  return {
    sandboxMode: 'workspace-write',
    resolve(request) {
      return {
        ...request,
        timeoutMs: request.timeoutMs ?? 1000,
        stdoutMaxBytes: request.stdoutMaxBytes ?? 1024,
      }
    },
    async execute(spec) {
      return {
        async result() {
          return {
            exitCode: 0,
            signal: null,
            timedOut: false,
            aborted: false,
            timeoutMs: spec.timeoutMs,
            stdout: { text: `ok ${spec.command}`, truncated: false },
            stderr: { text: '', truncated: false },
          }
        },
      }
    },
  }
}

async function setup(options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-link-exec-'))
  const root = join(directory, 'work')
  const { config } = resolveConfig({
    role: 'host',
    workspaceRoots: [root],
    listen: { host: '127.0.0.1', port: 47821 },
    tls: { mode: 'self-signed' },
    exec: { enabled: true, allowUnsandboxed: false },
    grants: { default: ['read', 'exec'], requireApproval: ['exec'] },
    stateFile: join(directory, 'state.json'),
    audit: { path: join(directory, 'audit.jsonl') },
  })
  const logger = { warn() {}, info() {} }
  const shell = options.shell ?? createShell()
  const ctx = {
    fs: createFakeFs(),
    shell,
    get(name) {
      if (name === 'fs') return this.fs
      if (name === 'shell') return this.shell
      return undefined
    },
  }
  const guard = new RootGuard({ ctx, roots: config.workspaceRoots, logger })
  const approvals = new ApprovalQueue({ ttlMs: 60_000 })
  const exec = new ExecRunner({ ctx, config, guard, logger })
  const service = new LinkService({
    ctx,
    config,
    store: {},
    audit: { async log() {} },
    guard,
    tasks: {},
    exec,
    approvals,
    serverInfo: () => ({ name: 'host', fingerprint: 'ff', address: 'https://127.0.0.1:47821' }),
    logger,
  })
  return { directory, root, config, guard, approvals, exec, service }
}

test('exec requires an approval bound to the exact command', async () => {
  const { directory, approvals, service } = await setup()
  const peer = { id: 'p1', grants: ['read', 'exec'] }
  try {
    const pending = await service.handle(peer, 'exec', { command: 'echo one' })
    assert.equal(pending.pending, true)
    assert.ok(pending.approvalId)
    const status = await service.handle(peer, 'approval.status', { approvalId: pending.approvalId })
    assert.equal(status.status, 'pending')
    approvals.approve(pending.approvalId)
    const result = await service.handle(peer, 'exec', { command: 'echo one', approvalId: pending.approvalId })
    assert.equal(result.exitCode, 0)
    assert.match(result.stdout, /echo one/)
    await assert.rejects(
      service.handle(peer, 'exec', { command: 'echo one', approvalId: pending.approvalId }),
      error => error.code === 'approval_required',
    )
    const second = await service.handle(peer, 'exec', { command: 'echo two' })
    approvals.approve(second.approvalId)
    await assert.rejects(
      service.handle(peer, 'exec', { command: 'echo different', approvalId: second.approvalId }),
      error => error.code === 'approval_required',
    )
  } finally {
    approvals.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test('exec is refused when the shell has no sandbox backend', async () => {
  const shell = createShell()
  shell.sandboxMode = undefined
  const { directory, exec } = await setup({ shell })
  try {
    await assert.rejects(
      exec.run({ command: 'echo hi' }),
      error => error.code === 'sandbox_unavailable',
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('exec is refused when disabled', async () => {
  const { directory, config, exec } = await setup()
  config.exec.enabled = false
  try {
    await assert.rejects(
      exec.run({ command: 'echo hi' }),
      error => error.code === 'forbidden',
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
