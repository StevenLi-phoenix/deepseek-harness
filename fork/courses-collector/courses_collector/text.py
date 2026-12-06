"""Platform text as plain text for the agent, and the rules the comparison applies to texts and titles.

`plain_text` reduces platform HTML to what a reader sees. It drops markup, `script`/`style`/`template`/`noscript`,
embedded objects, and every element the capture script (`packages/fork/tool-courses/src/capture-script.ts`) treats as
invisible and that can be decided without a browser: the `hidden`, `inert` and `aria-hidden="true"` attributes and
inline `display:none`, `visibility:hidden|collapse`, `opacity:0`, `font-size:0`, and a zero width or height with
`overflow:hidden`. Class-based styles are not evaluated. It keeps headings (`#`), list items (`-`, `1.`), table rows
(cells joined by ` | `), bold (`**`) and italic (`*`), image alt text, and links as `text (URL)`; a link URL that
carries a credential or tracking query parameter is dropped, its text kept.
"""
from __future__ import annotations

import re
import unicodedata
from html import unescape
from html.parser import HTMLParser
from typing import Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

_BLOCK = {'address', 'article', 'aside', 'blockquote', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer',
          'header', 'main', 'p', 'pre', 'section', 'table', 'thead', 'tbody', 'tfoot', 'caption'}
_DROP = {'script', 'style', 'template', 'noscript', 'head', 'title', 'svg', 'math', 'object', 'embed', 'iframe',
         'canvas', 'audio', 'video', 'select', 'button', 'input', 'textarea', 'form', 'map'}
_VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}
_EMPHASIS = {'strong': '**', 'b': '**', 'em': '*', 'i': '*'}
_MARKUP = re.compile(r'</?(?:a|b|blockquote|br|code|div|em|font|h[1-6]|hr|i|img|li|ol|p|pre|span|strong|sub|sup|'
                     r'table|tbody|td|th|thead|tr|u|ul|style|script)\b[^>]*>', re.I)
_INVISIBLE = re.compile('[­​-‍⁠﻿]')
_DASHES = dict.fromkeys(map(ord, '‐‑‒–—―−'), '-')
_PREFIX = re.compile(r'([^:]{1,60}):\s*(\S.*)\Z')
_ZERO = r'0(?:\.0+)?(?:px|em|rem|%|pt|vh|vw)?'
_SECRET_QUERY = {'token', 'access_token', 'code', 'session', 'key', 'auth', 'sig', 'signature', 'exp',
                 'd2lsessionval', 'd2lsecuresessionval'}
_TRACKING = re.compile(r'(?:utm_[a-z]+|fbclid|gclid|mc_eid|mc_cid)\Z', re.I)


def _style_hidden(style: str) -> bool:
    rules = {}
    for part in style.lower().split(';'):
        name, _, value = part.partition(':')
        rules[name.strip()] = ' '.join(value.replace('!important', '').split())
    if rules.get('display') == 'none' or rules.get('visibility') in ('hidden', 'collapse'):
        return True
    if re.fullmatch(r'0(?:\.0+)?%?', rules.get('opacity', '1')) or re.fullmatch(_ZERO, rules.get('font-size', '1')):
        return True
    clipped = rules.get('overflow') in ('hidden', 'clip') or rules.get('overflow-y') == 'hidden'
    return clipped and any(re.fullmatch(_ZERO, rules.get(name, '1'))
                           for name in ('height', 'max-height', 'width', 'max-width'))


def _hidden(tag: str, attrs: dict[str, str]) -> bool:
    return (tag in _DROP or 'hidden' in attrs or 'inert' in attrs
            or attrs.get('aria-hidden', '').strip().lower() == 'true' or _style_hidden(attrs.get('style', '')))


def safe_link(href: str, base: str | None = None) -> str | None:
    """A link as the report may carry it: http(s) or mailto, credential and tracking query parameters removed.

    @param href: The link from the platform.
    @param base: Origin a relative link resolves against.
    @returns: The cleaned URL, or None for another scheme, embedded credentials, or a credential parameter.
    """
    href = href.strip()
    try:
        parts = urlsplit(urljoin(base, href) if base else href)
        query = parse_qsl(parts.query, keep_blank_values=True, max_num_fields=64)
    except ValueError:
        return None
    if parts.scheme == 'mailto':
        return href
    if parts.scheme not in ('http', 'https') or not parts.netloc or parts.username or parts.password:
        return None
    if any(key.lower() in _SECRET_QUERY or key.lower().startswith('x-amz-') for key, _ in query):
        return None
    kept = [(key, value) for key, value in query if not _TRACKING.fullmatch(key)]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(kept), parts.fragment))


