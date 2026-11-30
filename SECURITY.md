# Security model

DSH Link gives one DSH instance scoped access to another's workspace. Read this before enabling `role: host` or `exec`.

## Reporting

Open a private security advisory on the repository, or contact the maintainer directly. Do not file a public issue for an authentication bypass, path escape, or replay bug.

## Boundaries

The design assumes:

- the private network (ZeroTier, WireGuard, or a trusted LAN) is the outer boundary;
- both DSH processes are trusted code running as their user;
- the controller machine may be compromised, so grants, approvals, and audit are the containment;
- the workspace host machine may run untrusted models, so the host enforces sandbox and tool restrictions rather than trusting the remote request.

It does **not** protect against:

- an attacker with the host user's OS account;
- a compromised DSH build;
- network-level denial of service;
- prompt injection inside synced files, which can influence the controller's model like any other file it reads.

## Authentication

- Long-term secrets are 32 random bytes per peer, stored through `ctx.credentials` as a `grant` record. They never enter the profile configuration.
- Pairing codes are 80-bit, single-use, expire after 10 minutes, bind to the first source IP, and are rate-limited.
- The pairing response wraps the long-term secret with AES-256-GCM under an HKDF key derived from an ephemeral X25519 exchange and the pairing code, so a TLS-terminating proxy cannot read it.
- Requests are signed with HMAC-SHA256 over method, path, timestamp, nonce, and body digest. The server enforces a ±90 s window, a per-peer nonce cache, and constant-time comparison.
- TLS uses a pinned self-signed certificate fingerprint by default. A non-loopback listener without TLS refuses to start unless `allowInsecure: true`; that mode is audited and reported as degraded.

## Authorization

Per-peer grants: `read`, `write`, `sync`, `task`, `exec`, `session`, `session.send`. The default grant is `read` only.

`session` allows a controller to list and read top-level sessions whose cwd is inside a configured workspace root; `session.send` allows sending a prompt to those sessions. Both are fixed at pairing time and must be granted explicitly. Reading conversations is sensitive: grant `session` only to trusted controllers, and omit `session.send` when read-only access is enough. Prompts sent through `session.send` run under the host session's own preset, sandbox, and approval policy; the controller cannot approve host tool calls in this release.

`exec` additionally requires an approval decision on the host unless the operator removes `exec` from `grants.requireApproval`. An approval is bound to the exact payload digest; a different command, path, or parameter set cannot reuse it, and approvals expire after five minutes.

## Session share links

A session share is a bearer token scoped to one session and bound to one trusted controller. The host creates it from the conversation header (or a local API call), stores only its SHA-256 hash in `shares.json`, and returns the plaintext token once inside a `dshlink://session` link. Redemption requires the authenticated peer id recorded at creation, an unexpired record, and an unrevoked record; the token itself is not a peer grant and cannot be used by another controller. Shares default to 24 hours and can be read-only or writable. A writable share permits prompts through the host session controller under the session's existing preset, sandbox, and approval policy, but it does not let the controller approve host tool calls. Revoke shares from the host's settings page.

## Workspace confinement

Every path is resolved through `ctx.fs`, checked with `ctx.fs.contains` against a realpath'd root, and checked for a symlink final component before mutation. Mutations pass a per-call `{ mode: 'workspace-write', workspaceRoot }` policy to the filesystem backend.

Local sync sources on the controller are restricted to the calling session's workspace directory plus `localRoots`.

## Resource limits

Body size, file size, manifest entries, recursion depth, concurrent requests, per-peer request rate, task concurrency, task duration, daily task count, and output size are all bounded. Limits are enforced before work starts where possible.

## Audit

Every request, denial, pairing attempt, approval decision, task start/end, and exec decision is appended to a 0600 JSONL log with rotation. The log never includes secret values or file contents.

## Operational hardening checklist

1. Use a **Private** ZeroTier network; authorize only known devices.
2. Restrict `47821/tcp` to the controller's address with ZeroTier flow rules or the host firewall.
3. Bind `listen.host` to the ZeroTier address, not to a LAN or wildcard address.
4. Keep `role: client` on the controller; it needs no listener.
5. Start with `default: [read]`; add `write`/`sync` per peer deliberately.
6. Leave `exec.enabled: false` unless you need it.
7. Review `/link audit` and `/link pending` regularly.
8. Revoke a peer with `/link revoke` **and** remove the device from ZeroTier when a laptop is lost.

## Known weaknesses

- The pairing code is displayed in a chat command result. Anyone who can read the host's session log or screen within its 10-minute lifetime could pair. Use `/link revoke` if that happens.
- Certificate rotation requires re-pairing: the pinned fingerprint is the identity.
- The text-only sync path rejects binary files rather than supporting them insecurely.
- Remote task sessions run with the host's configured model and therefore spend the host's quota.
- The host's own DSH approval channel is not used; approvals are a plugin-owned queue surfaced through `/link`.
