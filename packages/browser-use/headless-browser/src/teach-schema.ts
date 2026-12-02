/**
 * The schema description every teach recording bundle carries as
 * `SCHEMA_v0.md`, so an agent reading a bundle needs no other prompt. It
 * follows Claude in Chrome's recording schema v0, with each command a DSH
 * browser tool call.
 *
 * @module @deepseek-ai/dsh-headless-browser/teach-schema
 */

/** The bundle's schema description. */
export const TEACH_SCHEMA = `# Teach recording bundle — schema v0

A person did a browser task once on the take-over page while narrating it. This bundle is that rollout, as four
tracks on one clock, plus the narration audio and the frames the image track names. Read the tracks you need; open
the frames you need.

\`\`\`
<recording_id>/
  trace.json    — the tracks (below)
  audio/        — the narration in segments (000.webm, 001.webm, …), kept so a failed transcript can run again
  images/       — 240-pixel-high frames the image track names (00001.jpg, …)
  SCHEMA_v0.md  — this file
\`\`\`

## trace.json

\`\`\`
{
  "schema": "v0",
  "recording_id": "rec_…",
  "started_at": <epoch ms>,       // the zero of every track
  "ended_at": <epoch ms>,
  "url0": "<the active tab's address at the start>",
  "behavior": [ … ],              // what the person did
  "cursor": [ … ],                // where the pointer went
  "images": [ … ],                // what the screen showed
  "cognitive": [ … ],             // what the person said
  "transcript_status": "ok" | "failed: <reason>" | "partial: <reason>",
  "transcript_segments": [ { "index": 0, "t": <ms>, "status": "ok" | "failed: <reason>" } ],
  "audio_segments": [ { "index": 0, "t": <ms>, "file": "audio/000.webm" } ]
}
\`\`\`

Every \`t\` (and \`end\`, \`t_down\`, \`t_up\`) is milliseconds since \`started_at\`. The tracks overlap and are not
interleaved: the person talks while acting and while moving the pointer. Align them on the clock yourself.

**An empty \`cognitive\` is not a silent person.** Read \`transcript_status\` first: \`ok\` means they did not speak;
anything else means the narration was captured but not transcribed, and \`headless_browser_retranscribe_recording\`
runs it again from \`audio/\`.

### behavior

\`\`\`
{
  "t": <ms>, "tab": "<tab id>",
  "action": "left_click" | "right_click" | "double_click" | "triple_click" | "hover" | "left_click_drag" |
            "type" | "key" | "scroll" | "navigate" | "tab_opened" | "tab_closed" | "tab_activated",
  "command": { "tool": "headless_browser_click", "input": { "x": 412, "y": 230 } },
  "url": "…", "vw": <px>, "vh": <px>,
  "anchor": { "selector", "role", "name", "text", "tag", "attrs": { … }, "path": [ "<ancestor tag>", … ] },
  "effect": { "added": [ … ], "removed": [ … ], "urlChanged": "…" },
  "t_down": <ms>, "t_up": <ms>,   // a drag: its curve is in the cursor track between them
  "suppressed": true,             // an Alt-click: the intent, without the click
  "inferred": true,               // a hover or drag told from pointer movement
  "masked": true                  // text typed into a password field, never recorded
}
\`\`\`

\`command\` is the DSH browser tool call that reproduces the act, with the tool's own input names and units:
coordinates are viewport CSS pixels, a scroll is \`deltaX\`/\`deltaY\` pixels of wheel, a key is a key or chord in
\`headless_browser_key\` syntax, \`type\` is the field's committed text by its selector, and a password field is filled
with \`headless_browser_credential\` from the saved site account. Pass the event's \`tab\` as \`tab\` to replay it in
that tab. A tab switch has no command: every call names its tab. Clicks ascend: a double click records a click and
then a double click; replay the last one of a burst at one point.

Looking has no events: reading, screenshots, and finding have no act a person makes. The frames, the cursor, and the
narration are the record of attention. Gaps between \`t\` values are the waits.

### cursor

\`{ "t": <ms>, "x": <px>, "y": <px> }\`, sampled at most every 50 ms while the pointer moves: where the person's
attention was, and the curve of a drag. Evidence, not commands; do not replay it point by point.

### images

\`{ "t": <ms>, "ref": "images/00001.jpg", "w": <px>, "h": 240, "vw": <px>, "vh": <px> }\`, a frame of the tab an act
happened in, at most one a second. \`(x / vw, y / vh)\` places an act or a cursor point on a frame.

### cognitive

\`{ "t": <ms>, "end": <ms>, "text": "…" }\`, one utterance of the narration, transcribed per audio segment.
`
