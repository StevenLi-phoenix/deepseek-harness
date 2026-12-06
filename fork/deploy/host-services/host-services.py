#!/usr/bin/env python3
"""Operates the owner's services in the `host-services` compose project of a Linux container host for DSH, which runs in
another container with no Docker socket and no shell on the host (fork/deploy/RUNBOOK.md, "Host services").
Installed as /usr/local/libexec/host-services/host-services.py and run as root:

  host-services.py serve     (host-services-control.service, started by host-services-control.path)
      Takes one request from the DSH volume, `.dsh/host-services/request`: one line, `status <service>`,
      `restart <service>` or `deploy <service> <full 40-hex commit SHA>`, for a service the allow-list names. It does that,
      writes `.dsh/host-services/result`, refreshes `.dsh/host-services/<service>/status` and `/log`, and posts the outcome
      to DSH's /hooks/events. A deploy builds the commit's image on this host, runs it, and puts the previous image back
      when the new one is not healthy within HEALTH_WAIT_S and the same container for SETTLE_S more.
  host-services.py tick      (host-services-tick.timer, every minute)
      Deploys the newest commit of each service's deploy branch when it is not the one running and has not failed before;
      reports an unhealthy service, a restart loop, and each new cause of a warn or error log line as `host.services.finding`
      events, once per problem and once on recovery; refreshes every service's status and log files.
  host-services.py request <verb> <service> [sha]   (the operator, in a root shell)
      Writes the request as the agent would, waits for its result, prints it, and exits 0 when the outcome is a success.
  host-services.py check     offline checks of the request grammar, the allow-list parser and the log redaction.

The request comes from a process that reads strangers' content, so it is data: the volume is walked from its root without
following a link, only a regular file of SERVICE_UID with one link and at most REQUEST_MAX_BYTES bytes counts, its whole
content must match the grammar, and the service must be on the allow-list. Nothing else from it reaches a command: the
repository, the image name, the compose service and the health URL come from the allow-list. No secret reaches a command
line, the log, a file in the volume, or an event: log text is cut through the service's own secret values first.
Settings come from the environment (EnvironmentFile /etc/host-services/host-services.env); the defaults are below.
"""
import contextlib
import fcntl
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import time
import urllib.request

E = os.environ
COMPOSE_DIR = E.get('COMPOSE_DIR', '/srv/host-services')
COMPOSE_PROJECT = E.get('COMPOSE_PROJECT', 'host-services')
CONF_DIR = E.get('CONF_DIR', '/etc/host-services')
ALLOW_LIST = E.get('ALLOW_LIST', CONF_DIR + '/services.conf')
STATE_DIR = E.get('STATE_DIRECTORY', '/var/lib/host-services').split(':')[0]
VOLUME_DIR = E.get('VOLUME_DIR', '/var/lib/docker/volumes/dsh-event_dsh-home/_data')
SERVICE_UID = int(E.get('SERVICE_UID', '10001'))
SERVICE_GID = int(E.get('SERVICE_GID', '10001'))
CONTROL = tuple(E.get('CONTROL_PATH', '.dsh/host-services').split('/'))
REQUEST_MAX_BYTES = int(E.get('REQUEST_MAX_BYTES', '128'))
REQUEST_SETTLE_S = float(E.get('REQUEST_SETTLE_S', '1'))
EVENT_URL = E.get('EVENT_URL', 'http://127.0.0.1:3081/hooks/events')
EVENT_TOKEN_FILE = E.get('EVENT_TOKEN_FILE', '/srv/dsh-event/host-events.env')
EVENT_TOKEN_NAME = E.get('EVENT_TOKEN_NAME', 'EVENT_INGEST_TOKEN_HOST')
IMAGE_PREFIX = E.get('IMAGE_PREFIX', 'host-services/')
BUILD_MEMORY = E.get('BUILD_MEMORY', '2g')
BUILD_TIMEOUT_S = int(E.get('BUILD_TIMEOUT_S', '1500'))
HEALTH_WAIT_S = int(E.get('HEALTH_WAIT_S', '240'))
HEALTH_POLL_S = int(E.get('HEALTH_POLL_S', '3'))
SETTLE_S = int(E.get('SETTLE_S', '30'))
KEEP_IMAGES = int(E.get('KEEP_IMAGES', '3'))
UNHEALTHY_AFTER_S = int(E.get('UNHEALTHY_AFTER_S', '120'))
LOOP_RESTARTS = int(E.get('LOOP_RESTARTS', '3'))
LOOP_WINDOW_S = int(E.get('LOOP_WINDOW_S', '900'))
LOG_RECOVER_S = int(E.get('LOG_RECOVER_S', '21600'))
LOG_LINES = int(E.get('LOG_LINES', '300'))
LOG_CAUSES_PER_TICK = int(E.get('LOG_CAUSES_PER_TICK', '5'))
REQUEST_WAIT_S = int(E.get('REQUEST_WAIT_S', str(BUILD_TIMEOUT_S + 2 * (HEALTH_WAIT_S + SETTLE_S) + 300)))
KIND_FINDING = 'host.services.finding'
KIND_INFO = 'host.services.info'
KIND_WARN = 'host.services.warn'
SUCCESS = {'status', 'restarted', 'deployed', 'already-running'}

