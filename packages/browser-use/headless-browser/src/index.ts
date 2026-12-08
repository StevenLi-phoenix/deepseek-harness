/**
 * One persistent headless Chromium per plugin instance: model tools that drive
 * it, and a Web page under `/headless-browser` where the user watches the live
 * frame and, when they need to, takes the page over. Control passes between the
 * agent and the user instead of both acting at once; the profile directory is
 * the browser's own state, so a sign-in survives a host restart.
 *
 * @module @deepseek-ai/dsh-headless-browser
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_TAB_IDLE_MINUTES, type Config } from './config.ts'
import { CredentialVault } from './credentials.ts'
import { registerBatchTool } from './batch-tool.ts'
import { GifRecorder } from './gif.ts'
import { autoGifTool, recordedTool, registerGifTool } from './gif-tool.ts'
import { registerDebugTools } from './debug-tools.ts'
import { registerElementTools } from './element-tools.ts'
import { firstLine } from './error.ts'
import { registerFormTools } from './form-tools.ts'
import { registerInputTools } from './input-tools.ts'
import { registerWaitTool } from './wait-tool.ts'
import { BrowserSettings } from './settings.ts'
import { AuditLog, type AuditRetention } from './audit.ts'
import { mountAuditRoutes } from './audit-routes.ts'
import { auditedTool } from './audit-tool.ts'
import { TeachRecorder } from './teach.ts'
import { mountTeachRoutes } from './teach-routes.ts'
import { heardTool, recordingHandoff, registerTeachTools } from './teach-tools.ts'
import { transcriptionFrom } from './transcribe.ts'
import { registerSettingsTools } from './settings-tools.ts'
import { ActionGuard, type SecurityEvent } from './guard.ts'
import { mountJobApplyBrowser, type JobBridgeRecording } from './job-apply.ts'
import { KeepaliveService, type KeepaliveEvent } from './keepalive.ts'
import { LiveView } from './live-view.ts'
import { PAGE_PATH, mountTakeoverRoutes } from './routes.ts'
import { HeadlessBrowserSession } from './session.ts'
import { SessionGifs } from './session-gifs.ts'
import { guardDeps } from './content-guard.ts'
import { TabStore } from './tab-store.ts'
import { TakeoverState } from './takeover.ts'
import { attachmentImages, registerBrowserTools, registerTool } from './tools.ts'
import { UploadPolicy } from './uploads.ts'

export { Config } from './config.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host-only shared profile operations for the restricted preset mount. */
    headlessBrowserJobBridge: {
      readonly browser: HeadlessBrowserSession
      readonly takeover: TakeoverState
      readonly credentials: CredentialVault
      /** The shared browser's recordings, which the restricted mount's calls go into as the shared tools' do. */
      readonly recording?: JobBridgeRecording
    }
    /** Trusted current-tab context for the verification-code tool in the job-apply scope. */
    jobApplyBrowser: {
      currentHost(sessionId: string, signal?: AbortSignal): Promise<string | null>
      /** Link hostnames of the caller's current job page, for an ATS page that vouches for its employer's mail domain. */
      linkedHosts(sessionId: string, signal?: AbortSignal): Promise<readonly string[]>
      /** Hostnames of the pages the caller's current job page embeds, for an ATS form inside an employer's careers page. */
      frameHosts(sessionId: string, signal?: AbortSignal): Promise<readonly string[]>
      registrableDomain(host: string): string | null
    }
  }
  interface Events {
    /**
     * One action-guard decision, published so a host can watch what the browser is asked to do.
     * @param event - the refusal, explicit allow, unrequested move, or coordinate click that was recorded.
     * @mode emit
     */
    'headless-browser/security'(event: SecurityEvent): void
    /**
     * One keepalive transition — `recovering`, `needs-human`, `error`, or
     * `recovered` — and at most one `reminder` an hour while a keepalive stays
     * `needs-human`. Exactly one event per transition, so a host can count them.
     * @param event - the entry, its new state, and what the last attempt saw.
     * @mode emit
     */
    'headless-browser/keepalive'(event: KeepaliveEvent): void
  }
}

/** Plugin name registered with the Loader. */
export const name = 'headless-browser'

/** The tool registry; the Web routes attach when a Web server is present. */
export const inject = ['tools']

/**
 * Mount the browser, its tools, and its take-over page.
 * @param ctx - the mounting scope's context.
 * @param config - validated launch, view, and snapshot settings.
 */
