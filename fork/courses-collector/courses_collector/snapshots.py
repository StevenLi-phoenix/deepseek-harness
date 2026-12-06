"""The last two platform versions of every item, and the changes the agent has not acknowledged yet.

Layout under the root (owner-only): `current/<key>.json` is the newest platform state of an item,
`previous/<key>.json` the state before its last change, and `pending.json` the changes waiting for the agent.
A change stays pending, and in every report, until `--ack <key>` removes it, so a run that ends before the agent
reads it loses nothing. One run holds `.lock` for its whole duration.
"""
from __future__ import annotations

import contextlib
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Iterator

from .model import ReadError
from .text import normalize_text

_KEY = re.compile(r'[a-z0-9][a-z0-9._-]{0,199}\Z')
# Text fields compare as normalized text; observation times never count as a change.
_TEXT_FIELDS = ('requirements', 'text')
_IGNORED = ('observed_at',)


def _comparable(snapshot: dict[str, Any]) -> dict[str, Any]:
    value = {key: item for key, item in snapshot.items() if key not in _IGNORED}
    for key in _TEXT_FIELDS:
        if key in value:
            value[key] = normalize_text(value[key])
    return value


def _write(path: Path, value: Any) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=path.parent, prefix='.tmp-', delete=False) as handle:
        temporary = Path(handle.name)
        try:
            json.dump(value, handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.write('\n')
            handle.flush()
            os.fsync(handle.fileno())
        except BaseException:
            temporary.unlink()
            raise
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)


class Snapshots:
    """Per-item platform snapshots; a None root keeps them in memory and reports no paths."""

    def __init__(self, root: Path | None):
        self.root = root
        self._memory: dict[str, dict[str, Any]] = {}
        self._pending: dict[str, dict[str, Any]] | None = None

    @classmethod
    @contextlib.contextmanager
    def open(cls, root: Path) -> Iterator['Snapshots']:
        """Hold the store's lock for one run and save the pending list at the end.

        @param root: Store directory, created owner-only when missing.
        @returns: A context manager yielding the store.
        """
        import fcntl
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        with open(root / '.lock', 'w', encoding='utf-8') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            store = cls(root)
            try:
                yield store
            finally:
                # A run that fails midway has already advanced some snapshots; their changes stay pending.
                store.save()

    def _path(self, generation: str, key: str) -> Path | None:
        if not _KEY.fullmatch(key):
            raise ReadError('invalid snapshot key')
        return None if self.root is None else self.root / generation / f'{key}.json'

    def _load(self, generation: str, key: str) -> dict[str, Any] | None:
        path = self._path(generation, key)
        if path is None:
            return self._memory.get(f'{generation}/{key}')
        try:
            value = json.loads(path.read_text(encoding='utf-8'))
        except FileNotFoundError:
            return None
        except (OSError, ValueError):
            raise ReadError('unreadable platform snapshot') from None
        return value if isinstance(value, dict) else None

    def _store(self, generation: str, key: str, value: dict[str, Any]) -> None:
        path = self._path(generation, key)
        if path is None:
            self._memory[f'{generation}/{key}'] = value
        else:
            _write(path, value)

    def paths(self, key: str) -> dict[str, str | None]:
        """Where the current and previous versions of an item are.

        @param key: Item key.
        @returns: `current` and `previous` file paths; None for a missing file or an in-memory store.
        """
        found = {}
        for generation in ('current', 'previous'):
            path = self._path(generation, key)
            found[generation] = str(path) if path is not None and path.exists() else None
        return found

    def record(self, key: str, snapshot: dict[str, Any], *,
               fallback_previous: dict[str, Any] | None = None) -> dict[str, Any] | None:
        """Save an item's current platform state.

        @param key: Item key.
        @param snapshot: The state read now.
        @param fallback_previous: The state before this one when the store has none yet (the archived record).
        @returns: The previous state when this one differs from it, else None (also on first sight without a
            fallback).
        """
        current = self._load('current', key)
        if current is not None and _comparable(current) == _comparable(snapshot):
            return None
        previous = current if current is not None else fallback_previous
        if previous is not None:
            self._store('previous', key, previous)
        self._store('current', key, snapshot)
        return previous

    def current(self, key: str) -> dict[str, Any] | None:
        """The stored newest state of an item, as the last run saw it.

        @param key: Item key.
        @returns: The snapshot, or None when the store has never seen the item.
        """
        return self._load('current', key)

    def previous(self, key: str) -> dict[str, Any] | None:
        """The stored state before the item's last change.

        @param key: Item key.
        @returns: The previous snapshot, or None.
        """
        return self._load('previous', key)

    def _pending_map(self) -> dict[str, dict[str, Any]]:
        if self._pending is None:
            if self.root is None:
                self._pending = {}
            else:
                try:
                    rows = json.loads((self.root / 'pending.json').read_text(encoding='utf-8'))
                except FileNotFoundError:
                    rows = []
                except (OSError, ValueError):
                    raise ReadError('unreadable pending changes list') from None
                if not isinstance(rows, list) or any(not isinstance(row, dict) or not isinstance(row.get('key'), str)
                                                     for row in rows):
                    raise ReadError('invalid pending changes list')
                self._pending = {row['key']: row for row in rows}
        return self._pending

    def flag(self, entry: dict[str, Any], seen_at: str) -> None:
        """Keep a change for the agent until it is acknowledged; a repeated change keeps its first time.

        @param entry: The change, with `key`.
        @param seen_at: This run's read time.
        """
        pending = self._pending_map()
        earlier = pending.get(entry['key'])
        pending[entry['key']] = {**entry, 'first_seen': earlier['first_seen'] if earlier else seen_at,
                                 'last_seen': seen_at}

    def pending(self) -> list[dict[str, Any]]:
        """Every unacknowledged change, oldest first.

        @returns: The pending entries.
        """
        return sorted(self._pending_map().values(), key=lambda row: (row['first_seen'], row['key']))

    def ack(self, keys: list[str]) -> list[str]:
        """Remove handled changes from the pending list.

        @param keys: Keys the agent handled.
        @returns: The keys that were pending; unknown keys are ignored.
        """
        pending = self._pending_map()
        return [key for key in keys if pending.pop(key, None) is not None]

    def save(self) -> None:
        """Write the pending list (no-op in memory)."""
        if self.root is not None and self._pending is not None:
            _write(self.root / 'pending.json', self.pending())
