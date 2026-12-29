/**
 * Supplies Bash arguments and terminal settings for one-shot commands.
 * @module @deepseek-ai/dsh-bash-local
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { LocalShellConfigFields, LocalShellExecutor } from '@deepseek-ai/dsh-shell-local'
import type { LocalShellConfig } from '@deepseek-ai/dsh-shell-local'
import type { ShellExecSpec, ShellProgram } from '@deepseek-ai/dsh-shell'
import { MAX_OOM_SCORE_ADJ, oomScoreArgv } from './oom-score.ts'

/**
 * Disable colors and pagers by default. Per-command values override these
 * entries after the subprocess service scrubs the parent environment.
 */
export const ENV_OVERRIDES = {
  NO_COLOR: '1',
  TERM: 'dumb',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
} as const

/** Validated plugin configuration with live command budgets. */
export interface Config extends LocalShellConfig {
  /** Linux `oom_score_adj` each command starts with (0 through 1000); 0 keeps the harness's own value. */
  oomScoreAdj: Volatile<number>
}

/**
 * Local bash executor over `ctx.subprocess`. Bounded output, spill files,
 * managed-range SIGTERM→SIGKILL escalation, and quiescence are the subprocess
 * service's mechanics; this executor supplies their configured budgets per spawn, so a
 * still-running background process stays managed (killed and joined at
 * composition teardown) even across an executor reload.
 */
export class LocalBashExecutor extends LocalShellExecutor<Config> {
  static override inject = ['subprocess']

  static Config = z.object({
    ...LocalShellConfigFields,
    oomScoreAdj: z.natural().max(MAX_OOM_SCORE_ADJ).default(0).volatile(),
  })

  constructor(ctx: Context, config: Config) {
    super(ctx, config, 'bash-local', ENV_OVERRIDES)
  }

  /** Commands run through the declared PATH-resolved `bash` executable. */
  override get program(): ShellProgram {
    return { dialect: 'bash', executable: 'bash' }
  }

  protected override argv(spec: ShellExecSpec): string[] {
    return [...this.commandArgv(spec.command)]
  }

  /**
   * The argv of one public command: `bash -c`, with the configured `oomScoreAdj` on Linux.
   * @param command - the shell source.
   * @returns the argv a subclass spawns or confines.
   */
  protected commandArgv(command: string): readonly string[] {
    return oomScoreArgv([this.program.executable, '-c', command], this.config.oomScoreAdj.get())
  }
}

export default LocalBashExecutor
