/** Fitting and splitting text for WeChat: byte and code-point limits, Markdown-aware message parts, and the images an answer refers to. */

/** Third-party-documented ceiling of one WeChat text message in UTF-8 bytes. */
export const WECHAT_MAX_TEXT_BYTES = 16_384

/**
 * Keep at most `maxChars` code points and `maxBytes` UTF-8 bytes, ending a cut text with `…`.
 * @param text - text to bound.
 * @param maxChars - code points kept, including the ellipsis.
 * @param maxBytes - UTF-8 bytes kept, including the ellipsis.
 * @returns the text, or a prefix of it plus `…`.
 */
export function fitText(text: string, maxChars: number, maxBytes: number = WECHAT_MAX_TEXT_BYTES): string {
  const points = Array.from(text)
  if (points.length <= maxChars && Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let kept = ''
  let bytes = Buffer.byteLength('…', 'utf8')
  for (const point of points.slice(0, Math.max(0, maxChars - 1))) {
    bytes += Buffer.byteLength(point, 'utf8')
    if (bytes > maxBytes) break
    kept += point
  }
  return `${kept}…`
}

/** Length of a fence marker (```` ``` ```` or `~~~`, three or more) opening a line; 0 when there is none. */
function fenceRun(line: string): number {
  return /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]?.length ?? 0
}

/** A GFM table row: pipes at both ends. */
function isTableRow(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.length >= 2 && trimmed.startsWith('|') && trimmed.endsWith('|')
}

/** A GFM table separator row, such as `| --- | :-: |`. */
function isTableSeparator(line: string): boolean {
  if (!isTableRow(line)) return false
  const inner = line.trim().slice(1, -1)
  return inner !== '' && inner.split('|').every(cell => /^:?-+:?$/.test(cell.trim()))
}

/**
 * Split text into messages of at most `maxChars` code points, preferring line
 * breaks, and label the parts `[i/n]`. WeChat renders Markdown, so a part that
 * ends inside a code fence closes it and the next reopens it with the same
 * opening line, and a part that starts inside a table repeats its header and
 * separator rows. A line longer than a part is cut; beyond `maxParts` the last
 * part is cut. The fence and table handling follows pan17/dsh-wechat (MIT).
 * @param text - text to send.
 * @param maxChars - code points per message, labels included.
 * @param maxParts - messages at most.
 * @param maxBytes - UTF-8 bytes per message.
 * @returns one or more messages.
 */
export function splitText(text: string, maxChars: number, maxParts: number, maxBytes: number = WECHAT_MAX_TEXT_BYTES): string[] {
  if (Array.from(text).length <= maxChars && Buffer.byteLength(text, 'utf8') <= maxBytes) return [text]
  // Room for a `[n/n]\n` label; byte budgets assume 4 bytes per code point at worst.
  const budget = Math.max(1, Math.min(maxChars - 8, Math.floor((maxBytes - 16) / 4)))
  const width = (line: string): number => Array.from(line).length
  const lines = text.split('\n')
  const parts: string[] = []
  let current: string[] = []
  let used = 0
  /** Lines carried into the current part (a reopened fence or a table header); a part of only these is empty. */
  let carried = 0
  let fence: { open: string; close: string; run: number; marker: string } | undefined
  let table: { header: string; separator: string } | undefined

  const add = (line: string): void => {
    if (current.length === 0 && line.trim() === '') return
    used += width(line) + (current.length > 0 ? 1 : 0)
    current.push(line)
  }
  /** Whether `line` closes the open fence. */
  const closes = (line: string): boolean =>
    fence !== undefined && fenceRun(line) >= fence.run && line.trim() === fence.marker.repeat(fenceRun(line))
  /** Code points the current part keeps free to close an open fence; the closing line itself uses them. */
  const reserve = (line: string): number => (fence === undefined || closes(line) ? 0 : width(fence.close) + 1)
  const room = (line: string): number => budget - used - reserve(line)
  /** End the current part; returns false when the parts are used up. */
  const flush = (): boolean => {
    if (parts.length === maxParts - 1) return false
    // A fence opened by this part's last line has no body here yet: the opener moves on instead of rendering empty.
    const bare = fence !== undefined && current.length > carried && current.at(-1) === fence.open
    const body = bare ? current.slice(0, -1) : current
    if (body.length > carried) parts.push([...body, ...fence === undefined || bare ? [] : [fence.close]].join('\n').trimEnd())
    current = []
    used = 0
    carried = 0
    if (fence !== undefined) add(fence.open)
    else if (table !== undefined) {
      add(table.header)
      add(table.separator)
    }
    carried = current.length
    return true
  }

  for (let index = 0; index < lines.length; index++) {
    /* v8 ignore next -- the index is in bounds. */
    const line = lines[index] ?? ''
    const next = lines[index + 1] ?? ''
    const header = fence === undefined && table === undefined && isTableRow(line) && isTableSeparator(next)
    const unit = header ? [line, next] : [line]
    const need = unit.reduce((sum, item) => sum + width(item) + 1, 0) - (current.length === 0 ? 1 : 0)
    if (need > room(line) && current.length > carried && !flush()) {
      parts.push(fitText([...current, ...lines.slice(index)].join('\n'), budget, budget * 4))
      return parts.map((part, at) => `[${at + 1}/${parts.length}]\n${part}`)
    }
    if (width(line) + 1 > room(line) && unit.length === 1) {
      // A line longer than a part: cut it, carrying the open fence or table into each piece.
      let rest = Array.from(line)
      while (rest.length > 0) {
        const take = Math.max(1, room(line) - (current.length > 0 ? 1 : 0))
        add(rest.slice(0, take).join(''))
        rest = rest.slice(take)
        if (rest.length > 0 && !flush()) {
          parts.push(fitText([...current, rest.join(''), ...lines.slice(index + 1)].join('\n'), budget, budget * 4))
          return parts.map((part, at) => `[${at + 1}/${parts.length}]\n${part}`)
        }
      }
    } else {
      for (const item of unit) add(item)
    }
    // Structure after this line: fences open and close, tables start at a header and end at prose.
    if (fence !== undefined) {
      if (closes(line)) fence = undefined
    } else if (fenceRun(line) > 0) {
      const run = fenceRun(line)
      const marker = line.trimStart().charAt(0)
      fence = { open: line, close: marker.repeat(run), run, marker }
      table = undefined
    } else if (header) {
      table = { header: line, separator: next }
      index += 1
    } else if (table !== undefined && !isTableRow(line)) {
      table = undefined
    }
  }
  if (current.length > carried) parts.push(current.join('\n').trimEnd())
  return parts.map((part, at) => `[${at + 1}/${parts.length}]\n${part}`)
}