NAME = r'[a-z][a-z0-9-]{0,39}'
SHA = r'[0-9a-f]{40}'
REQUEST = re.compile(r'(?P<verb>status|restart) (?P<service>%s)|(?P<dverb>deploy) (?P<dservice>%s) (?P<sha>%s)' % (NAME, NAME, SHA))


def log(*parts):
    print('host-services:', *parts, flush=True)


class Refused(Exception):
    """A request, file or setting that is refused; its text says why and holds no secret."""


# ---- allow-list -------------------------------------------------------------------------------------------------------

def parse_allow_list(text):
    """`<service> <git url> <deploy branch or -> <health url>` per line; `#` starts a comment. Returns {name: dict}."""
    services = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.split('#', 1)[0].strip()
        if not line:
            continue
        fields = line.split()
        if len(fields) != 4:
            raise Refused('allow-list line %d: want 4 fields, got %d' % (number, len(fields)))
        name, repo, branch, health = fields
        if not re.fullmatch(NAME, name):
            raise Refused('allow-list line %d: bad service name %r' % (number, name))
        if not re.fullmatch(r'git@github\.com:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.git', repo):
            raise Refused('allow-list line %d: the repository must be git@github.com:<owner>/<repo>.git' % number)
        if branch != '-' and not re.fullmatch(r'[A-Za-z0-9._/-]{1,100}', branch):
            raise Refused('allow-list line %d: bad branch %r' % (number, branch))
        if not re.fullmatch(r'http://127\.0\.0\.1:[0-9]{1,5}/[A-Za-z0-9._/-]*', health):
            raise Refused('allow-list line %d: the health URL must be http://127.0.0.1:<port>/<path>' % number)
        if name in services:
            raise Refused('allow-list line %d: %s is listed twice' % (number, name))
        services[name] = {'name': name, 'repo': repo, 'branch': None if branch == '-' else branch, 'health': health,
                          'tag_var': name.upper().replace('-', '_') + '_TAG'}
    return services


def allow_list():
    with open(ALLOW_LIST, encoding='utf-8') as handle:
        return parse_allow_list(handle.read())


def parse_request(text, services):
    """The request's (verb, service, sha or None), or Refused with the reason."""
    if text.endswith('\n'):
        text = text[:-1]
    match = REQUEST.fullmatch(text)
    if not match:
        raise Refused('the request is not one of: status <service> | restart <service> | deploy <service> <full 40-hex SHA>')
    verb = match.group('verb') or match.group('dverb')
    service = match.group('service') or match.group('dservice')
    if service not in services:
        raise Refused('%s is not on the allow-list (%s)' % (service, ', '.join(sorted(services)) or 'empty'))
    return verb, service, match.group('sha')


# ---- the DSH volume, walked without following links -------------------------------------------------------------------

DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def open_dir(names, create=False):
    """A descriptor of VOLUME_DIR/<names...>, each component a real directory of SERVICE_UID; None when one is missing."""
    fd = os.open(VOLUME_DIR, os.O_RDONLY | os.O_DIRECTORY)
    for name in names:
        try:
            try:
                child = os.open(name, DIRECTORY, dir_fd=fd)
            except FileNotFoundError:
                if not create:
                    return None
                os.mkdir(name, 0o755, dir_fd=fd)
                child = os.open(name, DIRECTORY, dir_fd=fd)
                os.fchown(child, SERVICE_UID, SERVICE_GID)
            except OSError as error:
                raise Refused('%s is a link or not a directory (%s)' % (name, error.strerror))
        finally:
            os.close(fd)
        fd = child
        if os.fstat(fd).st_uid != SERVICE_UID:
            os.close(fd)
            raise Refused('%s does not belong to uid %d' % (name, SERVICE_UID))
    return fd


def read_small(directory, name, limit):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except FileNotFoundError:
        return None
    except OSError as error:
        raise Refused('%s is a link or cannot be opened (%s)' % (name, error.strerror))
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise Refused('%s is not a regular file' % name)
        if info.st_uid != SERVICE_UID:
            raise Refused('%s does not belong to uid %d' % (name, SERVICE_UID))
        if info.st_nlink != 1:
            raise Refused('%s has %d links' % (name, info.st_nlink))
        data = os.read(fd, limit + 1)
        if len(data) > limit:
            raise Refused('%s holds more than %d bytes' % (name, limit))
        return data
    finally:
        os.close(fd)


def write_file(names, name, text):
    """Replace VOLUME_DIR/<names>/<name> by rename, owned by the service user and readable by it."""
    directory = open_dir(names, create=True)
    staged = name + '.new'
    try:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(staged, dir_fd=directory)
        fd = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644, dir_fd=directory)
        try:
            os.fchown(fd, SERVICE_UID, SERVICE_GID)
            os.write(fd, text.encode('utf-8', 'replace'))
            os.fsync(fd)
        finally:
            os.close(fd)
        os.rename(staged, name, src_dir_fd=directory, dst_dir_fd=directory)
    finally:
        os.close(directory)


