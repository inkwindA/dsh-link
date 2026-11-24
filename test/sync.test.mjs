import test from 'node:test'
import assert from 'node:assert/strict'
import { applyPlan, nextBase, planSync, sameEntry } from '../lib/sync.js'

const entry = (path, sha256, size = 10) => ({ path, type: 'file', sha256, size })

test('one-way push copies local-only and changed files', () => {
  const plan = planSync(
    [entry('a', '1'), entry('b', '2')],
    [entry('a', '1'), entry('c', '3')],
    {},
    { direction: 'push', allowDelete: false },
  )
  assert.deepEqual(plan.ops.map(op => `${op.op}:${op.path}:${op.direction}`), ['put:b:push'])
  assert.equal(plan.skipped.length, 1)
})

test('one-way pull copies remote-only files', () => {
  const plan = planSync([entry('a', '1')], [entry('a', '1'), entry('c', '3')], {}, { direction: 'pull' })
  assert.deepEqual(plan.ops.map(op => `${op.op}:${op.path}:${op.direction}`), ['put:c:pull'])
})

test('two-way plans use the base to choose the changed side', () => {
  const base = { a: { sha256: '1', size: 10 }, b: { sha256: '2', size: 10 }, c: { sha256: '3', size: 10 } }
  const local = [entry('a', '1'), entry('b', '9'), entry('d', '4'), entry('f', '7')]
  const remote = [entry('a', '9'), entry('b', '2'), entry('c', '3'), entry('e', '5'), entry('f', '8')]
  const plan = planSync(local, remote, base, { direction: 'both', allowDelete: false })
  const byPath = new Map(plan.ops.map(op => [op.path, op]))
  assert.equal(byPath.get('a').direction, 'pull')
  assert.equal(byPath.get('b').direction, 'push')
  assert.equal(byPath.has('c'), false)
  assert.equal(byPath.get('d').direction, 'push')
  assert.equal(byPath.get('e').direction, 'pull')
  assert.equal(byPath.has('f'), false)
  assert.equal(plan.conflicts.length, 1)
  assert.equal(plan.conflicts[0].path, 'f')
})

test('deletions are planned only when allowed', () => {
  const base = { x: { sha256: '1', size: 10 } }
  const local = []
  const remote = [entry('x', '1')]
  const without = planSync(local, remote, base, { direction: 'both', allowDelete: false })
  assert.equal(without.ops.length, 0)
  assert.equal(without.skipped[0].reason, 'delete-disabled')
  const withDelete = planSync(local, remote, base, { direction: 'both', allowDelete: true })
  assert.deepEqual(withDelete.ops.map(op => `${op.op}:${op.path}:${op.direction}`), ['delete:x:push'])
})

test('keep-both emits conflict copies for both sides', () => {
  const plan = planSync([entry('f', '7')], [entry('f', '8')], { f: { sha256: '6', size: 10 } }, {
    direction: 'both',
    conflictPolicy: 'keep-both',
  })
  assert.deepEqual(plan.ops.map(op => `${op.op}:${op.direction}`), ['backup:push', 'backup:pull'])
  assert.equal(plan.conflicts[0].resolution, 'keep-both')
})

test('prefer-local resolves a conflict toward the local side', () => {
  const plan = planSync([entry('f', '7')], [entry('f', '8')], { f: { sha256: '6', size: 10 } }, {
    direction: 'both',
    conflictPolicy: 'prefer-local',
  })
  assert.deepEqual(plan.ops.map(op => `${op.op}:${op.direction}`), ['put:push'])
  assert.equal(plan.conflicts.length, 0)
})

test('applyPlan runs backups before puts and reports failures', async () => {
  const calls = []
  const local = {
    async read(path) {
      calls.push(`local.read:${path}`)
      return 'local'
    },
    async write(path) {
      calls.push(`local.write:${path}`)
    },
    async delete(path) {
      calls.push(`local.delete:${path}`)
    },
  }
  const remote = {
    async read(path) {
      calls.push(`remote.read:${path}`)
      return 'remote'
    },
    async write(path) {
      calls.push(`remote.write:${path}`)
    },
    async delete(path) {
      calls.push(`remote.delete:${path}`)
    },
  }
  const plan = planSync([entry('f', '7')], [entry('f', '8')], { f: { sha256: '6', size: 10 } }, {
    direction: 'both',
    conflictPolicy: 'keep-both',
  })
  const result = await applyPlan({ plan, local, remote, suffix: 'stamp' })
  assert.equal(result.applied, 2)
  assert.deepEqual(calls.slice(0, 2), ['local.read:f', 'remote.write:f.conflict-stamp'])
  assert.equal(result.failed.length, 0)
})

test('applyPlan reports a per-file failure without aborting the plan', async () => {
  const plan = planSync([entry('a', '1'), entry('b', '2')], [], {}, { direction: 'push' })
  const failed = []
  const local = {
    async read(path) {
      if (path === 'b') throw new Error('unreadable')
      return 'x'
    },
    async write() {},
    async delete() {},
  }
  const remote = { async read() { return '' }, async write() {}, async delete() {} }
  const result = await applyPlan({ plan, local, remote })
  assert.equal(result.applied, 1)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].path, 'b')
  void failed
})

test('nextBase records the applied side and drops deleted paths', () => {
  const local = [entry('a', '1')]
  const remote = [entry('a', '1'), entry('b', '2')]
  const plan = planSync(local, remote, { b: { sha256: '2', size: 10 } }, {
    direction: 'both',
    allowDelete: true,
  })
  const result = { failed: [] }
  const next = nextBase({ b: { sha256: '2', size: 10 } }, plan, {
    local: new Map(local.map(item => [item.path, item])),
    remote: new Map(remote.map(item => [item.path, item])),
  }, result)
  assert.equal(next.b, undefined)
})

test('sameEntry compares hashes before opaque versions', () => {
  assert.equal(sameEntry(entry('a', '1'), { sha256: '1', size: 10 }), true)
  assert.equal(sameEntry(entry('a', '1'), { sha256: '2', size: 10 }), false)
})