class _Extract(HTMLParser):
    def __init__(self, base: str | None):
        super().__init__(convert_charrefs=True)
        self.base = base
        self.out: list[str] = []
        # Open elements: tag, hidden, the text to emit when it closes.
        self.stack: list[list[Any]] = []
        self.lists: list[list[Any]] = []
        self.cells = 0

    def _shown(self) -> bool:
        return not any(entry[1] for entry in self.stack)

    def handle_starttag(self, tag, attrs):
        values = {name: value or '' for name, value in attrs}
        hide = _hidden(tag, values)
        shown = self._shown() and not hide
        close = ''
        if shown:
            if tag == 'br':
                self.out.append('\n')
            elif tag == 'hr':
                self.out.append('\n---\n')
            elif tag in ('ul', 'ol'):
                self.lists.append([tag, 0])
                close = '\n'
            elif tag == 'li':
                marker = '- '
                if self.lists:
                    self.lists[-1][1] += 1
                    marker = f'{self.lists[-1][1]}. ' if self.lists[-1][0] == 'ol' else '- '
                self.out.append('\n' + '  ' * max(0, len(self.lists) - 1) + marker)
                close = '\n'
            elif re.fullmatch(r'h[1-6]', tag):
                self.out.append('\n' + '#' * int(tag[1]) + ' ')
                close = '\n'
            elif tag == 'tr':
                self.out.append('\n')
                self.cells = 0
                close = '\n'
            elif tag in ('td', 'th'):
                if self.cells:
                    self.out.append(' | ')
                self.cells += 1
            elif tag in _EMPHASIS:
                self.out.append(_EMPHASIS[tag])
                close = _EMPHASIS[tag]
            elif tag == 'a':
                url = safe_link(values.get('href', ''), self.base)
                if url:
                    self.out.append('\x00')
                    close = ('\x01', url)
            elif tag == 'img':
                alt = ' '.join(values.get('alt', '').split())
                if alt:
                    self.out.append(f'[image: {alt}]')
            elif tag in _BLOCK:
                self.out.append('\n')
                close = '\n'
        if tag not in _VOID:
            self.stack.append([tag, hide, close])

    def handle_endtag(self, tag):
        if not any(entry[0] == tag for entry in self.stack):
            return
        while self.stack:
            name, _, close = self.stack.pop()
            if close and self._shown():
                self._close(close)
            if name in ('ul', 'ol') and self.lists and close:
                self.lists.pop()
            if name == tag:
                break

    def _close(self, close: Any) -> None:
        if isinstance(close, tuple):
            url = close[1]
            start = len(self.out) - 1 - self.out[::-1].index('\x00')
            text = ' '.join(''.join(self.out[start + 1:]).split())
            del self.out[start]
            if text != url and url != 'mailto:' + text:
                self.out.append(f' ({url})')
        else:
            self.out.append(close)

    def handle_data(self, data):
        if self._shown():
            self.out.append(data)


def plain_text(markup: str, base: str | None = None) -> str:
    """Readable plain text of platform HTML; see the module notes for what is kept and dropped.

    @param markup: HTML from the platform; treated as data.
    @param base: Origin that relative links resolve against; None keeps only absolute links.
    @returns: One line per block, list item and table row; no empty lines.
    """
    parser = _Extract(base)
    parser.feed(markup)
    parser.close()
    while parser.stack:
        name, _, close = parser.stack.pop()
        if close and parser._shown():
            parser._close(close)
    text = ''.join(part for part in parser.out if part != '\x00')
    lines = []
    for line in text.splitlines():
        # Nested list items keep their indent; empty emphasis left by hidden or blank content is dropped.
        indent = min(len(line) - len(line.lstrip(' ')), 8)
        body = ' '.join(line.split()).replace('****', '')
        if not re.match(r'(?:- |\d+\. )', body):
            indent = 0
        if body.strip('*| '):
            lines.append(' ' * indent + body)
    return '\n'.join(lines)


def rich_plain(value: Any, base: str | None = None) -> str | None:
    """Plain text of a D2L rich-text object, from its HTML when present (so hidden elements are dropped), else
    from its text.

    @param value: `{Text, Html}` object, or None.
    @param base: Origin for relative links.
    @returns: The text, or None when the object carries neither.
    """
    if not isinstance(value, dict):
        return None
    html, text = value.get('Html'), value.get('Text')
    if isinstance(html, str) and html.strip():
        return plain_text(html, base)
    if isinstance(text, str):
        return '\n'.join(' '.join(line.split()) for line in text.strip().splitlines() if line.strip())
    return None


