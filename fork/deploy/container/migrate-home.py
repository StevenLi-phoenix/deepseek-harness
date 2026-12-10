"""Helper of migrate-home.sh (fork/deploy/RUNBOOK.md, "Linux container host"), sent to each host on stdin and run there.

Subcommands:
  stream    On the source, as the service user: write the selected part of the home as a tar stream to stdout, every
            entry owned by --uid:--gid, modes kept, symlinks as links, sockets and other special files left out. With
            --paths-on-stdin only the listed entries (not their children) are sent: NUL-separated relative paths that
            follow the program on stdin (see BOOTSTRAP in migrate-home.sh).
  manifest  One JSON line per entry under the root: path, type, permission bits, owner, size, and the SHA-256 of a
            file or the target of a link. --select applies the selection `stream` uses (the source); without it the
            whole tree is listed (the destination volume).
  compare   On the operator's machine: compare a source and a destination manifest; print counts and differing paths.
            --plan DIR also writes what brings the destination to the source: DIR/remove (entries to delete first) and
            DIR/transfer (entries to send), NUL-separated.
  remove    On the destination, as root: delete the NUL-separated relative paths that follow the program on stdin from
            under --root, never following a symbolic link and never leaving the root.
  check-stopped  On the source: exit 0 only when the event service is not running (no process whose command line holds
            the pattern, and launchd not running the label).

Only file names, sizes and digests are printed, never file contents. Runs on the Python 3.9 of macOS.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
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
    'wechat-guest',              # the family WeChat Sessions' workspace
    'src',                       # the agent's own clones (service-code skill)
    'Codes',                     # a course repository the course tasks work in
    'opt/courses-collector',     # the courses sync's collector (not the rest of opt: the local models)
    'bin',                       # the agent's own scripts and cc-bridge's Claude Code launcher (claude-dsh)
    '.claude',                   # Claude Code settings and login of the service account (cc-bridge)
    '.claude.json',
    '.config/claude-code',
    '.config/gh',                # gh login and git settings of the service account
    '.config/git',
    '.gitconfig',
    '.ssh',
    'logs/self-improve.jsonl',   # ledgers the self-improve and ams-repair skills append to
    'logs/self-improve.md',
    'logs/.self-improve-triage.json',
    'logs/repair-queue.md',
    'logs/repair-queue-done.md',
    'logs/subagent-pains.md',
    'logs/github-identity.log',
    'logs/bs-session.log',       # the Brightspace session's ledger (courses sync)
    'logs/dsh-sync-conflict',    # the sync tasks' conflicts, dry runs and last result
    'logs/dsh-sync-dry.log',
    'logs/dsh-sync-result.txt',
]
# Ledger archives next to repair-queue-done.md: logs/repair-queue-done.archive-*.md.
INCLUDE_LOG_PREFIX = 'repair-queue-done.archive-'
# Left out wherever they occur: dependencies and caches that are rebuilt, and Finder's files.
EXCLUDE_NAMES = {'node_modules', '.venv', '__pycache__', '.pnpm-store', '.DS_Store'}
# Left out by path: the sockets and pid files of the running service on the old host, and the macOS programs in bin
# (macmon, and godot, a link into a macOS application bundle).
EXCLUDE_PATHS = {'.dsh/run', 'bin/macmon', 'bin/godot'}
# A Python virtual environment (a directory holding pyvenv.cfg, whatever its name, such as Codes/<repo>/.venv-tch) is
# left out wherever it occurs: its interpreter and compiled packages are the old host's.
VENV_MARKER = 'pyvenv.cfg'
# Left out of a Chromium user-data directory (one with a `Default` profile beside Chromium's own files, such as
# .dsh/data/headless-browser/profile): the locks of the browser that ran on the old host, and the caches Chromium rebuilds.
# Sign-ins, Local and Session Storage, IndexedDB, Service Worker and Cache API data, preferences and the databases stay.
CHROMIUM_ROOT_EXCLUDES = {
    'SingletonLock', 'SingletonCookie', 'SingletonSocket',   # the old host's browser: host-pid link, cookie, socket path
    'ShaderCache', 'GrShaderCache', 'GraphiteDawnCache',     # GPU shader caches
    'component_crx_cache', 'extensions_crx_cache',           # downloaded component and extension packages
    'Crashpad', 'BrowserMetrics', 'BrowserMetrics-spare.pma',  # crash reports and metrics files
}
# ... and of each profile in it (Default, Profile N, Guest Profile, System Profile).
CHROMIUM_PROFILE_EXCLUDES = {
    'Cache', 'Code Cache', 'GPUCache',                       # HTTP cache, compiled script cache, GPU cache
    'DawnGraphiteCache', 'DawnWebGPUCache',                  # WebGPU caches
    'blob_storage',                                          # blobs of the last run's pages, cleared at the next start
}
CHROMIUM_MARKERS = ('Local State', 'Default/Preferences', 'Default/Cookies', 'Default/Network/Cookies', 'SingletonLock')
# The databases chromium-secrets.cjs re-encrypts on the destination, relative to a user-data directory.
REENCRYPTED = re.compile(r'(^|/)(Default|Profile [^/]+|Guest Profile|System Profile)/'
                         r'(Cookies|Network/Cookies|Login Data|Login Data For Account|Web Data|Account Web Data)(-journal)?$')

PROGRESS_BYTES = 512 * 1024 * 1024


def log(message):
    sys.stderr.write('migrate-home: %s\n' % message)
    sys.stderr.flush()


def excluded(rel):
    parts = rel.split('/')
    if any(part in EXCLUDE_NAMES for part in parts):
        return True
    return any(rel == path or rel.startswith(path + '/') for path in EXCLUDE_PATHS)


def is_user_data_dir(path):
    if not os.path.isdir(os.path.join(path, 'Default')):
        return False
    return any(os.path.lexists(os.path.join(path, marker)) for marker in CHROMIUM_MARKERS)


def is_profile_name(name):
    return name in ('Default', 'Guest Profile', 'System Profile') or name.startswith('Profile ')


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


def walk_tree(root, rel, select=True, chromium=None):
    """Yield (relative path, lstat) for `rel` under root and, for a real directory, everything below it (not excluded,
    when `select`). `chromium` is 'userdata' or 'profile' when `rel` is a child of a Chromium user-data directory or of
    one of its profiles."""
    if select and excluded(rel):
        return
    name = rel.rsplit('/', 1)[-1]
    if select and (chromium == 'userdata' and name in CHROMIUM_ROOT_EXCLUDES or chromium == 'profile' and name in CHROMIUM_PROFILE_EXCLUDES):
        return
    path = os.path.join(root, rel) if rel else root
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        log('vanished while listing, skipped: %s' % rel)
        return
    if select and stat.S_ISDIR(st.st_mode) and os.path.lexists(os.path.join(path, VENV_MARKER)):
        return
    if rel:
        yield rel, st
    if stat.S_ISDIR(st.st_mode):
        try:
            names = sorted(os.listdir(path))
        except FileNotFoundError:
            return
        if select and is_user_data_dir(path):
            inner = 'userdata'
        elif chromium == 'userdata' and is_profile_name(name):
            inner = 'profile'
        else:
            inner = None
        for child in names:
            for item in walk_tree(root, rel + '/' + child if rel else child, select, inner):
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


def stdin_paths():
    """The NUL-separated relative paths that follow the program on stdin."""
    data = sys.stdin.buffer.read()
    return [part.decode('utf-8', 'surrogateescape') for part in data.split(b'\0') if part]


def stream(args):
    home = args.home
    only = set(stdin_paths()) if args.paths_on_stdin else None
    out = tarfile.open(fileobj=sys.stdout.buffer, mode='w|', format=tarfile.PAX_FORMAT, encoding='utf-8')
    files = total = skipped = 0
    next_report = PROGRESS_BYTES
    started = time.time()
    for rel, st in walk_selected(home):
        if only is not None and rel not in only:
            continue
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
    log('stream done: %d files, %.2f GiB, %d special files left out, %.0f s%s' % (
        files, total / 1024.0 ** 3, skipped, time.time() - started, '' if only is None else ' (%d entries listed)' % len(only)))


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
    # After chromium-secrets.cjs, a browser database differs from the source by its re-encrypted values alone.
    reencrypted = []
    if args.reencrypted_ok:
        reencrypted = [rel for rel in differ if REENCRYPTED.search(rel) and copied[rel][0:2] == dest[rel][0:2]]
        reencrypted += [rel for rel in missing + extra if REENCRYPTED.search(rel) and rel.endswith('-journal')]
        differ = [rel for rel in differ if rel not in reencrypted]
        missing = [rel for rel in missing if rel not in reencrypted]
        extra = [rel for rel in extra if rel not in reencrypted]
    print('compare: source %d entries (%d special files not copied), destination %d entries' % (len(source), len(special), len(dest)))
    print('compare: identical %d, missing on the destination %d, extra on the destination %d, different %d, not owned by %s %d%s'
          % (len(set(copied) & set(dest)) - len(differ) - len(reencrypted), len(missing), len(extra), len(differ), owner, len(foreign),
             ', re-encrypted browser databases %d' % len(reencrypted) if args.reencrypted_ok else ''))
    for label, paths in (('missing', missing), ('extra', extra), ('different', differ), ('owner', foreign), ('re-encrypted', reencrypted)):
        for rel in paths:
            print('  %s: %s' % (label, json.dumps(rel, ensure_ascii=False)))
    if args.plan:
        # Planning compares an earlier copy, whose differences are the point.
        plan(args.plan, source, copied, dest, owner)
        return 0
    if foreign:
        return 1
    return 1 if (missing or extra or differ) and not args.allow_changes else 0


def plan(directory, source, copied, dest, owner):
    """Write DIR/remove and DIR/transfer: the destination entries to delete (extra ones, and those to be replaced that
    are not directories or change type), then the source entries to send (missing or different), parents first."""
    def same(rel):
        return copied[rel][0:2] + copied[rel][3:] == dest[rel][0:2] + dest[rel][3:] and dest[rel][2] == owner
    transfer = [rel for rel in source if rel in copied and (rel not in dest or not same(rel))]
    doomed = sorted(set(dest) - set(copied))
    doomed += [rel for rel in transfer if rel in dest and (dest[rel][0] != 'dir' or copied[rel][0] != 'dir')]
    remove = []
    for rel in sorted(set(doomed)):
        if not any(rel.startswith(parent + '/') for parent in remove[-1:]):
            remove.append(rel)
    for name, paths in (('remove', remove), ('transfer', transfer)):
        with open(os.path.join(directory, name), 'wb') as handle:
            handle.write(b'\0'.join(rel.encode('utf-8', 'surrogateescape') for rel in paths))
    size = sum(copied[rel][3] for rel in transfer if copied[rel][0] == 'file')
    print('plan: remove %d destination entr%s (with what is below them), then transfer %d entries (%d files, %.2f GiB)'
          % (len(remove), 'y' if len(remove) == 1 else 'ies', len(transfer), sum(1 for rel in transfer if copied[rel][0] == 'file'), size / 1024.0 ** 3))


def remove(args):
    """Delete the listed entries under the root; a path through a symbolic link or outside the root is refused."""
    root = os.path.realpath(args.root)
    removed = refused = 0
    for rel in stdin_paths():
        parts = rel.split('/')
        if rel.startswith('/') or any(part in ('', '.', '..') for part in parts):
            log('refused to remove %s: not a plain relative path' % json.dumps(rel, ensure_ascii=False))
            refused += 1
            continue
        # Every parent must be a real directory: a path through a link could lead out of the root.
        parent = root
        for part in parts[:-1]:
            parent = os.path.join(parent, part)
            if not os.path.lexists(parent) or not stat.S_ISDIR(os.lstat(parent).st_mode):
                parent = None
                break
        if parent is None:
            continue
        path = os.path.join(parent, parts[-1])
        try:
            st = os.lstat(path)
        except FileNotFoundError:
            continue
        if stat.S_ISDIR(st.st_mode):
            shutil.rmtree(path)
        else:
            os.unlink(path)
        removed += 1
    log('removed %d entr%s under %s%s' % (removed, 'y' if removed == 1 else 'ies', root, ', refused %d' % refused if refused else ''))
    return 1 if refused else 0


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
    p.add_argument('--paths-on-stdin', action='store_true')
    p = sub.add_parser('manifest')
    p.add_argument('--root', required=True)
    p.add_argument('--select', action='store_true')
    p = sub.add_parser('compare')
    p.add_argument('source')
    p.add_argument('dest')
    p.add_argument('--uid', type=int, required=True)
    p.add_argument('--gid', type=int, required=True)
    p.add_argument('--allow-changes', action='store_true')
    p.add_argument('--reencrypted-ok', action='store_true')
    p.add_argument('--plan')
    p = sub.add_parser('remove')
    p.add_argument('--root', required=True)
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
    if args.command == 'remove':
        return remove(args)
    if args.command == 'check-stopped':
        return check_stopped(args)
    parser.error('a subcommand is required')
    return 2


if __name__ == '__main__':
    sys.exit(main())
