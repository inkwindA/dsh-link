/**
 * Controller-side agent tools. Every tool returns `{text, data}`: `text` is the
 * bounded model-facing rendering, `data` carries the structured result for
 * follow-up calls. The tools are registered only when the plugin runs a client
 * role and `tools.enabled` is true.
 * @module dsh-link/tools
 */

import { LinkError } from './errors.js'
import { buildManifest } from './manifest.js'
import { resolveLocalPath } from './paths.js'
import { applyPlan, nextBase, planSync } from './sync.js'
import {
  deleteTarget,
  readTextTarget,
  statTarget,
  writeTextTarget,
} from './fsops.js'
import { randomHex, truncateText } from './util.js'

const MAX_LIST_ENTRIES = 300
const MAX_PLAN_ENTRIES = 200
const MAX_AUDIT_ENTRIES = 100
const PLAN_TTL_MS = 15 * 60 * 1000
const READ_LIMIT = 2000
const SYNC_TIMEOUT_MS = 120_000

/**
 * @param {any} ctx
 * @param {any} runtime
 */
export function registerTools(ctx, runtime) {
  const tools = [
    peersTool(runtime),
    rootsTool(runtime),
    listTool(runtime),
    readTool(runtime),
    writeTool(runtime),
    editTool(runtime),
    deleteTool(runtime),
    syncPlanTool(runtime),
    syncApplyTool(runtime),
    taskStartTool(runtime),
    taskPollTool(runtime),
    taskCancelTool(runtime),
    execTool(runtime),
    auditTool(runtime),
  ]
  for (const tool of tools) ctx.tools.register(tool)
}

/** Shared output declaration. */
function output() {
  return {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string' },
        data: { type: 'object' },
      },
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
  }
}

/** @param {string} name @param {string} description @param {Record<string, any>} properties @param {string[]} required @param {Function} execute */
function tool(name, description, properties, required, execute) {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties,
      required,
    },
    output: output(),
    async execute(args, exec) {
      const value = await execute(args ?? {}, exec)
      return {
        text: String(value?.text ?? ''),
        ...(value?.data === undefined ? {} : { data: value.data }),
      }
    },
  }
}

const peerParam = {
  type: 'string',
  description: 'Peer id or name. Omit to use the default peer; call link_peers to list peers.',
}
const rootParam = {
  type: 'string',
  description: 'Remote workspace root name from link_roots. Omit when the host has one root.',
}
const pathParam = { type: 'string', description: 'Path relative to the workspace root.' }
const expectedVersionParam = {
  oneOf: [{ type: 'string' }, { type: 'number' }],
  description: 'Opaque version returned by an earlier read/stat/write. Rejects a stale write.',
}

function peersTool(runtime) {
  return tool(
    'link_peers',
    'List paired remote DSH workspaces, their address, certificate fingerprint, grants, and online state.',
    {
      peer: peerParam,
      probe: { type: 'boolean', description: 'Ping each peer to report online state. Defaults to true.' },
    },
    [],
    async args => {
      const peers = args.peer ? [runtime.client.peer(args.peer)] : runtime.store.listPeers()
      if (peers.length === 0) {
        return { text: 'No peers are paired. On the host run /link pair, then pair here with /link add.', data: { peers: [] } }
      }
      const results = []
      for (const peer of peers) {
        const status = args.probe === false ? undefined : await runtime.client.status(peer.id)
        const item = {
          id: peer.id,
          name: peer.name ?? peer.id,
          address: peer.address ?? '',
          grants: Array.isArray(peer.grants) ? peer.grants : [],
          default: runtime.store.state.defaultPeer === peer.id,
        }
        if (typeof peer.fingerprint === 'string' && peer.fingerprint) item.fingerprint = peer.fingerprint
        if (status?.online !== undefined) item.online = status.online
        if (status?.latencyMs !== undefined) item.latencyMs = status.latencyMs
        if (status?.error !== undefined) item.error = status.error
        results.push(item)
      }
      const text = results
        .map(item => `${item.default ? '*' : '-'} ${item.name} (${item.id}) ${item.address} `
          + `${item.online === true ? `online ${item.latencyMs}ms` : item.online === false ? 'offline' : 'unknown'} `
          + `grants=${(item.grants ?? []).join(',')}`)
        .join('\n')
      return { text, data: { peers: results } }
    },
  )
}