def take_request():
    """`None` when there is no request; the request's bytes otherwise. The request is gone afterwards. Refused or Stuck."""
    try:
        directory = open_dir(CONTROL)
    except Refused as refused:
        # The path unit follows links, so a request behind this directory would start the unit again and again.
        parent = open_dir(CONTROL[:-1])
        if parent is None:
            raise
        try:
            os.rename(CONTROL[-1], '%s.rejected-%d' % (CONTROL[-1], os.getpid()), src_dir_fd=parent, dst_dir_fd=parent)
        finally:
            os.close(parent)
        raise Refused('%s; it was moved aside' % refused)
    if directory is None:
        return None
    try:
        try:
            info = os.stat('request', dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            return None
        if stat.S_ISDIR(info.st_mode):
            os.rename('request', 'request.rejected-%d' % os.getpid(), src_dir_fd=directory, dst_dir_fd=directory)
            raise Refused('the request is a directory')
        if not stat.S_ISREG(info.st_mode):
            os.unlink('request', dir_fd=directory)
            raise Refused('the request is a link, a pipe or a device, not a regular file')
        # Renamed first, so a request written meanwhile stays for the next run and this one is served once.
        os.rename('request', 'request.taken', src_dir_fd=directory, dst_dir_fd=directory)
        try:
            data = read_small(directory, 'request.taken', REQUEST_MAX_BYTES)
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink('request.taken', dir_fd=directory)
        if data is None:
            raise Refused('the request vanished while being taken')
        return data
    finally:
        os.close(directory)


# ---- secrets and redaction --------------------------------------------------------------------------------------------

def env_values(path):
    """The values of a KEY=value file, for redaction only; never printed."""
    values = []
    with contextlib.suppress(FileNotFoundError):
        with open(path, encoding='utf-8') as handle:
            for line in handle:
                line = line.strip()
                if line and not line.startswith('#') and '=' in line:
                    value = line.split('=', 1)[1].strip().strip('"\'')
                    if len(value) >= 6:
                        values.append(value)
    return values


GENERIC_SECRETS = [
    (re.compile(r'(?i)([?&;](?:key|token|apikey|api_key|access_token|client_secret|secret|password|sig)=)[^&\s"\'<>]+'), r'\1[REDACTED]'),
    (re.compile(r'(?i)(bearer\s+)[A-Za-z0-9._~+/=-]{8,}'), r'\1[REDACTED]'),
    (re.compile(r'(?i)("(?:apikey|api_key|token|secret|password|client_secret|authorization)"\s*:\s*")[^"]+'), r'\1[REDACTED]'),
]


def redactor(service):
    values = sorted(env_values('%s/%s.env' % (CONF_DIR, service)), key=len, reverse=True)

    def redact(text):
        for value in values:
            text = text.replace(value, '[REDACTED]')
        for pattern, replacement in GENERIC_SECRETS:
            text = pattern.sub(replacement, text)
        return text
    return redact


def event_token():
    with open(EVENT_TOKEN_FILE, encoding='utf-8') as handle:
        for line in handle:
            if line.startswith(EVENT_TOKEN_NAME + '='):
                return line.split('=', 1)[1].strip().strip('"\'')
    raise Refused('%s holds no %s' % (EVENT_TOKEN_FILE, EVENT_TOKEN_NAME))


def post_event(kind, key, subject, title, text):
    """Post one event to DSH; True when the bus took it (or already had that key)."""
    body = json.dumps({'kind': kind, 'key': key[:200], 'subject': subject[:200], 'title': title[:300],
                       'text': text[:8000]}).encode()
    try:
        request = urllib.request.Request(EVENT_URL, data=body, method='POST', headers={
            'Content-Type': 'application/json', 'Authorization': 'Bearer ' + event_token()})
        with urllib.request.urlopen(request, timeout=15) as response:
            log('posted', kind, key, 'HTTP', response.status)
            return True
    except Exception as error:  # noqa: BLE001 - every failure leaves the event in the outbox for the next tick
        log('could not post', kind, key + ':', type(error).__name__, str(getattr(error, 'code', '')) or '')
        return False


# ---- docker and compose -----------------------------------------------------------------------------------------------

def run(argv, timeout=60, **kwargs):
    return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, **kwargs)


def compose(*args, timeout=300):
    return run(['docker', 'compose', '-p', COMPOSE_PROJECT, *args], timeout=timeout, cwd=COMPOSE_DIR)


def container_of(service):
    """The newest container of a compose service, in any state, or None."""
    out = run(['docker', 'ps', '-a', '-q', '--filter', 'label=com.docker.compose.project=' + COMPOSE_PROJECT,
               '--filter', 'label=com.docker.compose.service=' + service,
               '--filter', 'label=com.docker.compose.oneoff=False']).stdout.split()
    return out[0] if out else None


def inspect(container):
    """id, status, health, restarts, started, exit code, OOM flag and image revision of a container; None when gone."""
    if not container:
        return None
    result = run(['docker', 'inspect', container])
    if result.returncode != 0:
        return None
    data = json.loads(result.stdout)[0]
    state = data['State']
    return {'id': data['Id'][:12], 'status': state['Status'], 'health': (state.get('Health') or {}).get('Status', 'none'),
            'restarts': data.get('RestartCount', 0), 'started': state.get('StartedAt', ''), 'exit': state.get('ExitCode'),
            'oom': bool(state.get('OOMKilled')), 'revision': (data['Config'].get('Labels') or {}).get(
                'org.opencontainers.image.revision', ''), 'image': data['Config'].get('Image', '')}


