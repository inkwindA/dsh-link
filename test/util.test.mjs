import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize } from '../lib/commands.js'
import {
  isExcluded,
  isLoopbackHost,
  isWildcardHost,
  lineWindow,
  matchGlob,
  normalizeFingerprint,
  parseAddress,
  stableStringify,
  truncateText,
} from '../lib/util.js'

test('addresses accept hosts, bracket IPv6, and URLs', () => {
  assert.deepEqual(parseAddress('10.0.0.5'), { scheme: 'https', host: '10.0.0.5', port: 47821 })
  assert.deepEqual(parseAddress('10.0.0.5:5000'), { scheme: 'https', host: '10.0.0.5', port: 5000 })
  assert.deepEqual(parseAddress('[fd00::1]:47821'), { scheme: 'https', host: 'fd00::1', port: 47821 })
  assert.deepEqual(parseAddress('http://[fd00::1]:47821'), { scheme: 'http', host: 'fd00::1', port: 47821 })
  assert.throws(() => parseAddress('https://user:pass@10.0.0.5:47821'), /credentials/)
  assert.throws(() => parseAddress('https://10.0.0.5:47821/path'), /path/)
  assert.throws(() => parseAddress('example.com:47821'), /IP literal/)
})

test('host classification', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true)
  assert.equal(isLoopbackHost('::1'), true)
  assert.equal(isLoopbackHost('localhost'), true)
  assert.equal(isLoopbackHost('10.0.0.1'), false)
  assert.equal(isWildcardHost('0.0.0.0'), true)
  assert.equal(isWildcardHost('::'), true)
  assert.equal(isWildcardHost('10.0.0.1'), false)
})

test('line windows are 1-based and bounded', () => {
  const text = 'a\nb\nc\nd\ne\n'
  assert.deepEqual(lineWindow(text, 2, 2), {
    content: 'b\nc',
    lineStart: 2,
    lineEnd: 3,
    totalLines: 5,
    truncated: true,
  })
  assert.equal(lineWindow(text, 1, 10).content, 'a\nb\nc\nd\ne')
  assert.equal(lineWindow('', 1, 10).totalLines, 0)
})

test('globs cover nested ignores', () => {
  assert.equal(matchGlob('**/.git/**', '.git/config'), true)
  assert.equal(matchGlob('**/.git/**', 'src/.git/config'), true)
  assert.equal(matchGlob('**/.git/**', 'src/app.js'), false)
  assert.equal(isExcluded(['**/node_modules/**'], 'node_modules', true), true)
  assert.equal(isExcluded(['**/node_modules/**'], 'src/node_modules/x.js'), true)
})

test('command tokenizer handles quoted values and flags', () => {
  const parsed = tokenize('add 10.0.0.5:47821 --code ABCD-EFGH-JKMN-PQRS --pin AA:BB --name "My Mac"')
  assert.deepEqual(parsed.positional, ['add', '10.0.0.5:47821'])
  assert.equal(parsed.flags.code, 'ABCD-EFGH-JKMN-PQRS')
  assert.equal(parsed.flags.pin, 'AA:BB')
  assert.equal(parsed.flags.name, 'My Mac')
  assert.equal(tokenize('remove peer --yes').flags.yes, true)
})

test('fingerprint and digest helpers normalize input', () => {
  assert.equal(normalizeFingerprint('AA:BB:CC'), 'aabbcc')
  assert.equal(normalizeFingerprint({ fingerprint256: 'AA:BB:CC' }), 'aabbcc')
  assert.equal(stableStringify({ b: 2, a: [1, { d: 4, c: 3 }] }), '{"a":[1,{"c":3,"d":4}],"b":2}')
  assert.deepEqual(truncateText('abcdef', 3), { text: 'abc', truncated: true })
  assert.deepEqual(truncateText('abc', 3), { text: 'abc', truncated: false })
})