function rootsTool(runtime) {
  return tool(
    'link_roots',
    'List the workspace roots the remote host exposes, with names usable as the root parameter.',
    { peer: peerParam },
    [],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const result = await runtime.client.call(peer.id, 'roots.list')
      const roots = result?.roots ?? []
      const text = roots.map(root => `${root.name}\t${root.available ? 'available' : 'unavailable'}\t${root.path}`).join('\n')
      return { text: text || 'The host exposes no workspace roots.', data: { peer: peer.id, roots } }
    },
  )
}

function listTool(runtime) {
  return tool(
    'link_list',
    'List one remote directory. Returns direct children with type and size; paths are relative to the workspace root.',
    { peer: peerParam, root: rootParam, path: pathParam },
    [],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const path = requireString(args.path, 'path')
      const result = await runtime.client.call(peer.id, 'fs.list', { path, root: args.root })
      const entries = (result?.entries ?? []).slice(0, MAX_LIST_ENTRIES)
      const lines = entries.map(entry => `${entry.type === 'directory' ? 'd' : entry.type === 'file' ? 'f' : '?'}\t${entry.size ?? ''}\t${entry.name}`)
      const suffix = (result?.entries?.length ?? 0) > entries.length ? `\n… ${result.entries.length - entries.length} more entries omitted` : ''
      return {
        text: `${peer.name}:${path}\n${lines.join('\n')}${suffix}`,
        data: { peer: peer.id, path, entries },
      }
    },
  )
}

function readTool(runtime) {
  return tool(
    'link_read',
    'Read a line window of a remote UTF-8 text file. Use offset/limit to page; binary files are rejected.',
    {
      peer: peerParam,
      root: rootParam,
      path: pathParam,
      offset: { type: 'integer', description: '1-based first line. Defaults to 1.' },
      limit: { type: 'integer', description: `Maximum lines, at most ${READ_LIMIT}. Defaults to 2000.` },
    },
    ['path'],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const path = requireString(args.path, 'path')
      const limit = Math.max(1, Math.min(Number(args.limit ?? READ_LIMIT), READ_LIMIT))
      const result = await runtime.client.call(peer.id, 'fs.read', {
        path,
        root: args.root,
        offset: args.offset ?? 1,
        limit,
      })
      const header = `${peer.name}:${path} lines ${result.lineStart}-${result.lineEnd} of ${result.totalLines}`
      return {
        text: `${header}\n${result.content}`,
        data: { peer: peer.id, path, ...result },
      }
    },
  )
}

function writeTool(runtime) {
  return tool(
    'link_write',
    'Create or fully replace a remote UTF-8 text file. Pass expectedVersion to reject a write when the file changed since it was read.',
    {
      peer: peerParam,
      root: rootParam,
      path: pathParam,
      content: { type: 'string', description: 'Full new file content.' },
      expectedVersion: expectedVersionParam,
      create: { type: 'boolean', description: 'Fail instead of overwriting when the file already exists.' },
    },
    ['path', 'content'],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const path = requireString(args.path, 'path')
      const content = requireString(args.content, 'content', { allowEmpty: true })
      const result = await runtime.client.call(peer.id, 'fs.write', {
        path,
        root: args.root,
        content,
        expectedVersion: args.expectedVersion,
        create: args.create === true,
      })
      return {
        text: `${result.operation === 'create' ? 'Created' : 'Updated'} ${peer.name}:${path} (${result.bytes} bytes)`,
        data: { peer: peer.id, path, ...result },
      }
    },
  )
}

function editTool(runtime) {
  return tool(
    'link_edit',
    'Replace literal text in a remote file. By default the old text must occur exactly once; set replaceAll for every occurrence.',
    {
      peer: peerParam,
      root: rootParam,
      path: pathParam,
      oldString: { type: 'string', description: 'Exact literal text to replace; must be non-empty.' },
      newString: { type: 'string', description: 'Replacement text; an empty string deletes the match.' },
      replaceAll: { type: 'boolean', description: 'Replace every occurrence instead of requiring exactly one.' },
      expectedVersion: expectedVersionParam,
    },
    ['path', 'oldString', 'newString'],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const path = requireString(args.path, 'path')
      const oldString = requireString(args.oldString, 'oldString')
      const newString = requireString(args.newString, 'newString', { allowEmpty: true })
      const result = await runtime.client.call(peer.id, 'fs.edit', {
        path,
        root: args.root,
        oldString,
        newString,
        replaceAll: args.replaceAll === true,
        expectedVersion: args.expectedVersion,
      })
      return {
        text: `Edited ${peer.name}:${path}`,
        data: { peer: peer.id, path, ...result },
      }
    },
  )
}

