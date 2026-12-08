/**
 * The form tools over fakes: what each call forwards, that no result ever
 * carries a password, that a failed first write leaves no orphan record, and the
 * refusals a call gets back.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CredentialVault } from '../src/credentials.ts'
import { registerFormTools, type FormBrowser, type FormUploads } from '../src/form-tools.ts'
import { ActionRefusedError } from '../src/guard.ts'
import { SecretFieldError, type ActionOutcome, type SecretField, type TargetRequest } from '../src/session.ts'
import { TakeoverState } from '../src/takeover.ts'
import { UploadRefusedError } from '../src/uploads.ts'

/**
 * The run context a tool body receives. These tools read none of it; the ids are
 * minted here because the executor that normally brands them is not in the test.
 */
const EXEC: ToolRunContext = {
  callId: 'form-tools-call' as ToolRunContext['callId'],
  rootCallId: 'form-tools-call' as ToolRunContext['rootCallId'],
  name: 'form-tools',
  arguments: {},
  token: Symbol('form-tools') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

const HIT: ActionOutcome = { url: 'https://acme.wd5.myworkdayjobs.com/signup', target: { ref: '#password', index: 0, name: 'Password', score: 1 } }

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

interface Written { readonly request: TargetRequest; readonly secret: string; readonly field: SecretField; readonly host: string }

/** How one bench mounts the tools: without the password manager, or listing only the current site's accounts. */
interface BenchOptions {
  readonly withoutCredentials?: boolean
  readonly listCurrentHostOnly?: boolean
  readonly snapshotDir?: string
}

function setup(overrides: Partial<FormBrowser> = {}, uploads?: FormUploads, options: BenchOptions = {}) {
  const page = { url: 'https://Acme.wd5.myworkdayjobs.com/en-US/careers/signup' }
  const root = mkdtempSync(join(tmpdir(), 'dsh-form-tools-'))
  roots.push(root)
  const vault = new CredentialVault(join(root, 'credentials.json'))
  const written: Written[] = []
  const browser: FormBrowser = {
    pageUrl: async () => page.url,
    fieldUrl: async () => page.url,
    fillSecret: async (request, secret, field, host) => { written.push({ request, secret, field, host }); return HIT },
    attachFiles: async () => ({ url: 'https://jobs.example.com/apply', ref: 'input[type=file]', inputs: 1 }),
    dropFile: async at => ({ url: 'https://docs.example.com/d/1', point: { ...at, name: 'Drop images here', score: 1 } }),
    ...overrides,
  }
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  const takeover = new TakeoverState()
  const log = { info: vi.fn(), warn: vi.fn() }
  registerFormTools(ctx, {
    browser,
    takeover,
    ...options.withoutCredentials === true ? {} : { credentials: vault },
    ...options.listCurrentHostOnly === undefined ? {} : { listCurrentHostOnly: options.listCurrentHostOnly },
    ...options.snapshotDir === undefined ? {} : { snapshotDir: options.snapshotDir },
    uploads: uploads ?? { dirs: ['/up'], resolve: async files => files.map(name => ({ path: `/up/${name}`, name, bytes: 10 })) },
    log,
  })
  return {
    page,
    vault,
    written,
    takeover,
    log,
    definitions,
    async call(name: string, args: object): Promise<unknown> {
      const definition = definitions.get(name)
      if (definition === undefined) throw new Error(`no tool named ${name}`)
      const value = await definition.execute(args, EXEC)
      // The pipeline refuses a result its output schema does not admit, so every call here is held to it too.
      expect(validateJsonSchemaValue(definition.output.schema, JSON.parse(JSON.stringify(value)))).toEqual([])
      return value
    },
  }
}

describe('form tool registration', () => {
  it('registers upload and credential with supported schemas and titles', () => {
    const bench = setup()
    expect([...bench.definitions.keys()]).toEqual(['headless_browser_upload', 'headless_browser_credential'])
    for (const definition of bench.definitions.values()) {
      expect(() => { assertSupportedJsonSchema(definition.output.schema) }).not.toThrow()
      expect(definition.presentCall?.({ action: 'create', files: ['resume.pdf'] })).toMatchObject({ card: 'generic' })
    }
  })

  it('registers only upload when the host has no password manager', () => {
    expect([...setup({}, undefined, { withoutCredentials: true }).definitions.keys()]).toEqual(['headless_browser_upload'])
  })

  it('titles each credential action and an upload by its files', () => {
    const bench = setup()
    const credential = bench.definitions.get('headless_browser_credential')
    expect(credential?.presentCall?.({ action: 'list' })).toEqual({ card: 'generic', title: 'List saved accounts', kind: 'read' })
    expect(credential?.presentCall?.({ action: 'create' })).toEqual({ card: 'generic', title: 'Create a saved password', kind: 'execute' })
    expect(credential?.presentCall?.({ action: 'fill' })).toEqual({ card: 'generic', title: 'Fill a saved credential', kind: 'execute' })
    expect(bench.definitions.get('headless_browser_upload')?.presentCall?.({ files: ['resume.pdf', 'letter.pdf'] }))
      .toMatchObject({ title: 'Attach resume.pdf, letter.pdf' })
  })
})

describe('headless_browser_credential', () => {
  it('creates a password for the page host, writes it into both fields, and never returns it', async () => {
    const bench = setup()
    const result = await bench.call('headless_browser_credential', {
      action: 'create', selector: '#password', confirmSelector: '#confirm', username: 'cv@example.com', label: 'Acme',
    }) as Record<string, unknown>
    const [record] = await bench.vault.list()
    const saved = await bench.vault.find('acme.wd5.myworkdayjobs.com')
    expect(result).toMatchObject({ action: 'create', account: { id: record!.id, host: 'acme.wd5.myworkdayjobs.com', username: 'cv@example.com', label: 'Acme' }, wrote: ['#password', '#confirm'] })
    expect(bench.written.map(write => [write.request, write.field, write.host])).toEqual([
      [{ selector: '#password' }, 'password', 'acme.wd5.myworkdayjobs.com'],
      [{ selector: '#confirm' }, 'password', 'acme.wd5.myworkdayjobs.com'],
    ])
    expect(bench.written.every(write => write.secret === saved.password)).toBe(true)
    expect(JSON.stringify(result)).not.toContain(saved.password)
    expect(JSON.stringify(bench.log.info.mock.calls)).not.toContain(saved.password)
  })

  it('creates with every optional argument filled as blank or zero', async () => {
    const bench = setup()
    const result = await bench.call('headless_browser_credential', {
      action: 'create', selector: '#password', axId: '', confirmSelector: '', field: 'password', username: 'cv@example.com',
      label: '', length: 0, replace: false, symbols: true, tab: '',
    })
    const saved = await bench.vault.find('acme.wd5.myworkdayjobs.com')
    expect(result).toMatchObject({ action: 'create', wrote: ['#password'] })
    expect(bench.written.map(write => write.request)).toEqual([{ selector: '#password' }])
    expect(saved.password).toHaveLength(20)
    expect(saved.label).toBeUndefined()
  })

  it('fills the saved username and password on a later sign-in and touches the record', async () => {
    const bench = setup()
    await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com' })
    bench.written.length = 0
    const user = await bench.call('headless_browser_credential', { action: 'fill', field: 'username', selector: '#email' })
    const pass = await bench.call('headless_browser_credential', { action: 'fill', selector: '#password' })
    const saved = await bench.vault.find('acme.wd5.myworkdayjobs.com')
    expect(bench.written.map(write => [write.field, write.secret === saved.password, write.secret])).toEqual([
      ['username', false, 'cv@example.com'],
      ['password', true, saved.password],
    ])
    expect(user).toMatchObject({ action: 'fill', wrote: ['#password'] })
    expect(JSON.stringify(pass)).not.toContain(saved.password)
    expect(saved.lastUsedAt).toBeDefined()
  })

  it('writes a labelled account saved on a careers host into the sign-in host of the same site', async () => {
    // iCIMS: created on careers-skanska.icims.com, signed in at login.icims.com.
    const bench = setup()
    bench.page.url = 'https://careers-skanska.icims.com/jobs/10788/login'
    await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com', label: 'Skanska' })
    bench.written.length = 0
    bench.page.url = 'https://login.icims.com/u/login/password'
    await bench.call('headless_browser_credential', { action: 'fill', selector: '#password', label: 'Skanska', confirmSelector: '#again' })
    const saved = await bench.vault.find('careers-skanska.icims.com')
    expect(bench.written.map(write => [write.host, write.secret === saved.password])).toEqual([['login.icims.com', true], ['login.icims.com', true]])
  })

  it('reports no saved account on another host instead of writing anything', async () => {
    const bench = setup()
    await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com' })
    bench.written.length = 0
    bench.page.url = 'https://evil.example.net/login'
    expect(await bench.call('headless_browser_credential', { action: 'fill', selector: '#password' })).toEqual({
      error: 'no saved password for evil.example.net; an account saved on another host of this site is found by passing its label (the employer); on the site\'s sign-up form use action create; for an account made outside this browser run the site\'s forgot-password flow and use action create with replace: true on its new-password form',
    })
    expect(bench.written).toEqual([])
  })

  it('drops a new record whose first write the page refused, so a retry is not a duplicate', async () => {
    const bench = setup({ fillSecret: async () => { throw new SecretFieldError('#name is not a password input (input[type=password]); a saved password is only written into one') } })
    expect(await bench.call('headless_browser_credential', { action: 'create', selector: '#name', username: 'cv@example.com' })).toEqual({
      error: '#name is not a password input (input[type=password]); a saved password is only written into one',
    })
    expect(await bench.vault.list()).toEqual([])
  })

  it('turns a guard refusal into a blocked result', async () => {
    const refusal = new ActionRefusedError({
      rule: 'visibility', url: HIT.url, ref: '#password', name: { untrusted: 'https://acme.wd5.myworkdayjobs.com', content: '' },
      reason: 'hidden', hint: 'hand over', failing: ['display'],
    })
    const bench = setup({ fillSecret: async () => { throw refusal } })
    const result = await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com' })
    expect(result).toMatchObject({ blocked: { rule: 'visibility', ref: '#password' } })
  })

  it('needs a username to create, a field to write, and the agent holding the browser', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_credential', { action: 'create', selector: '#password' })).toMatchObject({ error: expect.stringContaining('create needs username') as string })
    expect(await bench.call('headless_browser_credential', { action: 'fill' })).toEqual({ error: 'give the field to write as selector or axId' })
    bench.takeover.take('用户从接管页取得控制')
    expect(await bench.call('headless_browser_credential', { action: 'fill', selector: '#password' })).toMatchObject({ error: expect.stringContaining('用户') as string })
  })

  it('creates into the field an accessibility id names, at the requested length, and names the field it wrote', async () => {
    const bench = setup({
      fillSecret: async (request, secret, field, host) => {
        bench.written.push({ request, secret, field, host })
        return { url: HIT.url }
      },
    })
    const result = await bench.call('headless_browser_credential', { action: 'create', axId: 'e5', username: 'cv@example.com', length: 24 })
    const saved = await bench.vault.find('acme.wd5.myworkdayjobs.com')
    expect(result).toMatchObject({ action: 'create', wrote: ['e5'], url: HIT.url })
    expect(result).not.toHaveProperty('target')
    expect(bench.written.map(write => write.request)).toEqual([{ axId: 'e5' }])
    expect(saved.password).toHaveLength(24)
  })

  it('keeps the saved account when a replacement password could not be written', async () => {
    let refuse = false
    const bench = setup({
      fillSecret: async (request, secret, field, host) => {
        if (refuse) throw new SecretFieldError('#name is not a password input (input[type=password]); a saved password is only written into one')
        bench.written.push({ request, secret, field, host })
        return HIT
      },
    })
    await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com' })
    refuse = true
    expect(await bench.call('headless_browser_credential', { action: 'create', selector: '#name', username: 'cv@example.com', replace: true })).toEqual({
      error: '#name is not a password input (input[type=password]); a saved password is only written into one',
    })
    expect(await bench.vault.list()).toHaveLength(1)
    expect((await bench.vault.find('acme.wd5.myworkdayjobs.com')).replacedAt).toBeDefined()
  })

  it('fills the saved password into the confirm field too, and names an accessibility id it wrote', async () => {
    const bench = setup()
    await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com' })
    bench.written.length = 0
    const saved = await bench.vault.find('acme.wd5.myworkdayjobs.com')
    expect(await bench.call('headless_browser_credential', { action: 'fill', selector: '#password', confirmSelector: '#confirm' }))
      .toMatchObject({ action: 'fill', wrote: ['#password', '#confirm'] })
    expect(bench.written.map(write => [write.request, write.field, write.secret === saved.password])).toEqual([
      [{ selector: '#password' }, 'password', true],
      [{ selector: '#confirm' }, 'password', true],
    ])
  })

  it('names the accessibility id of a filled field the page reported no element for', async () => {
    const bench = setup({ fillSecret: async () => ({ url: HIT.url }) })
    await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com' })
    expect(await bench.call('headless_browser_credential', { action: 'fill', field: 'username', axId: 'e3' }))
      .toMatchObject({ action: 'fill', wrote: ['e3'] })
  })

  it('lists saved accounts without passwords', async () => {
    const bench = setup()
    await bench.call('headless_browser_credential', { action: 'create', selector: '#password', username: 'cv@example.com' })
    const listed = await bench.call('headless_browser_credential', { action: 'list' }) as { accounts: unknown[] }
    expect(listed.accounts).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain((await bench.vault.find('acme.wd5.myworkdayjobs.com')).password)
  })

  it('lists only the accounts of the tab’s own site when the scope asks for that, and reports a tab it cannot read', async () => {
    const pageUrl = vi.fn<FormBrowser['pageUrl']>(async () => 'https://acme.wd5.myworkdayjobs.com/en-US/careers')
    const bench = setup({ pageUrl }, undefined, { listCurrentHostOnly: true })
    await bench.vault.create({ host: 'acme.wd5.myworkdayjobs.com', username: 'cv@example.com' })
    await bench.vault.create({ host: 'other.example.com', username: 'cv@example.com' })
    const listed = await bench.call('headless_browser_credential', { action: 'list', tab: 't3' }) as { accounts: { host: string }[] }
    expect(listed.accounts.map(account => account.host)).toEqual(['acme.wd5.myworkdayjobs.com'])
    expect(pageUrl).toHaveBeenCalledWith('t3')
    pageUrl.mockRejectedValueOnce(new Error('tab t9 is closed'))
    expect(await bench.call('headless_browser_credential', { action: 'list', tab: 't9' })).toMatchObject({ error: expect.stringContaining('tab t9 is closed') as string })
  })
})

