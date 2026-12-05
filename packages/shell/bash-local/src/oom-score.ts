/** Linux out-of-memory ranking for the commands the local bash executor starts. */

/** Highest `oom_score_adj` Linux accepts; a process may raise its own value up to it without privilege. */
export const MAX_OOM_SCORE_ADJ = 1000

/**
 * Prefix an argv so that, on Linux, the command and every process it starts carry
 * `oom_score_adj` = `adjustment`, making the kernel's out-of-memory killer choose
 * them before the harness. A `/bin/sh` writes its own `/proc/self/oom_score_adj`
 * and `exec`s the argv, so the pid, exit status, and signals stay the argv's; a
 * write the kernel refuses is silent and the command still runs.
 * @param argv - the command's exact argv.
 * @param adjustment - 1 through {@link MAX_OOM_SCORE_ADJ}; 0 leaves the argv unchanged.
 * @param platform - the host platform; any other than Linux leaves the argv unchanged.
 * @returns the argv to spawn.
 */
export function oomScoreArgv(argv: readonly string[], adjustment: number, platform: NodeJS.Platform = process.platform): readonly string[] {
  if (adjustment === 0 || platform !== 'linux') return argv
  return ['/bin/sh', '-c', `{ echo ${String(adjustment)} >/proc/self/oom_score_adj; } 2>/dev/null; exec "$@"`, 'sh', ...argv]
}
