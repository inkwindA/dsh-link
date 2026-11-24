/**
 * `/link` command surface. It is the only UI in v1: pairing, peer management,
 * approvals, revocation, status, and audit are all reachable without a client
 * bundle.
 * @module dsh-link/commands
 */

import { LinkError } from './errors.js'

const USAGE = [
  '/link status',
  '/link pair                             (host) create a one-time pairing code',
  '/link probe <ip:port>                  (client) show the remote certificate fingerprint',
  '/link add <ip:port> --code <code> --pin <fingerprint> [--name <name>]',
  '/link peers                           (client) list paired hosts',
  '/link use <peer>                      (client) set the default host',
  '/link remove <peer> --yes             (client) forget a host and delete its stored secret',
  '/link set-address <peer> <ip:port>    (client) update an address after a ZeroTier IP change',
  '/link roots                           (host) list allowed workspace roots',
  '/link pending                         (host) list pending approvals',
  '/link approve <id> | /link deny <id>  (host) decide a pending approval',
  '/link revoke <peer>                   (host) revoke a paired controller',
  '/link audit [n]',
].join('\n')

/**
 * @param {any} ctx
 * @param {any} runtime
 */
export function registerCommands(ctx, runtime) {
  ctx.commands.register({
    name: 'link',
    description: 'Remote workspace link: pairing, peers, approvals, status, audit',
    input: { hint: 'status | pair | add | peers | approve | revoke | audit' },
    handler: invocation => handle(runtime, invocation),
  })
}

/**
 * @param {any} runtime
 * @param {{rawInput?: string, agent?: any}} invocation
 */
