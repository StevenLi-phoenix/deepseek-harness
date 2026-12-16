/**
 * The `nyx` preset's computer-use provider: the official CUA tool (`installCua`) whose native connections run on the
 * owner's Mac through a device link instead of a local helper. Mount it inside the preset, in a group that isolates
 * `computerUse` and `cuaAccess`, so only that preset's Agents get the tool.
 * @module @deepseek-ai/dsh-nyx-device/cua
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { installCua, type CuaConfig, type CuaStartupCapabilities } from '@deepseek-ai/dsh-cua'
import { CuaConfigFields } from '@deepseek-ai/dsh-cua/config'
import type { NativeChannelFactory } from '@deepseek-ai/dsh-cua/native-client'
import { GUIDANCE } from '@deepseek-ai/dsh-cua-macos'
import Schema from '@deepseek-ai/schemastery'
import type {} from './index.ts'

/**
 * The macOS provider's methods without `activate`, `launchApp`, `paste` and `toggleMouse`: the device refuses them,
 * because they take the foreground, overwrite the clipboard, or hold a button the owner may need.
 */
export const CAPABILITIES: CuaStartupCapabilities = {
  platform: 'macos', systemInput: false,
  methods: [
    'click', 'drag', 'findApps', 'getActionSchema', 'getApp', 'getCapabilities', 'getState', 'invoke', 'listActions',
    'listApps', 'listWindows', 'mouseMove', 'performAction', 'pressKey', 'screenshot', 'scroll', 'selectText',
    'sendKeyEvent', 'setValue', 'show', 'typeText',
  ],
  appLevelAccessibility: true,
  keyboard: ['app'],
  browser: false,
  coordinateSpace: 'screenshot-pixels',
}

/** Where the device link puts the official guidance's limits. */
export const WINDOW_RULES = `Remote Mac: the cua tool operates windows on the owner's Mac through the Nyx app. The Host cannot see that screen in any other way.

- Operate only the windows the owner bound to this conversation in Nyx. listApps and listWindows show only those; any other app or window is refused.
- Always pass windowId. getState without windowId is refused with WINDOW_REQUIRED.
- activate, launchApp, paste, toggleMouse and system input are unavailable: the owner keeps the foreground, the clipboard and the pointer. getApp selects only a running app.
- Enter text with accessibility setters on the element: setValue on a text field or text area, or selectText with selectionType cursor_after and then performAction(elementId, 'AXSelectedText', text) to insert at that point. typeText, pressKey and sendKeyEvent reach the app's key window, so they work only while the bound window is its app's key window; otherwise they answer REQUIRES_KEY_WINDOW.
- On WINDOW_INVALIDATED, REQUIRES_FOREGROUND, UNSUPPORTED_SCOPE, WINDOW_REQUIRED or REQUIRES_KEY_WINDOW, stop: tell the owner what happened and what would let you continue (bind the window again, bring it forward). Never retry on another window or app.
- DEVICE_OFFLINE, DEVICE_NOT_BOUND, DEVICE_LINK_LOST, DEVICE_LINK_REPLACED or DEVICE_CHANNEL_CLOSED mean Nyx is not connected, not bound to this conversation, or reconnected. Tell the owner; once Nyx is back, select the app again with getApp and observe the window before acting, since earlier handles and observations are void.`

/** The macOS guidance paragraph about window activity notices, which remote connections do not deliver. */
const ACTIVITY_PARAGRAPH = /\n\nAfter you read or act on a window, a notice identifies[^\n]*$/u

/**
 * Model guidance: the official macOS operation guidance without the activity notices, then the remote window rules.
 * @returns the instructions for both tool forms.
 */
export function remoteGuidance(): string {
  return `${GUIDANCE.replace(ACTIVITY_PARAGRAPH, '')}\n\n${WINDOW_RULES}`
}

/** Loader plugin identity. */
export const name = 'nyx-cua'
/** Services of the shared CUA executor and the device hub. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents', 'nyxDevices']

/** Shared CUA bounds; `agentPreset` is always false, so the tool stays in the mount that holds this row. */
export type Config = CuaConfig

/** Validate shared operation bounds; `helperPath` and `agentPreset` are fixed by the provider. */
export const Config: Schema<Partial<Config>, Config> = Schema.object({
  ...CuaConfigFields,
  agentPreset: Schema.const(false).default(false).hidden(),
  helperPath: Schema.never().hidden(),
}) as Schema<Partial<Config>, Config>

/** Stands where a local provider names its helper executable; nothing on the Host runs it. */
export const REMOTE_HELPER = 'nyx-device:remote'

/**
 * Mount the CUA tool with native connections on the device that serves each Agent's Session.
 * @param ctx - the preset mount's context with the CUA services and the device hub.
 * @param config - validated CUA bounds.
 */
export function apply(ctx: Context, config: Config): void {
  const calls = new AsyncLocalStorage<Agent>()
  // The native client is created inside the cua tool's call; this tells the factory whose call it is.
  ctx.on('tools/execute', (exec, next) => exec.agent === undefined ? next() : calls.run(exec.agent, next))
  const createChannel: NativeChannelFactory = (_owner, native) => ctx.nyxDevices.openChannel(calls.getStore(), native)
  const guidance = remoteGuidance()
  installCua(ctx, config, {
    helperPath: REMOTE_HELPER,
    createChannel,
    heldInputState: true,
    acceptsPidSelector: true,
    capabilities: CAPABILITIES,
    getGuidance: () => guidance,
    permissionParameters: (_method, permission) => ({
      permission, settingsMessage: 'Grant the permission to Nyx in System Settings > Privacy & Security on the Mac.',
    }),
  })
  ctx.logger.info('nyx-cua: computer use on the bound Nyx device is ready for this preset')
}