def http_ok(url):
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.status == 200
    except Exception:  # noqa: BLE001 - any failure means not healthy
        return False


def env_tags():
    try:
        with open(COMPOSE_DIR + '/.env', encoding='utf-8') as handle:
            lines = handle.read().splitlines()
    except FileNotFoundError:
        lines = []
    return lines


def tag_of(spec):
    value = ''
    for line in env_tags():
        if line.startswith(spec['tag_var'] + '='):
            value = line.split('=', 1)[1].strip().strip('"')
    return value


def set_tag(spec, value):
    """Set <SERVICE>_TAG in the compose project's .env by atomic rename, keeping every other line."""
    path = COMPOSE_DIR + '/.env'
    out = [line for line in env_tags() if not line.startswith(spec['tag_var'] + '=')]
    if value:
        out.append('%s=%s' % (spec['tag_var'], value))
    staged = path + '.host-services.new'
    with open(staged, 'w', encoding='utf-8') as handle:
        handle.write(''.join(line + '\n' for line in out))
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(staged, 0o644)
    os.rename(staged, path)
    log('%s=%s in %s' % (spec['tag_var'], value or '(unset)', path))


def image(spec, sha):
    return '%s%s:%s' % (IMAGE_PREFIX, spec['name'], sha)


# ---- git --------------------------------------------------------------------------------------------------------------

def git(spec, *args, timeout=120):
    env = dict(os.environ, GIT_SSH_COMMAND=(
        'ssh -i %s/keys/%s -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes '
        '-o UserKnownHostsFile=%s/known_hosts' % (CONF_DIR, spec['name'], CONF_DIR)), GIT_TERMINAL_PROMPT='0')
    return run(['git', '--git-dir', '%s/src/%s.git' % (STATE_DIR, spec['name']), *args], timeout=timeout, env=env)


