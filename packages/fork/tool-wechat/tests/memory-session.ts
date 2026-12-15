/** Sessions over a fresh in-memory log, for tests that read and append events without a Store. */

import { Context } from '@deepseek-ai/cordis'
import { buildSessionHeader, checkSessionLog, type SessionHeaderMeta, type SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

/**
 * A writable Session with no events, constructed from array data: it is never entered into a Store, published, or stored.
 * @param id - the Session id.
 * @param meta - header fields such as `origin`, `parentSession`, `cwd` or `agentPreset`.
 * @returns the Session.
 */
export function memorySession(id: SessionId, meta?: SessionHeaderMeta): Session {
  const log = checkSessionLog(id, buildSessionHeader(id, meta), undefined, undefined, 'snapshot')
  const service = new PersistedSessionDataService(new Context())
  return Session.fromData(new ArraySessionData(log, service), { mode: 'create' })
}
