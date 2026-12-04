"""Helper of migrate-home.sh (fork/deploy/RUNBOOK.md, "Linux container host"), sent to each host on stdin and run there.

Subcommands:
  stream    On the source, as the service user: write the selected part of the home as a tar stream to stdout, every
            entry owned by --uid:--gid, modes kept, symlinks as links, sockets and other special files left out.
  manifest  One JSON line per entry under the root: path, type, permission bits, owner, size, and the SHA-256 of a
            file or the target of a link. --select applies the selection `stream` uses (the source); without it the
            whole tree is listed (the destination volume).
  compare   On the operator's machine: compare a source and a destination manifest; print counts and differing paths.
  check-stopped  On the source: exit 0 only when the event service is not running (no process whose command line holds
            the pattern, and launchd not running the label).

Only file names, sizes and digests are printed, never file contents. Runs on the Python 3.9 of macOS.
"""
import argparse
import hashlib
import json
import os
import stat
import subprocess
import sys
import tarfile
import time

# What belongs to DSH in the service account's home, relative to it. A missing entry is reported and skipped.
INCLUDE = [
    '.dsh',                      # DSH_HOME: profiles, Sessions, storages, attachments, .env, credentials
    '.agents',                   # DSH_AGENTS_HOME (the LaunchDaemon's)
    'work',                      # workspaces of event, cc, qq, jobapplication, github, autocut ... Sessions
    'me',                        # the WeChat chat Session's workspace (a clone of the owner's `me` repository)
    'bili',                      # the bili account Session's workspace
    'qqbot',                     # the QQ bot Sessions' workspace
    'src',                       # the agent's own clones (service-code skill)
    'bin/claude-dsh',            # cc-bridge's Claude Code launcher
    '.claude',                   # Claude Code settings and login of the service account (cc-bridge)
    '.claude.json',
    '.config/claude-code',
    '.config/gh',                # gh login and git settings of the service account
    '.config/git',
    '.gitconfig',
    '.ssh',
    'logs/self-improve.md',      # ledgers the self-improve and ams-repair skills append to
    'logs/repair-queue-done.md',
    'logs/github-identity.log',
]
# Ledger archives next to repair-queue-done.md: logs/repair-queue-done.archive-*.md.
INCLUDE_LOG_PREFIX = 'repair-queue-done.archive-'
# Left out wherever they occur: dependencies and caches that are rebuilt, and Finder's files.
EXCLUDE_NAMES = {'node_modules', '.venv', '__pycache__', '.pnpm-store', '.DS_Store'}
# Left out by path: the sockets and pid files of the running service on the old host.
EXCLUDE_PATHS = {'.dsh/run'}

PROGRESS_BYTES = 512 * 1024 * 1024


def log(message):
    sys.stderr.write('migrate-home: %s\n' % message)
    sys.stderr.flush()


def excluded(rel):
    parts = rel.split('/')
    if any(part in EXCLUDE_NAMES for part in parts):
        return True
    return any(rel == path or rel.startswith(path + '/') for path in EXCLUDE_PATHS)


def top_level(home):
    """The selected top-level entries that exist, and the names of those that do not."""
    present, missing = [], []
    for rel in INCLUDE:
        (present if os.path.lexists(os.path.join(home, rel)) else missing).append(rel)
    logs = os.path.join(home, 'logs')
    if os.path.isdir(logs) and not os.path.islink(logs):
        for name in sorted(os.listdir(logs)):
            if name.startswith(INCLUDE_LOG_PREFIX) and name.endswith('.md'):
                present.append('logs/' + name)
    return present, missing


def walk_selected(home):
    """Yield (relative path, lstat) for every selected entry, parents before children, in a stable order."""
    present, missing = top_level(home)
    for rel in missing:
        log('not present on the source, skipped: %s' % rel)
    seen = set()
    for rel in present:
        parts = rel.split('/')
        for depth in range(1, len(parts)):
            parent = '/'.join(parts[:depth])
            if parent not in seen:
                seen.add(parent)
                yield parent, os.lstat(os.path.join(home, parent))
        for item in walk_tree(home, rel):
            if item[0] not in seen:
                seen.add(item[0])
                yield item


