import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { LinkStore } from '../lib/store.js'
import { TaskManager } from '../lib/tasks.js'

function createHarness(options = {}) {
  const calls = { restrict: [], approval: [], append: [] }
  const events = []
  let resolveIdle
  const idle = new Promise(resolve => {
    resolveIdle = resolve
  })
  const session = {
    header: { cwd: options.root },
    events,
    append(type, data) {
      calls.append.push(type)
      events.push({ seq: events.length, type, data })
    },
  }
  const agent = {
    session,
    status: 'running',
    followup(message) {
      events.push({ seq: events.length, type: 'user/message', data: { message } })
      queueMicrotask(() => {
        events.push({
          seq: events.length,
          type: 'assistant/message',
          data: {
            message: { content: [{ type: 'text', text: `done: ${message.content[0].text}` }] },
            usage: { input_tokens: 3, output_tokens: 4 },
          },
        })
        agent.status = 'idle'
        resolveIdle()
      })
    },
    whenIdle() {
      return idle
    },
    cancel() {
      agent.status = 'idle'
      resolveIdle()
    },
  }
  const tools = {
    get(name) {
      return ['ask_user_question', 'link_task_start', 'write'].includes(name) ? { name } : undefined
    },
    restrict(filter) {
      calls.restrict.push(filter)
    },
  }
  const agents = {
    async create(request) {
      await request.setup({
        get: name => (name === 'tools' ? tools : undefined),
      }, agent)
      calls.created = request
      return { agent, dispose: async () => {} }
    },
  }
  const ctx = {
    agents,
    get(name) {
      if (name === 'agents') return agents
      if (name === 'sandboxPolicy') {
        return {
          resolve: () => ({ mode: options.sandboxMode ?? 'workspace-write', workspaceRoot: options.root }),
        }
      }
      if (name === 'userApproval') {
        return {
          setApprovalPolicy(sessionValue, policy) {
            calls.approval.push({ session: sessionValue, policy })
          },
        }
      }
      return undefined
    },
  }
  return { ctx, agent, calls }
}

test('remote task forces sandbox, denies interactive tools, and returns a transcript', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-link-task-'))
  const root = join(directory, 'work')
  const { ctx, calls } = createHarness({ root })
  const { config } = resolveConfig({
    role: 'host',
    workspaceRoots: [root],
    listen: { host: '127.0.0.1', port: 47821 },
    tls: { mode: 'self-signed' },
    task: { enabled: true, dailyTaskLimit: 5 },
    stateFile: join(directory, 'state.json'),
    audit: { path: join(directory, 'audit.jsonl') },
  })
  const store = new LinkStore({ path: config.stateFile, logger: { warn() {} } })
  store.load()
  const tasks = new TaskManager({
    ctx,
    config,
    store,
    guard: { ensureRoot: async () => ({ name: 'work', path: root }) },
    logger: { warn() {}, info() {} },
  })
  try {
    const started = await tasks.start('p1', { prompt: 'inspect the project' })
    await new Promise(resolve => setTimeout(resolve, 20))
    const first = tasks.poll('p1', { taskId: started.taskId })
    assert.equal(first.status, 'done')
    assert.match(first.messages[0].text, /done: inspect the project/)
    assert.match(first.result, /done: inspect the project/)
    assert.deepEqual(first.usage, { input_tokens: 3, output_tokens: 4 })
    assert.deepEqual(calls.append, ['sandbox/mode'])
    assert.equal(calls.approval[0].policy, 'never')
    assert.equal(calls.restrict.length, 1)
    assert.ok(calls.restrict[0].deny.includes('ask_user_question'))
    assert.ok(calls.restrict[0].deny.includes('link_task_start'))
    assert.ok(!calls.restrict[0].deny.includes('write'))
    const second = tasks.poll('p1', { taskId: started.taskId })
    assert.equal(second.messages.length, 0)
    assert.match(second.result, /done:/)
  } finally {
    await tasks.dispose()
    await store.writeQueue
    await rm(directory, { recursive: true, force: true })
  }
})

test('a task is refused when the host cannot force a confined sandbox', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-link-task-bad-'))
  const root = join(directory, 'work')
  const { ctx } = createHarness({ root, sandboxMode: 'danger-full-access' })
  const { config } = resolveConfig({
    role: 'host',
    workspaceRoots: [root],
    listen: { host: '127.0.0.1', port: 47821 },
    tls: { mode: 'self-signed' },
    stateFile: join(directory, 'state.json'),
    audit: { path: join(directory, 'audit.jsonl') },
  })
  const store = new LinkStore({ path: config.stateFile, logger: { warn() {} } })
  store.load()
  const tasks = new TaskManager({
    ctx,
    config,
    store,
    guard: { ensureRoot: async () => ({ name: 'work', path: root }) },
    logger: { warn() {}, info() {} },
  })
  try {
    await assert.rejects(
      tasks.start('p1', { prompt: 'do work' }),
      error => error.code === 'sandbox_unavailable',
    )
  } finally {
    await tasks.dispose()
    await store.writeQueue
    await rm(directory, { recursive: true, force: true })
  }
})

test('the daily task limit is enforced', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-link-task-limit-'))
  const root = join(directory, 'work')
  const { ctx } = createHarness({ root })
  const { config } = resolveConfig({
    role: 'host',
    workspaceRoots: [root],
    listen: { host: '127.0.0.1', port: 47821 },
    tls: { mode: 'self-signed' },
    task: { enabled: true, dailyTaskLimit: 1 },
    stateFile: join(directory, 'state.json'),
    audit: { path: join(directory, 'audit.jsonl') },
  })
  const store = new LinkStore({ path: config.stateFile, logger: { warn() {} } })
  store.load()
  const tasks = new TaskManager({
    ctx,
    config,
    store,
    guard: { ensureRoot: async () => ({ name: 'work', path: root }) },
    logger: { warn() {}, info() {} },
  })
  try {
    await tasks.start('p1', { prompt: 'first' })
    await new Promise(resolve => setTimeout(resolve, 20))
    await assert.rejects(tasks.start('p1', { prompt: 'second' }), error => error.code === 'rate_limited')
  } finally {
    await tasks.dispose()
    await store.writeQueue
    await rm(directory, { recursive: true, force: true })
  }
})
