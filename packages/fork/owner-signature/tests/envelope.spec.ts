/** Envelope scanning and classification over fixtures signed with throwaway keys. */

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { scanEnvelopes, signatureDigests } from '../src/envelope.ts'
import { declarationEn, declarationZh } from '../src/terms.ts'
import { NAMESPACE, OPTIONS, fixture } from './support.ts'

const BODY = '把 deploy 推迟到明天。\n第二行 with "quotes" and 汉字。'
const verdictOf = (name: string) => {
  const verdicts = scanEnvelopes(fixture(name), OPTIONS)
  expect(verdicts).toHaveLength(1)
  return verdicts[0]!
}

describe('owner envelopes', () => {
  it('classifies a verified owner envelope with its time, channel and exact body', () => {
    expect(verdictOf('owner.txt')).toEqual({
      class: 'owner', signer: 'owner', time: '2026-12-08T04:00:03Z', channel: 'claude-code session test-1', body: BODY, offset: 0,
    })
  })

  it('reads a sha256-hashed signature the same way', () => {
    expect(verdictOf('owner-sha256.txt')).toMatchObject({ class: 'owner', body: BODY })
  })

  it('reads an envelope without a channel header', () => {
    expect(verdictOf('no-channel.txt')).toMatchObject({ class: 'owner', body: BODY })
    expect(verdictOf('no-channel.txt')).not.toHaveProperty('channel')
  })
})

describe('agent envelopes', () => {
  it.each([['agent-zh.txt', declarationZh], ['agent-en.txt', declarationEn]])('%s is agent-declared with the declaration removed from the body', (name, declaration) => {
    const verdict = verdictOf(name)
    expect(verdict).toMatchObject({ class: 'agent-declared', signer: 'agent Claude (operator)', agent: 'Claude (operator)', body: BODY })
    expect(fixture(name)).toContain(declaration('Claude (operator)'))
  })

  it('accepts a declaration with no content after it', () => {
    expect(verdictOf('agent-declaration-only.txt')).toMatchObject({ class: 'agent-declared', body: '' })
  })

  it.each(['agent-no-declaration.txt', 'agent-late-declaration.txt', 'agent-other-identity.txt'])('%s is invalid: no declaration for the named identity opens the body', (name) => {
    expect(verdictOf(name)).toMatchObject({ class: 'invalid', reason: 'agent-declaration', signer: 'agent Claude (operator)', body: '' })
  })

  it('refuses a declaration whose wording differs by one character', () => {
    const text = fixture('agent-zh.txt').replace('在此以主人的密钥', '在此以主人的钥匙')
    expect(scanEnvelopes(text, OPTIONS)[0]).toMatchObject({ class: 'invalid', reason: 'bad-signature' })
  })
})

describe('invalid envelopes', () => {
  it.each([
    ['other-key.txt', 'signer-not-allowed'],
    ['other-namespace.txt', 'namespace'],
    ['bad-sha.txt', 'sha256'],
    ['bad-time.txt', 'time'],
    ['time-words.txt', 'time'],
    ['unknown-signer.txt', 'unknown-signer'],
    ['missing-time.txt', 'header'],
    ['duplicate-header.txt', 'header'],
    ['unreadable-header.txt', 'header'],
    ['wrong-version.txt', 'header'],
    ['no-blank-line.txt', 'header'],
  ])('%s is invalid for %s, with no body and no claim exposed before the signature verifies', (name, reason) => {
    const verdict = verdictOf(name)
    expect(verdict).toMatchObject({ class: 'invalid', reason, body: '' })
    expect(verdict.detail).toBeTruthy()
    if (reason === 'signer-not-allowed' || reason === 'namespace') expect(verdict.signer).toBeUndefined()
  })

  it('changing any signed byte breaks the signature', () => {
    for (const change of [['4:00:03Z', '4:00:04Z'], ['推迟', '提前'], ['signer: owner', 'signer: Owner']] as const) {
      const text = fixture('owner.txt').replace(change[0], change[1])
      expect(scanEnvelopes(text, OPTIONS)[0]).toMatchObject({ class: 'invalid', reason: 'bad-signature' })
    }
  })

  it('does not accept the owner signer line written by an agent: the key still has to be the owner\'s', () => {
    expect(verdictOf('other-key.txt').class).toBe('invalid')
  })

  it('reports a damaged signature armor and a non-SSHSIG blob', () => {
    const text = fixture('owner.txt')
    const armorBroken = text.replace(/U1NIU0lH[^\n]*/u, 'not*base64!')
    expect(scanEnvelopes(armorBroken, OPTIONS)[0]).toMatchObject({ class: 'invalid', reason: 'malformed' })
    const blobBroken = text.replace('U1NIU0lH', 'U1NIU0lI')
    expect(scanEnvelopes(blobBroken, OPTIONS)[0]).toMatchObject({ class: 'invalid', reason: 'bad-signature-format' })
  })

  it('rethrows a failure that is not a signature problem', () => {
    class ThrowingSet extends Set<string> {
      override has(): boolean {
        throw new TypeError('boom')
      }
    }
    const options = { ...OPTIONS, allowedBlobs: new ThrowingSet() }
    expect(() => scanEnvelopes(fixture('owner.txt'), options)).toThrow('boom')
  })
})