function deleteTool(runtime) {
  return tool(
    'link_delete',
    'Delete one remote regular file. Requires confirm: true. Directories are not removed.',
    {
      peer: peerParam,
      root: rootParam,
      path: pathParam,
      expectedVersion: expectedVersionParam,
      confirm: { type: 'boolean', description: 'Must be true; deletion is destructive.' },
    },
    ['path', 'confirm'],
    async args => {
      if (args.confirm !== true) throw new LinkError('bad_request', 'set confirm: true to delete a remote file')
      const peer = runtime.client.peer(args.peer)
      const path = requireString(args.path, 'path')
      const result = await runtime.client.call(peer.id, 'fs.delete', {
        path,
        root: args.root,
        expectedVersion: args.expectedVersion,
      })
      return { text: `Deleted ${peer.name}:${path}`, data: { peer: peer.id, path, ...result } }
    },
  )
}

function syncPlanTool(runtime) {
  return tool(
    'link_sync_plan',
    'Compute a two-way sync plan between a local directory and a remote workspace. Writes nothing. Returns a planId for link_sync_apply.',
    {
      peer: peerParam,
      localRoot: { type: 'string', description: 'Local directory to sync. Defaults to the session workspace.' },
      remoteRoot: { type: 'string', description: 'Remote directory relative to the workspace root. Defaults to ".".' },
      root: rootParam,
      direction: { type: 'string', enum: ['both', 'push', 'pull'], description: 'Defaults to both.' },
      allowDelete: { type: 'boolean', description: 'Plan deletions for files missing on one side. Defaults to the host config.' },
      conflictPolicy: {
        type: 'string',
        enum: ['fail', 'keep-both', 'prefer-local', 'prefer-remote'],
        description: 'Defaults to the host config (fail).',
      },
    },
    [],
    async (args, exec) => {
      const peer = runtime.client.peer(args.peer)
      const fs = runtime.ctx.get('fs')
      if (!fs) throw new LinkError('fs_unavailable', 'filesystem service is not mounted')
      const local = await resolveLocalPath({
        ctx: runtime.ctx,
        exec,
        requested: args.localRoot ?? '.',
        localRoots: runtime.config.localRoots,
      })
      const localInfo = await statTarget(fs, local.target)
      if (!localInfo || localInfo.type !== 'directory') throw new LinkError('not_a_file', 'localRoot must be a directory')
      const remoteRoot = args.remoteRoot ?? '.'
      const base = runtime.store.getSyncBase(peer.id)
      const baseMatches = base && base.localRoot === local.path && base.remoteRoot === remoteRoot
      const localManifest = await buildManifest({
        fs,
        rootTarget: local.target,
        exclude: runtime.config.sync.exclude,
        hashMode: runtime.config.sync.verify === 'hash' ? 'hash' : 'auto',
        reuse: baseMatches ? base.entries : {},
        maxEntries: runtime.config.limits.maxManifestEntries,
        maxDepth: runtime.config.limits.maxDepth,
        maxFileBytes: runtime.config.limits.maxFileBytes,
        signal: exec.signal,
      })
      const remoteManifest = await runtime.client.call(peer.id, 'sync.manifest', {
        path: remoteRoot,
        root: args.root,
      }, { timeoutMs: SYNC_TIMEOUT_MS, signal: exec.signal })
      const allowDelete = args.allowDelete ?? runtime.config.sync.allowDelete
      const conflictPolicy = args.conflictPolicy ?? runtime.config.sync.conflictPolicy
      const plan = planSync(localManifest.entries, remoteManifest.entries ?? [], baseMatches ? base.entries : {}, {
        direction: args.direction ?? 'both',
        allowDelete,
        conflictPolicy,
        stamp: new Date().toISOString().replace(/[:.]/g, '-'),
      })
      const planId = randomHex(8)
      const suffix = new Date().toISOString().replace(/[:.]/g, '-')
      runtime.syncPlans.set(planId, {
        id: planId,
        peerId: peer.id,
        localRoot: local.path,
        localTarget: local.target,
        remoteRoot,
        remoteRootName: args.root,
        localEntries: localManifest.entries,
        remoteEntries: remoteManifest.entries ?? [],
        base: baseMatches ? base.entries : {},
        plan,
        suffix,
        expiresAt: Date.now() + PLAN_TTL_MS,
      })
      sweepPlans(runtime)
      const stats = plan.stats
      const lines = [
        `Sync plan ${planId} (${plan.direction}, delete ${allowDelete ? 'enabled' : 'disabled'}, conflicts ${conflictPolicy})`,
        `${stats.add} add, ${stats.update} update, ${stats.delete} delete, ${stats.conflict} conflict, ${stats.skipped} skipped`,
      ]
      if (plan.conflicts.length > 0) {
        lines.push('Conflicts:')
        for (const conflict of plan.conflicts.slice(0, 20)) lines.push(`  ${conflict.path} (${conflict.reason})`)
      }
      const sample = plan.ops.slice(0, MAX_PLAN_ENTRIES)
      if (sample.length > 0) {
        lines.push('Ops:')
        for (const op of sample) lines.push(`  ${op.op} ${op.direction} ${op.path}`)
        if (plan.ops.length > sample.length) lines.push(`  … ${plan.ops.length - sample.length} more`)
      }
      if (plan.ops.length === 0) lines.push('Already in sync.')
      else lines.push(`Apply with link_sync_apply planId=${planId}${plan.ops.some(op => op.op === 'delete') ? ' confirm=true' : ''}`)
      return {
        text: lines.join('\n'),
        data: {
          planId,
          peer: peer.id,
          localRoot: local.path,
          remoteRoot,
          direction: plan.direction,
          allowDelete,
          conflictPolicy,
          stats,
          conflicts: plan.conflicts.slice(0, 50),
          ops: plan.ops.slice(0, MAX_PLAN_ENTRIES),
          truncated: plan.ops.length > MAX_PLAN_ENTRIES,
          expiresAt: Date.now() + PLAN_TTL_MS,
        },
      }
    },
  )
}