describe('headless_browser_upload', () => {
  it('attaches the cleared files to the file input and reports names and sizes', async () => {
    const attachFiles = vi.fn<FormBrowser['attachFiles']>(async () => ({ url: 'https://jobs.example.com/apply', ref: '#resume', inputs: 2, index: 1 }))
    const bench = setup({ attachFiles })
    expect(await bench.call('headless_browser_upload', { files: ['resume.pdf'], selector: '#resume', index: 1 })).toEqual({
      attached: [{ name: 'resume.pdf', bytes: 10 }], ref: '#resume', url: 'https://jobs.example.com/apply', inputs: 2, index: 1,
    })
    expect(attachFiles).toHaveBeenCalledWith({ selector: '#resume', index: 1 }, ['/up/resume.pdf'], undefined)
  })

  it('hands the browser the file contents the policy read instead of their paths', async () => {
    const attachFiles = vi.fn<FormBrowser['attachFiles']>(async () => ({ url: 'https://jobs.example.com/apply', ref: '#resume', inputs: 1 }))
    const payload = { name: 'Resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') }
    const bench = setup({ attachFiles }, { dirs: [], resolve: async () => [{ path: '/jobs/private/resume.pdf', name: 'Resume.pdf', bytes: 8, payload }] })
    expect(await bench.call('headless_browser_upload', { files: ['Resume.pdf'], selector: '#resume' })).toMatchObject({ attached: [{ name: 'Resume.pdf', bytes: 8 }] })
    expect(attachFiles).toHaveBeenCalledWith({ selector: '#resume' }, [payload], undefined)
  })

  it('passes a trigger through as a guarded click target', async () => {
    const attachFiles = vi.fn<FormBrowser['attachFiles']>(async () => ({
      url: 'https://jobs.example.com/apply', ref: 'button.upload', target: { ref: 'button.upload', index: 1, name: 'Upload résumé', score: 0.9, runnerUpScore: 0.3 },
    }))
    const bench = setup({ attachFiles })
    expect(await bench.call('headless_browser_upload', { files: ['resume.pdf'], trigger: 'button.upload', tab: 't2' })).toMatchObject({
      ref: 'button.upload', target: { index: 1, name: { untrusted: 'https://jobs.example.com', content: 'Upload résumé' }, runnerUpScore: 0.3 },
    })
    expect(attachFiles).toHaveBeenCalledWith({ trigger: { selector: 'button.upload' } }, ['/up/resume.pdf'], 't2')
  })

  it('takes the trigger when the selector and tab are blank', async () => {
    const attachFiles = vi.fn<FormBrowser['attachFiles']>(async () => ({ url: 'https://jobs.example.com/apply', ref: 'button.upload' }))
    const bench = setup({ attachFiles })
    await bench.call('headless_browser_upload', { files: ['resume.pdf'], selector: '', index: 0, trigger: 'button.upload', triggerAxId: '', tab: '' })
    expect(attachFiles).toHaveBeenCalledWith({ trigger: { selector: 'button.upload' } }, ['/up/resume.pdf'], undefined)
  })

  it('passes a trigger accessibility id through as a guarded click target', async () => {
    const attachFiles = vi.fn<FormBrowser['attachFiles']>(async () => ({ url: 'https://jobs.example.com/apply', ref: 'e7' }))
    const bench = setup({ attachFiles })
    expect(await bench.call('headless_browser_upload', { files: ['resume.pdf'], triggerAxId: 'e7' })).toEqual({
      attached: [{ name: 'resume.pdf', bytes: 10 }], ref: 'e7', url: 'https://jobs.example.com/apply',
    })
    expect(attachFiles).toHaveBeenCalledWith({ trigger: { axId: 'e7' } }, ['/up/resume.pdf'], undefined)
  })

  it('refuses a file the upload policy refuses, and a call with no or two targets', async () => {
    const bench = setup({}, { dirs: ['/up'], resolve: async () => { throw new UploadRefusedError('/etc/passwd is outside the upload directories (/up); copy the file there first') } })
    expect(await bench.call('headless_browser_upload', { files: ['/etc/passwd'], selector: 'input[type=file]' })).toEqual({
      error: '/etc/passwd is outside the upload directories (/up); copy the file there first',
    })
    expect(await bench.call('headless_browser_upload', { files: ['resume.pdf'] })).toMatchObject({ error: expect.stringContaining('exactly one') as string })
    expect(await bench.call('headless_browser_upload', { files: ['resume.pdf'], selector: 'a', trigger: 'b' })).toMatchObject({ error: expect.stringContaining('exactly one') as string })
  })
})

