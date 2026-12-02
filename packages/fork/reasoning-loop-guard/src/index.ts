/**
 * Reasoning loop guard. A model that has only to wait (for background subagents, say) can fall into a
 * degenerate response: it streams reasoning block after reasoning block, many of them empty, and never
 * writes text or calls a tool, until the transport cuts the request and a retry replays the same loop.
 * This plugin watches each agent-loop response on the `llm/stream` waterfall. While a response has
 * shown only reasoning blocks, it counts the finished ones; once the empty ones reach
 * `maxEmptyReasoningBlocks`, or all of them reach `maxReasoningBlocks`, it cancels the provider stream
 * and ends the response with a plain `stop`. The agent loop then completes the step: it starts the next
 * one when an input is pending (a subagent's completion notice) and otherwise ends the turn.
 *
 * @module @deepseek-ai/dsh-reasoning-loop-guard
 */

import type { Context } from '@deepseek-ai/cordis'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'

/** Plugin name. */
export const name = 'reasoning-loop-guard'

/** The guard reads the model runtime's `llm/stream` waterfall. */
export const inject = ['llm']

/** Thresholds, counted per response. */
export interface Config {
  /** Finished reasoning blocks with no visible text that end a response still showing only reasoning. */
  maxEmptyReasoningBlocks: number
  /** Finished reasoning blocks, empty or not, that end a response still showing only reasoning. */
  maxReasoningBlocks: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Partial<Config>, Config> = z.object({
  maxEmptyReasoningBlocks: z.natural().min(1).default(16).description('Empty or whitespace-only reasoning blocks after which a response that has written no text and called no tool is cut.'),
  maxReasoningBlocks: z.natural().min(1).default(48).description('Reasoning blocks of any content after which a response that has written no text and called no tool is cut.'),
})

/**
 * Register the `llm/stream` listener.
 * @param ctx - the root context; the listener sees every model call.
 * @param config - validated thresholds.
 * @returns when the listener is registered.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.logger.info('reasoning-loop-guard: cutting a response after %d empty or %d reasoning blocks with no text or tool call', config.maxEmptyReasoningBlocks, config.maxReasoningBlocks)

  /** Forward `upstream`, ending it with a `stop` once it loops on reasoning. */
  async function * guard(options: GenerateOptions, upstream: AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
    const iterator = upstream[Symbol.asyncIterator]()
    let reasoningBlocks = 0
    let emptyReasoningBlocks = 0
    let escaped = false
    try {
      while (true) {
        const result = await iterator.next()
        if (result.done) return
        const chunk = result.value
        yield chunk
        if (escaped) continue
        if (chunk.type === 'block-start' && chunk.blockType !== 'reasoning') {
          escaped = true
          continue
        }
        if (chunk.type !== 'block-end' || chunk.block.type !== 'reasoning') continue
        reasoningBlocks += 1
        if (chunk.block.text.trim() === '') emptyReasoningBlocks += 1
        if (emptyReasoningBlocks < config.maxEmptyReasoningBlocks && reasoningBlocks < config.maxReasoningBlocks) continue
        ctx.logger.warn('reasoning-loop-guard: cut a %s/%s response%s after %d reasoning blocks (%d empty) with no text or tool call; limits %d empty, %d total',
          options.provider, options.model, options.sessionId === undefined ? '' : ` of Session ${options.sessionId}`,
          reasoningBlocks, emptyReasoningBlocks, config.maxEmptyReasoningBlocks, config.maxReasoningBlocks)
        break
      }
    } finally {
      // Runs before the finish below, so a cut response's provider request is cancelled before the loop sees it.
      // A consumer that stops early or a failing upstream releases the provider stream the same way; a finished iterator ignores it.
      await iterator.return?.()
    }
    // Only a cut leaves the loop here: every other exit returned or threw above.
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  ctx.on('llm/stream', (options, next): AsyncIterable<StreamChunk> => {
    const upstream = next()
    return isAgentLoopRequest(options) ? guard(options, upstream) : upstream
  })
}