_LINE_MARK = re.compile(r'^[ \t]*(?:#{1,6}[ \t]+|[-*•][ \t]+|\d{1,3}[.)][ \t]+)', re.M)
_WHITESPACE = re.compile(r'\s+')


def _comparable(value: str | None) -> str:
    """Text with the extraction's markup reduced: HTML to plain text, entities resolved, NFKC, invisible characters,
    line markers (headings, list bullets and numbers) and the `*` and `|` marks removed; whitespace kept."""
    if not value:
        return ''
    text = plain_text(value) if _MARKUP.search(value) else unescape(value)
    text = _INVISIBLE.sub('', unicodedata.normalize('NFKC', text))
    return _LINE_MARK.sub('', text).replace('*', '').replace('|', ' ')


def normalize_text(value: str | None) -> str:
    """Instructions as comparable text.

    HTML is reduced with `plain_text`, entities are resolved, Unicode is NFKC-normalized, soft hyphens and zero-width
    characters are removed, the extraction's markup is dropped (heading marks, list bullets and numbers at a line
    start, `*` emphasis, `|` cell separators), and all whitespace is removed. Words, digits, punctuation, case and
    link URLs are kept, so a changed word or sentence still differs, while wrapping, spacing, a missing space at a
    block boundary, list or table layout, or the same text saved as HTML does not.

    @param value: Platform or record text; None and empty are the same.
    @returns: The normalized text.
    """
    return _WHITESPACE.sub('', _comparable(value))


def normalize_title(value: str | None) -> str:
    """A title as a name: NFKC, dashes as `-`, case-folded, whitespace collapsed, a trailing period dropped.

    @param value: Platform or record title.
    @returns: The comparable title.
    """
    text = unicodedata.normalize('NFKC', value or '').translate(_DASHES)
    return ' '.join(text.split()).casefold().rstrip('.').strip()


def unprefixed_title(normalized: str) -> str | None:
    """The title after a leading `<label>: ` such as a group name (`Group 4: Usability test`).

    @param normalized: Output of `normalize_title`.
    @returns: The rest of the title, or None when it has no such prefix.
    """
    match = _PREFIX.fullmatch(normalized)
    return match[2].strip() if match else None


def same_title(left: str | None, right: str | None) -> bool:
    """Whether two titles name the same item: equal after `normalize_title`, or equal once one side's prefix is dropped.

    @param left: One title.
    @param right: The other title.
    @returns: True when they match.
    """
    a, b = normalize_title(left), normalize_title(right)
    return a == b or unprefixed_title(a) == b or unprefixed_title(b) == a


def excerpt(before: str | None, after: str | None, *, context: int = 160, limit: int = 800) -> dict[str, str]:
    """The passage where two texts differ under `normalize_text`, with context on both sides, for telling the owner.

    The difference is located ignoring whitespace, so a wrapping change before it does not move it.

    @param before: Earlier text.
    @param after: Current text.
    @param context: Characters kept before and after the differing passage.
    @param limit: Longest excerpt per side; a longer one ends with an ellipsis.
    @returns: `before` and `after` excerpts with whitespace collapsed; an ellipsis marks text cut at either end.
    """
    a, b = (' '.join(_comparable(text).split()) for text in (before, after))
    # Positions of the non-space characters, so the first and last difference ignore whitespace.
    ia, ib = [i for i, c in enumerate(a) if c != ' '], [i for i, c in enumerate(b) if c != ' ']
    prefix = 0
    while prefix < min(len(ia), len(ib)) and a[ia[prefix]] == b[ib[prefix]]:
        prefix += 1
    suffix = 0
    while suffix < min(len(ia), len(ib)) - prefix and a[ia[-1 - suffix]] == b[ib[-1 - suffix]]:
        suffix += 1

    def cut(text: str, index: list[int]) -> str:
        first = index[prefix] if prefix < len(index) else len(text)
        last = index[len(index) - suffix - 1] + 1 if len(index) - suffix > prefix else first
        start, end = max(0, first - context), min(len(text), last + context)
        piece = text[start:end]
        if len(piece) > limit:
            piece, end = piece[:limit], start + limit
        return ('…' if start else '') + piece + ('…' if end < len(text) else '')
    return {'before': cut(a, ia), 'after': cut(b, ib)}