def walk_tree(root, rel, select=True):
    """Yield (relative path, lstat) for `rel` under root and, for a real directory, everything below it (not excluded,
    when `select`)."""
    if select and excluded(rel):
        return
    path = os.path.join(root, rel) if rel else root
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        log('vanished while listing, skipped: %s' % rel)
        return
    if rel:
        yield rel, st
    if stat.S_ISDIR(st.st_mode):
        try:
            names = sorted(os.listdir(path))
        except FileNotFoundError:
            return
        for name in names:
            for item in walk_tree(root, rel + '/' + name if rel else name, select):
                yield item


def kind(mode):
    if stat.S_ISREG(mode):
        return 'file'
    if stat.S_ISDIR(mode):
        return 'dir'
    if stat.S_ISLNK(mode):
        return 'link'
    return 'special'


class Exact(object):
    """A file read as exactly `size` bytes: a shorter file is padded with zeros, a longer one cut, and either noted."""

    def __init__(self, handle, size, rel):
        self.handle, self.left, self.rel, self.short = handle, size, rel, False

    def read(self, n=-1):
        if self.left <= 0:
            return b''
        want = self.left if n is None or n < 0 else min(n, self.left)
        data = self.handle.read(want)
        if len(data) < want:
            if not self.short:
                log('changed size while copying (padded, the comparison lists it): %s' % self.rel)
                self.short = True
            data += b'\0' * (want - len(data))
        self.left -= len(data)
        return data


def stream(args):
    home = args.home
    out = tarfile.open(fileobj=sys.stdout.buffer, mode='w|', format=tarfile.PAX_FORMAT, encoding='utf-8')
    files = total = skipped = 0
    next_report = PROGRESS_BYTES
    started = time.time()
    for rel, st in walk_selected(home):
        path = os.path.join(home, rel)
        if kind(st.st_mode) == 'special':
            skipped += 1
            log('special file left out: %s' % rel)
            continue
        try:
            info = out.gettarinfo(path, arcname=rel)
        except FileNotFoundError:
            log('vanished while copying, skipped: %s' % rel)
            continue
        info.uid, info.gid, info.uname, info.gname = args.uid, args.gid, '', ''
        if info.isreg():
            try:
                handle = open(path, 'rb')
            except FileNotFoundError:
                log('vanished while copying, skipped: %s' % rel)
                continue
            with handle:
                out.addfile(info, Exact(handle, info.size, rel))
            files += 1
            total += info.size
            if total >= next_report:
                log('sent %d files, %.1f GiB' % (files, total / 1024.0 ** 3))
                next_report += PROGRESS_BYTES
        else:
            out.addfile(info)
    out.close()
    sys.stdout.buffer.flush()
    log('stream done: %d files, %.2f GiB, %d special files left out, %.0f s' % (files, total / 1024.0 ** 3, skipped, time.time() - started))


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as handle:
        while True:
            block = handle.read(1 << 20)
            if not block:
                return h.hexdigest()
            h.update(block)


def manifest(args):
    root = args.root
    entries = walk_selected(root) if args.select else walk_tree(root, '', select=False)
    count = 0
    for rel, st in entries:
        t = kind(st.st_mode)
        path = os.path.join(root, rel)
        value, size = '', 0
        try:
            if t == 'file':
                value, size = digest(path), st.st_size
            elif t == 'link':
                value = os.readlink(path)
        except FileNotFoundError:
            value = 'vanished'
        mode = '' if t == 'link' else '%04o' % stat.S_IMODE(st.st_mode)
        sys.stdout.write(json.dumps([rel, t, mode, '%d:%d' % (st.st_uid, st.st_gid), size, value]) + '\n')
        count += 1
    log('manifest of %s: %d entries' % (root, count))