function syncApplyTool(runtime) {
  return tool(
    'link_sync_apply',
    'Apply a plan returned by link_sync_plan. Requires confirm: true when the plan deletes files. Recomputes nothing; stale remote versions fail per file.',
    {
      planId: { type: 'string', description: 'Plan id returned by link_sync_plan.' },
      confirm: { type: 'boolean', description: 'Required when the plan contains deletions.' },
    },
    ['planId'],
    async (args, exec) => {
      sweepPlans(runtime)
      const planId = requireString(args.planId, 'planId')
      const stored = runtime.syncPlans.get(planId)
      if (!stored) throw new LinkError('not_found', 'unknown or expired sync plan; run link_sync_plan again')
      if (stored.plan.ops.some(op => op.op === 'delete') && args.confirm !== true) {
        throw new LinkError('bad_request', 'this plan deletes files; pass confirm: true')
      }
      const peer = runtime.client.peer(stored.peerId)
      const fs = runtime.ctx.get('fs')
      if (!fs) throw new LinkError('fs_unavailable', 'filesystem service is not mounted')
      const localVersions = versionsOf(stored.localEntries)
      const remoteVersions = versionsOf(stored.remoteEntries)
      const localRootTarget = stored.localTarget
      const localPolicy = { mode: 'workspace-write', workspaceRoot: stored.localRoot }
      const remotePath = path => joinRemote(stored.remoteRoot, path)
      const local = {
        async read(path) {
          const target = await resolveLocalChild(fs, localRootTarget, stored.localRoot, path)
          return (await readTextTarget(fs, target, runtime.config.limits.maxFileBytes, exec.signal)).text
        },
        async write(path, content) {
          const target = await resolveLocalChild(fs, localRootTarget, stored.localRoot, path)
          const version = localVersions.get(path)
          const expected = version !== undefined
            ? { kind: 'replaceIfVersion', version }
            : localVersions.has(path) ? undefined : { kind: 'createIfAbsent' }
          await writeTextTarget(fs, target, content, {
            expected,
            signal: exec.signal,
            policy: localPolicy,
          })
        },
        async delete(path) {
          const target = await resolveLocalChild(fs, localRootTarget, stored.localRoot, path)
          const version = localVersions.get(path)
          await deleteTarget(fs, target, {
            expected: version !== undefined ? { version } : undefined,
            signal: exec.signal,
            policy: localPolicy,
          })
        },
      }
      const remote = {
        async read(path) {
          const result = await runtime.client.call(peer.id, 'fs.read', {
            path: remotePath(path),
            root: stored.remoteRootName,
            offset: 1,
            limit: 1_000_000,
          }, { timeoutMs: SYNC_TIMEOUT_MS, signal: exec.signal })
          return result.content
        },
        async write(path, content) {
          const version = remoteVersions.get(path)
          await runtime.client.call(peer.id, 'fs.write', {
            path: remotePath(path),
            root: stored.remoteRootName,
            content,
            expectedVersion: version,
            create: version === undefined,
          }, { timeoutMs: SYNC_TIMEOUT_MS, signal: exec.signal })
        },
        async delete(path) {
          const version = remoteVersions.get(path)
          await runtime.client.call(peer.id, 'fs.delete', {
            path: remotePath(path),
            root: stored.remoteRootName,
            expectedVersion: version,
          }, { timeoutMs: SYNC_TIMEOUT_MS, signal: exec.signal })
        },
      }
      const result = await applyPlan({
        plan: stored.plan,
        local,
        remote,
        suffix: stored.suffix,
        signal: exec.signal,
      })
      const localMap = new Map(stored.localEntries.map(entry => [entry.path, entry]))
      const remoteMap = new Map(stored.remoteEntries.map(entry => [entry.path, entry]))
      const next = nextBase(stored.base, stored.plan, { local: localMap, remote: remoteMap }, result)
      runtime.store.setSyncBase(peer.id, {
        localRoot: stored.localRoot,
        remoteRoot: stored.remoteRoot,
        entries: next,
        updatedAt: Date.now(),
      })
      runtime.syncPlans.delete(planId)
      const lines = [
        `Applied plan ${planId}: ${result.applied} succeeded, ${result.failed.length} failed, ${result.bytes} bytes`,
      ]
      for (const failure of result.failed.slice(0, 20)) lines.push(`  ${failure.op} ${failure.direction} ${failure.path}: ${failure.error}`)
      if (result.failed.length > 20) lines.push(`  … ${result.failed.length - 20} more failures`)
      return {
        text: lines.join('\n'),
        data: { planId, peer: peer.id, ...result },
      }
    },
  )
}