async function handle(runtime, invocation) {
  const tokens = tokenize(invocation.rawInput ?? '')
  const sub = (tokens.positional.shift() ?? 'status').toLowerCase()
  const flags = tokens.flags
  try {
    switch (sub) {
      case 'status':
        return success(await status(runtime))
      case 'pair':
        return success(await pair(runtime))
      case 'probe': {
        const address = tokens.positional[0]
        if (!address) throw new LinkError('bad_request', 'usage: /link probe <ip:port>')
        const result = await runtime.client.probe(address)
        return success([
          `address: ${result.address}`,
          `fingerprint: ${result.fingerprint || '(no TLS; plain HTTP)'}`,
          result.fingerprint ? 'Compare this out of band with the host /link pair output, then /link add --pin <fingerprint>.' : '',
        ].filter(Boolean).join('\n'))
      }
      case 'add': {
        const address = tokens.positional[0]
        const code = flags.code
        const pin = flags.pin
        if (!address || !code) throw new LinkError('bad_request', 'usage: /link add <ip:port> --code <code> --pin <fingerprint>')
        const peer = await runtime.client.pair({
          address,
          code,
          pin,
          name: flags.name,
          allowAnyCertificate: flags['allow-any-cert'] === true,
        })
        return success(
          `Paired ${peer.name} (${peer.id}) at ${peer.address}\ngrants: ${(peer.grants ?? []).join(', ')}`,
        )
      }
      case 'peers': {
        const peers = runtime.store.listPeers()
        if (peers.length === 0) return success('No peers. Pair a host with /link add.')
        const lines = peers.map(peer => `${runtime.store.state.defaultPeer === peer.id ? '*' : ' '} ${peer.name} (${peer.id}) ${peer.address} grants=${(peer.grants ?? []).join(',')}`)
        return success(lines.join('\n'))
      }
      case 'use': {
        const ref = tokens.positional[0]
        if (!ref) throw new LinkError('bad_request', 'usage: /link use <peer>')
        const peer = runtime.client.peer(ref)
        runtime.store.setDefaultPeer(peer.id)
        return success(`Default peer is now ${peer.name}.`)
      }
      case 'remove': {
        if (flags.yes !== true) throw new LinkError('bad_request', 'add --yes to remove a peer')
        const ref = tokens.positional[0]
        if (!ref) throw new LinkError('bad_request', 'usage: /link remove <peer> --yes')
        const peer = await runtime.client.removePeer(ref)
        await runtime.audit.log({ action: 'command', sub: 'remove', peerId: peer.id, result: 'ok' })
        return success(`Removed ${peer.name}; its stored secret was deleted.`)
      }
      case 'set-address': {
        const ref = tokens.positional[0]
        const address = tokens.positional[1]
        if (!ref || !address) throw new LinkError('bad_request', 'usage: /link set-address <peer> <ip:port>')
        const peer = await runtime.client.setAddress(ref, address)
        return success(`Updated ${peer.name} to ${peer.address}.`)
      }
      case 'roots': {
        requireHost(runtime)
        const roots = await runtime.guard.list()
        return success(roots.map(root => `${root.name}\t${root.available ? 'available' : 'unavailable'}\t${root.path}`).join('\n') || 'No workspace roots configured.')
      }
      case 'pending': {
        requireHost(runtime)
        const pending = runtime.approvals.list()
        if (pending.length === 0) return success('No pending approvals.')
        return success(pending.map(item => `${item.id}\t${item.capability}\t${item.peerId}\t${item.summary}\texpires ${new Date(item.expiresAt).toISOString()}`).join('\n'))
      }
      case 'approve':
      case 'deny': {
        requireHost(runtime)
        const id = tokens.positional[0]
        if (!id) throw new LinkError('bad_request', `usage: /link ${sub} <id>`)
        const entry = sub === 'approve' ? runtime.approvals.approve(id) : runtime.approvals.deny(id)
        await runtime.audit.log({ action: 'approval.decision', approvalId: entry.id, capability: entry.capability, peerId: entry.peerId, result: sub })
        return success(`${sub === 'approve' ? 'Approved' : 'Denied'} ${entry.id} (${entry.capability}) for ${entry.peerId}.`)
      }
      case 'revoke': {
        requireHost(runtime)
        const ref = tokens.positional[0]
        if (!ref) throw new LinkError('bad_request', 'usage: /link revoke <peer>')
        const trusted = runtime.store.listTrusted().find(item => item.id === ref || item.name === ref)
        if (!trusted) throw new LinkError('not_found', 'unknown paired controller')
        await runtime.server.revoke(trusted.id)
        await runtime.audit.log({ action: 'trust.revoke', peerId: trusted.id, result: 'ok' })
        return success(`Revoked ${trusted.name} (${trusted.id}). It must pair again.`)
      }
      case 'audit': {
        const count = Math.max(1, Math.min(Number(tokens.positional[0] ?? 20), 200))
        const entries = await runtime.audit.tail(count)
        if (entries.length === 0) return success('No audit entries.')
        return success(entries.map(entry => `${entry.ts} ${entry.action ?? 'rpc'} ${entry.peerId ?? ''} ${entry.method ?? ''} ${entry.result ?? ''} ${entry.errorCode ?? ''}`.trim()).join('\n'))
      }
      case 'help':
        return success(USAGE)
      default:
        throw new LinkError('bad_request', `unknown subcommand "${sub}"\n${USAGE}`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: message }
  }
}

/** @param {any} runtime */
async function status(runtime) {
  const config = runtime.config
  const lines = [
    `role: ${config.role}`,
    `device: ${runtime.store.deviceName} (${runtime.store.deviceId})`,
  ]
  if (config.role === 'host' || config.role === 'both') {
    await runtime.server.ready?.catch(() => {})
    const server = runtime.server.status()
    lines.push(`listener: ${server.state} ${server.address}`)
    if (server.fingerprint) lines.push(`fingerprint: ${server.fingerprint}`)
    if (server.error) lines.push(`listener error: ${server.error}`)
    lines.push(`trusted controllers: ${server.trusted}`)
    lines.push(`pending approvals: ${runtime.approvals.list().length}`)
    const roots = await runtime.guard.list().catch(() => [])
    lines.push(`workspace roots: ${roots.map(root => `${root.name}${root.available ? '' : ' (unavailable)'}`).join(', ') || 'none'}`)
  }
  if (config.role === 'client' || config.role === 'both') {
    lines.push(`peers: ${runtime.store.listPeers().length}`)
    const defaultPeer = runtime.store.getPeer()
    lines.push(`default peer: ${defaultPeer ? `${defaultPeer.name} (${defaultPeer.id})` : 'none'}`)
  }
  lines.push(`state: ${config.stateFile}`)
  return lines.join('\n')
}

/** @param {any} runtime */
async function pair(runtime) {
  requireHost(runtime)
  await runtime.server.ready?.catch(() => {})
  const pairing = runtime.server.createPairing()
  const lines = [
    `Pairing code: ${pairing.code}`,
    `Address: ${pairing.address}`,
    `Fingerprint: ${pairing.fingerprint || '(no TLS; plain HTTP)'}`,
    `Expires: ${new Date(pairing.expiresAt).toISOString()}`,
    '',
    'On the controller:',
    `/link probe ${pairing.address.replace(/^https?:\/\//, '')}`,
    `/link add ${pairing.address.replace(/^https?:\/\//, '')} --code ${pairing.code} --pin ${pairing.fingerprint || '<fingerprint>'}`,
  ]
  await runtime.audit.log({ action: 'pair.create', result: 'ok', expiresAt: pairing.expiresAt })
  return lines.join('\n')
}

/** @param {any} runtime */
function requireHost(runtime) {
  if (runtime.config.role !== 'host' && runtime.config.role !== 'both') {
    throw new LinkError('forbidden', 'this instance runs as a client; set role: host to pair controllers')
  }
}

/** @param {string} text */
function success(text) {
  return { kind: 'success', text }
}

/**
 * Split a command line into positionals and `--flags`. Supports quoted values.
 * @param {string} input
 */
export function tokenize(input) {
  const tokens = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  let match
  while ((match = pattern.exec(input)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3])
  }
  const positional = []
  const flags = {}
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.startsWith('--')) {
      const body = token.slice(2)
      const equals = body.indexOf('=')
      if (equals > 0) {
        flags[body.slice(0, equals)] = body.slice(equals + 1)
      } else if (tokens[index + 1] !== undefined && !tokens[index + 1].startsWith('--')) {
        flags[body] = tokens[index + 1]
        index += 1
      } else {
        flags[body] = true
      }
    } else {
      positional.push(token)
    }
  }
  return { positional, flags }
}
