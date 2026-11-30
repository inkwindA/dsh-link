import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LinkService } from '../lib/service.js'

function serviceFixture() {
  const headers = {
    s1: { version: 1, id: 's1', createdAt: 10, cwd: '/work/project', isSeeded: false },
    s2: { version: 1, id: 's2', createdAt: 20, cwd: '/elsewhere', isSeeded: false },
    s3: { version: 1, id: 's3', createdAt: 30, cwd: '/work/other', isSeeded: false, origin: 'subagent' },
  }
  const events = {
    s1: [
      { seq: 1, time: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } } },
      { seq: 2, time: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hi there' }] } } },
      { seq: 3, time: 3, type: 'tool/call', data: { name: 'fs_read', arguments: '{"path":"a"}' } },
      { seq: 4, time: 4, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 5, time: 5, type: 'user/message', data: { content: [{ type: 'text', text: 'synthetic' }], source: { kind: 'agent' } } },
    ],
  }
  const query = {
    async listSessions() {
      return [
        { header: headers.s1, live: true, persisted: true },
        { header: headers.s2, live: false, persisted: true },
        { header: headers.s3, live: true, persisted: true },
      ]
    },
    async readTitleSnapshots(ids) {
      return ids.map(id => ({ status: 'fulfilled', value: { session: { id }, title: { title: id === 's1' ? 'One' : id } } }))
    },
    async readSession(id) {
      if (!events[id]) throw new Error('not found')
      return { session: headers[id], events: events[id] }
    },
    async readTitle(id) {
      return { title: id === 's1' ? 'One' : id }
    },
    async readTitleSnapshot(id) {
      return { session: headers[id], title: { title: id === 's1' ? 'One' : id } }
    },
  }
  const prompts = []
  const controller = {
    async prompt(request) {
      prompts.push(request)
      return { accepted: true }
    },
  }
  const guard = {
    roots: ['/work'],
    async resolve(cwd) {
      if (cwd === '/work' || cwd.startsWith('/work/')) return { root: { name: 'work', path: '/work' }, target: cwd }
      throw new Error('outside workspace')
    },
  }
  const ctx = {
    sessions: { get: () => undefined },
    get(name) {
      if (name === 'sessionQuery') return query
      if (name === 'sessionController') return controller
      return undefined
    },
  }
  const shareRecords = {
    'share-write': { id: 'sh1', sessionId: 's1', peerId: 'p1', mode: 'write', expiresAt: Date.now() + 60_000 },
    'share-read': { id: 'sh2', sessionId: 's1', peerId: 'p1', mode: 'read', expiresAt: Date.now() + 60_000 },
  }
  const shares = {
    async open({ token, peerId }) {
      const record = shareRecords[token]
      return record !== undefined && record.peerId === peerId ? { ...record } : undefined
    },
  }
  const service = new LinkService({
    ctx,
    shares,
    config: { deviceName: 'test-host', workspaceRoots: ['/work'], limits: {} },
    store: {},
    audit: {},
    guard,
    tasks: {},
    exec: {},
    approvals: {},
    serverInfo: () => ({ name: 'test-host', fingerprint: '', address: '' }),
  })
  return { service, prompts }
}

test('session.list returns only top-level sessions inside workspace roots', async () => {
  const { service } = serviceFixture()
  const result = await service.handle({ id: 'p1', name: 'peer', grants: ['session'] }, 'session.list', {})
  assert.equal(result.sessions.length, 1)
  assert.equal(result.sessions[0].id, 's1')
  assert.equal(result.sessions[0].title, 'One')
  assert.equal(result.sessions[0].cwd, 'project')
  assert.equal(result.sessions[0].live, true)
})

test('session.list requires the session capability', async () => {
  const { service } = serviceFixture()
  await assert.rejects(
    () => service.handle({ id: 'p1', name: 'peer', grants: ['read'] }, 'session.list', {}),
    error => error.code === 'capability_denied',
  )
})

test('session.read maps user, assistant, and tool events', async () => {
  const { service } = serviceFixture()
  const result = await service.handle({ id: 'p1', name: 'peer', grants: ['session'] }, 'session.read', { sessionId: 's1' })
  assert.equal(result.title, 'One')
  assert.deepEqual(result.messages.map(message => message.role), ['user', 'assistant', 'tool', 'tool'])
  assert.equal(result.messages[0].text, 'hello')
  assert.equal(result.messages[1].text, 'hi there')
  assert.equal(result.messages[2].name, 'fs_read')
  assert.equal(result.messages[3].text, 'ok')
})

test('session.read hides sessions outside workspace roots', async () => {
  const { service } = serviceFixture()
  await assert.rejects(
    () => service.handle({ id: 'p1', name: 'peer', grants: ['session'] }, 'session.read', { sessionId: 's2' }),
    error => error.code === 'not_found',
  )
})

test('session.prompt forwards text through the session controller', async () => {
  const { service, prompts } = serviceFixture()
  const result = await service.handle(
    { id: 'p1', name: 'peer', grants: ['session', 'session.send'] },
    'session.prompt',
    { sessionId: 's1', text: '  run the tests  ' },
  )
  assert.equal(result.accepted, true)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionId, 's1')
  assert.deepEqual(prompts[0].content, [{ type: 'text', text: 'run the tests' }])
  assert.equal(typeof prompts[0].requestId, 'string')
})

test('session.prompt requires session.send, not just session', async () => {
  const { service } = serviceFixture()
  await assert.rejects(
    () => service.handle({ id: 'p1', name: 'peer', grants: ['session'] }, 'session.prompt', { sessionId: 's1', text: 'hi' }),
    error => error.code === 'capability_denied',
  )
})

test('share.open and share.read work without a broad session grant', async () => {
  const { service } = serviceFixture()
  const peer = { id: 'p1', name: 'peer', grants: ['read'] }
  const opened = await service.handle(peer, 'share.open', { token: 'share-write' })
  assert.equal(opened.sessionId, 's1')
  assert.equal(opened.mode, 'write')
  assert.equal(opened.title, 'One')
  const read = await service.handle(peer, 'share.read', { token: 'share-write' })
  assert.equal(read.sessionId, 's1')
  assert.equal(read.messages[0].text, 'hello')
})

test('share.prompt requires a writable share', async () => {
  const { service, prompts } = serviceFixture()
  const peer = { id: 'p1', name: 'peer', grants: [] }
  await assert.rejects(
    () => service.handle(peer, 'share.prompt', { token: 'share-read', text: 'hi' }),
    error => error.code === 'forbidden',
  )
  const result = await service.handle(peer, 'share.prompt', { token: 'share-write', text: 'run it' })
  assert.equal(result.accepted, true)
  assert.equal(prompts.at(-1).content[0].text, 'run it')
})

test('share tokens are bound to the authenticated peer', async () => {
  const { service } = serviceFixture()
  await assert.rejects(
    () => service.handle({ id: 'p2', name: 'other', grants: [] }, 'share.open', { token: 'share-write' }),
    error => error.code === 'share_invalid',
  )
  await assert.rejects(
    () => service.handle({ id: 'p1', name: 'peer', grants: [] }, 'share.open', { token: 'nope' }),
    error => error.code === 'share_invalid',
  )
})
