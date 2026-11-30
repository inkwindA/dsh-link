# Remote workspace link

DSH Link connects two DeepSeek Harness instances over a private network. One side is the **controller** (`role: client`): its Agent gets tools to work on the other side's workspace. The other side is the **workspace host** (`role: host`): it listens on one explicit IP address and enforces workspace confinement, per-peer grants, approvals, and audit.

The same bundle runs on both sides; only configuration differs. For the full step-by-step Chinese manual, see [MANUAL.zh.md](MANUAL.zh.md). In the Web GUI, **Settings → Remote link** provides pairing, approvals, configuration, and audit. A controller opens no listening port at all.

## What it provides

### File access

- `link_list`, `link_read`, `link_write`, `link_edit`, `link_delete`
- All paths resolve inside a configured workspace root. The plugin resolves the target through `ctx.fs`, then verifies containment with `ctx.fs.contains`, then passes a per-call `workspace-write` sandbox policy to the filesystem backend.
- Writes support `createIfAbsent` and `replaceIfVersion`, so a plan computed a minute ago cannot silently overwrite a file that changed meanwhile.
- Text is UTF-8 only. Binary targets are rejected on read and skipped by sync.

### Two-way sync

`link_sync_plan` builds a manifest on both sides and returns adds, updates, deletes and conflicts without writing anything. `link_sync_apply` applies a plan:

- default conflict policy is `fail`: conflicting files are reported and left untouched;
- `keep-both` writes a `.conflict-<peer>-<timestamp>` copy on the destination;
- `prefer-local` and `prefer-remote` resolve in the named direction;
- deletes require `allowDelete` plus an explicit `confirm`;
- an empty-file set or an interrupted run is resumable; each file is its own atomic write.

Sync stores a base manifest per peer under the plugin state file, which is how it distinguishes "one side changed" from "both sides changed".

### Remote tasks

`link_task_start` creates a normal DSH session on the workspace host:

- forced to `workspace-write` sandbox mode;
- approval policy forced to `never`, so nothing can escalate interactively;
- interactive and meta tools denied (`ask_user_question`, `exit_plan_mode`, `plugin_manager`, `schedule_*`, `subagent`, `workflow`, and every `link_*` tool to prevent recursion);
- concurrency, duration, daily count, and per-request `maxTokens` caps.

The task session is visible in the host's own session list and consumes the host's model credentials. `link_task_poll` returns progress and the final assistant summary; `link_task_cancel` aborts it.

### Restricted command execution

Off by default. When enabled, `link_exec`:

- requires the per-peer `exec` grant;
- requires a `/link approve` decision on the host unless approvals are disabled for that peer;
- runs through `ctx.shell` with a `workspace-write` policy rooted at the workspace, a timeout, and bounded output;
- refuses to run when the installed shell executor has no sandbox backend unless `exec.allowUnsandboxed` is explicitly enabled.

## Pairing

1. Host: `/link pair` prints a one-time code (valid 10 minutes) and the server certificate fingerprint.
2. Controller: `/link probe <ip:port>` prints the fingerprint it sees.
3. Compare the two out of band, then run `/link add <ip:port> --code <code> --pin <fingerprint> --name <name>`.

The pairing exchange derives an ephemeral X25519 shared secret, mixes it with the pairing code through HKDF, and wraps the long-term per-peer secret with AES-256-GCM. The long-term secret never appears in configuration; it is stored through the credential service. The code is single-use, expires, and binds to the first source IP that uses it.

## Transport and authentication

- HTTPS only for a non-loopback bind, unless `allowInsecure` is explicitly set.
- Self-signed certificates are generated once with `openssl` (RSA-2048, widely accepted by Node's TLS stack); the controller pins the certificate fingerprint and does not rely on hostnames or public CAs, so plain IP addresses work.
- Every request is signed: `HMAC-SHA256(secret, "DSHLink/1\\nMETHOD\\nPATH\\nTIMESTAMP\\nNONCE\\nSHA256(body)")`. The server enforces a ±90 s window, a per-peer nonce cache, constant-time comparison, per-peer rate limits, and a global concurrency cap.
- IPv4 and IPv6 literals are both supported.

## Commands

| Command | Side | Purpose |
|---|---|---|
| `/link status` | both | Role, listener state, certificate fingerprint, peers, pending approvals |
| `/link pair` | host | Create a one-time pairing code |
| `/link probe <ip:port>` | client | Show the remote certificate fingerprint |
| `/link add <ip:port> --code <c> --pin <fp> [--name n]` | client | Pair a host |
| `/link peers` | client | List peers and pick a default |
| `/link use <peer>` | client | Set the default peer |
| `/link remove <peer>` | client | Forget a peer and delete its stored secret |
| `/link pending` / `/link approve <id>` / `/link deny <id>` | host | Approval queue |
| `/link revoke <peer>` | host | Revoke a paired controller |
| `/link audit [n]` | both | Tail the local audit log |
| `/link roots` | host | List allowed workspace roots |

## Tools

| Tool | Purpose |
|---|---|
| `link_peers` | List paired peers, online state, last error |
| `link_roots` | List the remote workspace roots |
| `link_list` / `link_read` | Bounded directory listing / line-windowed read |
| `link_write` / `link_edit` / `link_delete` | Guarded mutations |
| `link_sync_plan` / `link_sync_apply` | Diff and apply |
| `link_task_start` / `link_task_poll` / `link_task_cancel` | Remote DSH task |
| `link_exec` | Restricted command execution |
| `link_audit` | Recent audit entries |

## Configuration

```yaml
- insert:
    - id: dsh-link
      name: '@local/dsh-link'
      config:
        role: host            # client | host | both | off
        deviceName: office-mac
        listen: { host: 10.147.20.5, port: 47821 }
        tls: { mode: self-signed }   # self-signed | files | off
        allowInsecure: false
        workspaceRoots: ['/Users/you/project']
        grants:
          default: [read, write, sync]
          requireApproval: [exec]
        limits:
          maxBodyBytes: 8388608
          maxFileBytes: 4194304
          maxConcurrent: 8
          requestTimeoutMs: 30000
        sync:
          verify: auto        # auto | hash
          allowDelete: false
          exclude: ['**/.git/**', '**/node_modules/**', '**/.DS_Store']
        task:
          enabled: true
          maxConcurrent: 1
          maxDurationMs: 1800000
          dailyTaskLimit: 20
          maxTokens: 32768
        exec:
          enabled: false
          allowUnsandboxed: false
```

`stateFile` defaults to `~/.dsh/dsh-link/state.json`; the audit log defaults to `~/.dsh/dsh-link/audit.jsonl`. Neither contains the peer secrets, which live in the credential store.

## ZeroTier

1. Create a **Private** ZeroTier network and authorize every device.
2. Give each host its managed IP as `listen.host`.
3. Pair the controller from its managed IP.
4. Optionally restrict the network with flow rules so only the controller can reach `47821/tcp`; keep the rules scoped, because a trailing `drop` applies to the whole network.

ZeroTier supplies reachability and link encryption. DSH Link still authenticates the host certificate and every request, so a misconfigured network does not by itself grant workspace access.

## Limitations

- The host DSH process must stay running. Sleep, quit, or a dropped ZeroTier link makes the peer unavailable.
- No binary sync: `ctx.fs` has no byte-write API. Binary files are listed as skipped.
- Renames are treated as delete + add. Empty directories are not removed.
- File watching and live streaming are not implemented; polling only.
- The controller's local sync source is restricted to the calling session's workspace plus an explicit `localRoots` list.
- `exec` is remote code execution by design. The sandbox constrains filesystem effects, not network access.
