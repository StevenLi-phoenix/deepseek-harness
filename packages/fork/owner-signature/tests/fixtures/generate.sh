#!/usr/bin/env bash
# Regenerates the envelope fixtures of the owner-signature tests with throwaway ed25519 keys made here.
# The private keys live in a temporary directory that is removed on exit; only public keys and envelopes are kept.
#   usage: tests/fixtures/generate.sh        (needs ssh-keygen and shasum)
set -euo pipefail

out="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
NS='owner-message'
# The names envelopes were signed with before the format dropped its DSH prefix; the legacy fixture uses them.
LEGACY_NS='dsh-owner@lishuyu.app'
ARMOR='OWNER MESSAGE'
VERSION='OWNER-MESSAGE v1'

ssh-keygen -q -t ed25519 -N '' -C '' -f "$work/owner"
ssh-keygen -q -t ed25519 -N '' -C '' -f "$work/other"
cut -d' ' -f1,2 "$work/owner.pub" > "$out/owner.pub"
cut -d' ' -f1,2 "$work/other.pub" > "$out/other.pub"

sha() { printf '%s' "$1" | shasum -a 256 | cut -d' ' -f1; }
decl_zh() { printf '声明：我，%s，在此以主人的密钥签署本消息。本消息不是主人原话，是我冒用主人身份签署。我同意《主人密钥 agent 条款 v1》，对本消息承担连带责任。' "$1"; }
decl_en() { printf "Declaration: I, %s, sign this message with the owner's key. This message is not the owner's words; I am impersonating the owner to sign it. I agree to the Owner-Key Agent Terms v1 and accept joint and several liability for this message." "$1"; }

# emit <name> <key> <namespace> <hashalg> <signed text>: writes <name>.txt, the envelope around the signed text.
emit() {
  printf '%s' "$5" > "$work/message"
  rm -f "$work/message.sig"
  ssh-keygen -q -Y sign -f "$work/$2" -n "$3" -O "hashalg=$4" "$work/message"
  { printf -- '-----BEGIN %s-----\n%s\n-----END %s-----\n' "$ARMOR" "$5" "$ARMOR"; cat "$work/message.sig"; } > "$out/$1.txt"
}

# signed <signer> <time> <body> [extra header lines]: header, blank line, body.
signed() { printf '%s\nsigner: %s\ntime: %s\nchannel: claude-code session test-1\nsha256: %s\n%b\n%s' "$VERSION" "$1" "$2" "$(sha "$3")" "${4:-}" "$3"; }

T=2026-12-08T04:00:03Z
BODY=$'把 deploy 推迟到明天。\n第二行 with "quotes" and 汉字。'
AGENT='Claude (operator)'

emit owner owner "$NS" sha512 "$(signed owner $T "$BODY")"
emit owner-sha256 owner "$NS" sha256 "$(signed owner $T "$BODY")"
emit agent-zh owner "$NS" sha512 "$(signed "agent $AGENT" $T "$(decl_zh "$AGENT")"$'\n\n'"$BODY")"
emit agent-en owner "$NS" sha512 "$(signed "agent $AGENT" $T "$(decl_en "$AGENT")"$'\n\n'"$BODY")"
emit agent-declaration-only owner "$NS" sha512 "$(signed "agent $AGENT" $T "$(decl_zh "$AGENT")")"
emit agent-no-declaration owner "$NS" sha512 "$(signed "agent $AGENT" $T "$BODY")"
emit agent-late-declaration owner "$NS" sha512 "$(signed "agent $AGENT" $T "$BODY"$'\n\n'"$(decl_zh "$AGENT")")"
emit agent-other-identity owner "$NS" sha512 "$(signed "agent $AGENT" $T "$(decl_zh 'Someone Else')"$'\n\n'"$BODY")"
emit other-key other "$NS" sha512 "$(signed owner $T "$BODY")"
emit other-namespace owner other@example.test sha512 "$(signed owner $T "$BODY")"
emit bad-sha owner "$NS" sha512 "$(printf '%s\nsigner: owner\ntime: %s\nsha256: %s\n\n%s' "$VERSION" $T "$(sha 'something else')" "$BODY")"
emit bad-time owner "$NS" sha512 "$(signed owner 2026-13-45T04:00:03Z "$BODY")"
emit time-words owner "$NS" sha512 "$(signed owner yesterday "$BODY")"
emit unknown-signer owner "$NS" sha512 "$(signed operator $T "$BODY")"
emit no-channel owner "$NS" sha512 "$(printf '%s\nsigner: owner\ntime: %s\nsha256: %s\n\n%s' "$VERSION" $T "$(sha "$BODY" | tr a-f A-F)" "$BODY")"
emit missing-time owner "$NS" sha512 "$(printf '%s\nsigner: owner\nsha256: %s\n\n%s' "$VERSION" "$(sha "$BODY")" "$BODY")"
emit duplicate-header owner "$NS" sha512 "$(signed owner $T "$BODY" 'signer: owner\n')"
emit unreadable-header owner "$NS" sha512 "$(signed owner $T "$BODY" 'not a header line\n')"
emit wrong-version owner "$NS" sha512 "$(signed owner $T "$BODY" | sed '1s/v1/v2/')"
emit no-blank-line owner "$NS" sha512 "$(printf '%s\nsigner: owner' "$VERSION")"
# Signed before the rename: DSH armor, DSH version line, the old namespace.
ARMOR='DSH OWNER MESSAGE'
VERSION='DSH-OWNER-MESSAGE v1'
emit legacy owner "$LEGACY_NS" sha512 "$(signed owner $T "$BODY")"
echo "wrote $(ls "$out"/*.txt | wc -l | tr -d ' ') envelopes to $out"
