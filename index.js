/**
 * DSH Link — remote workspace link plugin.
 *
 * One bundle, two roles:
 * - `client`: registers `link_*` tools and `/link` for pairing and management;
 *   opens no listening port.
 * - `host`: runs the pinned TLS listener, enforces workspace confinement,
 *   per-peer grants, approvals, and audit.
 *
 * The plugin is deliberately dependency-free (Node built-ins only) so it
 * installs as a plain local directory without a build step.
 * @module @local/dsh-link
 */

import { AuditLog } from './lib/audit.js'
import { ApprovalQueue } from './lib/approvals.js'
import { LinkClient } from './lib/client.js'
import { ShareStore, shareFilePath } from './lib/shares.js'
import { registerCommands } from './lib/commands.js'
import { resolveConfig } from './lib/config.js'
import { ExecRunner } from './lib/exec.js'
import { RootGuard } from './lib/paths.js'
import { LinkServer } from './lib/server.js'
import { LinkService } from './lib/service.js'
import { LinkStore, SecretStore } from './lib/store.js'
import { TaskManager } from './lib/tasks.js'
import { registerTools } from './lib/tools.js'
import { registerUi } from './lib/ui.js'

/**
 * @param {any} ctx Cordis plugin context
 * @param {Record<string, unknown>} rawConfig the row's `config` object
 */
export function apply(ctx, rawConfig) {
  const { config, warnings } = resolveConfig(rawConfig)
  const logger = ctx.logger ?? console
  for (const warning of warnings) logger.warn?.(`dsh-link: ${warning}`)
  if (config.role === 'off') {
    logger.info?.('dsh-link: role is off; nothing mounted')
    return
  }

  const store = new LinkStore({ path: config.stateFile, deviceName: config.deviceName, logger })
  store.load()
  const shares = new ShareStore({ path: shareFilePath(config.stateFile), ttlMs: config.share.ttlMs, logger })
  const secrets = new SecretStore({ ctx, logger })
  const audit = new AuditLog({
    path: config.audit.path,
    maxBytes: config.audit.maxBytes,
    keep: config.audit.keep,
    logger,
  })
  const guard = new RootGuard({ ctx, roots: config.workspaceRoots, logger })
  const approvals = new ApprovalQueue({ ttlMs: config.approvalTtlMs })
  const exec = new ExecRunner({ ctx, config, guard, logger })
  const tasks = new TaskManager({ ctx, config, store, guard, logger })

  /** @type {LinkServer | undefined} */
  let server
  const runtime = {
    ctx,
    config,
    store,
    secrets,
    audit,
    guard,
    approvals,
    exec,
    tasks,
    shares,
    server,
    client: undefined,
    syncPlans: new Map(),
    logger,
  }

  if (config.role === 'host' || config.role === 'both') {
    const service = new LinkService({
      ctx,
      config,
      store,
      audit,
      guard,
      tasks,
      shares,
      exec,
      approvals,
      serverInfo: () => server?.serverInfo() ?? { name: config.deviceName, fingerprint: '', address: '' },
      logger,
    })
    server = new LinkServer({ ctx, config, store, secrets, audit, service, logger })
    runtime.server = server
    void server.start()
  }

  const client = new LinkClient({ ctx, config, store, secrets, logger })
  runtime.client = client

  if (typeof ctx.on === 'function') {
    ctx.on('credentials/record-updated', key => secrets.invalidate(key))
  }

  if ((config.role === 'client' || config.role === 'both') && config.tools.enabled) {
    ctx.inject(['tools'], toolCtx => registerTools(toolCtx, runtime))
  }

  ctx.inject(['commands'], commandCtx => registerCommands(commandCtx, runtime))
  ctx.inject(['webServer', 'connection'], uiCtx => registerUi(uiCtx, runtime))

  ctx.effect(() => async () => {
    approvals.dispose()
    await Promise.allSettled([
      tasks.dispose(),
      server?.close(),
      audit.flush(),
    ])
  })
}