function taskStartTool(runtime) {
  return tool(
    'link_task_start',
    'Start a bounded DSH task in the remote workspace. The task runs as a normal session on the host, forced to workspace-write with interactive tools denied, and consumes the host model quota.',
    {
      peer: peerParam,
      root: rootParam,
      prompt: { type: 'string', description: 'Task prompt for the remote DSH agent.' },
      timeoutMs: { type: 'integer', description: 'Hard timeout; capped by the host configuration.' },
    },
    ['prompt'],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const prompt = requireString(args.prompt, 'prompt')
      const result = await runtime.client.call(peer.id, 'task.start', {
        prompt,
        root: args.root,
        timeoutMs: args.timeoutMs,
      }, { timeoutMs: 60_000 })
      return {
        text: `Task ${result.taskId} started on ${peer.name} (session ${result.sessionId}). Poll with link_task_poll.`,
        data: { peer: peer.id, ...result },
      }
    },
  )
}

function taskPollTool(runtime) {
  return tool(
    'link_task_poll',
    'Read new progress from a remote task, and its final result once the task finished.',
    {
      peer: peerParam,
      taskId: { type: 'string', description: 'Task id from link_task_start.' },
    },
    ['taskId'],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const taskId = requireString(args.taskId, 'taskId')
      const result = await runtime.client.call(peer.id, 'task.poll', { taskId })
      const lines = [`Task ${taskId}: ${result.status}`]
      for (const message of result.messages ?? []) lines.push(message.text)
      if (result.result) lines.push('--- result ---', result.result)
      if (result.error) lines.push(`error: ${result.error}`)
      return { text: truncateText(lines.join('\n'), 64 * 1024).text, data: { peer: peer.id, ...result } }
    },
  )
}

function taskCancelTool(runtime) {
  return tool(
    'link_task_cancel',
    'Cancel a running remote task.',
    { peer: peerParam, taskId: { type: 'string', description: 'Task id from link_task_start.' } },
    ['taskId'],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const result = await runtime.client.call(peer.id, 'task.cancel', { taskId: requireString(args.taskId, 'taskId') })
      return { text: `Task ${result.taskId}: ${result.status}`, data: { peer: peer.id, ...result } }
    },
  )
}

