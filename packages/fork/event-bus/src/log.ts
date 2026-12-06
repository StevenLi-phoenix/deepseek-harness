/** The log sink the bus collaborators write to. */

/** The `ctx.logger` methods the bus collaborators call. */
export interface BusLogger {
  info(message: string): void
  warn(message: string): void
  debug(message: string): void
}
