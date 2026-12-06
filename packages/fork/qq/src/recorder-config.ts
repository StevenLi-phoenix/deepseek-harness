/** The recorder's configuration file: what DSH pushed last, kept in `recorder-config.json` so a restart needs no new push. */

import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isPrivateAddress, isPrivateUrl } from './onebot.ts'
import { RecorderConfigDto, type RecorderConfig } from './protocol.ts'
import { errorText, type RecorderLogger } from './recorder-env.ts'

/**
 * Why a configuration cannot work, or undefined when it can.
 * @param config - a parsed configuration.
 * @returns a message naming the unusable address, or undefined when `url` and `login.url` are acceptable.
 */
export function configProblem(config: RecorderConfig): string | undefined {
  if (!isPrivateUrl(config.url)) return 'url must be a ws:// or wss:// address on this machine (127.0.0.1, localhost) or the tailnet (100.64.0.0/10, *.ts.net)'
  if (!isPrivateAddress(config.login.url, ['http:', 'https:'])) return 'login.url must be an http(s) address on this machine (127.0.0.1, localhost) or the tailnet (100.64.0.0/10, *.ts.net)'
  return undefined
}

/**
 * Read the saved configuration.
 * @param file - path of `recorder-config.json`.
 * @param logger - receives the error line when the file is unusable.
 * @returns the configuration; undefined for a first start (no file) or an unusable file, when the recorder waits for DSH to push one.
 */
export function loadSavedConfig(file: string, logger: RecorderLogger): RecorderConfig | undefined {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    // A first start: DSH pushes the configuration, and the recorder waits for it before connecting.
    return undefined
  }
  const saved: unknown = JSON.parse(raw)
  const parsed = RecorderConfigDto.safeParse(saved)
  const problem = parsed.success ? configProblem(parsed.data) : parsed.error.message.slice(0, 300)
  if (!parsed.success || problem !== undefined) {
    /* v8 ignore next -- `problem` is always set here: a failed parse sets it to the error text, a parsed one only gets here with one */
    logger.error(`qq-recorder: the saved configuration in recorder-config.json is unusable (${problem ?? 'invalid'}); waiting for DSH to push one`)
    return undefined
  }
  logger.info(`qq-recorder: configuration ${parsed.data.revision} loaded from recorder-config.json; recording ${parsed.data.groups.length} group(s)`)
  return parsed.data
}

/**
 * Save a configuration; a failed save is logged and the configuration still applies.
 * @param file - path of `recorder-config.json`.
 * @param config - the configuration in force.
 * @param logger - receives the error line when the write fails.
 */
export function saveConfig(file: string, config: RecorderConfig, logger: RecorderLogger): void {
  const temp = `${file}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(config), { mode: 0o600 })
    renameSync(temp, file)
  } catch (error: unknown) {
    logger.error(`qq-recorder: could not save recorder-config.json: ${errorText(error)}`)
  }
}
