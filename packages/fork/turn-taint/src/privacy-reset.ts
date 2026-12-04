/**
 * The one lever refused in every turn: a shell command that resets the machine's privacy grants.
 *
 * @module @deepseek-ai/dsh-turn-taint/privacy-reset
 */

/** Tools that run a shell command, and the argument that carries it. */
const SHELL_TOOLS: Readonly<Record<string, string>> = { bash: 'command', pwsh: 'command' }

/**
 * A shell command that resets macOS privacy grants: `tccutil … reset` inside one simple command.
 * `tccutil help`, and text that only mentions the tool on another command line, do not match.
 */
const PRIVACY_RESET = /\btccutil\b[^\n;|&]*\breset\b/

/**
 * Whether a tool call would reset the machine's privacy grants.
 * @param name - the tool's name.
 * @param args - its parsed arguments.
 * @returns whether the call is a shell command that runs `tccutil reset`.
 */
export function resetsPrivacyGrants(name: string, args: unknown): boolean {
  const field = SHELL_TOOLS[name]
  if (field === undefined) return false
  const command = (args as Record<string, unknown> | null | undefined)?.[field]
  return typeof command === 'string' && PRIVACY_RESET.test(command)
}
