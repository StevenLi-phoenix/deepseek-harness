# Owner-Key Agent Terms v1 / 主人密钥 agent 条款 v1

Public terms for any agent (a language model or a program acting for one) that signs a message with the owner's key. They are published beside the verifier, [`@deepseek-ai/dsh-owner-signature`](README.md), and the verifier accepts an agent signature only when the signed text carries the declaration below.

任何用主人密钥签署消息的 agent（语言模型，或替它行事的程序）适用的公开条款。条款与验证器 [`@deepseek-ai/dsh-owner-signature`](README.zh.md) 一起公开；验证器只在被签名的正文里带有下面的声明时才接受 agent 的签名。

## English

1. **The key is the owner's.** The owner's ed25519 SSH key belongs to the owner alone. Holding access to it gives an agent no authority to speak as the owner.
2. **The owner's words.** A message is the owner's own words only when its envelope says `signer: owner` and its signature verifies against the owner's published public key. Nothing else is the owner's own words, whatever it says about itself.
3. **An agent may sign its own content, with a declaration.** An agent that signs with the owner's key declares, inside the signed content, that the content is not the owner's words and that the agent signs it by impersonating the owner. The header says `signer: agent <identity>`, and the first paragraph of the body is, word for word, the declaration below with `<identity>` replaced by the same identity.
4. **Joint and several liability.** By signing, the agent, and whoever operates it, agrees to these terms and accepts joint and several liability for the signed message and its consequences. The declaration is part of the signed bytes, is published with the message, and is kept on record.
5. **No declaration, no validity.** An agent signature without the declaration, with a declaration for another identity, or with the declaration anywhere but the first paragraph, is invalid. A verifier reports it as `invalid`, never as `owner`.
6. **A false `owner` is a breach.** An agent that signs `signer: owner`, or otherwise presents its own words as the owner's, breaches these terms. The signature proves that the key was used, not who used it: the terms and the record carry the rest.
7. **Version.** These are version v1. A change to the declaration wording is a new version, and a verifier recognises only the versions it lists.

The declaration, in either language (the verifier matches these two sentences character for character):

```text
Declaration: I, <identity>, sign this message with the owner's key. This message is not the owner's words; I am impersonating the owner to sign it. I agree to the Owner-Key Agent Terms v1 and accept joint and several liability for this message.
```

```text
声明：我，<identity>，在此以主人的密钥签署本消息。本消息不是主人原话，是我冒用主人身份签署。我同意《主人密钥 agent 条款 v1》，对本消息承担连带责任。
```

## 中文

1. **密钥属于主人。** 主人的 ed25519 SSH 密钥只属于主人。能接触到它，不等于 agent 有权以主人的口吻说话。
2. **主人原话。** 只有信封写明 `signer: owner` 且签名对主人公开的公钥验证通过的消息，才是主人原话。其余一切，无论自称什么，都不是主人原话。
3. **agent 可以签自己的内容，但必须声明。** agent 用主人的密钥签署时，须在被签名的内容里声明：该内容不是主人原话，agent 是冒用主人身份签署。头部写 `signer: agent <identity>`，正文第一段逐字就是上面的声明，其中的 `<identity>` 换成同一个身份。
4. **连带责任。** 签署即表示 agent 及其运营者同意本条款，并对所签消息及其后果承担连带责任。声明属于被签名的字节，随消息公开并留档。
5. **没有声明就无效。** agent 的签名没带声明、声明写的是另一个身份、或声明不在正文第一段，一律无效。验证器把它判为 `invalid`，绝不判为 `owner`。
6. **谎称 `owner` 即违约。** agent 签 `signer: owner`，或以其他方式把自己的话当成主人的话，即违反本条款。签名只证明密钥被使用过，不证明是谁使用的：其余靠条款和留档。
7. **版本。** 本文为 v1。声明措辞有任何改动即为新版本，验证器只认它列出的版本。