function execTool(runtime) {
  return tool(
    'link_exec',
    'Run a command on the remote workspace through its shell sandbox. The host may return pending:true with an approvalId; the host operator must run /link approve <id>, then retry with approvalId.',
    {
      peer: peerParam,
      root: rootParam,
      command: { type: 'string', description: 'Command to run. It executes in the remote workspace sandbox.' },
      workdir: { type: 'string', description: 'Working directory relative to the workspace root. Defaults to ".".' },
      timeoutMs: { type: 'integer', description: 'Timeout in milliseconds, capped by the host.' },
      approvalId: { type: 'string', description: 'Approval id when retrying after the host approved the exact command.' },
    },
    ['command'],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const command = requireString(args.command, 'command')
      const result = await runtime.client.call(peer.id, 'exec', {
        command,
        workdir: args.workdir,
        timeoutMs: args.timeoutMs,
        root: args.root,
        approvalId: args.approvalId,
      }, { timeoutMs: 5 * 60_000 })
      if (result?.pending) {
        return {
          text: `Approval required on ${peer.name}: ${result.approvalId}. Ask the host operator to run /link approve ${result.approvalId}, then retry with approvalId=${result.approvalId}.`,
          data: { peer: peer.id, ...result },
        }
      }
      const lines = [
        `exit=${result.exitCode}${result.timedOut ? ' timeout' : ''}${result.truncated ? ' truncated' : ''}`,
        result.stdout ? `--- stdout ---\n${result.stdout}` : '',
        result.stderr ? `--- stderr ---\n${result.stderr}` : '',
      ].filter(Boolean)
      return {
        text: truncateText(lines.join('\n'), 64 * 1024).text,
        data: { peer: peer.id, ...result },
      }
    },
  )
}

function auditTool(runtime) {
  return tool(
    'link_audit',
    'Read the host audit log entries that belong to this controller.',
    {
      peer: peerParam,
      count: { type: 'integer', description: `Entries to return, at most ${MAX_AUDIT_ENTRIES}.` },
    },
    [],
    async args => {
      const peer = runtime.client.peer(args.peer)
      const count = Math.max(1, Math.min(Number(args.count ?? 20), MAX_AUDIT_ENTRIES))
      const result = await runtime.client.call(peer.id, 'audit.tail', { count })
      const lines = (result.entries ?? []).map(entry => `${entry.ts} ${entry.action ?? entry.method ?? ''} ${entry.result ?? ''} ${entry.errorCode ?? ''}`)
      return { text: lines.join('\n') || 'No audit entries.', data: { peer: peer.id, entries: result.entries ?? [] } }
    },
  )
}

function sweepPlans(runtime) {
  const now = Date.now()
  for (const [id, plan] of runtime.syncPlans) {
    if (plan.expiresAt <= now) runtime.syncPlans.delete(id)
  }
  if (runtime.syncPlans.size > 16) {
    const oldest = [...runtime.syncPlans.values()].sort((a, b) => a.expiresAt - b.expiresAt)
    for (const plan of oldest.slice(0, runtime.syncPlans.size - 16)) runtime.syncPlans.delete(plan.id)
  }
}

/** @param {any[]} entries */
function versionsOf(entries) {
  const map = new Map()
  for (const entry of entries ?? []) map.set(entry.path, entry.version)
  return map
}

/** @param {string} root @param {string} path */
function joinRemote(root, path) {
  const base = String(root ?? '.').replace(/\/+$/, '')
  if (base === '' || base === '.') return path
  return `${base}/${path}`
}

/** @param {any} fs @param {any} rootTarget @param {string} rootPath @param {string} path */
async function resolveLocalChild(fs, rootTarget, rootPath, path) {
  const target = await fs.resolve(path, { cwd: rootPath })
  if (!fs.contains(rootTarget, target)) {
    throw new LinkError('local_path_outside_root', 'sync path escaped the local root')
  }
  return target
}

/** @param {unknown} value @param {string} name @param {{allowEmpty?: boolean}} [options] */
function requireString(value, name, options = {}) {
  if (typeof value !== 'string') throw new LinkError('bad_request', `${name} must be a string`)
  if (!options.allowEmpty && value.length === 0) throw new LinkError('bad_request', `${name} must not be empty`)
  return value
}