describe('uploading a screenshot', () => {
  /** A snapshot directory holding one PNG, and a PNG and a text file outside the PNG rule or the directory. */
  function snapshots(): { readonly dir: string; readonly shot: string; readonly elsewhere: string; readonly text: string } {
    const root = mkdtempSync(join(tmpdir(), 'dsh-upload-image-'))
    roots.push(root)
    const dir = join(root, 'snapshots')
    mkdirSync(dir)
    const shot = join(dir, 'page-1.png')
    writeFileSync(shot, 'png-bytes')
    const text = join(dir, 'notes.txt')
    writeFileSync(text, 'notes')
    const elsewhere = join(root, 'secret.png')
    writeFileSync(elsewhere, 'secret')
    return { dir, shot, elsewhere, text }
  }

  it('is offered only with a snapshot directory, password manager or not, and titled by its target', () => {
    const { dir } = snapshots()
    expect([...setup({}, undefined, { snapshotDir: dir }).definitions.keys()])
      .toEqual(['headless_browser_upload', 'headless_browser_upload_image', 'headless_browser_credential'])
    const bench = setup({}, undefined, { snapshotDir: dir, withoutCredentials: true })
    expect([...bench.definitions.keys()]).toEqual(['headless_browser_upload', 'headless_browser_upload_image'])
    const tool = bench.definitions.get('headless_browser_upload_image')
    expect([{ selector: '#avatar' }, { axId: 'ref_4' }, { x: 1, y: 2 }].map(args => tool?.presentCall?.({ snapshot: 'x', ...args })?.title))
      .toEqual(['Upload a screenshot to #avatar', 'Upload a screenshot to ref_4', 'Upload a screenshot to a drop zone'])
  })

  it('attaches the screenshot to a file input by selector or ref, named image.png unless the call names it', async () => {
    const { dir, shot } = snapshots()
    const attachFiles = vi.fn(async (_target: unknown, _files: unknown) => ({ url: 'https://jobs.example.com/apply', ref: '#avatar', inputs: 2, index: 1 }))
    const bench = setup({ attachFiles }, undefined, { snapshotDir: dir })
    expect(await bench.call('headless_browser_upload_image', { snapshot: shot, selector: '#avatar' })).toEqual({
      uploaded: { name: 'image.png', bytes: 9 }, to: '#avatar', url: 'https://jobs.example.com/apply', inputs: 2, index: 1,
    })
    expect(attachFiles).toHaveBeenLastCalledWith({ selector: '#avatar' }, [{ name: 'image.png', mimeType: 'image/png', buffer: Buffer.from('png-bytes') }], undefined)
    const plain = setup({ attachFiles: async () => ({ url: 'https://jobs.example.com/apply', ref: 'ref_4' }) }, undefined, { snapshotDir: dir })
    expect(await plain.call('headless_browser_upload_image', { snapshot: shot, axId: 'ref_4', filename: 'proof.png', tab: 't2' })).toEqual({
      uploaded: { name: 'proof.png', bytes: 9 }, to: 'ref_4', url: 'https://jobs.example.com/apply',
    })
  })

  it('drops the screenshot at a point, noting a point that hit nothing', async () => {
    const { dir, shot } = snapshots()
    const dropFile = vi.fn(async (at: { x: number; y: number }) => ({ url: 'https://docs.example.com/d/1', point: { ...at, name: '', note: 'the point hit no element; the click reaches the page itself' } }))
    const bench = setup({ dropFile }, undefined, { snapshotDir: dir })
    expect(await bench.call('headless_browser_upload_image', { snapshot: shot, x: 300, y: 200, tab: 't3' })).toEqual({
      uploaded: { name: 'image.png', bytes: 9 }, to: 'point (300, 200)', url: 'https://docs.example.com/d/1',
      note: 'the point hit no element; the click reaches the page itself',
    })
    expect(dropFile).toHaveBeenLastCalledWith({ x: 300, y: 200 }, { name: 'image.png', mimeType: 'image/png', buffer: Buffer.from('png-bytes') }, 't3')
  })

  it('refuses a file the snapshot tool did not save, a file name with a path, and a call without one target', async () => {
    const { dir, shot, elsewhere, text } = snapshots()
    const bench = setup({}, undefined, { snapshotDir: dir })
    for (const snapshot of [elsewhere, text, join(dir, 'gone.png'), join(dir, '..', 'secret.png')]) {
      expect(await bench.call('headless_browser_upload_image', { snapshot, selector: '#avatar' })).toEqual({
        error: `${snapshot} is not a screenshot headless_browser_snapshot saved; take one and pass the path it returns`,
      })
    }
    expect(await bench.call('headless_browser_upload_image', { snapshot: shot, selector: '#avatar', filename: '../x.png' }))
      .toEqual({ error: 'filename must be a plain file name, without / or \\' })
    expect(await bench.call('headless_browser_upload_image', { snapshot: shot })).toEqual({ error: 'give a target: selector, axId, or x with y' })
    const missingDir = setup({}, undefined, { snapshotDir: join(dir, 'never-made') })
    expect(await missingDir.call('headless_browser_upload_image', { snapshot: shot, selector: '#avatar' })).toMatchObject({ error: expect.stringContaining('is not a screenshot') as string })
  })
})
