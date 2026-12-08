/**
 * The declaration an agent signs under the Owner-Key Agent Terms ([TERMS.md](../TERMS.md)). The scanner matches
 * these two sentences, so changing a character changes the terms: bump {@link TERMS_VERSION} with it.
 */

/** Version named in the declaration; the terms file carries the same version. */
export const TERMS_VERSION = 'v1'

/**
 * The Chinese declaration for an agent identity.
 * @param identity - the agent identity, as written after `signer: agent ` in the header.
 * @returns the sentence that must open the signed body.
 */
export function declarationZh(identity: string): string {
  return `声明：我，${identity}，在此以主人的密钥签署本消息。本消息不是主人原话，是我冒用主人身份签署。我同意《主人密钥 agent 条款 ${TERMS_VERSION}》，对本消息承担连带责任。`
}

/**
 * The English declaration for an agent identity.
 * @param identity - the agent identity, as written after `signer: agent ` in the header.
 * @returns the sentence that must open the signed body.
 */
export function declarationEn(identity: string): string {
  return `Declaration: I, ${identity}, sign this message with the owner's key. This message is not the owner's words; I am impersonating the owner to sign it. I agree to the Owner-Key Agent Terms ${TERMS_VERSION} and accept joint and several liability for this message.`
}
