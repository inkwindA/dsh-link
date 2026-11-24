/**
 * Restricted command execution through the installed `ctx.shell` executor.
 * The caller decides whether the capability is enabled and approved; this
 * module only enforces the workspace sandbox, the working directory, the
 * timeout, and the output caps.
 * @module dsh-link/exec
 */

import { LinkError, asLinkError } from './errors.js'
import { clampInt } from './util.js'

export class ExecRunner {
  /**
   * @param {{ctx: any, config: any, guard: any, logger?: {warn: Function}}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.config = options.config
    this.guard = options.guard
    this.logger = options.logger
  }

  /**
   * @param {{command: string, workdir?: string, timeoutMs?: number, root?: string | number}} params
   * @param {{signal?: AbortSignal}} [options]
   */
  async run(params, options = {}) {
    if (!this.config.exec.enabled) {
      throw new LinkError('forbidden', 'command execution is disabled on this host')
    }
    const shell = this.ctx.get('shell')
    if (!shell) throw new LinkError('shell_unavailable', 'shell service is not mounted')
    if (shell.sandboxMode === undefined && !this.config.exec.allowUnsandboxed) {
      throw new LinkError(
        'sandbox_unavailable',
        'the installed shell executor has no sandbox backend; refusing to run commands',
      )
    }
    const command = String(params?.command ?? '')
    if (command.trim().length === 0) throw new LinkError('bad_request', 'command is empty')
    if (command.length > 16_384) throw new LinkError('too_large', 'command is too long')
    const workdir = await this.guard.resolve(params?.workdir ?? '.', {
      root: params?.root,
      signal: options.signal,
    })
    const timeoutMs = clampInt(params?.timeoutMs ?? this.config.exec.timeoutMs, 1000, this.config.exec.timeoutMs)
    let spec
    try {
      spec = shell.resolve({
        command,
        workdir: workdir.path,
        timeoutMs,
        onExpiry: 'kill',
        stdoutMaxBytes: this.config.exec.maxOutputBytes,
        signal: options.signal,
        sandboxPolicy: this.guard.policy(workdir.root),
      })
    } catch (error) {
      throw asLinkError(error)
    }
    let result
    try {
      const execution = await shell.execute(spec)
      result = await execution.result()
    } catch (error) {
      throw asLinkError(error)
    }
    return {
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      aborted: result.aborted,
      timeoutMs: result.timeoutMs,
      stdout: result.stdout?.text ?? '',
      stderr: result.stderr?.text ?? '',
      truncated: Boolean(result.stdout?.truncated || result.stderr?.truncated),
      spill: {
        stdout: result.stdout?.spillPath,
        stderr: result.stderr?.spillPath,
      },
      workdir: workdir.path,
    }
  }
}
