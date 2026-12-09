/** The text the family member reads for a relayed answer. */
import type { RelayAnswer } from '@deepseek-ai/dsh-owner-relay'
import { UNFINISHED_WARNING } from '@deepseek-ai/dsh-owner-relay/rules'
import { UNFINISHED_REPLY } from './texts.ts'

/**
 * The answer as written, except that the warning owner-relay puts under the answer of an unfinished turn (its outcome
 * and failure reason) becomes a plain line asking to send again.
 * @param answer - the relayed answer.
 * @returns the text to deliver.
 */
export function guestAnswerText(answer: RelayAnswer): string {
  if (answer.outcome === 'completed') return answer.text
  const cut = answer.text.lastIndexOf(UNFINISHED_WARNING)
  const body = (cut < 0 ? answer.text : answer.text.slice(0, cut)).trim()
  return body === '' ? UNFINISHED_REPLY : `${body}\n\n${UNFINISHED_REPLY}`
}
