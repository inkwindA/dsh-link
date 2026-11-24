import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalRequest,
  createEcdhKeyPair,
  derivePairingKey,
  deriveSharedSecret,
  exportPublicKey,
  generatePairingCode,
  importPublicKey,
  isPairingCode,
  normalizePairingCode,
  NonceCache,
  openJson,
  pairingCodeHash,
  sealJson,
  signRequest,
  verifyRequest,
} from '../lib/crypto.js'

test('pairing codes are 16 Crockford characters in four groups', () => {
  for (let index = 0; index < 20; index += 1) {
    const code = generatePairingCode()
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/)
    assert.equal(isPairingCode(code), true)
  }
})

test('pairing code normalization ignores case, separators, and look-alikes', () => {
  assert.equal(normalizePairingCode('abcd-efgh-jkmn-pqrs'), 'ABCDEFGHJKMNPQRS')
  assert.equal(normalizePairingCode('O0I1L1'), '001111')
  assert.equal(pairingCodeHash('ABCD-EFGH-JKMN-PQRS'), pairingCodeHash('abcdefghjkmnpqrs'))
  assert.equal(isPairingCode('too-short'), false)
})

test('X25519 + HKDF + AES-GCM round-trips a sealed payload', () => {
  const client = createEcdhKeyPair()
  const server = createEcdhKeyPair()
  const sharedClient = deriveSharedSecret(client.privateKey, server.publicKey)
  const sharedServer = deriveSharedSecret(server.privateKey, importPublicKey(exportPublicKey(client.publicKey)))
  assert.deepEqual(sharedClient, sharedServer)
  const codeHash = pairingCodeHash('ABCD-EFGH-JKMN-PQRS')
  const key = derivePairingKey(sharedClient, codeHash)
  assert.deepEqual(key, derivePairingKey(sharedServer, codeHash))
  const sealed = sealJson(key, { secret: 'x'.repeat(44), keyId: 'k1' })
  assert.deepEqual(openJson(key, sealed), { secret: 'x'.repeat(44), keyId: 'k1' })
  assert.throws(() => openJson(derivePairingKey(sharedClient, pairingCodeHash('ZZZZ-ZZZZ-ZZZZ-ZZZZ')), sealed))
})

test('request signatures bind method, path, timestamp, nonce, and body hash', () => {
  const secret = Buffer.alloc(32, 7).toString('base64')
  const request = {
    method: 'POST',
    path: '/v1/rpc',
    timestamp: 1_700_000_000_000,
    nonce: 'abc123',
    bodyHash: 'f'.repeat(64),
  }
  const signature = signRequest(secret, request)
  assert.equal(verifyRequest(secret, request, signature), true)
  assert.equal(verifyRequest(secret, { ...request, path: '/v1/other' }, signature), false)
  assert.equal(verifyRequest(secret, { ...request, timestamp: request.timestamp + 1 }, signature), false)
  assert.equal(verifyRequest(Buffer.alloc(32, 8).toString('base64'), request, signature), false)
  assert.match(canonicalRequest(request), /^DSHLink\/1\nPOST\n\/v1\/rpc\n/)
})

test('nonce cache rejects a replay inside the window', async () => {
  const cache = new NonceCache({ ttlMs: 10 })
  assert.equal(cache.accept('p1', 'n1'), true)
  assert.equal(cache.accept('p1', 'n1'), false)
  assert.equal(cache.accept('p2', 'n1'), true)
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(cache.accept('p1', 'n1'), true)
})