export function apply(ctx: Context, config: Config): void {
  const restriction = config.jobApply
  if (restriction !== undefined) {
    ctx.inject(['headlessBrowserJobBridge'], (scoped) => {
      mountJobApplyBrowser(scoped, config, restriction, scoped.headlessBrowserJobBridge)
    })
    return
  }
  // One guard for the whole plugin: the tools consult it, and the status route
  // reads the same event list, so a refusal cannot be logged twice or lost.
  const guard = new ActionGuard({
    onEvent: (event) => { ctx.emit('headless-browser/security', event) },
    sensitiveActions: config.sensitiveActions,
  })
  // The runtime settings start from the configuration; the settings tools change them while the plugin runs.
  const settings = new BrowserSettings({
    humanize: config.humanize === true,
    humanize_speed: config.humanizeSpeed ?? 'fast',
    humanize_seed: config.humanizeSeed ?? null,
    audit_mode: config.auditMode ?? 'off',
  })
  const auditDir = config.auditDir ?? dshPath('data', 'headless-browser', 'audits')
  const typed = config.recordTypedText === true
  const retention: AuditRetention | undefined = config.auditMaxMB === undefined && config.auditMaxDays === undefined ? undefined : {
    maxAgeMs: (config.auditMaxDays ?? 0) * 86_400_000,
    maxBytes: (config.auditMaxMB ?? 0) * 1024 * 1024,
  }
  const gifs = config.autoGif === true
    ? new SessionGifs({ dir: join(auditDir, 'gifs'), log: ctx.logger, onWritten: () => { audit.requestPrune() } })
    : undefined
  const audit = new AuditLog({
    dir: auditDir,
    log: ctx.logger,
    recordTypedText: typed,
    lateBinding: config.cdpStealth === true,
    ...retention === undefined ? {} : { retention },
    ...gifs === undefined ? {} : { others: gifs },
  })
  if (retention !== undefined) void audit.prune()
  if (gifs !== undefined) {
    void gifs.recover()
    // A Session's turn ending writes out its GIF.
    ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') void gifs.end(agent.session.id, 'turn') })
  }
  const transcription = {
    baseUrl: config.transcribeBaseUrl ?? 'https://api.openai.com/v1',
    model: config.transcribeModel ?? 'whisper-1',
    keyEnv: config.transcribeKeyEnv ?? 'OPENAI_API_KEY',
  }
  const browser = new HeadlessBrowserSession(config, ctx.logger, guard, {
    settings,
    tabStore: new TabStore(dshPath('data', 'headless-browser', 'tabs.json'), ctx.logger),
    isSessionRunning: id => ctx.get('agents')?.list().some(agent => agent.session.id === id && agent.status === 'running') === true,
    ...guardDeps(ctx, config),
  })
  const teach = new TeachRecorder({
    dir: config.recordingsDir ?? dshPath('data', 'headless-browser', 'recordings'),
    browser,
    log: ctx.logger,
    transcription: () => transcriptionFrom(transcription, process.env),
    handoff: recordingHandoff(ctx),
  })
  void browser.reconcileTabsOnBoot().catch((error: unknown) => {
    ctx.logger.warn('headless-browser: reconciling tabs on browser startup failed: %s', firstLine(error))
  })
  const keepalives = new KeepaliveService({
    path: config.keepalivePath,
    create: async () => await browser.keepalivePage(),
    log: ctx.logger,
    escalateAfter: config.keepaliveEscalateAfter,
    ...config.keepaliveExpect === undefined ? {} : { expectById: config.keepaliveExpect },
    emit: (event) => { ctx.emit('headless-browser/keepalive', event) },
  })
  const takeover = new TakeoverState()
  const credentials = new CredentialVault(config.credentialsPath)
  ctx.provide('headlessBrowserJobBridge', {
    browser, takeover, credentials, recording: { audit, settings, typed, ...gifs === undefined ? {} : { gifs } },
  })
  const uploads = new UploadPolicy(config.uploadDirs, config.maxUploadMB)
  // The first upload directory is where the owner drops a task's files, so it exists from the first mount.
  const firstUploadDir = config.uploadDirs[0]
  if (firstUploadDir !== undefined) {
    void mkdir(firstUploadDir, { recursive: true, mode: 0o700 }).catch((error: unknown) => {
      ctx.logger.warn('headless-browser: creating the upload directory %s failed: %s', firstUploadDir, firstLine(error))
    })
  }
  const view = new LiveView(() => browser.castTarget(), {
    jpegQuality: config.jpegQuality,
    maxWidth: config.viewportWidth,
    maxHeight: config.viewportHeight,
  }, ctx.logger)

  // Re-armed from the file at mount: a session that matters does not wait for
  // someone to open its page before it is visited again.
  void keepalives.load().catch((error: unknown) => {
    ctx.logger.warn('headless-browser: arming the keepalives failed: %s', firstLine(error))
  })

  // A recovery replaces the context, so every keepalive timer and every page
  // pool entry that pointed at the old one has to move to the new one.
  const detachRelaunch = browser.onRelaunch(() => {
    void keepalives.rearm().catch((error: unknown) => {
      ctx.logger.warn('headless-browser: re-arming the keepalives after a recovery failed: %s', firstLine(error))
    })
  })

  ctx.effect(() => {
    let sweeping: Promise<void> | undefined
    const timer = (config.tabIdleMinutes ?? DEFAULT_TAB_IDLE_MINUTES) === 0 ? undefined : setInterval(() => {
      sweeping ??= browser.sweepIdleTabs(() => takeover.holder === 'human').catch((error: unknown) => {
        ctx.logger.warn('headless-browser: sweeping idle tabs failed: %s', firstLine(error))
      }).finally(() => { sweeping = undefined })
    }, 60_000).unref()
    return async () => {
      clearInterval(timer)
      await sweeping
      detachRelaunch()
      await keepalives.close()
      await view.close()
      await teach.close()
      await gifs?.close()
      await browser.close()
      await audit.flush()
    }
  }, 'headless-browser: close the browser')

  // Every browser tool a batch step may name, as registered here, each adding its frame to a running GIF recording.
  const recorder = new GifRecorder()
  const offered = new Map<string, ToolDefinition>()
  const offer = (scope: Context, definition: ToolDefinition): void => {
    const audited = auditedTool(heardTool(definition, teach), { audit, browser, settings, log: ctx.logger, typed })
    const recorded = recordedTool(audited, { browser, recorder, log: ctx.logger, typed })
    const framed = gifs === undefined ? recorded : autoGifTool(recorded, { gifs, browser, activeTab: true, typed, log: ctx.logger })
    offered.set(framed.name, framed)
    registerTool(scope, framed)
  }

  registerBrowserTools(ctx, {
    browser,
    keepalives,
    takeover,
    images: attachmentImages(ctx),
    pageUrl: () => {
      const server = ctx.get('webServer')
      return server === undefined ? PAGE_PATH : `${server.getOrigin()}${PAGE_PATH}`
    },
    cookies: config.cookies !== false,
  }, offer)

  registerElementTools(ctx, { browser, takeover }, offer)

  registerInputTools(ctx, { browser, takeover }, offer)

  registerWaitTool(ctx, { browser, takeover, javascript: config.javascript !== false }, offer)

  registerDebugTools(ctx, { browser, takeover, javascript: config.javascript !== false }, offer)

  registerFormTools(ctx, { browser, takeover, credentials, uploads, snapshotDir: config.snapshotDir, log: ctx.logger }, offer)

  registerSettingsTools(ctx, { browser, settings, log: ctx.logger }, offer)

  registerTeachTools(ctx, { recorder: teach }, offer)

  registerGifTool(ctx, {
    browser, takeover, recorder, snapshotDir: config.snapshotDir, log: ctx.logger, typed,
    ...gifs === undefined ? {} : { autoDir: gifs.dir },
  })

  registerBatchTool(ctx, { tools: offered })

  // A composition without a Web server still gives the agent a browser; it just
  // has no page to hand over to.
  ctx.inject(['webServer'], (web) => {
    web.effect(
      () => mountTakeoverRoutes(web.webServer, {
        browser,
        takeover,
        view,
        security: guard.log,
        keepalives: () => keepalives.snapshot(),
        log: ctx.logger,
        credentials,
      }),
      'headless-browser: take-over routes',
    )
    web.effect(() => mountAuditRoutes(web.webServer, { audit, ...gifs === undefined ? {} : { gifs } }), 'headless-browser: audit routes')
    web.effect(() => mountTeachRoutes(web.webServer, { recorder: teach }), 'headless-browser: teach routes')
  })
}