/** One markdown image a final answer refers to. */
export interface MarkdownImage {
  /** The whole `![alt](…)` as written. */
  readonly raw: string
  /** What the parentheses hold, without the angle brackets of a path with spaces. */
  readonly target: string
  /** Offset of {@link raw} in the text it was found in. */
  readonly index: number
}

/** One markdown image: `![alt](path)` or `![alt](<path with spaces>)`. */
const MARKDOWN_IMAGE = /!\[[^\]\n]*\]\(\s*(?:<([^<>\n]*)>|([^()\s]+))\s*\)/gu

/**
 * Offsets `[start, end)` of the fenced code blocks of a text, opener line included; an
 * unclosed fence runs to the end.
 * @param text - the text to scan.
 * @returns the blocks, in order.
 */
function fencedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let start = -1
  let marker = ''
  let run = 0
  let offset = 0
  for (const line of text.split('\n')) {
    const next = offset + line.length + 1
    const fenceLength = fenceRun(line)
    const opened = fenceLength === 0 ? '' : line.trim().charAt(0)
    if (marker === '') {
      if (fenceLength > 0) {
        start = offset
        marker = opened
        run = fenceLength
      }
    } else if (fenceLength >= run && opened === marker && line.trim() === marker.repeat(fenceLength)) {
      ranges.push([start, next])
      marker = ''
    }
    offset = next
  }
  if (marker !== '') ranges.push([start, offset])
  return ranges
}

/**
 * Find the markdown images of an answer, in the order they were written, skipping any
 * inside a fenced code block: a model may quote the syntax rather than use it.
 * @param text - the answer as the model wrote it.
 * @returns each reference; empty when the answer has none.
 */
export function markdownImages(text: string): MarkdownImage[] {
  const fenced = fencedRanges(text)
  const images: MarkdownImage[] = []
  for (const match of text.matchAll(MARKDOWN_IMAGE)) {
    const index = match.index
    if (fenced.some(([start, end]) => index > start && index < end)) continue
    const target = (match[1] ?? String(match[2])).trim()
    if (target === '') continue
    images.push({ raw: match[0], target, index })
  }
  return images
}

/**
 * The text without the given markdown images; a reference not among them stays as written.
 * @param text - the text the references were found in.
 * @param images - the references to remove.
 * @returns the remaining text, trimmed.
 */
export function withoutMarkdownImages(text: string, images: readonly MarkdownImage[]): string {
  const ordered = [...images].sort((a, b) => a.index - b.index)
  let out = ''
  let at = 0
  for (const image of ordered) {
    if (image.index < at) continue
    out += text.slice(at, image.index)
    at = image.index + image.raw.length
  }
  return (out + text.slice(at)).trim()
}
