/** The output schemas and descriptions of `watch_create`, `watch_list`, and `watch_delete`, and the codes of their refusals. */

import { REPO_STREAMS } from '@deepseek-ai/dsh-github-sensor/streams'
import { errorSchema } from './common.ts'

const ERROR_CODES = [
  'invalid_arguments', 'invalid_id', 'invalid_target', 'invalid_streams', 'invalid_action', 'invalid_workspace', 'invalid_limits',
  'duplicate_id', 'repo_unavailable', 'watch_not_found', 'config_owned', 'internal_error',
] as const

/** Stable error code of a refused call. */
export type WatchErrorCode = typeof ERROR_CODES[number]

/** A refused call. */
export interface WatchError {
  code: WatchErrorCode
  message: string
}

const ERROR_SCHEMA = errorSchema(ERROR_CODES)

const STRING_LIST = { type: 'array', items: { type: 'string' } } as const

const TARGET_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'github_repo' },
        repo: { type: 'string', required: true },
        streams: { type: 'array', required: true, items: { type: 'string', enum: REPO_STREAMS } },
        branch: { type: 'string' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: { kind: { type: 'string', required: true, const: 'github_notifications' } },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'event_filter' },
        sources: { ...STRING_LIST, required: true },
        kinds: { ...STRING_LIST, required: true },
        subjects: { ...STRING_LIST, required: true },
      },
    },
  ],
} as const

const STATUS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    pending_events: { type: 'integer', required: true },
    batches_last_hour: { type: 'integer', required: true },
    next_batch_at: { type: 'string' },
    last_batch: {
      type: 'object',
      additionalProperties: false,
      properties: {
        at: { type: 'string', required: true },
        events: { type: 'integer', required: true },
        status: { type: 'string', required: true, enum: ['dispatched', 'delivered', 'completed', 'failed'] },
        outcome: { type: 'string' },
        silent: { type: 'boolean' },
        error: { type: 'string' },
      },
    },
    polling: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          stream: { type: 'string', required: true },
          polled: { type: 'boolean', required: true },
          baseline: { type: 'boolean', required: true },
          last_poll: {
            type: 'object',
            additionalProperties: false,
            properties: {
              at: { type: 'string', required: true },
              ok: { type: 'boolean', required: true },
              detail: { type: 'string' },
            },
          },
        },
      },
    },
  },
} as const

const VIEW_PROPERTIES = {
  id: { type: 'string', required: true },
  origin: { type: 'string', required: true, enum: ['config', 'agent'] },
  target: { ...TARGET_SCHEMA, required: true },
  action: { type: 'string', required: true, enum: ['notify', 'session'] },
  instructions: { type: 'string' },
  workspace_path: { type: 'string' },
  coalesce_seconds: { type: 'number', required: true },
  max_per_hour: { type: 'integer', required: true },
  created_at: { type: 'string' },
  status: { ...STATUS_SCHEMA, required: true },
} as const

const VIEW_SCHEMA = { type: 'object', additionalProperties: false, properties: VIEW_PROPERTIES } as const

const TOKEN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    configured: { type: 'boolean', required: true },
  },
} as const

/** The output schema of `watch_create`: the created watch, or a refusal. */
export const CREATE_OUTPUT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: { ...VIEW_PROPERTIES, warnings: { ...STRING_LIST, required: true } },
    },
    ERROR_SCHEMA,
  ],
} as const

/** The output schema of `watch_list`: every watch with its status and the GitHub credential state, or a refusal. */
export const LIST_OUTPUT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        watches: { type: 'array', required: true, items: VIEW_SCHEMA },
        credentials: {
          type: 'object',
          required: true,
          additionalProperties: false,
          properties: {
            github_token: { ...TOKEN_SCHEMA, required: true },
            github_notifications_token: { ...TOKEN_SCHEMA, required: true },
            notifications_polling: { type: 'boolean', required: true },
          },
        },
      },
    },
    ERROR_SCHEMA,
  ],
} as const

/** The output schema of `watch_delete`: the removed watch's id, or a refusal. */
export const DELETE_OUTPUT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', required: true },
        deleted: { type: 'boolean', required: true, const: true },
      },
    },
    ERROR_SCHEMA,
  ],
} as const

/** The model-facing description of `watch_create`. */
export const CREATE_DESCRIPTION =
  'Watch an external source and react when something new appears there. '
  + 'Give exactly one target: github_repo (owner/name, with streams releases, tags, and/or commits; default releases) '
  + 'or github_notifications: true (the owner\'s GitHub notification threads). '
  + 'Items that already exist when the watch is created are recorded as a baseline and never reported. '
  + 'New items are deduplicated and batched: a batch collects what arrives within coalesce_seconds of its first item, and at most max_per_hour batches run per hour. '
  + 'action "notify" sends the owner one WeChat message per batch listing the new items. '
  + 'action "session" starts an unattended agent with your instructions plus the batch\'s event data; its final answer is sent to the owner over WeChat, '
  + 'and a final answer of exactly NO_REPLY sends nothing. '
  + 'Watches persist across restarts until watch_delete. For time-based checks use schedule_create instead.'

/** The model-facing description of `watch_list`. */
export const LIST_DESCRIPTION =
  'List every watch, including ones defined in the deployment configuration, with its target, action, and status '
  + '(pending events, recent batches, whether each stream is polled and has its baseline), and whether the GitHub tokens are configured.'

/** The model-facing description of `watch_delete`. */
export const DELETE_DESCRIPTION =
  'Delete a watch created with watch_create: its repository stops being polled and its pending events are dropped. '
  + 'Watches defined in the deployment configuration cannot be deleted.'