describe('finding envelopes in text', () => {
  it('finds none in ordinary text, even text that quotes the owner', () => {
    expect(scanEnvelopes('主人说：把 deploy 推迟到明天。', OPTIONS)).toEqual([])
    expect(scanEnvelopes('', OPTIONS)).toEqual([])
  })

  it('finds every envelope in order, with its offset, among other text', () => {
    const prefix = 'forwarded:\n'
    const first = fixture('owner.txt')
    const second = fixture('agent-en.txt')
    const text = `${prefix}${first}\nand then\n${second}trailing`
    const verdicts = scanEnvelopes(text, OPTIONS)
    expect(verdicts.map(verdict => verdict.class)).toEqual(['owner', 'agent-declared'])
    expect(verdicts.map(verdict => verdict.offset)).toEqual([prefix.length, text.indexOf('-----BEGIN OWNER MESSAGE-----', prefix.length + 10)])
  })

  it('reports an envelope cut short and keeps scanning after it', () => {
    const noEnd = '-----BEGIN OWNER MESSAGE-----\nOWNER-MESSAGE v1\nsigner: owner\n'
    const trailing = '-----BEGIN OWNER MESSAGE----- extra\nx'
    const noSignature = fixture('owner.txt').split('-----BEGIN SSH SIGNATURE-----')[0]!
    const noSignatureEnd = fixture('owner.txt').replace('-----END SSH SIGNATURE-----', '')
    const verdicts = scanEnvelopes(`${trailing}\n${noSignature}\n${fixture('owner.txt')}`, OPTIONS)
    expect(verdicts.map(verdict => [verdict.class, verdict.reason])).toEqual([['invalid', 'malformed'], ['invalid', 'malformed'], ['owner', undefined]])
    expect(verdicts[0]!.detail).toContain('follows the BEGIN line')
    expect(verdicts[1]!.detail).toContain('no SSH SIGNATURE block')
    expect(scanEnvelopes(noEnd, OPTIONS)[0]!.detail).toContain('no -----END OWNER MESSAGE----- line')
    expect(scanEnvelopes(noSignatureEnd, OPTIONS)[0]!.detail).toContain('no SSH SIGNATURE block')
  })

  it('reads a repeated envelope once per copy', () => {
    const quoted = fixture('owner.txt')
    expect(scanEnvelopes(`${quoted}${quoted}`, OPTIONS)).toHaveLength(2)
  })
})