def load(path):
    with open(path) as handle:
        return {row[0]: row[1:] for row in (json.loads(line) for line in handle if line.strip())}


def compare(args):
    source, dest = load(args.source), load(args.dest)
    owner = '%d:%d' % (args.uid, args.gid)
    copied = {rel: row for rel, row in source.items() if row[0] != 'special'}
    missing = sorted(set(copied) - set(dest))
    extra = sorted(set(dest) - set(copied))
    differ = sorted(rel for rel in set(copied) & set(dest) if copied[rel][0:2] + copied[rel][3:] != dest[rel][0:2] + dest[rel][3:])
    foreign = sorted(rel for rel, row in dest.items() if row[2] != owner)
    special = sorted(rel for rel, row in source.items() if row[0] == 'special')
    print('compare: source %d entries (%d special files not copied), destination %d entries' % (len(source), len(special), len(dest)))
    print('compare: identical %d, missing on the destination %d, extra on the destination %d, different %d, not owned by %s %d'
          % (len(set(copied) & set(dest)) - len(differ), len(missing), len(extra), len(differ), owner, len(foreign)))
    for label, paths in (('missing', missing), ('extra', extra), ('different', differ), ('owner', foreign)):
        for rel in paths:
            print('  %s: %s' % (label, json.dumps(rel, ensure_ascii=False)))
    if foreign:
        return 1
    return 1 if (missing or extra or differ) and not args.allow_changes else 0


def check_stopped(args):
    # The pattern arrives hex-encoded so that no process of this check (its shell, sudo, Python) matches it.
    args.pattern = bytes.fromhex(args.pattern_hex).decode('utf-8')
    found = subprocess.run(['pgrep', '-u', args.user, '-f', args.pattern], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if found.returncode == 0:
        log('the event service is running: %s process(es) of %s match %r' % (len(found.stdout.split()), args.user, args.pattern))
        return 1
    if found.returncode != 1:
        log('pgrep failed (%d); cannot tell whether the service runs' % found.returncode)
        return 1
    launchd = bool(args.label) and os.path.exists('/bin/launchctl')
    if launchd:
        printed = subprocess.run(['/bin/launchctl', 'print', 'system/' + args.label], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        text = printed.stdout.decode('utf-8', 'replace')
        if printed.returncode == 0 and any(line.strip() == 'state = running' for line in text.splitlines()):
            log('launchd runs system/%s' % args.label)
            return 1
        if printed.returncode not in (0, 113):
            log('launchctl print system/%s failed (%d); cannot tell whether the service runs' % (args.label, printed.returncode))
            return 1
    log('the event service is stopped (no %s process of %s%s)' % (args.pattern, args.user, ', launchd not running ' + args.label if launchd else ''))
    return 0


def main():
    parser = argparse.ArgumentParser(prog='migrate-home.py')
    sub = parser.add_subparsers(dest='command')
    p = sub.add_parser('stream')
    p.add_argument('--home', required=True)
    p.add_argument('--uid', type=int, required=True)
    p.add_argument('--gid', type=int, required=True)
    p = sub.add_parser('manifest')
    p.add_argument('--root', required=True)
    p.add_argument('--select', action='store_true')
    p = sub.add_parser('compare')
    p.add_argument('source')
    p.add_argument('dest')
    p.add_argument('--uid', type=int, required=True)
    p.add_argument('--gid', type=int, required=True)
    p.add_argument('--allow-changes', action='store_true')
    p = sub.add_parser('check-stopped')
    p.add_argument('--user', required=True)
    p.add_argument('--pattern-hex', required=True)
    p.add_argument('--label', default='')
    args = parser.parse_args()
    if args.command == 'stream':
        stream(args)
        return 0
    if args.command == 'manifest':
        manifest(args)
        return 0
    if args.command == 'compare':
        return compare(args)
    if args.command == 'check-stopped':
        return check_stopped(args)
    parser.error('a subcommand is required')
    return 2


if __name__ == '__main__':
    sys.exit(main())
