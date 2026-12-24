import { buildSessionHeader, checkSessionLog, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

/** Build an in-memory DSH 0.4 session without a persistence service. */
export function createTestSession(name: string) {
  const id = SessionId(name)
  const log = checkSessionLog(id, buildSessionHeader(id), undefined, undefined, 'detached')
  const data = new ArraySessionData(log, {
    getState: () => undefined,
    getStates: () => ({}),
  } as never)
  return Session.fromData(data, { mode: 'create' })
}
