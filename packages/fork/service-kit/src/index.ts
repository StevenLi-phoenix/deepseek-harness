/**
 * Host helpers the fork's long-running services and tools share: tracked background work and an abortable pause, the
 * Sessions a channel opens and hands to the owner relay, a JSON Settings route's body and errors, one HTTP request
 * that may wait many minutes, one model call without a Session, the output of JSON tools, the message of a caught
 * value, and the load-time check of a time zone.
 * Functions and per-caller instances only, with no module state.
 *
 * @module @deepseek-ai/dsh-service-kit
 */

export {
  forgetOldest, joinRelay, openPresetSession, unavailableReason, type PresetSession, type RelayRegistry, type RememberedSessions,
} from './chat-session.ts'
export { errorText } from './error-text.ts'
export { jsonFailure, NO_STORE, readJsonAction, readJsonBody } from './json-route.ts'
export { longFetch, type LongFetchInit } from './long-fetch.ts'
export { callModelOnce, type OneShotAnswer, type OneShotRequest, type OneShotSettings } from './model-call.ts'
export { assertTimeZone } from './time-zone.ts'
export { ERROR_SCHEMA, renderJson, renderWrapped } from './tool-output.ts'
export { BackgroundWork, pause, type WakeSlot } from './work.ts'
