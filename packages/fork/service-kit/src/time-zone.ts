/** The load-time check of a time zone Config field. */

/**
 * Fail at load unless `zone` is an IANA time zone this runtime knows.
 * @param field - the field's name for the error, qualified by its plugin (`wechat: chat.timeZone`).
 * @param zone - the configured zone.
 * @throws Error naming the field and the zone, with the runtime's `RangeError` as its cause.
 */
export function assertTimeZone(field: string, zone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch (error: unknown) {
    throw new Error(`${field} "${zone}" is not a valid IANA time zone`, { cause: error })
  }
}
