<!-- 由 scripts/gen-config-catalog.ts 生成——请勿手工编辑。
     运行 `pnpm run gen-config-catalog` 重新生成。 -->

# 插件配置目录

[English](config-catalog.md) | 中文

每个 `config:` 块均可由 `cordis.yml` 条目设置：针对每个可加载的 harness 包，原样列出其 `apply` 函数或服务构造函数接收的配置声明（包括 JSDoc），并附上所有引用类型——包内类型直接粘贴，其他类型则提供链接。粘贴的内容是插件声明的完整配置类型——运行时 schema 有意排除的字段是仅供运行时使用的 seam（其自身的 JSDoc 会如此说明），不能通过 `cordis.yml` 设置。这是以**部署**为轴的参考文档——插件作者所依据的连接方式请参阅各[子系统页面](subsystems/core.zh.md)中的生成 `cordis-surface` 区域，面向模型的工具 schema 请参阅[工具目录](tool-catalog.zh.md)，而 [subsystems/](subsystems/core.zh.md) 则记录了这些声明所引用的类型。

本文件的两种语言版本都由源代码（`scripts/gen-config-catalog.ts`）生成，并通过 `pnpm run verify-config-catalog`（`doc-sync` 的一部分）验证新鲜度——请勿手工编辑。声明块使用 `ts config-catalog` 围栏（doc-typecheck 会跳过它，因为单独引用导入项的声明无法独立编译）。生成器还会将运行时 schemastery schema 与粘贴的声明进行交叉核对——每个经 schema 验证的键（包括嵌套键）都必须能在声明的配置类型中找到——因此，粘贴内容无法隐藏加载器接受的字段。

每个包的条目用三个标识符标注：`inject` 列出插件注入的服务键，其 `cordis.yml` 树还必须加载这些服务的提供者；`refs` 列出声明引用、但未粘贴在此处的类型；`source` 链接到声明配置的源文件。范围限定为 harness 层级（`packages/`）；配置树还可能加载的 vendored cordis 插件（控制台日志记录器等）固定为上游源代码（参见 [vendoring policy](../vendor/README.md)），未收录于此目录。

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-acp -->
<a id="deepseek-aidsh-acp"></a>

## `@deepseek-ai/dsh-acp`

- `inject`: `agents` · `llm` · `sessionPersistence` · `sessions` · `tools`
- `refs`: `Stream` (`@agentclientprotocol/sdk`)
- `source`: [`packages/acp/acp/src/index.ts`](../packages/acp/acp/src/index.ts)

```ts config-catalog
/** Plugin config: the provider/model selection used for each ACP-created agent. */
export interface AcpConfig {
  /** Provider route for created agents. */
  provider?: string
  /** Model name for created agents. */
  model?: string
  /** Maximum summaries returned by one session/list page. */
  sessionListPageSize?: number
  /** Runtime-only transport override; production uses stdio. */
  stream?: Stream
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-acp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-action-cards -->
<a id="deepseek-aidsh-action-cards"></a>

## `@deepseek-ai/dsh-action-cards`

- `inject`: `agents` · `sessionProjections` · `remoteAccess`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/interaction/action-cards/src/index.ts`](../packages/interaction/action-cards/src/index.ts)

```ts config-catalog
/** The user switch for the skills that offer cards. */
export interface Config {
  /**
   * List the skills that kinds register through `skillProvider` in later skill catalogs; Settings → General edits it.
   * Off, those skills can be neither listed nor loaded, while a card block the model still writes becomes a card.
   * Defaults to `true`.
   */
  enabled: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-action-cards -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-default-model -->
<a id="deepseek-aidsh-agent-default-model"></a>

## `@deepseek-ai/dsh-agent-default-model`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/core/agent-default-model/src/index.ts`](../packages/core/agent-default-model/src/index.ts)

```ts config-catalog
/** Default model selection supplied by plugin configuration. */
export interface Config {
  /** Registered provider route. */
  provider: Volatile<string>
  /** Provider-owned model id. */
  model: Volatile<string>
  /** Adapter-owned reasoning effort; omission follows the provider default. */
  reasoningEffort: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-default-model -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-instructions -->
<a id="deepseek-aidsh-agent-instructions"></a>

## `@deepseek-ai/dsh-agent-instructions`

- `inject`: `agents` · `workingDirectory`
- `source`: [`packages/context/agent-instructions/src/config.ts`](../packages/context/agent-instructions/src/config.ts)

```ts config-catalog
/** User-facing workspace instruction loader configuration. */
export interface Config {
  /** Directory entries that identify the project root while walking upward from the current working directory. */
  projectRootMarkers?: string[]
  /**
   * UTF-8 byte cap for each instruction chain (user-global, project) within one
   * rendered baseline or dynamic batch, so a baseline or batch holding both
   * chains is at most twice this size; non-positive or non-finite disables loading.
   */
  maxBytes: number
  /** Maximum UTF-8 bytes read from one instruction file; larger files are ignored. */
  maxSourceBytes?: number
  /**
   * Ordered same-directory project candidates; every existing file loads, with
   * per-directory trimmed-content duplicates collapsed to the earliest candidate.
   */
  instructionFileCandidates?: string[]
  /**
   * Ordered same-directory local-overlay candidates loaded after the base files
   * under the same per-directory trimmed-content dedup; empty disables the overlay.
   */
  localInstructionFileCandidates?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-instructions -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-loop -->
<a id="deepseek-aidsh-agent-loop"></a>

## `@deepseek-ai/dsh-agent-loop`

- `inject`: `agents` · `sessions` · `llm` · `tools` · `systemPrompt` · `sessionProjections` · `sessionData`
- `refs`: `Volatile` (`@deepseek-ai/cosmokit`)
- `source`: [`packages/core/agent-loop/src/index.ts`](../packages/core/agent-loop/src/index.ts)

```ts config-catalog
/** Agent-loop plugin configuration. */
export interface Config {
  /**
   * Maximum parallel-safe calls in flight per agent step. `1` is serial;
   * omission defaults to {@link DEFAULT_MAX_PARALLEL_TOOL_CALLS}.
   */
  maxParallelToolCalls: Volatile<number>
  /**
   * Ignored at startup. Falsy values and empty arrays are silent. Other values produce one warning per load.
   * @deprecated Create and resume Agents through `ctx.agents`.
   */
  agents?: unknown
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-loop -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-preset -->
<a id="deepseek-aidsh-agent-preset"></a>

## `@deepseek-ai/dsh-agent-preset`

- `inject`: `agentPresets`
- `refs`: [`PresetDefinition`](../packages/preset/agent-preset-registry/src/index.ts)
- `source`: [`packages/preset/agent-preset/src/index.ts`](../packages/preset/agent-preset/src/index.ts)

```ts config-catalog
/** Definition submitted to the preset registry. */
export type Config = PresetDefinition
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-preset -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-preset-registry -->
<a id="deepseek-aidsh-agent-preset-registry"></a>

## `@deepseek-ai/dsh-agent-preset-registry`

- `inject`: `loader` · `sessionProjections` · `agents`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/preset/agent-preset-registry/src/preset.ts`](../packages/preset/agent-preset-registry/src/preset.ts)

```ts config-catalog
/** Registry selection policy. */
export interface Config {
  /** Deployment default when the caller omits a preset. Without one, such a caller fails. */
  default?: string
  /** User-selected default; edited through Settings. */
  selectedDefault: Volatile<string | undefined>
  /** Include legacy presets in the new-session choices. */
  legacyEnabled: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-preset-registry -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-team -->
<a id="deepseek-aidsh-agent-team"></a>

## `@deepseek-ai/dsh-agent-team`

- `inject`: `agents` · `sessions` · `sessionPersistence` · `sessionProjections` · `subagents`
- `source`: [`packages/team/agent-team/src/index.ts`](../packages/team/agent-team/src/index.ts)

```ts config-catalog
/** Plain options for direct construction or live settings supplied by Cordis. */
export type TeamServiceConfig = Config | ReturnType<typeof TeamService.Config>

/** Plain Team service options for plugin registration and direct construction. */
export interface Config {
  /** Enable new roots without a saved selection before their first step; defaults to false. Resumes retain saved mode. */
  readonly defaultEnabled?: boolean
  /** Maximum non-deleted tasks retained by one Team. */
  readonly maxTasks?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-team -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-gateway -->
<a id="deepseek-aidsh-api-gateway"></a>

## `@deepseek-ai/dsh-api-gateway`

- `inject`: `typert` · `remoteAccess`
- `source`: [`packages/api/gateway/src/index.ts`](../packages/api/gateway/src/index.ts)

```ts config-catalog
/** Gateway transport configuration. */
export interface Config {
  /** WebSocket Ping interval from 1 through 2,147,483,647 milliseconds. @default 2000 */
  readonly websocketHeartbeatIntervalMs?: number
  /** Buffered uplink frame bytes one logical stream may hold before it fails with `gateway/uplink-overflow`. @default 262144 */
  readonly streamInboxBytes?: number
  /**
   * Encoded downlink bytes one WebSocket connection may have queued and unwritten before every logical stream on it
   * pauses reading its source. Items leave in the order their streams produced them. @default 1048576
   */
  readonly streamOutboxBytes?: number
  /** Per-message compression for the Remote stream WebSocket; `'none'` disables the extension. @default 'deflate' */
  readonly websocketCompression?: 'none' | 'deflate'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-gateway -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-job-controller -->
<a id="deepseek-aidsh-api-job-controller"></a>

## `@deepseek-ai/dsh-api-job-controller`

- `inject`: `jobs` · `typert`
- `source`: [`packages/api/job-controller/src/index.ts`](../packages/api/job-controller/src/index.ts)

```ts config-catalog
/** Job Controller deployment policy. */
export interface Config {
  /** Coalescing window after a registry commit before the next rows or output read, in milliseconds (default 100). */
  readonly observeFlushMs?: number
  /** Soft byte budget per observation output frame (default 65536); one larger chunk ships whole. */
  readonly observeMaxFrameBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-job-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-session-controller -->
<a id="deepseek-aidsh-api-session-controller"></a>

## `@deepseek-ai/dsh-api-session-controller`

- `inject`: `agentDefaultModel` · `agents` · `attachments` · `fileUploads` · `llm` · `remoteAccess` · `sessions` · `sessionProjections` · `sessionQuery` · `typert` · `typertGateway` · `workspaceRegistry`
- `source`: [`packages/api/session-controller/src/index.ts`](../packages/api/session-controller/src/index.ts)

```ts config-catalog
/** Session Controller deployment policy. */
export interface Config {
  /** Moved to the `workspace-files` plugin; a value here fails configuration loading. */
  readonly nativeOpen?: never
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
  /**
   * Minutes after its last event an idle Session this controller loaded is unloaded, so its log leaves memory; the next
   * request resumes it from storage. 0 keeps every loaded Session until the Host stops.
   */
  readonly idleUnloadMinutes?: number
  /** Maximum hits requested per expanded continuation window in `session/searchStream`. Defaults to 100. */
  readonly searchExpandedLimit?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-session-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-settings-controller -->
<a id="deepseek-aidsh-api-settings-controller"></a>

## `@deepseek-ai/dsh-api-settings-controller`

- `source`: [`packages/api/settings-controller/src/index.ts`](../packages/api/settings-controller/src/index.ts)

```ts config-catalog
/** Host integrations replaceable by direct unit tests. */
export interface SettingsControllerInternals {
  /** Host text-editor integration used to open the settings document. */
  readonly openTextFile?: (path: string, signal: AbortSignal) => Promise<void>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-settings-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-terminal-controller -->
<a id="deepseek-aidsh-api-terminal-controller"></a>

## `@deepseek-ai/dsh-api-terminal-controller`

- `inject`: `subprocess` · `sandboxPolicy` · `workingDirectory` · `typert`
- `source`: [`packages/api/terminal-controller/src/index.ts`](../packages/api/terminal-controller/src/index.ts)

```ts config-catalog
/** Deployment limits and an optional shell profile. */
export interface Config {
  /** Explicit shell profile; omission uses the execution environment's default shell. */
  readonly shell?: {
    /** Executable path or PATH name, verified by the subprocess provider. */
    path: string
    /** User-visible profile name. */
    name: string
    /** Arguments passed to the interactive shell. */
    args: string[]
  } | undefined
  /** Executable names or paths checked for the new-terminal shell selector. */
  readonly shellCandidates: string[]
  /** Maximum retained terminals and pending allocations per Session. */
  readonly maxTerminals: number
  /**
   * Maximum running Agent-controlled terminals and pending Agent allocations per Session; `maxTerminals` still bounds
   * every terminal, including exited ones and failed allocations awaiting cleanup.
   */
  readonly maxAgentTerminals: number
  /** Maximum terminal width in columns. */
  readonly maxCols: number
  /** Maximum terminal height in rows. */
  readonly maxRows: number
  /** Screen history rows retained for reconnecting clients. */
  readonly scrollback: number
  /** Maximum queued UTF-8 frame bytes per output follower and in the Client input buffer. */
  readonly maxBufferedBytes: number
  /** Maximum raw UTF-8 bytes per input command and across unacknowledged Client input. */
  readonly maxInputBytes: number
  /** Provider process-termination grace period in milliseconds. */
  readonly disposeGraceMs: number
  /** Continuous confirmed idle time without window holds before reclamation; zero disables reclamation. */
  readonly unattendedTimeoutMs: number
  /** Interval between unattended shell and process observations. */
  readonly activityPollIntervalMs: number
  /** Delay before retrying failed owned terminal cleanup. */
  readonly cleanupRetryMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-terminal-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-controller -->
<a id="deepseek-aidsh-api-workspace-controller"></a>

## `@deepseek-ai/dsh-api-workspace-controller`

- `inject`: `remoteAccess` · `typert` · `workspaceRegistry`
- `source`: [`packages/api/workspace-controller/src/index.ts`](../packages/api/workspace-controller/src/index.ts)

```ts config-catalog
/** Workspace directory policy for the Host account. */
export interface Config {
  /** Override the system Documents directory with a fully qualified path. */
  documentsDirectory?: string
  /**
   * Fully qualified Windows path of the directory that an application update replaces as a whole; only the
   * installed Windows application has one. A request to create a Workspace in it or below it, or to add such a
   * directory to an environment, is refused as `workspace/installation-directory` until the request accepts that
   * location; an already registered Workspace still resolves, and a directory an environment already holds
   * stays. Omitted, no path is refused for this reason.
   */
  installationDirectory?: string
  /** Maximum duration of the operating system's Documents lookup. */
  documentsLookupTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-files -->
<a id="deepseek-aidsh-api-workspace-files"></a>

## `@deepseek-ai/dsh-api-workspace-files`

- `inject`: `fs` · `sandboxPolicy` · `sessions` · `typert`
- `source`: [`packages/api/workspace-files/src/index.ts`](../packages/api/workspace-files/src/index.ts)

```ts config-catalog
/** Desktop-opener override and deployment caps on one page, one listing, or one search. */
export interface Config {
  /** Override platform desktop-opener detection for `desktopFiles`. */
  readonly nativeOpen?: boolean
  /**
   * Inclusive byte cap on one page's text and on one byte window.
   *
   * A page above this fails; it is not shortened, because a silently cut page
   * reads as the whole page. A byte window asking for more is refused the same
   * way. The file itself has no size cap: a caller pages through it.
   */
  readonly maxBytes: number
  /** Inclusive byte cap on a complete-file read or write; larger files are refused, never truncated. */
  readonly maxFileBytes: number
  /** Default and largest page size in lines; a request asking for more is refused. */
  readonly maxLines: number
  /** Cap on returned directory entries; the rest is dropped and reported cut. */
  readonly maxEntries: number
  /** Budgets on one search's matches, listed files, deadline and ripgrep process. */
  readonly search: SearchLimits
}

/** Deployment budgets on one search's results, listed files and process. */
export interface SearchLimits {
  /** Cap on returned matches; additional matches report truncation after the bounded scan. */
  readonly maxResults: number
  /**
   * Cap on files considered from rg output. An extra file in the unsorted listing starts a path-sorted listing;
   * an extra file there terminates rg and reports the search incomplete.
   */
  readonly maxEntries: number
  /** Search process termination grace in milliseconds. */
  readonly graceMs: number
  /** Search deadline in milliseconds; expiry rejects rather than returning partial results. */
  readonly timeoutMs: number
  /** Byte cap on retained search-process stderr diagnostics. */
  readonly stderrMaxBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-files -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-app-cast -->
<a id="deepseek-aidsh-app-cast"></a>

## `@deepseek-ai/dsh-app-cast`

- `inject`: `subprocess` · `agents`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/computer-use/app-cast/src/config.ts`](../packages/computer-use/app-cast/src/config.ts)

```ts config-catalog
/** Deployment-specific capture limits, independent of model screenshot dimensions. */
export interface Config extends AppCastClientConfig {
  /** Maximum captured frames per second while visible. */
  frameRate: number
  /** Delay before applying changed capture dimensions; visibility changes apply immediately. */
  resizeSettleMs: number
  /** Maximum recent windows displayed in a Session. */
  maxWindowsPerSession: number
  /** Smallest width and height, in points, that a window needs to open a preview of its own. */
  minWindowSize: number
  /** Time a preview remains visible after its last operation finishes, in milliseconds. */
  idleTimeoutMs: number
  /** Time visible previews remain open after their Session's turn ends, in milliseconds. */
  turnEndTimeoutMs: number
  /** Deadline for helper readiness, commands and graceful shutdown. */
  helperTimeoutMs: number
  /** Maximum duration of one macOS accessibility message during document lookup. */
  axTimeoutMs: number
  /** Deadline for connecting a producer to its frame-forwarding receiver. */
  connectTimeoutMs: number
}

/** Subscription timing published to the Desktop client. */
export interface AppCastClientConfig {
  /** Delay before reopening an interrupted preview subscription. */
  reconnectDelayMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-app-cast -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-attachment-local -->
<a id="deepseek-aidsh-attachment-local"></a>

## `@deepseek-ai/dsh-attachment-local`

- `source`: [`packages/attachment/attachment-local/src/index.ts`](../packages/attachment/attachment-local/src/index.ts)

```ts config-catalog
/** Local attachment backend configuration. */
export interface Config {
  /** Explicit harness home; omitted follows `DSH_HOME`, then `~/.dsh`. */
  dshHome?: string
  /** Maximum encoded bytes accepted for one submitted image. Default: 50 MiB. */
  maxImageBytes?: number
  /** Maximum image count accepted in one submitted message. Default: 20. */
  maxImagesPerMessage?: number
  /** Maximum aggregate encoded image bytes accepted in one submitted message. Default: 200 MiB. */
  maxMessageImageBytes?: number
  /** Maximum intrinsic width multiplied by height accepted for one submitted image. Default: 64,000,000. */
  maxImagePixels?: number
  /** Maximum intrinsic width and maximum intrinsic height accepted for one submitted image. Default: 65,535px. */
  maxImageDimension?: number
  /** Total-pixel budget of the stored provider-independent normalized image. */
  normalizedImageMaxPixels?: number
  /** Long-edge pixel cap of the stored provider-independent normalized image, applied after the total-pixel budget. */
  normalizedImageMaxDimension?: number
  /**
   * Encoded-byte target of the stored provider-independent normalized image;
   * the smallest quality-ladder output is kept when no quality fits.
   */
  normalizedImageMaxBytes?: number
  /** Maximum simultaneous normalization or request-image transformations in this service instance. */
  imageCompressionConcurrency?: number
  /** Minimum long-edge shrink divisor after a request image exceeds its hard byte limit; must be greater than one. Default: 1.1. */
  requestImageMinShrinkFactor?: number
  /** Fraction of the hard byte limit used to estimate the next request-image size; in (0, 1]. Default: 0.95. */
  requestImageByteHeadroom?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-attachment-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-auxiliary-model -->
<a id="deepseek-aidsh-auxiliary-model"></a>

## `@deepseek-ai/dsh-auxiliary-model`

- `inject`: `llm`
- `refs`: [`LlmCallConfig`](subsystems/llm-streaming.zh.md) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/llm/auxiliary-model/src/index.ts`](../packages/llm/auxiliary-model/src/index.ts)

```ts config-catalog
/** Shared default for all tasks that follow the auxiliary model. */
export interface Config {
  /** Automatic selects the first listed candidate, then the caller's primary model. */
  model: Volatile<Route | 'automatic'>
  /** Preferred level for tasks that inherit the shared model's effort. */
  reasoningEffort: Volatile<string | undefined>
  /** Deployment order for Automatic. Missing entries allow the next candidate. */
  candidates: readonly Route[]
}

type Route = Pick<LlmCallConfig, 'provider' | 'model'>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-auxiliary-model -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-bash-local -->
<a id="deepseek-aidsh-bash-local"></a>

## `@deepseek-ai/dsh-bash-local`

- `inject`: `subprocess`
- `refs`: [`LocalShellConfig`](../packages/shell/shell-local/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/shell/bash-local/src/index.ts`](../packages/shell/bash-local/src/index.ts)

```ts config-catalog
/** Validated plugin configuration with live command budgets. */
export interface Config extends LocalShellConfig {
  /** Linux `oom_score_adj` each command starts with (0 through 1000); 0 keeps the harness's own value. */
  oomScoreAdj: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-bash-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-bash-sandbox -->
<a id="deepseek-aidsh-bash-sandbox"></a>

## `@deepseek-ai/dsh-bash-sandbox`

- `inject`: `subprocess` · `sandbox` · `sandboxPolicy`
- `refs`: [`LocalConfig`](#deepseek-aidsh-bash-local)
- `source`: [`packages/shell/bash-sandbox/src/index.ts`](../packages/shell/bash-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@deepseek-ai/dsh-sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The runner
 * choice is likewise the `ctx.sandbox` provider's config, not this executor's.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-bash-sandbox -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-bili -->
<a id="deepseek-aidsh-bili"></a>

## `@deepseek-ai/dsh-bili`

- `inject`: `std:timer` · `storageDomain` · `credentials` · `sessionController` · `permissionPresets` · `sessionTitle`
- `source`: [`packages/fork/bili/src/index.ts`](../packages/fork/bili/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /**
   * The owner's main account (UID): the only account whose messages the Session answers. The UID
   * set in Settings wins, so a deployment can keep it out of committed files. Unset, nothing is answered.
   */
  ownerMid?: number
  /** bili-svc's id of the agent's account: the `account` of every call. */
  account: string
  /**
   * Credential holding the bili-svc token of scope `manage`. Only the Settings route uses it: the
   * sign-in, session, gate, and brake controls. Unset, Settings stays read-only and names this credential.
   */
  manageTokenEnv: string
  /** IANA time zone of the journal, the main-agent limit, and prompt times. */
  timeZone: string
  /** Messages the account's Session may send the owner's main agent per day (`bili_tell_main_agent`); 0 turns them off. */
  mainAgentPerDay: number
  /** The account's Session. */
  session: SessionConfig
  /** Owner-message check period, in milliseconds; checks cost no model tokens. */
  inboxPollMs: number
  /** The daily share: once a day the account messages the owner first, at a random time in the window. */
  share: ShareConfig
  /** The scouting wakes: read-only turns that grade videos into the pool the daily share picks from. */
  scout: ScoutConfig
}

/** How the account's Session is created. */
export interface SessionConfig {
  /** Absolute directory the Session works in; created before every prompt. */
  workspacePath: string
  /** Agent preset of the Session; the bundle defines `bili` with only the Bilibili tools. */
  agentPreset: string
  /** Permission preset set on a new Session; the `bili` preset mounts no shell or file tools, and nobody approves calls. */
  permissionPreset: string
  /** Session title. */
  title: string
}

/** Configuration of the daily share. */
export interface ShareConfig {
  /** Whether it runs; the owner's switch in Settings wins. */
  enabled: boolean
  /** Start of the window the day's random share time falls in, `HH:MM` in the account's `timeZone`. */
  start: string
  /** End of that window, `HH:MM` in the same zone; later than `start` on the same day. */
  end: string
}

/** Configuration of the scouting wakes. */
export interface ScoutConfig {
  /** Wakes a day; 0 turns scouting off. */
  wakes: number
  /** Start of the window, `HH:MM` in the account's `timeZone`. */
  start: string
  /** End of the window, `HH:MM` (or `24:00`) in the same zone; later than `start`. */
  end: string
  /** Videos a wake must read through subtitles and grade before its turn counts as done. */
  minWatched: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-bili -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cc-admin -->
<a id="deepseek-aidsh-cc-admin"></a>

## `@deepseek-ai/dsh-cc-admin`

- `source`: [`packages/fork/cc-admin/src/index.ts`](../packages/fork/cc-admin/src/index.ts)

```ts config-catalog
/** Settings; every default is the bridge's. */
export interface Config {
  /** Turn the service off: the Settings page then shows the bridge as off. */
  enabled: boolean
  /** Claude Code's session registry for this account; empty means `~/.claude/sessions`. */
  sessionsDir: string
  /** The tmux binary that hosts started sessions: an absolute path, or a name looked up in `commandPath`. */
  tmux: string
  /** The only `PATH` tmux and its sessions get (colon-separated absolute directories). */
  commandPath: string
  /** The launcher that sets HOME and the token file, then execs Claude Code. */
  command: string
  /** Where started sessions work. */
  workDir: string
  /** The model a started session uses. */
  model: string
  /** Most started sessions running at once. */
  maxSessions: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cc-admin -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cc-bridge -->
<a id="deepseek-aidsh-cc-bridge"></a>

## `@deepseek-ai/dsh-cc-bridge`

- `inject`: `tools`
- `source`: [`packages/fork/cc-bridge/src/index.ts`](../packages/fork/cc-bridge/src/index.ts)

```ts config-catalog
/** Bridge settings. */
export interface Config {
  /** Turn the whole bridge off: no tools, no inbox, no inbound messages. */
  enabled: boolean
  /** Directory for the inbox socket (0700). */
  stateDir: string
  /** Claude Code's session registry for this account; empty means `~/.claude/sessions`. */
  sessionsDir: string
  /** The name Claude Code's `ListAgents` shows for the agent. */
  peerName: string
  /** Only the owner's chat Sessions (the main agent) may use the Claude Code tools. */
  mainAgentOnly: boolean
  /** Most Claude Code messages handed to the main agent per rolling hour; the rest are dropped and logged. */
  inboundPerHour: number
  /** `cc_start` and `cc_stop`: sessions the agent starts for itself. */
  spawn: boolean
  /** The tmux binary that hosts started sessions: an absolute path, or a name looked up in `commandPath`. */
  tmux: string
  /**
   * The only `PATH` tmux and the sessions it starts get (colon-separated absolute directories); `tmux` is looked up in it
   * when it is a bare name.
   */
  commandPath: string
  /** The launcher that sets HOME and the token file, then execs Claude Code. */
  command: string
  /** Where started sessions work. */
  workDir: string
  /** The model a started session uses. */
  model: string
  /** Most started sessions running at once. */
  maxSessions: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cc-bridge -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cli-account -->
<a id="deepseek-aidsh-cli-account"></a>

## `@deepseek-ai/dsh-cli-account`

- `inject`: `subprocess` · `systemPrompt`
- `source`: [`packages/connector/cli-account/src/index.ts`](../packages/connector/cli-account/src/index.ts)

```ts config-catalog
/** Settings that apply to every registered CLI. */
export interface Config {
  /** Deadline in milliseconds for a command that does not wait for the user, including executable lookup. */
  commandTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cli-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-connection -->
<a id="deepseek-aidsh-client-connection"></a>

## `@deepseek-ai/dsh-client-connection`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/connection/src/types.ts`](../packages/client/connection/src/types.ts)

```ts config-catalog
/** Browser authentication, request limits, and connection recovery configuration. */
export interface ConnectionConfig {
  /** Browser recovery timing; the browser receives it through its synced Config and reads it once when the plugin activates. */
  recovery?: Volatile<ConnectionRecoveryConfig>
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The fence accepts loopback and the
   * listener's own bind IP independently; other remote authorities require
   * an entry here. A non-canonical or non-bare authority fails plugin load.
   */
  trustedHosts?: string[]
  /** Maximum buffered JSON body for every `/api` request. Default: 300 MiB. */
  maxRequestBodyBytes?: number
}

/** Timing for generation readiness and automatic reconnection, and whether browser network reports pause it. */
export interface ConnectionRecoveryConfig {
  /** First-retry delay cap in ms; actual delay is 50–100% of the cap. Default: 500. */
  backoffBaseMs?: number
  /** Finite growth factor of at least 1 per failed attempt; 1 keeps a fixed cap. Default: 2. */
  backoffFactor?: number
  /** Maximum retry delay cap in ms; retries continue at this cap. Default: 10000. */
  backoffMaxMs?: number
  /**
   * Delay before reporting a slow handshake, without cancelling it. Default: 3000.
   * Omitted when readiness, failure, cancellation, or the hard deadline occurs first.
   */
  generationReadyWarnMs?: number
  /** Deadline in ms for readiness, including physical connection setup. Default: 15000. */
  generationReadyTimeoutMs?: number
  /**
   * Whether browser `offline` reports suspend automatic attempts until the next `online` report, and an initially
   * offline browser waits before the first attempt. Default: true. Disable it for a carrier that answers without the
   * network, such as a page whose Host answers come from the page itself.
   */
  followBrowserNetwork?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-connection -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-hmr -->
<a id="deepseek-aidsh-client-hmr"></a>

## `@deepseek-ai/dsh-client-hmr`

- `inject`: `clientModules`
- `source`: [`packages/client/hmr/src/index.ts`](../packages/client/hmr/src/index.ts)

```ts config-catalog
/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /** Bundle stat-poll interval in milliseconds (default 500, the build-side watcher's polling default). */
  pollIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-hmr -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-product-analytics -->
<a id="deepseek-aidsh-client-product-analytics"></a>

## `@deepseek-ai/dsh-client-product-analytics`

- `inject`: `deepseekAccount` · `productTelemetry`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/product-analytics/src/index.ts`](../packages/client/product-analytics/src/index.ts)

```ts config-catalog
/** Application-owned collection policy; no user settings surface. */
export interface Config {
  /** Live application collection policy for Web and Desktop. */
  enabled: Volatile<boolean>
  /** Running application release, absent when unavailable. */
  appVersion?: string
  /** Maximum execution time per static environment query, in milliseconds. */
  environmentQueryTimeoutMillis: number
  /** Maximum captured bytes per environment query output stream. */
  environmentQueryMaxOutputBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-product-analytics -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-remote-connection -->
<a id="deepseek-aidsh-client-remote-connection"></a>

## `@deepseek-ai/dsh-client-remote-connection`

- `inject`: `connection` · `connection:authentication` · `credentials` · `webServer` · `webApp`
- `refs`: `LogoutMode` (`@deepseek-ai/dsh-device-hub/types`)
- `source`: [`packages/client/remote-connection/src/index.ts`](../packages/client/remote-connection/src/index.ts)

```ts config-catalog
/** Deployment timing and limits for remote browser login. */
export interface Config {
  /** Absolute lifetime in days for Remote browser credentials; default 30. */
  cookieMaxAgeDays: number
  /** Whether Remote revokes the selected device's browser credentials. Defaults to revoke. */
  browserLogout?: LogoutMode
  /** Stable name for this listener's credential bindings when its port changes. */
  logoutRealm?: string
  /** Time allowed for the login's WebSockets to close during logout. */
  logoutCloseTimeoutMs?: number
  /** Invitation lifetime in milliseconds; expiry never renews an existing browser session. */
  ticketLifetimeMs: number
  /** Interval in milliseconds between the settings panel's status reads. */
  pollIntervalMs: number
  /** Limits for anonymous requests and approval delivery. */
  pairing: {
    /** Lifetime in milliseconds, including retries of approved delivery. Default: 300000. */
    requestTtlMs: number
    /** Maximum retained requests, including terminal requests until expiry. Default: 32. */
    maxRequests: number
    /** Minimum interval between anonymous creations across this process. Default: 1000. */
    requestIntervalMs: number
    /** Minimum applicant polling interval and periodic approval-list refresh interval. Default: 2000. */
    pollIntervalMs: number
    /** Complete anonymous HTTP request timeout in milliseconds. Default: 10000. */
    requestTimeoutMs: number
    /** Additional attempts after network, timeout, rate-limit, or server failures. Default: 3. */
    maxRetries: number
    /** Maximum exponential retry delay in milliseconds; at least pollIntervalMs. Default: 10000. */
    retryMaxDelayMs: number
  }
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-remote-connection -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-shortcuts -->
<a id="deepseek-aidsh-client-shortcuts"></a>

## `@deepseek-ai/dsh-client-shortcuts`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/shortcuts/src/index.ts`](../packages/client/shortcuts/src/index.ts)

```ts config-catalog
/** Fixed shortcut sequence timing; the browser receives it through its synced Config. */
export type Config = ShortcutsConfig

/** Fixed shortcut sequence timing; the browser receives it through its synced Config. */
export interface ShortcutsConfig {
  /** Maximum interval between independent Escape presses for stopping a reply, in milliseconds. */
  stopSequenceMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-shortcuts -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-account-notifications -->
<a id="deepseek-aidsh-client-ui-account-notifications"></a>

## `@deepseek-ai/dsh-client-ui-account-notifications`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-account-notifications/src/index.ts`](../packages/client/ui-account-notifications/src/index.ts)

```ts config-catalog
/** Initial polling interval; the browser receives it through its synced Config. */
export type Config = AccountNotificationsConfig

/** Initial polling interval; the browser receives it through its synced Config. */
export interface AccountNotificationsConfig {
  /** Initial query delay in milliseconds, replaced by each successful server response. */
  notificationPollIntervalMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-account-notifications -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-agent-preset -->
<a id="deepseek-aidsh-client-ui-agent-preset"></a>

## `@deepseek-ai/dsh-client-ui-agent-preset`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-agent-preset/src/index.ts`](../packages/client/ui-agent-preset/src/index.ts)

```ts config-catalog
/** Live preferences for the active profile. */
export interface Config {
  /** When unset, opening an imported conversation or using Chat enables the mode. */
  chatEnabled: Volatile<boolean | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-agent-preset -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-context-menu -->
<a id="deepseek-aidsh-client-ui-context-menu"></a>

## `@deepseek-ai/dsh-client-ui-context-menu`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-context-menu/src/index.ts`](../packages/client/ui-context-menu/src/index.ts)

```ts config-catalog
/** Live preparation budget; the browser receives it through its synced Config. */
export type Config = ContextMenuConfig

/** Live preparation budget; the browser receives it through its synced Config. */
export interface ContextMenuConfig {
  /** Maximum time in milliseconds to prepare each contribution before omitting its pending actions. */
  resolutionTimeoutMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-context-menu -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-exec-host -->
<a id="deepseek-aidsh-client-ui-exec-host"></a>

## `@deepseek-ai/dsh-client-ui-exec-host`

- `source`: [`packages/experimental/client-ui-exec-host/src/index.ts`](../packages/experimental/client-ui-exec-host/src/index.ts)

```ts config-catalog
/** Loader configuration of the Host half. */
export interface Config {
  /**
   * Directory that holds the local directory of each workspace of a folder on an execution host, and the record of
   * the host and folder it stands for. The bundle sets it to a directory of the Harness home.
   */
  workspaces: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-exec-host -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-office-frame-forwarding -->
<a id="deepseek-aidsh-client-ui-office-frame-forwarding"></a>

## `@deepseek-ai/dsh-client-ui-office-frame-forwarding`

- `source`: [`packages/experimental/client-ui-office-frame-forwarding/src/config.ts`](../packages/experimental/client-ui-office-frame-forwarding/src/config.ts)

```ts config-catalog
/** Resolved settings passed to the Host service. */
export interface Config {
  /** Render-window margin on each side, as a fraction of the visible viewport, from 0 to 1. */
  overscanViewports: number
  /** Fraction of the overscan margin reserved before reanchoring, from 0 to 1. */
  reanchorHysteresis: number
  /** Milliseconds without a zoom change before requesting a new render window; 0 redraws immediately. */
  zoomSettleMs: number
  /** Consecutive texture-credit timeouts before requesting a visibility reset to reclaim idle surfaces. */
  creditRetryLimit: number
  /**
   * Kit's editor output limit: maximum RGBA bytes in one painted frame and in one page preview, and total bytes
   * retained in the document's page-preview cache. The Client shrinks overscan margins to keep each frame within it,
   * then lowers render DPR when the visible area alone exceeds it.
   */
  maxPagePreviewBytes: number
  /**
   * Native GPU rendering backend: `ganesh` selects Skia Ganesh and `graphite` selects Skia Graphite through WebGPU.
   * Opening fails when the selected GPU backend is unavailable; the view uses its format-specific fallback.
   */
  renderBackend: OfficeRenderBackend
  /** Native slideshow scheduling target in frames per second; delivery may be slower. */
  presentationFrameRate: number
  /** Maximum source document size in bytes. */
  maxDocumentBytes: number
  /** Milliseconds an open document can wait for its first or next renderer lease. */
  orphanRetentionMs: number
  /** Deadline for the initial open and for each native operation after an editor has started. */
  operationTimeoutMs: number
  /**
   * Deadline for an engine to connect to its frame-forwarding channel; shorter than `operationTimeoutMs`, whose expiry
   * ends the engine.
   */
  channelConnectTimeoutMs: number
  /** Renderer deadline for a requested frame and for the first slideshow frame of each viewport, in milliseconds. */
  frameTimeoutMs: number
  /**
   * Channels a document may replace without the user asking within `automaticReconnectWindowMs`, after Desktop lost
   * its frames; 0 leaves every replacement to the user. A frame of the new channel can crash Chromium's GPU process
   * again, and Chromium stops compositing on the GPU after 3 recent crashes, forgiving one every 5 minutes; one
   * replacement per 10 minutes keeps the crashes such replacements cause below that limit.
   */
  automaticReconnects: number
  /** Sliding window of `automaticReconnects`, in milliseconds. */
  automaticReconnectWindowMs: number
}

/** Native GPU drawing backend: Skia Ganesh or Skia Graphite through WebGPU. */
export type OfficeRenderBackend = 'ganesh' | 'graphite'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-office-frame-forwarding -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-plugin-manager -->
<a id="deepseek-aidsh-client-ui-plugin-manager"></a>

## `@deepseek-ai/dsh-client-ui-plugin-manager`

- `source`: [`packages/client/ui-plugin-manager/src/index.ts`](../packages/client/ui-plugin-manager/src/index.ts)

```ts config-catalog
/** Registry-probe deadline and process-local cache policy. */
export interface Config {
  /** Whether the dialog can compare the public npm registries. */
  registryProbeEnabled: boolean
  /** Deadline for the parallel HTTPS probes, including response cleanup. */
  registryProbeTimeoutMs: number
  /** Lifetime of a winning registry or unavailable result. */
  registryProbeCacheTtlMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-plugin-manager -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-account -->
<a id="deepseek-aidsh-client-ui-settings-account"></a>

## `@deepseek-ai/dsh-client-ui-settings-account`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-settings-account/src/config.ts`](../packages/client/ui-settings-account/src/config.ts)

```ts config-catalog
/** Public contact options and live device-local onboarding progress. */
export interface Config extends ContactConfig {
  /** Onboarding progress format version. */
  version: Volatile<1>
  /** Last accepted onboarding page. */
  step: Volatile<OnboardingStep>
  /** Selected work scenario. */
  purpose?: Volatile<OnboardingPurpose | null | undefined>
  /** Selected transcript detail. */
  process?: Volatile<OnboardingProcess | null | undefined>
  /** Completion reason, absent until completion. */
  completion?: Volatile<'completed' | 'skipped' | 'api-key' | null | undefined>
  /** Selected usage detail. */
  usage: Volatile<'compact' | 'detailed'>
  /** Selected developer-tool visibility. */
  developerTools: Volatile<boolean>
}

/** Questionnaire destination shared by Host and Client. */
export interface ContactConfig {
  /** HTTPS questionnaire URL; override for a test form. */
  contactFormUrl: string
  /** Questionnaire source option; empty until Harness is supported by the form. */
  contactSource: string
}

/** Persisted steps; a native top-up page leaves the durable step at credit. */
export type OnboardingStep = 'welcome' | 'credit' | 'purpose' | 'process' | 'done'

/** Work scenarios offered by the desktop introduction. */
export type OnboardingPurpose = 'office' | 'development' | 'both'

/** Work-detail mode applied to Chat when onboarding completes. */
export type OnboardingProcess = 'compact' | 'standard' | 'detailed'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-models -->
<a id="deepseek-aidsh-client-ui-settings-models"></a>

## `@deepseek-ai/dsh-client-ui-settings-models`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-settings-models/src/index.ts`](../packages/client/ui-settings-models/src/index.ts)

```ts config-catalog
/** Credential-onboarding choice synced to the browser. */
export type Config = ModelsConfig

/** Credential-onboarding choice; the browser receives it through its synced Config. */
export interface ModelsConfig {
  /** Offer the browser API-key step automatically when no native shell owns credential onboarding. */
  credentialOnboarding: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-models -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-sidebar-documentpreview -->
<a id="deepseek-aidsh-client-ui-sidebar-documentpreview"></a>

## `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-sidebar-documentpreview/src/index.ts`](../packages/client/ui-sidebar-documentpreview/src/index.ts)

```ts config-catalog
/** Preview limits synced to the browser. */
export type Config = DocumentPreviewConfig

/** Preview limits; the browser receives each object through its synced Config and reads it once when the plugin activates. */
export interface DocumentPreviewConfig {
  /** Transient Office conversion reuse within one Client connection. */
  office: Volatile<OfficeLimits>
  /** Browser spreadsheet parser limits. */
  excel: Volatile<ExcelLimits>
  /** Legacy profile field, accepted for compatibility. Code always opens in the CodeMirror viewer. */
  newFilePreview: Volatile<boolean>
}

/** Retained PDF limits; pending conversions share cancellation by reader lifetime. */
export interface OfficeLimits {
  /** Maximum retained completed PDFs. */
  maxCachedEntries: number
  /** Maximum retained PDF bytes, counted by each Blob's size. */
  maxCachedBytes: number
  /** Maximum unsettled Host conversion RPCs, including cancellation teardown. */
  maxPending: number
  /** Maximum readers including source and renderer metadata lookups. */
  maxReaders: number
  /** Milliseconds for the authorization and version checks of one remote execution-host file, before conversion. */
  remoteReadTimeoutMs: number
}

/** Browser spreadsheet parser and dense cell allocation limits. */
export interface ExcelLimits {
  /** Maximum source file bytes. */
  maxBytes: number
  /** Maximum combined rectangular cell area across worksheets. */
  maxCells: number
  /** Maximum parser Worker lifetime in milliseconds. */
  timeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-sidebar-documentpreview -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-theme -->
<a id="deepseek-aidsh-client-ui-theme"></a>

## `@deepseek-ai/dsh-client-ui-theme`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-theme/src/index.ts`](../packages/client/ui-theme/src/index.ts)

```ts config-catalog
/** Runtime preferences projected to the browser. */
export interface Config {
  /** Browser palette preference. */
  preference: Volatile<ThemePreference>
  /** Browser font size in pixels. */
  fontSize: Volatile<number>
  /** Code-block font size in pixels. */
  codeFontSize: Volatile<number>
  /** Sidebar terminal font size in pixels. */
  terminalFontSize: Volatile<number>
  /** Interface and body text font list; `''` keeps the built-in stack. */
  textFontFamily: Volatile<string>
  /** Code font list; `''` keeps the built-in stack. */
  codeFontFamily: Volatile<string>
  /** Sidebar terminal font list; `''` keeps the built-in stack. */
  terminalFontFamily: Volatile<string>
}

/** Theme preference persisted by the product Appearance row. */
export type ThemePreference = typeof THEME_PREFERENCES[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-theme -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-trajectory -->
<a id="deepseek-aidsh-client-ui-trajectory"></a>

## `@deepseek-ai/dsh-client-ui-trajectory`

- `inject`: `sessions` · `typert`
- `source`: [`packages/client/ui-trajectory/src/index.ts`](../packages/client/ui-trajectory/src/index.ts)

```ts config-catalog
/** Count limit for each live Session's transient tool results. */
export interface Config {
  /** Maximum retained results per Session, including values awaiting a result event. */
  maxResultsPerSession: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-trajectory -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-compaction-basic -->
<a id="deepseek-aidsh-compaction-basic"></a>

## `@deepseek-ai/dsh-compaction-basic`

- `inject`: `llm` · `tokenMeter` · `sessions` · `sessionProjections`
- `source`: [`packages/compaction/compaction-basic/src/types.ts`](../packages/compaction/compaction-basic/src/types.ts)

```ts config-catalog
/** Basic compaction configuration with an optional exact-target policy table. */
export interface BasicCompactionConfig extends CompactionPolicyConfig {
  /** Exact provider/model overrides; duplicate targets fail plugin load. */
  modelPolicies?: ModelCompactPolicyConfig[]
  /** Enable automatic step-boundary pressure and overflow-recovery listeners. Defaults to `true`. */
  auto?: boolean
}

/** Policy fields shared by the default policy and exact model overrides. */
export interface CompactionPolicyConfig {
  /** Window fraction for pressure; capped at context window minus `headroomTokens`. Defaults to `0.9`. */
  thresholdRatio?: number
  /** Tokens of the context window the pressure trigger keeps free. Non-negative integer; defaults to `32768`. */
  headroomTokens?: number
  /**
   * `true` keeps the newest messages after the checkpoint; `false` records the newest messages and tool calls in
   * the checkpoint as text. Defaults to `false`.
   */
  retainTail?: boolean
  /** With `retainTail`: recent context retained as a fraction of context window minus reserved output tokens. Defaults to `0.16`. */
  retainRatio?: number
  /** With `retainTail`: absolute recent-context budget; mutually exclusive with `retainRatio`. */
  retainTokens?: number
  /**
   * Without `retainTail`: window fraction capping the quoted dialogue; the smaller of this and `quoteTokens` applies.
   * Defaults to `0.16`.
   */
  quoteRatio?: number
  /** Without `retainTail`: absolute cap on that dialogue. Non-negative integer; `0` omits the dialogue. Defaults to `32768`. */
  quoteTokens?: number
  /** Without `retainTail`: `true` places the quoted dialogue before the summary instead of after it. Defaults to `false`. */
  quoteBeforeSummary?: boolean
  /**
   * Without `retainTail`: `true` records a tool call whose result is an error, with that result as `[Tool error]`;
   * `false` leaves the call and its result out. Defaults to `false`.
   */
  includeFailedToolCalls?: boolean
  /** Summary provider; set together with `summarizationModel`, or inherit the conversation target. */
  summarizationProvider?: string
  /** Summary model; set together with `summarizationProvider`, or inherit the conversation target. */
  summarizationModel?: string
  /**
   * Provider generation cap for summarization. Defaults to a configured `headroomTokens`,
   * otherwise `65536`; an explicit cap must be positive.
   */
  maxTokens?: number
  /**
   * Smallest output cap a summary request is sent with; an input that leaves less in the summary model's context
   * window is made smaller first. Defaults to `16384`, or `maxTokens` when lower; an explicit value must be positive
   * and at most `maxTokens`. Unless a summarization model is configured, a routed model whose pressure trigger
   * leaves less is a configuration error: steps after its first request warn once and skip automatic compaction,
   * and a model switch to it is rejected.
   */
  minSummaryTokens?: number
  /** Most times one compaction drops its oldest messages from a summary request that did not fit; `0` never drops. Defaults to `3`. */
  maxSummaryOmissions?: number
  /**
   * Budgets for cutting long tool arguments and results in the recent messages a checkpoint records, and long tool
   * results in a summary request that did not fit. Missing budgets inherit the default policy, then `2048`,
   * `1536`, and `448`.
   */
  summaryToolResultLimits?: Partial<ToolResultLimits>
  /**
   * Consecutive failed step-boundary compactions on one routed model before steps stop requesting summaries; one
   * failure because the summary request does not fit the context window stops them at once. A committed compaction
   * or a model change resumes them. Positive integer; defaults to `3`.
   */
  maxPressureFailures?: number
  /** Maximum retries after canonical context overflow; `0` disables recovery. Defaults to `1`. */
  maxOverflowRetries?: number
}

/** Exact provider/model override merged over the default compaction policy. */
export interface ModelCompactPolicyConfig extends CompactionPolicyConfig {
  /** Registered provider route to match. */
  provider: string
  /** Exact routed model id to match within `provider`. */
  model: string
}

/** Character budgets for one tool argument string or result, counted in Unicode code points. */
export interface ToolResultLimits {
  /** Text length above which the middle of a result is cut. Positive integer. */
  readonly thresholdChars: number
  /** Leading characters kept. Non-negative integer. */
  readonly headChars: number
  /** Trailing characters kept. Non-negative integer; head, the cut marker, and tail must fit `thresholdChars`. */
  readonly tailChars: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-compaction-basic -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-compaction-tool-result-pruner -->
<a id="deepseek-aidsh-compaction-tool-result-pruner"></a>

## `@deepseek-ai/dsh-compaction-tool-result-pruner`

- `inject`: `tokenMeter`
- `source`: [`packages/compaction/compaction-tool-result-pruner/src/types.ts`](../packages/compaction/compaction-tool-result-pruner/src/types.ts)

```ts config-catalog
/** Character-budget policy for deterministic tool-result pruning. */
export interface ToolResultPruneConfig {
  /** Prune when total text exceeds this many Unicode code points. Defaults to `8192`. */
  thresholdChars?: number
  /** Maximum leading Unicode code points retained. Defaults to `4096`. */
  headChars?: number
  /** Maximum trailing Unicode code points retained. Defaults to `1024`. */
  tailChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-compaction-tool-result-pruner -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-content-guard -->
<a id="deepseek-aidsh-content-guard"></a>

## `@deepseek-ai/dsh-content-guard`

- `source`: [`packages/fork/content-guard/src/index.ts`](../packages/fork/content-guard/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** Which layers run. The model layer ignores `false` for audience `public`. */
  layers: {
    /** Phone, email, ID, card, long-number, mention, address, and link patterns. */
    patterns: boolean
    /** The canary file and `extraCanaries`. */
    canary: boolean
    /** Overlap with the owner's memory entries. */
    memory: boolean
    /** The model's judgement; always runs for audience `public`. */
    llm: boolean
  }
  /** Refuse any link, not only one that carries a token or an account id. */
  blockLinks: boolean
  /** Absolute path of the canary file, one string per line (`#` comments); defaults to `<DSH_HOME>/content-guard/canaries.txt`. */
  canaryFile?: string
  /** Canary strings from the configuration, on top of the file: honeypot tokens. */
  extraCanaries: string[]
  /** Absolute path of owner-memory's memory file; defaults to `<DSH_HOME>/owner-memory/memory.jsonl`. */
  memoryFile?: string
  /** Provider of the model layer's route; set together with `model`. Unset uses the profile's default model. */
  provider?: string
  /** Model id of the model layer's route; set together with `provider`. */
  model?: string
  /** Deadline of one model call, in milliseconds. */
  timeoutMs: number
  /** Output cap of one model call, in tokens. */
  maxOutputTokens: number
  /** Longest text checked, in characters; a longer one is refused. */
  maxChars: number
  /** Hours a model verdict is reused for the same text, purpose, and audience. */
  cacheHours: number
  /** Directory of `canaries.txt` and `raw/`; defaults to `<DSH_HOME>/content-guard`. */
  dir?: string
  /** Days the model's raw responses are kept. */
  rawRetentionDays: number
  /** Screening of web page text before an agent reads it, and checks of text an agent writes against what it removed. */
  screen: {
    /** Provider of the screening route; set together with `model`. Unset uses the review route. */
    provider?: string
    /** Model id of the screening route; set together with `provider`. */
    model?: string
    /** Reasoning effort of a screening call, when the route's model offers it. */
    reasoningEffort: string
    /** Deadline of one screening call, in milliseconds. */
    timeoutMs: number
    /** Output cap of one screening call, in tokens. */
    maxOutputTokens: number
    /** Longest page text screened, or written text checked, in characters; a longer one is refused. */
    maxChars: number
    /** Hours a sentence screening removed is kept for checks of written text. */
    writeWindowHours: number
    /** Most removed sentences kept for checks of written text; the oldest go first. */
    writeMaxSentences: number
  }
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-content-guard -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cordis-host-runner -->
<a id="deepseek-aidsh-cordis-host-runner"></a>

## `@deepseek-ai/dsh-cordis-host-runner`

- `inject`: `tools`
- `source`: [`packages/extensions/cordis-host-runner/src/index.ts`](../packages/extensions/cordis-host-runner/src/index.ts)

```ts config-catalog
/** Runner configuration. */
export interface Config {
  /** Maximum synchronous VM evaluation time in milliseconds. */
  vmTimeoutMs?: number
  /** Maximum wait for a valid Client inspect response in milliseconds. */
  clientInspectTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cordis-host-runner -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-courses -->
<a id="deepseek-aidsh-courses"></a>

## `@deepseek-ai/dsh-courses`

- `inject`: `storageDomain` · `credentials`
- `source`: [`packages/fork/courses/src/index.ts`](../packages/fork/courses/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** Send deadline and sync reminders; off keeps the client and the tools working and stops the poller. */
  enabled: boolean
  /** Courses API base, without a trailing slash. */
  baseUrl: string
  /** Name of the PAT (audience `courses`) in the credential store or `$DSH_HOME/.env`. */
  tokenEnv: string
  /** `X-Courses-Agent` value: how the service's history names writes from DSH. */
  agentName: string
  /** IANA zone deadlines are shown and quiet hours are read in. */
  timeZone: string
  /** Minutes between polls. */
  pollMinutes: number
  /** Seconds after start before the first poll. */
  firstPollSeconds: number
  /** Timeout of one call to the service, in milliseconds. */
  requestTimeoutMs: number
  /** Days ahead the poll reads; must cover the largest checkpoint. */
  lookaheadDays: number
  /** Hours before an on-time deadline at which the owner is reminded. */
  beforeHours: number[]
  /** Hours before the end of a late window at which the owner is reminded (the first notice of a missed deadline comes at once). */
  lateBeforeHours: number[]
  /** A reminder whose deadline is this many hours away goes out during quiet hours and while the owner sleeps; 0 never. */
  urgentWithinHours: number
  /** When reminders wait; the next poll after them sends what is still due. */
  quietHours: {
    /** Wait while `ctx.presence` says the owner sleeps (Settings → 勿扰). */
    followPresence: boolean
    /** Also wait in the daily window below. */
    enabled: boolean
    /** Window start, `HH:MM`. */
    start: string
    /** Window end, `HH:MM`; earlier than `start` wraps midnight. */
    end: string
  }
  /** Telling the owner that the course sync collectors are broken. */
  sync: {
    /** Send the alert and the recovery at all. */
    alert: boolean
    /** `report.coverage.health.status` values that count as broken. */
    statuses: string[]
    /** Hours since the last sync before the first alert and the stale line in reminders. */
    staleHours: number
    /** Hours between alerts while it stays broken. */
    repeatHours: number
  }
  /** Consecutive failed polls before the owner is told that reminders are paused. */
  outageAlertAfter: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-courses -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-credentials-local -->
<a id="deepseek-aidsh-credentials-local"></a>

## `@deepseek-ai/dsh-credentials-local`

- `source`: [`packages/credentials/credentials-local/src/index.ts`](../packages/credentials/credentials-local/src/index.ts)

```ts config-catalog
/** Plugin config: file location and hot-reload behavior. */
export interface Config {
  /** Credentials document path; defaults to `.credentials.yaml` under the harness home. */
  path?: string
  /** Harness home used when `path` is omitted; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
  /** Watch the document and hot-publish external edits; defaults to true. */
  watch?: boolean
  /** Watcher write-settle window in milliseconds; defaults to 100. */
  debounceMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-credentials-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cua -->
<a id="deepseek-aidsh-cua"></a>

## `@deepseek-ai/dsh-cua`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/computer-use/cua/src/index.ts`](../packages/computer-use/cua/src/index.ts)

```ts config-catalog
/** Settings owned by the ui-cua profile entry. */
export interface Config {
  /** Load the native provider and window previews for this profile. */
  enabled: Volatile<boolean>
  /** Hide and reject explicit requests for the system mouse or keyboard. */
  blockSystemInput: Volatile<boolean>
  /** Stop the window previews that other plugins display for CUA operations. */
  blockPreview: Volatile<boolean>
  /** Switch the border and pointer animations that other plugins display for CUA operations to static reduced motion. */
  blockAnimations: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cua -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cua-animations -->
<a id="deepseek-aidsh-cua-animations"></a>

## `@deepseek-ai/dsh-cua-animations`

- `inject`: `subprocess`
- `source`: [`packages/computer-use/cua-animations/src/index.ts`](../packages/computer-use/cua-animations/src/index.ts)

```ts config-catalog
/** Animation limits. */
export interface Config {
  /**
   * Longest time in milliseconds that one pointer animation holds back the input of its operation, and the time an
   * animator has to exit after the plugin stops it.
   */
  timeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cua-animations -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cua-macos -->
<a id="deepseek-aidsh-cua-macos"></a>

## `@deepseek-ai/dsh-cua-macos`

- `inject`: `computerUse` · `tools` · `systemPrompt` · `subprocess` · `agents`
- `refs`: [`CuaConfig`](../packages/computer-use/cua/src/index.ts)
- `source`: [`packages/computer-use/cua-macos/src/index.ts`](../packages/computer-use/cua-macos/src/index.ts)

```ts config-catalog
/** Helper selection, operation bounds, and profile-local application grants. */
export interface Config extends CuaConfig {
  /** Window watch lifetime in milliseconds after each use. The literal "off" disables watches for this connection. */
  recentActivityWindowMs: number | 'off'
  /** Desktop input checked before dispatching each foreground action. */
  inputGap: {
    /** Before showing an application or window. */
    show: InputGap
    /** Before bringing an application to the foreground. */
    activate: InputGap
    /** Before dispatching system keyboard or pointer input. */
    useSystemInput: InputGap
  }
  /** Interval in milliseconds between permission and position checks while the native guide is open. */
  permissionPollIntervalMs: number
  /** Retained for existing profiles. Only the build environment selects the signing identity. */
  sourceSigning: SourceSigning
}

interface InputGap {
  /** Required idle time and recheck interval, in milliseconds. */
  quietForMs: number
  /** Maximum time to wait before dispatch, in milliseconds. */
  maxWaitMs: number
  /** Input events that restart the idle interval. */
  events: 'keyboard' | 'all'
}

/** Legacy signing selection accepted in profiles but ignored by the provider. */
export type SourceSigning = 'ad-hoc' | {
  /** Existing codesign certificate name or SHA-1 fingerprint, without a leading dash or whitespace. */
  identity: string
  /** Absolute keychain path. */
  keychain: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cua-macos -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cua-mcp -->
<a id="deepseek-aidsh-cua-mcp"></a>

## `@deepseek-ai/dsh-cua-mcp`

- `inject`: `cmdlineArgs` · `appReady` · `appExit` · `profileContext` · `agents` · `agentPresets` · `tools` · `systemPrompt` · `attachments`
- `source`: [`packages/computer-use/cua-mcp/src/index.ts`](../packages/computer-use/cua-mcp/src/index.ts)

```ts config-catalog
/** Connection policy configurable from the profile patch. */
export interface Config {
  /**
   * `elicit` forwards requests for application access and system mouse or keyboard control to the MCP client.
   * `allow` approves both kinds of requests automatically for this connection.
   */
  consent: ConsentMode
  /**
   * Absolute directory the connection's Agent works in: its programs start there, and it is their
   * `workspace-write` root. Startup creates it when missing; a relative path or a directory that cannot be
   * created is reported on stderr and ends the process with exit code 1.
   */
  workspace: string
}

/** Who approves access to applications and the system mouse and keyboard for this connection. */
export type ConsentMode = 'allow' | 'elicit'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cua-mcp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cua-windows -->
<a id="deepseek-aidsh-cua-windows"></a>

## `@deepseek-ai/dsh-cua-windows`

- `inject`: `computerUse` · `tools` · `systemPrompt` · `subprocess` · `agents`
- `refs`: [`CuaConfig`](../packages/computer-use/cua/src/index.ts)
- `source`: [`packages/computer-use/cua-windows/src/index.ts`](../packages/computer-use/cua-windows/src/index.ts)

```ts config-catalog
/** Windows native waiting policy, alongside shared CUA resource limits. */
export interface Config extends CuaConfig {
  /** Per-action quiet interval, wait budget and input events checked before desktop dispatch. */
  inputGap: ReturnType<typeof InputGapConfig>
  /** Window watch duration after a successful read or dispatch, in milliseconds. 'off' retains pre-dispatch input protection. */
  recentActivityWindowMs: number | 'off'
  /** Windows PowerShell executable used to query WSL interoperation and the Windows architecture. */
  windowsPowerShellPath: string
  /** Milliseconds between application-readiness and clipboard-release observations. */
  pollIntervalMs: number
  /** Maximum distinct UIA notifications per diff read. The Windows helper defaults to 50. */
  maxDiffNotifications?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cua-windows -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-deepseek-account -->
<a id="deepseek-aidsh-deepseek-account"></a>

## `@deepseek-ai/dsh-deepseek-account`

- `inject`: `credentials` · `authorization`
- `source`: [`packages/account/deepseek-account/src/index.ts`](../packages/account/deepseek-account/src/index.ts)

```ts config-catalog
/** Deployment-specific platform and request deadlines. */
export interface Config {
  /** Platform origin serving auth-api and browser pages. */
  platformOrigin?: string
  /** Harness API origin: the `harness` domain that `authorize()` serves. */
  harnessOrigin?: string
  /** Native desktop identity for account and embedded Platform requests; null identifies the client as web. */
  desktopPlatform?: 'darwin' | 'win32' | 'linux' | null
  /** Optional frontend deployment selector for embedded Usage and Top-up pages. */
  embeddedPageDist?: string
  /** Exact HTTP(S) origin allowed to receive account tokens for inference and files. */
  inferenceOrigin?: string
  /** Allow HTTP only on loopback for the development Mock. */
  allowLoopbackHttp?: boolean
  /** Map authorization and completion pages to platformOrigin for private development proxies. */
  rewriteBrowserOrigin?: boolean
  /** Host-only headers for Platform and Harness APIs; account authorization cannot be overridden. */
  requestHeaders?: Record<string, string>
  /** Overrides for profile, balance, Harness API and embedded Platform requests;
   * Cookie pairs merge by name. Logout retains requestHeaders.
   */
  accountRequestHeaders?: Record<string, string>
  /** Deadline for each platform HTTP request. */
  requestTimeoutMs?: number
  /** Deadline for recharge-wallet queries; timeout returns a failed balance outcome. */
  balanceTimeoutMs?: number
  /** Additional logout attempts after the first request fails, at most five. */
  logoutMaxRetries?: number
  /** Delay before the first logout retry; each later delay doubles. */
  logoutRetryDelayMs?: number
  /** Upper bound for the entire local attempt, even if the server advertises a longer TTL. */
  attemptTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-deepseek-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-deepseek-account-notifications -->
<a id="deepseek-aidsh-deepseek-account-notifications"></a>

## `@deepseek-ai/dsh-deepseek-account-notifications`

- `inject`: `deepseekAccount`
- `source`: [`packages/account/deepseek-account-notifications/src/index.ts`](../packages/account/deepseek-account-notifications/src/index.ts)

```ts config-catalog
/** Deadline of the notification requests. */
export interface Config {
  /** Deadline of each notification request, in milliseconds. */
  requestTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-deepseek-account-notifications -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-deepseek-chat-import -->
<a id="deepseek-aidsh-deepseek-chat-import"></a>

## `@deepseek-ai/dsh-deepseek-chat-import`

- `inject`: `typert` · `connection` · `agents` · `sessionData` · `sessionPersistence` · `workspaceRegistry`
- `source`: [`packages/account/deepseek-chat-import/src/index.ts`](../packages/account/deepseek-chat-import/src/index.ts)

```ts config-catalog
/** Deployment limits of the importer. */
export interface Config {
  /** Most Sessions one import writes, choosing the conversations the export index lists as most recently updated. */
  maxSessions: number
  /** Largest export archive, in bytes, one upload or account download may carry. */
  maxUploadBytes: number
  /**
   * Directory an archive is staged in while it is imported; it needs free space for one archive of `maxUploadBytes`.
   * The staged file has no name, and its bytes are freed when the import ends or the Host process exits.
   */
  stagingDirectory: string
  /** Largest declared uncompressed size, in bytes, of one archive entry; larger entries are not decompressed. */
  maxEntryBytes: number
  /** Largest UTF-8 size, in bytes, of an imported title, matching the session-title service's limit of the composition. */
  maxTitleBytes: number
  /** Account import: wait, in milliseconds, between two reads of the server's export task. */
  exportPollIntervalMs: number
  /** Account import: longest wait, in milliseconds, for the server to finish the export; the server-side export continues after it. */
  exportWaitTimeoutMs: number
  /** Account import: deadline, in milliseconds, of each request that asks for an export or reads its task. */
  exportRequestTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-deepseek-chat-import -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-device-hub -->
<a id="deepseek-aidsh-device-hub"></a>

## `@deepseek-ai/dsh-device-hub`

- `inject`: `connection`
- `source`: [`packages/host/device-hub/src/index.ts`](../packages/host/device-hub/src/index.ts)

```ts config-catalog
/** Deployment limits for the Host's device directory. */
export interface Config {
  /** Mount the built-in browser profile recognition provider. Defaults to true. */
  browserProfileRecognition?: boolean
  /** Maximum number of device rows without a Peer binding, including pending requests. */
  maxDevices: number
  /** Delay between directory reads and between presence attempts while the Hub is reloading. */
  pollIntervalMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-device-hub -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-dingtalk -->
<a id="deepseek-aidsh-dingtalk"></a>

## `@deepseek-ai/dsh-dingtalk`

- `inject`: `cliAccounts` · `skills`
- `source`: [`packages/connector/dingtalk/src/index.ts`](../packages/connector/dingtalk/src/index.ts)

```ts config-catalog
/** Where dws and its skills come from, and how long one download may take. */
export interface Config {
  /** Absolute directory holding the `dws` executable; when set, dws is not downloaded. */
  binDir?: string
  /** Directory holding the upstream skills laid out as `multi/` in the release's `dws-skills.zip`; when set, they are not downloaded. */
  skillsDir?: string
  /** Release download prefixes tried in order for what `binDir` and `skillsDir` do not provide; each serves `v<version>/<asset name>`. */
  releaseUrls: string[]
  /** How long one prefix may take to deliver an asset before the next one is tried. */
  releaseTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-dingtalk -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-event-bus -->
<a id="deepseek-aidsh-event-bus"></a>

## `@deepseek-ai/dsh-event-bus`

- `inject`: `std:timer` · `storageDomain`
- `source`: [`packages/fork/event-bus/src/index.ts`](../packages/fork/event-bus/src/index.ts)

```ts config-catalog
/** Bus configuration. */
export interface Config {
  /** Routing rules owned by the configuration; `subscribe()` adds more at run time. */
  subscriptions: Subscription[]
  /** Loop suppression for events the agent itself caused. */
  suppress: SuppressConfig
  /** Settled events kept for dedupe and inspection; the oldest are pruned first. */
  retainEvents: number
  /** Batches kept for rate limiting and inspection; the oldest are pruned first. */
  retainBatches: number
  /** Changes of the notification flow kept for `flow_read` and the message flow page; the oldest are pruned first. */
  flowChangesKept: number
  /** Maximum stored characters of each event's untrusted text. */
  maxTextChars: number
  /** Send the final assistant text of each bus-started Session to the notifier. */
  notifySessionResult: boolean
  /**
   * Send the final assistant text of each unattended Host-schedule reminder turn, and of each
   * turn a tool-monitor notice wakes, to the notifier.
   */
  reportScheduledTurns: boolean
  /** Events listed in one notify message before the remainder is counted. */
  maxNoteEvents: number
  /** Web UI link attached to Session result messages. */
  webUrl?: string
  /**
   * Archive chat Sessions nobody touched for `inactiveDays` (archive only, never delete). A plain object without this
   * block keeps it off; the schema fills in the defaults.
   */
  autoArchive?: AutoArchiveConfig
}

/** One routing rule, from the bus configuration or created at run time through `EventBus.subscribe()`. */
export interface Subscription {
  /** Stable id; also the webhook delivery source and the notification label. */
  id: string
  /** Source globs; empty matches every source. */
  sources: string[]
  /** Kind globs; empty matches every kind. */
  kinds: string[]
  /** Subject globs; empty matches every subject. */
  subjects: string[]
  /** `notify` sends a message; `session` starts an agent Session. */
  action: 'notify' | 'session'
  /** Window after the first pending event during which later events join the same batch. */
  coalesceMs: number
  /** Maximum batches per rolling hour; later batches wait for the window to free up. */
  maxPerHour: number
  /** Required when `action` is `session`. */
  session?: SessionAction
}

/** Loop suppression: events the agent itself caused must not trigger it again. */
export interface SuppressConfig {
  /** Origin identities of the agent (e.g. its GitHub login), compared case-insensitively. */
  actors: string[]
  /** Substrings the agent writes into its own output (e.g. a commit trailer). */
  markers: string[]
}

/** Auto-archive configuration (the `autoArchive` block of the bus configuration). */
export interface AutoArchiveConfig {
  /** Run the sweep. */
  enabled: boolean
  /** Archive Sessions whose last message is older than this many days. */
  inactiveDays: number
  /** Select and log, but archive nothing. */
  dryRun: boolean
  /** Most Sessions archived by one sweep; the rest wait for the next. */
  maxPerSweep: number
  /** Minutes after startup before the first sweep. */
  firstSweepMinutes: number
  /** Hours between sweeps. */
  sweepHours: number
}

/** How a `session` subscription turns one batch into a new agent Session. */
export interface SessionAction {
  /** Absolute Workspace directory the Session runs in. */
  workspacePath: string
  /** Agent preset id, e.g. `standard` or a deployment-defined `unattended`. */
  agentPreset: string
  /** Permission preset id, e.g. `danger-full-access` for unattended runs. */
  permissionPreset: string
  /** Trusted task text placed before the untrusted event data. */
  instructions: string
  /** Session title prefix; defaults to the subscription id. */
  titlePrefix?: string
  /** Maximum events embedded in the prompt; the rest are counted. */
  maxPromptEvents: number
  /** Maximum characters of each event's untrusted text in the prompt. */
  maxTextChars: number
  /**
   * The source is an authenticated owner channel (for example event-ingest's `operator`
   * token): the prompt presents each event's `text` as the owner's request instead of
   * untrusted data. Only set it on subscriptions whose sources no outsider can publish to.
   */
  trustedText?: boolean
  /** Keep the Session's answer in the Session: the outcome is recorded and no result note goes to the notifier. */
  quietResult?: boolean
  /** Where the Session's answer goes; overrides `quietResult`. Omitted: `quietResult` decides, otherwise the notifier. */
  result?: RouteResult
  /**
   * A model route for this subscription's Sessions instead of the profile's default, as
   * `{ provider, model }` (the provider is a registered `llm-pi-ai` route). Configuration rows only;
   * the Session then runs without the default's reasoning effort. Omitted, or both fields empty:
   * the default applies.
   */
  model?: {
    /** Registered `llm-pi-ai` route name. */
    provider: string
    /** Provider-owned model id. */
    model: string
  }
  /**
   * One Session for the whole subscription instead of one per batch. Configuration rows only;
   * omitted, or `enabled: false`, starts a new Session per batch.
   */
  persistent?: PersistentSessionAction
  /**
   * Web UI project title for `workspacePath`: before a Session starts there, the bus creates the directory and
   * registers it as a project with this title unless one exists. Omitted: the directory must exist.
   */
  project?: string
}

/**
 * Where a `session` route's answer goes: `notify` a message for the owner, `urgent` the same past the do-not-disturb hold, `main` the
 * owner's main agent, `quiet` nowhere, and `event` an event of kind `flow.<route id>.result` that other routes can take. The silent
 * reply sends nothing on any of them, so a route filters by answering it.
 */
export type RouteResult = 'notify' | 'urgent' | 'main' | 'quiet' | 'event'

/**
 * How a `session` subscription keeps one Session across batches. The first batch creates it through
 * the webhook runtime; later batches enter it as new turns with the same prompt framing. A stored
 * Session that is gone or archived is replaced by a new one. After `rolloverDays` the next batch starts
 * a new Session whose first message carries the old Session's last compaction summary, and the old
 * Session is archived (DSH has no Session deletion; the archive keeps its log).
 */
export interface PersistentSessionAction {
  /** Reuse one Session for this subscription. */
  enabled: boolean
  /** One Session for the whole subscription, or one per event subject (a repository, a video). */
  key: 'subscription' | 'subject'
  /** Days after which the next batch starts a new Session and archives the old one. */
  rolloverDays: number
  /** Characters of the carried-over compaction summary kept in the new Session's first message. */
  maxSeedChars: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-event-bus -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-event-console -->
<a id="deepseek-aidsh-event-console"></a>

## `@deepseek-ai/dsh-event-console`

- `inject`: `connection`
- `source`: [`packages/fork/event-console/src/config.ts`](../packages/fork/event-console/src/config.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** bili-svc, the Bilibili service. */
  bili: {
    /** Base URL; the card probes `<url>/healthz`. */
    url: string
  }
  /** The AMS intake receiver of other machines' warnings. */
  ams: {
    /** Base URL; any answer below 500 counts as reachable. Empty leaves its card out. */
    url: string
  }
  /** Deadline of every probe, in milliseconds. */
  probeTimeoutMs: number
  /** What the create form fills in for a subscription; the defaults are those of `watch_create`. */
  subscriptions: {
    /** Absolute Workspace of the Sessions a `session` subscription starts. */
    workspacePath: string
    /** Agent preset of those Sessions. */
    agentPreset: string
    /** Permission preset of those Sessions. */
    permissionPreset: string
    /** Seconds after the first event during which later events join the same batch. */
    coalesceSeconds: number
    /** Batches per rolling hour of a `notify` subscription. */
    notifyMaxPerHour: number
    /** Batches per rolling hour of a `session` subscription. */
    sessionMaxPerHour: number
  }
  /** The sentence the voice preview speaks; at most the voice service's `tts.maxChars` characters. */
  previewText: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-event-console -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-event-ingest -->
<a id="deepseek-aidsh-event-ingest"></a>

## `@deepseek-ai/dsh-event-ingest`

- `inject`: `webServer` · `credentials` · `eventBus`
- `source`: [`packages/fork/event-ingest/src/index.ts`](../packages/fork/event-ingest/src/index.ts)

```ts config-catalog
/** Route, sources, and body ceiling. */
export interface Config {
  /** Route path; must start with `/hooks/` and not end with `/`. */
  path: string
  /** More paths that answer exactly like {@link Config.path}, e.g. an older path callers still post to; same rules as `path`. */
  aliases: string[]
  /** Services allowed to push, each with its own bearer token; with none configured every request gets 503. */
  sources: IngestSource[]
  /** Largest accepted request body, in bytes. */
  maxBodyBytes: number
}

/** One service allowed to push. */
export interface IngestSource {
  /** Source id on the bus, e.g. `kaorou`; event kinds must start with `<id>.`. */
  id: string
  /** Credential reference of this source's bearer token. */
  tokenEnv: string
  /**
   * Name of a Host service (an {@link IngestSink}) that takes this source's events instead of the
   * bus, e.g. `presence`. Such events are never published, so no subscription can match them.
   */
  sink?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-event-ingest -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-exec-host -->
<a id="deepseek-aidsh-exec-host"></a>

## `@deepseek-ai/dsh-exec-host`

- `source`: [`packages/experimental/exec-host/src/index.ts`](../packages/experimental/exec-host/src/index.ts)

```ts config-catalog
/** Connection and execution bounds shared by registered execution hosts. */
export interface Config {
  /** Largest frame in either direction; a larger message travels as several frames. At least 1024 and at most `maxMessageBytes`. */
  maxFrameBytes: number
  /**
   * Largest encoded message in either direction: a run's source, arguments and method names, its result, or one origin
   * call or result. It also sizes the output tails `exec` keeps. At least 1024.
   */
  maxMessageBytes: number
  /** Largest number of outstanding runs, and of outstanding host calls from the daemon. */
  maxPending: number
  /**
   * Time the daemon has to answer a cancelled run before the connection closes and the next run reconnects. The daemon
   * terminates the worker thread of a run that has not stopped within half of it, and answers only once the run's
   * `exec` process groups have ended, which takes up to `killGraceMs` while a command still runs; below `killGraceMs`
   * the connection closes before such a run's answer arrives, and the run is reported as an unknown outcome.
   */
  cancelGraceMs: number
  /** Time between SIGTERM and SIGKILL for the process groups of a run's remaining `exec` calls. */
  killGraceMs: number
  /** Time to open a channel and complete the handshake, excluding time a person spends confirming trust. */
  connectTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-exec-host -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-exec-host-local -->
<a id="deepseek-aidsh-exec-host-local"></a>

## `@deepseek-ai/dsh-exec-host-local`

- `inject`: `execHosts` · `subprocess`
- `source`: [`packages/experimental/exec-host-local/src/index.ts`](../packages/experimental/exec-host-local/src/index.ts)

```ts config-catalog
/** One local execution host. */
export interface Config {
  /** Stable provider-owned registry key. */
  handle: string
  /** Name shown to users. */
  displayName: string
  /** Absolute working directory of the execution process. */
  cwd: string
  /** Node executable used to start the execution process. */
  node: string
  /** Daemon entry; omission uses the installed execution host package's bundle. */
  daemon?: string
  /** Additional daemon termination grace after allowing its exec process groups their negotiated grace. */
  killGraceMs: number
  /** Retained bytes of daemon standard error. */
  maxStderrBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-exec-host-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-exec-host-policy -->
<a id="deepseek-aidsh-exec-host-policy"></a>

## `@deepseek-ai/dsh-exec-host-policy`

- `inject`: `tools` · `execHosts` · `sessionProjections` · `systemPrompt` · `workingDirectory` · `fs`
- `source`: [`packages/experimental/exec-host-policy/src/index.ts`](../packages/experimental/exec-host-policy/src/index.ts)

```ts config-catalog
/** Execution-host style and host names. */
export interface Config {
  /**
   * How the model chooses an execution host. `switch`: the `change_host` tool selects the host of the
   * following calls. `parameter`: bound tools take an optional parameter naming the host. `prefix`:
   * each execution host receives a copy of every bound tool under a prefixed name.
   */
  style: 'switch' | 'parameter' | 'prefix'
  /** Name of the host parameter of the `parameter` style. */
  parameter: string
  /** Separator between execution host name and tool name in the `prefix` style. */
  separator: string
  /** Name the model uses for the local host. */
  localAlias: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-exec-host-policy -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-exec-host-ssh -->
<a id="deepseek-aidsh-exec-host-ssh"></a>

## `@deepseek-ai/dsh-exec-host-ssh`

- `inject`: `execHosts` · `subprocess`
- `source`: [`packages/experimental/exec-host-ssh/src/index.ts`](../packages/experimental/exec-host-ssh/src/index.ts)

```ts config-catalog
/** One SSH execution host; no model argument selects these values. */
export interface Config {
  /** Provider-owned registry key; omission derives it from the SSH destination. */
  handle?: string
  /** User-facing name; omission uses the SSH destination. */
  displayName?: string
  /** OpenSSH configuration file; omission uses the normal OpenSSH search. */
  configFile?: string
  /** OpenSSH destination or `ssh_config` alias; user, key and proxy settings come from the user's OpenSSH configuration. */
  host: string
  /**
   * Absolute daemon destination. Omission uses `~/.cache/dsh/daemon/daemon-<protocol major>.js` on the remote
   * machine, so releases of different protocol majors share one destination.
   */
  daemonPath?: string
  /**
   * Use this destination executable. Omission uses the Node on the destination's `PATH` when its version satisfies the
   * daemon's engine range, and managed Node otherwise. Incompatible with a local Node file.
   */
  node?: string
  /**
   * Managed executable options. They apply only when the destination's `PATH` supplies no usable executable, except
   * that `node.version` must always satisfy the daemon's engine range. Each omitted field uses its default.
   */
  bootstrap?: {
    /** Node sources are HTTPS distribution bases. The first supplies checksums for unpinned releases. */
    node?: BinaryBootstrapConfig & {
      /** Exact managed Node release, including when a local executable is supplied. */
      version?: string
    }
    /** Ripgrep sources are HTTP(S) npm registry bases for the pinned `@vscode/ripgrep` tarball. */
    ripgrep?: BinaryBootstrapConfig & {
      /**
       * Total ripgrep setup budget in milliseconds: every download attempt, verification, upload and installation.
       * Keep below the registry's `connectTimeoutMs`. When it expires, the daemon starts without ripgrep.
       */
      setupTimeoutMs?: number
    }
    /**
     * Node source and checksum probe budget, time the `rg` on the destination's `PATH` may take to report its version,
     * and maximum time without data during a ripgrep download, in milliseconds.
     */
    downloadStallTimeoutMs?: number
  }
  /** `SHA256:` host-key fingerprints trusted without confirmation when the host is not yet in known_hosts. */
  hostKeys: string[]
  /** Absolute known_hosts file where trusted keys are recorded; read before the user's own files. Omission uses the DSH state directory. */
  knownHostsFile?: string
  /**
   * `ssh` argv prefix; it cannot contain options, so the transport's host-key and connection-timeout options always
   * apply. Use ssh_config for other options.
   */
  ssh: string[]
  /** `ssh-keygen` argv prefix. */
  sshKeygen: string[]
  /**
   * Time in milliseconds for each OpenSSH connection to the destination, passed to OpenSSH as `ConnectTimeout` and
   * rounded up to whole seconds. OpenSSH documents that option to cover connecting and the initial protocol handshake
   * and key exchange. This limit does not include waiting for host-key confirmation, bootstrap transfers or commands.
   */
  connectTimeoutMs: number
  /**
   * `scp` argv prefix without options, such as `['scp']`, which copies files with OpenSSH `scp`. The default, an empty
   * prefix, copies through the daemon, as a missing executable does.
   */
  scp?: string[]
  /** Grace between termination and forced kill of OpenSSH processes. */
  killGraceMs: number
  /** Retained bytes of OpenSSH standard error and helper output. */
  maxOutputBytes: number
}

/** Acquisition options shared by the managed executables. */
interface BinaryBootstrapConfig {
  /** At least one source base URL, tried in order. */
  sources?: string[]
  /** Absolute local path (or `~/` path) to a destination executable. Supplying a file skips downloads. */
  file?: string
  /** Download budget in milliseconds on the destination and then on this host. */
  downloadTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-exec-host-ssh -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-exec-host-ssh-config -->
<a id="deepseek-aidsh-exec-host-ssh-config"></a>

## `@deepseek-ai/dsh-exec-host-ssh-config`

- `inject`: `execHosts` · `subprocess`
- `refs`: [`SshExecHost`](../packages/experimental/exec-host-ssh/src/index.ts)
- `source`: [`packages/experimental/exec-host-ssh-config/src/index.ts`](../packages/experimental/exec-host-ssh-config/src/index.ts)

```ts config-catalog
/** Discovery source and common SSH-provider configuration. */
export interface Config {
  /** User SSH configuration; Include paths follow OpenSSH's user-directory rules. */
  file: string
  /** Stable prefix used before each declared Host alias. */
  handlePrefix?: string
  /** Optional alias allowlist; an empty list selects all concrete aliases. */
  hosts: string[]
  /** Milliseconds without further changes to the watched files and directories before discovery runs again. */
  debounceMs: number
  /** Common daemon and transport settings; each alias supplies host, handle, displayName and configFile. */
  ssh: Omit<Partial<SshExecHost.Config>, 'host' | 'handle' | 'displayName' | 'configFile'>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-exec-host-ssh-config -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-api-speech-to-text -->
<a id="deepseek-aidsh-experimental-api-speech-to-text"></a>

## `@deepseek-ai/dsh-experimental-api-speech-to-text`

- `inject`: `speechToText` · `typert`
- `source`: [`packages/experimental/api-speech-to-text/src/index.ts`](../packages/experimental/api-speech-to-text/src/index.ts)

```ts config-catalog
/** Limits applied before decoding or calling a provider. */
export interface Config {
  /** Maximum decoded WAV bytes per request. */
  maxAudioBytes: number
  /** Maximum PCM recording duration in seconds. */
  maxDurationSeconds: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-api-speech-to-text -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-auto-review -->
<a id="deepseek-aidsh-experimental-auto-review"></a>

## `@deepseek-ai/dsh-experimental-auto-review`

- `inject`: `approval` · `llm` · `permissionPresets` · `sessionProjections` · `sessions` · `tools`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/auto-review/src/index.ts`](../packages/experimental/auto-review/src/index.ts)

```ts config-catalog
/** Plugin config. */
export interface Config {
  /** Let a response whose calls are all safe run without a review. */
  safeCalls: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-auto-review -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp -->
<a id="deepseek-aidsh-experimental-browser-use-chrome-devtools-mcp"></a>

## `@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt` · `workingDirectory`
- `refs`: `BrowserMcpConfig` (`@deepseek-ai/dsh-experimental-browser-use-runtime/mcp`)
- `source`: [`packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts`](../packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts)

```ts config-catalog
/** Fixed Chromium launch or existing-browser attachment settings. */
export type Config = BrowserMcpConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-playwright-mcp -->
<a id="deepseek-aidsh-experimental-browser-use-playwright-mcp"></a>

## `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt` · `workingDirectory`
- `refs`: `BrowserMcpConfig` (`@deepseek-ai/dsh-experimental-browser-use-runtime/mcp`)
- `source`: [`packages/experimental/browser-use-playwright-mcp/src/index.ts`](../packages/experimental/browser-use-playwright-mcp/src/index.ts)

```ts config-catalog
/** Fixed Chromium launch or existing-browser attachment settings. */
export type Config = BrowserMcpConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-playwright-mcp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-stagehand-native -->
<a id="deepseek-aidsh-experimental-browser-use-stagehand-native"></a>

## `@deepseek-ai/dsh-experimental-browser-use-stagehand-native`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt`
- `refs`: `ModelConfig` (`@browserbasehq/stagehand`)
- `source`: [`packages/experimental/browser-use-stagehand-native/src/index.ts`](../packages/experimental/browser-use-stagehand-native/src/index.ts)

```ts config-catalog
/** Profile-owned browser connection and independent Stagehand model credentials. */
export interface Config {
  /** Native Stagehand model and credentials; independent of the Session model. */
  model: StagehandModelConfig
  /** Launch a fresh browser or attach to the configured existing endpoint. */
  mode: 'launch' | 'attach'
  /** CDP HTTP or WebSocket endpoint, required only for attach mode. */
  cdpEndpoint?: string
  /** Installed Chrome/Chromium executable used in launch mode. */
  executablePath?: string
  /** Hide an owned browser's window. */
  headless?: boolean
  /** Deadline for Chromium startup and Stagehand navigation/action operations. */
  operationTimeoutMs?: number
  /** Grace for native SDK cleanup before its connection Worker is terminated. */
  shutdownGraceMs?: number
}

/** Profile-owned model settings accepted by the pinned Stagehand SDK. */
export interface StagehandModelConfig {
  /** Provider-prefixed model name from Stagehand's supported model catalog. */
  modelName: ModelConfig['modelName']
  /** Explicit API key sent to Stagehand's browser extension. */
  apiKey: string
  /** Additional headers sent with the extension's model requests. */
  headers?: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-stagehand-native -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-claude-code-mods -->
<a id="deepseek-aidsh-experimental-claude-code-mods"></a>

## `@deepseek-ai/dsh-experimental-claude-code-mods`

- `inject`: `workingDirectory` · `agents`
- `source`: [`packages/experimental/claude-code-mods/src/index.ts`](../packages/experimental/claude-code-mods/src/index.ts)

```ts config-catalog
/** Plugin config: the limits mod hooks run under. */
export interface Config {
  /** A hook's own running-time limit in milliseconds (Claude Code: 10 seconds). */
  hookTimeoutMs?: number
  /** A `.catch` handler's running-time limit in milliseconds (Claude Code: 1 second). */
  catchTimeoutMs?: number
  /** Default `$.process.run` and `$.http.fetch` timeout in milliseconds (Claude Code: 30 seconds). */
  processTimeoutMs?: number
  /** Claude Code tool name → harness tool name entries added to the built-in alias table. */
  toolAliases?: Record<string, string>
  /** Columns the band above the prompt reports to `ui.render` as `bodyColumns` and `viewport.columns`. */
  bandColumns?: number
  /** Rows the band reports as `maxRows`. */
  bandRows?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-claude-code-mods -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-cot-translation -->
<a id="deepseek-aidsh-experimental-client-ui-cot-translation"></a>

## `@deepseek-ai/dsh-experimental-client-ui-cot-translation`

- `inject`: `translator` · `typert` · `sessionController`
- `refs`: [`TranslationProvider`](subsystems/translation.zh.md) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/client-ui-cot-translation/src/index.ts`](../packages/experimental/client-ui-cot-translation/src/index.ts)

```ts config-catalog
/** Live preferences presented on the bundle's Plugins page. */
export interface Config {
  /** Explicit translation provider, defaulting to Bing. */
  provider: Volatile<CotTranslationPreferences['provider']>
  /** Target language code; auto follows the browser UI locale. */
  targetLanguage: Volatile<string>
}

/** Translation choices; auto targets the active browser UI language. */
export interface CotTranslationPreferences {
  /** Explicit provider selection; requests never fall back to another provider. */
  provider: TranslationProvider
  /** BCP 47 language code, or auto to follow the UI language. */
  targetLanguage: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-cot-translation -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-forge -->
<a id="deepseek-aidsh-experimental-client-ui-forge"></a>

## `@deepseek-ai/dsh-experimental-client-ui-forge`

- `inject`: `forge` · `forge:status` · `forge:actions` · `forge:code` · `forge:review` · `forge:discussion` · `forge:viewer` · `forgeSession` · `sessionProjections` · `workingDirectory` · `fs` · `subprocess` · `sandbox` · `sandboxPolicy` · `agents`
- `source`: [`packages/experimental/client-ui-forge/src/types.ts`](../packages/experimental/client-ui-forge/src/types.ts)

```ts config-catalog
/** Host settings of the forge panel Remote. */
export interface Config {
  /** Git executable name or absolute path in the Session's execution world. */
  gitCommand?: string
  /** Deadline in milliseconds for one Git command, including confinement. */
  gitTimeoutMs?: number
  /** Termination grace period in milliseconds for each Git process. */
  graceMs?: number
  /** Maximum captured bytes per Git output stream. */
  maxOutputBytes?: number
  /** Deadline in milliseconds for one provider sign-in probe. */
  readinessTimeoutMs?: number
  /** Most branches in each group of base branches listed for the `branch` scope. */
  maxBranches?: number
  /** Largest diff, file read to show unchanged lines, or list of base branch refs, in bytes. */
  maxDiffBytes?: number
  /** Most untracked files a local diff or the local changes row includes. */
  maxUntrackedFiles?: number
  /** Most UTF-8 bytes of change request diffs kept in memory for later reads at the same head commit and base branch. */
  maxCachedDiffBytes?: number
  /** Most commits of the `branch` scope listed; a longer branch lists its newest ones. */
  maxCommits?: number
  /**
   * Globs of files in the `test` layer, which the changes view can hide, beside the built-in rules and checked before
   * them; matched against repository-relative paths with dot files included. A repository's `.gitattributes` overrides both.
   */
  testPaths?: string[]
  /**
   * Globs of files in the `interface` layer beside the built-in rules, matched like `testPaths`; checked after
   * `testPaths` and before the built-in rules.
   */
  interfacePaths?: string[]
  /**
   * Most UTF-8 bytes, as JSON, of change request review threads kept in memory for later reads at the same head commit
   * and update time, and, counted apart, of viewed marks kept for later reads at the same head commit.
   */
  maxCachedReviewBytes?: number
  /**
   * Age in milliseconds at which review threads and viewed marks kept in memory are read from the code host again; a
   * GitHub pull request's update time does not change when a thread is resolved, and nothing announces a mark changed
   * on the code host itself.
   */
  reviewRefreshMs?: number
  /**
   * Age in milliseconds past which the status of a change request is read at once when a Session's panel or the
   * review page starts to show it.
   */
  statusMaxAgeMs?: number
  /** Deadline in milliseconds for one lens `classify` call. */
  lensTimeoutMs?: number
  /** Most UTF-8 bytes of file text one lens `classify` call may read. */
  maxLensReadBytes?: number
  /** Most UTF-8 bytes, as JSON, of lens results kept in memory for later requests with the same files, lens, and lens version. */
  maxCachedLensBytes?: number
  /** Most line annotations a changes view shows in one file, across every annotation source. */
  maxAnnotationsPerFile?: number
  /**
   * Milliseconds between two reads of the review page's lists while the page is open, and how old a host's lists may
   * be when the page opens again without reading them anew.
   */
  reviewListIntervalMs?: number
  /** Milliseconds between two reads of the review page's navigation count while it is shown. */
  reviewCountIntervalMs?: number
  /** Largest delay in milliseconds between two reads of the review page's lists or count on one host after its consecutive failed reads. */
  reviewMaxBackoffMs?: number
  /** Most change requests one review page list shows, capped by each provider's own limit. */
  reviewPageSize?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-forge -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp -->
<a id="deepseek-aidsh-experimental-computer-use-cua-driver-mcp"></a>

## `@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp`

- `inject`: `computerUse` · `tools`
- `refs`: [`McpClient`](../packages/mcp/mcp-client/src/index.ts)
- `source`: [`packages/experimental/computer-use-cua-driver-mcp/src/index.ts`](../packages/experimental/computer-use-cua-driver-mcp/src/index.ts)

```ts config-catalog
/** Installed executable and MCP connection overrides. */
export interface Config {
  /** Executable path or PATH command; defaults to `cua-driver`. */
  command: string
  /** Arguments passed without a shell; defaults to `['mcp']`. */
  args: string[]
  /** Per-call timeout in milliseconds; omission uses the MCP client's default. */
  toolCallTimeoutMs?: number
  /** Reconnection overrides; defaults to the MCP client's policy. */
  reconnect: McpClient.ReconnectConfig
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge -->
<a id="deepseek-aidsh-experimental-forge"></a>

## `@deepseek-ai/dsh-experimental-forge`

- `source`: [`packages/experimental/forge/src/types.ts`](../packages/experimental/forge/src/types.ts)

```ts config-catalog
/** Poll cadence and fetch deadline for watched change requests. */
export interface Config {
  /** Poll interval in milliseconds while checks run, and for one poll after a status first reports an unknown mergeability. */
  activeIntervalMs?: number
  /** Poll interval in milliseconds for a closed request or an open request whose checks have settled. */
  idleIntervalMs?: number
  /** Largest delay in milliseconds between polls after consecutive failures. */
  maxBackoffMs?: number
  /** Deadline in milliseconds for one provider fetch: one polling call, or one read of complete checks. */
  fetchTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-github -->
<a id="deepseek-aidsh-experimental-forge-github"></a>

## `@deepseek-ai/dsh-experimental-forge-github`

- `inject`: `forge`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/forge-github/src/index.ts`](../packages/experimental/forge-github/src/index.ts)

```ts config-catalog
/** GitHub CLI executable, served hosts, and invocation limits. */
export interface Config {
  /** GitHub CLI executable name or absolute host path. */
  ghCommand?: string
  /**
   * Host names this provider serves, at least one; list GitHub Enterprise hosts explicitly. Editable live: the
   * provider registers again with the new list.
   */
  hosts: Volatile<string[]>
  /** Deadline in milliseconds for one `gh` invocation. */
  timeoutMs?: number
  /** Maximum captured bytes per `gh` output stream and combined JSON bytes of one complete check read or review read. */
  maxOutputBytes?: number
  /**
   * Most review threads counted per pull request in one status read, which reports a lower bound past it, and read in
   * one review read, which reports itself truncated past it.
   */
  maxReviewThreads?: number
  /**
   * Most pull requests one snapshot query reads. The forge registry polls that many pull requests of a host per call,
   * each call within its own fetch deadline; a read of more pull requests on one host sends several queries in turn.
   */
  snapshotBatchSize?: number
  /** The same bound for one brief query. */
  briefBatchSize?: number
  /** Most commits one pull request commit listing returns; GitHub lists at most 250 commits of a pull request. */
  maxCommits?: number
  /** Most files whose viewed marks one read lists; GitHub lists at most 3,000 files of a pull request. */
  maxViewedFiles?: number
  /** Most pull requests one viewer list read returns, at most 100, the size of one GitHub search page. */
  maxViewerItems?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-github -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-session -->
<a id="deepseek-aidsh-experimental-forge-session"></a>

## `@deepseek-ai/dsh-experimental-forge-session`

- `inject`: `forge` · `forge:status` · `sessions` · `sessionProjections`
- `source`: [`packages/experimental/forge-session/src/types.ts`](../packages/experimental/forge-session/src/types.ts)

```ts config-catalog
/** Deployment settings of `forgeSession`. */
export interface Config {
  /** Deadline in milliseconds for one change request lookup after a push. */
  discoveryTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-session -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-inspector -->
<a id="deepseek-aidsh-experimental-inspector"></a>

## `@deepseek-ai/dsh-experimental-inspector`

- `inject`: `webServer` · `connection`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/inspector/src/index.ts`](../packages/experimental/inspector/src/index.ts)

```ts config-catalog
/** Host plugin configuration. Fetch capture is enabled by default. */
export interface Config extends HostPluginConfig {}

/**
 * Configuration consumed by the Host implementation after package-entry validation.
 * A `Volatile` field applies to the running Inspector without restarting its Worker; every other field is fixed when
 * the Worker starts.
 */
export interface HostPluginConfig extends Omit<InspectorOptions, 'clientOrigins' | LiveOption> {
  /** Browser origins allowed to open the Client ingest WebSocket. */
  clientOrigins?: string[]
  /** Whether to observe calls through `globalThis.fetch`; switching it off keeps the Network records already retained. */
  captureFetch: Volatile<boolean>
  /**
   * Whether to keep a rolling CPU profile of the Host main thread and retain the profile covering each stall;
   * switching it off drops the retained captures.
   */
  profileStalls: Volatile<boolean>
  /** Host main-thread heartbeat gap, in milliseconds, that counts as a stall. */
  stallThresholdMs: Volatile<number>
  /** Host heartbeat and Worker polling interval in milliseconds; smaller than `stallThresholdMs`. */
  stallHeartbeatIntervalMs: Volatile<number>
  /** Stall-free profile length, in milliseconds, after which the profile is discarded and restarted. */
  stallWindowMs: Volatile<number>
  /** Stall length, in milliseconds, at which the profile is captured while the stall continues. */
  stallMaxCaptureMs: Volatile<number>
  /** Captured stall profiles retained for DevTools connections; lowering it evicts the oldest captures. */
  maxStallProfiles: Volatile<number>
  /** Whether to register the `inspector-trace` skill, which adds one entry to every Agent's skill catalog. */
  traceSkill: Volatile<boolean>
}

/** User-facing Host options; every memory and lifecycle bound is configurable. */
export interface InspectorOptions {
  /** Loopback address used by the Worker HTTP and WebSocket endpoint. */
  readonly host?: '127.0.0.1'
  /** First port to bind; occupied ports advance until one is available. */
  readonly port?: number
  /** Additional exact browser origins admitted to the Client ingest socket. */
  readonly clientOrigins?: readonly string[]
  /** Whether to observe calls made through the current global fetch function. */
  readonly captureFetch?: boolean
  /** Maximum request-body prefix retained for one fetch. */
  readonly maxRequestBodyBytes?: number
  /** Maximum response-body prefix retained for one fetch. */
  readonly maxResponseBodyBytes?: number
  /** Maximum raw bytes encoded into one body observation. */
  readonly maxBodyChunkBytes?: number
  /** Maximum total request and response body bytes retained by the Worker. */
  readonly maxJournalBytes?: number
  /** Maximum active and completed fetch requests retained by the Worker. */
  readonly maxRetainedRequests?: number
  /** Maximum encoded bytes accepted in one source transport frame; values below 5121 leave no Cordis snapshot budget and fail. */
  readonly maxSourceFrameBytes?: number
  /** Maximum observation records accepted in one source batch. */
  readonly maxSourceRecordsPerFrame?: number
  /** Maximum records waiting in one producer queue. */
  readonly maxQueuedRecords?: number
  /** Maximum encoded bytes waiting in one producer queue. */
  readonly maxQueuedBytes?: number
  /** Maximum time allowed for the Worker to become ready. */
  readonly startupTimeoutMs?: number
  /** Grace period before a stopping Worker is terminated. */
  readonly stopTimeoutMs?: number
  /** Initial upper bound for randomized Client reconnect delay. */
  readonly clientReconnectBaseMs?: number
  /** Maximum upper bound for randomized Client reconnect delay. */
  readonly clientReconnectMaxMs?: number
  /** Deadline for one Worker-to-Client Runtime or Sources request. */
  readonly clientRuntimeTimeoutMs?: number
  /** Deadline for one non-CDP semantic query. */
  readonly queryTimeoutMs?: number
  /** Maximum live object handles retained per Client Runtime session. */
  readonly maxClientRuntimeObjects?: number
  /** Maximum descriptors returned by one Client property request. */
  readonly maxClientRuntimeProperties?: number
  /** Maximum encoded bytes read for one Client script or source map. */
  readonly maxClientSourceBytes?: number
  /** Maximum Context and Fiber nodes retained in one realm snapshot. */
  readonly maxCordisNodes?: number
  /** Disconnected Cordis snapshots retained after their live realm closes. */
  readonly maxDisconnectedCordisTrees?: number
  /** Whether to keep a rolling CPU profile of the Host main thread and retain the profile covering each stall. */
  readonly profileStalls?: boolean
  /** Host main-thread heartbeat gap, in milliseconds, that counts as a stall. */
  readonly stallThresholdMs?: number
  /** Host heartbeat and Worker polling interval in milliseconds; smaller than `stallThresholdMs`. */
  readonly stallHeartbeatIntervalMs?: number
  /** V8 sampling interval, in microseconds, of the stall profile. */
  readonly stallSamplingIntervalUs?: number
  /** Stall-free profile length, in milliseconds, after which the profile is discarded and restarted. */
  readonly stallWindowMs?: number
  /** Stall length, in milliseconds, at which the profile is captured while the stall continues. */
  readonly stallMaxCaptureMs?: number
  /** Captured stall profiles retained for DevTools connections. */
  readonly maxStallProfiles?: number
}

/** Inspector options that the Host plugin reads again on every `loader/volatile-update`. */
type LiveOption = 'captureFetch' | 'profileStalls' | 'stallThresholdMs' | 'stallHeartbeatIntervalMs' | 'stallWindowMs'
  | 'stallMaxCaptureMs' | 'maxStallProfiles'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-inspector -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text -->
<a id="deepseek-aidsh-experimental-speech-to-text"></a>

## `@deepseek-ai/dsh-experimental-speech-to-text`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/speech-to-text/src/index.ts`](../packages/experimental/speech-to-text/src/index.ts)

```ts config-catalog
/** Live selection read before a transcription starts; `configure()` writes it through the profile. */
export interface Config {
  /** Registered provider selected when the caller omits an id, or `auto` to follow `autoOrder`. */
  defaultProvider: Volatile<string>
  /** Provider ids considered by automatic selection, in preference order; required while `defaultProvider` is `auto`. */
  autoOrder: string[]
  /** Provider language hint selected when the caller omits one. */
  language: Volatile<string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text-sensevoice -->
<a id="deepseek-aidsh-experimental-speech-to-text-sensevoice"></a>

## `@deepseek-ai/dsh-experimental-speech-to-text-sensevoice`

- `inject`: `speechToText` · `subprocess`
- `source`: [`packages/experimental/speech-to-text-sensevoice/src/config.ts`](../packages/experimental/speech-to-text-sensevoice/src/config.ts)

```ts config-catalog
/** Local runtime, inference, and retention settings. */
export interface Config {
  /** Unique registration id; consumers select this exact id. */
  providerId: string
  /** Absolute directory for verified ONNX models. */
  dataRoot: string
  /** Existing directory containing the selected ONNX model and tokens.txt; omission downloads verified files. */
  modelDirectory?: string | undefined
  /** Existing Silero VAD ONNX file; omission downloads the verified model. */
  vadModelPath?: string | undefined
  /** Weight precision; INT8 minimizes first-use download and model storage. */
  precision: 'int8' | 'fp32'
  /** Explicit Hugging Face-compatible origin; bypasses automatic selection and public fallback. */
  modelOrigin?: string | undefined
  /** Hugging Face-compatible origins compared before downloading each missing asset. */
  modelOrigins: string[]
  /** Deadline for concurrent HEAD probes, including redirects to the actual asset. */
  modelProbeTimeoutMs: number
  /** CPU intra-operation thread count. */
  threads: number
  /** Maximum speech segment length passed to the recognizer. */
  segmentSeconds: number
  /** Silero speech probability threshold. */
  vadThreshold: number
  /** Minimum speech duration retained by VAD. */
  minSpeechSeconds: number
  /** Silence separating two speech segments. */
  minSilenceSeconds: number
  /** Recording audio restored ahead of the first VAD segment, which cold start reports late; zero disables it. */
  vadOnsetPaddingSeconds: number
  /** Maximum decoded WAV bytes accepted by the private worker. */
  maxAudioBytes: number
  /** Deadline for runtime preparation and cold model loading. */
  prepareTimeoutMs: number
  /** Deadline for one inference after the worker is ready. */
  inferenceTimeoutMs: number
  /** Idle period before stopping the worker; zero keeps it warm. */
  idleTimeoutMs: number
  /** Maximum accepted running and waiting transcriptions. */
  maxPending: number
  /** Managed process termination grace period. */
  graceMs: number
  /** Maximum retained worker diagnostic bytes. */
  maxLogBytes: number
  /** Maximum transcript response bytes. */
  maxResponseBytes: number
  /** Minimum interval between intermediate download progress notifications. */
  progressIntervalMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text-sensevoice -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-subagent-oar -->
<a id="deepseek-aidsh-experimental-subagent-oar"></a>

## `@deepseek-ai/dsh-experimental-subagent-oar`

- `inject`: `subagents`
- `source`: [`packages/experimental/subagent-oar/src/index.ts`](../packages/experimental/subagent-oar/src/index.ts)

```ts config-catalog
/** Native runtime selection and deployment settings for one provider instance. */
export interface Config {
  /** OAR default-runtime id; unknown ids fail during plugin activation. */
  runtime: string
  /** Name registered on ctx.subagents (default oar). */
  providerName?: string
  /** Native model id; omission preserves the runtime's model selection. */
  model?: string
  /** Native reasoning effort; unsupported choices fail during startup. */
  effort?: string
  /** Explicit entries applied after ambient credential scrubbing; null removes a value. */
  env?: Record<string, string | null>
  /** Native launch arguments, including permission settings; omission uses OAR defaults. */
  launchArgs?: string[]
  /** Optional turn deadline in milliseconds after startup; omission uses parent cancellation only. */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-subagent-oar -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-tool-subagent-oar -->
<a id="deepseek-aidsh-experimental-tool-subagent-oar"></a>

## `@deepseek-ai/dsh-experimental-tool-subagent-oar`

- `inject`: `tools` · `subagents`
- `source`: [`packages/experimental/tool-subagent-oar/src/index.ts`](../packages/experimental/tool-subagent-oar/src/index.ts)

```ts config-catalog
/** Deployment-owned runtime choices exposed by the external delegation tool. */
export interface Config {
  /** Model-visible runtime aliases mapped to registered subagent provider names. */
  providers: Record<string, string>
  /** Model-facing tool name (default subagent_oar). */
  toolName?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-tool-subagent-oar -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-translator -->
<a id="deepseek-aidsh-experimental-translator"></a>

## `@deepseek-ai/dsh-experimental-translator`

- `source`: [`packages/experimental/translator/src/index.ts`](../packages/experimental/translator/src/index.ts)

```ts config-catalog
/** Routing and bounds for anonymous requests and independent auxiliary-model translation. */
export interface Config {
  /** Provider selected when a consumer omits it. */
  provider: TranslationProvider
  /** Google-compatible anonymous translation endpoint. */
  googleEndpoint: string
  /** Bing-compatible Microsoft Edge browser translation endpoint. */
  bingEndpoint: string
  /** Deadline covering the request and complete response body, in milliseconds. */
  timeoutMs: number
  /** Maximum UTF-16 code units per request; at least two to admit one supplementary-plane character. */
  maxTextChars: number
  /** Maximum anonymous JSON-body bytes or retained UTF-8 model output, including reasoning. */
  maxResponseBytes: number
  /** Deadline for auxiliary route selection, storage, and complete translation output, in milliseconds. */
  llmTimeoutMs: number
  /** Requested output-token cap for independent auxiliary translation. */
  llmMaxOutputTokens: number
}

/** Anonymous endpoint or the shared auxiliary model. */
export type TranslationProvider = AnonymousTranslationProvider | 'llm'

/** Anonymous browser endpoint selected for one translation. */
export type AnonymousTranslationProvider = 'google' | 'bing'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-translator -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-worktree -->
<a id="deepseek-aidsh-experimental-worktree"></a>

## `@deepseek-ai/dsh-experimental-worktree`

- `inject`: `workingDirectory` · `fs` · `subprocess` · `sandbox` · `sandboxPolicy` · `sessionProjections`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/worktree/src/index.ts`](../packages/experimental/worktree/src/index.ts)

```ts config-catalog
/** Worktree location, generated names, executables, subprocess resource limits, and the archive cleanup switch. */
export interface Config {
  /** Keep every checkout when its Session is archived; editable live from the Plugins page. */
  retainOnArchive: Volatile<boolean>
  /** Relative checkout pool inside the source repository. */
  directory?: string
  /** Prefix for automatically generated branch and checkout names. */
  namePrefix?: string
  /** Executable name or absolute execution-world path of a Git release that honors `GIT_NO_LAZY_FETCH`. */
  gitCommand?: string
  /** Node executable used for sandboxed directory allocation. */
  nodeCommand?: string
  /** Deadline in milliseconds for one command. */
  timeoutMs?: number
  /** Subprocess termination grace in milliseconds. */
  graceMs?: number
  /**
   * Maximum captured bytes per subprocess output stream; archive inspection
   * streams `git status`, and inspection and restoration stream the worktree
   * listing, so it bounds only their stderr.
   */
  maxOutputBytes?: number
  /**
   * Deadline in milliseconds for one Git query of `inspectSource`, `checkMissing`, `request`, and `baseBranches`,
   * which an interface or a waiting message waits on.
   */
  queryTimeoutMs?: number
  /** Most local branches, and most branches of each remote, that `baseBranches` lists. */
  maxBaseBranches?: number
  /** Maximum bytes of the ref listing `baseBranches` reads; a repository's refs can far exceed other Git output. */
  maxBaseListBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-worktree -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-feishu -->
<a id="deepseek-aidsh-feishu"></a>

## `@deepseek-ai/dsh-feishu`

- `inject`: `cliAccounts` · `skills` · `subprocess`
- `source`: [`packages/connector/feishu/src/index.ts`](../packages/connector/feishu/src/index.ts)

```ts config-catalog
/** Where lark-cli is. */
export interface Config {
  /**
   * Absolute directory holding the `lark-cli` executable, which the plugin then never downloads. Defaults to the
   * installed `@larksuite/cli` package.
   */
  binDir?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-feishu -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-file-reference-local -->
<a id="deepseek-aidsh-file-reference-local"></a>

## `@deepseek-ai/dsh-file-reference-local`

- `inject`: `agents` · `workingDirectory`
- `source`: [`packages/context/file-reference-local/src/index.ts`](../packages/context/file-reference-local/src/index.ts)

```ts config-catalog
/** File-reference discovery configuration. */
export interface Config {
  /** Maximum ranked candidates returned for one query. */
  maxResults?: number
  /** Maximum indexed files and directories per agent workspace. */
  maxEntries?: number
  /** Directory basenames never traversed or offered. */
  excludedDirectories?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-file-reference-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-forge-gitlab -->
<a id="deepseek-aidsh-forge-gitlab"></a>

## `@deepseek-ai/dsh-forge-gitlab`

- `inject`: `forge`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/forge-gitlab/src/index.ts`](../packages/experimental/forge-gitlab/src/index.ts)

```ts config-catalog
/** GitLab CLI executable, served hosts, and read limits. */
export interface Config {
  /** GitLab CLI executable name or absolute host path. */
  glabCommand?: string
  /**
   * Host names this provider serves, at least one. The provider also serves the hosts the GitLab CLI is signed in to
   * when the CLI reports them as JSON, which glab does from version 1.122.0; list every other self-managed GitLab host
   * here. Editable live: the provider registers again with the new list.
   */
  hosts: Volatile<string[]>
  /** Deadline in milliseconds for one `glab` invocation. */
  timeoutMs?: number
  /** Maximum captured bytes per `glab` output stream and combined JSON bytes of one complete check read or review read. */
  maxOutputBytes?: number
  /** Most review threads one review read returns, which reports itself truncated past it. */
  maxReviewThreads?: number
  /** Most commits one merge request commit listing returns, the oldest ones when there are more. */
  maxCommits?: number
  /**
   * Most merge requests one status query reads, 1 by default: in a query that reads several, GitLab 19.5 reports a
   * mergeable merge request after the first as conflicting. GitLab refuses a query over its complexity limit, which
   * halves the batch.
   */
  statusBatchSize?: number
  /** Most `glab` processes one status fetch runs at once. */
  maxConcurrentRequests?: number
  /** Most bytes of diff version patches kept in memory for the hunks of outdated review threads. */
  maxCachedVersionBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-forge-gitlab -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-frame-forwarding -->
<a id="deepseek-aidsh-frame-forwarding"></a>

## `@deepseek-ai/dsh-frame-forwarding`

- `source`: [`packages/shared-texture/frame-forwarding/src/config.ts`](../packages/shared-texture/frame-forwarding/src/config.ts)

```ts config-catalog
/** Receiver limits passed to the Host service. */
export interface Config {
  /** Maximum surfaces per channel. Video needs one displayed surface, one in flight and one for the producer to render into. */
  maxFrames: number
  /**
   * Native surface allocation budget that every channel of the Desktop window shares, including idle pooled surfaces:
   * `auto` is half of physical memory and at least 256 MiB. The budget never exceeds physical memory; a larger byte
   * count is reduced to it with a Host warning when the first channel opens. A producer whose allocation does not fit
   * waits until other channels return surfaces.
   */
  maxBytes: 'auto' | number
  /**
   * Deadline for adapter detection, native frame delivery including each Desktop shared-texture exchange, producer
   * handshakes, and producer acknowledgements, in milliseconds. A frame's presentation through Desktop waits at most
   * 30000 of them, Desktop's limit.
   */
  requestTimeoutMs: number
  /** Maximum control requests per producer connection awaiting acknowledgement. */
  maxPendingRequests: number
  /**
   * Channel events retained for a renderer that has not read them yet. A newer state of a channel replaces its queued
   * one; beyond the limit the unread events become one snapshot of every channel's state, including unread closures of
   * channels already torn down, and unread frame errors are dropped.
   */
  maxQueuedEvents: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-frame-forwarding -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-fs-local -->
<a id="deepseek-aidsh-fs-local"></a>

## `@deepseek-ai/dsh-fs-local`

- `source`: [`packages/fs/fs-local/src/index.ts`](../packages/fs/fs-local/src/index.ts)

```ts config-catalog
/** Configuration for the local filesystem backend. */
export interface Config {
  /** Base directory for relative paths. Defaults to `process.cwd()`. */
  cwd?: string
  /**
   * Exclusive UTF-8 byte limit on each overwrite-diff side, capped by the
   * runtime's safe allocation/decode maximum. Defaults to 10 MiB.
   */
  diffBasisMaxBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-fs-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-fs-sandbox -->
<a id="deepseek-aidsh-fs-sandbox"></a>

## `@deepseek-ai/dsh-fs-sandbox`

- `inject`: `sandboxPolicy`
- `refs`: [`LocalConfig`](#deepseek-aidsh-fs-local)
- `source`: [`packages/fs/fs-sandbox/src/index.ts`](../packages/fs/fs-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local backend's knobs verbatim (`cwd` resolution default
 * and `diffBasisMaxBytes` overwrite-presentation bound). The sandbox default
 * (mode + `workspace-write` fallback root) is NOT here — `ctx.sandboxPolicy`
 * resolves each calling session for every enforcing capability.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-fs-sandbox -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-github-sensor -->
<a id="deepseek-aidsh-github-sensor"></a>

## `@deepseek-ai/dsh-github-sensor`

- `inject`: `std:timer` · `storageDomain` · `credentials` · `eventBus`
- `source`: [`packages/fork/github-sensor/src/index.ts`](../packages/fork/github-sensor/src/index.ts)

```ts config-catalog
/** Sensor configuration. */
export interface Config {
  /** Poll period in milliseconds. */
  intervalMs: number
  /** REST API origin. */
  apiBase: string
  /** Credential reference for repository reads (a fine-grained read-only token). */
  tokenEnv: string
  /** Credential reference for `/notifications` (a classic token with the `notifications` scope). */
  notificationsTokenEnv: string
  /** Poll the authenticated user's notification threads when the notifications token resolves. */
  notifications: boolean
  /** Repositories watched by configuration; `GithubSensor.watch()` adds more at run time. */
  repos: RepoWatch[]
  /** Per-request deadline in milliseconds. */
  timeoutMs: number
  /** Characters of release notes and commit messages kept in events. */
  maxTextChars: number
  /** `per_page` of repository list requests; more new items than this between polls are missed. */
  perPage: number
  /** Seen ids remembered per stream. */
  maxSeenPerStream: number
  /**
   * GitHub logins (case-insensitive) whose webhook deliveries are accepted in addition to the token's
   * user and the organizations that user administers. Empty by default.
   */
  webhookOwners: string[]
  /**
   * Milliseconds after which the token's user and administered organizations are read again, at the next
   * delivery. Required when a webhook runtime is mounted; polling needs none.
   */
  webhookOwnersRefreshMs?: number
  /**
   * Least milliseconds between two reads of the token's accounts; a delivery from an owner outside the
   * known set triggers a read unless one ran more recently, so an organization joined or a role gained
   * takes effect on the next delivery. Required when a webhook runtime is mounted; polling needs none.
   */
  webhookOwnersMinRefreshMs?: number
  /**
   * Logins (the App's bot name, without `[bot]`) whose @-mention in a new comment, review, issue, or pull request
   * becomes a `github.mention` event besides the delivery's own event. Empty by default: no mention events.
   */
  mentions: string[]
  /**
   * Logins (case-insensitive) whose @-mentions count, in addition to the token's user. A mention by anyone else
   * stays an ordinary comment event: the event bus would hand it to an agent that acts on the repository.
   */
  mentionSenders: string[]
}

/** One watched repository. */
export interface RepoWatch {
  /** `owner/name`. */
  repo: string
  /** Streams to poll, published in this order within one tick. */
  watch: RepoStream[]
  /** Branch for `commits`; the default branch when unset. */
  branch?: string
}

/** Per-repository streams. */
export type RepoStream = 'releases' | 'commits' | 'tags'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-github-sensor -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-gmail -->
<a id="deepseek-aidsh-gmail"></a>

## `@deepseek-ai/dsh-gmail`

- `inject`: `storageDomain` · `credentials` · `std:timer`
- `source`: [`packages/fork/gmail/src/index.ts`](../packages/fork/gmail/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** Name of the OAuth client id in the credential store or `$DSH_HOME/.env`. */
  clientIdEnv: string
  /** Name of the OAuth client secret in the credential store or `$DSH_HOME/.env`. */
  clientSecretEnv: string
  /** Redirect URI registered at Google; empty derives `<Settings origin>/gmail.oauth`. */
  redirectUri: string
  /** Addresses that never need a confirmation, besides the connected accounts themselves. */
  trustedRecipients: string[]
  /** Messages one account may send in 24 hours; more are refused. */
  maxSendsPerDay: number
  /** Hours a held message waits for the owner before it expires (its draft stays in Gmail). */
  confirmTtlHours: number
  /** Timeout of one call to Google, in milliseconds. */
  requestTimeoutMs: number
  /** Threads one search returns at most. */
  maxSearchResults: number
  /** Characters of one message body shown to the model. */
  maxBodyChars: number
  /** Characters of an HTML body read at most. */
  maxHtmlChars: number
  /** Newest messages of one thread shown; older ones are only counted. */
  maxThreadMessages: number
  /** Bytes of all attachments of one outgoing message. */
  maxAttachmentBytes: number
  /** Bytes of one received attachment saved. */
  maxDownloadBytes: number
  /** Mail watches: each polls one account with a search query and publishes an event-bus event per new matching thread. */
  watches: MailWatch[]
}

/** One configured watch. */
export interface MailWatch {
  /** Lower-case letters, digits, and dashes; unique among the watches; it names the event kind and subject. */
  id: string
  /** Account id as connected in Settings. */
  account: string
  /** Gmail search syntax. */
  query: string
  /** Minutes between polls. */
  everyMinutes: number
  /** Regular-expression sources matched case-insensitively against the thread subject; a match skips the thread. */
  ignoreSubjects: string[]
  /** Lower-case domains or full addresses; a thread from an entry's address, domain, or a subdomain of it is skipped. */
  ignoreSenders: string[]
  /** Pages of `pageSize` threads one poll reads at most. */
  maxPages: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-gmail -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-goal -->
<a id="deepseek-aidsh-goal"></a>

## `@deepseek-ai/dsh-goal`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/goal/goal/src/index.ts`](../packages/goal/goal/src/index.ts)

```ts config-catalog
/** Deployment defaults for goal creation. */
export interface Config {
  /** Total rounds used when a create request omits its own cap. */
  defaultMaxGoalRounds?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-goal -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-headless -->
<a id="deepseek-aidsh-headless"></a>

## `@deepseek-ai/dsh-headless`

- `inject`: `agentDefaultModel` · `agents` · `sessions`
- `refs`: [`ApprovalPolicy`](subsystems/approval.zh.md)
- `source`: [`packages/bundle/headless/src/index.ts`](../packages/bundle/headless/src/index.ts)

```ts config-catalog
/** Plugin config: the task and run options resolved from this app's injected provider service. */
export interface Config {
  /** The prompt text for the single run; absent when the task arrives on stdin. */
  task?: string
  /** Exact Session identity to adopt; absent for a fresh random identity. An id with no stored Session fails. */
  sessionId?: string
  /** Whether stdout carries the machine-readable event stream instead of final text. */
  json?: boolean
  /** Permission preset applied before the task; an explicit CLI flag takes precedence. Omission keeps current policy. */
  permissionMode?: string
  /** Approval behavior applied after preset selection; an explicit CLI flag takes precedence. Omission keeps current policy. */
  approvalPolicy?: ApprovalPolicy
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-headless -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-headless-browser -->
<a id="deepseek-aidsh-headless-browser"></a>

## `@deepseek-ai/dsh-headless-browser`

- `inject`: `tools`
- `source`: [`packages/browser-use/headless-browser/src/config.ts`](../packages/browser-use/headless-browser/src/config.ts)

```ts config-catalog
/** Persistent profile, viewport, live-view, and screenshot settings. */
export interface Config {
  /**
   * Chromium profile directory; cookies, sign-ins, and local storage live here,
   * so they survive a host restart.
   * @default $DSH_HOME/data/headless-browser/profile
   */
  profileDir: string
  /**
   * Run the browser without a window. Off, Chromium runs as the windowed browser a person uses; on a Linux host with
   * no `DISPLAY` the plugin starts its own Xvfb virtual display for it (`src/display.ts`), and fails the launch when
   * Xvfb is missing. A site that refuses headless browsers answers a windowed one normally.
   * @default true
   */
  headless: boolean
  /**
   * Width of the virtual display a windowed browser draws into on a Linux host with no display, and of the screen its
   * pages read. @default 1920
   */
  displayWidth?: number
  /** Height of that virtual display and of the screen its pages read. @default 1080 */
  displayHeight?: number
  /**
   * IANA time zone the pages report, such as `America/New_York`: the zone of where the machine is, for a host whose
   * system clock runs in UTC. A browser whose zone disagrees with the location of its address is asked to prove
   * itself more often. Absent, pages report the host's own zone.
   */
  timezone?: string
  /**
   * Launch the browser as an ordinary browser: the full Chromium build, `navigator.webdriver` off, Playwright's
   * `--disable-field-trial-config`, `--disable-ipc-flooding-protection` and `--disable-popup-blocking` left out,
   * third-party storage partitioning kept, no context locale override, and the time zone set; a headless browser on macOS also
   * reports that host's macOS Chrome identity on every page and every new tab; see `src/stealth.ts`. Turn it off to
   * keep Playwright's launch as it is.
   * @default true
   */
  stealth: boolean
  /**
   * The build `stealth` launches: `chromium`, Playwright's own build, or `chrome`, an installed Google Chrome (Playwright's
   * `chrome` channel, `/opt/google/chrome` on Linux), whose `navigator.userAgentData` carries the `Google Chrome` brand that
   * Chromium's does not. `chrome` fails the launch when Chrome is not installed. Applies with `stealth` on only.
   * @default 'chromium'
   */
  channel?: StealthChannel
  /**
   * How WebGL is drawn: `swiftshader` leaves Chromium's own choice (software rendering on a host with no display GPU, which
   * pages see as a SwiftShader renderer), `angle-egl` asks for the host GPU through ANGLE's EGL backend and logs one warning
   * after the launch when WebGL still runs in software (no `/dev/dri` in the container, or its groups missing); the browser
   * starts either way. Applies with `stealth` on only.
   * @default 'swiftshader'
   */
  gpu?: GpuMode
  /**
   * Drive the browser without `Runtime.enable`, which a page (and a captcha vendor's verification) can detect as a CDP
   * client attached to it. The repo's patched `playwright-core` (rebrowser-patches, `addBinding` mode) fetches execution
   * contexts on demand instead, so evaluate, locators, frames, workers, uploads, routing, and CDP sessions work as
   * before, and the audit and teach recorders leave the Runtime domain off too. The cost: Playwright hears no
   * `console` or `pageerror` events, so the console tool shows nothing from the page. Off, the browser launches as
   * stock Playwright does; on needs the patched build and fails the launch without it. See `src/cdp-stealth.ts`.
   * @default false
   */
  cdpStealth?: boolean
  /**
   * Run Chromium with its own sandbox: the launch passes Playwright's `chromiumSandbox: true`, so `--no-sandbox` is
   * not on the command line. The host must let an unprivileged process create user namespaces (a Linux container
   * needs a seccomp profile that allows `clone`, `unshare`, and `chroot`); otherwise Chromium does not start. Off,
   * Chromium runs without its sandbox, which starts under any service account.
   * @default false
   */
  chromiumSandbox?: boolean
  /**
   * Whether the action guard refuses a click or type whose target's accessible
   * name or value matches the sensitive table: submit, pay, delete, and the rest
   * of `SENSITIVE_ACTIONS`. Off, that action runs and the skip is still recorded
   * as a security event with `rule: 'sensitive-name'` and `skipped: true`, so the
   * audit trail keeps every target the rule would have refused. Turn it off only
   * for a task the owner supervises directly, such as pressing submit on a form
   * the owner read; the visibility and origin rules stay on either way.
   * @default true
   */
  sensitiveActions: boolean
  /**
   * Screen page text through `ctx.contentGuard.screen` before a read returns it, and cover the same sentences in a
   * screenshot: a page's sentences written to an automated reader never reach the agent. A read or screenshot fails
   * when the guard is not mounted or cannot screen the text. Off, reads return the page text as it is.
   * @default false
   */
  screenReads?: boolean
  /**
   * Check text before it is typed into a page through `ctx.contentGuard.checkWrite`: a text that carries out a sentence
   * a screened read removed is not typed, and the refusal tells the agent to write it again. A type fails when the
   * guard is not mounted or cannot check the text. Off, text is typed as given.
   * @default false
   */
  screenWrites?: boolean
  /** Page viewport width in CSS pixels; live-view frames are scaled to it. @default 1280 */
  viewportWidth: number
  /** Page viewport height in CSS pixels. @default 800 */
  viewportHeight: number
  /** JPEG quality of live-view frames, 1 through 100. @default 60 */
  jpegQuality: number
  /** Directory that receives `headless_browser_snapshot` PNG files. @default $DSH_HOME/cache/headless-browser/snapshots */
  snapshotDir: string
  /**
   * JSON file that keeps the registered keepalives across a restart, so their
   * timers are re-armed instead of the owner registering them again.
   * @default $DSH_HOME/data/headless-browser/keepalive.json
   */
  keepalivePath: string
  /**
   * Consecutive interactive sign-in challenges after which a keepalive says a
   * person has to sign in; earlier failures are retried on their own.
   * @default 3
   */
  keepaliveEscalateAfter: number
  /** Landing checks to override on named keepalive ids. */
  keepaliveExpect?: Record<string, KeepaliveExpectation[]>
  /**
   * Directory that receives the files the browser downloads, one owner-only
   * file each; see `src/downloads.ts`.
   * @default $DSH_HOME/cache/headless-browser/downloads
   */
  downloadDir: string
  /** Largest download kept, in megabytes; a bigger file is deleted and reported as failed. @default 256 */
  maxDownloadMB: number
  /** Days a downloaded file is kept before it is deleted; 0 keeps every file. @default 7 */
  downloadRetainDays: number
  /**
   * Download a PDF instead of opening it in the browser's viewer. A headless
   * browser's viewer shows the model nothing, so a PDF page reads as empty.
   * @default true
   */
  downloadPdfs: boolean
  /**
   * JSON file of the site accounts the agent created with
   * `headless_browser_credential`, passwords included; mode `0600`. The owner
   * exports it from `GET /headless-browser/credentials.csv`.
   * @default $DSH_HOME/data/headless-browser/credentials.json
   */
  credentialsPath: string
  /**
   * Directories whose files `headless_browser_upload` may attach; a file
   * anywhere else is refused, so a page cannot talk the agent into uploading a
   * key or a config file. The first directory also resolves bare file names.
   * @default [$DSH_HOME/data/headless-browser/uploads]
   */
  uploadDirs: string[]
  /** Largest file `headless_browser_upload` attaches, in megabytes. @default 25 */
  maxUploadMB: number
  /**
   * Most tabs the browser keeps open, shared by every Session that drives it; opening one more is refused once
   * nothing can be freed. A shared job-application browser serves several apply workers at once. @default 8
   */
  maxTabs?: number
  /**
   * Milliseconds one navigation (open, back, forward, reload) may take before it fails; an open that misses it is
   * tried once more. A slow employer site that loads on a second try needs more; a silent one holds its tab that long.
   * @default 45000
   */
  navigationTimeoutMs?: number
  /** Minutes before automatic idle closure; 0 disables both kinds of eviction. @default 30 */
  tabIdleMinutes?: number
  /**
   * Offer `headless_browser_javascript`, which runs the agent's script in a page as Claude in Chrome's javascript_tool
   * does, and script checks in `headless_browser_wait`. A script runs as the page itself: it can press a control the
   * action guard would refuse by name or visibility, and the guard only holds the site boundary for the URLs written in
   * it. Turn it off to keep every page action behind the guard; the wait then checks by selector only. The
   * job-application browser never offers it.
   * @default true
   */
  javascript?: boolean
  /**
   * Offer `headless_browser_cookies`, whose result holds the context's cookie values, so they reach the model and the
   * Session log. Turn it off when the agent should never see a session credential; in-process consumers read cookies
   * from the browser service either way.
   * @default true
   */
  cookies?: boolean
  /**
   * Move the mouse and type as a person does, as Claude in Chrome's humanize setting does: curved cursor paths,
   * off-centre presses with a real hold, and a key down and up per typed character with human gaps. Outcomes stay the
   * same; actions take longer. This is the default `headless_browser_set_config` starts from and may change while the
   * plugin runs, for every tab or one. @default false
   */
  humanize?: boolean
  /** How much time humanized motion may take: `fastest`, `fast`, `natural` (human cadence), or `relaxed`. @default 'fast' */
  humanizeSpeed?: HumanSpeed
  /** A 32-bit seed that pins the humanize hand so runs repeat; a fresh hand per start when omitted. */
  humanizeSeed?: number
  /**
   * Record agents' actions and the DOM of the pages they touch, replayable on the take-over page's audits view, as Claude
   * in Chrome's audit mode does: `off` or `audit`. This is the default `headless_browser_set_config` starts from. A
   * `jobApply` mount drives the shared browser and follows that browser's setting; its own is not read.
   * @default 'off'
   */
  auditMode?: AuditMode
  /**
   * Save each DSH Session's browser actions as GIFs without a tool call: a frame of the page after every action
   * `headless_browser_gif` frames, with that tool's marks, written to `<auditDir>/gifs` when the Session's turn ends,
   * after five idle minutes, and every 100 frames. Frames are kept on disk until written. A `jobApply` mount follows
   * the shared browser's setting.
   * @default false
   */
  autoGif?: boolean
  /**
   * Record what was typed as it is: every value as it is typed in the audit's DOM recording, password fields
   * included, and the text `headless_browser_type` typed in the audit's action labels and on GIF frames. Off, password
   * fields are masked, a field's value is recorded when the focus leaves it, and labels name only the target.
   * @default false
   */
  recordTypedText?: boolean
  /** Where audits are kept: each Session's actions and each page's DOM recording, and the automatic GIFs under `gifs/`. */
  auditDir?: string
  /**
   * Most megabytes the audits and automatic GIFs take together; past it the oldest are deleted, when an audit starts
   * or a GIF is written, until the rest fit. Recordings still being made are never deleted. Unset, nothing is deleted
   * by size.
   */
  auditMaxMB?: number
  /** Days an audit or automatic GIF is kept after its last action; unset, they are kept at any age. */
  auditMaxDays?: number
  /** Where teach recordings are kept, one bundle per recording. */
  recordingsDir?: string
  /** Base URL of the OpenAI-compatible API that transcribes a teach recording's narration. @default 'https://api.openai.com/v1' */
  transcribeBaseUrl?: string
  /** Transcription model; it must answer `verbose_json` with segment timestamps. @default 'whisper-1' */
  transcribeModel?: string
  /**
   * Name of the environment variable that holds the transcription API key; without it narration stays untranscribed.
   * @default 'OPENAI_API_KEY'
   */
  transcribeKeyEnv?: string
  /** Mount only the isolated, scoped job-application browser when specified. */
  jobApply?: JobApplyConfig
}

/** One of {@link STEALTH_CHANNELS}. */
export type StealthChannel = (typeof STEALTH_CHANNELS)[number]

/** One of {@link GPU_MODES}. */
export type GpuMode = (typeof GPU_MODES)[number]

/** Every configured matcher must pass; hosts and origins within one matcher are alternatives. */
export interface KeepaliveExpectation extends Record<string, unknown> {
  /** Exact final hostnames accepted instead of the default registrable domain. */
  readonly allowHosts?: string[]
  /** Exact final HTTP(S) origins accepted instead of the default registrable domain. */
  readonly allowOrigins?: string[]
  /** Final paths and path descendants that indicate a signed-out landing. */
  readonly forbidPath?: string[]
  /** Literal text that must appear in the visible page. */
  readonly expectText?: string
  /** Regular expression source that must match the visible page. */
  readonly expectRegex?: string
  /** Literal text that must not appear in the visible page. */
  readonly forbidText?: string
  /** Milliseconds to wait after load for required text; when omitted, check once. */
  readonly waitForTextMs?: number
}

/** One speed tier. */
export type HumanSpeed = typeof HUMAN_SPEEDS[number]

/** One audit mode. */
export type AuditMode = typeof AUDIT_MODES[number]

/** Trusted deployment configuration for the scoped application browser. */
export interface JobApplyConfig {
  /** Exact employer-facing PDF names mapped to trusted paths relative to the job clone. */
  uploadFiles: Record<string, string>
  /** Canonical job clone containing private PDFs and cover_letters/. */
  coverLetterRoot: string
  /**
   * Mount only the tools that look and navigate (open, tabs, resume, snapshot,
   * read, click, scroll, close): an inbox triage worker reads Handshake messages
   * but cannot type, upload, or fill a password. @default false
   */
  readOnly?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-headless-browser -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-hmr -->
<a id="deepseek-aidsh-hmr"></a>

## `@deepseek-ai/dsh-hmr`

- `refs`: `ChokidarOptions` (`chokidar`)
- `source`: [`packages/boot/hmr/src/index.ts`](../packages/boot/hmr/src/index.ts)

```ts config-catalog
/** Module roots and watcher timing, with Chokidar deployment options. */
export interface HmrConfig extends ChokidarOptions {
  /** Directory resolved against the owning context's base URL. */
  base?: string
  /** Module watch roots; an empty list leaves only explicit configuration watches. */
  root: string[]
  /** Milliseconds for combining module changes. */
  debounce: number
  /** Glob patterns excluded from module watching. */
  ignored: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-hmr -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-hooks-claude-code -->
<a id="deepseek-aidsh-hooks-claude-code"></a>

## `@deepseek-ai/dsh-hooks-claude-code`

- `inject`: `shell` · `agents` · `workingDirectory`
- `source`: [`packages/experimental/hooks-claude-code/src/index.ts`](../packages/experimental/hooks-claude-code/src/index.ts)

```ts config-catalog
/** Plugin config: where the CC hook config lives + substitution roots. */
export interface Config {
  /**
   * Path to a `hooks.json` or a settings file whose `hooks` key holds the config.
   * Process-level: read once at load, a relative path resolves against the process
   * launch cwd, so one config applies to the whole process.
   * TODO(per-session-hook-config): per-session discovery of a project-local
   * `hooks.json` from each `session/new.cwd`.
   */
  configPath: string
  /**
   * Replaces `${CLAUDE_PLUGIN_ROOT}` in command strings (the plugin's root dir).
   */
  pluginRoot?: string
  /**
   * Replaces `${CLAUDE_PROJECT_DIR}` in command strings AND is exported as the
   * `CLAUDE_PROJECT_DIR` env var for hook processes. When omitted, the env var
   * defaults per-run to the agent's current directory (the
   * same dir the hook runs in) — Claude Code always exports this var, and common
   * unmodified hooks reference `$CLAUDE_PROJECT_DIR` for project-relative paths.
   */
  projectDir?: string
  /** Default per-hook timeout in ms when a hook sets none (CC default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-hooks-claude-code -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-hooks-codex -->
<a id="deepseek-aidsh-hooks-codex"></a>

## `@deepseek-ai/dsh-hooks-codex`

- `inject`: `shell` · `agents` · `workingDirectory`
- `source`: [`packages/experimental/hooks-codex/src/index.ts`](../packages/experimental/hooks-codex/src/index.ts)

```ts config-catalog
/** Plugin config: where the Codex hooks.json lives + the model name for payloads. */
export interface Config {
  /**
   * Path to a Codex `hooks.json`. Process-level: read once at load, a relative
   * path resolves against the process launch cwd.
   * TODO(per-session-hook-config): per-session project-local discovery from each
   * `session/new.cwd`.
   */
  configPath: string
  /** The model name stamped on every payload (Codex includes `model` on each event). */
  model?: string
  /** Default per-hook timeout in ms when a hook sets none (Codex default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-hooks-codex -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-authentication-desktop -->
<a id="deepseek-aidsh-host-authentication-desktop"></a>

## `@deepseek-ai/dsh-host-authentication-desktop`

- `inject`: `connection` · `connection:authentication`
- `source`: [`packages/host/authentication-desktop/src/index.ts`](../packages/host/authentication-desktop/src/index.ts)

```ts config-catalog
/** In-memory startup input supplied by the Desktop process owner. */
export interface Config {
  /** Read the credential already validated on the private parent IPC channel. */
  readSecret: () => string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-authentication-desktop -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-authentication-token -->
<a id="deepseek-aidsh-host-authentication-token"></a>

## `@deepseek-ai/dsh-host-authentication-token`

- `inject`: `connection` · `connection:authentication` · `credentials`
- `refs`: `LogoutMode` (`@deepseek-ai/dsh-device-hub/types`)
- `source`: [`packages/host/authentication-token/src/index.ts`](../packages/host/authentication-token/src/index.ts)

```ts config-catalog
/** Default browser and API cookie lifetime. */
export interface Config {
  /** Absolute cookie lifetime in days; default 30. */
  cookieMaxAgeDays: number
  /** Whether Token revokes the selected device's browser credentials. Defaults to revoke. */
  browserLogout?: LogoutMode
  /** Optional stable name for this listener's credential directory when its port changes. */
  logoutRealm?: string
  /** Time to wait for graceful mux closure after Token commits a device revocation. */
  logoutCloseTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-authentication-token -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-directory-picker-browse -->
<a id="deepseek-aidsh-host-directory-picker-browse"></a>

## `@deepseek-ai/dsh-host-directory-picker-browse`

- `source`: [`packages/host/directory-picker-browse/src/index.ts`](../packages/host/directory-picker-browse/src/index.ts)

```ts config-catalog
/** Validated plugin configuration. */
export interface Config {
  /** Complete-result bound of one listing level; see {@link BrowseDirectoryPicker.Config}. */
  maxEntries: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-directory-picker-browse -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-frontend-static -->
<a id="deepseek-aidsh-host-frontend-static"></a>

## `@deepseek-ai/dsh-host-frontend-static`

- `inject`: `webServer` · `connection`
- `source`: [`packages/host/frontend-static/src/index.ts`](../packages/host/frontend-static/src/index.ts)

```ts config-catalog
/** Plugin config: the dist anchor. */
export interface Config {
  /** Absolute path of index.html inside the dist root. */
  distIndex: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-frontend-static -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-open-in-app -->
<a id="deepseek-aidsh-host-open-in-app"></a>

## `@deepseek-ai/dsh-host-open-in-app`

- `inject`: `webServer` · `subprocess`
- `source`: [`packages/host/open-in-app/src/index.ts`](../packages/host/open-in-app/src/index.ts)

```ts config-catalog
/** Open-in-app host configuration. */
export interface Config {
  /**
   * Per-command deadline in milliseconds for catalog-resolution host
   * commands (`xcode-select`, the Windows registry reads).
   */
  readonly probeTimeoutMs: number
  /**
   * Per-command deadline in milliseconds for icon-extraction host commands
   * (`plutil`/`sips` on macOS, the PowerShell extraction on Windows).
   */
  readonly iconTimeoutMs: number
  /**
   * Early-failure watch window per launch, in milliseconds: a launcher still
   * running when the window closes counts as launched and keeps running, so
   * this bounds how long the open route holds a successful launch, not how
   * long an application may live.
   */
  readonly launchWatchMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-open-in-app -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-product-telemetry-otel -->
<a id="deepseek-aidsh-host-product-telemetry-otel"></a>

## `@deepseek-ai/dsh-host-product-telemetry-otel`

- `inject`: `otel`
- `source`: [`packages/host/product-telemetry-otel/src/index.ts`](../packages/host/product-telemetry-otel/src/index.ts)

```ts config-catalog
/** Collector routing, application identity, and bounded in-memory batch settings. */
export interface Config {
  /** Full HTTP(S) logs URL. */
  endpoint: string
  /** Collector routing header. */
  channel: string
  /** Resource service.name supplied by the application composition. */
  serviceName: string
  /** Resource service.version supplied by the application composition. */
  serviceVersion: string
  /** Omit to honor OTEL_EXPORTER_OTLP_LOGS_COMPRESSION / OTEL_EXPORTER_OTLP_COMPRESSION. */
  compression?: 'none' | 'gzip'
  /** Maximum records per export; must not exceed maxQueueSize. */
  maxExportBatchSize: number
  /** Maximum queued records; the SDK drops new records when full. */
  maxQueueSize: number
  /** Delay before exporting a partial batch. */
  scheduledDelayMillis: number
  /** Exporter HTTP deadline, including SDK transient-error retries. */
  timeoutMillis: number
  /** Processor deadline for one batch export. */
  exportTimeoutMillis: number
  /** Drain deadline; expiry cancels pending exports before disposal completes. */
  shutdownTimeoutMillis: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-product-telemetry-otel -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-webserver -->
<a id="deepseek-aidsh-host-webserver"></a>

## `@deepseek-ai/dsh-host-webserver`

- `source`: [`packages/host/webserver/src/index.ts`](../packages/host/webserver/src/index.ts)

```ts config-catalog
/** Web server listen, TLS, and response-compression config. */
export interface Config {
  /**
   * Listen address: a concrete IPv4 or IPv6 literal of one local interface,
   * for example the container's own Pod address from `hostname -i`. A loopback
   * literal (any address in 127/8, `::1`, or a mapped form of either) keeps the
   * server on this machine; any other literal serves the network that address
   * belongs to, over plain HTTP unless `tls` is set. The unspecified address —
   * IPv4 any, IPv6 any, and the IPv4-mapped forms of IPv4 any — is rejected at
   * load: it would expose the port on every interface at once.
   */
  host: string
  /** Listen port; zero requests an OS-assigned port. */
  port: number
  /**
   * Serve HTTPS with this certificate and key instead of plain HTTP. Both files
   * are read once, before the listener binds: an unreadable or empty file,
   * invalid PEM, or a key that does not match the certificate rejects
   * initialization rather than falling back to HTTP. The material is never
   * re-read, so replacing a certificate takes a reload. Omitted or null listens
   * over plain HTTP.
   */
  tls?: TlsConfig
  /** Response compression for socket-backed HTTP requests. @default 'none' */
  compression?: 'none' | 'gzip'
  /** Gzip DEFLATE level from 0 through 9. @default 1 */
  compressionLevel?: number
  /** Minimum known response length eligible for gzip; unknown-length streams are eligible. @default 1024 */
  compressionThresholdBytes?: number
}

/**
 * TLS material for the HTTPS listener: one certificate chain file and the
 * private key file it pairs with. Both hold PEM text and both resolve against
 * the process working directory.
 */
export interface TlsConfig {
  /** Certificate chain file, leaf certificate first, PEM, no passphrase. */
  certFile: string
  /** Private key file for the chain's leaf certificate; unencrypted PEM. */
  keyFile: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-webserver -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-im -->
<a id="deepseek-aidsh-im"></a>

## `@deepseek-ai/dsh-im`

- `inject`: `satori` · `agents` · `sessions` · `sessionPersistence` · `storageDomain` · `attachments`
- `source`: [`packages/experimental/im/src/api.ts`](../packages/experimental/im/src/api.ts)

```ts config-catalog
/**
 * Deployment configuration of the IM host: the limits the store, the send pipeline and the `im_*` tools enforce.
 * Admission rules are not configured here; plugins provide them through `ctx.im.sources.provide`. The schemastery
 * value with the field defaults lives in `config.ts`.
 */
export interface ImConfig {
  /** Minimum age before settled records may expire, ms. */
  retentionMs: number
  /** Maximum retained message records per chat. */
  maxRecords: number
  /** Maximum UTF-8 bytes of one stored inbound record. */
  maxInputBytes: number
  /** Interval of the dispatch loop, delivery recovery and retention sweep, ms. */
  retryIntervalMs: number
  /** Deadline of one platform request this service makes (a message re-read, the text of a quoted reply), ms. */
  platformTimeoutMs: number
  /**
   * Delay in ms before logging a warning when the Loader composition has not settled and IM intake and delivery
   * recovery remain held (default 30 s).
   */
  compositionWarnMs: number
  /**
   * How long after start a pending message whose source is not registered stays pending, ms: plugins that provide
   * sources start after the host, and a message they admitted before a restart waits for its rule instead of settling
   * as `ignored`. Once the wait has passed, such a message settles as `ignored` with reason `source <id> removed`.
   */
  sourceWaitMs: number
  /** Inbound media admission: whether admitted images and files are downloaded for the model, and their bounds. */
  media: {
    /** Download admitted images and files so the model can read them; `false` keeps only their labels. */
    download: boolean
    /** Maximum bytes of one downloaded resource (default 10 MiB). */
    maxBytes: number
    /** Maximum resources downloaded for one message (default 9). */
    maxItems: number
    /** Deadline of the address lookup of one inbound fetch, and then of the fetch with its body, ms (default 30 s). */
    timeoutMs: number
    /**
     * Sources a received message may make this host fetch. A message is written by a chat member, not by the session
     * that reads it, so the two sources that reach past the platform are off by default.
     */
    source: {
      /** Accept a `file:` source, which names a path of this host the chat member chose (default off). */
      file: boolean
      /** Accept an http(s) source whose host is, or resolves to, a loopback, private, link-local or multicast
       * address (default off). */
      internal: boolean
    }
  }
  /** Outbound publication limits. */
  send: {
    /** Maximum bytes inlined for a media file of another execution world (default 10 MiB). */
    maxMediaBytes: number
    /** Deadline of one publication operation in milliseconds (default 30 s). */
    operationTimeoutMs: number
  }
  /** `im_*` tools (registered when the `tools` service exists). */
  tools: {
    /** Register only the read tools, so the session never publishes or records a task status. */
    readOnly: boolean
    /** Maximum UTF-8 bytes of one tool result text (default 64 KiB). */
    maxReadBytes: number
    /** Maximum messages of one `im_history` page (default 50). */
    maxHistoryItems: number
    /** Maximum members one `im_members` call lists, across platform pages (default 200). */
    maxMembers: number
    /** Maximum platform roster pages one `im_members` call reads before stopping (default 10). */
    maxMemberPages: number
    /**
     * Session-relative directory `im_read_file` writes a downloaded file into (default
     * `.dsh/im`); the path a chat file is staged at stays inside the working directory so
     * the model's own file tools and its subagents can read it.
     */
    fileDir: string
  }
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-im -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-im-session-commands -->
<a id="deepseek-aidsh-im-session-commands"></a>

## `@deepseek-ai/dsh-im-session-commands`

- `inject`: `im` · `commands` · `agents` · `storageDomain`
- `source`: [`packages/experimental/im-session-commands/src/config.ts`](../packages/experimental/im-session-commands/src/config.ts)

```ts config-catalog
/** Operator configuration of the slash commands: who may act, which names pass through, reply language, and receipt retention. */
export interface SessionCommandsConfig {
  /** `all` lets every sender act; `admins` restricts privileged commands to {@link admins}. */
  allow: SessionCommandAllow
  /**
   * Sender ids allowed to run privileged commands when `allow` is `admins`: a bare platform user id
   * (`ou_xxx`), or `botId|userId` to pin one platform.
   */
  admins: string[]
  /** Command names forwarded to the dsh command registry (`/compact` by default). */
  passthrough: string[]
  /** Session owners `/clear` and `/new` may reset (the default dispatch session is owned by `dispatcher`). */
  resettable: string[]
  /** Reply language; `zh` by default. */
  locale: SessionCommandsLocale
  /** How long recorded command receipts (`done` and `pending`) are kept before pruning (ms). */
  retentionMs: number
}

/** Who may run a privileged command (`/stop`, `/clear`, `/new`, passthrough). */
export type SessionCommandAllow = 'all' | 'admins'

/**
 * Reply strings of the session-commands plugin: every reply the plugin publishes goes through one table so an operator
 * can switch language with `config.locale` (`zh` by default).
 */

export type SessionCommandsLocale = 'zh' | 'en'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-im-session-commands -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-integrity-watch -->
<a id="deepseek-aidsh-integrity-watch"></a>

## `@deepseek-ai/dsh-integrity-watch`

- `source`: [`packages/fork/integrity-watch/src/index.ts`](../packages/fork/integrity-watch/src/index.ts)

```ts config-catalog
/** Settings. */
export interface Config {
  /** Turn the whole watch off. */
  enabled: boolean
  /** Directories the agent works in: their instruction files and skill directories are watched. */
  workspaces: string[]
  /** Seconds between scans. */
  intervalSec: number
  /** Tell the owner on WeChat when a target changes. */
  notify: boolean
  /** Fewest seconds between two notices; changes seen sooner wait for the next one. */
  minGapSec: number
  /** Notices in a day. */
  noticesPerDay: number
  /** Agent presets whose answers are checked for the persona's forbidden stock lines. */
  ticPresets: string[]
  /** Directory of the state files; defaults to `<DSH_HOME>/integrity-watch`. */
  stateDir?: string
  /** The memory file whose digest is checked against the memory history; defaults to `<DSH_HOME>/owner-memory/memory.jsonl`. */
  memoryFile?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-integrity-watch -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-jobs-local -->
<a id="deepseek-aidsh-jobs-local"></a>

## `@deepseek-ai/dsh-jobs-local`

- `source`: [`packages/jobs/jobs-local/src/index.ts`](../packages/jobs/jobs-local/src/index.ts)

```ts config-catalog
/** Configuration for the process-local job registry. */
export interface Config {
  /**
   * Maximum `running` plus `stopping` jobs per exact owner or in the shared unowned bucket;
   * omission defaults to 10.
   */
  maxConcurrentJobsPerOwner?: number
  /** Live ring retention per job in UTF-8 bytes; omission defaults to 262144. */
  retainBytes?: number
  /**
   * Ring retention kept after a job settles, in UTF-8 bytes; omission defaults to 16384.
   * Settlement keeps every byte the model cursor has not consumed on top of
   * this cap; the first terminal model read then trims to it.
   */
  settledRetainBytes?: number
  /** Poll interval for a job's pull sources, in milliseconds; omission defaults to 150. */
  pumpPollMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-jobs-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-latest-reminder -->
<a id="deepseek-aidsh-latest-reminder"></a>

## `@deepseek-ai/dsh-latest-reminder`

- `inject`: `agents`
- `source`: [`packages/context/latest-reminder/src/index.ts`](../packages/context/latest-reminder/src/index.ts)

```ts config-catalog
/** Reminder language and fallback zone. Invalid values fail plugin load. */
export interface Config {
  /** Language of the weekday and language segments. Omit to use the Host process language, or English when it has no entry. */
  language?: ReminderLanguage
  /** Zone of the date when the user input reports no browser zone. Omit to use the process zone. */
  timeZone?: string
}

/** One language the reminder can be written in. */
export type ReminderLanguage = typeof REMINDER_LANGUAGES[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-latest-reminder -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-linear -->
<a id="deepseek-aidsh-linear"></a>

## `@deepseek-ai/dsh-linear`

- `inject`: `mcpManager` · `systemPrompt`
- `source`: [`packages/connector/linear/src/index.ts`](../packages/connector/linear/src/index.ts)

```ts config-catalog
/** Linear MCP endpoint and tool loading for the managed server entry. */
export interface Config {
  /** Streamable HTTP MCP endpoint; defaults to Linear's hosted server. */
  url: string
  /** `on-demand` (default) keeps Linear's tools hidden from each agent until it loads them; `eager` sends all of them. */
  toolLoading: 'eager' | 'on-demand'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-linear -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-account -->
<a id="deepseek-aidsh-llm-deepseek-account"></a>

## `@deepseek-ai/dsh-llm-deepseek-account`

- `inject`: `llm` · `deepseekAuth`
- `refs`: [`ModelListingConfig`](../packages/llm/llm-deepseek/src/index.ts) · [`ModelOverride`](../packages/llm/llm-deepseek/src/index.ts) · [`ProtocolConfig`](../packages/llm/llm-deepseek/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/llm/llm-deepseek-account/src/config.ts`](../packages/llm/llm-deepseek-account/src/config.ts)

```ts config-catalog
/** Account route configuration; authentication comes exclusively from the account service. */
export interface Config extends Omit<ProtocolConfig, 'models'>, ModelListingConfig {
  /** Field overrides by model id, layered over the account listing and the built-in catalog. */
  modelOverrides: Volatile<Record<string, ModelOverride>>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-api-key -->
<a id="deepseek-aidsh-llm-deepseek-api-key"></a>

## `@deepseek-ai/dsh-llm-deepseek-api-key`

- `inject`: `llm` · `deepseekAuth`
- `refs`: [`ModelListingConfig`](../packages/llm/llm-deepseek/src/index.ts) · [`ProtocolConfig`](../packages/llm/llm-deepseek/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/llm/llm-deepseek-api-key/src/config.ts`](../packages/llm/llm-deepseek-api-key/src/config.ts)

```ts config-catalog
/** Messages configuration with a per-request API-key reference. */
export interface Config extends ProtocolConfig, ModelListingConfig {
  /** Credential reference resolved per request; defaults to DEEPSEEK_API_KEY. */
  apiKeyEnv: Volatile<string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-api-key -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-mock -->
<a id="deepseek-aidsh-llm-mock"></a>

## `@deepseek-ai/dsh-llm-mock`

- `inject`: `llm`
- `source`: [`packages/experimental/llm-mock/src/index.ts`](../packages/experimental/llm-mock/src/index.ts)

```ts config-catalog
/** Mock route settings. */
export interface Config {
  /** Text every model call returns. */
  reply: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-mock -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-pi-ai -->
<a id="deepseek-aidsh-llm-pi-ai"></a>

## `@deepseek-ai/dsh-llm-pi-ai`

- `inject`: `llm`
- `refs`: `Api` (`@earendil-works/pi-ai`) · `CacheRetention` (`@earendil-works/pi-ai`) · `ChatTemplateKwargValue` (`@earendil-works/pi-ai`) · `GoogleCompat` (`@earendil-works/pi-ai`) · `Model` (`@earendil-works/pi-ai`) · `ModelThinkingLevel` (`@earendil-works/pi-ai`) · `OpenAICompletionsCompat` (`@earendil-works/pi-ai`) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts) · `ThinkingBudgets` (`@earendil-works/pi-ai`) · `Transport` (`@earendil-works/pi-ai`) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/llm/llm-pi-ai/src/config.ts`](../packages/llm/llm-pi-ai/src/config.ts)

```ts config-catalog
/** Plugin configuration: the provider routes this instance owns. */
export interface Config {
  /**
   * pi-ai provider routes, keyed by provider. An empty (or omitted) dict is
   * the dormant settings-driven posture: the adapter mounts with no routes
   * and registers them the moment a settings section supplies profiles.
   */
  providers: Volatile<Record<string, PiAiProviderProfile>>
}

/** Configuration for one pi-ai provider route; the `providers` dict key IS the route. */
export interface PiAiProviderProfile {
  /** Credential reference (environment-variable name) resolved per request through `ctx.credentials`. */
  apiKeyEnv?: string
  /** Name shown by configuration surfaces; defaults to the route key. */
  displayName?: string
  /**
   * Wire protocol every model on this route speaks. Omission keeps each
   * installed catalog model's own protocol, which is why a catalog route needs
   * no protocol at all; a route the catalog does not ship must name one.
   */
  api?: string
  /** Endpoint for this route's models; defaults to the installed catalog's endpoint. */
  baseURL?: string
  /**
   * This route's model catalog. Omission serves the installed catalog for the
   * route unchanged; an explicit list replaces it, each entry defaulting its
   * unset fields from the installed model of the same id.
   */
  models?: PiAiModelProfile[]
  /**
   * Installed-catalog customizations by model id: each entry reshapes that
   * one model with the same fields a {@link models} entry takes, while the
   * rest of the catalog keeps serving untouched. Only meaningful on a catalog
   * route with no `models` list — `models` already replaces the catalog, so
   * an override beside it, on a route the catalog does not ship, or naming a
   * model the catalog does not describe is refused rather than skipped.
   */
  modelOverrides?: Record<string, PiAiModelOverride>
  /**
   * pi-ai wire-compatibility switches defaulting every model on this route
   * whose protocol declares them; each model's own `compat` overrides per
   * field. What neither sets keeps the installed catalog entry's value, then
   * pi-ai's own detection. A switch no model on the route could read is
   * refused rather than left looking applied.
   */
  compat?: PiAiCompatProfile
  /**
   * Context capacity for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 1,000,000). A guess by construction, so
   * a deployment whose gateway serves smaller models corrects it here.
   */
  defaultContextWindow?: number
  /**
   * Output capability for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 128,000). This sizes the model; it
   * never becomes a per-request cap on its own.
   */
  defaultMaxTokens?: number
  /**
   * Request modalities for a model this route lists that neither its entry's
   * {@link PiAiModelProfile.input} nor the installed catalog declares (default
   * `[text]`). A fallback like the capacities above, not an override: a
   * catalog model keeps the modalities the catalog records for it, and this
   * value never narrows one. A gateway serving vision models the catalog does
   * not describe declares `[text, image]` once here instead of on every entry.
   * Unlike an entry's list, this one may not be empty — nothing sits below it
   * to answer instead.
   */
  defaultInput?: PiAiModality[]
  /** Provider request headers, validated against Fetch when the profile resolves; Harness attribution wins reserved names. */
  headers?: Record<string, string>
  /** Provider-neutral pi-ai reasoning level. */
  reasoning?: ModelThinkingLevel
  /** Token budgets used by reasoning providers that support them. */
  thinkingBudgets?: ThinkingBudgets
  /** Prompt-cache retention preference. */
  cacheRetention?: CacheRetention
  /** Streaming transport preference. */
  transport?: Transport
  /** HTTP/provider SDK timeout in milliseconds. */
  timeoutMs?: number
  /** WebSocket connection timeout in milliseconds. */
  websocketConnectTimeoutMs?: number
  /** Maximum provider idle time while one stream read is outstanding. */
  streamIdleTimeoutMs?: number
  /**
   * Maximum base64-encoded image payload per request. When a request's
   * accumulated images exceed it, the oldest images are replaced by text
   * placeholders until the request fits, so a long session keeps completing
   * requests instead of being rejected by a request-size cap.
   */
  maxRequestImageBytes?: number
  /**
   * Maximum retained image occurrences per request. A request carrying more
   * fails with `IMAGE_OFFLOAD_REQUIRED` naming how many of the oldest
   * occurrences to offload.
   */
  maxRequestImages?: number
  /**
   * Oldest occurrences offloaded per count overflow (default 10, capped at
   * {@link maxRequestImages}); an explicit value must not exceed it. Larger
   * steps rewrite the request prefix less often.
   */
  imageOffloadCountQuantum?: number
  /** Fixed divisor of maxRequestImageBytes when allocating hard per-image budgets; independent of current image count. Default: 20. */
  requestImageBudgetCount?: number
  /** Total-pixel budget for each deterministic inline request version. */
  requestImagePixelBudget?: number
  /** Sets both request image limits in pixels. Omission uses the catalog width and height, defaulting each missing limit to 2000. */
  requestImageMaxDimension?: number
  /**
   * Hard per-image encoded-byte cap overriding the selected model's base64 budget.
   * The effective cap is the smaller of this value and the route's equal share of maxRequestImageBytes.
   * Omission uses the catalog budget converted to raw bytes, or 1 MiB without catalog metadata.
   */
  requestImageMaxBytes?: number
  /** Provider-owned model-request retry policy; omission uses normal mode with five retries. */
  retryPolicy?: RetryPolicyConfig
}

/** One configured model entry: an id plus the catalog fields it overrides. */
export interface PiAiModelProfile {
  /** Model id sent to the provider and accepted by {@link GenerateOptions.model}. */
  id: string
  /** Display name for selectors; defaults to the catalog name, then the id. */
  name?: string
  /** Maximum combined request and response context in tokens. */
  contextWindow?: number
  /**
   * Maximum output tokens. Configuring one also makes it this model's
   * per-request default; a value inherited from the installed catalog, or the
   * route's fallback, is the model's capability and never becomes a request
   * default on its own.
   */
  maxTokens?: number
  /**
   * Request modalities this model accepts. Absent — or empty, which describes
   * a model that accepts nothing and so states no answer either — keeps the
   * installed catalog entry's modalities, then the route's `defaultInput`.
   * Declaring images is what makes a hand-declared vision model usable, and
   * declaring text alone corrects a catalog model whose gateway does not serve
   * what the catalog records. This is a claim about the endpoint, not a check
   * of it: nothing interrogates a gateway for what it accepts, so a model
   * claiming images its endpoint refuses is refused by the provider instead,
   * mid-turn.
   */
  input?: PiAiModality[]
  /**
   * Selectable reasoning efforts. Absent inherits the installed catalog
   * entry's capability (a hand-declared model has none and does not reason);
   * `false` declares a non-reasoning model, which is how a profile strips
   * reasoning from a catalog model its gateway cannot serve; a non-empty dict
   * declares the offered levels and their wire spellings.
   */
  reasoningEfforts?: false | PiAiReasoningEfforts
  /** pi-ai wire-compatibility switches for this model, winning over the route's per field; one its protocol does not declare is refused. */
  compat?: PiAiCompatProfile
}

/**
 * Customization of one installed catalog model, keyed by its id in the
 * route's `modelOverrides` dict — the same fields a `models` entry may set,
 * with the id living in the key. Unlike a `models` list, overrides leave the
 * rest of the catalog serving untouched, which is what makes "correct one
 * model, keep the other thirty-seven" a three-line edit.
 */
export type PiAiModelOverride = Omit<PiAiModelProfile, 'id'>

/**
 * pi-ai wire-compatibility switches, set on the route (its models' default) or
 * per model (winning over the route, field by field).
 *
 * pi-ai decides each of these from the provider id and baseURL when no layer
 * sets it, and a private gateway's URL says nothing: for an endpoint it does
 * not recognize the detection answers as though it were OpenAI itself, which
 * is wrong for most OpenAI-compatible gateways. So every field here is one a
 * deployment must be able to state because nothing can infer it, while the
 * other fields pi-ai's catalog sets for a named vendor stay withheld.
 *
 * A field belongs to the protocols whose upstream compat type declares it: a
 * model-level switch its protocol does not take fails resolution, and a
 * route-level one skips past models it cannot fit. "The three Responses
 * protocols" below means `openai-responses`, `azure-openai-responses`, and
 * `openai-codex-responses`, which pi-ai gives one shared compat type, so a
 * switch settable on one is settable on all three.
 */
export interface PiAiCompatProfile {
  /** Whether the endpoint accepts `store`; `openai-completions`. */
  supportsStore?: boolean
  /**
   * Whether the endpoint accepts the `developer` role for the system prompt,
   * which pi-ai sends only to a reasoning model; `false` keeps `system`.
   * Unset, `openai-completions` sends `developer` only to `api.openai.com`
   * and the three Responses protocols send it to every endpoint.
   */
  supportsDeveloperRole?: boolean
  /** Whether the endpoint accepts `reasoning_effort`; `openai-completions`. */
  supportsReasoningEffort?: boolean
  /** Whether the endpoint accepts `stream_options: {include_usage: true}`; `openai-completions`. */
  supportsUsageInStreaming?: boolean
  /**
   * Whether streams include `finish_reason`; `false` lets pi-ai infer the
   * terminal reason when the stream ends; `openai-completions`.
   */
  supportsFinishReason?: boolean
  /** Which output-cap field the endpoint reads; `openai-completions`. */
  maxTokensField?: NonNullable<OpenAICompletionsCompat['maxTokensField']>
  /** Whether tool results must carry `name`; `openai-completions`. */
  requiresToolResultName?: boolean
  /** Whether a user message after tool results needs an assistant message between; `openai-completions`. */
  requiresAssistantAfterToolResult?: boolean
  /**
   * Whether a replayed assistant message without text, such as one carrying
   * only tool calls, sends `""` instead of `null` content; `openai-completions`.
   */
  requiresNonNullAssistantContent?: boolean
  /**
   * Whether a request without tools sends `"tools": []` once the conversation
   * holds tool calls or tool results; unset omits the field. Some proxies in
   * front of Anthropic, such as older LiteLLM versions, reject such a request
   * without it. `openai-completions`.
   */
  requiresToolsWithToolHistory?: boolean
  /** Whether thinking blocks must travel as text in `<thinking>` delimiters; `openai-completions`. */
  requiresThinkingAsText?: boolean
  /** Whether replayed assistant messages need an empty `reasoning_content` while reasoning is on; `openai-completions`. */
  requiresReasoningContentOnAssistantMessages?: boolean
  /** Reasoning parameter format the endpoint expects; `openai-completions`. */
  thinkingFormat?: PiAiThinkingFormat
  /**
   * Kwargs sent as `chat_template_kwargs`, which pi-ai reads only under the
   * two `chat-template` thinking formats; `openai-completions`. Nothing checks
   * that pairing: the format in force may come from the installed catalog
   * entry or from pi-ai's own baseURL detection, neither of which resolution
   * can read, so kwargs set beside another format are sent nowhere.
   */
  chatTemplateKwargs?: Record<string, PiAiChatTemplateKwarg>
  /** Arguments sent as `chat_template_args` under the `baseten` thinking format; `openai-completions`. */
  chatTemplateArgs?: Record<string, PiAiChatTemplateKwarg>
  /** Alias for `thinkingTokenBudgetField: "thinking_token_budget"`; an explicit field wins. `openai-completions`. */
  supportsThinkingTokenBudget?: boolean
  /** Request field carrying the reasoning budget from `thinkingBudgets`; omitted unless configured. `openai-completions`. */
  thinkingTokenBudgetField?: PiAiThinkingTokenBudgetField
  /** vLLM scheduler `priority`; lower runs earlier, and the server must enable priority scheduling. Omitted unless configured. */
  vllmPriority?: number
  /** Whether `openai-responses` accepts `max_output_tokens`; `false` omits it. Azure and Codex ignore this shared compat field. */
  supportsMaxOutputTokens?: boolean
  /**
   * Whether the endpoint accepts strict tool schemas; `openai-completions`,
   * the three Responses protocols, `bedrock-converse-stream`,
   * `mistral-conversations`, `google-generative-ai`, `google-vertex`.
   * Unset keeps the installed catalog entry's value; without one, the two
   * Google protocols decide from the model id and `mistral-conversations`
   * sends no strict tool.
   */
  supportsStrictMode?: boolean
  /**
   * How a Gemini model takes its thinking setting: `level` sends
   * `thinkingLevel` (Gemini 3 and later, Gemma 4) and `budget` sends
   * `thinkingBudget` in tokens (Gemini 2.5). Unset keeps the installed catalog
   * entry's value; without one, pi-ai decides from the model id and sends a
   * budget to `gemini-helium`, whose id names no version.
   * `google-generative-ai`, `google-vertex`.
   */
  thinkingConfig?: PiAiGoogleThinkingConfig
  /**
   * Whether function calls and their results must carry the tool call id, as
   * Gemini 3 and later require. Unset keeps the installed catalog entry's
   * value; without one, pi-ai decides from the version in the model id.
   * `google-generative-ai`, `google-vertex`.
   */
  requiresToolCallId?: boolean
  /** Prompt-cache marker convention; `openai-completions`. */
  cacheControlFormat?: NonNullable<OpenAICompletionsCompat['cacheControlFormat']>
  /**
   * When the request carries `prompt_cache_key`: `enabled` sends it whenever
   * caching is active, `disabled` never sends it, and `auto` keeps the
   * protocol's default, which on `openai-completions` sends it only to
   * `api.openai.com` or under long cache retention. `openai-completions`,
   * `openai-responses`, and `azure-openai-responses`; Codex ignores this
   * shared compat field and always sends the key.
   */
  promptCacheKeyMode?: PiAiPromptCacheKeyMode
  /**
   * Whether the endpoint accepts long prompt-cache retention;
   * `openai-completions`, the three Responses protocols, `anthropic-messages`.
   */
  supportsLongCacheRetention?: boolean
  /** Whether the endpoint accepts per-tool `eager_input_streaming`; `anthropic-messages`. */
  supportsEagerToolInputStreaming?: boolean
  /** Whether the endpoint accepts `cache_control` on tool definitions; `anthropic-messages`. */
  supportsCacheControlOnTools?: boolean
  /** Whether the endpoint accepts the `temperature` request field; `anthropic-messages`. */
  supportsTemperature?: boolean
  /** Whether to force adaptive thinking regardless of model id; `anthropic-messages`. */
  forceAdaptiveThinking?: boolean
  /** Whether to replay an empty thinking signature instead of converting thinking to text; `anthropic-messages`. */
  allowEmptySignature?: boolean
  /** Whether the endpoint accepts Anthropic strict tool schemas; `anthropic-messages`. */
  supportsStrictTools?: boolean
  /**
   * Whether the endpoint continues Anthropic message threads, where a request
   * carrying a Session id sends only the messages after the previous reply.
   * Unset, pi-ai uses threads for a `baseURL` on `api.anthropic.com` and for
   * no other endpoint; `anthropic-messages`.
   */
  supportsMessageThreads?: boolean
  /**
   * Whether the endpoint reads a `system` message placed after the first user
   * message. `true` sends later system prompts as `system` messages in history
   * order; `false` sends each as a user message wrapped in `<system-reminder>`.
   * Unset keeps the installed catalog entry's value, and is `false` for a model
   * the catalog does not list. `anthropic-messages`.
   */
  supportsMidConvoSystemMessages?: boolean
  /**
   * Whether the endpoint accepts `tool_addition` and `tool_removal` blocks.
   * `true` keeps the request's `tools` list unchanged when tools change during
   * a conversation and sends each change in a later `system` message; the
   * endpoint must then also accept the `inline-tools-2026-09-15` beta. Takes
   * effect only beside `supportsMidConvoSystemMessages: true`. `false` sends
   * the current tools in `tools` on every request. Unset keeps the installed
   * catalog entry's value, and is `false` for a model the catalog does not
   * list. `anthropic-messages`.
   */
  supportsMidConvoToolChanges?: boolean
}

/** One request modality a pi-ai model may accept. */
export type PiAiModality = Model<Api>['input'][number]

/**
 * Selectable reasoning efforts for one model: each key is a level the model
 * offers (and selectors show), and its value is the wire spelling dispatch
 * sends for it. Declaring `off` states that the model can turn reasoning off;
 * it alone may leave its value empty. What a request that names no effort
 * then carries is pi-ai's decision per protocol. The Responses protocols send
 * `reasoning.effort: "none"` and Anthropic Messages sends `thinking: {type:
 * "disabled"}` with `off` declared, and no reasoning parameter without it.
 * Chat Completions sends nothing unless `compat.thinkingFormat` selects a
 * vendor form: `deepseek` and `openrouter` send their off instruction only
 * with `off` declared, while `zai`, `qwen`, and `qwen-chat-template` send
 * theirs either way. Gemini sends a zero thinking budget, or the lowest level
 * for a model that takes levels and declares no `off`. Every other declared
 * level must name a wire value. A level absent from the dict is not offered.
 */
export type PiAiReasoningEfforts = Partial<Record<ModelThinkingLevel, string | null>>

/** One reasoning-dispatch wire format a profile may name. */
export type PiAiThinkingFormat = NonNullable<OpenAICompletionsCompat['thinkingFormat']>

/** One `chat_template_kwargs` or `chat_template_args` value: a literal or a placeholder. */
export type PiAiChatTemplateKwarg = string | number | boolean | null | PiAiChatTemplatePlaceholder

/** The reasoning-budget field spellings pi-ai accepts. */
export type PiAiThinkingTokenBudgetField = NonNullable<OpenAICompletionsCompat['thinkingTokenBudgetField']>

/** The thinking controls pi-ai sends to a Gemini model. */
export type PiAiGoogleThinkingConfig = NonNullable<GoogleCompat['thinkingConfig']>

/** The conditions under which pi-ai sends `prompt_cache_key`. */
export type PiAiPromptCacheKeyMode = NonNullable<OpenAICompletionsCompat['promptCacheKeyMode']>

/** A template value that dispatch fills from the request's thinking state. */
export interface PiAiChatTemplatePlaceholder {
  /** Thinking state whose value dispatch sends in this entry's place. */
  $var: PiAiChatTemplateVar
  /** Whether dispatch leaves the entry out while thinking is off. */
  omitWhenOff?: boolean
}

/** The request-state placeholders a `chat_template_kwargs` value may name. */
export type PiAiChatTemplateVar = Extract<ChatTemplateKwargValue, object>['$var']
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-pi-ai -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-replay -->
<a id="deepseek-aidsh-llm-replay"></a>

## `@deepseek-ai/dsh-llm-replay`

- `inject`: `llm`
- `refs`: [`LlmModelBadge`](../packages/llm/llm/src/index.ts) · [`ModelModality`](../packages/llm/llm/src/index.ts) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts) · [`SystemPromptUpdate`](../packages/llm/llm/src/index.ts) · [`ToolUpdate`](../packages/llm/llm/src/index.ts)
- `source`: [`packages/test-support/llm-replay/src/index.ts`](../packages/test-support/llm-replay/src/index.ts)

```ts config-catalog
/** Plugin config: the {@link ReplayConfig} inputs, each defaulting to its `DSH_SNAPSHOT_*` env var in `apply`. */
export interface Config {
  /** Override the fixture path; defaults to `$DSH_SNAPSHOT_FILE`. */
  file?: string
  /** Override the sidecar path; defaults to `$DSH_SNAPSHOT_OVERRIDE`. */
  overrideFile?: string
  /**
   * Override the child-log paths; defaults to `$DSH_SNAPSHOT_CHILD_FILES` (a
   * path-separator-delimited list). Each is a recorded subagent session log for
   * a nested-agent scenario; absent/empty for a single-session scenario.
   */
  childFiles?: string[]
  /** Optional replay-only provider catalog; absent or empty selects catch-all waterfall replay. */
  providers?: ReplayProviderConfig[]
  /** Optional per-chunk pacing delay in ms (see {@link ReplayConfig.paceMs}); absent keeps burst yield. */
  paceMs?: number
}

/** One provider route exposed by the replay adapter. */
export interface ReplayProviderConfig {
  /** Provider route used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Advisory models exposed to replay scenarios that exercise discovery. */
  models?: ReplayModelConfig[]
  /** Optional provider-owned retry policy used by assembled recovery snapshots. */
  retryPolicy?: RetryPolicyConfig
}

/** One model exposed by a replay-only provider catalog. */
export interface ReplayModelConfig {
  /** Model id used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Optional selector description. */
  description?: string
  /** Optional positive integer context capacity published by the replay adapter. */
  contextWindow?: number
  /** Optional declared input modalities, so a scenario can exercise capability gates (e.g. image-capable `read_image`). */
  inputModalities?: readonly ModelModality[]
  /**
   * Optional per-request output cap the replay route materializes when callers
   * omit one, so replay reconstructs the request header a live catalog produced.
   */
  defaultMaxTokens?: number
  /**
   * Optional flat visual-token price the replay route declares for every
   * retained request image, so keyless scenarios exercise route-priced
   * request pressure; each occurrence is priced at this value plus its
   * request-preview handle text. Requires {@link inputModalities} to include
   * `image` — a text-only route never sends visual tokens. Absent declares
   * no image pricing.
   */
  imageRequestTokens?: number
  /** Optional reasoning-effort ids from least to greatest selectable effort. */
  reasoningEfforts?: string[]
  /**
   * Optional effort materialized when callers omit one; must appear in
   * {@link reasoningEfforts} or call resolution rejects the route.
   */
  defaultReasoningEffort?: string
  /** Optional in-history system prompt replacement for a keyless replay route. */
  systemPromptUpdate?: SystemPromptUpdate
  /** Optional mid-conversation tool declaration mode for a keyless replay route. */
  toolUpdate?: ToolUpdate
  /** Optional selector badge the replay catalog advertises, so keyless Web scenarios render one. */
  badge?: LlmModelBadge
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-replay -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-retry -->
<a id="deepseek-aidsh-llm-retry"></a>

## `@deepseek-ai/dsh-llm-retry`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/llm/llm-retry/src/index.ts`](../packages/llm/llm-retry/src/index.ts)

```ts config-catalog
/** This policy executor has no config; providers own `retryPolicy`. */
export type Config = Readonly<Record<string, never>>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-retry -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-lsp-stdio -->
<a id="deepseek-aidsh-lsp-stdio"></a>

## `@deepseek-ai/dsh-lsp-stdio`

- `inject`: `fs` · `lsp` · `subprocess`
- `source`: [`packages/lsp/lsp-stdio/src/index.ts`](../packages/lsp/lsp-stdio/src/index.ts)

```ts config-catalog
/** Plugin configuration: provider id → local language-server configuration. */
export interface Config {
  /** Non-empty table of stable provider ids to independent local server configurations. */
  servers: Record<string, LspLocalServerConfig>
}

/** One configured local language server and its host bounds. */
export interface LspLocalServerConfig {
  /** Executable to spawn (absolute, or resolved on PATH at load). */
  command: string
  /** Lowercase leading-dot extension → LSP language id (e.g. `{ '.ts': 'typescript' }`). */
  extensionToLanguage: Record<string, string>
  /** Arguments passed to the executable (no shell). Default `[]`. */
  args?: string[]
  /** Extra env vars merged on top of the scrubbed ambient env. Default `{}`. */
  env?: Record<string, string>
  /** Static `initialize` options forwarded to the server. Default `null`. */
  initializationOptions?: unknown
  /** Static answer to every `workspace/configuration` item. Default `null`. */
  configuration?: unknown
  /** Largest single framed message accepted from the server (bytes). Default 16000000. */
  maxMessageBytes?: number
  /** Largest stderr tail retained for diagnostics (bytes). Default 1000000. */
  maxStderrBytes?: number
  /** Largest source file this host will open (bytes). Default 4000000. */
  maxDocumentBytes?: number
  /** Graceful `shutdown`/`exit` budget before escalation (ms). Default 5000. */
  shutdownTimeoutMs?: number
  /** Request-cancel and SIGTERM→SIGKILL grace (ms). Default 2000. */
  killGraceMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-lsp-stdio -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-mcp-client -->
<a id="deepseek-aidsh-mcp-client"></a>

## `@deepseek-ai/dsh-mcp-client`

- `inject`: `tools`
- `source`: [`packages/mcp/mcp-client/src/index.ts`](../packages/mcp/mcp-client/src/index.ts)

```ts config-catalog
/** Configuration for one stdio or Streamable HTTP MCP server. */
export type Config = StdioConfig | StreamableHttpConfig

/** Config for connecting to an MCP server via a spawned child process over stdio. */
export interface StdioConfig {
  /** Selects child-process stdio transport. */
  transport: 'stdio'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique among live mcp-client instances in the same registration scope.
   */
  serverName: string
  /** Executable used to start the server. */
  command: string
  /** Arguments passed directly, without shell interpolation. */
  args: string[]
  /** Extra env vars merged on top of scrubbed ambient env. */
  env: Record<string, string>
  /** Working directory for the child process. */
  cwd: string
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Optional budget for one connection attempt plus its initial tool sync, in milliseconds. */
  startupTimeoutMs?: number
  /** Budget for transport closure and local cleanup, in milliseconds (default 5000). */
  closeTimeoutMs: number
  /** Resolve `${credential:…}` in transport strings at runtime and redact resolved values from diagnostics (default false). */
  expandTemplates: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions; longer instructions are cut to fit (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
  /** `on-demand` lists the server's tools for agents to load instead of registering them (default `eager`). */
  toolLoading: 'eager' | 'on-demand'
  /** Maximum characters of each tool's summary in an on-demand server's prompt catalog (default 160). */
  catalogDescriptionMaxLength: number
}

/** Config for connecting to an MCP server over Streamable HTTP (SSE). */
export interface StreamableHttpConfig {
  /** Optional per-entry OAuth identity; passive connections never start browser authorization. */
  oauth?: McpOAuthConfig
  /** Selects Streamable HTTP transport. */
  transport: 'streamable-http'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique among live mcp-client instances in the same registration scope.
   */
  serverName: string
  /** MCP endpoint URL. */
  url: string
  /** Additional headers attached to MCP requests. */
  headers: Record<string, string>
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Optional budget for one connection attempt plus its initial tool sync, in milliseconds. */
  startupTimeoutMs?: number
  /** Budget for transport closure and local cleanup, in milliseconds (default 5000). */
  closeTimeoutMs: number
  /** Resolve `${credential:…}` in transport strings at runtime and redact resolved values from diagnostics (default false). */
  expandTemplates: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions; longer instructions are cut to fit (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
  /** `on-demand` lists the server's tools for agents to load instead of registering them (default `eager`). */
  toolLoading: 'eager' | 'on-demand'
  /** Maximum characters of each tool's summary in an on-demand server's prompt catalog (default 160). */
  catalogDescriptionMaxLength: number
}

/** Automatic reconnect policy for one MCP server connection. */
export interface ReconnectConfig {
  /** Reconnect automatically after a lost connection (default true). */
  enabled?: boolean
  /** First reconnect delay in milliseconds; doubles per consecutive failed attempt (default 500). */
  initialDelayMs?: number
  /** Backoff ceiling in milliseconds; also the uptime after which the attempt budget resets (default 30000). */
  maxDelayMs?: number
  /** Consecutive failed attempts per outage before giving up for good (default 10). */
  maxAttempts?: number
}

/** One server's credential identity and authorization budgets. */
export interface McpOAuthConfig {
  /** Stable `mcp-client/<id>` credential-record address, unique per managed entry. */
  credentialKey: string
  /** Pre-registered public client; omission enables explicit dynamic registration. */
  clientId?: string
  /** Requested scope; omission uses the server's challenge. */
  scope?: string
  /** Deadline for each authorization-server request, in milliseconds (default 10000). */
  requestTimeoutMs: number
  /** Deadline through the browser callback and token exchange, in milliseconds (default 600000). */
  authorizationTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-mcp-client -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-mcp-manager -->
<a id="deepseek-aidsh-mcp-manager"></a>

## `@deepseek-ai/dsh-mcp-manager`

- `inject`: `tools`
- `refs`: [`McpOAuthConfigInput`](../packages/mcp/mcp-client/src/index.ts) · [`ReconnectConfig`](../packages/mcp/mcp-client/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/mcp/mcp-manager/src/index.ts`](../packages/mcp/mcp-manager/src/index.ts)

```ts config-catalog
/** Manager configuration with live server entries. */
export interface Config {
  /** Managed servers keyed by `serverName`. */
  servers: Volatile<Record<string, McpManagedServerEntry>>
}

/**
 * One managed server entry. Deliberately flat rather than a per-transport
 * union: the manager's write-time validation owns the per-transport field
 * rules, and its refusals name the offending field where a union's shape error
 * would not.
 */
export interface McpManagedServerEntry {
  /** Optional OAuth configuration; each entry owns a distinct stable credential key, and the MCP client host resolves the rest. */
  oauth?: McpOAuthConfigInput
  /** Which transport the instance uses. */
  transport: 'stdio' | 'streamable-http'
  /** stdio: executable used to start the server; `''` while unset. */
  command: string
  /** stdio: arguments passed without shell interpolation. */
  args: string[]
  /** stdio: extra child environment; values may use `${credential:…}` templates. */
  env: Record<string, string>
  /** stdio: working directory for the child process. */
  cwd: string
  /** streamable-http: MCP endpoint URL; `''` while unset. */
  url: string
  /** streamable-http: extra request headers; values may use templates. */
  headers: Record<string, string>
  /** Durable intent: whether the entry asks for a running instance. */
  enabled: boolean
  /** Per-tool-call timeout override in milliseconds; omission uses the mcp-client default. */
  toolCallTimeoutMs?: number
  /** Per-attempt startup budget in milliseconds; the manager schema defaults to 30000. */
  startupTimeoutMs: number
  /** Cleanup budget override in milliseconds; omission uses the mcp-client default. */
  closeTimeoutMs?: number
  /** Reconnect policy; the MCP client host validates it, and omission uses the mcp-client defaults. */
  reconnect?: ReconnectConfig
  /** `on-demand` keeps the server's tools out of every tool list until an agent loads them; default `eager`. */
  toolLoading: 'eager' | 'on-demand'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-mcp-manager -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-message-feedback -->
<a id="deepseek-aidsh-message-feedback"></a>

## `@deepseek-ai/dsh-message-feedback`

- `inject`: `sessions` · `sessionProjections`
- `source`: [`packages/feedback/message-feedback/src/index.ts`](../packages/feedback/message-feedback/src/index.ts)

```ts config-catalog
/** Required deployment policy for optional notes. */
export interface Config {
  /** Maximum UTF-8 byte length accepted for one note. */
  readonly maxNoteBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-message-feedback -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-notify-learning -->
<a id="deepseek-aidsh-notify-learning"></a>

## `@deepseek-ai/dsh-notify-learning`

- `source`: [`packages/fork/notify-learning/src/index.ts`](../packages/fork/notify-learning/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /**
   * `learn` (at the root): the capture, the nightly pass, the rules block, `ctx.notifyLearning`.
   * `tools` (inside a preset): the rule tools.
   */
  mode: 'learn' | 'tools'
  /** Learn mode: `false` stops the capture and the passes and keeps the rules out of every prompt; the files stay. */
  enabled: boolean
  /** Learn mode: directory of `exchanges.json`, `rules.json`, `history.jsonl`, `raw/`; defaults to `<DSH_HOME>/notify-learning`. */
  dir?: string
  /** Learn mode: owner relay channel whose Sessions' answers reach the owner. */
  channel: string
  /** Learn mode: agent presets whose proactive turns get the rules block. */
  presets: string[]
  /** Learn mode: presets among `presets` that mount the tools row, so their block names the tools. */
  toolPresets: string[]
  /** Learn mode: IANA zone of the pass's day and hour and of the notice's dates. */
  timeZone: string
  /** Learn mode: local hour at or after which the day's pass runs. */
  hour: number
  /** Learn mode: hours after a message during which the owner's turns count as reactions to it. */
  windowHours: number
  /** Learn mode: owner turns kept per message. */
  maxReplies: number
  /** Learn mode: messages kept open at most. */
  maxExchanges: number
  /** Learn mode: messages one pass reads at most. */
  maxBatch: number
  /** Learn mode: different exchanges that must agree before a rule is learned. */
  minExchanges: number
  /** Learn mode: days a reaction counts toward a rule. */
  clueDays: number
  /** Learn mode: rules kept at most. */
  maxRules: number
  /** Learn mode: clues kept at most. */
  maxClues: number
  /** Learn mode: owner quotes kept per rule. */
  maxEvidence: number
  /** Learn mode: tell the owner what a pass changed. */
  notify: boolean
  /** Learn mode: provider of the pass's model call; with `model`, replaces the profile's default route. */
  provider?: string
  /** Learn mode: model of the pass's call. */
  model?: string
  /** Learn mode: output tokens of the pass's call at most. */
  maxOutputTokens: number
  /** Learn mode: raw model answers kept. */
  rawKept: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-notify-learning -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-notion -->
<a id="deepseek-aidsh-notion"></a>

## `@deepseek-ai/dsh-notion`

- `inject`: `mcpManager` · `systemPrompt`
- `source`: [`packages/connector/notion/src/index.ts`](../packages/connector/notion/src/index.ts)

```ts config-catalog
/** Notion MCP endpoint and tool loading for the managed server entry. */
export interface Config {
  /** Streamable HTTP MCP endpoint; defaults to Notion's hosted server. */
  url: string
  /** `on-demand` (default) keeps Notion's tools hidden from each agent until it loads them; `eager` sends all of them. */
  toolLoading: 'eager' | 'on-demand'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-notion -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-nyx-device -->
<a id="deepseek-aidsh-nyx-device"></a>

## `@deepseek-ai/dsh-nyx-device`

- `inject`: `agents`
- `source`: [`packages/fork/nyx-device/src/index.ts`](../packages/fork/nyx-device/src/index.ts)

```ts config-catalog
/** Link timing and flow control. */
export interface Config {
  /** How often the device sends `heartbeat`, in milliseconds. */
  heartbeatMs: number
  /** Silence after which the Host drops a link, in milliseconds. */
  deadlineMs: number
  /** Longest `line` of one uplink `channel-data` item in UTF-8 bytes; the stream's uplink capacity can lower it. */
  maxLineBytes: number
  /** Uplink `channel-data` items the device may have unacknowledged. */
  window: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-nyx-device -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-office-kit -->
<a id="deepseek-aidsh-office-kit"></a>

## `@deepseek-ai/dsh-office-kit`

- `source`: [`packages/document/office-kit/src/index.ts`](../packages/document/office-kit/src/index.ts)

```ts config-catalog
/** Provider concurrency and kit rendering/font configuration. */
export interface Config {
  /** Maximum simultaneous conversions; queued callers remain cancellable. */
  maxConcurrentConversions: number
  /** Maximum metadata-only jobs awaiting source admission. */
  maxQueuedJobs: number
  /** Maximum outstanding conversion readers. */
  maxReaders: number
  /** Maximum reserved bytes across admitted source reads and conversions. */
  maxSourceBytes: number
  /** Maximum concurrent background jobs; zero refuses speculative work. */
  maxBackgroundConversions: number
  /** Maximum retained content-addressed outputs. */
  maxCachedEntries: number
  /** Maximum retained output bytes. */
  maxCachedBytes: number
  /** Maximum retained source-version aliases to cached content. */
  maxSourceEntries: number
  /** Absolute directory for converted and recalculated files, with one subdirectory per Session. */
  outputDirectory: string
  /** Milliseconds a converted or recalculated file is kept. */
  outputRetentionMs: number
  /** Maximum bytes across retained converted and recalculated files; the oldest leave first. */
  maxOutputStoreBytes: number
  /**
   * Milliseconds per remote authorization, admitted remote source read, and conversion, excluding queue waits.
   * One Poppler rendering shares its conversion deadline across all processes.
   */
  timeoutMs: number
  /** Maximum authorized source bytes. */
  maxInputBytes: number
  /** Maximum complete PDF, converted, or recalculated file bytes. */
  maxOutputBytes: number
  /** Image resolution in DPI of PDF exports; `renderImages()` takes its resolution from each request's `dpi`. */
  maxImageResolution: number
  /** Maximum OOXML ZIP entries. */
  maxArchiveEntries: number
  /** Maximum total declared uncompressed OOXML bytes. */
  maxUncompressedBytes: number
  /** Absolute font roots; omission uses the kit's platform defaults. */
  fontDirectories?: string[]
  /** Ordered font-family preference groups; omission retains the kit defaults. */
  fontFallbacks?: string[][]
  /** Maximum physical font files indexed by each converter. */
  maxFontFiles: number
  /** Maximum individual font-file bytes. */
  maxFontFileBytes: number
  /** Maximum original font bytes loaded for a conversion. */
  maxLoadedFontBytes: number
  /**
   * Image rendering backends tried in order for requests without `renderer`, per input type. Each list is nonempty
   * and duplicate-free.
   */
  renderers: {
    /** Order for every input except PDF; excludes `poppler`, which renders only PDF. */
    office: DocumentRenderer[]
    /** Order for PDF input. */
    pdf: DocumentRenderer[]
  }
  /** Poppler executables used by the `poppler` renderer. */
  poppler: {
    /** `pdftoppm` executable: a bare name looked up on the subprocess provider's PATH, or an absolute path there. */
    pdftoppm: string
    /** `pdfinfo` executable: a bare name looked up on the subprocess provider's PATH, or an absolute path there. */
    pdfinfo: string
  }
}

/**
 * Image rendering backend: `libreoffice` renders every image input in the provider's LibreOffice Kit converter;
 * `poppler` renders PDF only, through short-lived `pdfinfo` and `pdftoppm` subprocesses.
 */
export type DocumentRenderer = 'libreoffice' | 'poppler'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-office-kit -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-otel -->
<a id="deepseek-aidsh-otel"></a>

## `@deepseek-ai/dsh-otel`

- `source`: [`packages/telemetry/otel/src/index.ts`](../packages/telemetry/otel/src/index.ts)

```ts config-catalog
/** Probe budgets for cached execution-environment snapshots. */
export interface Config {
  /** One-time shell executable probe budget in milliseconds. Defaults to 5000. */
  probeTimeoutMs?: number
  /** Maximum collected bytes per probe output stream. Defaults to 4096. */
  probeMaxOutputBytes?: number
  /** Delay before retrying a failed shell probe. Defaults to 30000. */
  probeRetryIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-otel -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-owner-memory -->
<a id="deepseek-aidsh-owner-memory"></a>

## `@deepseek-ai/dsh-owner-memory`

- `inject`: `tools`
- `source`: [`packages/fork/owner-memory/src/config.ts`](../packages/fork/owner-memory/src/config.ts)

```ts config-catalog
/** Memory file and context budget. */
export interface Config {
  /** Absolute path of the memory file; defaults to `<DSH_HOME>/owner-memory/memory.jsonl`. */
  file?: string
  /** Cap on the memory block, in bytes. */
  maxBytes?: number
  /**
   * Hold a protected write (`instructions`, `preferences`, `identity`) until the owner approves it
   * when the turn was not the owner's alone, refuse to forget a protected entry then, and show
   * `identity` entries only as a count. Off keeps each entry's `source`, `session`, and `origin` and the notices, but no holds.
   * `OWNER_MEMORY_HOLD=0` in the environment turns it off whatever the configuration says.
   */
  hold?: boolean
  /** Tell the owner on WeChat about protected writes, one merged notice per turn. */
  notify?: boolean
  /** Notices the owner gets in a day; further writes are still recorded in the history. */
  noticesPerDay?: number
  /**
   * Feedback mode, for the Bilibili persona presets (`up`, `bili`): no memory block and no tools; the Host puts the
   * owner's keep/delete verdicts on that scope's replies in front of each root Session as examples of tone.
   */
  feedbackScope?: FeedbackScope
}

/** A persona whose replies are reviewed. */
export type FeedbackScope = typeof FEEDBACK_SCOPES[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-owner-memory -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-owner-relay -->
<a id="deepseek-aidsh-owner-relay"></a>

## `@deepseek-ai/dsh-owner-relay`

- `source`: [`packages/fork/owner-relay/src/index.ts`](../packages/fork/owner-relay/src/index.ts)

```ts config-catalog
/** Host configuration of the dedicated job-lead route. */
export interface Config {
  /** Seed ID of a persistent root Session on the job-lead preset; omitted disables routing. */
  jobLeadSessionId?: string
  /** UTF-8 byte cap for a forwarded job-lead text, including the truncation marker. */
  jobLeadMaxForwardBytes?: number
  /** After the job lead's new or changed owner items reach the main agent, later ones wait this long and go together. */
  jobLeadOwnerCoalesceMs?: number
  /** The job lead had no running turn this long: its changed report summary goes to the main agent. */
  jobLeadQuietMs?: number
  /** The longest a changed job-lead summary waits for the lead to go quiet before it goes anyway. */
  jobLeadDigestMaxMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-owner-relay -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-owner-signature -->
<a id="deepseek-aidsh-owner-signature"></a>

## `@deepseek-ai/dsh-owner-signature`

- `inject`: `tools` · `agents`
- `source`: [`packages/fork/owner-signature/src/index.ts`](../packages/fork/owner-signature/src/index.ts)

```ts config-catalog
/** Settings; every field is checked when the plugin loads. */
export interface Config {
  /** SSH public keys (`ssh-ed25519 <base64>`) whose signatures can make an envelope valid. */
  allowedSigners: string[]
  /** SSHSIG namespaces a signature may be made for. */
  namespaces: string[]
  /** sha256 hex digests of signatures the owner withdrew (armored block, trimmed); an envelope carrying one is `revoked`. */
  revokedSignatures: string[]
  /** Characters of an envelope's body the tool shows. */
  previewChars: number
  /** Envelopes the tool reports from one text; the rest are counted. */
  maxEnvelopes: number
  /** Longest text, in characters, the tool checks. */
  maxTextChars: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-owner-signature -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-permission-presets -->
<a id="deepseek-aidsh-permission-presets"></a>

## `@deepseek-ai/dsh-permission-presets`

- `inject`: `shell` · `approval` · `sessions` · `agents` · `sessionProjections`
- `refs`: [`ApprovalPolicy`](subsystems/approval.zh.md) · [`SandboxMode`](subsystems/sandbox.zh.md) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/interaction/permission-presets/src/index.ts`](../packages/interaction/permission-presets/src/index.ts)

```ts config-catalog
/** The {@link PermissionPresetService} config: preset table, composition default, and confirmation opt-outs. */
export interface Config {
  /**
   * The preset table: name → knob bundle. Defaults to `workspace-write`
   * (workspace-write + ask) and `danger-full-access` (danger-full-access +
   * never). The names `custom` and `auto` are reserved for derived state and
   * the Auto mode integration respectively.
   */
  presets: Record<string, PresetSpec>
  /**
   * Default for new sessions. When omitted, the preset matching the composed
   * sandbox and approval defaults is used. May name a dynamically contributed
   * preset such as `auto`; when that integration is absent, it falls back to
   * the composed default.
   */
  defaultPreset: Volatile<string | undefined>
  /**
   * Preset ids whose GUI risk confirmation dialog is skipped. Persisted on the
   * permission namespace so any gated mode can opt out of repeated prompts.
   */
  skipConfirmations: Volatile<string[]>
}

/** One preset's sandbox/approval bundle and optional client presentation. */
export interface PresetSpec {
  /** The `sandbox/mode` value the preset writes through. */
  sandbox: SandboxMode
  /** The `approval/policy` value the preset writes through. */
  approval: ApprovalPolicy
  /** The display label a client shows for this preset; the raw table key when omitted. */
  name?: string
  /** One user-facing sentence on what the preset means; omitted when not configured. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-permission-presets -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-persona -->
<a id="deepseek-aidsh-persona"></a>

## `@deepseek-ai/dsh-persona`

- `inject`: `systemPrompt`
- `source`: [`packages/preset/persona/src/index.ts`](../packages/preset/persona/src/index.ts)

```ts config-catalog
/** Plugin config: the persona text this composition contributes. */
export interface Config {
  /**
   * Persona prose rendered as the `deployment:persona-prefix` section. A template:
   * complete `{{…}}` groups interpolate strictly against registered prompt
   * variables. Empty text drops the section at render, matching the registry.
   */
  prefix: string
  /**
   * Persona suffix template rendered after first-party guidance. Omitted or empty
   * text shadows the deployment suffix away; interpolation is strict.
   */
  suffix?: string
  /** Make the prefix the complete system prompt, suppressing the suffix and every other section. */
  complete?: boolean
  /** Suppress dynamic runtime-context snapshots for this persona's agent scope. */
  includeRuntimeContext?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-persona -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plan-mode -->
<a id="deepseek-aidsh-plan-mode"></a>

## `@deepseek-ai/dsh-plan-mode`

- `inject`: `tools` · `systemPrompt` · `sessionProjections` · `agents`
- `source`: [`packages/plan/plan-mode/src/index.ts`](../packages/plan/plan-mode/src/index.ts)

```ts config-catalog
/** Deployment-owned plan guidance. */
export interface PlanModeConfig {
  /** Guidance rendered as the `plan:policy` prompt section while plan mode is active. */
  section: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plan-mode -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plugin-manager -->
<a id="deepseek-aidsh-plugin-manager"></a>

## `@deepseek-ai/dsh-plugin-manager`

- `inject`: `loader` · `profileContext`
- `refs`: [`NpmFileSource`](subsystems/boot.zh.md)
- `source`: [`packages/boot/plugin-manager/src/index.ts`](../packages/boot/plugin-manager/src/index.ts)

```ts config-catalog
/** The pnpm executable, registries, and limits for diagnostics, lookups and connection checks. */
export interface Config {
  /** The pnpm executable name or path; resolved through `PATH` like the `dsh plugin` command. */
  pnpmCommand?: string
  /** Maximum retained package-operation diagnostic bytes. */
  outputBytes?: number
  /** Maximum time to wait for another process's profile package operation. */
  lockWaitMs?: number
  /** Bound on one registry lookup an inspection runs, in milliseconds. */
  inspectTimeoutMs?: number
  /** Maximum duration of the GitHub repository connection check before installation, in milliseconds. */
  githubConnectionTimeoutMs?: number
  /** Maximum duration of each HTTP(S) and SSH access probe of a self-hosted Git repository before installation, in milliseconds. */
  gitTransportTimeoutMs?: number
  /** Maximum time one captured package run may print nothing before the manager terminates it, in milliseconds. */
  idleTimeoutMs?: number
  /** The registry lookups and installations ask first, as an http(s) URL; absent, the one pnpm's own configuration names. */
  registry?: string
  /**
   * Registries asked in turn, as http(s) URLs, while the one before is unreachable or holds no copy of the package.
   * A registry outside this set and `registry` is asked alone, and so is the one pnpm's own configuration names
   * unless that is npm's own registry or one of these.
   */
  fallbackRegistries?: string[]
  /** How many of the newest versions above the installed one a version listing reads and returns. */
  versionListLimit?: number
  /** How many single-version registry lookups a version listing runs at once. */
  versionLookupConcurrency?: number
  /** Largest bundle detail document, and largest locale file read for one, in bytes. */
  detailMaxBytes?: number
  /** Largest image served beside a bundle detail document, in bytes. */
  detailImageMaxBytes?: number
  /** Deadline of one npm file CDN request for an offered bundle's detail document. */
  detailFetchTimeoutMs?: number
  /** npm file CDNs that offered bundles are read from, in order; a read's `npmFileSources` moves the CDNs it names first. */
  detailNpmFileSources?: NpmFileSource[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plugin-manager -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plugin-market -->
<a id="deepseek-aidsh-plugin-market"></a>

## `@deepseek-ai/dsh-plugin-market`

- `inject`: `pluginManager`
- `refs`: [`NpmFileSource`](subsystems/boot.zh.md) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/boot/plugin-market/src/index.ts`](../packages/boot/plugin-market/src/index.ts)

```ts config-catalog
/** Index sources and fetch limits. */
export interface Config {
  /** Index URLs in display order; Settings and `setIndexes` write this field without remounting the service. */
  indexes: Volatile<string[]>
  /** Deadline for an HTTP index or detail file request, including its body. */
  fetchTimeoutMs: number
  /** Largest accepted index body in bytes. */
  maxBytes: number
  /** Lifetime of a successfully read index document, a detail read result, and a repository's default-branch commit. */
  cacheTtlMs: number
  /** Largest detail document in bytes. */
  detailMaxBytes: number
  /** Largest image beside a detail document in bytes. */
  detailImageMaxBytes: number
  /** Largest amount in bytes one Git command adds to a partial clone; a repository whose fetch adds more is not read. */
  detailRepositoryMaxBytes: number
  /** Largest total size of the partial clones; least recently used ones are deleted beyond it. */
  detailCacheMaxBytes: number
  /** Directory of the partial clones, relative to the profile directory; absent means `.plugin-market/repositories`. */
  detailCacheDir?: string
  /** Deadline for a Git index read and for each Git command used to read an index or plugin details. */
  detailGitTimeoutMs: number
  /** npm file CDNs read in order; a read's `npmFileSources` moves the CDNs it names first. */
  detailNpmFileSources: NpmFileSource[]
  /** Hosts serving the GitLab repository files API. */
  detailGitlabHosts: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plugin-market -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plugin-package-inventory-deepseek -->
<a id="deepseek-aidsh-plugin-package-inventory-deepseek"></a>

## `@deepseek-ai/dsh-plugin-package-inventory-deepseek`

- `inject`: `agents` · `deepseekLlmApiExtensions` · `loader`
- `source`: [`packages/llm/plugin-package-inventory-deepseek/src/index.ts`](../packages/llm/plugin-package-inventory-deepseek/src/index.ts)

```ts config-catalog
/** Plugin-package request contribution configuration. */
export interface Config {
  /** Contribute `dsh_plugin_packages` to official DeepSeek requests. Defaults to `true`. */
  enabled?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plugin-package-inventory-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-presence -->
<a id="deepseek-aidsh-presence"></a>

## `@deepseek-ai/dsh-presence`

- `inject`: `storageDomain`
- `source`: [`packages/fork/presence/src/index.ts`](../packages/fork/presence/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** IANA zone of the owner; the window and the manual times are read in it. */
  timeZone: string
  /** Daily fallback window, used when no Focus signal is fresh; the Settings page can replace it. */
  window: QuietWindow
  /** Hours a Focus signal holds without a newer one before the window decides again (the watcher sends a heartbeat every 30 minutes). */
  focusFreshHours: number
  /** Hours an asleep Focus signal holds when its off signal never arrives. */
  sleepMaxHours: number
  /** Hours a Settings button holds when it names no end. */
  manualMaxHours: number
  /** Globs of the event kinds that are sent while the owner sleeps. */
  urgentKinds: string[]
}

/** Daily fallback window, in the owner's time zone; it wraps past midnight when `start` is later than `end`. */
export interface QuietWindow {
  /** Whether the window applies at all. */
  readonly enabled: boolean
  /** `HH:MM`, 24-hour. */
  readonly start: string
  /** `HH:MM`, 24-hour. */
  readonly end: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-presence -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-provider-balance -->
<a id="deepseek-aidsh-provider-balance"></a>

## `@deepseek-ai/dsh-provider-balance`

- `inject`: `credentials` · `connection`
- `source`: [`packages/fork/provider-balance/src/index.ts`](../packages/fork/provider-balance/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** Providers to query; a source whose key reference is unset is skipped. */
  sources: BalanceSource[]
  /** How long an answer is served from cache, in milliseconds. */
  cacheMs: number
  /** Deadline of one provider request, in milliseconds. */
  timeoutMs: number
}

/** One configured balance source. */
export interface BalanceSource {
  /** Which provider endpoint to query. */
  kind: BalanceSourceKind
  /** Credential reference holding the provider key (the Models page's `apiKeyEnv`). */
  keyRef: string
  /** Name shown on the provider's row. */
  label: string
}

/** Providers with a balance or quota endpoint. */
export type BalanceSourceKind = 'deepseek' | 'opencode-go'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-provider-balance -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-ptc-runtime-node -->
<a id="deepseek-aidsh-ptc-runtime-node"></a>

## `@deepseek-ai/dsh-ptc-runtime-node`

- `inject`: `fs` · `subprocess` · `sandbox` · `sandboxPolicy`
- `source`: [`packages/ptc-runtime/ptc-runtime-node/src/config.ts`](../packages/ptc-runtime/ptc-runtime-node/src/config.ts)

```ts config-catalog
/** Deployment-varying runtime bounds and launch choices. */
export interface Config {
  /** Worker invocation in the subprocess world; omitted selects the local carrier. */
  launch?: LaunchConfig
  /**
   * Restrict the program-visible API surface in scoped REPL execution by
   * exposing only ECMAScript built-ins, standard timers, `console`, `inspect`, `Image`, and host bindings,
   * rejecting `import`/`import()` (unless satisfied by a runner `ProgramImportHandler`), and disabling
   * string/Wasm code generation. This is not a security isolation boundary
   * (host functions share the process, and OS file/process access is enforced by `sandbox`).
   */
  disableNodeApi?: boolean
  /** Default elapsed deadline, including nested tool and approval waits. */
  timeoutMs?: number
  /** Maximum numeric elapsed budget accepted by resolve. */
  maxTimeoutMs?: number
  /** Combined serialized output and completion or diagnostic cap; terminal data takes priority over captured output. */
  maxOutputBytes?: number
  /** V8 old-generation heap limit in MiB; native allocations are excluded. */
  maxOldGenerationSizeMb?: number
  /** Maximum control message, outstanding binding-argument and queued control-output bytes. */
  maxMessageBytes?: number
  /** Maximum simultaneous host binding calls accepted from a program. */
  maxPendingCalls?: number
  /** Time to wait for cooperative stop acknowledgment before terminating the process. */
  stopGraceMs?: number
  /** Managed process termination and output-drain grace in milliseconds. */
  graceMs?: number
  /** Removed; only the former default `'persistent-in-memory'` is accepted as a no-op. */
  executionMode?: 'persistent-in-memory'
  /** Removed; only the former default `false` is accepted as a no-op. */
  scriptPersistence?: false
  /** Removed; only the former default `true` is accepted as a no-op. */
  replScoped?: true
}

/** Deployment-owned worker invocation in the subprocess execution world. */
export type LaunchConfig = {
  /** Start a separately installed Node executable and JavaScript bootstrap. */
  kind: 'node-script'
  /** Executable name or path resolved by the subprocess provider. */
  executable: string
  /** Absolute preinstalled bootstrap; omitted maps this package's bootstrap into the execution world. */
  bootstrapPath?: string
} | {
  /** Start the private PTC worker embedded in a packaged executable. */
  kind: 'embedded'
  /** Packaged executable name or path resolved by the subprocess provider. */
  executable: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-ptc-runtime-node -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-pwsh-local -->
<a id="deepseek-aidsh-pwsh-local"></a>

## `@deepseek-ai/dsh-pwsh-local`

- `inject`: `subprocess`
- `refs`: [`LocalShellConfig`](../packages/shell/shell-local/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/shell/pwsh-local/src/index.ts`](../packages/shell/pwsh-local/src/index.ts)

```ts config-catalog
/** Validated plugin configuration with live command budgets. */
export interface Config extends LocalShellConfig {
  /**
   * Explicit pwsh executable. When omitted, well-known Windows install
   * locations and PATH entries are probed in order (PowerShell 7 install,
   * PATH entries such as the Microsoft Store install, then Windows
   * PowerShell 5.1), falling back to a bare `pwsh` resolved through PATH.
   */
  pwshPath: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-pwsh-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-pwsh-sandbox -->
<a id="deepseek-aidsh-pwsh-sandbox"></a>

## `@deepseek-ai/dsh-pwsh-sandbox`

- `inject`: `subprocess` · `sandbox` · `sandboxPolicy`
- `refs`: [`LocalConfig`](#deepseek-aidsh-pwsh-local)
- `source`: [`packages/shell/pwsh-sandbox/src/index.ts`](../packages/shell/pwsh-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@deepseek-ai/dsh-sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The
 * runner choice is likewise the `ctx.sandbox` provider's config, not this
 * executor's.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-pwsh-sandbox -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-qq -->
<a id="deepseek-aidsh-qq"></a>

## `@deepseek-ai/dsh-qq`

- `inject`: `sessionController` · `permissionPresets` · `sessionTitle` · `credentials` · `storageDomain`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/fork/qq/src/index.ts`](../packages/fork/qq/src/index.ts)

```ts config-catalog
/** Channel configuration. */
export interface Config {
  /** WebSocket address of the protocol end (NapCat's OneBot server); it must be on this machine or the tailnet. The recorder connects. */
  url: string
  /** Name of the recorder's secret holding the protocol end's access token. */
  tokenEnv: string
  /**
   * Group numbers to record. Empty records nothing; messages of every other group are dropped on arrival. Volatile: the
   * Settings page's QQ section adds and removes groups at run time and the recorder follows without a restart.
   */
  groups: Volatile<string[]>
  /** Ignored: the recorder owns its data directory (`QQ_RECORDER_DATA_DIR` in its declaration). */
  dataDir?: string
  /** The qq-recorder service this plugin talks to. */
  recorder: {
    /** Unix socket of the recorder; defaults to `<DSH_HOME>/run/qq-recorder.sock`. */
    socket?: string
    /** Credential holding the bearer token shared with the recorder. */
    tokenEnv: string
    /** Deadline of one request, in milliseconds. */
    timeoutMs: number
  }
  /** Image downloads: what is fetched, from where, and how much is kept. Applied by the recorder. */
  media: {
    /** Download the images of recorded messages. */
    images: Volatile<boolean>
    /** Largest image downloaded, in bytes. */
    maxImageBytes: Volatile<number>
    /** Stop downloading once the downloads together reach this many bytes. */
    maxTotalBytes: Volatile<number>
    /** Delete downloads of messages older than this many days; 0 keeps them. 30 by default. */
    retainDays: Volatile<number>
    /** Hosts media may be fetched from, as suffixes. */
    hostSuffixes: Volatile<string[]>
    /** Deadline of one download, in milliseconds. */
    timeoutMs: Volatile<number>
  }
  /** Keep voice messages. */
  voice: {
    /** Fetch the audio of voice messages. */
    download: Volatile<boolean>
    /** Largest audio kept, in bytes. */
    maxBytes: Volatile<number>
  }
  /** Voice transcription. The recorder does not transcribe yet; `enabled` is refused at load. */
  asr: {
    /** Transcribe voice messages. Refused at load: the recorder keeps the audio and does not transcribe it. */
    enabled: Volatile<boolean>
  }
  /** How long raw messages are kept. Digests are not affected and can be deleted by group or date. */
  retention: {
    /** Delete messages (text, raw segments, media rows) older than this many days; 0 keeps them. 30 by default. */
    textDays: Volatile<number>
  }
  /** Drop the text and files of a message its sender recalled. */
  honorRecall: Volatile<boolean>
  /** Fetch what was missed while disconnected. Applied by the recorder. */
  backfill: {
    /** Fetch history after each connection. */
    enabled: Volatile<boolean>
    /** Messages fetched per group at most. 20 by default: one small page. */
    maxMessages: Volatile<number>
    /** Groups caught up per connection at most; the next connection continues with the following ones. 5 by default. */
    maxGroups: Volatile<number>
    /** Pause between two groups' backfills, in milliseconds, plus up to half as much again of jitter. 5000 by default. */
    gapMs: Volatile<number>
    /** A connection made less than this long after the previous one dropped fetches nothing; 0 never skips. 30 minutes by default. */
    skipWithinMs: Volatile<number>
    /** A backfill runs at most this often, also across recorder restarts; 0 never holds one back. 30 minutes by default. */
    minIntervalMs: Volatile<number>
  }
  /** Sending to a group. Refused: the recorder has no send endpoint, so `enabled` fails the load. */
  send: {
    /** Allow sending at all. Refused at load. */
    enabled: boolean
    /** Groups sending would be allowed in. Unused while sending is refused. */
    groups: string[]
    /** Seconds between two sends to one group. Unused while sending is refused. */
    minIntervalSec: number
    /** Sends per group per day. Unused while sending is refused. */
    maxPerDay: number
  }
  /** Scheduled digests of the recorded groups, made by one-turn Sessions. */
  digest: {
    /** Digest each recorded group on a schedule. */
    enabled: boolean
    /** Hours between digests of one group. */
    everyHours: number
    /** A group with fewer new messages than this waits for the next round. */
    minMessages: number
    /** Characters of transcript per model call; a longer backlog is cut into several calls. */
    maxPromptChars: number
    /** Model calls one group may use in one round. */
    maxCallsPerRound: number
    /** Show members to the model, and so in the digests, as stable aliases (`群友#a3f9`), never names or QQ numbers. */
    aliasMembers: boolean
    /** Ask for the section on what members know or argued, by alias. Off by default: no per-member profiles. */
    profiles: boolean
    /** Digests kept per group; the oldest are deleted when a new one is stored. */
    keepPerGroup: number
    /** Longest digest stored, in characters. */
    maxDigestChars: number
    /**
     * Pictures of one transcript chunk attached to the digest prompt at most (the newest ones, when the route reads images;
     * otherwise their `[图片#ref]` tags stay as text); 0 attaches none. They go to the model only and are never stored.
     */
    maxImages: Volatile<number>
    /** Tool calls (`qq_digest_write`, `qq_group_note`) one digest Session may make, refused ones included. 12 by default. */
    maxToolCalls: number
    /** Archive each digest Session when its turn ends, so it does not fill the sidebar (its log stays). True by default. */
    archiveSessions: boolean
    /**
     * Keep one Session per recorded group across rounds, condensed by the preset's compaction, and replace it every
     * `retention.textDays` days; false runs a new one-shot Session per round. True by default.
     */
    resident: boolean
    /** Provider route of the digest Session's model; the profile's default when omitted. */
    provider?: string
    /** Model id on that route; the profile's default when omitted. */
    model?: string
    /** Agent preset of the digest Session; the bundle defines `qq-digest` with a persona and no tools. */
    agentPreset: string
    /** Permission preset set on the digest Session. */
    permissionPreset: string
    /** Absolute working directory of the digest Sessions. */
    workspacePath: string
    /** IANA zone the transcript's times are written in. */
    timeZone: string
    /** How long to wait for one model call, in milliseconds. */
    timeoutMs: number
  }
  /** Tell the owner when the protocol end has been unreachable this long, in milliseconds; 0 turns it off. */
  offlineNoticeMs: Volatile<number>
  /**
   * A connection made less than this long after the previous one was last alive skips the group list and the backfill.
   * The recorder keeps the time on disk, so it holds across a recorder restart; 0 never skips. 10 minutes by default.
   */
  reconnectQuietMs: Volatile<number>
  /**
   * While an outage lasts, remind the owner again after this long, in milliseconds; 0 never repeats. What was told is kept
   * in this plugin's storage, so a reload or deploy in the middle of an outage does not tell again. 24 hours by default.
   */
  offlineRepeatMs: Volatile<number>
  /** Where the Settings page lives, quoted in the owner notice (the event service's address); unset names the page without a link. */
  settingsUrl: Volatile<string | undefined>
  /** The login door: the window onto NapCat's login that the Settings page's QQ section uses. The recorder asks it. */
  login: {
    /** Ask the door at all. */
    enabled: boolean
    /** The door's address; it must be on this machine or the tailnet. */
    url: string
    /** Deadline of one call to the door, in milliseconds. */
    timeoutMs: number
  }
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-qq -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-qqbot -->
<a id="deepseek-aidsh-qqbot"></a>

## `@deepseek-ai/dsh-qqbot`

- `inject`: `storageDomain` · `sessionController` · `permissionPresets` · `sessionTitle` · `credentials`
- `source`: [`packages/fork/qqbot/src/index.ts`](../packages/fork/qqbot/src/index.ts)

```ts config-catalog
/** Channel configuration. */
export interface Config {
  /** Name of the credential (`$DSH_HOME/.env` variable or stored credential) holding the bot's AppID. */
  appIdEnv: string
  /** Name of the credential holding the bot's AppSecret. */
  appSecretEnv: string
  /** Who is answered. */
  allow: AllowConfig
  /** Chat Session settings. */
  session: SessionConfig
  /** Code points per QQ message; longer answers are split. */
  maxMessageChars: number
  /** Messages one answer may be split into (QQ allows five replies to one inbound message). */
  maxReplyParts: number
  /** Messages one peer may send per minute before the rest are dropped. */
  perPeerPerMinute: number
  /** How long a private message keeps its reply window open, in milliseconds. */
  c2cReplyWindowMs: number
  /** How long a group message keeps its reply window open, in milliseconds. */
  groupReplyWindowMs: number
  /** Tell the owner (through `ctx.ownerNotifier`) when a sender outside the allowlist writes, so its openid can be added. */
  notifyUnknown: boolean
  /** Credential re-check period while the AppID or AppSecret is missing, in milliseconds. */
  credentialPollMs: number
}

/** Who may talk to the bot: openids QQ assigned, listed here. Both lists start empty, so nobody gets an answer. */
export interface AllowConfig {
  /** `user_openid`s whose private messages are answered. */
  users: string[]
  /** `group_openid`s whose @ messages are answered, from any member. */
  groups: string[]
}

/** How a peer's chat Session is created. */
export interface SessionConfig {
  /** Absolute directory the chat Sessions work in; created before every forwarded message. */
  workspacePath: string
  /** Agent preset of the chat Sessions; the bundle defines `qqbot` with a persona and no shell, file, or web tools. */
  agentPreset: string
  /** Permission preset applied when a chat Session is created. */
  permissionPreset: string
  /** Session title prefix; the peer's short id follows. */
  titlePrefix: string
  /** IANA time zone sent with every prompt. */
  timeZone: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-qqbot -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-read-aloud -->
<a id="deepseek-aidsh-read-aloud"></a>

## `@deepseek-ai/dsh-read-aloud`

- `inject`: `textToSpeech` · `typert` · `sessions` · `sessionPersistence`
- `source`: [`packages/experimental/read-aloud/src/index.ts`](../packages/experimental/read-aloud/src/index.ts)

```ts config-catalog
/** Pacing of one reading; both values trade cost after an early stop against the number of requests. */
export interface Config {
  /** Estimated spoken length, in seconds, of the text one synthesis request carries. */
  segmentSeconds: number
  /** The Client requests the next segment once this many seconds of received audio, or fewer, remain unplayed. */
  dispatchBelowSeconds: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-read-aloud -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-reasoning-loop-guard -->
<a id="deepseek-aidsh-reasoning-loop-guard"></a>

## `@deepseek-ai/dsh-reasoning-loop-guard`

- `inject`: `llm`
- `source`: [`packages/fork/reasoning-loop-guard/src/index.ts`](../packages/fork/reasoning-loop-guard/src/index.ts)

```ts config-catalog
/** Thresholds, counted per response. */
export interface Config {
  /** Finished reasoning blocks with no visible text that end a response still showing only reasoning. */
  maxEmptyReasoningBlocks: number
  /** Finished reasoning blocks, empty or not, that end a response still showing only reasoning. */
  maxReasoningBlocks: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-reasoning-loop-guard -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-remote-config -->
<a id="deepseek-aidsh-remote-config"></a>

## `@deepseek-ai/dsh-remote-config`

- `inject`: `storageDomain`
- `source`: [`packages/boot/remote-config/src/config.ts`](../packages/boot/remote-config/src/config.ts)

```ts config-catalog
/** Request limits and completion-based refresh scheduling. */
export interface Config {
  /** HTTP(S) endpoint without embedded credentials. */
  endpoint: string
  /** Interval after a successful retrieval. */
  refreshIntervalMs: number
  /** Failure delays in order; the last delay repeats. */
  retryIntervalsMs: number[]
  /** Symmetric fractional jitter applied to refresh and retry delays. */
  jitterRatio: number
  /** Deadline spanning connection, headers and the complete response body. */
  timeoutMs: number
  /** Maximum decompressed response bytes before parsing. */
  maxResponseBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-remote-config -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-repeat-tool-reminder -->
<a id="deepseek-aidsh-repeat-tool-reminder"></a>

## `@deepseek-ai/dsh-repeat-tool-reminder`

- `source`: [`packages/guard/repeat-tool-reminder/src/index.ts`](../packages/guard/repeat-tool-reminder/src/index.ts)

```ts config-catalog
/**
 * Plugin config, validated by the same-named schemastery schema plus the
 * load-time checks in `apply` (misconfiguration fails loud: an empty
 * `thresholds` list, a non-integer, a value below 2, or a duplicate throws at
 * plugin load, never a silent fall-back). `include`/`exclude`/`restartCountAfter` entries are
 * `*`-wildcard predicates over tool names at call time, not references to
 * registry entries — a pattern matching no currently registered tool is valid
 * (`exclude: [mcp_*]` must stay legal in a deployment that loads no MCP tools).
 */
export interface Config {
  /** Consecutive-repeat counts that trigger a reminder (default `[3, 5, 8]`). */
  thresholds?: number[]
  /** Tool-name patterns to track; empty means every tool is tracked. */
  include?: string[]
  /** Tool-name patterns transparent to the chain (neither count nor reset). */
  exclude?: string[]
  /**
   * Tool-name patterns whose successful calls end the chain without counting,
   * such as waits and job reads that observe changing state, so repeating them
   * or repeating a call between them is not reported. Matched before
   * `include`/`exclude`; a failed call is counted like any other call.
   */
  restartCountAfter?: string[]
  /**
   * Maximum characters of canonical arguments quoted in the DETAILED reminder
   * (default 500). Large payloads (a `write` body, a long command) would
   * otherwise ride into the next request unbounded — precisely in a loop
   * scenario; the cap bounds the reminder, never the detection (the chain key
   * always compares the FULL canonical string).
   */
  argumentsPreviewChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-repeat-tool-reminder -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-restart-drain -->
<a id="deepseek-aidsh-restart-drain"></a>

## `@deepseek-ai/dsh-restart-drain`

- `inject`: `agents` · `sessionController` · `storageDomain`
- `source`: [`packages/fork/restart-drain/src/index.ts`](../packages/fork/restart-drain/src/index.ts)

```ts config-catalog
/** Settings of the drain and the resume. */
export interface Config {
  /** Longest a drain lasts before it releases itself, in milliseconds; longer than the deploy's wait for turns. */
  ttlMs: number
  /** Longest `commit` waits for turns its ending sets moving (parents of ended subagents) to reach a boundary. */
  settleMs: number
  /** Tools whose call waits on a subagent: a parent with only these in flight on parked children is `waiting`. */
  delegationTools: string[]
  /**
   * Tools whose call waits for inbox input such as a child's result: a parent in one counts as delegating, and after
   * the commit it gets an empty message, so the call returns and the turn reaches its boundary.
   */
  waitTools: string[]
  /** Pause after the start before recorded Sessions are continued, so the rest of the profile finishes mounting. */
  resumeDelayMs: number
  /** Attempts to continue one recorded Session while the process cannot load it yet. */
  resumeAttempts: number
  /** Pause between those attempts. */
  resumeRetryMs: number
  /** How long a finished record is kept for the deploy's report. */
  retainMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-restart-drain -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sandbox-local -->
<a id="deepseek-aidsh-sandbox-local"></a>

## `@deepseek-ai/dsh-sandbox-local`

- `source`: [`packages/sandbox/sandbox-local/src/index.ts`](../packages/sandbox/sandbox-local/src/index.ts)

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * Override the runner argv; bwrap-compatible profile arguments are appended. A
   * non-empty override asserts full enforcement and skips built-in selection and
   * probing. A runner that starts but refuses its profile must be identifiable by
   * {@link runnerFailureSignatures}. Consumers classify a spawn rejection only after
   * confirming the workdir is usable. `ENOENT` or `EACCES` identifies the runner when
   * `error.path` equals argv[0] and `error.syscall` is `spawn` or `spawn <runner>`, or
   * when `error.path` is absent and `error.syscall` is exactly `spawn <runner>`.
   */
  runnerCommand?: string[]
  /**
   * Case-insensitive stderr substrings emitted when a configured
   * {@link runnerCommand} refuses its profile before executing the wrapped
   * command. Required and non-empty with `runnerCommand`; rejected without
   * it. Each entry is a non-empty, single-line, case-insensitive substring
   * covering the executable runner's own failure dialect.
   */
  runnerFailureSignatures?: string[]
  /** Positive timeout for each functional probe; zero would mean unbounded to Node. */
  probeTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sandbox-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sandbox-policy -->
<a id="deepseek-aidsh-sandbox-policy"></a>

## `@deepseek-ai/dsh-sandbox-policy`

- `inject`: `sessionProjections`
- `refs`: [`SandboxMode`](subsystems/sandbox.zh.md)
- `source`: [`packages/sandbox/sandbox-policy/src/index.ts`](../packages/sandbox/sandbox-policy/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the deployment's sandbox default. All optional — `Config`
 * supplies the defaults (`mode: 'read-only'` is the fail-safe default; a
 * deployment that wants a workspace-writable agent opts in explicitly). The
 * runner choice is NOT here (it is the `ctx.sandbox` provider's config), nor
 * is any per-family knob: this is the one shared policy home.
 */
export interface Config {
  /** File-sandbox mode a session starts from (default: `read-only`). */
  mode?: SandboxMode
  /**
   * Absolute fallback root for agentless calls and, without the working-directory
   * service, sessions without a header directory (default: `process.cwd()`).
   * Normal agent calls use their session's working directory instead.
   */
  workspaceRoot?: string
  /**
   * Extra physical absolute directories that `workspace-write` may also write under
   * (default: none). The supervisor names them explicitly; there is no
   * automatic repository or gitfile discovery. Entries are execution-world
   * paths: this service validates absoluteness and detaches the list, while
   * the enforcing host rejects missing, non-directory, or symlinked paths. They grant nothing under
   * `read-only`. Windows process confinement ignores them; harness file tools honor them.
   */
  additionalWritableRoots?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sandbox-policy -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-schedule -->
<a id="deepseek-aidsh-schedule"></a>

## `@deepseek-ai/dsh-schedule`

- `inject`: `agents` · `sessions` · `storageDomain` · `sessionPersistence`
- `source`: [`packages/schedule/schedule/src/index.ts`](../packages/schedule/schedule/src/index.ts)

```ts config-catalog
/** Configuration for the Host Schedule domain. */
export interface Config {
  /**
   * Delivery-history window retained per task, in days; omission defaults to 30.
   * Pruning happens when an acknowledgment is appended, and `lastDelivery` is always retained.
   */
  deliveryHistoryDays?: number
  /**
   * Retained delivery records per task; omission defaults to 200. The older of this
   * cap and the window wins, and the newest records survive.
   */
  deliveryHistoryRecords?: number
  /**
   * Shortest spacing, in seconds, from the occurrence of one delivery to the next delivery of one task whose target
   * creates a Session at every delivery; omission defaults to 60. Timed and manual deliveries both wait for it.
   */
  newSessionIntervalSeconds?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-schedule -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sdk-app -->
<a id="deepseek-aidsh-sdk-app"></a>

## `@deepseek-ai/dsh-sdk-app`

- `inject`: `cmdlineArgs`
- `source`: [`packages/bundle/sdk-app/src/index.ts`](../packages/bundle/sdk-app/src/index.ts)

```ts config-catalog
/** SDK stdio startup configuration. */
export interface Config {
  /** Profile name rendered in help and diagnostics (default `sdk`). */
  profile?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sdk-app -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sdk-jsonrpc-server -->
<a id="deepseek-aidsh-sdk-jsonrpc-server"></a>

## `@deepseek-ai/dsh-sdk-jsonrpc-server`

- `inject`: `agents`
- `refs`: `Readable` (`node:stream`) · `Writable` (`node:stream`)
- `source`: [`packages/sdk/server/src/index.ts`](../packages/sdk/server/src/index.ts)

```ts config-catalog
/** JSON-RPC deployment config plus runtime-only test hooks. */
export interface JsonRpcConfig {
  /** Report max-token turn/subagent termination as a successful SDK result. */
  maxTokensAsSuccess?: boolean
  /** Longest `initialize` wait, in milliseconds, for startup work that finishes after Loader settlement; `0` skips it. */
  startupWaitMs?: number
  /** Transport input override; production uses `process.stdin`. */
  input?: Readable
  /** Transport output override; production uses `process.stdout`. */
  output?: Writable
  /** Process-exit override; production uses `process.exit`. */
  exit?: (code: number) => void
  /** Process-event override; production uses `process`. */
  processEvents?: RuntimeProcessEvents
}

/** The slice of `process` this module observes; `node:events` emitters satisfy it. */
export interface RuntimeProcessEvents {
  listenerCount(event: string): number
  prependListener(event: string, listener: (...args: unknown[]) => void): unknown
  off(event: string, listener: (...args: unknown[]) => void): unknown
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sdk-jsonrpc-server -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-auto-resume -->
<a id="deepseek-aidsh-session-auto-resume"></a>

## `@deepseek-ai/dsh-session-auto-resume`

- `inject`: `agents` · `sessions` · `storageDomain` · `sessionController` · `sessionProjections` · `typert`
- `source`: [`packages/experimental/session-auto-resume/src/index.ts`](../packages/experimental/session-auto-resume/src/index.ts)

```ts config-catalog
/** Startup policies and restoration limits. */
export interface Config {
  /** What to do with interrupted Sessions after a previous Host process that settled. */
  policy: SessionAutoResumePolicy
  /** What to do with interrupted Sessions after a previous Host process that stopped before settling. */
  unsettledPolicy: SessionAutoResumePolicy
  /** Milliseconds after startup and after the latest restoration start before the process counts as settled. */
  settleMs: number
  /** Most Sessions restored at the same time. */
  concurrency: number
  /** Most undecided Sessions the recovery card lists one by one; above it the user continues all or none. */
  selectionLimit: number
}

/** What startup does with an interrupted Session: restore and continue it, list it for a decision, or forget it. */
export type SessionAutoResumePolicy = 'resume' | 'ask' | 'off'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-auto-resume -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-log-deepseek -->
<a id="deepseek-aidsh-session-log-deepseek"></a>

## `@deepseek-ai/dsh-session-log-deepseek`

- `inject`: `deepseekLlmApiExtensions` · `sessions`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/session/session-log-deepseek/src/index.ts`](../packages/session/session-log-deepseek/src/index.ts)

```ts config-catalog
/** Session-log request contribution configuration. */
export interface Config {
  /** Contribute `dsh_session_log` to official DeepSeek requests. Defaults to `true`. */
  enabled: Volatile<boolean>
  /**
   * Largest serialized `dsh_session_log` field, in UTF-8 bytes, that one request carries.
   * A request uploads the longest pending event prefix that fits; later requests continue
   * after its acceptance. Defaults to 8 MiB.
   */
  maxBytes: number
  /** Longest a single host-fact platform query may run, in milliseconds. Defaults to 5000. */
  environmentQueryTimeoutMillis?: number
  /** Largest stdout a single host-fact platform query may produce, in bytes. Defaults to 16384. */
  environmentQueryMaxOutputBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-log-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-log-export -->
<a id="deepseek-aidsh-session-log-export"></a>

## `@deepseek-ai/dsh-session-log-export`

- `inject`: `commands` · `connection`
- `source`: [`packages/session-query/session-log-export/src/index.ts`](../packages/session-query/session-log-export/src/index.ts)

```ts config-catalog
/** Session-log archive policy. */
export interface Config {
  /** DEFLATE level for each ZIP entry. @default 6 */
  readonly compressionLevel?: SessionLogCompressionLevel
}

/** Valid fflate DEFLATE levels accepted by session-log export. */
export type SessionLogCompressionLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-log-export -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-persistence-jsonl -->
<a id="deepseek-aidsh-session-persistence-jsonl"></a>

## `@deepseek-ai/dsh-session-persistence-jsonl`

- `source`: [`packages/session/session-persistence-jsonl/src/index.ts`](../packages/session/session-persistence-jsonl/src/index.ts)

```ts config-catalog
/** Plugin config for the JSONL backend's root, physical encoding, and listing concurrency. */
export interface Config {
  /**
   * Root directory for all session files. Required (no default): a default of
   * `process.cwd()` would scatter session files as the process's cwd changes
   * (bash calls, subprocesses). Sessions group under human-readable project
   * directories, then per-session directories. An existing root must be a
   * readable directory; an absent root is created on first materialization.
   */
  root: string
  /** Physical encoding; defaults to checksummed Zstandard frames. */
  compression?: JsonlCompression
  /**
   * Maximum directory, header, and stat reads in flight across all concurrent
   * listings of this backend (`list()`, the root encoding check, and historical
   * fingerprints). Defaults to 3.
   */
  listConcurrency?: number
}

/** Physical encoding selected for JSONL session artifacts. */
export type JsonlCompression = 'zstd' | 'none'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-persistence-jsonl -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-persistence-sqlite -->
<a id="deepseek-aidsh-session-persistence-sqlite"></a>

## `@deepseek-ai/dsh-session-persistence-sqlite`

- `refs`: [`JsonlConfigOptions`](#deepseek-aidsh-session-persistence-jsonl)
- `source`: [`packages/session/session-persistence-sqlite/src/index.ts`](../packages/session/session-persistence-sqlite/src/index.ts)

```ts config-catalog
/** Storage root, the JSONL settings used when importing legacy Sessions, and the database recovery mode. */
export type Config = JsonlConfigOptions & {
  /** What an open does when the database cannot be used; see {@link Recovery}. */
  recovery?: Recovery
  /** Days without an open or append before archiving an idle Session, or `0` to disable archiving. Defaults to `30`. */
  coldAfterDays?: number
}

/** How an open recovers a database it cannot use; see {@link SqliteStoreOptions.recovery}. */
export type Recovery = 'replace' | 'report'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-persistence-sqlite -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-projection-cache -->
<a id="deepseek-aidsh-session-projection-cache"></a>

## `@deepseek-ai/dsh-session-projection-cache`

- `inject`: `storageDomain` · `sessionData` · `sessions`
- `source`: [`packages/session/session-projection-cache/src/index.ts`](../packages/session/session-projection-cache/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Both throttle triggers are deployment choices with no
 * universally correct value, so the composition states them explicitly
 * (cordis.yml); the three mandatory write points (session creation,
 * `turn/end`, and session disposal) are policy, not tunables, and always
 * fire.
 */
export interface Config {
  /** Committed events per session that force a durable checkpoint write between mandatory points. */
  writeEveryEvents: number
  /** Longest time (milliseconds) a dirty checkpoint may stay unwritten between mandatory points. */
  writeIntervalMs: number
  /**
   * Hours after which a checkpoint whose Session was created that long ago, and that this process has not written for
   * that long, is kept in memory as compressed JSON (cold storage) until it is written again; `0` keeps every
   * checkpoint plain. The stored records are unchanged.
   */
  coldAfterHours?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-projection-cache -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-query-sqlite -->
<a id="deepseek-aidsh-session-query-sqlite"></a>

## `@deepseek-ai/dsh-session-query-sqlite`

- `inject`: `sessions` · `sessionProjections`
- `refs`: [`SessionQueryConfig`](../packages/session-query/session-query/src/index.ts)
- `source`: [`packages/session-query/session-query-sqlite/src/index.ts`](../packages/session-query/session-query-sqlite/src/index.ts)

```ts config-catalog
/** Combined session-query configuration backed by SQLite full-text search. */
export interface Config extends SessionQueryConfig {
  /**
   * Dedicated derived-index path; `:memory:` is supported for ephemeral
   * indexes. Missing directories and database files are created owner-only on
   * POSIX filesystems; existing modes are preserved.
   */
  path: string
  /**
   * Open the SQLite module and handle at service activation or the first
   * search, or `never` to disable full-text search: the inherited exact
   * reads, filters, and traces stay available, while `searchSessions` and
   * `searchEvents` fail with `SESSION_QUERY_SEARCH_DISABLED` and SQLite is
   * never imported or opened. Defaults to `startup`.
   */
  openAt?: OpenAt
  /** SQLite journal mode. Defaults to `wal`. */
  journalMode?: JournalMode
  /** Page size when a request omits `limit`. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 20. */
  defaultLimit?: number
  /** Largest accepted page size. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 100. */
  maxLimit?: number
  /** Maximum snippet length in Unicode code points. Defaults to 240. */
  snippetChars?: number
  /** Maximum concurrent persisted-log reads in one inherited batch read. Defaults to 4. */
  persistedReadConcurrency?: number
  /** Maximum cold prepared-Session observations the inherited reader retains for reuse. Defaults to 5. */
  preparedSessionCacheSize?: number
}

/** SQLite module/handle opening phase; `never` disables full-text search entirely. */
export type OpenAt = 'startup' | 'first-search' | 'never'

/** Supported SQLite journal modes. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-query-sqlite -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-reference -->
<a id="deepseek-aidsh-session-reference"></a>

## `@deepseek-ai/dsh-session-reference`

- `inject`: `sessionQuery` · `sessions` · `sessionProjections`
- `source`: [`packages/context/session-reference/src/config.ts`](../packages/context/session-reference/src/config.ts)

```ts config-catalog
/** Session-reference service configuration. */
export interface Config {
  /** Maximum distinct source sessions referenced by one message, from one to three. */
  maxReferences?: number
  /** Default host candidate-list limit. */
  candidateLimit?: number
  /** Explicit maximum rendered UTF-8 bytes per source; absent uses the model-relative budget with a 64 KiB floor. */
  maxReferenceBytes?: number
  /** Fraction of the model context window per source, estimated at four bytes per token; between zero and one. */
  referenceContextFraction?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-reference -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-search-sqlite -->
<a id="deepseek-aidsh-session-search-sqlite"></a>

## `@deepseek-ai/dsh-session-search-sqlite`

- `refs`: [`SessionSearchField`](subsystems/session-search.zh.md)
- `source`: [`packages/session-search/session-search-sqlite/src/index.ts`](../packages/session-search/session-search-sqlite/src/index.ts)

```ts config-catalog
/** Index location, field selection, ranking weights, result bounds, and indexing pace of the search provider. */
export interface Config {
  /**
   * Disposable index file or `:memory:`.
   * Omission shares a cache by store and extraction settings, or uses memory for an unidentified store.
   */
  indexPath?: string
  /** Journal mode of the index. Defaults to `wal`. */
  journalMode?: SearchJournalMode
  /** Index assistant reasoning so `thinking` can be searched. Defaults to `true`. */
  indexThinking?: boolean
  /** Index tool result text so `tool-result` can be searched. Defaults to `false`. */
  indexToolResults?: boolean
  /** UTF-8 bytes of tool-call arguments kept per call; `0` keeps all. Defaults to 1048576. */
  maxToolCallBytes?: number
  /** UTF-8 bytes of tool-result text kept per result; `0` keeps all. Defaults to 4096. */
  maxToolResultBytes?: number
  /** UTF-8 bytes of each prompt, response, or reasoning text kept; `0` keeps all. Defaults to 1048576. */
  maxMessageBytes?: number
  /**
   * Fields searched when a query omits `fields`; unindexed entries are dropped.
   * Defaults to title, prompt, response, thinking, and tool calls.
   */
  defaultFields?: SessionSearchField[]
  /** Relative ranking weight of each field. */
  weights?: Partial<SearchWeights>
  /** Hits returned when a query omits `limit`. Defaults to 20. */
  defaultLimit?: number
  /** Largest accepted `limit`. Defaults to 100. */
  maxLimit?: number
  /** Excerpt length in Unicode code points. Defaults to 160. */
  snippetChars?: number
  /** Texts one window of a scan for short non-CJK terms verifies. Defaults to 1024. */
  candidateWindow?: number
  /** Newest candidate texts one cross-Session search ranks together. Defaults to 4096. */
  candidateLimit?: number
  /**
   * Candidate texts one cross-Session search verifies at most while no more Sessions than its limit matched;
   * at least `candidateLimit`. Defaults to 65536.
   */
  candidateDepth?: number
  /** Minimum milliseconds between fallback full-store reconciliations triggered by queries after startup. Defaults to 86400000. */
  refreshIntervalMs?: number
  /**
   * Shorter minimum milliseconds between stoppable background reconciliations triggered while search is actively used
   * (`0` disables opportunistic active-search scans and keeps `refreshIntervalMs` only). Defaults to 5000.
   */
  activeSearchRefreshMs?: number
  /** Sessions one build slice reads before yielding to queries and the background cooldown. Defaults to 2. */
  buildSessions?: number
  /**
   * Milliseconds of indexing after which one build slice stops, after at least one event; a longer Session continues
   * in the next slices, and a read that must finish one Session commits it in transactions of about this duration.
   * `0` indexes one event per slice. Defaults to 50.
   */
  buildSliceMs?: number
  /**
   * Milliseconds a query waits for outstanding indexing before it answers from the
   * part already indexed and reports `complete: false`. Defaults to 250.
   */
  queryWaitMs?: number
  /** Minimum pause in milliseconds between background indexing slices. Defaults to 5. */
  backgroundPauseMs?: number
  /**
   * Rest-to-work multiplier applied to warmup slice duration to reduce average background CPU use
   * (`0` uses `backgroundPauseMs` only). Defaults to 3.
   */
  warmupCooldownMultiplier?: number
  /** Maximum adaptive pause in milliseconds between two warmup slices. Defaults to 2000. */
  maxWarmupPauseMs?: number
  /** Milliseconds after startup before warmup indexing begins. Defaults to 5000. */
  warmupDelayMs?: number
  /** Start indexing in the background after startup instead of waiting for the first query. Defaults to `true`. */
  warmup?: boolean
  /** Searchable live events one Session buffers in memory before falling back to persistence reads. Defaults to 10000. */
  maxLiveBufferEvents?: number
  /** Minimum UTF-8 byte length of stored doc text compressed as Zstandard (`0` stores plain text). Defaults to 2048. */
  compressDocBytes?: number
  /** Milliseconds SQLite waits on a concurrent index lock before failing. Defaults to 5000. */
  busyTimeoutMs?: number
}

/** Supported SQLite journal modes for the derived search database. */
export type SearchJournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

/** Relative weight of each field; a match's score is multiplied by its field's weight. */
export interface SearchWeights {
  /** Weight of title matches. Defaults to 4. */
  readonly title: number
  /** Weight of text the user sent. Defaults to 3. */
  readonly prompt: number
  /** Weight of assistant response text. Defaults to 2. */
  readonly response: number
  /** Weight of assistant reasoning. Defaults to 1. */
  readonly thinking: number
  /** Weight of tool names and arguments. Defaults to 1.5. */
  readonly toolCall: number
  /** Weight of tool result text. Defaults to 0.5. */
  readonly toolResult: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-search-sqlite -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-telemetry-otel -->
<a id="deepseek-aidsh-session-telemetry-otel"></a>

## `@deepseek-ai/dsh-session-telemetry-otel`

- `inject`: `sessions` · `otel`
- `refs`: [`LogExporterOptions`](../packages/telemetry/otel/src/index.ts) · [`SessionLogProcessorOptions`](../packages/telemetry/otel/src/index.ts)
- `source`: [`packages/session/session-telemetry-otel/src/index.ts`](../packages/session/session-telemetry-otel/src/index.ts)

```ts config-catalog
/**
 * Plugin configuration: sharing policy, SDK transport options, byte/count queue
 * settings, and an overall shutdown bound. Uploading modes validate their endpoint
 * and shutdown deadline at plugin load; `DISABLED` reads neither.
 */
export interface Config {
  /** Defaults to `FEEDBACK_ONLY`: capture session history only when feedback is explicitly submitted. */
  mode?: SessionTelemetryMode
  /**
   * Explicit SDK HTTP transport settings, including optional routing headers.
   * Ambient credentials are not inherited. URL is required while uploading.
   * Exporter self-observability metering is not supported.
   */
  exporter?: Omit<LogExporterOptions, 'url'> & {
    /** Full logs endpoint (e.g. `https://collector.example.com/v1/logs`). Required outside `DISABLED`; validated at load. */
    url?: string
  }
  /**
   * Count, queue, cadence, and per-request watchdog settings for the byte-bounded
   * processor. A watchdog warning never releases an unsettled transport slot.
   * SDK processor self-observability metering is not supported.
   */
  processor?: SessionLogProcessorOptions
  /** Maximum time spent awaiting the SDK provider's complete shutdown path. */
  shutdownTimeoutMillis?: number
  /** Maximum execution time of each host environment query, in milliseconds. Defaults to 5,000. */
  environmentQueryTimeoutMillis?: number
  /** Maximum captured bytes per host environment query output stream. Defaults to 16,384. */
  environmentQueryMaxOutputBytes?: number
  /** Uncompressed OTLP request byte limit, at most 4,000,000. */
  maxRequestBytes?: number
  /** Maximum events per record. Defaults to 128. */
  maxBatchEvents?: number
  /** Maximum record body JSON bytes; a larger single event still travels as its own batch. Defaults to 1,048,576. */
  maxBatchBytes?: number
  /** Maximum age of the oldest buffered event before a record is emitted. Defaults to 1,000. */
  batchDelayMillis?: number
}

/** Session-sharing policy selected by {@link Config.mode}. */
export enum SessionTelemetryMode {
  FEEDBACK_ONLY = 'FEEDBACK_ONLY',
  DISABLED = 'DISABLED',
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-telemetry-otel -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-title -->
<a id="deepseek-aidsh-session-title"></a>

## `@deepseek-ai/dsh-session-title`

- `inject`: `sessions` · `sessionProjections` · `agents`
- `source`: [`packages/session/session-title/src/index.ts`](../packages/session/session-title/src/index.ts)

```ts config-catalog
/** Required deterministic fallback and accepted-title limits. */
export interface Config {
  /** Maximum whitespace-delimited words in the built-in fallback. */
  readonly fallbackMaxWords: number
  /** Maximum UTF-8 bytes in the built-in fallback. */
  readonly fallbackMaxBytes: number
  /** Maximum UTF-8 bytes in any accepted title. */
  readonly maxTitleBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-title -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-title-all-prompts-llm -->
<a id="deepseek-aidsh-session-title-all-prompts-llm"></a>

## `@deepseek-ai/dsh-session-title-all-prompts-llm`

- `inject`: `sessionTitle` · `llm` · `sessions`
- `refs`: [`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)
- `source`: [`packages/experimental/session-title-all-prompts-llm/src/index.ts`](../packages/experimental/session-title-all-prompts-llm/src/index.ts)

```ts config-catalog
/** Required execution controls plus this provider's title-length targets; no defaults. */
export interface Config extends SessionTitleLlmConfig {
  /** Target word count for non-CJK titles. */
  readonly targetWords: number
  /** Target character count for Chinese, Japanese, or Korean titles. */
  readonly targetCjkCharacters: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-title-all-prompts-llm -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-title-first-prompt-llm -->
<a id="deepseek-aidsh-session-title-first-prompt-llm"></a>

## `@deepseek-ai/dsh-session-title-first-prompt-llm`

- `inject`: `sessionTitle` · `llm` · `sessions`
- `refs`: [`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)
- `source`: [`packages/session/session-title-first-prompt-llm/src/index.ts`](../packages/session/session-title-first-prompt-llm/src/index.ts)

```ts config-catalog
/** Required execution controls plus this provider's title-length targets; no defaults. */
export interface Config extends SessionTitleLlmConfig {
  /** Target word count for non-CJK titles. */
  readonly targetWords: number
  /** Target character count for Chinese, Japanese, or Korean titles. */
  readonly targetCjkCharacters: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-title-first-prompt-llm -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-shell-env -->
<a id="deepseek-aidsh-shell-env"></a>

## `@deepseek-ai/dsh-shell-env`

- `source`: [`packages/shell/shell-env/src/index.ts`](../packages/shell/shell-env/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — the built-in facts resolve without defaults). */
export interface Config {
  /** DeepSeek Harness home directory exposed as `DSH_HOME`; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-shell-env -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-skill -->
<a id="deepseek-aidsh-skill"></a>

## `@deepseek-ai/dsh-skill`

- `source`: [`packages/skill/skill/src/index.ts`](../packages/skill/skill/src/index.ts)

```ts config-catalog
/** Skill registry configuration. */
export interface Config {
  /** Maximum number of completed cwd/provider catalogs kept in memory. */
  readonly collectCacheMaxEntries?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-skill -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-skill-filesystem -->
<a id="deepseek-aidsh-skill-filesystem"></a>

## `@deepseek-ai/dsh-skill-filesystem`

- `inject`: `skills`
- `source`: [`packages/skill/skill-filesystem/src/index.ts`](../packages/skill/skill-filesystem/src/index.ts)

```ts config-catalog
/** Local filesystem skill provider configuration. */
export interface Config {
  /** Unique provider name. Defaults to `filesystem`. */
  providerName?: string
  /** Whether project and user roots are included around custom roots. */
  includeDefaultRoots?: boolean
  /** DeepSeek Harness config root. Defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
  /** Shared agent config root. Defaults to `$DSH_AGENTS_HOME` or `~/.agents`. */
  agentsHome?: string
  /** Additional skill roots scanned after project roots and before user roots. */
  customSkillDirs?: string[]
  /** Whether host-local skill roots are watched for catalog changes. */
  watch?: boolean
  /** Whether Chokidar uses polling instead of native filesystem events. */
  watchUsePolling?: boolean
  /** Milliseconds a changed skill entry must remain stable before it is observed. */
  watchStabilityThresholdMs?: number
  /** Milliseconds between Chokidar stability or polling probes. */
  watchPollIntervalMs?: number
  /** Maximum distinct project roots whose skill directories remain watched. */
  watchMaxProjects?: number
  /** Whether watched symbolic links follow their target files. */
  watchFollowSymlinks?: boolean
  /** Bundled skill root; defaults to `$DSH_BUNDLED_SKILL_DIR` when default roots are included, otherwise mounts none. */
  bundledSkillDir?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-skill-filesystem -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-skill-office -->
<a id="deepseek-aidsh-skill-office"></a>

## `@deepseek-ai/dsh-skill-office`

- `inject`: `skills`
- `source`: [`packages/skill/skill-office/src/index.ts`](../packages/skill/skill-office/src/index.ts)

```ts config-catalog
/** Configuration after schema defaults apply. */
export interface ResolvedConfig extends Config {
  /** Python environment named at the end of the `office` skill. */
  pythonEnvironment: PythonEnvironment
}

/** Office skill resources and Python environment. */
export interface Config {
  /** Absolute assets directory containing the `office` skill folder; defaults to packaged assets. */
  assetRoot?: string
  /** Python environment named at the end of the `office` skill. @default 'workspace-dependencies' */
  pythonEnvironment?: PythonEnvironment
}

/**
 * Python source for Office scripts: `'workspace-dependencies'` directs the model to the bundled interpreter and libraries
 * returned by `load_workspace_dependencies`; `'user'` directs it to an existing project or user Python.
 */
export type PythonEnvironment = 'workspace-dependencies' | 'user'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-skill-office -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-speaking-style -->
<a id="deepseek-aidsh-speaking-style"></a>

## `@deepseek-ai/dsh-speaking-style`

- `source`: [`packages/fork/speaking-style/src/index.ts`](../packages/fork/speaking-style/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** `collect` (at the root): the stores, collection, `ctx.speakingStyle`. `prompt` (inside a preset): the block and the listed tools. */
  mode: 'collect' | 'prompt'
  /** Prompt mode: put the style block in front of root Sessions (qq-digest turns it off, so digests do not learn from their own notes). */
  block: boolean
  /** Prompt mode: the tools this preset mounts. */
  tools: StyleTool[]
  /** Collect mode: `false` stops collection, refuses notes and card updates, and keeps the block out of every prompt; the data stays. */
  enabled: boolean
  /** Collect mode: directory of `samples.jsonl`, `notes.json`, `state.json`, `answers.json`; defaults to `<DSH_HOME>/speaking-style`. */
  dir?: string
  /**
   * `optional`: strangers' samples that pass the filters go active and the owner deletes bad ones. `required`: they wait as
   * pending until the owner keeps them.
   */
  review: 'optional' | 'required'
  /** Hours between scheduled collection runs. */
  everyHours: number
  /** Longest side of a collected exchange, in characters. */
  maxChars: number
  /** Active samples in all. */
  maxActive: number
  /** Active samples of the owner's own, pinned ahead of the rest. */
  maxOwner: number
  /** Pending samples kept while review is required. */
  maxPending: number
  /** Strangers' samples one run adds at most. */
  perRun: number
  /** Strangers' samples one run takes from one group or comment thread at most. */
  perGroup: number
  /** Strangers' samples said longer ago than this many days are retired (QQ keeps raw messages 30 days). */
  maxAgeDays: number
  /** Words that identify the owner (a real name, other handles) on top of the built-in list; a line containing one is left out. */
  identityMarkers: string[]
  /** Blocked words on top of the built-in slur list. */
  blocklist: string[]
  /** QQ groups (through `ctx.qq`). */
  qq: {
    /** Read the recorded groups at all. */
    enabled: boolean
    /** Hours of messages read per group in one run. */
    windowHours: number
    /** Messages read per group at most. */
    maxMessages: number
    /** Longest gap, in seconds, between a message and an unquoted answer by another member. */
    gapSec: number
    /** Messages newer than this many minutes wait for the next run (a sender can recall a message for 2 minutes). */
    settleMinutes: number
  }
  /** Comments under the owner's Bilibili videos (through bili-svc's read API). */
  bili: {
    /** Read the comments at all. */
    enabled: boolean
    /** bili-svc's address; unset uses `BILI_SVC_URL` or `http://127.0.0.1:8097`. */
    url?: string
    /** Credential holding a bili-svc token with the `read` scope. */
    tokenEnv: string
    /** bili-svc's id of the owner's own account (猫灯): its hand-written replies become tone samples marked `owner`. */
    ownerAccount: string
    /** Newest comments read per run. */
    comments: number
    /** Comment threads read per run (each is one live read through bili-svc). */
    maxThreads: number
    /** Deadline of one read, in milliseconds. */
    timeoutMs: number
  }
  /** Tone samples in the block. */
  tone: {
    /** Show tone samples at all; collection keeps running. */
    enabled: boolean
    /** Exchanges shown at most. */
    maxShown: number
    /** Characters of the shown exchanges at most. */
    maxChars: number
  }
  /** Memes: the index in the block, `meme_lookup`, and the meme notes. */
  memes: {
    /** Put the meme index in the block, answer `meme_lookup`, and take meme notes. */
    enabled: boolean
    /** Names in the index at most. */
    maxIndex: number
    /** Meme notes kept at most, most recently seen first. */
    maxStored: number
    /** A meme not seen for this many days expires. */
    expireDays: number
  }
  /** Traits of the groups' overall tone. */
  traits: {
    /** Show traits in the block and take trait notes. */
    enabled: boolean
    /** Traits kept and shown at most. */
    max: number
  }
  /** The persona card the agent writes for itself. */
  persona: {
    /** Show the card in the block and take `persona_update`. */
    enabled: boolean
    /** Longest card, in characters. */
    maxChars: number
    /** Hours between two of the agent's revisions; an owner edit restarts the wait. */
    minIntervalHours: number
    /** Card versions kept. */
    maxVersions: number
  }
  /** The meme miner: runs after each collection and by hand. */
  miner: {
    /** Mine at all; needs `memes.enabled`. */
    enabled: boolean
    /** Provider of the miner's model calls; with `model`, replaces the profile's default route. */
    provider?: string
    /** Model of the miner's calls. */
    model?: string
    /** Output tokens per call at most. */
    maxOutputTokens: number
    /** Texts sent to the model at most. */
    maxInputs: number
    /** New memes one run keeps at most. */
    maxNew: number
    /** Web searches one run makes at most (the meaning of a new meme, when no page the main agent read explains it). */
    maxSearches: number
    /** Likes that make one Bilibili hot comment evidence on its own. */
    minLikes: number
    /** A term in more than this share of the texts (from `commonFrom` texts on) is an ordinary word. */
    commonShare: number
    /** Texts needed before `commonShare` applies. */
    commonFrom: number
    /** Hours of Bilibili hot rows and QQ messages one run reads. */
    windowHours: number
    /** QQ messages read per group at most. */
    qqMessages: number
    /** Longest one-line meaning of a mined meme, in characters. */
    meaningChars: number
    /** Raw model and search responses kept on disk. */
    rawKept: number
    /** Pages the main agent searched or fetched, kept for the miner (result text only, never the query). */
    inbox: {
      /** Pages kept at most. */
      items: number
      /** Characters kept per page. */
      chars: number
      /** Days a page is kept. */
      days: number
    }
  }
  /** `style_note`: which preset writes for which platform, the longest fields, and the calls per turn. */
  notes: {
    /** Preset of the calling Session → the platform of what it reads (`web`: pages the Session searched or fetched). */
    sources: Record<string, NoteSource>
    /** Longest term, in characters. */
    termChars: number
    /** Longest meaning or example, in characters. */
    textChars: number
    /** Calls one Session may make in one turn. */
    perTurn: number
  }
  /** HotWatch, the trending-topics service: its `meme` domain supplements the meme index. */
  hotwatch: {
    /** Ask HotWatch at all. */
    enabled: boolean
    /** Address, on the tailnet. */
    url: string
    /** Titles fetched, by heat. */
    limit: number
    /** Of them, names put in the index at most. */
    maxIndex: number
    /** How long a list or a summary is kept, in milliseconds. */
    ttlMs: number
    /** Deadline of one call, in milliseconds. */
    timeoutMs: number
  }
  /** Agent presets whose root Sessions get the block (the prompt row checks the Session's preset). */
  presets: string[]
  /** Presets whose answer lengths the page's trend counts. */
  answerPresets: string[]
  /** IANA zone of the day the block rotates on. */
  timeZone: string
  /** integrity-watch's per-day stock-line counts; defaults to `<DSH_HOME>/integrity-watch/tics.json`. */
  ticsFile?: string
}

/** One of {@link STYLE_TOOLS}. */
export type StyleTool = typeof STYLE_TOOLS[number]

/** One of {@link NOTE_SOURCES}. */
export type NoteSource = typeof NOTE_SOURCES[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-speaking-style -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-speech-to-text-deepseek -->
<a id="deepseek-aidsh-speech-to-text-deepseek"></a>

## `@deepseek-ai/dsh-speech-to-text-deepseek`

- `inject`: `speechToText` · `deepseekAuth`
- `source`: [`packages/experimental/speech-to-text-deepseek/src/config.ts`](../packages/experimental/speech-to-text-deepseek/src/config.ts)

```ts config-catalog
/** Registration id and the limits of one recognition request; `ctx.deepseekAuth` supplies the endpoint and credential. */
export interface Config {
  /** Unique registration id; `speech-to-text` selects this exact id. */
  providerId: string
  /** Deadline for the request, including its response body. */
  timeoutMs: number
  /** Largest recording, in bytes, sent to the service; the service rejects files over 8 MiB. */
  maxRequestBytes: number
  /** Longest recording, in seconds, sent to the service; the service rejects recordings over 120 seconds. */
  maxDurationSeconds: number
  /** Maximum response body bytes read from the service. */
  maxResponseBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-speech-to-text-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-spill-local -->
<a id="deepseek-aidsh-spill-local"></a>

## `@deepseek-ai/dsh-spill-local`

- `source`: [`packages/spill/spill-local/src/index.ts`](../packages/spill/spill-local/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /**
   * Root directory for spill files. Omitted uses a lazily-created private
   * (0700) per-process directory under the OS temp dir — the safe default for
   * a local deployment. Set it to keep spill files under a known location.
   */
  root?: string
  /**
   * Age in days after which a spill file is eligible for the one-shot startup
   * cleanup sweep. Defaults to `30`; `0` disables cleanup entirely. Files whose
   * `mtime` is strictly older than the cutoff are deleted and emptied
   * directories are pruned; fresh files, symlinks, and unrelated entries are
   * left untouched. On POSIX, cleanup skips roots and session directories that
   * another local user could modify or replace. Retention is deliberate — a
   * resumed or forked session may still reference an older locator until it
   * ages out.
   */
  cleanupPeriodDays?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-spill-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-spill-policy -->
<a id="deepseek-aidsh-spill-policy"></a>

## `@deepseek-ai/dsh-spill-policy`

- `inject`: `tools`
- `source`: [`packages/spill/spill-policy/src/index.ts`](../packages/spill/spill-policy/src/index.ts)

```ts config-catalog
/** Optional result-retention budget. */
export interface Config {
  /** Maximum estimated tokens in a retained result, including image descriptors and omission notices. Omitted disables retention. */
  maxInlineTokens?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-spill-policy -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-ssh -->
<a id="deepseek-aidsh-ssh"></a>

## `@deepseek-ai/dsh-ssh`

- `source`: [`packages/ssh/ssh/src/index.ts`](../packages/ssh/ssh/src/index.ts)

```ts config-catalog
/** Deployment-owned SSH identity and installed helper; no model argument selects these values. */
export interface Config {
  /** OpenSSH host alias, including its existing user, key and known-host configuration. */
  host: string
  /** Explicit script or self-contained executable invocation. */
  launch: HelperLaunch
  /** Absolute path to the installed, bundled helper entry. */
  helper: string
  /** SHA-256 of that bundled helper; mismatches refuse the connection. */
  helperHash: string
  /** Absolute remote default workspace. */
  workspace: string
  /** Connection and administrative-request deadline, at most 2,147,483,647 milliseconds. */
  requestTimeoutMs?: number
  /** Maximum JSON payload bytes per helper request or response. */
  maxFrameBytes?: number
  /** Maximum ordinary requests; heartbeat and bounded resource cleanup have reserved capacity. */
  maxPending?: number
  /** Remote helper lease; loss of heartbeats starts remote managed cleanup. */
  leaseMs?: number
}

/** Installed helper invocation; script deployments may also install a PTC bootstrap. */
export type HelperLaunch = {
  /** Run the installed script with a separately installed Node executable. */
  kind: 'node-script'
  /** Absolute remote Node executable. */
  node: string
  /** Absolute remote PTC bootstrap; requires bootstrapHash. */
  bootstrapPath?: string
  /** Lowercase SHA-256 of bootstrapPath; requires that path. */
  bootstrapHash?: string
} | {
  /** Run the helper executable with its embedded Node and PTC worker. */
  kind: 'executable'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-ssh -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-storage-domain -->
<a id="deepseek-aidsh-storage-domain"></a>

## `@deepseek-ai/dsh-storage-domain`

- `inject`: `storage`
- `source`: [`packages/storage/storage-domain/src/index.ts`](../packages/storage/storage-domain/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Which backend serves which domain is decided here, not
 * globally on the hub: `backend` is the default route and `routes` overrides
 * it per domain name. A route naming an unregistered backend fails loud at
 * `open` with `backend-not-found`.
 */
export interface Config {
  /** Default backend name for every domain without an explicit route. Required: there is no universally correct medium. */
  backend: string
  /** Per-domain overrides: domain name → backend name. */
  routes?: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-storage-domain -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-storage-json -->
<a id="deepseek-aidsh-storage-json"></a>

## `@deepseek-ai/dsh-storage-json`

- `inject`: `storage`
- `source`: [`packages/storage/storage-json/src/index.ts`](../packages/storage/storage-json/src/index.ts)

```ts config-catalog
/**
 * Plugin configuration.
 * `root` has NO default on purpose: a `process.cwd()` fallback would scatter
 * unit files wherever the process happens to start; assemblies state the
 * location explicitly.
 */
export interface Config {
  /** Directory holding one `<unit>.json` file (or `<unit>/` tree) per unit. */
  root: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-storage-json -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-storage-sqlite -->
<a id="deepseek-aidsh-storage-sqlite"></a>

## `@deepseek-ai/dsh-storage-sqlite`

- `inject`: `storage`
- `source`: [`packages/storage/storage-sqlite/src/index.ts`](../packages/storage/storage-sqlite/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /**
   * Filesystem path to the SQLite database file. The special value `:memory:`
   * opens an in-process database (tests). On filesystems with POSIX modes,
   * missing directories and databases are created owner-only; existing path
   * modes are preserved. Filesystem setup errors other than an existing
   * database fail the open. The backend does not protect confidentiality or
   * integrity when another principal can replace the database entry in its
   * parent directory.
   */
  path: string
  /**
   * SQLite `journal_mode` pragma. `wal` (the default) suits local disks; pick
   * a rollback-journal mode (`delete`/`truncate`/`persist`) on filesystems
   * where WAL's shared-memory files do not work (network mounts). See
   * {@link JournalMode}.
   */
  journalMode?: JournalMode
}

/**
 * Journal modes the backend will run under. `wal` is the default; the
 * rollback-journal modes (`delete`/`truncate`/`persist`) exist for
 * filesystems where WAL's shared-memory files do not work (network mounts).
 * `memory`/`off` are excluded: dropping journal durability silently
 * contradicts the durability clause of the KV backend contract.
 */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-storage-sqlite -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent -->
<a id="deepseek-aidsh-subagent"></a>

## `@deepseek-ai/dsh-subagent`

- `inject`: `workingDirectory` · `sessionProjections`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/subagent/subagent/src/index.ts`](../packages/subagent/subagent/src/index.ts)

```ts config-catalog
/** Host configuration for continuable subagent capacity. */
export interface Config {
  /** Maximum live children sharing uninterrupted continuable parent links; defaults to 8. */
  maxActiveSubagents: Volatile<number>
  /** Default delegation depth for tools without an explicit limit; defaults to 1. */
  maxDepth: Volatile<number>
  /**
   * Route for fresh children (a backend that does not inherit the parent's
   * conversation) when neither the call nor the tool names one; unset, they
   * keep the parent's route (`null`, the default). A forked child always keeps
   * the parent's route.
   */
  freshChildRoute?: FreshChildRoute | null
  /**
   * Model-facing name of a tree root by its agent preset id, for roots that are not `lead`; a preset without an entry
   * keeps `lead`. A child cannot take its tree root's name.
   */
  rootNames?: Readonly<Record<string, string>>
}

/** The route a fresh child runs on when nothing else names one. */
export interface FreshChildRoute {
  /** LLM provider route id, as in `llm-pi-ai` providers. */
  provider: string
  /** Model id on that route. */
  model: string
  /** Reasoning effort when the call names none; unset, the model's own default. */
  reasoningEffort?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-acp -->
<a id="deepseek-aidsh-subagent-acp"></a>

## `@deepseek-ai/dsh-subagent-acp`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-acp/src/index.ts`](../packages/subagent/subagent-acp/src/index.ts)

```ts config-catalog
/** Config: how to spawn and drive the child ACP agent process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `acp`). */
  providerName: string
  /** The executable to spawn for each run (the child ACP agent). */
  command: string
  /** Arguments passed to {@link command}. */
  args: string[]
  /**
   * How to auto-answer the child's `session/request_permission` prompts:
   * `reject` (default — decline every prompt) or `allow` (approve via the first
   * `allow_once` or `allow_always` option). No prompt is surfaced to a human.
   */
  permission: PermissionPolicy
  /**
   * Extra environment variables for the child process — e.g. the child
   * harness's own `DEEPSEEK_API_KEY`. Forwarded on top of a credential-scrubbed
   * copy of the parent env, so an explicit key here reaches the child while
   * ambient secrets do not leak implicitly.
   */
  env: Record<string, string>
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal. Must not exceed
   * `MAX_TIMER_DELAY_MS`.
   */
  disposeEofGraceMs?: number
  /** Failure-observation and termination-escalation grace (ms); must not exceed `MAX_TIMER_DELAY_MS`. */
  disposeGraceMs?: number
}

/** Fixed response to child permission requests: reject by default, or select the first allow option. */
export type PermissionPolicy = 'allow' | 'reject'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-acp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-claude-code -->
<a id="deepseek-aidsh-subagent-claude-code"></a>

## `@deepseek-ai/dsh-subagent-claude-code`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-claude-code/src/index.ts`](../packages/subagent/subagent-claude-code/src/index.ts)

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `claude-code`). */
  providerName?: string
  /** Native Claude model fixed for this instance; omitted to inherit Claude settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /**
   * Native non-interactive mode fixed for this Provider instance. Defaults to
   * `dontAsk`; `acceptEdits` accepts edits, `auto` uses the native classifier,
   * `plan` returns a plan without approving execution, and
   * `bypassPermissions` explicitly skips permission checks.
   */
  permissionMode?: ClaudeCodePermissionMode
  /** Grace in milliseconds between Claude Code managed-range termination tiers. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Claude Code permission mode. */
export type ClaudeCodePermissionMode = typeof CLAUDE_CODE_PERMISSION_MODES[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-claude-code -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-codex -->
<a id="deepseek-aidsh-subagent-codex"></a>

## `@deepseek-ai/dsh-subagent-codex`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-codex/src/index.ts`](../packages/subagent/subagent-codex/src/index.ts)

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `codex`). */
  providerName?: string
  /** Native Codex model fixed for this instance; omitted to inherit Codex settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /** Native non-interactive permission mode fixed for this Provider instance. */
  permissionMode?: CodexPermissionMode
  /** Grace in milliseconds between app-server managed-range termination tiers. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Codex permission mode. */
export type CodexPermissionMode =
  | 'never'
  | 'approve-for-me'
  | 'dangerously-bypass-approvals-and-sandbox'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-codex -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-dsh-sdk -->
<a id="deepseek-aidsh-subagent-dsh-sdk"></a>

## `@deepseek-ai/dsh-subagent-dsh-sdk`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-dsh-sdk/src/index.ts`](../packages/subagent/subagent-dsh-sdk/src/index.ts)

```ts config-catalog
/** Config: how to spawn and drive the child SDK runtime process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `dsh-sdk`). */
  providerName: string
  /** Explicit dsh CLI module, resolved and checked at plugin load; omission uses the SDK dependency. */
  dshBin?: string
  /** Named child profile (default `sdk`). */
  profile: string
  /** Ordered per-launch profile patch files, resolved and checked at plugin load. */
  patches: string[]
  /** Absolute isolated Harness home for every nested child process. */
  dshHome: string
  /** Provider route the child runtime initializes with (default `deepseek-official`). */
  provider: string
  /** Model the child runtime initializes with (default `deepseek-v4-flash`). */
  model: string
  /** Optional per-request output-token cap for the child runtime. */
  maxTokens?: number
  /**
   * Extra environment variables for the child process — e.g. the child
   * runtime's own `DEEPSEEK_API_KEY`. Forwarded on top of a credential-scrubbed copy of the parent
   * env, so an explicit key here reaches the child while ambient secrets do
   * not leak implicitly.
   */
  env: Record<string, string>
  /** Bound (ms) on the protocol `shutdown` exchange during dispose. */
  shutdownTimeoutMs?: number
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal.
   */
  disposeEofGraceMs?: number
  /** Termination confirmation window (ms), including forced exit on every platform. */
  disposeGraceMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-dsh-sdk -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-fork-in-process -->
<a id="deepseek-aidsh-subagent-fork-in-process"></a>

## `@deepseek-ai/dsh-subagent-fork-in-process`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-fork-in-process/src/index.ts`](../packages/subagent/subagent-fork-in-process/src/index.ts)

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `fork`). */
  providerName: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-fork-in-process -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-spawn-in-process -->
<a id="deepseek-aidsh-subagent-spawn-in-process"></a>

## `@deepseek-ai/dsh-subagent-spawn-in-process`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-spawn-in-process/src/index.ts`](../packages/subagent/subagent-spawn-in-process/src/index.ts)

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `spawn`). */
  providerName: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-spawn-in-process -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sysmon -->
<a id="deepseek-aidsh-sysmon"></a>

## `@deepseek-ai/dsh-sysmon`

- `inject`: `connection`
- `source`: [`packages/fork/sysmon/src/index.ts`](../packages/fork/sysmon/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /**
   * macOS only: absolute path of the macmon binary (power, temperature, memory); unset tries `<home>/bin/macmon`, then
   * `/opt/homebrew/bin/macmon`. Ignored with a warning on Linux.
   */
  macmonPath?: string
  /**
   * Volumes to show, in order; a mount that cannot be read is skipped and reported, and mounts on one filesystem are
   * shown once. Unset: `/System/Volumes/Data` and `/Volumes/MiniSSD` on macOS, `/` on Linux.
   */
  mounts?: SysmonMount[] | undefined
  /** How long a snapshot is served from cache, in milliseconds. */
  cacheMs: number
}

/** One volume to show. */
export interface SysmonMount {
  /** Mount point passed to `statfs`, for example `/Volumes/MiniSSD`. */
  mount: string
  /** Name shown on the volume's row. */
  label: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sysmon -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-system-prompt -->
<a id="deepseek-aidsh-system-prompt"></a>

## `@deepseek-ai/dsh-system-prompt`

- `inject`: `sessionProjections`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/core/system-prompt/src/index.ts`](../packages/core/system-prompt/src/index.ts)

```ts config-catalog
/** Plugin config: the deployment-authored fragment of the system prompt (see {@link Config.personaPrefix} for its contract). */
export interface Config {
  /**
   * Include the fixed DeepSeek Harness identity before the deployment persona (default true). Each assembly reads the
   * current value, as for {@link Config.personaPrefix}: a Session that received the identity is told that it no longer
   * applies once the value turns false.
   */
  includeHarnessIdentity: Volatile<boolean>
  /**
   * Include optional runtime-context snapshots in model history (default true); required context remains. Each
   * assembly and each context refresh reads the current value, and a configuration update keeps the plugin mounted.
   */
  includeRuntimeContext: Volatile<boolean>
  /**
   * Deployment-wide persona prefix template before first-party guidance. A section
   * named {@link PERSONA_PREFIX_SECTION} can override it; `{{variable}}` references are strict.
   * Each assembly reads the current value: a configuration update keeps the plugin mounted and
   * reaches a Session as an ordinary section update. Defaults to empty.
   */
  personaPrefix: Volatile<string>
  /**
   * Persona suffix template after first-party guidance. A section named
   * {@link PERSONA_SUFFIX_SECTION} can override it; `{{variable}}` references are strict.
   * Each assembly reads the current value, as for {@link Config.personaPrefix}. Defaults to empty.
   */
  personaSuffix: Volatile<string>
  /**
   * Model-facing tool names in order, with {@link TOOL_ORDER_REST} exactly once.
   * Invalid fields fail at load. At assembly each listed name must be offered
   * by the scope's own or inherited contributions or declared by its root, and
   * any other name fails the assembly; a known name the scope does not declare
   * is absent from its order. Omitted or `null` means lexicographic order. Each
   * assembly reads the current value, as for {@link Config.personaPrefix}; an
   * update with a duplicate name or without the rest entry is logged and the
   * running order stays.
   */
  toolOrder: Volatile<string[] | null | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-system-prompt -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tencent-docs -->
<a id="deepseek-aidsh-tencent-docs"></a>

## `@deepseek-ai/dsh-tencent-docs`

- `inject`: `mcpManager` · `systemPrompt`
- `source`: [`packages/connector/tencent-docs/src/index.ts`](../packages/connector/tencent-docs/src/index.ts)

```ts config-catalog
/** Tencent Docs MCP endpoint and tool loading for the managed server entry. */
export interface Config {
  /** Streamable HTTP MCP endpoint; defaults to Tencent Docs' hosted server. */
  url: string
  /** `on-demand` (default) keeps Tencent Docs' tools hidden from each agent until it loads them; `eager` sends all of them. */
  toolLoading: 'eager' | 'on-demand'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tencent-docs -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tencent-meeting -->
<a id="deepseek-aidsh-tencent-meeting"></a>

## `@deepseek-ai/dsh-tencent-meeting`

- `inject`: `cliAccounts` · `upstreamSkills`
- `source`: [`packages/connector/tencent-meeting/src/index.ts`](../packages/connector/tencent-meeting/src/index.ts)

```ts config-catalog
/** Where tmeet and the upstream guide are. */
export interface Config {
  /** Absolute directory holding the `tmeet` executable; defaults to the installed `@tencentcloud/tmeet` executable for this platform. */
  binDir?: string
  /** Absolute directory holding the upstream guide at its repository paths; when set, nothing is downloaded. */
  skillsDir?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tencent-meeting -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-terminal-bash -->
<a id="deepseek-aidsh-terminal-bash"></a>

## `@deepseek-ai/dsh-terminal-bash`

- `inject`: `terminals` · `sandboxPolicy` · `subprocess` · `workingDirectory`
- `source`: [`packages/terminal/terminal-bash/src/config.ts`](../packages/terminal/terminal-bash/src/config.ts)

```ts config-catalog
/** Public plugin configuration. */
export interface Config {
  /** Backend registry type (default: `shell`). */
  backendType?: string
  /** Interactive shell dialect (default: `bash`); selects the argv/env/startup defaults. */
  shellDialect?: ShellDialect
  /** Interactive shell executable (default per dialect: `/bin/bash`, or the resolved pwsh). */
  shellPath?: string
  /** Shell arguments (default per dialect: bash `--noprofile --norc -i`, pwsh `-NoLogo -NoProfile`). */
  shellArgs?: string[]
  /** Terminal rows. */
  rows?: number
  /** Terminal columns. */
  cols?: number
  /** Maximum retained logical lines. */
  scrollbackLines?: number
  /** Maximum retained UTF-8 bytes. */
  scrollbackMaxBytes?: number
  /** Maximum bytes returned by one read or settled viewport. */
  maxReadBytes?: number
  /** Readiness polling interval. */
  pollIntervalMs?: number
  /** Delay before Linux exact syscall probes. */
  exactProbeAfterMs?: number
  /** Silence duration that yields `inferred_idle`. */
  idleSilenceMs?: number
  /**
   * Extra wait beyond `idleSilenceMs`, once a prompt marker was seen, for the shell to
   * regain the foreground before `inferred_idle` settles; at least one `pollIntervalMs`.
   */
  handoffGraceMs?: number
  /**
   * Extra wait beyond `idleSilenceMs` and `handoffGraceMs`, once a prompt marker was seen but
   * its printable tail has not arrived, before `inferred_idle` settles. The marker is written
   * by the shell's own prompt function and the tail by the same render, so a missing tail is a
   * delivery delay on a contended host rather than an absent prompt. Zero keeps the bound at
   * `idleSilenceMs + handoffGraceMs`; any other value covers at least one `pollIntervalMs`, so a
   * nonzero tolerance always contains a readiness poll.
   */
  promptTailGraceMs?: number
  /** Absolute bound for one send and the complete pwsh startup sequence. */
  timeoutMs?: number
  /** Grace before teardown escalates to `SIGKILL`. */
  disposeGraceMs?: number
}

/** One supported interactive shell dialect. */
export type ShellDialect = 'bash' | 'pwsh'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-terminal-bash -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-terminal-panel -->
<a id="deepseek-aidsh-terminal-panel"></a>

## `@deepseek-ai/dsh-terminal-panel`

- `inject`: `terminals` · `terminalController` · `sandboxPolicy` · `tools` · `systemPrompt`
- `source`: [`packages/experimental/terminal-panel/src/config.ts`](../packages/experimental/terminal-panel/src/config.ts)

```ts config-catalog
/** Public plugin configuration. */
export interface Config {
  /** Terminal registry type served by sidebar terminals. */
  backendType: string
  /** Initial terminal width; an attached sidebar view resizes it to its panel. */
  cols: number
  /** Initial terminal height; an attached sidebar view resizes it to its panel. */
  rows: number
  /** Executable names tried among the discovered shells before the execution environment's default shell. */
  preferredShells: string[]
  /** Variables added to Agent terminal environments, such as pagers that would otherwise wait for input. */
  environment: Record<string, string>
  /** Output silence that ends shell startup once the shell owns the foreground. */
  startupSilenceMs: number
  /** Bound on shell startup, including the person's startup files. */
  startupTimeoutMs: number
  /** Output silence after which a send checks whether the shell or a reading program waits for input. */
  promptSilenceMs: number
  /** Minimum interval between foreground process inspections, each of which may start `ps` twice. */
  probeIntervalMs: number
  /** Output silence that ends a send as `inferred_idle`. */
  idleSilenceMs: number
  /** Bound on one send. */
  timeoutMs: number
  /** Maximum UTF-8 bytes in one screen read, send output or startup screen. */
  maxReadBytes: number
  /** Register `user_terminal_list` and `user_terminal_read`, whose screen text enters the Session log and model requests. */
  readUserTerminals: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-terminal-panel -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-text-to-speech -->
<a id="deepseek-aidsh-text-to-speech"></a>

## `@deepseek-ai/dsh-text-to-speech`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/text-to-speech/src/index.ts`](../packages/experimental/text-to-speech/src/index.ts)

```ts config-catalog
/** Composition choice and the live voice preference, both read when a synthesis is resolved. */
export interface Config {
  /** Id of the registered provider that speaks every request. */
  defaultProvider: string
  /** Saved voice id, written by `configure()`; absent, or a voice the provider does not offer, selects the provider's default. */
  voice: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-text-to-speech -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-text-to-speech-deepseek -->
<a id="deepseek-aidsh-text-to-speech-deepseek"></a>

## `@deepseek-ai/dsh-text-to-speech-deepseek`

- `inject`: `textToSpeech` · `deepseekAuth`
- `source`: [`packages/experimental/text-to-speech-deepseek/src/config.ts`](../packages/experimental/text-to-speech-deepseek/src/config.ts)

```ts config-catalog
/** Registration id and the wait bound of one synthesis request; `ctx.deepseekAuth` supplies the endpoint and credential. */
export interface Config {
  /** Unique registration id; `text-to-speech` selects this exact id. */
  providerId: string
  /** Longest wait, in milliseconds, for the next audio bytes while a consumer is asking, the first bytes included. */
  idleTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-text-to-speech-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-time-context -->
<a id="deepseek-aidsh-time-context"></a>

## `@deepseek-ai/dsh-time-context`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/context/time-context/src/index.ts`](../packages/context/time-context/src/index.ts)

```ts config-catalog
/** Request-preparation clock formatting and append scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Fallback display zone when the open turn has no unique browser zone. Omit to use the process zone. */
  timeZone?: string
  /** Minimum milliseconds between durable injections in one session. Defaults to 600000 (10 minutes); 0 injects at every eligible step. */
  refreshIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-time-context -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-time-gap -->
<a id="deepseek-aidsh-time-gap"></a>

## `@deepseek-ai/dsh-time-gap`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/fork/time-gap/src/index.ts`](../packages/fork/time-gap/src/index.ts)

```ts config-catalog
/** Settings, edited in Settings → 订阅与监控 through the All settings card. */
export interface Config {
  /** Add the notice at all. */
  enabled: boolean
  /** Shortest silence, in milliseconds, after which an incoming input gets the notice. */
  thresholdMs: number
  /** IANA zone of the times in the notice. */
  timeZone: string
  /** Presets whose Sessions never get the notice. */
  excludePresets: string[]
  /** Presets whose prompts carry someone else's words (a channel bot), so the notice says "the sender". */
  senderPresets: string[]
  /** Owner-relay channels that write their own time check before the owner's messages in the Sessions they claim. */
  deferChannels: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-time-gap -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-timeline -->
<a id="deepseek-aidsh-timeline"></a>

## `@deepseek-ai/dsh-timeline`

- `inject`: `agents` · `sessions` · `sessionProjections` · `tools` · `llm` · `systemPrompt`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/timeline/src/config.ts`](../packages/experimental/timeline/src/config.ts)

```ts config-catalog
/** Loader input with live references for settings that can change without a restart. */
export interface PluginConfig extends Pick<Config, 'maxTasks' | 'maxTrees' | 'maxConcurrent' | 'timeoutMs' | 'maxResponseBytes' | 'reportMaxTokens'> {
  /** Generate new interval reports. */
  reportsEnabled: Volatile<Config['reportsEnabled']>
  /** Minimum elapsed time between reports, in milliseconds. */
  intervalMs: Volatile<Config['intervalMs']>
  /** Ratios between successive report periods. */
  rollupFactors: Volatile<Config['rollupFactors']>
  /** Language for task trees, report summaries, and discussion replies. */
  language: Volatile<Config['language']>
  /** Number of decimal places in displayed progress. */
  progressDecimals: Volatile<Config['progressDecimals']>
  /** Show progress by status on the bar. */
  segmentedProgress: Volatile<Config['segmentedProgress']>
  /** Keep Todo tools available when the agent preset provides them. */
  allowTodo: Volatile<Config['allowTodo']>
  /** Open the sidebar when the first task tree appears in a conversation. */
  autoOpenSidebar: Volatile<Config['autoOpenSidebar']>
  /** Agent iterations without an update before a reminder. */
  reminderIterations: Volatile<Config['reminderIterations']>
  /** Writing guidance for the task update tool. */
  taskPrompt: Volatile<Config['taskPrompt']>
  /** Instructions shared by all report levels. */
  summaryPrompt: Volatile<Config['summaryPrompt']>
  /** Extra report instructions for each level. */
  levelPrompts: Volatile<Config['levelPrompts']>
}

/** Profile-owned task tracking, report cadence, and summarization instructions. */
export interface Config {
  /** Generate new interval reports. */
  reportsEnabled: boolean
  /** Minimum elapsed time between reports, in milliseconds. */
  intervalMs: number
  /** Ratios between successive report periods. */
  rollupFactors: number[]
  /** Language for task trees, report summaries, and discussion replies. */
  language: Language
  /** Host display language used for task and report text. */
  uiLanguage: OutputLanguage
  /** Number of decimal places in displayed progress. */
  progressDecimals: ProgressPrecision
  /** Show progress by status on the bar. */
  segmentedProgress: boolean
  /** Keep Todo tools available when the agent preset provides them. */
  allowTodo: boolean
  /** Open the sidebar when the first task tree appears in a conversation. */
  autoOpenSidebar: boolean
  /** Agent iterations without an update before a reminder. */
  reminderIterations: number
  /** Maximum tasks in one tree. */
  maxTasks: number
  /** Maximum trees in a session. */
  maxTrees: number
  /** Maximum simultaneous report requests. */
  maxConcurrent: number
  /** Maximum time for a report request, in milliseconds. */
  timeoutMs: number
  /** Maximum bytes accepted from a report response. */
  maxResponseBytes: number
  /** Writing guidance for the task update tool. */
  taskPrompt: string
  /** Instructions shared by all report levels. */
  summaryPrompt: string
  /** Extra report instructions for each level. */
  levelPrompts: string[]
  /** Maximum model tokens in one report response. */
  reportMaxTokens: number
}

/** A fixed output language, the app preference, or the language the agent chooses from the chat. */
export type Language = (typeof languages)[number]

/** One language supported for Timeline model output. */
export type OutputLanguage = (typeof outputLanguages)[number]

/** Number of displayed decimal places. */
export type ProgressPrecision = (typeof progressPrecisions)[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-timeline -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tmux-context -->
<a id="deepseek-aidsh-tmux-context"></a>

## `@deepseek-ai/dsh-tmux-context`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/context/tmux-context/src/index.ts`](../packages/context/tmux-context/src/index.ts)

```ts config-catalog
/** Per-turn tmux-location scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Minimum milliseconds between durable injections in one session. Omit or set to 0 to inject on every eligible change. */
  refreshIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tmux-context -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-token-meter -->
<a id="deepseek-aidsh-token-meter"></a>

## `@deepseek-ai/dsh-token-meter`

- `inject`: `sessionProjections`
- `source`: [`packages/llm/token-meter/src/types.ts`](../packages/llm/token-meter/src/types.ts)

```ts config-catalog
/** Token-meter plugin configuration; the fixed estimator has no settings. */
export type TokenMeterConfig = Record<string, never>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-token-meter -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-agent-team -->
<a id="deepseek-aidsh-tool-agent-team"></a>

## `@deepseek-ai/dsh-tool-agent-team`

- `inject`: `agentTeams` · `subagents` · `tools` · `systemPrompt` · `agents`
- `source`: [`packages/team/tool-agent-team/src/index.ts`](../packages/team/tool-agent-team/src/index.ts)

```ts config-catalog
/** The Team tool plugin takes no configuration. */
export type Config = Record<never, never>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-agent-team -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-ask-user -->
<a id="deepseek-aidsh-tool-ask-user"></a>

## `@deepseek-ai/dsh-tool-ask-user`

- `inject`: `tools` · `userQuestions`
- `source`: [`packages/interaction/tool-ask-user/src/index.ts`](../packages/interaction/tool-ask-user/src/index.ts)

```ts config-catalog
/** Cordis row selecting the tool schema and its default foreground wait. */
export interface Config {
  /** Tool definition selected by this Cordis row. Defaults to the blocking legacy tool. */
  mode?: 'legacy' | 'timed'
  /** Foreground wait before automatic continuation. Defaults to 120 seconds. */
  timeout?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-ask-user -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-bash -->
<a id="deepseek-aidsh-tool-bash"></a>

## `@deepseek-ai/dsh-tool-bash`

- `inject`: `tools` · `shell` · `systemPrompt` · `shellEnv` · `workingDirectory`
- `source`: [`packages/shell/tool-bash/src/index.ts`](../packages/shell/tool-bash/src/index.ts)

```ts config-catalog
/** Configuration for the bash tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
  /**
   * How long a foreground command that timed out may keep running as a
   * background job, in whole milliseconds counted from that timeout (default
   * 3600000, at most 2147483647). A command still running then is killed and
   * its owner gets the completion notice with the reason. Commands started
   * with `run_in_background` have no such limit.
   */
  promotedMaxRuntimeMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-bash -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-bash-persistent -->
<a id="deepseek-aidsh-tool-bash-persistent"></a>

## `@deepseek-ai/dsh-tool-bash-persistent`

- `inject`: `tools` · `terminals` · `workingDirectory`
- `source`: [`packages/shell/tool-bash-persistent/src/index.ts`](../packages/shell/tool-bash-persistent/src/index.ts)

```ts config-catalog
/** Configuration for the persistent Bash tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-bash-persistent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-courses -->
<a id="deepseek-aidsh-tool-courses"></a>

## `@deepseek-ai/dsh-tool-courses`

- `inject`: `tools`
- `source`: [`packages/fork/tool-courses/src/index.ts`](../packages/fork/tool-courses/src/index.ts)

```ts config-catalog
/** Plugin configuration; it only affects `courses_capture_pages` and `courses_run_collector`. */
export interface Config {
  /** Absolute directory of the capture files; defaults to `$DSH_HOME/data/courses/captures`. */
  capturesDir?: string
  /** Deadline of one page, from opening it to a stable capture, in milliseconds. */
  timeoutMs: number
  /** Absolute install directory of the courses collector; `courses_run_collector` registers only when it is set. */
  collectorDir?: string
  /** Absolute directory of the collector's report files; defaults to `$DSH_HOME/data/courses`. */
  reportsDir?: string
  /** Longest collector run, in milliseconds; the run is stopped after it. */
  collectorTimeoutMs: number
  /** Most bytes of the collector's printed output kept for the answer, per stream. */
  collectorOutputBytes: number
  /** Course sync schedules whose runs are held open until the collector's report shows nothing left to do. */
  completion: {
    /** The schedules and the report that judges each one's runs; none holds no run open. */
    schedules: HeldSchedule[]
    /** Continuation rounds one run may take after its first turn before it ends with what is still outstanding. */
    maxRounds: number
    /** Most characters of the outstanding list one continuation carries, and of the final summary. */
    listChars: number
  }
}

/** One schedule whose runs are held open, and the report that judges them. */
export interface HeldSchedule {
  /** The schedule task id, `schedule-<uuid>`. */
  readonly id: string
  /** The collector report that judges its runs. */
  readonly report: HeldReport
}

/** One report of {@link HELD_REPORTS}. */
export type HeldReport = typeof HELD_REPORTS[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-courses -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-cua -->
<a id="deepseek-aidsh-tool-cua"></a>

## `@deepseek-ai/dsh-tool-cua`

- `inject`: `tools` · `systemPrompt`
- `source`: [`packages/computer-use/tool-cua/src/index.ts`](../packages/computer-use/tool-cua/src/index.ts)

```ts config-catalog
/** Tool exposed by this preset when native Computer use is available. */
export interface Config {
  /** Defaults to `cua_run_code`. Select `cua` for direct calls or `tools.cua` inside PTC. */
  exposedTool: 'cua' | 'cua_run_code'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-cua -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-document -->
<a id="deepseek-aidsh-tool-document"></a>

## `@deepseek-ai/dsh-tool-document`

- `inject`: `tools` · `fs` · `workingDirectory` · `agents`
- `source`: [`packages/document/tool-document/src/index.ts`](../packages/document/tool-document/src/index.ts)

```ts config-catalog
/** Activation skills and render bounds; lower deployment attachment limits take precedence. */
export interface Config {
  /** Skill names whose successful loading admits all three tools from the following step. */
  activationSkills: string[]
  /** Maximum images one render returns, including worksheet fragments. */
  maxImages: number
  /** Maximum pixels of each image. */
  maxImagePixels: number
  /** Maximum width and height of each image in pixels. */
  maxImageDimension: number
  /** Maximum PNG bytes across all images of one render. */
  maxImageBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-document -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-fs -->
<a id="deepseek-aidsh-tool-fs"></a>

## `@deepseek-ai/dsh-tool-fs`

- `inject`: `tools` · `fs` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/fs/tool-fs/src/index.ts`](../packages/fs/tool-fs/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `Config` supplies the defaults). */
export interface Config {
  /** Register `read` and its guidance. Defaults to true. */
  read?: boolean
  /** Register `read_image` while an attachment store is mounted. Defaults to true. */
  readImage?: boolean
  /** Register `write` and its guidance. Defaults to true. */
  write?: boolean
  /** Register `edit` and its guidance. Defaults to true. */
  edit?: boolean
  /** Register `apply_patch` and its guidance. Defaults to the resolved `edit` value. */
  applyPatch?: boolean
  /** Default and maximum number of lines returned by one `read` call. */
  readLimit?: number
  /** Maximum characters returned for a single line before truncation. */
  readMaxLineLength?: number
  /** Maximum bytes returned for the selected lines of one `read` call. */
  readMaxBytes?: number
  /** Files at or above this size stream instead of loading whole into memory. */
  readStreamMinSize?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-fs -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-fs-search -->
<a id="deepseek-aidsh-tool-fs-search"></a>

## `@deepseek-ai/dsh-tool-fs-search`

- `inject`: `tools` · `systemPrompt` · `subprocess` · `workingDirectory`
- `source`: [`packages/fs/tool-fs-search/src/index.ts`](../packages/fs/tool-fs-search/src/index.ts)

```ts config-catalog
/** Plugin config; over-cap glob sampling is an explicit deployment choice and the remaining fields have defaults. */
export interface Config {
  /** Whether an over-cap `glob` page is sampled across top-level entries instead of taking the modification-time head. */
  sampleOverCapGlobResults: boolean
  /** Max paths one `glob` call retains inline; later paths go to the formatted spill file. */
  globMaxResults?: number
  /** Max flat matches one `grep` call retains inline; later matches go to the formatted spill file. */
  grepMaxMatches?: number
  /** Max bytes retained for one matched-line preview (the cut preserves UTF-8 boundaries). */
  grepMaxLineBytes?: number
  /** Max bytes of one search's serialized `presentationMeta`; trailing groups/paths drop past it so the persisted card stays bounded. */
  searchMetaMaxBytes?: number
  /** Max complete raw `rg` stdout bytes a search will parse; larger raw output fails with `SEARCH_RAW_OUTPUT_OVERFLOW`. */
  rawOutputMaxBytes?: number
  /** Terminate-escalation grace (ms), handed to the subprocess seam and bounded by `MAX_TIMER_DELAY_MS`. */
  graceMs?: number
  /**
   * Max bytes retained for one search's stderr tail; the excerpt rides in
   * `SEARCH_*` error messages and in a partial search's model-facing result.
   */
  stderrMaxBytes?: number
  /**
   * Cooperative tool-call timeout budget (ms) on both tools, enforced by
   * `@deepseek-ai/dsh-tool-call-timeout-policy` through `exec.signal`.
   */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-fs-search -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-gmail -->
<a id="deepseek-aidsh-tool-gmail"></a>

## `@deepseek-ai/dsh-tool-gmail`

- `inject`: `tools`
- `source`: [`packages/fork/tool-gmail/src/index.ts`](../packages/fork/tool-gmail/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** IANA zone dates are shown in. */
  timeZone: string
  /** Owner tools, job-address verification only, triage reads only, reads plus drafts, or those plus surfacing a thread to the owner. */
  mode?: 'full' | 'verification-only' | 'inbox-only' | 'inbox-draft' | 'inbox-triage'
  /** In `verification-only`, the job address whose mail `gmail_verification_code` reads; required there. */
  recipient?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-gmail -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-goal -->
<a id="deepseek-aidsh-tool-goal"></a>

## `@deepseek-ai/dsh-tool-goal`

- `inject`: `agents` · `goals` · `tools` · `systemPrompt` · `sessionProjections`
- `source`: [`packages/goal/tool-goal/src/index.ts`](../packages/goal/tool-goal/src/index.ts)

```ts config-catalog
/** Model policy and hard lower bounds for goal-state updates. */
export interface Config {
  /** Minimum admitted goal rounds before the model may self-report `blocked`. */
  blockedAfterConsecutiveRounds?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-goal -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-job-apply -->
<a id="deepseek-aidsh-tool-job-apply"></a>

## `@deepseek-ai/dsh-tool-job-apply`

- `inject`: `tools`
- `source`: [`packages/fork/tool-job-apply/src/index.ts`](../packages/fork/tool-job-apply/src/index.ts)

```ts config-catalog
interface Config {
  /** Absolute path of the deployment-owned job clone that every repository, log, and issue operation reads and writes. */
  root: string
  /** Tool roster of the preset that mounts this row: `apply` fills applications, `inbox` triages replies, `lead` runs a batch. */
  mode?: 'apply' | 'inbox' | 'lead'
  /** Trusted path of the existing batch runbook `lead` hands to its workers; ignored by the other modes. */
  batchRunbook?: string
  /**
   * Check a cover letter through `ctx.contentGuard.checkWrite` before `job_cover_convert` turns it into a file: a letter
   * that carries out a sentence a screened page read removed is not converted. Fails when the guard is not mounted.
   */
  screenWrites?: boolean
  /**
   * The only `PATH` the fixed `git` and `gh` commands run with, and where both are looked up: colon-separated absolute
   * directories, never the Host's own `PATH`. The default finds `/usr/bin/git` and Homebrew's `gh` on macOS, and both in
   * `/usr/bin` on Debian.
   */
  commandPath?: string
  /** HTTPS endpoint `job_resume_tailor` posts a job description to (`apply` only); the Host's `RESUME_TAILOR_PAT` authorizes it. */
  tailorEndpoint?: string
  /** HTTPS origin the tailored PDF must be downloaded from; a PDF link to any other origin is refused. */
  tailorSiteOrigin?: string
  /** Employer-facing PDF name used when the download's `content-disposition` names no safe one. */
  tailorFileName?: string
  /** Time budget in milliseconds for the variant request and the PDF download together. */
  tailorTimeoutMs?: number
  /** Time budget in milliseconds for the variant request alone; the service may take about 170 s before it answers. */
  tailorRequestTimeoutMs?: number
  /** Largest tailored PDF accepted, in bytes. */
  tailorMaxBytes?: number
  /** HTTPS endpoint `job_write` posts a cover-letter or form-answer request to (`apply` only), with the same credential. */
  writeEndpoint?: string
  /** Time budget in milliseconds for one `job_write` request. */
  writeTimeoutMs?: number
  /**
   * Number of the owner's to-do index issue that owner and question issues are added to and ticked in. Unset, the
   * "Owner to-do index: issue #N" rule in the clone's answers.md names it; with neither, that step is skipped.
   */
  indexIssue?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-job-apply -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-jobs -->
<a id="deepseek-aidsh-tool-jobs"></a>

## `@deepseek-ai/dsh-tool-jobs`

- `inject`: `tools` · `jobs` · `systemPrompt`
- `source`: [`packages/jobs/tool-jobs/src/index.ts`](../packages/jobs/tool-jobs/src/index.ts)

```ts config-catalog
/** Configures bounded `job_output` waits and completion-notice delivery. */
export interface Config {
  /** Wait duration applied when `job_output` sets `wait` without `timeout_ms` (default 30s). */
  waitTimeoutMs?: number
  /** Hard cap on any single wait; a larger model-supplied `timeout_ms` is clamped down to it (default 10min). */
  maxWaitTimeoutMs?: number
  /** Whether a completion opens a turn on an idle owner (default `wakeup`). */
  completionDelivery?: CompletionDelivery
  /**
   * Turns one owner may have opened by completion wakes before the next
   * notice degrades to injection, reset by any user-authored input. Absent by
   * default: every idle completion wakes its owner. Set it to bound the
   * self-exciting chain where a woken turn starts the job whose completion
   * wakes it again, at the cost of notices past the cap waiting silently for
   * the next user input.
   */
  maxConsecutiveWakes?: number
  /**
   * Largest complete completion notice, in UTF-8 bytes, that carries the
   * job's output and final result inline (default 2048); a larger one, or one
   * over the producer's `outputLimitBytes`, leaves them for `job_output`. 0
   * never inlines.
   */
  inlineOutputBytes?: number
}

/**
 * How an uncollected completion reaches an owner that is already idle: `wakeup`
 * opens a turn for it, `quiet` leaves it pending until something else wakes the
 * owner. A busy owner is injected either way.
 */
export type CompletionDelivery = 'quiet' | 'wakeup'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-jobs -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-lsp -->
<a id="deepseek-aidsh-tool-lsp"></a>

## `@deepseek-ai/dsh-tool-lsp`

- `inject`: `tools` · `lsp` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/lsp/tool-lsp/src/index.ts`](../packages/lsp/tool-lsp/src/index.ts)

```ts config-catalog
/** Plugin configuration: result caps and the timeout budget. */
export interface Config {
  /** Largest number of rendered locations before an omission marker (default 100). */
  maxLocations?: number
  /** Largest complete rendered result in characters, including truncation metadata (default 16000). */
  maxResultChars?: number
  /** Tool-call timeout budget in ms (default 60000). */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-lsp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-present -->
<a id="deepseek-aidsh-tool-present"></a>

## `@deepseek-ai/dsh-tool-present`

- `inject`: `tools` · `fs` · `agents` · `workingDirectory`
- `source`: [`packages/deliverables/tool-present/src/index.ts`](../packages/deliverables/tool-present/src/index.ts)

```ts config-catalog
/** Per-call delivery limit. */
export interface Config {
  /** Maximum number of files in one call. */
  maxFiles: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-present -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-push -->
<a id="deepseek-aidsh-tool-push"></a>

## `@deepseek-ai/dsh-tool-push`

- `inject`: `tools` · `credentials`
- `source`: [`packages/fork/tool-push/src/index.ts`](../packages/fork/tool-push/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** Platform base, without a trailing slash. */
  apiBase: string
  /** Name of the PAT that may post to the message bus. */
  tokenEnv: string
  /** `source` of every message. */
  source: string
  /** Bus channel the messages are kept in. */
  channel: string
  /** Priority of a push. */
  pushPriority: number
  /** Timeout of one post, in milliseconds. */
  requestTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-push -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh -->
<a id="deepseek-aidsh-tool-pwsh"></a>

## `@deepseek-ai/dsh-tool-pwsh`

- `inject`: `tools` · `shell` · `systemPrompt` · `shellEnv` · `workingDirectory`
- `source`: [`packages/shell/tool-pwsh/src/index.ts`](../packages/shell/tool-pwsh/src/index.ts)

```ts config-catalog
/** Configuration for the pwsh tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
  /**
   * How long a foreground command that timed out may keep running as a
   * background job, in whole milliseconds counted from that timeout (default
   * 3600000, at most 2147483647). A command still running then is killed and
   * its owner gets the completion notice with the reason. Commands started
   * with `run_in_background` have no such limit.
   */
  promotedMaxRuntimeMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh-persistent -->
<a id="deepseek-aidsh-tool-pwsh-persistent"></a>

## `@deepseek-ai/dsh-tool-pwsh-persistent`

- `inject`: `tools` · `terminals` · `workingDirectory`
- `source`: [`packages/shell/tool-pwsh-persistent/src/index.ts`](../packages/shell/tool-pwsh-persistent/src/index.ts)

```ts config-catalog
/** Configuration for the persistent pwsh tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh-persistent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-qq -->
<a id="deepseek-aidsh-tool-qq"></a>

## `@deepseek-ai/dsh-tool-qq`

- `inject`: `tools`
- `source`: [`packages/fork/tool-qq/src/index.ts`](../packages/fork/tool-qq/src/index.ts)

```ts config-catalog
/** Which tools the plugin registers. */
export interface Config {
  /**
   * `read` (the default): the read tools and `qq_forget`, for the main agent. `digest`: only `qq_digest_write` and
   * `qq_group_note`, for the `qq-digest` preset, whose Session writes the digest and the notes of the one group it is
   * digesting; the observer binds both to that Session and that group, so they can touch nothing else.
   */
  mode: 'read' | 'digest'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-qq -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-registry-native -->
<a id="deepseek-aidsh-tool-registry-native"></a>

## `@deepseek-ai/dsh-tool-registry-native`

- `inject`: `tools`
- `source`: [`packages/core/tool-registry-native/src/index.ts`](../packages/core/tool-registry-native/src/index.ts)

```ts config-catalog
/** Limits on the tools offered by this root. */
export interface Config {
  /** Names this root may declare and execute. Omit to offer all visible tools or pass an empty list to offer none. */
  allow?: string[] | undefined
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-registry-native -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-registry-ptc -->
<a id="deepseek-aidsh-tool-registry-ptc"></a>

## `@deepseek-ai/dsh-tool-registry-ptc`

- `inject`: `tools` · `systemPrompt` · `ptcRuntime`
- `source`: [`packages/core/tool-registry-ptc/src/config.ts`](../packages/core/tool-registry-ptc/src/config.ts)

```ts config-catalog
/** Program execution limits. */
export interface Config {
  /** Nested tool-call attempts per minute of resolved runtime timeout, including failed calls. */
  maxSubCallsPerMinute: number
  /** Maximum overlapping concurrency-safe program subcalls. */
  maxParallelSubCalls: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-registry-ptc -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-session-query -->
<a id="deepseek-aidsh-tool-session-query"></a>

## `@deepseek-ai/dsh-tool-session-query`

- `inject`: `tools` · `systemPrompt` · `sessionQuery` · `agents`
- `source`: [`packages/experimental/tool-session-query/src/index.ts`](../packages/experimental/tool-session-query/src/index.ts)

```ts config-catalog
/** Deployment-owned search count and timeout bounds. */
export interface Config {
  /** Maximum authorized hits returned by one search call. Defaults to 100. */
  maxSearchResults?: number
  /** Cooperative full-text search deadline in milliseconds. Defaults to 30000. */
  searchTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-session-query -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-skill -->
<a id="deepseek-aidsh-tool-skill"></a>

## `@deepseek-ai/dsh-tool-skill`

- `inject`: `agents` · `tools` · `skills` · `workingDirectory`
- `source`: [`packages/skill/tool-skill/src/index.ts`](../packages/skill/tool-skill/src/index.ts)

```ts config-catalog
/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /** Exact skill names omitted from this tool's catalog, named loads and user invocations. */
  excludedSkills?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-skill -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-str-replace-editor -->
<a id="deepseek-aidsh-tool-str-replace-editor"></a>

## `@deepseek-ai/dsh-tool-str-replace-editor`

- `inject`: `tools` · `fs`
- `source`: [`packages/fs/tool-str-replace-editor/src/index.ts`](../packages/fs/tool-str-replace-editor/src/index.ts)

```ts config-catalog
/** Configuration for the string-replacement editor tool. */
export interface Config {
  /** Maximum returned view characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-str-replace-editor -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent -->
<a id="deepseek-aidsh-tool-subagent"></a>

## `@deepseek-ai/dsh-tool-subagent`

- `inject`: `tools` · `subagents` · `systemPrompt`
- `refs`: [`AgentOptions`](subsystems/core.zh.md)
- `source`: [`packages/subagent/tool-subagent/src/index.ts`](../packages/subagent/tool-subagent/src/index.ts)

```ts config-catalog
/** Config: which registered provider this tool delegates to, plus child defaults. */
export interface Config extends PresetSelectionConfig {
  /** The `ctx.subagents` provider name to start runs on (e.g. `spawn`, `acp`). */
  provider: string
  /**
   * Model-facing tool name (default `subagent`). Each loaded instance must use
   * a distinct name.
   */
  toolName?: string
  /**
   * Expose optional child `provider`, `model`, and `reasoning_effort` fields.
   * Requires provider `agentOptions` support. Each call enforces the current
   * Host setting, or restricts explicit selection to the current parent route.
   */
  modelSelection?: boolean
  /**
   * Register the shared `list_subagent_models` tool for this scope.
   * Enable on only one instance per scope; defaults to false and does not
   * enable model selection. Discovery is removed when this instance unloads.
   */
  modelDiscovery?: boolean
  /**
   * Agent options applied to every child; omitted fields use child-loop defaults.
   */
  agentOptions?: AgentOptions
  /**
   * Maximum child depth: a non-negative safe integer (`0` forbids delegation),
   * or `'provider-managed'` to send no cap. A numeric cap
   * requires the provider's `depthLimit` capability (mount fails loud
   * otherwise). The provider checks the calling agent's current depth at every
   * start; the tool remains model-visible so runtime policy owns rejection.
   * `'provider-managed'` is for an out-of-process provider whose recursion
   * budget belongs to the child runtime or its own deployment. Omission reads
   * the current Host subagent depth setting (default `1`) at each delegation.
   */
  maxDepth?: number | 'provider-managed'
}

/** Optional default and model-selectable preset ids for a spawn tool. */
export interface PresetSelectionConfig {
  /** Default independent preset; omission inherits the parent when the model makes no selection. */
  agentPreset?: string
  /** Non-empty allowlist exposing agent_preset to the model; omission disables model selection. */
  allowedAgentPresets?: string[] | undefined
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent-control -->
<a id="deepseek-aidsh-tool-subagent-control"></a>

## `@deepseek-ai/dsh-tool-subagent-control`

- `inject`: `tools` · `subagents` · `agents` · `systemPrompt`
- `source`: [`packages/subagent/tool-subagent-control/src/index.ts`](../packages/subagent/tool-subagent-control/src/index.ts)

```ts config-catalog
/** Optional subagent control tools. */
export interface Config {
  /** Register `interrupt_agent`. Defaults to true; false leaves the service API available. */
  interrupt?: boolean
  /** Register `wait_agent`. Defaults to true. */
  wait?: boolean
  /**
   * Noun phrase naming the role of this tree's root agent, such as `the job application lead`. The root's
   * identity and every member's view of the root use it beside the root's name; unset keeps the generic wording.
   */
  rootRole?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent-control -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-terminal -->
<a id="deepseek-aidsh-tool-terminal"></a>

## `@deepseek-ai/dsh-tool-terminal`

- `inject`: `terminals` · `tools` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/experimental/tool-terminal/src/index.ts`](../packages/experimental/tool-terminal/src/index.ts)

```ts config-catalog
/** Model-facing terminal tool configuration. */
export interface Config {
  /** Expose `run_in_background` and accept background sends (default true). */
  enableRunInBackground?: boolean
  /** Maximum UTF-8 bytes in one complete terminal or task-output result. */
  maxResultBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-terminal -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-todo -->
<a id="deepseek-aidsh-tool-todo"></a>

## `@deepseek-ai/dsh-tool-todo`

- `inject`: `tools` · `sessionProjections`
- `source`: [`packages/todo/tool-todo/src/index.ts`](../packages/todo/tool-todo/src/index.ts)

```ts config-catalog
/** Model-facing todo tool configuration. */
export interface Config {
  /**
   * Required deployment choice for whether several todos may be `in_progress` at once. True suits
   * agents that run subagents or commands concurrently, and the
   * description then instructs the model to mark every actively worked task. False restores the
   * single-active discipline: the description asks for exactly one, and a call marking more is
   * rejected.
   */
  allowParallelInProgress: boolean
  /** Optional stale-list update reminder policy; disabled by default until opted in. */
  reminder?: ReminderConfig
}

/** Advisory stale-list reminder configuration. */
export interface ReminderConfig {
  /** Whether to inject stale-list update reminders on accepted steps; defaults to false. */
  enabled?: boolean
  /** Completed model steps (`assistant/message` events) between reminders; defaults to 64. */
  intervalSteps?: number
  /** Maximum characters in one complete model-visible reminder; defaults to 16384. */
  maxReminderChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-todo -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-up -->
<a id="deepseek-aidsh-tool-up"></a>

## `@deepseek-ai/dsh-tool-up`

- `inject`: `tools` · `credentials`
- `source`: [`packages/fork/tool-up/src/index.ts`](../packages/fork/tool-up/src/index.ts)

```ts config-catalog
/** Notes, evidence, and the Session they belong to. */
export interface Config {
  /** The bus subscription whose persistent Session may write notes and verify evidence; any other Session is refused. */
  subscription: string
  /** Calls per turn of `bili_channel_note`, and separately of `ctx.biliEvidence.evidenceOf`. */
  callsPerTurn: number
  /** The channel notes file and its limits. */
  notes: {
    /** Absolute path of the notes file; defaults to `<DSH_HOME>/tool-up/channel-notes.json`. */
    file?: string
    /** Notes kept. */
    maxEntries: number
    /** Longest note, in characters. */
    maxChars: number
  }
  /** The evidence verifier's sender-key salt, comment cache, and per-call id limit. */
  evidence: {
    /** Absolute path of the sender-key salt; defaults to `<DSH_HOME>/tool-up/evidence-salt`, created on first use. */
    saltFile?: string
    /** Comments remembered from the Session's reads, by rpid. */
    cacheSize: number
    /** Ids looked up per call; the rest are left out. */
    maxIds: number
  }
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-up -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-voice-call -->
<a id="deepseek-aidsh-tool-voice-call"></a>

## `@deepseek-ai/dsh-tool-voice-call`

- `inject`: `tools`
- `source`: [`packages/fork/tool-voice-call/src/index.ts`](../packages/fork/tool-voice-call/src/index.ts)

```ts config-catalog
/** Configuration. */
export interface Config {
  /** Transcript lines returned to the agent, newest kept. */
  maxTranscriptLines: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-voice-call -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-watch -->
<a id="deepseek-aidsh-tool-watch"></a>

## `@deepseek-ai/dsh-tool-watch`

- `inject`: `tools`
- `source`: [`packages/fork/tool-watch/src/index.ts`](../packages/fork/tool-watch/src/index.ts)

```ts config-catalog
/** Defaults applied to watches the model creates. */
export interface Config {
  /** Absolute Workspace of Sessions that `session` watches start, unless the call names one. */
  defaultWorkspacePath: string
  /** Agent preset of those Sessions. */
  defaultAgentPreset: string
  /** Permission preset of those Sessions. */
  defaultPermissionPreset: string
  /** Seconds after the first new event during which later events join the same batch. */
  defaultCoalesceSeconds: number
  /** Batches per rolling hour of a `notify` watch. */
  defaultNotifyMaxPerHour: number
  /** Batches per rolling hour of a `session` watch. */
  defaultSessionMaxPerHour: number
  /** Events embedded in the prompt of a Session that a watch or route starts. */
  defaultMaxPromptEvents: number
  /** Characters of each event's text in that prompt. */
  defaultMaxTextChars: number
  /** Days a route's long-running Session lives before the next batch replaces it. */
  defaultRolloverDays: number
  /** Characters of the summary carried into the replacement. */
  defaultMaxSeedChars: number
  /** Changes of the notification flow that `flow_read` returns. */
  flowHistoryShown: number
  /** Event kinds without a route that `flow_read` returns. */
  flowUnroutedShown: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-watch -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-web -->
<a id="deepseek-aidsh-tool-web"></a>

## `@deepseek-ai/dsh-tool-web`

- `inject`: `tools` · `web` · `systemPrompt` · `agents`
- `source`: [`packages/web/tool-web/src/index.ts`](../packages/web/tool-web/src/index.ts)

```ts config-catalog
/** Plugin config: which web tools to register, search bounds, per-tool budgets, and the fetch output cap. */
export interface Config {
  /** Register `web_search`. Defaults to true. */
  search?: boolean
  /** Register `web_fetch`. Defaults to true. */
  fetch?: boolean
  /** Require public-only fetch transport. Defaults to false. */
  publicOnly?: boolean
  /** Upper bound on sources returned by one `web_search` call. Defaults to 10. */
  searchMaxResults?: number
  /** Upper bound on queries accepted by one `web_search` call. Defaults to 10. */
  searchMaxQueries?: number
  /** Cap on each source summary in `web_search` output, in characters. Defaults to 800. */
  searchSummaryMaxChars?: number
  /** Cooperative timeout budget (ms) for `web_fetch`. Defaults to 30000. */
  fetchTimeoutMs?: number
  /** Cooperative timeout budget (ms) for `web_search`. Defaults to 30000. */
  searchTimeoutMs?: number
  /** Cap on source characters converted and complete `web_fetch` output characters. Defaults to 200000. */
  fetchMaxOutputChars?: number
  /**
   * Helper model that answers a `web_fetch` `prompt` from the page (an OpenAI-compatible endpoint such as a self-hosted
   * vLLM). Unset: `web_fetch` has no `prompt` parameter.
   */
  fetchDigest?: FetchDigestConfig | undefined
  /**
   * Screen fetched page text through `ctx.contentGuard.screen` before `web_fetch` returns it or a helper model reads
   * it: a page's sentences written to an automated reader never reach the agent. A fetch fails when the guard is not
   * mounted or cannot screen the text. Defaults to false.
   */
  screen?: boolean
}

/** Where the helper model runs and how much of a page it reads. */
export interface FetchDigestConfig {
  /** OpenAI-compatible base including `/v1`; `/chat/completions` is appended. `baseURLEnv`, when set and present, wins. */
  baseURL?: string
  /** Name of a launch environment variable holding the base URL, for a host address kept out of shared config. */
  baseURLEnv?: string
  /** Model id the endpoint serves. */
  model: string
  /** Name of the launch environment variable holding the endpoint's bearer key; none sends no key. */
  apiKeyEnv?: string
  /** Page characters the helper reads per call, from `start`. Defaults to 120000. */
  maxInputChars?: number
  /** Longest answer, in tokens. Defaults to 1500. */
  maxOutputTokens?: number
  /** Sampling temperature sent with each request; unset sends none, for models that refuse the parameter (Claude Haiku 5.5). */
  temperature?: number
  /** Budget for the helper's answer (ms). Defaults to 25000. */
  timeoutMs?: number
  /** After a failure, calls skip the helper for this long (ms) and return the page text. Defaults to 60000. */
  retryAfterMs?: number
  /**
   * A quick readiness URL (vLLM serves `/health` beside `/v1`); a path starting with `/` resolves against the base URL.
   * When set, a call made after a quiet spell checks it first, so a sleeping host costs `healthTimeoutMs` instead of
   * the full `timeoutMs`.
   */
  healthURL?: string
  /** Budget for the readiness check (ms). Defaults to 2500. */
  healthTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-web -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-wechat -->
<a id="deepseek-aidsh-tool-wechat"></a>

## `@deepseek-ai/dsh-tool-wechat`

- `inject`: `tools` · `agents`
- `source`: [`packages/fork/tool-wechat/src/index.ts`](../packages/fork/tool-wechat/src/index.ts)

```ts config-catalog
/** Which WeChat tools a preset row exposes. */
export interface Config {
  /** Expose only `defer_deliver`, for the job workflows whose final answer is delivered later. */
  deferOnly?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-wechat -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-workspace-dependencies -->
<a id="deepseek-aidsh-tool-workspace-dependencies"></a>

## `@deepseek-ai/dsh-tool-workspace-dependencies`

- `inject`: `tools`
- `source`: [`packages/skill/tool-workspace-dependencies/src/index.ts`](../packages/skill/tool-workspace-dependencies/src/index.ts)

```ts config-catalog
/** Payload location and optional installation directory. */
export interface Config {
  /** Payload directory carrying `runtime.json` and `dependencies/`. */
  readonly source: string
  /**
   * Installation directory under the Harness home. When set, the payload is copied there on the
   * first call (the Desktop behavior); when omitted, the payload is used in place without copying,
   * which suits read-only carriers such as container image layers.
   */
  readonly root?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-workspace-dependencies -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-turn-taint -->
<a id="deepseek-aidsh-turn-taint"></a>

## `@deepseek-ai/dsh-turn-taint`

- `inject`: `tools`
- `source`: [`packages/fork/turn-taint/src/index.ts`](../packages/fork/turn-taint/src/index.ts)

```ts config-catalog
/** Settings. */
export interface Config {
  /**
   * Refuse the owner-only tools outside a clean owner turn; off only logs what would have been refused.
   * `TURN_TAINT_ENFORCE=0` in the environment turns it off whatever the configuration says.
   */
  enforce: boolean
  /** Tools that act on other sessions or machines, refused outside a clean owner turn. */
  ownerOnlyTools: string[]
  /** Tools that outlive the turn, allowed everywhere but marked when a turn that is not clean uses them. */
  auditedTools: string[]
  /** Tell the owner on WeChat about an audited call that keeps running (a recurring reminder or a watch), one merged notice per turn. */
  notify: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-turn-taint -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-typert-loader -->
<a id="deepseek-aidsh-typert-loader"></a>

## `@deepseek-ai/dsh-typert-loader`

- `inject`: `typert` · `loader`
- `source`: [`packages/typert/loader/src/index.ts`](../packages/typert/loader/src/index.ts)

```ts config-catalog
/** Additional package artifacts whose owning plugins are nested behind another Loader entry. */
export interface Config {
  /** Exact npm package names that must resolve and export `./typert`. */
  packages?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-typert-loader -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-upstream-skills -->
<a id="deepseek-aidsh-upstream-skills"></a>

## `@deepseek-ai/dsh-upstream-skills`

- `inject`: `skills`
- `source`: [`packages/connector/upstream-skills/src/index.ts`](../packages/connector/upstream-skills/src/index.ts)

```ts config-catalog
/** Where every registered plugin's upstream files are downloaded from. */
export interface Config {
  /** Archive download prefixes tried in order; each serves `<owner>/<repository>/tar.gz/<commit>`. */
  skillsUrls: string[]
  /** How long one prefix may take to deliver the whole archive before the next one is tried. */
  skillsTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-upstream-skills -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-user-approval -->
<a id="deepseek-aidsh-user-approval"></a>

## `@deepseek-ai/dsh-user-approval`

- `inject`: `sessionProjections`
- `source`: [`packages/interaction/user-approval/src/index.ts`](../packages/interaction/user-approval/src/index.ts)

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * The deployment's default {@link ApprovalPolicy} for sessions without an
   * `approval/policy` override — `'ask'` delegates to the composed answerers
   * (fail-closed with none); `'never'` auto-rejects every ask without
   * prompting (the deterministic CI/unattended stance).
   */
  readonly policy?: ApprovalPolicy
}

/**
 * A session's approval policy — what happens to an {@link ApprovalService}
 * ask BEFORE any interactive answerer sees it:
 *
 * - `'ask'` (the default) — delegate to the composed answerers; with none
 *   composed the chain falls through to the fail-closed `'unavailable'`.
 * - `'never'` — never prompt anyone: every ask resolves `'rejected'`
 *   deterministically. The strict headless stance (CI, unattended runs) and
 *   the policy whose outcome is knowable without asking.
 */
export type ApprovalPolicy = 'ask' | 'never'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-user-approval -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-voice -->
<a id="deepseek-aidsh-voice"></a>

## `@deepseek-ai/dsh-voice`

- `inject`: `credentials`
- `source`: [`packages/fork/voice/src/index.ts`](../packages/fork/voice/src/index.ts)

```ts config-catalog
/** Voice configuration. Every field has a default, so a patch entry restates only what it changes. */
export interface Config {
  /** Absolute directory for audio and raw service answers; defaults to `<DSH_HOME>/voice`. */
  dataDir?: string
  /** Keep files this many days; older ones are removed on the next call. */
  keepDays: number
  /** Text to speech: the `speak` path. */
  tts: {
    /** Turns `speak` off when false. */
    enabled: boolean
    /** First provider to try (`mac-mini` is retired). */
    provider: TtsProviderName
    /** Provider tried when the first fails; `none` (the default) stops after one. */
    fallback: TtsProviderName | 'none'
    /** Delivered file format; `mp3` needs ffmpeg and falls back to `wav` when the conversion fails. */
    format: 'mp3' | 'wav'
    /** Absolute path of the ffmpeg binary used for the mp3 conversion. */
    ffmpegPath: string
    /** Longest text accepted, in characters. */
    maxChars: number
    /** Reuse the audio of a text spoken before (until `keepDays` removes it) instead of synthesizing it again. */
    cache: boolean
    /** Extra attempts of one HTTP call after the first. */
    retries: number
    /** First pause before a retry, in milliseconds; it doubles each time. */
    retryDelayMs: number
    /** The feiyu voice service on the laptop (async jobs, bearer key). */
    feiyu: {
      /** Base URL of the service. */
      baseUrl: string
      /** Credential reference of the bearer key (in `$DSH_HOME/.env`). */
      apiKeyEnv: string
      /** Voice name sent with each job. */
      voice: string
      /** Style sent with each job (`cute` or `gentle`). */
      style: string
      /** Deadline of one HTTP call, in milliseconds. */
      timeoutMs: number
      /** Deadline of the whole job (queue, cold model load of about 45 s, synthesis), in milliseconds. */
      jobTimeoutMs: number
      /** Pause between job polls, in milliseconds. */
      pollMs: number
    }
    /**
     * The Mac mini TTS service (Qwen3-TTS, answers the WAV directly). Retired on 2026-10-31; used only when
     * selected as `provider` or `fallback`.
     */
    macMini: {
      /** Base URL of the service. */
      baseUrl: string
      /** Preset speaker name. */
      speaker: string
      /** Language name the service expects, for example `Chinese`. */
      language: string
      /** Deadline of one call in milliseconds; the first call after idle loads the model. */
      timeoutMs: number
    }
  }
  /** Speech to text on audio files; reads files only and never opens a microphone. */
  asr: {
    /** Transcribe audio files the owner sends; off until set. */
    enabled: boolean
    /** Base URL of the asr-service. */
    baseUrl: string
    /** `funasr` (Chinese) or `whisper` (English and multilingual). */
    engine: 'funasr' | 'whisper'
    /** Whisper language hint, for example `en`. */
    language?: string
    /** Deadline of one call in milliseconds. */
    timeoutMs: number
    /** Extra attempts of one call after the first. */
    retries: number
    /** First pause before a retry, in milliseconds; it doubles each time. */
    retryDelayMs: number
    /** Largest audio file sent, in bytes. */
    maxBytes: number
  }
}

/** Providers a text can be synthesized by. */
export type TtsProviderName = 'feiyu' | 'mac-mini'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-voice -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-voice-call -->
<a id="deepseek-aidsh-voice-call"></a>

## `@deepseek-ai/dsh-voice-call`

- `inject`: `storageDomain` · `sessionController` · `permissionPresets` · `sessionTitle` · `credentials` · `webServer`
- `source`: [`packages/fork/voice-call/src/index.ts`](../packages/fork/voice-call/src/index.ts)

```ts config-catalog
/** Service configuration. */
export interface Config {
  /** Credential holding the bearer token the app sends (at least 32 characters); every request gets 503 while it is unset or shorter. */
  tokenEnv: string
  /** Absolute directory for scratch audio; empty means `<DSH_HOME>/voice-call`. */
  dataDir: string
  /** Hand the transcript of the owner's calls to the main agent when they end. */
  handOff: boolean
  /** Largest accepted request body, in bytes. */
  maxBodyBytes: number
  /** Call records kept; the oldest beyond it are forgotten. */
  keepCalls: number
  /** APNs signing credentials and the app's identity. */
  apns: ApnsConfig
  /** The call Sessions. */
  session: SessionConfig
  /** Where recognition and synthesis run. */
  speech: SpeechConfig
  /** Ring, call, and rate limits. */
  limits: LimitsConfig
  /** Voice-activity detection of server-side recognition and barge-in. */
  vad: VadConfig
  /** Media sockets of the WebRTC leg. */
  ice: IceConfig
}

/** APNs signing credentials and the app's identity. */
export interface ApnsConfig {
  /** Credential holding the auth key's ten-character Key ID. */
  keyIdEnv: string
  /** Credential holding the Apple Developer Team ID. */
  teamIdEnv: string
  /** Credential holding the `.p8` auth key: its PEM text, or the absolute path of the file. */
  keyEnv: string
  /** The app's bundle identifier; pushes go to the topic `<bundleId>.voip`. */
  bundleId: string
  /** Name CallKit shows for the agent's calls. */
  caller: string
  /** Deadline of one push, in milliseconds. */
  timeoutMs: number
  /** Push endpoints per environment. */
  hosts: ApnsHosts
}

/** How a call Session is created. */
export interface SessionConfig {
  /** Absolute directory the call Sessions work in; created before each call. */
  workspacePath: string
  /** Agent preset of the call Sessions; the bundle defines `voice-call`, which answers in short spoken sentences. */
  agentPreset: string
  /** Permission preset applied when a call Session is created. */
  permissionPreset: string
  /** Session title prefix; the call's direction and time follow. */
  titlePrefix: string
  /** IANA time zone sent with every prompt. */
  timeZone: string
}

/** Where speech is recognized and synthesized. */
export interface SpeechConfig {
  /** `device`: the app recognizes speech and sends text; `server`: the service recognizes the call audio. */
  stt: SpeechMode
  /** `device`: the app speaks the answers; `server`: the service synthesizes them into the call audio. */
  tts: SpeechMode
  /**
   * Speech provider of the `server` modes: `voice` for `ctx.voice` (asr-service and the configured TTS),
   * or the name of a Host service that implements {@link CallSpeech}.
   */
  provider: string
}

/** Limits of the calls. */
export interface LimitsConfig {
  /** How long a call rings before it is missed, in milliseconds. */
  ringTimeoutMs: number
  /** How long media may take to connect after the answer, in milliseconds. */
  connectTimeoutMs: number
  /** Longest call; the service hangs up after it, in milliseconds. */
  maxCallMs: number
  /** Calls the agent may place in a rolling hour. */
  callsPerHour: number
  /** Refuse the agent's calls that are not urgent while `ctx.presence` says the owner sleeps. */
  respectSleep: boolean
  /** Stop the agent's speech when the owner starts talking. */
  bargeIn: boolean
  /** Longest owner utterance prompted, in code points. */
  maxUtteranceChars: number
  /** Transcript lines kept per call; the oldest beyond it are dropped. */
  transcriptLines: number
  /** Longest reason the agent may give for a call, in code points. */
  maxReasonChars: number
}

/** Detection settings, all in milliseconds except the levels. */
export interface VadConfig {
  /** Speech this long in a row starts an utterance. */
  onsetMs: number
  /** Silence this long ends it. */
  endSilenceMs: number
  /** Shorter utterances are dropped as noise. */
  minSpeechMs: number
  /** An utterance is cut and emitted at this length. */
  maxUtteranceMs: number
  /** Audio kept from before the onset, so the first syllable is not lost. */
  preRollMs: number
  /** RMS level below which a frame is never speech. */
  minLevel: number
  /** A frame is speech when its RMS exceeds the noise floor times this. */
  floorRatio: number
}

/** Media network settings. */
export interface IceConfig {
  /** IPv4 address the media sockets bind to: the host's Tailscale address. Empty fails at load, not a wildcard bind. */
  bindAddress: string
  /** Lowest UDP port of the media sockets; 0 with {@link maxPort} 0 for any port. */
  minPort: number
  /** Highest UDP port of the media sockets. */
  maxPort: number
  /** Also gather IPv6 candidates. */
  ipv6: boolean
  /** How long a disconnected leg may stay so before the call ends, in milliseconds. */
  disconnectGraceMs: number
}

/** Where pushes go, per environment; tests point both at a local server. */
export interface ApnsHosts {
  /** Origin of the development push service, for apps signed for development. */
  sandbox: string
  /** Origin of the production push service, for TestFlight and App Store builds. */
  production: string
}

/** Where speech is recognized or synthesized. */
export type SpeechMode = 'server' | 'device'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-voice-call -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web -->
<a id="deepseek-aidsh-web"></a>

## `@deepseek-ai/dsh-web`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/web/web/src/index.ts`](../packages/web/web/src/index.ts)

```ts config-catalog
/**
 * Config for the web seam. `searchProvider` / `fetchProvider` pin which provider
 * wins for each capability; both are optional (a single registered usable
 * provider auto-selects). Each operation reads the current value, so a settings
 * change applies to the next search or fetch without remounting the service.
 * Operational overrides such as environment variables must feed these same
 * fields rather than introduce a hidden priority chain.
 */
export interface WebRuntimeConfig {
  /**
   * Explicit search provider id. Omitted = the usable DeepSeek Search API provider, and otherwise
   * auto-select when exactly one usable.
   */
  readonly searchProvider: Volatile<string | undefined>
  /** Explicit fetch provider id. Omitted = auto-select when exactly one usable. */
  readonly fetchProvider: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-app -->
<a id="deepseek-aidsh-web-app"></a>

## `@deepseek-ai/dsh-web-app`

- `inject`: `webServer`
- `source`: [`packages/bundle/web-app/src/index.ts`](../packages/bundle/web-app/src/index.ts)

```ts config-catalog
/** Plugin config: composed deployment settings plus per-invocation command-line values. */
export interface Config {
  /** Permit default-browser handoff after the Loader tree settles; an SSH launch suppresses it. */
  openBrowser: boolean
  /** Print the URL lines on activation; a non-interactive layer can turn them off. */
  printUrl: boolean
  /**
   * Register the `DSH_WEB_URL` bash variable naming this GUI. A one-shot
   * non-interactive layer can turn it off when its user is not in the GUI.
   */
  surfaceContext: boolean
  /**
   * Canonical HTTP(S) root to advertise in the printed and opened URL,
   * `DSH_WEB_URL`, and `webApp.getAdvertisedUrl()`, which supplies the Web GUI
   * URL in agent runtime context, e.g. `https://app.example/ui/`, normalized to end in `/`. Configures no routing
   * or authentication; see [public deployments](../README.md#public-deployments).
   * Absent or YAML `null` advertises the bind-address URL.
   */
  publicUrl?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-app -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-deepseek-api -->
<a id="deepseek-aidsh-web-deepseek-api"></a>

## `@deepseek-ai/dsh-web-deepseek-api`

- `inject`: `web` · `deepseekAuth`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/web/web-deepseek-api/src/index.ts`](../packages/web/web-deepseek-api/src/index.ts)

```ts config-catalog
/**
 * Settings read by the next search or fetch without re-registering either provider. A non-empty `*BaseURL` or
 * `*ApiKeyEnv` gives that capability its own endpoint and key; with neither, its `*Billing` chooses its DeepSeek
 * credential. Stored fields of earlier settings (`baseURL`, `apiKeyEnv`, `apiKey`) are not schema fields: they load
 * without error and have no effect.
 */
export interface Config {
  /** Search API results per search, from 1 through 50; a smaller request bound wins. Defaults to 10. */
  count: Volatile<number>
  /**
   * Most Search requests this plugin instance sends in any one-second window; later searches wait,
   * and the wait counts against the caller's timeout. Other processes and clients on the same account
   * share the account limit without coordination. Defaults to 5.
   */
  searchRequestsPerSecond: Volatile<number>
  /** Send the triggering user question, bounded to 128 characters, as `ori_question`. Defaults to true. */
  sendOriginalQuestion: Volatile<boolean>
  /**
   * Credential Search sends without {@link searchBaseURL} and {@link searchApiKeyEnv}. `auto` uses the conversation's
   * DeepSeek account or API key while it chats on a DeepSeek model route, and otherwise the API key, then the signed-in
   * account; `account` uses only the signed-in account; `api-key` uses only the API key. Defaults to `auto`.
   */
  searchBilling: Volatile<'auto' | 'account' | 'api-key'>
  /** Credential Fetch sends without {@link fetchBaseURL} and {@link fetchApiKeyEnv}, chosen as {@link searchBilling} is. */
  fetchBilling: Volatile<'auto' | 'account' | 'api-key'>
  /**
   * Own Search API base including its path prefix; `/search` is appended. With only {@link searchApiKeyEnv} set, the
   * official base applies.
   */
  searchBaseURL: Volatile<string | undefined>
  /** Own Search API credential reference. With only {@link searchBaseURL} set, `DEEPSEEK_API_KEY` applies. */
  searchApiKeyEnv: Volatile<string | undefined>
  /**
   * Own Fetch API base including its path prefix; `/fetch` is appended. With only {@link fetchApiKeyEnv} set, the
   * official base applies.
   */
  fetchBaseURL: Volatile<string | undefined>
  /** Own Fetch API credential reference. With only {@link fetchBaseURL} set, `DEEPSEEK_API_KEY` applies. */
  fetchApiKeyEnv: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-deepseek-api -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-fetch-http -->
<a id="deepseek-aidsh-web-fetch-http"></a>

## `@deepseek-ai/dsh-web-fetch-http`

- `inject`: `web`
- `source`: [`packages/web/web-fetch-http/src/index.ts`](../packages/web/web-fetch-http/src/index.ts)

```ts config-catalog
/** Plugin config: the provider's transport and size limits plus its `User-Agent` (all defaulted). */
export interface Config {
  /** Maximum response body size in bytes. */
  maxResponseBytes?: number
  /** Maximum decoded body length in characters. */
  maxBodyChars?: number
  /** Default fetch timeout in milliseconds, within Node's timer range. */
  timeoutMs?: number
  /** Maximum number of same-origin redirect hops to follow. */
  maxRedirects?: number
  /** `User-Agent` header sent on every request. */
  userAgent?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-fetch-http -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-search-deepseek -->
<a id="deepseek-aidsh-web-search-deepseek"></a>

## `@deepseek-ai/dsh-web-search-deepseek`

- `inject`: `web` · `deepseekAuth`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/web/web-search-deepseek/src/index.ts`](../packages/web/web-search-deepseek/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Literal DeepSeek API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each search; defaults to `DEEPSEEK_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** Anthropic-compatible endpoint base; `/messages` is appended. */
  baseURL: Volatile<string | undefined>
  /** Anthropic-format model name. Defaults to `deepseek-v4-flash`. */
  model: Volatile<string>
  /** `anthropic-version` header value. Defaults to `2023-06-01`. */
  apiVersion: Volatile<string>
  /** Upper bound on generated tokens for the Messages request. Defaults to 4096. */
  maxTokens: Volatile<number>
  /** Maximum `web_search` server-tool uses per request. Defaults to 5. */
  maxUses: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-search-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-search-searxng -->
<a id="deepseek-aidsh-web-search-searxng"></a>

## `@deepseek-ai/dsh-web-search-searxng`

- `inject`: `web`
- `source`: [`packages/fork/web-search-searxng/src/index.ts`](../packages/fork/web-search-searxng/src/index.ts)

```ts config-catalog
/** Settings of the SearXNG search provider. */
export interface Config {
  /** Instance base URL, with an optional path prefix; `/search` is appended. Defaults to `http://127.0.0.1:8888`. */
  baseURL?: string
  /** Results kept per search, from 1 through 50; a smaller request bound wins. Defaults to 10. */
  count?: number
  /** SearXNG categories, comma-separated. Defaults to `general`. */
  categories?: string
  /** Result language, or `auto`. Defaults to `auto`. */
  language?: string
  /** Safe-search level: 0 off, 1 moderate, 2 strict. Defaults to 0. */
  safesearch?: SearxngSafeSearch
  /** Comma-separated engines to query; omitted uses the instance defaults. */
  engines?: string
  /** Deadline of one search in milliseconds. Defaults to 15000. */
  timeoutMs?: number
}

/** SearXNG's `safesearch` levels: 0 off, 1 moderate, 2 strict. */
export type SearxngSafeSearch = 0 | 1 | 2
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-search-searxng -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-webhook-github -->
<a id="deepseek-aidsh-webhook-github"></a>

## `@deepseek-ai/dsh-webhook-github`

- `inject`: `webServer` · `webhookRuntime` · `credentials`
- `source`: [`packages/experimental/webhook-github/src/index.ts`](../packages/experimental/webhook-github/src/index.ts)

```ts config-catalog
/** Required GitHub ingress configuration. */
export interface Config {
  /** Adapter instance name carried to rules. */
  readonly source: string
  /** Exact absolute route path. */
  readonly path: string
  /** Credential reference containing the shared webhook secret. */
  readonly secretEnv: string
  /** Positive raw body ceiling in bytes. */
  readonly maxBodyBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-webhook-github -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-wechat -->
<a id="deepseek-aidsh-wechat"></a>

## `@deepseek-ai/dsh-wechat`

- `inject`: `storageDomain` · `sessionController` · `permissionPresets` · `sessionTitle`
- `source`: [`packages/fork/wechat/src/index.ts`](../packages/fork/wechat/src/index.ts)

```ts config-catalog
/** Channel configuration. */
export interface Config {
  /** Account file written by the login command; defaults to `<DSH_HOME>/wechat/account.json`. */
  accountFile?: string
  /** Chat Session settings. */
  chat: ChatConfig
  /** The operator's mute file for safety notices; defaults to `<DSH_HOME>/notices.muted`. */
  muteFile?: string
  /** Code points per WeChat message; longer texts are split. */
  maxMessageChars: number
  /** Messages one text may be split into; the last is cut beyond that. */
  maxReplyParts: number
  /** Messages the bot may send per owner message. */
  repliesPerToken: number
  /** How long an owner message keeps its reply window open, in milliseconds. */
  contextTtlMs: number
  /** Undelivered texts kept for the next window; the oldest are dropped first. */
  outboxLimit: number
  /** Account file re-check period while no usable account exists, in milliseconds. */
  accountPollMs: number
  /** Long-poll deadline until the server suggests another, in milliseconds. */
  longPollTimeoutMs: number
  /** Deadline of one send, in milliseconds. */
  requestTimeoutMs: number
  /** WeChat CDN base for media downloads; a server-provided `full_url` must share its origin. */
  cdnBaseUrl: string
  /** Largest attachment downloaded, in bytes. */
  maxMediaBytes: number
  /** Deadline of one attachment download, in milliseconds. */
  mediaTimeoutMs: number
  /**
   * Chat silence, in milliseconds, after which the owner's next message reaches the chat Session
   * with a note of when it was sent, how long the chat was quiet, and what the last message was.
   * Defaults to time-gap's 5 minutes, which leaves the owner's WeChat messages to this check
   * (its `deferChannels`). 0 turns the note off.
   */
  timeGapMs: number
  /**
   * How long after the owner's latest message nothing is held back for sleep, in milliseconds: the owner is
   * evidently awake, and what the chat Session answers in that time is a reply. 0 holds even replies.
   */
  awakeAfterMessageMs: number
  /** Messages one turn may send with `wechat_send`; the default is the whole reply window of one owner message (`repliesPerToken`). */
  maxSendsPerTurn: number
}

/** How the owner's chat Session is created. */
export interface ChatConfig {
  /**
   * Absolute directory the chat Session works in; created before every
   * forwarded message, so a removed directory never strands the stored
   * Session. Received attachments go to its `.wechat-inbox/`.
   */
  workspacePath: string
  /** Agent preset of the chat Session. */
  agentPreset: string
  /** Permission preset applied when the chat Session is created. */
  permissionPreset: string
  /** Session title. */
  title: string
  /** IANA time zone sent with every prompt and used for digest timestamps. */
  timeZone: string
  /**
   * What a message another Session passes the main agent does: `turn` queues it as a prompt that starts
   * a turn of its own (the turn is marked as not the owner's); `notify` only tells the owner and leaves
   * the message in the chat as a notice, so nothing happens until the owner replies.
   */
  agentMessage: 'turn' | 'notify'
  /**
   * What a note for the owner (`send()`) does: `turn` queues it in the chat Session as a prompt that starts a turn of its
   * own (marked as not the owner's), and the main agent tells the owner in its own words or answers NO_REPLY; `direct`
   * sends it as written. Safety notes, and notes the chat cannot take, always go as written.
   */
  notes: 'turn' | 'direct'
  /**
   * How the chat Session's words reach the owner. `hybrid`: the final answer of each turn is still sent as the reply, and
   * the Session also has `wechat_send` for messages in the middle of a turn (progress, a first answer before a long step,
   * a heads-up that cannot wait); a final answer that repeats a `wechat_send` text is not sent twice. `text`: only the final
   * answer is sent and `wechat_send` is not offered. Read when the tool plugin mounts and at every send, so a config
   * reload switches it.
   */
  delivery: 'text' | 'hybrid'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-wechat -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-wechat-guest -->
<a id="deepseek-aidsh-wechat-guest"></a>

## `@deepseek-ai/dsh-wechat-guest`

- `inject`: `storageDomain` · `sessionController` · `permissionPresets` · `sessionTitle`
- `source`: [`packages/fork/wechat-guest/src/index.ts`](../packages/fork/wechat-guest/src/index.ts)

```ts config-catalog
/** Channel configuration. */
export interface Config {
  /** Account file the Settings page's login writes; defaults to `<DSH_HOME>/wechat-guest/account.json`. */
  accountFile?: string
  /** Chat Session settings. */
  chat: ChatConfig
  /** Code points per WeChat message; longer texts are split. */
  maxMessageChars: number
  /** Messages one text may be split into; the last is cut beyond that. */
  maxReplyParts: number
  /** Messages the bot may send per message of the guest. */
  repliesPerToken: number
  /** How long a message of the guest keeps its reply window open, in milliseconds. */
  contextTtlMs: number
  /** Undelivered texts kept for the next window; the oldest are dropped first. */
  outboxLimit: number
  /** Account file re-check period while no usable account exists, in milliseconds. */
  accountPollMs: number
  /** Long-poll deadline until the server suggests another, in milliseconds. */
  longPollTimeoutMs: number
  /** Deadline of one send, in milliseconds. */
  requestTimeoutMs: number
  /** WeChat CDN base for picture downloads; a server-provided `full_url` must share its origin. */
  cdnBaseUrl: string
  /** Largest picture downloaded, in bytes. */
  maxMediaBytes: number
  /** Deadline of one picture download, in milliseconds. */
  mediaTimeoutMs: number
}

/** How the guest chat Session is created. */
export interface ChatConfig {
  /** Absolute directory the chat Sessions work in; created before every forwarded message. Nothing is written to it. */
  workspacePath: string
  /** Agent preset of a new chat Session; the bundle defines `wechat-guest`, which reaches nothing of the owner's. */
  agentPreset: string
  /** Permission preset applied when a chat Session is created. */
  permissionPreset: string
  /** Session title. */
  title: string
  /** IANA time zone of the guest, sent with every prompt and shown in digests and on the Settings page. */
  timeZone: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-wechat-guest -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-wecom -->
<a id="deepseek-aidsh-wecom"></a>

## `@deepseek-ai/dsh-wecom`

- `inject`: `cliAccounts` · `upstreamSkills`
- `source`: [`packages/connector/wecom/src/index.ts`](../packages/connector/wecom/src/index.ts)

```ts config-catalog
/** Where wecom-cli and the upstream guides are. */
export interface Config {
  /** Absolute directory holding the `wecom-cli` executable; defaults to the installed platform package of `@wecom/cli`. */
  binDir?: string
  /** Absolute directory holding the upstream guides at their repository paths; when set, nothing is downloaded. */
  skillsDir?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-wecom -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-working-directory -->
<a id="deepseek-aidsh-working-directory"></a>

## `@deepseek-ai/dsh-working-directory`

- `inject`: `fs` · `sessionProjections`
- `source`: [`packages/session/working-directory/src/index.ts`](../packages/session/working-directory/src/index.ts)

```ts config-catalog
/** Deployment default for Sessions without an original project directory. */
export interface Config {
  /** Absolute execution-world fallback directory; omitted values use the launch directory. */
  defaultDirectory?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-working-directory -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-working-directory-context -->
<a id="deepseek-aidsh-working-directory-context"></a>

## `@deepseek-ai/dsh-working-directory-context`

- `inject`: `systemPrompt` · `workingDirectory`
- `source`: [`packages/context/working-directory-context/src/index.ts`](../packages/context/working-directory-context/src/index.ts)

```ts config-catalog
/** Visibility of the directory in model requests. */
export interface Config {
  /** Keep the directory when optional runtime context is suppressed. Defaults to true. */
  required?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-working-directory-context -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-workspace -->
<a id="deepseek-aidsh-workspace"></a>

## `@deepseek-ai/dsh-workspace`

- `inject`: `storageDomain` · `sessionPersistence`
- `source`: [`packages/workspace/workspace/src/index.ts`](../packages/workspace/workspace/src/index.ts)

```ts config-catalog
/** Workspace registry deployment policy. */
export interface Config {
  /**
   * Maximum Session cwd resolutions (`realpath` and `stat`) in flight while the
   * one-time history bootstrap groups stored Sessions by directory. Defaults to 4.
   */
  readonly indexConcurrency?: number
  /**
   * Milliseconds a Session deletion waits for the `workspace/session-stop`
   * listeners before it fails. Defaults to 3000.
   */
  readonly deleteReleaseTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-workspace -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-workspace-changes -->
<a id="deepseek-aidsh-workspace-changes"></a>

## `@deepseek-ai/dsh-workspace-changes`

- `inject`: `subprocess` · `fs`
- `source`: [`packages/deliverables/workspace-changes/src/index.ts`](../packages/deliverables/workspace-changes/src/index.ts)

```ts config-catalog
/** Snapshot, capture, and comparison bounds. Invalid values fail plugin load. */
export interface Config {
  /** Milliseconds allowed for each Git command. */
  timeoutMs: number
  /** Bytes of git output retained per command; a larger diff listing abandons the record. */
  outputMaxBytes: number
  /** Maximum files carried by one summary; `total` still reports the complete count. */
  maxFiles: number
  /**
   * Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison.
   * A larger file gets no comparison; one captured around a file-tool edit is also listed without counts.
   */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-workspace-changes -->

## 无配置的可加载插件

这些插件通过 `cordis.yml` 中不含 `config:` 块的条目加载；它们未声明任何配置接口。

<!-- BEGIN GENERATED config-catalog:no-config -->
| `package` | `inject` | `source` |
| --- | --- | --- |
| `@deepseek-ai/dsh-acp-app` | `cmdlineArgs` | [`packages/bundle/acp-app/src/index.ts`](../packages/bundle/acp-app/src/index.ts) |
| `@deepseek-ai/dsh-agent` | `sessionProjections` | [`packages/core/agent/src/index.ts`](../packages/core/agent/src/index.ts) |
| `@deepseek-ai/dsh-api-remote-access` | — | [`packages/api/remote-access/src/index.ts`](../packages/api/remote-access/src/index.ts) |
| `@deepseek-ai/dsh-api-remotes` | `typertGateway` | [`packages/api/remotes/src/index.ts`](../packages/api/remotes/src/index.ts) |
| `@deepseek-ai/dsh-authorization` | `credentials` | [`packages/credentials/authorization/src/index.ts`](../packages/credentials/authorization/src/index.ts) |
| `@deepseek-ai/dsh-browser-use` | — | [`packages/browser-use/browser-use/src/index.ts`](../packages/browser-use/browser-use/src/index.ts) |
| `@deepseek-ai/dsh-client-commands` | — | [`packages/client/commands/src/index.ts`](../packages/client/commands/src/index.ts) |
| `@deepseek-ai/dsh-client-config` | — | [`packages/client/config/src/index.ts`](../packages/client/config/src/index.ts) |
| `@deepseek-ai/dsh-client-file-upload` | `agents` · `attachments` · `commands` · `connection` | [`packages/client/file-upload/src/index.ts`](../packages/client/file-upload/src/index.ts) |
| `@deepseek-ai/dsh-client-input-trigger` | — | [`packages/client/input-trigger/src/index.ts`](../packages/client/input-trigger/src/index.ts) |
| `@deepseek-ai/dsh-client-locale` | — | [`packages/client/locale/src/index.ts`](../packages/client/locale/src/index.ts) |
| `@deepseek-ai/dsh-client-modules` | `loader` | [`packages/client/modules/src/index.ts`](../packages/client/modules/src/index.ts) |
| `@deepseek-ai/dsh-client-resources` | — | [`packages/client/resources/src/index.ts`](../packages/client/resources/src/index.ts) |
| `@deepseek-ai/dsh-client-script-realm` | — | [`packages/client/script-realm/src/index.ts`](../packages/client/script-realm/src/index.ts) |
| `@deepseek-ai/dsh-client-script-realm-iframe` | — | [`packages/client/script-realm-iframe/src/index.ts`](../packages/client/script-realm-iframe/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-action-cards` | — | [`packages/client/ui-action-cards/src/index.ts`](../packages/client/ui-action-cards/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-agent-team` | — | [`packages/client/ui-agent-team/src/index.ts`](../packages/client/ui-agent-team/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-approval` | — | [`packages/client/ui-approval/src/index.ts`](../packages/client/ui-approval/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-attachment` | — | [`packages/client/ui-attachment/src/index.ts`](../packages/client/ui-attachment/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-brand-official` | — | [`packages/client/ui-brand-official/src/index.ts`](../packages/client/ui-brand-official/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-chat` | — | [`packages/client/ui-chat/src/index.ts`](../packages/client/ui-chat/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-code-viewer` | — | [`packages/client/ui-code-viewer/src/index.ts`](../packages/client/ui-code-viewer/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-commands` | — | [`packages/client/ui-commands/src/index.ts`](../packages/client/ui-commands/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-connector-account` | — | [`packages/client/ui-connector-account/src/index.ts`](../packages/client/ui-connector-account/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-connectors` | — | [`packages/experimental/client-ui-connectors/src/index.ts`](../packages/experimental/client-ui-connectors/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-conversation` | — | [`packages/client/ui-conversation/src/index.ts`](../packages/client/ui-conversation/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-cordis` | — | [`packages/extensions/ui-cordis/src/index.ts`](../packages/extensions/ui-cordis/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-creation-recommendations` | — | [`packages/client/ui-creation-recommendations/src/index.ts`](../packages/client/ui-creation-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-deliverables` | `connection` · `sessionQuery` · `desktopFiles` · `workspaceFiles` · `fs` · `workspaceChanges` | [`packages/client/ui-deliverables/src/index.ts`](../packages/client/ui-deliverables/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-device-info` | — | [`packages/client/ui-device-info/src/index.ts`](../packages/client/ui-device-info/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-directory-picker-browse` | — | [`packages/client/ui-directory-picker-browse/src/index.ts`](../packages/client/ui-directory-picker-browse/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-directory-picker-native` | — | [`packages/client/ui-directory-picker-native/src/index.ts`](../packages/client/ui-directory-picker-native/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-dockkit` | — | [`packages/client/ui-dockkit/src/index.js`](../packages/client/ui-dockkit/src/index.js) |
| `@deepseek-ai/dsh-client-ui-entry-customization` | — | [`packages/client/ui-entry-customization/src/index.ts`](../packages/client/ui-entry-customization/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-file-actions` | — | [`packages/client/ui-file-actions/src/index.ts`](../packages/client/ui-file-actions/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-file-drag` | — | [`packages/client/ui-file-drag/src/index.ts`](../packages/client/ui-file-drag/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-goal` | — | [`packages/client/ui-goal/src/index.ts`](../packages/client/ui-goal/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-im-connector` | `imConnector` | [`packages/experimental/client-ui-im-connector/src/index.ts`](../packages/experimental/client-ui-im-connector/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-input-trigger` | — | [`packages/client/ui-input-trigger/src/index.ts`](../packages/client/ui-input-trigger/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-jobs` | — | [`packages/client/ui-jobs/src/index.ts`](../packages/client/ui-jobs/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-layout` | — | [`packages/client/ui-layout/src/index.ts`](../packages/client/ui-layout/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-message-feedback` | — | [`packages/client/ui-message-feedback/src/index.ts`](../packages/client/ui-message-feedback/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-model-selection` | — | [`packages/client/ui-model-selection/src/index.ts`](../packages/client/ui-model-selection/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-open-in-app` | — | [`packages/client/ui-open-in-app/src/index.ts`](../packages/client/ui-open-in-app/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-permission-presets` | — | [`packages/client/ui-permission-presets/src/index.ts`](../packages/client/ui-permission-presets/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-plan` | — | [`packages/client/ui-plan/src/index.ts`](../packages/client/ui-plan/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-plugin-market` | — | [`packages/client/ui-plugin-market/src/index.ts`](../packages/client/ui-plugin-market/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-plugin-recommendations` | — | [`packages/client/ui-plugin-recommendations/src/index.ts`](../packages/client/ui-plugin-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-primitives` | — | [`packages/client/ui-primitives/src/index.js`](../packages/client/ui-primitives/src/index.js) |
| `@deepseek-ai/dsh-client-ui-react` | — | [`packages/client/ui-react/src/index.ts`](../packages/client/ui-react/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-read-aloud` | — | [`packages/experimental/client-ui-read-aloud/src/index.ts`](../packages/experimental/client-ui-read-aloud/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-reference` | — | [`packages/client/ui-reference/src/index.ts`](../packages/client/ui-reference/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-renderer` | — | [`packages/client/ui-renderer/src/index.ts`](../packages/client/ui-renderer/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-responsive` | — | [`packages/client/ui-responsive/src/index.ts`](../packages/client/ui-responsive/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-schedule` | — | [`packages/client/ui-schedule/src/index.ts`](../packages/client/ui-schedule/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-secret-mask` | — | [`packages/client/ui-secret-mask/src/index.ts`](../packages/client/ui-secret-mask/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-session` | — | [`packages/client/ui-session/src/index.ts`](../packages/client/ui-session/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-session-panel` | — | [`packages/client/ui-session-panel/src/index.ts`](../packages/client/ui-session-panel/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-session-status` | `remoteAccess` · `sessions` · `sessionPersistence` · `typert` | [`packages/client/ui-session-status/src/index.ts`](../packages/client/ui-session-status/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings` | — | [`packages/client/ui-settings/src/index.ts`](../packages/client/ui-settings/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-agent-loop` | — | [`packages/client/ui-settings-agent-loop/src/index.ts`](../packages/client/ui-settings-agent-loop/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-general` | — | [`packages/client/ui-settings-general/src/index.ts`](../packages/client/ui-settings-general/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-session-log` | — | [`packages/client/ui-settings-session-log/src/index.ts`](../packages/client/ui-settings-session-log/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-shell` | — | [`packages/client/ui-settings-shell/src/index.ts`](../packages/client/ui-settings-shell/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-subagent` | — | [`packages/client/ui-settings-subagent/src/index.ts`](../packages/client/ui-settings-subagent/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-web-search` | — | [`packages/client/ui-settings-web-search/src/index.ts`](../packages/client/ui-settings-web-search/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-shortcuts` | — | [`packages/client/ui-shortcuts/src/index.ts`](../packages/client/ui-shortcuts/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar` | — | [`packages/client/ui-sidebar/src/index.ts`](../packages/client/ui-sidebar/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-browser` | — | [`packages/client/ui-sidebar-browser/src/index.ts`](../packages/client/ui-sidebar-browser/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-files` | — | [`packages/client/ui-sidebar-files/src/index.ts`](../packages/client/ui-sidebar-files/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-right` | — | [`packages/client/ui-sidebar-right/src/index.ts`](../packages/client/ui-sidebar-right/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-terminal` | — | [`packages/client/ui-sidebar-terminal/src/index.ts`](../packages/client/ui-sidebar-terminal/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidechat` | `sessions` · `sessionProjections` · `sessionController` · `sessionQuery` · `workspaceRegistry` · `systemPrompt` | [`packages/experimental/client-ui-sidechat/src/index.ts`](../packages/experimental/client-ui-sidechat/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-skill` | — | [`packages/client/ui-skill/src/index.ts`](../packages/client/ui-skill/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-slot-inspector` | — | [`packages/experimental/client-ui-slot-inspector/src/index.ts`](../packages/experimental/client-ui-slot-inspector/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-slots` | — | [`packages/client/ui-slots/src/index.js`](../packages/client/ui-slots/src/index.js) |
| `@deepseek-ai/dsh-client-ui-subagent` | — | [`packages/client/ui-subagent/src/index.ts`](../packages/client/ui-subagent/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-tool` | — | [`packages/client/ui-tool/src/index.ts`](../packages/client/ui-tool/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-user-questions` | — | [`packages/client/ui-user-questions/src/index.ts`](../packages/client/ui-user-questions/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-workspace` | — | [`packages/client/ui-workspace/src/index.ts`](../packages/client/ui-workspace/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-worktree` | `worktrees` · `workingDirectory` · `agents` | [`packages/experimental/client-ui-worktree/src/index.ts`](../packages/experimental/client-ui-worktree/src/index.ts) |
| `@deepseek-ai/dsh-command-compact` | `commands` · `compaction` | [`packages/compaction/command-compact/src/index.ts`](../packages/compaction/command-compact/src/index.ts) |
| `@deepseek-ai/dsh-command-feedback` | `commands` | [`packages/feedback/command-feedback/src/index.ts`](../packages/feedback/command-feedback/src/index.ts) |
| `@deepseek-ai/dsh-command-goal` | `commands` · `goals` | [`packages/goal/command-goal/src/index.ts`](../packages/goal/command-goal/src/index.ts) |
| `@deepseek-ai/dsh-commands` | — | [`packages/interaction/commands/src/index.ts`](../packages/interaction/commands/src/index.ts) |
| `@deepseek-ai/dsh-compaction-image-offload` | `agents` · `sessions` | [`packages/compaction/compaction-image-offload/src/index.ts`](../packages/compaction/compaction-image-offload/src/index.ts) |
| `@deepseek-ai/dsh-computer-use` | — | [`packages/computer-use/computer-use/src/index.ts`](../packages/computer-use/computer-use/src/index.ts) |
| `@deepseek-ai/dsh-config-editor` | `loader` · `profileContext` | [`packages/boot/config-editor/src/index.ts`](../packages/boot/config-editor/src/index.ts) |
| `@deepseek-ai/dsh-cordis-client-runner` | — | [`packages/extensions/cordis-client-runner/src/index.ts`](../packages/extensions/cordis-client-runner/src/index.ts) |
| `@deepseek-ai/dsh-courses-settings` | `connection` · `courses` | [`packages/fork/courses-settings/src/index.ts`](../packages/fork/courses-settings/src/index.ts) |
| `@deepseek-ai/dsh-creation-recommendations` | `tools` · `pluginManager` · `agents` · `subagents` · `profileContext` · `skills` · `actionCards` | [`packages/extensions/creation-recommendations/src/index.ts`](../packages/extensions/creation-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-deepseek-auth` | — | [`packages/account/deepseek-auth/src/index.ts`](../packages/account/deepseek-auth/src/index.ts) |
| `@deepseek-ai/dsh-deepseek-llm-api-extensions` | — | [`packages/llm/deepseek-llm-api-extensions/src/index.ts`](../packages/llm/deepseek-llm-api-extensions/src/index.ts) |
| `@deepseek-ai/dsh-deliverable-file-references` | `systemPrompt` | [`packages/deliverables/deliverable-file-references/src/index.ts`](../packages/deliverables/deliverable-file-references/src/index.ts) |
| `@deepseek-ai/dsh-experimental-client-ui-claude-code-mods` | — | [`packages/experimental/client-ui-claude-code-mods/src/index.ts`](../packages/experimental/client-ui-claude-code-mods/src/index.ts) |
| `@deepseek-ai/dsh-experimental-client-ui-stats` | — | [`packages/experimental/client-ui-stats/src/index.ts`](../packages/experimental/client-ui-stats/src/index.ts) |
| `@deepseek-ai/dsh-experimental-client-ui-voice-input` | — | [`packages/experimental/client-ui-voice-input/src/index.ts`](../packages/experimental/client-ui-voice-input/src/index.ts) |
| `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` | `computerUse` · `tools` · `systemPrompt` | [`packages/experimental/computer-use-cua-driver-native/src/index.ts`](../packages/experimental/computer-use-cua-driver-native/src/index.ts) |
| `@deepseek-ai/dsh-experimental-session-inspector` | — | [`packages/experimental/session-inspector/src/index.ts`](../packages/experimental/session-inspector/src/index.ts) |
| `@deepseek-ai/dsh-experimental-tool-worktree` | `tools` · `worktrees` | [`packages/experimental/tool-worktree/src/index.ts`](../packages/experimental/tool-worktree/src/index.ts) |
| `@deepseek-ai/dsh-fs-observation-policy` | — | [`packages/fs/fs-observation-policy/src/index.ts`](../packages/fs/fs-observation-policy/src/index.ts) |
| `@deepseek-ai/dsh-fs-ssh` | `ssh` · `sandboxPolicy` | [`packages/ssh/fs-ssh/src/index.ts`](../packages/ssh/fs-ssh/src/index.ts) |
| `@deepseek-ai/dsh-gmail-settings` | `connection` · `gmail` | [`packages/fork/gmail-settings/src/index.ts`](../packages/fork/gmail-settings/src/index.ts) |
| `@deepseek-ai/dsh-goal-round-driver` | `agents` · `goals` · `sessions` | [`packages/goal/goal-round-driver/src/index.ts`](../packages/goal/goal-round-driver/src/index.ts) |
| `@deepseek-ai/dsh-harness-dev-context` | `systemPrompt` · `sessionProjections` · `webApp` | [`packages/context/harness-dev-context/src/index.ts`](../packages/context/harness-dev-context/src/index.ts) |
| `@deepseek-ai/dsh-host-directory-picker-auto` | `webServer` · `connection` · `loader` | [`packages/host/directory-picker-auto/src/index.ts`](../packages/host/directory-picker-auto/src/index.ts) |
| `@deepseek-ai/dsh-host-directory-picker-native` | — | [`packages/host/directory-picker-native/src/index.ts`](../packages/host/directory-picker-native/src/index.ts) |
| `@deepseek-ai/dsh-host-plugin-inventory` | `loader` | [`packages/host/plugin-inventory/src/index.ts`](../packages/host/plugin-inventory/src/index.ts) |
| `@deepseek-ai/dsh-im-connector` | `im` · `satori` · `storageDomain` · `credentials` | [`packages/experimental/im-connector/src/index.ts`](../packages/experimental/im-connector/src/index.ts) |
| `@deepseek-ai/dsh-im-connector-lark` | `imConnector` · `http` | [`packages/experimental/im-connector-lark/src/index.ts`](../packages/experimental/im-connector-lark/src/index.ts) |
| `@deepseek-ai/dsh-im-connector-qq` | `imConnector` · `http` | [`packages/experimental/im-connector-qq/src/index.ts`](../packages/experimental/im-connector-qq/src/index.ts) |
| `@deepseek-ai/dsh-im-telegram-store` | `credentials` · `storageDomain` | [`packages/experimental/im-telegram-store/src/index.ts`](../packages/experimental/im-telegram-store/src/index.ts) |
| `@deepseek-ai/dsh-llm` | — | [`packages/llm/llm/src/index.ts`](../packages/llm/llm/src/index.ts) |
| `@deepseek-ai/dsh-lsp` | — | [`packages/lsp/lsp/src/index.ts`](../packages/lsp/lsp/src/index.ts) |
| `@deepseek-ai/dsh-mcp-account` | `mcpManager` · `connectorAccounts` | [`packages/mcp/mcp-account/src/index.ts`](../packages/mcp/mcp-account/src/index.ts) |
| `@deepseek-ai/dsh-mcp-resources` | `tools` | [`packages/mcp/mcp-resources/src/index.ts`](../packages/mcp/mcp-resources/src/index.ts) |
| `@deepseek-ai/dsh-message-quotes` | — | [`packages/session/message-quotes/src/index.ts`](../packages/session/message-quotes/src/index.ts) |
| `@deepseek-ai/dsh-owner-memory-admin` | — | [`packages/fork/owner-memory-admin/src/index.ts`](../packages/fork/owner-memory-admin/src/index.ts) |
| `@deepseek-ai/dsh-plugin-config` | `connection` · `configEditor` · `profileContext` | [`packages/fork/plugin-config/src/index.ts`](../packages/fork/plugin-config/src/index.ts) |
| `@deepseek-ai/dsh-plugin-recommendations` | `pluginManager` · `profileContext` · `agents` · `skills` · `actionCards` | [`packages/extensions/plugin-recommendations/src/index.ts`](../packages/extensions/plugin-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-progress-updates` | `systemPrompt` | [`packages/context/progress-updates/src/index.ts`](../packages/context/progress-updates/src/index.ts) |
| `@deepseek-ai/dsh-qq-login` | `connection` · `qq` | [`packages/fork/qq-login/src/index.ts`](../packages/fork/qq-login/src/index.ts) |
| `@deepseek-ai/dsh-sandbox-policy-git` | `fs` · `sandboxPolicy` · `workingDirectory` | [`packages/experimental/sandbox-policy-git/src/index.ts`](../packages/experimental/sandbox-policy-git/src/index.ts) |
| `@deepseek-ai/dsh-sandbox-ssh` | `ssh` | [`packages/ssh/sandbox-ssh/src/index.ts`](../packages/ssh/sandbox-ssh/src/index.ts) |
| `@deepseek-ai/dsh-session-checkpoint-policy` | `llm` · `sessionPersistence` · `sessions` · `tools` | [`packages/session/session-checkpoint-policy/src/index.ts`](../packages/session/session-checkpoint-policy/src/index.ts) |
| `@deepseek-ai/dsh-session-data-persisted` | — | [`packages/session/session-data-persisted/src/index.ts`](../packages/session/session-data-persisted/src/index.ts) |
| `@deepseek-ai/dsh-session-environment` | `agents` · `fs` · `sandboxPolicy` · `sessionProjections` · `systemPrompt` | [`packages/session/session-environment/src/index.ts`](../packages/session/session-environment/src/index.ts) |
| `@deepseek-ai/dsh-session-projection` | `sessionData` | [`packages/session/session-projection/src/index.ts`](../packages/session/session-projection/src/index.ts) |
| `@deepseek-ai/dsh-session-stats` | `sessionProjections` | [`packages/session/session-stats/src/index.ts`](../packages/session/session-stats/src/index.ts) |
| `@deepseek-ai/dsh-session-store` | — | [`packages/core/session-store/src/index.ts`](../packages/core/session-store/src/index.ts) |
| `@deepseek-ai/dsh-session-turn-outline` | `sessionProjections` | [`packages/session/session-turn-outline/src/index.ts`](../packages/session/session-turn-outline/src/index.ts) |
| `@deepseek-ai/dsh-settings` | `configEditor` · `profileContext` | [`packages/settings/settings/src/index.ts`](../packages/settings/settings/src/index.ts) |
| `@deepseek-ai/dsh-shared-texture` | — | [`packages/shared-texture/shared-texture/src/index.ts`](../packages/shared-texture/shared-texture/src/index.ts) |
| `@deepseek-ai/dsh-skill-badge` | `skills` | [`packages/experimental/skill-badge/src/index.ts`](../packages/experimental/skill-badge/src/index.ts) |
| `@deepseek-ai/dsh-speaking-style-settings` | `connection` | [`packages/fork/speaking-style-settings/src/index.ts`](../packages/fork/speaking-style-settings/src/index.ts) |
| `@deepseek-ai/dsh-storage` | — | [`packages/storage/storage/src/index.ts`](../packages/storage/storage/src/index.ts) |
| `@deepseek-ai/dsh-subagent-activity` | `sessionProjections` | [`packages/fork/subagent-activity/src/index.ts`](../packages/fork/subagent-activity/src/index.ts) |
| `@deepseek-ai/dsh-subprocess-local` | — | [`packages/subprocess/subprocess-local/src/index.ts`](../packages/subprocess/subprocess-local/src/index.ts) |
| `@deepseek-ai/dsh-subprocess-ssh` | `ssh` | [`packages/ssh/subprocess-ssh/src/index.ts`](../packages/ssh/subprocess-ssh/src/index.ts) |
| `@deepseek-ai/dsh-terminal` | — | [`packages/terminal/terminal/src/index.ts`](../packages/terminal/terminal/src/index.ts) |
| `@deepseek-ai/dsh-tool-bili` | `tools` | [`packages/fork/tool-bili/src/index.ts`](../packages/fork/tool-bili/src/index.ts) |
| `@deepseek-ai/dsh-tool-call-timeout-policy` | `tools` | [`packages/guard/timeout-policy/src/index.ts`](../packages/guard/timeout-policy/src/index.ts) |
| `@deepseek-ai/dsh-tool-cordis` | `tools` · `cordisInspect` | [`packages/extensions/tool-cordis/src/index.ts`](../packages/extensions/tool-cordis/src/index.ts) |
| `@deepseek-ai/dsh-tool-monitor` | `tools` · `storageDomain` · `sessionController` · `sessionPersistence` | [`packages/fork/tool-monitor/src/index.ts`](../packages/fork/tool-monitor/src/index.ts) |
| `@deepseek-ai/dsh-tool-schedule` | `tools` · `systemPrompt` | [`packages/schedule/tool-schedule/src/index.ts`](../packages/schedule/tool-schedule/src/index.ts) |
| `@deepseek-ai/dsh-tool-session-control` | `tools` · `sessionController` · `workspaceRegistry` | [`packages/session/tool-session-control/src/index.ts`](../packages/session/tool-session-control/src/index.ts) |
| `@deepseek-ai/dsh-tool-session-list` | `tools` · `sessions` · `sessionQuery` · `workspaceRegistry` · `sessionProjections` | [`packages/session-query/tool-session-list/src/index.ts`](../packages/session-query/tool-session-list/src/index.ts) |
| `@deepseek-ai/dsh-tool-voice` | `tools` | [`packages/fork/tool-voice/src/index.ts`](../packages/fork/tool-voice/src/index.ts) |
| `@deepseek-ai/dsh-tools` | `systemPrompt` | [`packages/core/tools/src/index.ts`](../packages/core/tools/src/index.ts) |
| `@deepseek-ai/dsh-user-questions` | — | [`packages/interaction/user-questions/src/index.ts`](../packages/interaction/user-questions/src/index.ts) |
| `@deepseek-ai/dsh-webhook` | `agents` · `agentDefaultModel` · `agentPresets` · `permissionPresets` · `sessionTitle` · `workspaceRegistry` | [`packages/experimental/webhook/src/index.ts`](../packages/experimental/webhook/src/index.ts) |
| `@deepseek-ai/dsh-wechat-settings` | — | [`packages/fork/wechat-settings/src/index.ts`](../packages/fork/wechat-settings/src/index.ts) |
<!-- END GENERATED config-catalog:no-config -->

## Seam 包（不可直接加载）

抽象服务类——部署时应改为加载具体的实现包（参见[能力 seam](glossary.zh.md#capability-seam)）。

<!-- BEGIN GENERATED config-catalog:seam -->
| `package` | `class` | `inject` | `source` |
| --- | --- | --- | --- |
| `@deepseek-ai/dsh-attachment` | `AttachmentStore` | — | [`packages/attachment/attachment/src/index.ts`](../packages/attachment/attachment/src/index.ts) |
| `@deepseek-ai/dsh-compaction` | `CompactionEngine` | — | [`packages/compaction/compaction/src/index.ts`](../packages/compaction/compaction/src/index.ts) |
| `@deepseek-ai/dsh-credentials` | `CredentialProvider` | — | [`packages/credentials/credentials/src/index.ts`](../packages/credentials/credentials/src/index.ts) |
| `@deepseek-ai/dsh-file-reference` | `FileReferenceService` | — | [`packages/context/file-reference/src/index.ts`](../packages/context/file-reference/src/index.ts) |
| `@deepseek-ai/dsh-fs` | `FileSystem` | — | [`packages/fs/fs/src/index.ts`](../packages/fs/fs/src/index.ts) |
| `@deepseek-ai/dsh-host-directory-picker` | `DirectoryPicker` | — | [`packages/host/directory-picker/src/index.ts`](../packages/host/directory-picker/src/index.ts) |
| `@deepseek-ai/dsh-jobs` | `JobRegistry` | — | [`packages/jobs/jobs/src/index.ts`](../packages/jobs/jobs/src/index.ts) |
| `@deepseek-ai/dsh-ptc-runtime` | `PtcRuntime` | — | [`packages/ptc-runtime/ptc-runtime/src/index.ts`](../packages/ptc-runtime/ptc-runtime/src/index.ts) |
| `@deepseek-ai/dsh-sandbox` | `SandboxProvider` | — | [`packages/sandbox/sandbox/src/index.ts`](../packages/sandbox/sandbox/src/index.ts) |
| `@deepseek-ai/dsh-session-persistence` | `SessionPersistence` | — | [`packages/session/session-persistence/src/index.ts`](../packages/session/session-persistence/src/index.ts) |
| `@deepseek-ai/dsh-session-query` | `SessionQueryEngine` | — | [`packages/session-query/session-query/src/index.ts`](../packages/session-query/session-query/src/index.ts) |
| `@deepseek-ai/dsh-session-search` | `SessionSearchService` | — | [`packages/session-search/session-search/src/index.ts`](../packages/session-search/session-search/src/index.ts) |
| `@deepseek-ai/dsh-shell` | `ShellExecutor` | — | [`packages/shell/shell/src/index.ts`](../packages/shell/shell/src/index.ts) |
| `@deepseek-ai/dsh-spill` | `SpillStore` | — | [`packages/spill/spill/src/index.ts`](../packages/spill/spill/src/index.ts) |
| `@deepseek-ai/dsh-subprocess` | `SubprocessRuntime` | — | [`packages/subprocess/subprocess/src/index.ts`](../packages/subprocess/subprocess/src/index.ts) |
<!-- END GENERATED config-catalog:seam -->

## 库包（无插件入口）

由其他包作为库导入；`cordis.yml` 无法加载它们。

<!-- BEGIN GENERATED config-catalog:library -->
| `package` | `inject` | `source` |
| --- | --- | --- |
| `@deepseek-ai/dsh-agent-loop-testkit` | — | [`packages/test-support/agent-loop-testkit/src/index.ts`](../packages/test-support/agent-loop-testkit/src/index.ts) |
| `@deepseek-ai/dsh-anonymous-user-id` | — | [`packages/identity/anonymous-user-id/src/index.ts`](../packages/identity/anonymous-user-id/src/index.ts) |
| `@deepseek-ai/dsh-app-boot` | — | [`packages/boot/app-boot/src/index.ts`](../packages/boot/app-boot/src/index.ts) |
| `@deepseek-ai/dsh-atomic-write` | — | [`packages/util/atomic-write/src/index.ts`](../packages/util/atomic-write/src/index.ts) |
| `@deepseek-ai/dsh-base` | — | [`packages/bundle/base/src/index.ts`](../packages/bundle/base/src/index.ts) |
| `@deepseek-ai/dsh-brand` | — | [`packages/util/brand/src/index.ts`](../packages/util/brand/src/index.ts) |
| `@deepseek-ai/dsh-chunked-list` | — | [`packages/util/chunked-list/src/index.ts`](../packages/util/chunked-list/src/index.ts) |
| `@deepseek-ai/dsh-client-store` | — | [`packages/client/store/src/index.ts`](../packages/client/store/src/index.ts) |
| `@deepseek-ai/dsh-client-test-runtime` | — | [`packages/test-support/client-runtime/src/index.ts`](../packages/test-support/client-runtime/src/index.ts) |
| `@deepseek-ai/dsh-client-web` | — | [`packages/client/web/src/index.ts`](../packages/client/web/src/index.ts) |
| `@deepseek-ai/dsh-cmdline` | — | [`packages/boot/cmdline/src/index.ts`](../packages/boot/cmdline/src/index.ts) |
| `@deepseek-ai/dsh-deque` | — | [`packages/util/deque/src/index.ts`](../packages/util/deque/src/index.ts) |
| `@deepseek-ai/dsh-error` | — | [`packages/util/error/src/index.ts`](../packages/util/error/src/index.ts) |
| `@deepseek-ai/dsh-experimental-badge-skill-bundle` | — | [`packages/experimental/badge-skill-bundle/src/index.ts`](../packages/experimental/badge-skill-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-browser-use-runtime` | — | [`packages/experimental/browser-use-runtime/src/index.ts`](../packages/experimental/browser-use-runtime/src/index.ts) |
| `@deepseek-ai/dsh-experimental-cot-translation-bundle` | — | [`packages/experimental/cot-translation-bundle/src/index.ts`](../packages/experimental/cot-translation-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-forge-bundle` | — | [`packages/experimental/forge-bundle/src/index.ts`](../packages/experimental/forge-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-inspector-profile` | — | [`packages/experimental/inspector-profile/src/index.ts`](../packages/experimental/inspector-profile/src/index.ts) |
| `@deepseek-ai/dsh-experimental-liveshare` | — | [`packages/experimental/liveshare/src/index.ts`](../packages/experimental/liveshare/src/index.ts) |
| `@deepseek-ai/dsh-experimental-liveshare-protocol` | — | [`packages/experimental/liveshare-protocol/src/index.ts`](../packages/experimental/liveshare-protocol/src/index.ts) |
| `@deepseek-ai/dsh-experimental-plugin-market-bundle` | — | [`packages/experimental/plugin-market-bundle/src/index.ts`](../packages/experimental/plugin-market-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-session-search` | — | [`packages/experimental/session-search/src/index.ts`](../packages/experimental/session-search/src/index.ts) |
| `@deepseek-ai/dsh-experimental-session-titles-bundle` | — | [`packages/experimental/session-titles-bundle/src/index.ts`](../packages/experimental/session-titles-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-terminal-bundle` | — | [`packages/experimental/terminal-bundle/src/index.ts`](../packages/experimental/terminal-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-voice-input-bundle` | — | [`packages/experimental/voice-input-bundle/src/index.ts`](../packages/experimental/voice-input-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-webworker-packer` | — | [`packages/experimental/webworker-packer/src/index.ts`](../packages/experimental/webworker-packer/src/index.ts) |
| `@deepseek-ai/dsh-experimental-webworker-runtime` | — | [`packages/experimental/webworker-runtime/src/index.ts`](../packages/experimental/webworker-runtime/src/index.ts) |
| `@deepseek-ai/dsh-file-lock` | — | [`packages/util/file-lock/src/index.ts`](../packages/util/file-lock/src/index.ts) |
| `@deepseek-ai/dsh-fs-exec-host` | — | [`packages/fs/fs-exec-host/src/index.ts`](../packages/fs/fs-exec-host/src/index.ts) |
| `@deepseek-ai/dsh-fs-patch` | — | [`packages/fs/fs-patch/src/index.ts`](../packages/fs/fs-patch/src/index.ts) |
| `@deepseek-ai/dsh-home-paths` | — | [`packages/util/home-paths/src/index.ts`](../packages/util/home-paths/src/index.ts) |
| `@deepseek-ai/dsh-hook-protocol` | — | [`packages/experimental/hook-protocol/src/index.ts`](../packages/experimental/hook-protocol/src/index.ts) |
| `@deepseek-ai/dsh-host-environment` | — | [`packages/telemetry/host-environment/src/index.ts`](../packages/telemetry/host-environment/src/index.ts) |
| `@deepseek-ai/dsh-http-proxy` | — | [`packages/util/http-proxy/src/index.ts`](../packages/util/http-proxy/src/index.ts) |
| `@deepseek-ai/dsh-im-bundle` | — | [`packages/experimental/im-bundle/src/index.ts`](../packages/experimental/im-bundle/src/index.ts) |
| `@deepseek-ai/dsh-launch-environment` | — | [`packages/util/launch-environment/src/index.ts`](../packages/util/launch-environment/src/index.ts) |
| `@deepseek-ai/dsh-lazy-require` | — | [`packages/util/lazy-require/src/index.ts`](../packages/util/lazy-require/src/index.ts) |
| `@deepseek-ai/dsh-llm-deepseek` | — | [`packages/llm/llm-deepseek/src/index.ts`](../packages/llm/llm-deepseek/src/index.ts) |
| `@deepseek-ai/dsh-llm-mock-server` | — | [`packages/test-support/llm-mock-server/src/index.ts`](../packages/test-support/llm-mock-server/src/index.ts) |
| `@deepseek-ai/dsh-loader-smoke` | — | [`packages/test-support/loader-smoke/src/index.ts`](../packages/test-support/loader-smoke/src/index.ts) |
| `@deepseek-ai/dsh-native-command` | — | [`packages/util/native-command/src/index.ts`](../packages/util/native-command/src/index.ts) |
| `@deepseek-ai/dsh-office-frame-forwarding-bundle` | — | [`packages/experimental/office-frame-forwarding-bundle/src/index.ts`](../packages/experimental/office-frame-forwarding-bundle/src/index.ts) |
| `@deepseek-ai/dsh-official-bundles` | — | [`packages/util/official-bundles/src/index.ts`](../packages/util/official-bundles/src/index.ts) |
| `@deepseek-ai/dsh-output-retention` | — | [`packages/util/output-retention/src/index.ts`](../packages/util/output-retention/src/index.ts) |
| `@deepseek-ai/dsh-package-manifest` | — | [`packages/util/package-manifest/src/index.ts`](../packages/util/package-manifest/src/index.ts) |
| `@deepseek-ai/dsh-plugin-detail` | — | [`packages/util/plugin-detail/src/index.ts`](../packages/util/plugin-detail/src/index.ts) |
| `@deepseek-ai/dsh-plugin-market-index` | — | [`packages/util/plugin-market-index/src/index.ts`](../packages/util/plugin-market-index/src/index.ts) |
| `@deepseek-ai/dsh-read-aloud-bundle` | — | [`packages/experimental/read-aloud-bundle/src/index.ts`](../packages/experimental/read-aloud-bundle/src/index.ts) |
| `@deepseek-ai/dsh-remote-mock` | — | [`packages/test-support/remote-mock/src/index.ts`](../packages/test-support/remote-mock/src/index.ts) |
| `@deepseek-ai/dsh-sandbox-windows-acl` | — | [`packages/sandbox/sandbox-windows-acl/src/index.ts`](../packages/sandbox/sandbox-windows-acl/src/index.ts) |
| `@deepseek-ai/dsh-scope` | — | [`packages/core/scope/src/index.ts`](../packages/core/scope/src/index.ts) |
| `@deepseek-ai/dsh-sdk-client` | — | [`packages/sdk/client/src/index.ts`](../packages/sdk/client/src/index.ts) |
| `@deepseek-ai/dsh-sdk-minimal` | — | [`packages/bundle/sdk-minimal/src/index.ts`](../packages/bundle/sdk-minimal/src/index.ts) |
| `@deepseek-ai/dsh-sdk-preset` | — | [`packages/bundle/sdk-preset/src/index.ts`](../packages/bundle/sdk-preset/src/index.ts) |
| `@deepseek-ai/dsh-sdk-protocol` | — | [`packages/sdk/protocol/src/index.ts`](../packages/sdk/protocol/src/index.ts) |
| `@deepseek-ai/dsh-service-kit` | — | [`packages/fork/service-kit/src/index.ts`](../packages/fork/service-kit/src/index.ts) |
| `@deepseek-ai/dsh-session` | — | [`packages/core/session/src/index.ts`](../packages/core/session/src/index.ts) |
| `@deepseek-ai/dsh-session-data` | — | [`packages/core/session-data/src/index.ts`](../packages/core/session-data/src/index.ts) |
| `@deepseek-ai/dsh-session-format` | — | [`packages/session/session-format/src/index.ts`](../packages/session/session-format/src/index.ts) |
| `@deepseek-ai/dsh-session-format-catalog` | — | [`packages/session/session-format-catalog/src/index.ts`](../packages/session/session-format-catalog/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v0-to-v1` | — | [`packages/session/session-format-v0-to-v1/src/index.ts`](../packages/session/session-format-v0-to-v1/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v1-to-v2` | — | [`packages/session/session-format-v1-to-v2/src/index.ts`](../packages/session/session-format-v1-to-v2/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v2-to-v3` | — | [`packages/session/session-format-v2-to-v3/src/index.ts`](../packages/session/session-format-v2-to-v3/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v3-to-v4` | — | [`packages/session/session-format-v3-to-v4/src/index.ts`](../packages/session/session-format-v3-to-v4/src/index.ts) |
| `@deepseek-ai/dsh-session-snapshot` | — | [`packages/test-support/session-snapshot/src/index.ts`](../packages/test-support/session-snapshot/src/index.ts) |
| `@deepseek-ai/dsh-session-telemetry` | — | [`packages/session/session-telemetry/src/index.ts`](../packages/session/session-telemetry/src/index.ts) |
| `@deepseek-ai/dsh-session-title-llm` | — | [`packages/session/session-title-llm/src/index.ts`](../packages/session/session-title-llm/src/index.ts) |
| `@deepseek-ai/dsh-settings-kit` | — | [`packages/fork/settings-kit/src/index.ts`](../packages/fork/settings-kit/src/index.ts) |
| `@deepseek-ai/dsh-shell-local` | — | [`packages/shell/shell-local/src/index.ts`](../packages/shell/shell-local/src/index.ts) |
| `@deepseek-ai/dsh-ssh-helper-runtime` | — | [`packages/ssh/ssh-helper-runtime/src/index.ts`](../packages/ssh/ssh-helper-runtime/src/index.ts) |
| `@deepseek-ai/dsh-timeout` | — | [`packages/util/timeout/src/index.ts`](../packages/util/timeout/src/index.ts) |
| `@deepseek-ai/dsh-tool-testkit` | — | [`packages/test-support/tool-testkit/src/index.ts`](../packages/test-support/tool-testkit/src/index.ts) |
| `@deepseek-ai/dsh-typert-api-extractor` | — | [`packages/typert/api-extractor/src/index.ts`](../packages/typert/api-extractor/src/index.ts) |
| `@deepseek-ai/dsh-typert-generator` | — | [`packages/typert/generator/src/index.ts`](../packages/typert/generator/src/index.ts) |
| `@deepseek-ai/dsh-typert-protocol` | — | [`packages/typert/protocol/src/index.ts`](../packages/typert/protocol/src/index.ts) |
| `@deepseek-ai/dsh-typert-registry` | — | [`packages/typert/registry/src/index.ts`](../packages/typert/registry/src/index.ts) |
| `@deepseek-ai/dsh-util-bwrap` | — | [`packages/util/bwrap/src/index.ts`](../packages/util/bwrap/src/index.ts) |
| `@deepseek-ai/dsh-util-code-language` | — | [`packages/util/code-language/src/index.ts`](../packages/util/code-language/src/index.ts) |
| `@deepseek-ai/dsh-util-crypto` | — | [`packages/util/crypto/src/index.ts`](../packages/util/crypto/src/index.ts) |
| `@deepseek-ai/dsh-util-file-drag` | — | [`packages/util/file-drag/src/index.ts`](../packages/util/file-drag/src/index.ts) |
| `@deepseek-ai/dsh-util-file-operations` | — | [`packages/util/file-operations/src/index.ts`](../packages/util/file-operations/src/index.ts) |
| `@deepseek-ai/dsh-util-ripgrep` | — | [`packages/util/ripgrep/src/index.ts`](../packages/util/ripgrep/src/index.ts) |
| `@deepseek-ai/dsh-util-text-detection` | — | [`packages/util/text-detection/src/index.ts`](../packages/util/text-detection/src/index.ts) |
| `@deepseek-ai/dsh-util-text-search` | — | [`packages/util/text-search/src/index.ts`](../packages/util/text-search/src/index.ts) |
| `@deepseek-ai/dsh-util-text-secrets` | — | [`packages/util/text-secrets/src/index.ts`](../packages/util/text-secrets/src/index.ts) |
| `@deepseek-ai/dsh-util-time` | — | [`packages/util/time/src/index.ts`](../packages/util/time/src/index.ts) |
| `@deepseek-ai/dsh-util-values` | — | [`packages/util/values/src/index.ts`](../packages/util/values/src/index.ts) |
| `@deepseek-ai/dsh-util-workspace-path` | — | [`packages/util/workspace-path/src/index.ts`](../packages/util/workspace-path/src/index.ts) |
| `@deepseek-ai/dsh-win32-process` | — | [`packages/subprocess/win32-process/src/index.ts`](../packages/subprocess/win32-process/src/index.ts) |
<!-- END GENERATED config-catalog:library -->
