import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ShareStore, shareFilePath } from '../lib/shares.js'

test('share store hashes tokens, binds the peer, and supports revoke', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-link-shares-'))
  try {
    const path = join(dir, 'shares.json')
    const store = new ShareStore({ path })
    const { record, token } = await store.create({ sessionId: 's1', peerId: 'p1', mode: 'write', ttlMs: 60_000 })
    assert.equal(record.sessionId, 's1')
    assert.equal(record.mode, 'write')
    assert.equal(record.expiresAt - record.createdAt, 60_000)
    assert.ok(token.length >= 20)

    const raw = await readFile(path, 'utf8')
    assert.ok(raw.includes('tokenHash'))
    assert.ok(!raw.includes(token))

    const opened = await store.open({ token, peerId: 'p1' })
    assert.equal(opened.id, record.id)
    assert.equal(await store.open({ token, peerId: 'p2' }), undefined)
    assert.equal(await store.open({ token: 'wrong', peerId: 'p1' }), undefined)

    const revoked = await store.revoke(record.id)
    assert.equal(typeof revoked.revokedAt, 'number')
    assert.equal(await store.open({ token, peerId: 'p1' }), undefined)

    const mode = (await stat(path)).mode & 0o777
    assert.equal(mode, 0o600)
    assert.equal(shareFilePath('/x/state.json'), '/x/shares.json')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('share store rejects invalid modes and clamps the TTL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-link-shares-'))
  try {
    const store = new ShareStore({ path: join(dir, 'shares.json') })
    await assert.rejects(
      () => store.create({ sessionId: 's1', peerId: 'p1', mode: 'admin' }),
      error => error.code === 'bad_request',
    )
    const { record } = await store.create({ sessionId: 's1', peerId: 'p1', mode: 'read', ttlMs: 1 })
    assert.equal(record.expiresAt - record.createdAt, 60_000)
    assert.equal(record.mode, 'read')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
