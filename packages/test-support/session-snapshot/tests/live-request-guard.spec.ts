import { describe, expect, it } from 'vitest'
import { LIVE_REQUEST_MESSAGE, startLiveRequestGuard } from '../src/index.ts'

describe('live request guard', () => {
  it('serves both DeepSeek endpoint variables from loopback', async () => {
    const guard = await startLiveRequestGuard()
    try {
      expect(Object.keys(guard.env).sort()).toEqual(['DEEPSEEK_BASE_URL', 'DEEPSEEK_SEARCH_BASE_URL'])
      for (const url of Object.values(guard.env)) expect(new URL(url).hostname).toBe('127.0.0.1')
      expect(() => { guard.assertUnused('quiet') }).not.toThrow()
    } finally {
      await guard.close()
    }
  })

  it('answers a live request with a non-retryable error and fails the scenario with its cause', async () => {
    const guard = await startLiveRequestGuard()
    const cause = new Error('empty final response')
    try {
      const response = await fetch(`${guard.env.DEEPSEEK_BASE_URL!}/v1/messages`, { method: 'POST', body: '{}' })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { message: LIVE_REQUEST_MESSAGE } })
      let failure: unknown
      try { guard.assertUnused('broken-replay', cause) } catch (error) { failure = error }
      expect(failure).toMatchObject({
        message: `broken-replay: ${LIVE_REQUEST_MESSAGE} (POST /anthropic/v1/messages)`, cause,
      })
    } finally {
      await guard.close()
    }
  })

  it('rejects closing a guard that already stopped', async () => {
    const guard = await startLiveRequestGuard()
    await guard.close()
    await expect(guard.close()).rejects.toMatchObject({ code: 'ERR_SERVER_NOT_RUNNING' })
  })
})
