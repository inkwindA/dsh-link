import test from 'node:test'
import assert from 'node:assert/strict'
import { capabilityFor } from '../lib/service.js'

test('RPC methods map to the documented capabilities', () => {
  assert.equal(capabilityFor('hello'), 'read')
  assert.equal(capabilityFor('ping'), 'read')
  assert.equal(capabilityFor('roots.list'), 'read')
  assert.equal(capabilityFor('fs.read'), 'read')
  assert.equal(capabilityFor('fs.write'), 'write')
  assert.equal(capabilityFor('fs.edit'), 'write')
  assert.equal(capabilityFor('fs.delete'), 'write')
  assert.equal(capabilityFor('sync.manifest'), 'sync')
  assert.equal(capabilityFor('task.start'), 'task')
  assert.equal(capabilityFor('exec'), 'exec')
  assert.equal(capabilityFor('audit.tail'), 'read')
  assert.equal(capabilityFor('nope'), undefined)
})