describe('envelopes signed before the rename', () => {
  it('reads DSH OWNER MESSAGE armor, the DSH-OWNER-MESSAGE v1 line and the old namespace like a current envelope', () => {
    expect(verdictOf('legacy.txt')).toEqual({
      class: 'owner', signer: 'owner', time: '2026-12-08T04:00:03Z', channel: 'claude-code session test-1', body: BODY, offset: 0,
    })
  })

  it('stops verifying them once the old namespace is no longer accepted', () => {
    const options = { ...OPTIONS, namespaces: new Set([NAMESPACE]) }
    expect(scanEnvelopes(fixture('legacy.txt'), options)[0]).toMatchObject({ class: 'invalid', reason: 'namespace', body: '' })
    expect(scanEnvelopes(fixture('owner.txt'), options)[0]).toMatchObject({ class: 'owner' })
  })

  it('finds both forms in text order, whichever comes first', () => {
    for (const [first, second] of [['legacy.txt', 'owner.txt'], ['owner.txt', 'legacy.txt']] as const) {
      const text = `${fixture(first)}between\n${fixture(second)}`
      const verdicts = scanEnvelopes(text, OPTIONS)
      expect(verdicts.map(verdict => verdict.class)).toEqual(['owner', 'owner'])
      expect(verdicts.map(verdict => verdict.offset)).toEqual([0, fixture(first).length + 'between\n'.length])
    }
  })

  it('ends an envelope only at the END line of its own form', () => {
    const crossed = fixture('legacy.txt').replace('-----END DSH OWNER MESSAGE-----', '-----END OWNER MESSAGE-----')
    expect(scanEnvelopes(crossed, OPTIONS)[0]).toMatchObject({ class: 'invalid', reason: 'malformed', detail: 'no -----END DSH OWNER MESSAGE----- line' })
  })
})

describe('revoked signatures', () => {
  const armoredOf = (name: string) => `-----BEGIN SSH SIGNATURE-----${fixture(name).split('-----BEGIN SSH SIGNATURE-----')[1]!}`
  const revokedOptions = (name: string) => ({ ...OPTIONS, revoked: new Set(signatureDigests(armoredOf(name))) })

  it('classifies an envelope whose signature is on the list as revoked: no body, no header claim, no reason', () => {
    const verdicts = scanEnvelopes(fixture('owner.txt'), revokedOptions('owner.txt'))
    expect(verdicts).toEqual([{ class: 'revoked', detail: 'this signature is on the owner\'s revocation list', body: '', offset: 0 }])
  })

  it('looks the signature up by the sha256 of its trimmed armored text, as the owner\'s list is written', () => {
    const [trimmed] = signatureDigests(armoredOf('owner.txt'))
    expect(trimmed).toBe(createHash('sha256').update(armoredOf('owner.txt').trim(), 'utf8').digest('hex'))
    expect(trimmed).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('finds a withdrawn signature that was re-sent with Windows line endings or padded lines', () => {
    const options = revokedOptions('owner.txt')
    const [head, signature] = fixture('owner.txt').split('-----BEGIN SSH SIGNATURE-----') as [string, string]
    const crlf = `${head}-----BEGIN SSH SIGNATURE-----${signature.replaceAll('\n', '\r\n')}`
    expect(scanEnvelopes(crlf, OPTIONS)[0]!.class).toBe('owner')
    expect(scanEnvelopes(crlf, options)[0]!.class).toBe('revoked')
    const padded = `${head}-----BEGIN SSH SIGNATURE-----${signature.replaceAll('\n', '  \n')}`
    expect(scanEnvelopes(padded, options)[0]!.class).toBe('revoked')
  })

  it('checks the revocation list before any other check, and only revokes the listed signature', () => {
    expect(scanEnvelopes(fixture('other-key.txt'), revokedOptions('other-key.txt'))[0]!.class).toBe('revoked')
    expect(scanEnvelopes(fixture('bad-sha.txt'), revokedOptions('bad-sha.txt'))[0]!.class).toBe('revoked')
    expect(scanEnvelopes(fixture('owner.txt'), revokedOptions('agent-zh.txt'))[0]!.class).toBe('owner')
    const mixed = scanEnvelopes(`${fixture('owner.txt')}${fixture('agent-en.txt')}`, revokedOptions('owner.txt'))
    expect(mixed.map(verdict => verdict.class)).toEqual(['revoked', 'agent-declared'])
  })
})
