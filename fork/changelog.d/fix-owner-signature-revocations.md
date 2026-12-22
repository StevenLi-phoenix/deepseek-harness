### Security
- `owner-signature` refuses 230 more withdrawn signatures (2026-12-21): a local hook had signed agents' and Sessions' messages as the owner's own. The default revocation list, now in `src/revoked-signatures.ts`, holds 239 digests, the first nine included; both mounts of the event bundle take it.