def fetch(spec):
    """Mirror the service's repository into the state directory; raises Refused when GitHub cannot be read."""
    path = '%s/src/%s.git' % (STATE_DIR, spec['name'])
    if not os.path.isdir(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        run(['git', 'init', '-q', '--bare', path]).check_returncode()
        git(spec, 'remote', 'add', 'origin', spec['repo']).check_returncode()
    result = git(spec, 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*')
    if result.returncode != 0:
        raise Refused('git fetch of %s failed: %s' % (spec['repo'], result.stderr.strip()[-300:]))


def build(spec, sha):
    """Build the image of a commit unless it exists; returns (ok, last lines of the build log)."""
    name = image(spec, sha)
    if run(['docker', 'image', 'inspect', name]).returncode == 0:
        return True, 'image exists'
    log_path = '%s/build-%s.log' % (STATE_DIR, spec['name'])
    started = time.time()
    with open(log_path, 'w', encoding='utf-8') as out:
        archive = subprocess.Popen(['git', '--git-dir', '%s/src/%s.git' % (STATE_DIR, spec['name']), 'archive',
                                    '--format=tar', sha], stdout=subprocess.PIPE)
        try:
            code = subprocess.run(['docker', 'build', '--memory', BUILD_MEMORY, '--memory-swap', BUILD_MEMORY,
                                   '--build-arg', 'REVISION=' + sha, '-t', name, '-'], stdin=archive.stdout,
                                  stdout=out, stderr=subprocess.STDOUT, timeout=BUILD_TIMEOUT_S).returncode
        except subprocess.TimeoutExpired:
            code = 'timeout'
        finally:
            archive.stdout.close()
            archive.wait()
    with open(log_path, encoding='utf-8', errors='replace') as handle:
        tail = handle.read().splitlines()[-15:]
    log('build of %s: %s in %ds' % (name, code, time.time() - started))
    return code == 0 and archive.returncode == 0, '\n'.join(tail)


def prune_images(spec, keep):
    """Remove this service's images beyond the KEEP_IMAGES newest, never one in `keep`."""
    out = run(['docker', 'images', '--format', '{{.Tag}} {{.CreatedAt}}', IMAGE_PREFIX + spec['name']]).stdout
    tags = [line.split(' ', 1)[0] for line in sorted(out.splitlines(), key=lambda l: l.split(' ', 1)[1], reverse=True)]
    for tag in tags[KEEP_IMAGES:]:
        if tag not in keep:
            run(['docker', 'image', 'rm', image(spec, tag)])
            log('removed image', image(spec, tag))


# ---- health -----------------------------------------------------------------------------------------------------------

def healthy_now(spec, expected):
    info = inspect(container_of(spec['name']))
    if info is None:
        return None, 'no container'
    if info['status'] != 'running' or info['health'] not in ('healthy', 'none'):
        return None, 'container %s, health %s, %d restarts, last exit %s%s' % (
            info['status'], info['health'], info['restarts'], info['exit'], ', OOM-killed' if info['oom'] else '')
    if expected and info['revision'] != expected:
        return None, 'runs %s, not %s' % (info['revision'][:12] or 'no revision', expected[:12])
    if not http_ok(spec['health']):
        return None, '%s does not answer 200' % spec['health']
    return '%s@%s' % (info['id'], info['started']), ''


def wait_healthy(spec, expected):
    """True when the service is healthy within HEALTH_WAIT_S and the same container stays healthy for SETTLE_S."""
    deadline = time.time() + HEALTH_WAIT_S
    why = 'not checked'
    while time.time() < deadline:
        snapshot, why = healthy_now(spec, expected)
        if snapshot:
            time.sleep(SETTLE_S)
            again, why = healthy_now(spec, expected)
            if again == snapshot:
                return True, ''
            why = why or 'restarted within %ds' % SETTLE_S
        time.sleep(HEALTH_POLL_S)
    return False, why


# ---- status and logs for the agent ------------------------------------------------------------------------------------

def refresh_files(spec, redact=None):
    """Write <service>/status and <service>/log into the DSH volume."""
    redact = redact or redactor(spec['name'])
    container = container_of(spec['name'])
    info = inspect(container)
    lines = ['time=%s' % time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'service=%s' % spec['name'],
             'repository=%s' % spec['repo'], 'deploy_branch=%s' % (spec['branch'] or '-'),
             'configured_sha=%s' % (tag_of(spec) or '-'), 'health_url=%s' % spec['health']]
    if info:
        lines += ['%s=%s' % (key, info[key]) for key in ('id', 'status', 'health', 'restarts', 'started', 'exit', 'oom', 'revision')]
        stats = run(['docker', 'stats', '--no-stream', '--format', '{{.MemUsage}} cpu {{.CPUPerc}}', container]).stdout.strip()
        lines.append('memory=%s' % stats)
    else:
        lines.append('status=absent')
    lines.append('health_answer=%s' % ('200' if http_ok(spec['health']) else 'no 200'))
    state = load_state()
    failed = state.get('failed', {}).get(spec['name'])
    if failed:
        lines.append('last_failed_deploy=%s' % failed)
    write_file(CONTROL + (spec['name'],), 'status', '\n'.join(lines) + '\n')
    text = ''
    if container:
        result = run(['docker', 'logs', '--timestamps', '--tail', str(LOG_LINES), container], timeout=30)
        text = redact(result.stdout + result.stderr)
    write_file(CONTROL + (spec['name'],), 'log', text)
    return lines


# ---- state ------------------------------------------------------------------------------------------------------------

def load_state():
    try:
        with open(STATE_DIR + '/state.json', encoding='utf-8') as handle:
            return json.load(handle)
    except FileNotFoundError:
        return {}


def save_state(state):
    staged = STATE_DIR + '/state.json.new'
    with open(staged, 'w', encoding='utf-8') as handle:
        json.dump(state, handle, indent=1, sort_keys=True)
    os.rename(staged, STATE_DIR + '/state.json')


@contextlib.contextmanager
def locked(block=True):
    os.makedirs(STATE_DIR, exist_ok=True)
    with open(STATE_DIR + '/lock', 'w') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if block else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        yield True


# ---- verbs ------------------------------------------------------------------------------------------------------------

def short(sha):
    return (sha or '-')[:12]


def do_restart(spec):
    result = compose('restart', spec['name'])
    if result.returncode != 0:
        return 'failed', '%s 重启失败：%s' % (spec['name'], result.stderr.strip()[-200:])
    ok, why = wait_healthy(spec, None)
    if ok:
        return 'restarted', '%s 已重启，健康检查通过。' % spec['name']
    return 'restart-unhealthy', '%s 重启后 %d 秒内没有恢复健康（%s）；日志见 .dsh/host-services/%s/log。' % (
        spec['name'], HEALTH_WAIT_S, why, spec['name'])


def do_deploy(spec, sha, origin):
    name = spec['name']
    try:
        fetch(spec)
    except Refused as refused:
        return 'failed', '%s 部署 %s 没做：%s；线上版本没动。' % (name, short(sha), refused)
    if git(spec, 'cat-file', '-e', sha + '^{commit}').returncode != 0:
        return 'unknown-commit', '%s 部署 %s 没做：仓库 %s 里没有这个提交（先推上去）；线上版本没动。' % (name, short(sha), spec['repo'])
    info = inspect(container_of(name))
    previous = tag_of(spec)
    if info and info['revision'] == sha and previous == sha and healthy_now(spec, sha)[0]:
        return 'already-running', '%s 已经是 %s，这次部署什么也没做。' % (name, short(sha))
    ok, tail = build(spec, sha)
    if not ok:
        return 'build-failed', '%s 部署 %s 失败：镜像构建失败，线上版本没动。构建日志最后几行：\n%s' % (name, short(sha), tail)
    set_tag(spec, sha)
    result = compose('up', '-d', '--no-deps', name)
    ok, why = (False, 'docker compose up failed: ' + result.stderr.strip()[-200:]) if result.returncode != 0 else wait_healthy(spec, sha)
    if ok:
        prune_images(spec, {sha, previous})
        return 'deployed', '%s 已部署到 %s（%s），健康检查通过。' % (name, short(sha), origin)
    log('rolling back %s: %s' % (name, why))
    set_tag(spec, previous)
    if not previous:
        compose('stop', name)
        return 'failed', '%s 部署 %s 失败（%s），而且之前没有可回滚的版本，服务已停。' % (name, short(sha), why)
    compose('up', '-d', '--no-deps', name)
    back, why_back = wait_healthy(spec, previous)
    if back:
        return 'rolled-back', '%s 部署 %s 失败：%d 秒内没有健康并保持 %d 秒（%s），已自动回滚到 %s，运行正常。' % (
            name, short(sha), HEALTH_WAIT_S, SETTLE_S, why, short(previous))
    return 'rollback-failed', '%s 部署 %s 失败（%s），回滚到 %s 后也没恢复健康（%s）。' % (
        name, short(sha), why, short(previous), why_back)


def report(spec_name, request, verb, sha, outcome, message, redact):
    message = redact(message)
    lines = ['time=%s' % time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'request=%s' % request,
             'service=%s' % (spec_name or '-'), 'verb=%s' % (verb or '-'), 'sha=%s' % (sha or '-'), 'outcome=%s' % outcome]
    lines += ['message=' + line for line in message.splitlines()]
    try:
        write_file(CONTROL, 'result', '\n'.join(lines) + '\n')
    except (OSError, Refused) as error:
        log('could not write the result file:', error)
    log('%s %s: %s' % (request, outcome, message.splitlines()[0] if message else ''))
    if verb == 'status':
        return
    if outcome in SUCCESS:
        kind = KIND_INFO
    elif outcome in ('rejected',):
        kind = KIND_WARN
    else:
        kind = KIND_FINDING
    post_event(kind, 'host-services-%s-%s-%d' % (spec_name or 'request', outcome, time.time()), spec_name or 'host-services',
               '[%s] %s' % (outcome, message.splitlines()[0] if message else ''), message)


def serve():
    time.sleep(REQUEST_SETTLE_S)
    with locked() as _:
        try:
            data = take_request()
        except Refused as refused:
            report(None, '-', None, None, 'rejected', '服务操作请求被拒绝：%s；什么也没做。' % refused, lambda t: t)
            return 0
        if data is None:
            log('no request')
            return 0
        try:
            text = data.decode('ascii')
            verb, name, sha = parse_request(text, allow_list())
        except (UnicodeDecodeError, Refused) as error:
            report(None, '-', None, None, 'rejected', '服务操作请求被拒绝：%s；什么也没做。' % (
                'the request is not ASCII' if isinstance(error, UnicodeDecodeError) else error), lambda t: t)
            return 0
        spec = allow_list()[name]
        redact = redactor(name)
        request = text.strip()
        log('request:', request)
        if verb == 'status':
            outcome, message = 'status', '\n'.join(refresh_files(spec, redact))
        elif verb == 'restart':
            outcome, message = do_restart(spec)
        else:
            outcome, message = do_deploy(spec, sha, '请求')
            state = load_state()
            failures = state.setdefault('failed', {})
            if outcome in ('build-failed', 'rolled-back', 'rollback-failed', 'failed'):
                failures[name] = sha
            elif outcome in SUCCESS:
                failures.pop(name, None)
            save_state(state)
        if verb != 'status':
            refresh_files(spec, redact)
        report(name, request, verb, sha, outcome, message, redact)
    return 0


# ---- tick: deploy the branch, watch, refresh --------------------------------------------------------------------------

def poll(spec, state):
    """Deploy the newest commit of the deploy branch when it is new and has not failed before."""
    if not spec['branch']:
        return
    try:
        fetch(spec)
    except Refused as refused:
        log(str(refused))
        return
    head = git(spec, 'rev-parse', '--verify', '-q', 'refs/heads/%s^{commit}' % spec['branch']).stdout.strip()
    if not re.fullmatch(SHA, head) or head == tag_of(spec) or head == state.get('failed', {}).get(spec['name']):
        return
    log('%s: %s is new on %s' % (spec['name'], head, spec['branch']))
    outcome, message = do_deploy(spec, head, '%s 分支的新提交' % spec['branch'])
    failures = state.setdefault('failed', {})
    if outcome in ('build-failed', 'rolled-back', 'rollback-failed', 'failed', 'unknown-commit'):
        failures[spec['name']] = head
    elif outcome in SUCCESS:
        failures.pop(spec['name'], None)
    report(spec['name'], 'push %s' % spec['branch'], 'deploy', head, outcome, message, redactor(spec['name']))


LEVELS = {'warn': 'warn', 'warning': 'warn', 'error': 'error', 'fatal': 'error', 'critical': 'error'}
PLAIN_ERROR = re.compile(r'(?i)(\w*error\b|\w*exception\b|\bfatal\b|\buncaught\b|\bunhandled\b|\btraceback\b|\bERR_[A-Z_]+)')


def causes(text, ignore):
    """(cause key, level, label, sample line) for each warn or error line of `docker logs --timestamps` output."""
    out = []
    for raw in text.splitlines():
        stamp, _, line = raw.partition(' ')
        line = line.strip()
        if not line:
            continue
        level = label = None
        if line.startswith('{'):
            try:
                record = json.loads(line)
            except ValueError:
                record = None
            if isinstance(record, dict):
                level = LEVELS.get(str(record.get('level', '')).lower())
                if level:
                    label = str(record.get('msg') or record.get('message') or '')[:160]
                    src = record.get('src') or record.get('source') or record.get('component')
                    if src:
                        label += ' (src=%s)' % str(src)[:60]
                else:
                    continue
        if level is None:
            if not PLAIN_ERROR.search(line):
                continue
            level, label = 'error', re.sub(r'\d+', '#', line)[:160]
        if any(pattern.search('%s %s' % (level, label)) for pattern in ignore):
            continue
        key = hashlib.sha256(('%s|%s' % (level, label)).encode()).hexdigest()[:16]
        out.append((key, level, label, line[:600], stamp))
    return out


def ignore_patterns(name):
    patterns = []
    with contextlib.suppress(FileNotFoundError):
        with open('%s/ignore/%s' % (CONF_DIR, name), encoding='utf-8') as handle:
            for line in handle:
                line = line.strip()
                if line and not line.startswith('#'):
                    patterns.append(re.compile(line))
    return patterns


def finding(state, service, problem, title, text, recovered=False):
    """Queue one finding; the outbox is sent at the end of the tick and kept until the bus takes it."""
    opened = state.setdefault('opened', {})
    slot = '%s/%s' % (service, problem)
    if recovered:
        key = '%s-recovered' % opened.pop(slot, 'host-services-%s-%s-%d' % (service, problem, time.time()))
    else:
        key = 'host-services-%s-%s-%d' % (service, problem, time.time())
        opened[slot] = key
    state.setdefault('outbox', []).append({'kind': KIND_FINDING, 'key': key, 'subject': service,
                                           'title': title, 'text': text})


def watch(spec, state, now):
    name = spec['name']
    redact = redactor(name)
    svc = state.setdefault('services', {}).setdefault(name, {})
    info = inspect(container_of(name))
    # Unhealthy: not running, or not healthy, for UNHEALTHY_AFTER_S.
    bad = None
    if info is None:
        bad = '没有容器'
    elif info['status'] != 'running':
        bad = '容器 %s（退出码 %s%s）' % (info['status'], info['exit'], '，内存超限被杀' if info['oom'] else '')
    elif info['health'] not in ('healthy', 'none'):
        bad = '健康检查 %s' % info['health']
    if bad:
        svc.setdefault('bad_since', now)
        if now - svc['bad_since'] >= UNHEALTHY_AFTER_S and not svc.get('unhealthy_open'):
            svc['unhealthy_open'] = True
            finding(state, name, 'unhealthy', '[服务不健康] %s：%s，已持续 %d 秒' % (name, bad, now - svc['bad_since']),
                    '%s 在 server 的 host-services 项目里：%s，已持续 %d 秒。状态和最近日志在 .dsh/host-services/%s/status 与 /log；'
                    '操作走 .dsh/host-services/request（status|restart|deploy）。' % (name, bad, now - svc['bad_since'], name))
    else:
        svc.pop('bad_since', None)
        if svc.pop('unhealthy_open', False):
            finding(state, name, 'unhealthy', '[已恢复] %s 恢复健康' % name, '%s 又在运行且健康检查通过。' % name, recovered=True)
    # Restart loop: LOOP_RESTARTS restarts of the same container within LOOP_WINDOW_S.
    if info:
        if svc.get('container') == info['id'] and info['restarts'] > svc.get('restarts', 0):
            svc.setdefault('restart_times', []).extend([now] * (info['restarts'] - svc.get('restarts', 0)))
        svc['container'], svc['restarts'] = info['id'], info['restarts']
    times = [t for t in svc.get('restart_times', []) if now - t < LOOP_WINDOW_S]
    svc['restart_times'] = times
    if len(times) >= LOOP_RESTARTS and not svc.get('loop_open'):
        svc['loop_open'] = True
        finding(state, name, 'restart-loop', '[反复重启] %s：%d 分钟内重启 %d 次' % (name, LOOP_WINDOW_S // 60, len(times)),
                '%s 在 %d 分钟内被 docker 重启了 %d 次（最近退出码 %s%s）。最近日志在 .dsh/host-services/%s/log。' % (
                    name, LOOP_WINDOW_S // 60, len(times), info and info['exit'], '，内存超限被杀' if info and info['oom'] else '', name))
    elif not times and svc.get('loop_open') and not bad:
        svc.pop('loop_open')
        finding(state, name, 'restart-loop', '[已恢复] %s 不再反复重启' % name,
                '%s 已 %d 分钟没有重启，健康检查通过。' % (name, LOOP_WINDOW_S // 60), recovered=True)
    # Log causes: each new warn/error cause once, and once when it has not recurred for LOG_RECOVER_S.
    container = info and container_of(name)
    open_causes = svc.setdefault('causes', {})
    if container:
        since = svc.get('log_since') or (now - 120)
        result = run(['docker', 'logs', '--timestamps', '--since', str(int(since)), container], timeout=60)
        found = causes(result.stdout + result.stderr, ignore_patterns(name))
        new = 0
        for key, level, label, sample, _ in found:
            entry = open_causes.get(key)
            if entry:
                entry['last'] = now
                entry['count'] += 1
                continue
            open_causes[key] = {'first': now, 'last': now, 'count': 1, 'label': redact(label), 'level': level}
            new += 1
            if new <= LOG_CAUSES_PER_TICK:
                finding(state, name, 'log-' + key, redact('[新问题] %s %s: %s' % (name, level, label)),
                        redact('%s 的日志出现新的 %s：%s\n例：%s\n最近日志：.dsh/host-services/%s/log' % (name, level, label, sample, name)))
        if new > LOG_CAUSES_PER_TICK:
            finding(state, name, 'log-burst-%d' % now, '[新问题] %s 一分钟内出现 %d 种新的告警/错误' % (name, new),
                    '另有 %d 种没有逐条上报，见 .dsh/host-services/%s/log。' % (new - LOG_CAUSES_PER_TICK, name))
            state['opened'].pop('%s/log-burst-%d' % (name, now), None)
        svc['log_since'] = now - 1
    for key, entry in list(open_causes.items()):
        if now - entry['last'] >= LOG_RECOVER_S:
            del open_causes[key]
            finding(state, name, 'log-' + key, '[已恢复] %s %s: %s' % (name, entry['level'], entry['label']),
                    '%d 小时没有再出现（共 %d 次）。' % (LOG_RECOVER_S // 3600, entry['count']), recovered=True)


def tick():
    with locked(block=False) as got:
        if not got:
            log('a request is being served; skipping this tick')
            return 0
        services = allow_list()
        state = load_state()
        now = int(time.time())
        for spec in services.values():
            try:
                poll(spec, state)
            except Exception as error:  # noqa: BLE001 - one service's failure must not stop the others' watch
                log('poll of %s failed: %s: %s' % (spec['name'], type(error).__name__, error))
            save_state(state)
        for spec in services.values():
            try:
                watch(spec, state, now)
                refresh_files(spec)
            except Exception as error:  # noqa: BLE001
                log('watch of %s failed: %s: %s' % (spec['name'], type(error).__name__, error))
        outbox = state.get('outbox', [])[-100:]
        state['outbox'] = [event for event in outbox if not post_event(**event)]
        save_state(state)
    return 0


# ---- operator ---------------------------------------------------------------------------------------------------------

def read_result():
    directory = open_dir(CONTROL)
    if directory is None:
        return ''
    try:
        data = read_small(directory, 'result', 1 << 20)
    finally:
        os.close(directory)
    return '' if data is None else data.decode('utf-8', 'replace')


def request(args):
    text = ' '.join(args)
    parse_request(text, allow_list())
    before = read_result()
    write_file(CONTROL, 'request', text + '\n')
    log('requested %r; waiting up to %ds (journalctl -u host-services-control -f)' % (text, REQUEST_WAIT_S))
    deadline = time.time() + REQUEST_WAIT_S
    while time.time() < deadline:
        time.sleep(2)
        result = read_result()
        if result != before and ('request=%s\n' % text) in result:
            sys.stdout.write(result)
            outcome = re.search(r'^outcome=(.*)$', result, re.M)
            return 0 if outcome and outcome.group(1) in SUCCESS else 1
    log('no result after %ds; is host-services-control.path active?' % REQUEST_WAIT_S)
    return 1


def check():
    """Offline checks; exit 1 on the first wrong answer."""
    services = parse_allow_list('# comment\nglobal-awareness git@github.com:o/r.git main http://127.0.0.1:8790/health\n'
                                'other git@github.com:o/s.git - http://127.0.0.1:9/h # tail\n')
    assert services['global-awareness']['tag_var'] == 'GLOBAL_AWARENESS_TAG'
    assert services['other']['branch'] is None
    sha = 'a' * 40
    assert parse_request('restart global-awareness\n', services) == ('restart', 'global-awareness', None)
    assert parse_request('deploy other %s' % sha, services) == ('deploy', 'other', sha)
    assert parse_request('status other', services) == ('status', 'other', None)
    for bad in ('restart', 'restart nope', 'deploy other main', 'deploy other %s' % sha[:39], 'restart other\n\n',
                'restart other; rm -rf /', ' restart other', 'RESTART other', 'deploy other %s extra' % sha,
                'stop other', 'restart ../other'):
        try:
            parse_request(bad, services)
        except Refused:
            continue
        raise AssertionError('accepted %r' % bad)
    for line in ('x git@github.com:o/r.git main http://example.com/health', 'x https://github.com/o/r main http://127.0.0.1:1/',
                 'X git@github.com:o/r.git main http://127.0.0.1:1/', 'x git@github.com:o/r.git'):
        try:
            parse_allow_list(line)
        except Refused:
            continue
        raise AssertionError('allow-list accepted %r' % line)
    redact = redactor('none')
    assert redact('GET /x?apikey=abc123def&y=1') == 'GET /x?apikey=[REDACTED]&y=1'
    assert redact('Authorization: Bearer abcdefgh12345') == 'Authorization: Bearer [REDACTED]'
    found = causes('t1 {"level":"warn","msg":"upstream http error","src":"usgs","status":503}\n'
                   't2 {"level":"info","msg":"request"}\nt3 TypeError: x is not a function at line 12\n'
                   't4 {"level":"error","msg":"boom"}\n', [re.compile(r'^warn upstream http error')])
    assert [entry[1:3] for entry in found] == [('error', 'TypeError: x is not a function at line #'), ('error', 'boom')], found
    print('host-services.py check: ok')
    return 0


def main(argv):
    command = argv[1] if len(argv) > 1 else ''
    if command == 'serve':
        return serve()
    if command == 'tick':
        return tick()
    if command == 'request' and len(argv) >= 4:
        return request(argv[2:])
    if command == 'check':
        return check()
    print('usage: host-services.py serve | tick | request <status|restart|deploy> <service> [sha] | check', file=sys.stderr)
    return 64


if __name__ == '__main__':
    sys.exit(main(sys.argv))
