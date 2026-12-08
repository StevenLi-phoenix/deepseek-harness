/**
 * The browser's password store: generated passwords meet common site rules,
 * records bind to one host, the file stays owner-only, secrets never appear in
 * a view, and the owner's CSV export is what Chrome's importer reads.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CredentialError,
  CredentialVault,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  credentialHost,
  credentialView,
  generatePassword,
} from '../src/credentials.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function vaultAt(): { vault: CredentialVault; path: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-credentials-'))
  roots.push(root)
  const path = join(root, 'nested', 'credentials.json')
  return { vault: new CredentialVault(path, () => new Date('2026-11-24T12:00:00.000Z')), path }
}

describe('generatePassword', () => {
  it('always holds a lower-case letter, an upper-case letter, a digit, and a symbol', () => {
    for (let round = 0; round < 200; round += 1) {
      const password = generatePassword()
      expect(password).toHaveLength(20)
      expect(password).toMatch(/[a-z]/u)
      expect(password).toMatch(/[A-Z]/u)
      expect(password).toMatch(/[2-9]/u)
      expect(password).toMatch(/[!@#$%^*\-_=+?]/u)
      expect(password).not.toMatch(/[\s"'<>&\\`lIO01]/u)
    }
  })

  it('leaves symbols out when the site accepts only letters and digits, and clamps the length', () => {
    expect(generatePassword(16, false)).toMatch(/^[A-Za-z2-9]{16}$/u)
    expect(generatePassword(4)).toHaveLength(MIN_PASSWORD_LENGTH)
    expect(generatePassword(500)).toHaveLength(MAX_PASSWORD_LENGTH)
  })

  it('does not repeat itself', () => {
    const seen = new Set(Array.from({ length: 100 }, () => generatePassword()))
    expect(seen.size).toBe(100)
  })
})

describe('credentialHost', () => {
  it('reduces a URL or a host to the bare lower-case host', () => {
    expect(credentialHost('https://Acme.wd5.myworkdayjobs.com:443/en-US/careers/login?x=1')).toBe('acme.wd5.myworkdayjobs.com')
    expect(credentialHost('Careers-Acme.ICIMS.com.')).toBe('careers-acme.icims.com')
    expect(credentialHost('localhost:3081')).toBe('localhost')
  })

  it('refuses a value that names no host', () => {
    expect(() => credentialHost('')).toThrow(CredentialError)
    expect(() => credentialHost('not a host/path')).toThrow(CredentialError)
  })

  it('refuses a value with a scheme that does not parse as a URL', () => {
    expect(() => credentialHost('https://')).toThrow(new CredentialError('https:// is not a URL with a host'))
  })
})

describe('CredentialVault', () => {
  it('creates a record bound to the host, in a 0600 file, and lists it without the password', async () => {
    const { vault, path } = vaultAt()
    const record = await vault.create({ host: 'https://acme.wd5.myworkdayjobs.com/login', username: 'cv@example.com', label: 'Acme' })
    expect(record).toMatchObject({ host: 'acme.wd5.myworkdayjobs.com', username: 'cv@example.com', label: 'Acme', createdAt: '2026-11-24T12:00:00.000Z' })
    expect(record.id).toMatch(/^c[0-9a-f]{12}$/u)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ version: 1 })
    const listed = await vault.list()
    expect(listed).toEqual([credentialView(record)])
    expect(JSON.stringify(listed)).not.toContain(record.password)
  })

  it('refuses a second account with the same login on one host unless replace is set, and keeps the old password', async () => {
    const { vault } = vaultAt()
    const first = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com' })
    await expect(vault.create({ host: 'jobs.example.com', username: 'CV@example.com' })).rejects.toThrow(/already has a saved password/u)
    const replaced = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com', replace: true })
    expect(replaced.id).toBe(first.id)
    expect(replaced.password).not.toBe(first.password)
    expect(replaced.previousPassword).toBe(first.password)
    expect(replaced.replacedAt).toBe('2026-11-24T12:00:00.000Z')
    expect(await vault.list()).toHaveLength(1)
  })

  it('finds only the account of the exact host, and asks for the login when a host has two', async () => {
    const { vault } = vaultAt()
    const acme = await vault.create({ host: 'acme.wd5.myworkdayjobs.com', username: 'cv@example.com' })
    await expect(vault.find('other.wd5.myworkdayjobs.com')).rejects.toThrow(/no saved password for other\.wd5\.myworkdayjobs\.com/u)
    expect((await vault.find('https://acme.wd5.myworkdayjobs.com/x')).password).toBe(acme.password)
    await vault.create({ host: 'acme.wd5.myworkdayjobs.com', username: 'second@example.com' })
    await expect(vault.find('acme.wd5.myworkdayjobs.com')).rejects.toThrow(/pass username/u)
    expect((await vault.find('acme.wd5.myworkdayjobs.com', 'CV@example.com')).id).toBe(acme.id)
    await expect(vault.find('acme.wd5.myworkdayjobs.com', 'third@example.com')).rejects.toThrow(/saved login names/u)
  })

  it('finds a labelled account saved on another host of the same site, and only by its label', async () => {
    // iCIMS: the account is made on careers-skanska.icims.com and signs in at login.icims.com.
    const { vault } = vaultAt()
    const skanska = await vault.create({ host: 'careers-skanska.icims.com', username: 'cv+skanska@example.com', label: 'Skanska' })
    await vault.create({ host: 'careers-uhs.icims.com', username: 'cv@example.com', label: 'UHS' })
    expect((await vault.find('https://login.icims.com/u/login', undefined, 'skanska')).id).toBe(skanska.id)
    await expect(vault.find('login.icims.com')).rejects.toThrow(/no saved password for login\.icims\.com; an account saved on another host/u)
    await expect(vault.find('login.icims.com', undefined, 'Kiewit')).rejects.toThrow(/no saved password for login\.icims\.com/u)
    await expect(vault.find('login.example.org', undefined, 'Skanska')).rejects.toThrow(/no saved password for login\.example\.org/u)
    await expect(vault.find('localhost', undefined, 'Skanska')).rejects.toThrow(/no saved password for localhost/u)
  })

  it('keeps one account per employer label on a sign-in host employers share, and finds it by label', async () => {
    // UKG: every employer's applicants sign in at signin-us.ultipro.com with their own password per organisation.
    const { vault } = vaultAt()
    const host = 'signin-us.ultipro.com'
    const acme = await vault.create({ host, username: 'cv@example.com', label: 'Acme' })
    const wellabe = await vault.create({ host, username: 'cv@example.com', label: 'Wellabe' })
    expect(wellabe.id).not.toBe(acme.id)
    await expect(vault.create({ host, username: 'cv@example.com', label: ' wellabe ' })).rejects.toThrow(/already has a saved password for cv@example\.com \(Wellabe\)/u)
    await expect(vault.create({ host, username: 'cv@example.com' })).rejects.toThrow(/already has a saved password/u)
    expect((await vault.find(host, 'cv@example.com', 'WELLABE')).password).toBe(wellabe.password)
    expect((await vault.find(host, undefined, 'Acme')).id).toBe(acme.id)
    await expect(vault.find(host, 'cv@example.com')).rejects.toThrow('signin-us.ultipro.com has 2 saved accounts; pass label: Acme | Wellabe')
    await expect(vault.find(host, undefined, 'Kiewit')).rejects.toThrow('signin-us.ultipro.com has no saved password labelled Kiewit; saved labels: Acme, Wellabe')
    await vault.create({ host: 'careers.example.com', username: 'cv@example.com' })
    await expect(vault.find('careers.example.com', undefined, ' Kiewit ')).rejects.toThrow('careers.example.com has no saved password labelled Kiewit; saved labels: none')
    const replaced = await vault.create({ host, username: 'cv@example.com', label: 'Wellabe', replace: true })
    expect(replaced.id).toBe(wellabe.id)
    expect((await vault.find(host, undefined, 'Acme')).password).toBe(acme.password)
  })

  it('records the last use, removes a record, and serialises concurrent writes', async () => {
    const { vault } = vaultAt()
    const records = await Promise.all(['a', 'b', 'c', 'd'].map(async name => await vault.create({ host: `${name}.example.com`, username: 'cv@example.com' })))
    expect(await vault.list()).toHaveLength(4)
    await vault.touch(records[0]!.id)
    expect((await vault.find('a.example.com')).lastUsedAt).toBe('2026-11-24T12:00:00.000Z')
    expect(await vault.remove(records[1]!.id)).toBe(true)
    expect(await vault.remove('c000000000000')).toBe(false)
    expect((await vault.list()).map(view => view.host).sort()).toEqual(['a.example.com', 'c.example.com', 'd.example.com'])
  })

  it('exports the CSV layout Chrome imports, quoting what needs quoting', async () => {
    const { vault } = vaultAt()
    const record = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com', label: 'Acme, Inc. "Careers"' })
    const csv = await vault.exportCsv()
    const lines = csv.trimEnd().split('\r\n')
    expect(lines[0]).toBe('name,url,username,password,note')
    expect(lines[1]).toBe(`"Acme, Inc. ""Careers""",https://jobs.example.com/,cv@example.com,${record.password},"Acme, Inc. ""Careers""; saved by DSH 2026-11-24T12:00:00.000Z"`)
  })

  it('names the file it keeps the records in, and stamps a record with the current time by default', async () => {
    const { vault, path } = vaultAt()
    expect(vault.path).toBe(path)
    const before = Date.now()
    const record = await new CredentialVault(path).create({ host: 'jobs.example.com', username: 'cv@example.com' })
    expect(Date.parse(record.createdAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(record.createdAt)).toBeLessThanOrEqual(Date.now())
  })

  it('refuses a blank login name', async () => {
    const { vault, path } = vaultAt()
    await expect(vault.create({ host: 'jobs.example.com', username: '  ' })).rejects.toThrow(
      new CredentialError('give the login name (usually the e-mail address) the account is created with'),
    )
    expect(existsSync(path)).toBe(false)
  })

  it('labels an unlabelled account on a labelled replace, and never replaces an account with another label', async () => {
    const { vault } = vaultAt()
    const first = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com' })
    const replaced = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com', label: 'Acme', replace: true })
    expect(replaced.id).toBe(first.id)
    expect(replaced.label).toBe('Acme')
    const other = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com', label: 'Acme Careers', replace: true })
    expect(other.id).not.toBe(first.id)
    expect((await vault.find('jobs.example.com', undefined, 'Acme')).password).toBe(replaced.password)
    expect((await vault.list()).map(view => view.label)).toEqual(['Acme Careers', 'Acme'])
  })

  it('leaves the records as they are when the touched id is not saved', async () => {
    const { vault } = vaultAt()
    await vault.create({ host: 'jobs.example.com', username: 'cv@example.com' })
    const before = await vault.list()
    await vault.touch('c000000000000')
    expect(await vault.list()).toEqual(before)
  })

  it('exports an unlabelled account under its host, and the password a replacement superseded', async () => {
    const { vault } = vaultAt()
    const first = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com' })
    const replaced = await vault.create({ host: 'jobs.example.com', username: 'cv@example.com', replace: true })
    const lines = (await vault.exportCsv()).trimEnd().split('\r\n')
    expect(lines[1]).toBe(`jobs.example.com,https://jobs.example.com/,cv@example.com,${replaced.password},saved by DSH 2026-11-24T12:00:00.000Z; previous password ${first.password}`)
  })

  it('reports a file it cannot read instead of starting empty', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-credentials-'))
    roots.push(root)
    const vault = new CredentialVault(root)
    await expect(vault.list()).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('refuses to read or overwrite a file of another version', async () => {
    const { vault, path } = vaultAt()
    await vault.create({ host: 'jobs.example.com', username: 'cv@example.com' })
    writeFileSync(path, JSON.stringify({ version: 2, entries: [] }))
    await expect(vault.list()).rejects.toThrow(/not a version 1 credential file/u)
    await expect(vault.create({ host: 'x.example.com', username: 'cv@example.com' })).rejects.toThrow(/refusing/u)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 2, entries: [] })
  })
})
