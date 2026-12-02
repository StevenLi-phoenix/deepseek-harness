/**
 * Leaving a page that holds unsaved changes, as Claude in Chrome's navigate
 * handles a "Leave site?" dialog: by default the tab stays and the call fails,
 * so the agent decides first; `force` leaves and discards the changes. A
 * navigation through CDP skips the page's beforeunload handlers, so the
 * session asks the page beforehand.
 *
 * @module @deepseek-ai/dsh-headless-browser/leave
 */

/** A navigation refused because the page would ask before discarding unsaved changes. */
export class LeaveRefusedError extends Error {
  override readonly name = 'LeaveRefusedError'

  constructor() {
    super('the page warns that leaving discards unsaved changes (a "Leave site?" dialog), so the tab stayed;'
      + ' finish or save what it holds, or pass force to leave and discard the changes')
  }
}

/**
 * Whether leaving this document now would make the browser ask "Leave site?": the page has had a user gesture, which
 * the browser requires before it asks, and a beforeunload handler cancels the event or sets a message. The check
 * dispatches a beforeunload event of its own, so the page's handlers run once. Runs inside the page, so it references
 * nothing outside itself.
 * @returns true when leaving would prompt.
 */
export function wouldPromptOnLeave(): boolean {
  // A browser without user activation tracking has none to report, and never asks.
  if (Reflect.get(Object(Reflect.get(navigator, 'userActivation')), 'hasBeenActive') !== true) return false
  let event: Event
  try {
    // A real BeforeUnloadEvent carries the message a handler sets; a browser without one gets a plain cancelable event.
    event = document.createEvent('BeforeUnloadEvent')
    // oxlint-disable-next-line typescript/no-deprecated -- BeforeUnloadEvent has no constructor; initEvent is the only way to type one
    event.initEvent('beforeunload', false, true)
  } catch (error: unknown) {
    void error
    event = new Event('beforeunload', { cancelable: true })
  }
  const proceeded = window.dispatchEvent(event)
  const message: unknown = Reflect.get(event, 'returnValue')
  return !proceeded || (typeof message === 'string' && message !== '')
}
