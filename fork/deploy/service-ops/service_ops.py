#!/usr/bin/env python3
"""service-ops: four fixed verbs on the mini's allow-listed AMS services, for DSH in its container.

DSH runs on another host and has no shell on the mini. This unit is the whole surface it gets here:

  GET  /v1/services/<name>/status         AMS state, health, running commit, uptime, recent restarts
  GET  /v1/services/<name>/logs           the service's recent log lines from the AMS log, secret-shaped values masked
  POST /v1/services/<name>/restart        `ams ctl restart`, then wait for health
  POST /v1/services/<name>/deploy/<sha>   fetch the service's repository, check out <sha>, run the deploy recipe from
                                          this unit's config, restart, wait for health, roll back to the previous
                                          commit when health fails
  GET  /healthz                           liveness for AMS, no token

Every /v1 request needs `Authorization: Bearer <SERVICE_OPS_TOKEN>`. The service name must be on the allow-list in the
config file (services.toml); a deploy sha must be 40 hex digits and an ancestor or descendant of the repository's
configured branch on its remote. Nothing else is accepted: no query string, no body, no extra path segment. The
recipe, the repository URL and the branch come only from the config file, never from the repository being deployed.
One request at a time per service (a busy service answers 409); a deploy holds every service of its repository.
Each request is logged as one JSON line with its verdict; each restart and deploy posts one event to DSH's
/hooks/events and answers with the same result.

  env: SERVICE_OPS_TOKEN (required), SERVICE_OPS_CONFIG (path of services.toml), EVENT_INGEST_URL,
       EVENT_INGEST_TOKEN (the `host` source token; unset = no events), SERVICE_OPS_PORT (default 18091)
"""

from __future__ import annotations

import hmac
import ipaddress
import json
import os
import re
import socket
import struct
import subprocess
import sys
import threading
import time
import tomllib
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# AMS and every service run as the owner on the mini (a LaunchAgent in gui/501); the [unit] defaults sit under its home.
OWNER_HOME = Path.home()
SHA_RE = re.compile(r"[0-9a-f]{40}")
NAME_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,62}")
VERBS_GET = ("status", "logs")
VERBS_POST = ("restart", "deploy")
TITLE_MAX = 300
TEXT_MAX = 8000

# Secret-shaped values: key=value / key: value pairs whose key names a credential, bearer headers, and well-known
# token prefixes. The value is replaced; the key stays so a reader still sees what was there.
_MASKS = [
    (re.compile(r"(?i)\b(authorization\s*[:=]\s*(?:bearer|basic|token)?\s*)[^\s\"',;]+"), r"\1***"),
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}"), "Bearer ***"),
    (re.compile(r"(?i)((?:[a-z0-9_.-]*(?:token|secret|passw(?:or)?d|api[_-]?key|access[_-]?key|private[_-]?key|cookie|"
                r"sessdata|bili_jct|credential|signature)[a-z0-9_.-]*)[\"']?\s*[:=]\s*[\"']?)([^\s\"',;&}]+)"), r"\1***"),
    (re.compile(r"\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}"), "***"),
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}"), "***"),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"), "***"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), "***"),
    # Long hex (a commit SHA has 40 digits and stays readable) and long mixed-case-and-digit runs (random keys).
    (re.compile(r"\b[A-Fa-f0-9]{48,}\b"), "***"),
    (re.compile(r"(?<![A-Za-z0-9_+=-])(?=[A-Za-z0-9_+=-]*[0-9])(?=[A-Za-z0-9_+=-]*[A-Z])(?=[A-Za-z0-9_+=-]*[a-z])"
                r"[A-Za-z0-9_+=-]{32,}"), "***"),
]


def mask(text: str) -> str:
    """Replace secret-shaped values in one line of text."""
    for pattern, repl in _MASKS:
        text = pattern.sub(repl, text)
    return text


def channel_connections(ip_lines: list[str], table_lines: list[str], known: set[str]) -> tuple[int, set[str]]:
    """ESTABLISHED connections to port 443 of an address the host name resolved to (or one already seen serving it), in
    /proc/net/tcp and /proc/net/tcp6 lines; IPv4-mapped IPv6 addresses count as IPv4. Returns (count, peers)."""
    ips = set()
    for line in ip_lines:
        parts = line.split()
        if parts:
            try:
                ips.add(str(ipaddress.ip_address(parts[0])))
            except ValueError:
                pass
    count, peers = 0, set()
    for line in table_lines:
        parts = line.split()
        if len(parts) < 4 or parts[0] == "sl" or parts[3] != "01" or ":" not in parts[2]:
            continue
        host, port = parts[2].rsplit(":", 1)
        try:
            if int(port, 16) != 443:
                continue
            if len(host) == 8:
                addr = socket.inet_ntoa(struct.pack("<I", int(host, 16)))
            elif len(host) == 32:
                a = ipaddress.IPv6Address(b"".join(struct.pack("<I", int(host[i:i + 8], 16)) for i in range(0, 32, 8)))
                addr = str(a.ipv4_mapped) if a.ipv4_mapped else str(a)
            else:
                continue
        except ValueError:
            continue
        if addr in ips or addr in known:
            count += 1
            peers.add(addr)
    return count, peers


def log(level: str, msg: str, **fields) -> None:
    line = json.dumps({"level": level, "msg": msg, "service": "service-ops", **fields, "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())},
                      ensure_ascii=False)
    stream = sys.stderr if level in ("warn", "error") else sys.stdout
    stream.write(line + "\n")
    stream.flush()


# --------------------------------------------------------------------------------------------------- configuration

@dataclass(frozen=True)
class Repo:
    id: str
    url: str
    branch: str
    checkout: Path
    services: tuple[str, ...]      # restarted after the recipe, in this order
    recipe: str                    # bash, run in the checkout at the requested commit; empty = the checkout is the code
    timeout_s: int
    clean: bool                    # remove untracked files (never ignored ones) after the checkout


@dataclass(frozen=True)
class Remote:
    """A container on another host that the mini reaches over SSH (kind "docker-ssh"). Every command is fixed here."""
    host: str
    ssh_key: str
    known_hosts: str
    probe: str                     # sh on the host: prints == STATE / == GW / == IPS / == TCP / == TCP6 sections
    logs: str                      # sh on the host: the container's recent log lines
    busy: str                      # sh on the host: prints BUSY while a turn of the owner is running
    restart: str                   # sh on the host: the restart itself
    snapshot_dir: Path | None      # the watcher's snapshots, newest returned by status
    peers_file: Path | None        # addresses the watcher already saw serving the channel


@dataclass(frozen=True)
class Service:
    id: str
    health: str                    # an http(s) URL that answers 2xx; "ams" (AMS's own check says healthy); "running"
    settle_s: int                  # how long a fresh process must stay up before it counts as healthy
    health_wait_s: int             # how long a restart or deploy waits for health
    repo: str | None               # None = status, logs and restart only
    remote: Remote | None = None   # set for kind "docker-ssh": not an AMS service of the mini


@dataclass(frozen=True)
class Config:
    ams: str
    ams_state_dir: str
    ams_log: Path
    home: str
    path: str
    work_dir: Path
    log_lines: int
    log_scan_bytes: int
    services: dict[str, Service]
    repos: dict[str, Repo]


def load_config(path: str) -> Config:
    raw = tomllib.loads(Path(path).read_text())
    unit = raw.get("unit", {})
    work_dir = Path(unit.get("work_dir", str(OWNER_HOME / "srv/opt/service-ops")))
    repos: dict[str, Repo] = {}
    for rid, r in raw.get("repos", {}).items():
        if not NAME_RE.fullmatch(rid):
            raise ValueError(f"repo id {rid!r} is not a plain name")
        branch = r["branch"]
        if not re.fullmatch(r"[A-Za-z0-9._/-]{1,100}", branch) or ".." in branch:
            raise ValueError(f"repo {rid}: branch {branch!r} is not a plain branch name")
        repos[rid] = Repo(rid, r["url"], branch, Path(r.get("checkout", work_dir / "src" / rid)), tuple(r["services"]),
                          r.get("recipe", "").strip(), int(r.get("timeout_s", 900)), bool(r.get("clean", True)))
    services: dict[str, Service] = {}
    for sid, s in raw.get("services", {}).items():
        if not NAME_RE.fullmatch(sid):
            raise ValueError(f"service id {sid!r} is not a plain name")
        kind = s.get("kind", "ams")
        health = s.get("health", "ams" if kind == "ams" else "channel")
        remote = None
        if kind == "docker-ssh":
            r = s["remote"]
            if s.get("repo") is not None:
                raise ValueError(f"service {sid}: a docker-ssh target has no deploy")
            remote = Remote(r["host"], r["ssh_key"], r["known_hosts"], r["probe"], r["logs"], r["busy"], r["restart"],
                            Path(r["snapshot_dir"]) if r.get("snapshot_dir") else None,
                            Path(r["peers_file"]) if r.get("peers_file") else None)
        elif kind != "ams":
            raise ValueError(f"service {sid}: kind {kind!r} is not 'ams' or 'docker-ssh'")
        elif health not in ("ams", "running") and not re.fullmatch(r"https?://\S+", health):
            raise ValueError(f"service {sid}: health {health!r} is not 'ams', 'running' or an http URL")
        services[sid] = Service(sid, health, int(s.get("settle_s", 10)), int(s.get("health_wait_s", 120)), s.get("repo"), remote)
    for sid, s in services.items():
        if s.repo is not None and (s.repo not in repos or sid not in repos[s.repo].services):
            raise ValueError(f"service {sid}: repo {s.repo!r} is not configured or does not list it")
    for rid, r in repos.items():
        for sid in r.services:
            if sid not in services or services[sid].repo != rid:
                raise ValueError(f"repo {rid}: service {sid!r} is not configured with repo = {rid!r}")
    return Config(
        ams=unit.get("ams", str(OWNER_HOME / "srv/ams/.venv/bin/ams")),
        ams_state_dir=unit.get("ams_state_dir", str(OWNER_HOME / "srv/.ams")),
        ams_log=Path(unit.get("ams_log", str(OWNER_HOME / "srv/logs/ams.err.log"))),
        home=unit.get("home", str(OWNER_HOME)),
        path=unit.get("path", "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"),
        work_dir=work_dir,
        log_lines=int(unit.get("log_lines", 200)),
        log_scan_bytes=int(unit.get("log_scan_bytes", 4 * 1024 * 1024)),
        services=services,
        repos=repos,
    )


# --------------------------------------------------------------------------------------------------- the operations

class Refused(Exception):
    """A request that is not run: carries the HTTP status and the outcome word."""

    def __init__(self, status: int, outcome: str, message: str):
        super().__init__(message)
        self.status = status
        self.outcome = outcome
        self.message = message


@dataclass
class Ops:
    config: Config
    events_url: str = ""
    events_token: str = ""
    locks: dict[str, threading.Lock] = field(default_factory=dict)
    guard: threading.Lock = field(default_factory=threading.Lock)

    # ---- environment for children

    def env(self, **extra: str) -> dict[str, str]:
        env = {"PATH": self.config.path, "HOME": self.config.home, "LANG": "en_US.UTF-8",
               "AMS_STATE_DIR": self.config.ams_state_dir, "GIT_TERMINAL_PROMPT": "0", "TMPDIR": os.environ.get("TMPDIR", "/tmp")}
        env.update(extra)
        return env

    def run(self, argv: list[str], *, cwd: str | Path = "/", timeout: int = 120, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
        return subprocess.run(argv, cwd=cwd, env=env or self.env(), capture_output=True, text=True, timeout=timeout)

    # ---- AMS

    def ams_status(self, sid: str) -> dict | None:
        proc = self.run([self.config.ams, "ctl", "status"], timeout=30)
        if proc.returncode != 0:
            raise RuntimeError(f"ams ctl status failed: {proc.stderr.strip()[-300:]}")
        return json.loads(proc.stdout).get("services", {}).get(sid)

    def ams_restart(self, sid: str) -> None:
        proc = self.run([self.config.ams, "ctl", "restart", sid], timeout=1800)
        if proc.returncode != 0:
            raise RuntimeError(f"ams ctl restart {sid} failed: {mask(proc.stderr.strip()[-300:])}")

    # ---- health

    def probe(self, url: str) -> int | None:
        try:
            with urllib.request.urlopen(url, timeout=5) as response:
                return response.status
        except urllib.error.HTTPError as error:
            return error.code
        except (urllib.error.URLError, OSError):
            return None

    def healthy_now(self, svc: Service, st: dict | None) -> tuple[bool, int | None]:
        """Running per AMS and up for settle_s; then answering 2xx on an http check, or healthy per AMS with "ams"."""
        if not st or st.get("status") != "running" or float(st.get("uptime_s") or 0) < svc.settle_s:
            return False, None
        if svc.health == "running":
            return True, None
        if svc.health == "ams":
            return bool(st.get("healthy", False)), None
        code = self.probe(svc.health)
        return (code is not None and 200 <= code < 300), code

    def wait_healthy(self, svc: Service, old_pid: int | None) -> bool:
        deadline = time.monotonic() + svc.health_wait_s
        while time.monotonic() < deadline:
            st = self.ams_status(svc.id)
            if st and (old_pid is None or st.get("pid") != old_pid):
                ok, _ = self.healthy_now(svc, st)
                if ok:
                    return True
            time.sleep(2)
        return False

    # ---- commits

    def state_file(self, rid: str) -> Path:
        return self.config.work_dir / "state" / f"{rid}.json"

    def running_commit(self, repo: Repo) -> tuple[str | None, str | None]:
        """(commit, how it is known): `checkout` for a repo whose checkout is the running code, else the record the
        last deploy (or the install, `seed`) wrote."""
        if not repo.recipe:
            proc = self.run(["git", "-C", str(repo.checkout), "rev-parse", "HEAD"], timeout=30)
            return (proc.stdout.strip(), "checkout") if proc.returncode == 0 else (None, None)
        record = self.read_record(repo)
        return record.get("commit"), (record.get("source", "deploy") if record.get("commit") else None)

    def read_record(self, repo: Repo) -> dict:
        try:
            return json.loads(self.state_file(repo.id).read_text())
        except (OSError, ValueError):
            return {}

    def record_commit(self, repo: Repo, sha: str | None, last_good: str | None = None) -> None:
        """Record what runs. `sha` None = unknown (a deploy and its rollback both failed); `last_good` is then the
        commit the next failed deploy rolls back to."""
        path = self.state_file(repo.id)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        record = {"commit": sha, "source": "deploy", "time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        if sha is None:
            record["last_good"] = last_good
        tmp.write_text(json.dumps(record) + "\n")
        tmp.replace(path)

    # ---- logs

    def tail_ams_log(self, sid: str, limit: int) -> list[str]:
        """Lines of the AMS log that belong to `sid`: its own output and AMS's lines about it, newest last."""
        path = self.config.ams_log
        try:
            size = path.stat().st_size
            start = max(0, size - self.config.log_scan_bytes)
            with path.open("rb") as fh:
                fh.seek(start)
                chunk = fh.read().decode("utf-8", "replace")
        except OSError as error:
            raise RuntimeError(f"cannot read the AMS log: {error.strerror}") from error
        own = re.compile(rf"\[{re.escape(sid)}:(?:stdout|stderr)\]")
        about = re.compile(rf"ams\.(?:supervisor|spawn|reload): .*(?<![\w-]){re.escape(sid)}(?![\w-])")
        lines = [line for line in chunk.splitlines()[1 if start else 0:] if own.search(line) or about.search(line)]
        return [mask(line)[:2000] for line in lines[-limit:]]

    def recent_restarts(self, sid: str) -> list[str]:
        started = re.compile(rf"^(\S+ \S+) INFO ams\.supervisor: {re.escape(sid)} started pid=")
        out = []
        for line in self.tail_ams_log(sid, 100000):
            m = started.match(line)
            if m:
                out.append(m.group(1))
        return out[-10:]

    # ---- locking

    def acquire(self, sids: list[str]) -> list[threading.Lock]:
        taken: list[threading.Lock] = []
        with self.guard:
            for sid in sorted(sids):
                lock = self.locks.setdefault(sid, threading.Lock())
                if not lock.acquire(blocking=False):
                    for held in taken:
                        held.release()
                    raise Refused(409, "busy", f"{sid} 上一个请求还没结束，等它结束后再发")
                taken.append(lock)
        return taken

    # ---- verbs

    def status(self, svc: Service) -> dict:
        if svc.remote:
            return self.remote_status(svc)
        st = self.ams_status(svc.id)
        ok, code = self.healthy_now(svc, st)
        commit = source = None
        if svc.repo:
            commit, source = self.running_commit(self.config.repos[svc.repo])
        restarts = self.recent_restarts(svc.id)
        state = None
        if st:
            state = {k: st.get(k) for k in ("status", "desired", "pid", "healthy", "attempt", "consecutive_failures", "waiting_for")}
            state["uptime_s"] = round(float(st.get("uptime_s") or 0))
        msg = f"{svc.id}：{'正常' if ok else '不健康'}" + (f"，运行 {commit[:12]}" if commit else "")
        return {"ok": True, "outcome": "ok", "message": msg, "healthy": ok, "commit": commit, "commit_source": source,
                "state": state, "health": {"check": svc.health, "http_status": code}, "recent_restarts": restarts,
                "deployable": svc.repo is not None}

    def logs(self, svc: Service) -> dict:
        if svc.remote:
            proc = self.ssh(svc.remote, svc.remote.logs, timeout=60)
            lines = [mask(line)[:2000] for line in proc.stdout.splitlines()[-self.config.log_lines:]]
            if proc.returncode != 0:
                return {"ok": False, "outcome": "error", "lines": lines,
                        "message": f"{svc.id} 的日志取不到（ssh 退出 {proc.returncode}：{mask(proc.stderr.strip()[-200:])}）"}
            return {"ok": True, "outcome": "ok", "message": f"{svc.id} 容器最近 {len(lines)} 行日志", "lines": lines}
        lines = self.tail_ams_log(svc.id, self.config.log_lines)
        return {"ok": True, "outcome": "ok", "message": f"{svc.id} 最近 {len(lines)} 行日志", "lines": lines}

    def restart(self, svc: Service, dry_run: bool = False) -> dict:
        if svc.remote:
            return self.remote_restart(svc, dry_run)
        if dry_run:
            st = self.ams_status(svc.id)
            ok, _ = self.healthy_now(svc, st)
            return {"ok": True, "outcome": "dry-run", "healthy": ok, "would_run": [f"ams ctl restart {svc.id}"],
                    "message": f"{svc.id} 没有重启（dry-run）；真重启会运行 ams ctl restart {svc.id}，再等最多 {svc.health_wait_s} 秒恢复健康"}
        before = self.ams_status(svc.id) or {}
        self.ams_restart(svc.id)
        ok = self.wait_healthy(svc, before.get("pid"))
        commit = self.running_commit(self.config.repos[svc.repo])[0] if svc.repo else None
        if ok:
            return {"ok": True, "outcome": "restarted", "healthy": True, "commit": commit, "message": f"{svc.id} 已重启，health 正常"}
        return {"ok": False, "outcome": "restart-failed", "healthy": False, "commit": commit,
                "message": f"{svc.id} 重启后 {svc.health_wait_s} 秒内没有恢复健康，看 logs 找原因"}

    # ---- a container on another host (kind "docker-ssh")

    def ssh(self, remote: Remote, script: str, timeout: int) -> subprocess.CompletedProcess:
        argv = ["ssh", "-i", remote.ssh_key, "-o", "IdentitiesOnly=yes", "-o", f"UserKnownHostsFile={remote.known_hosts}",
                "-o", "StrictHostKeyChecking=yes", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=5",
                remote.host, "sh -s"]
        try:
            return subprocess.run(argv, input=script, env=self.env(), capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return subprocess.CompletedProcess(argv, 124, "", f"ssh timed out after {timeout}s")

    def probe_remote(self, svc: Service) -> dict:
        """Run the target's probe: container state, its control script's status, and the WeChat channel's connections."""
        remote = svc.remote
        assert remote is not None
        proc = self.ssh(remote, remote.probe, timeout=60)
        sections: dict[str, list[str]] = {}
        mode = None
        for raw in proc.stdout.splitlines():
            line = raw.strip()
            if line.startswith("== ") and line[3:] in ("STATE", "GW", "IPS", "TCP", "TCP6", "END"):
                mode = line[3:]
                sections.setdefault(mode, [])
                continue
            if mode:
                sections[mode].append(raw)
        state = " ".join(sections.get("STATE", [])).strip()
        known: set[str] = set()
        if remote.peers_file:
            try:
                known = {a for a in remote.peers_file.read_text().strip().split(",") if a}
            except OSError:
                pass
        established, peers = channel_connections(sections.get("IPS", []), sections.get("TCP", []) + sections.get("TCP6", []), known)
        running = "status=running" in state
        return {"reachable": proc.returncode == 0 and "END" in sections, "running": running, "state": mask(state)[:500],
                "control_status": [mask(x)[:300] for x in sections.get("GW", [])[:10]],
                "channel": {"established": established, "peers": sorted(peers)},
                "healthy": running and established > 0,
                "ssh_error": mask(proc.stderr.strip()[-300:]) if proc.returncode != 0 else None}

    def latest_snapshot(self, remote: Remote) -> dict | None:
        if not remote.snapshot_dir:
            return None
        try:
            files = sorted(remote.snapshot_dir.glob("*.txt"), key=lambda f: f.name)
        except OSError:
            return None
        if not files:
            return None
        newest = files[-1]
        text = newest.read_text(errors="replace")
        return {"file": str(newest), "mtime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(newest.stat().st_mtime)),
                "text": "\n".join(mask(line) for line in text.splitlines())[-60000:],
                "recent": [f.name for f in files[-5:]]}

    def remote_status(self, svc: Service) -> dict:
        live = self.probe_remote(svc)
        snapshot = self.latest_snapshot(svc.remote)  # type: ignore[arg-type]
        if not live["reachable"]:
            msg = f"{svc.id}：从 mini 连不上（{live['ssh_error'] or '探测没有完整输出'}）"
        else:
            msg = (f"{svc.id}：{'正常' if live['healthy'] else '不健康'}（容器{'在运行' if live['running'] else '没在运行'}，"
                   f"微信通道 {live['channel']['established']} 条连接）")
        return {"ok": True, "outcome": "ok", "message": msg, "healthy": live["healthy"], "live": live, "snapshot": snapshot,
                "deployable": False}

    def remote_restart(self, svc: Service, dry_run: bool) -> dict:
        remote = svc.remote
        assert remote is not None
        busy = self.ssh(remote, remote.busy, timeout=60)
        words = busy.stdout.split()
        # None: the check could not tell (container down, node failing); a restart then goes ahead, since that is the repair.
        turn_running = True if "BUSY" in words else False if "IDLE" in words else None
        would_run = [f"ssh {remote.host}: {remote.restart.strip()}"]
        if dry_run:
            live = self.probe_remote(svc)
            return {"ok": True, "outcome": "dry-run", "healthy": live["healthy"], "turn_running": turn_running, "would_run": would_run,
                    "message": f"{svc.id} 没有重启（dry-run）；" + ("主人的回合正在进行，真重启会被拒绝" if turn_running
                                                                  else f"真重启会在 {remote.host} 上运行：{remote.restart.strip()}")}
        if turn_running:
            raise Refused(409, "busy", f"{svc.id} 里主人的回合正在进行，现在重启会打断它；过几分钟再试")
        proc = self.ssh(remote, remote.restart, timeout=120)
        if proc.returncode != 0:
            return {"ok": False, "outcome": "restart-failed", "healthy": False,
                    "message": f"{svc.id} 重启命令失败（退出 {proc.returncode}）：{mask(proc.stderr.strip()[-200:])}"}
        deadline = time.monotonic() + svc.health_wait_s
        live: dict = {}
        while time.monotonic() < deadline:
            time.sleep(10)
            live = self.probe_remote(svc)
            if live["healthy"]:
                return {"ok": True, "outcome": "restarted", "healthy": True, "live": live,
                        "message": f"{svc.id} 已重启，容器在运行，微信通道 {live['channel']['established']} 条连接"}
        return {"ok": False, "outcome": "restart-failed", "healthy": False, "live": live,
                "message": f"{svc.id} 重启后 {svc.health_wait_s} 秒内微信通道没有恢复，看 status 和 logs"}

    def git(self, repo: Repo, *args: str, timeout: int = 300) -> str:
        proc = self.run(["git", "-C", str(repo.checkout), *args], timeout=timeout)
        if proc.returncode != 0:
            raise RuntimeError(f"git {args[0]} failed: {mask(proc.stderr.strip()[-400:])}")
        return proc.stdout.strip()

    def fetch(self, repo: Repo) -> None:
        if not (repo.checkout / ".git").exists():
            repo.checkout.parent.mkdir(parents=True, exist_ok=True)
            proc = self.run(["git", "clone", "--quiet", "--no-checkout", repo.url, str(repo.checkout)], timeout=900)
            if proc.returncode != 0:
                raise RuntimeError(f"git clone failed: {mask(proc.stderr.strip()[-400:])}")
        self.git(repo, "fetch", "--quiet", "--prune", repo.url,
                 f"+refs/heads/{repo.branch}:refs/remotes/origin/{repo.branch}", "+refs/heads/*:refs/remotes/all/*", timeout=900)

    def on_branch(self, repo: Repo, sha: str) -> bool:
        if self.run(["git", "-C", str(repo.checkout), "cat-file", "-e", f"{sha}^{{commit}}"], timeout=30).returncode != 0:
            return False
        tip = f"refs/remotes/origin/{repo.branch}"
        for a, b in ((sha, tip), (tip, sha)):
            if self.run(["git", "-C", str(repo.checkout), "merge-base", "--is-ancestor", a, b], timeout=60).returncode == 0:
                return True
        return False

    def install(self, repo: Repo, sha: str, run_log: Path) -> None:
        """Check out `sha` and run the configured recipe; raises with the recipe's last lines on failure."""
        self.git(repo, "checkout", "--quiet", "--force", "--detach", sha)
        if repo.clean:
            self.git(repo, "clean", "-ffdq")
        if not repo.recipe:
            return
        script = "set -euo pipefail\n" + repo.recipe + "\n"
        with run_log.open("a") as out:
            out.write(f"--- recipe {repo.id} at {sha}\n")
            out.flush()
            proc = subprocess.run(["/bin/bash", "-c", script], cwd=repo.checkout, stdout=out, stderr=subprocess.STDOUT,
                                  env=self.env(SRC=str(repo.checkout), SHA=sha), timeout=repo.timeout_s)
        if proc.returncode != 0:
            raise RuntimeError(f"deploy recipe exited {proc.returncode}")

    def restart_all(self, repo: Repo) -> bool:
        pids = {sid: (self.ams_status(sid) or {}).get("pid") for sid in repo.services}
        for sid in repo.services:
            self.ams_restart(sid)
        return all(self.wait_healthy(self.config.services[sid], pids[sid]) for sid in repo.services)

    def deploy(self, svc: Service, sha: str, request_id: str) -> dict:
        repo = self.config.repos[svc.repo]  # type: ignore[index]
        started = time.monotonic()
        run_log = self.config.work_dir / "runs" / f"{time.strftime('%Y%m%dT%H%M%S')}-{repo.id}-{request_id}.log"
        run_log.parent.mkdir(parents=True, exist_ok=True)
        self.fetch(repo)
        if not self.on_branch(repo, sha):
            raise Refused(400, "rejected", f"{sha[:12]} 不在 {repo.url} 的 {repo.branch} 分支上，也不是它的后继提交")
        previous, _ = self.running_commit(repo)
        # After a failed rollback nothing is known to run; the last commit that did is still the way back.
        fallback = previous if previous is not None or not repo.recipe else self.read_record(repo).get("last_good")
        result: dict = {"previous": previous, "repo": repo.url, "branch": repo.branch, "services": list(repo.services)}

        def done(payload: dict) -> dict:
            payload.update(result)
            payload["duration_s"] = round(time.monotonic() - started)
            payload["recipe_output"] = self.tail_file(run_log)
            return payload

        if previous == sha:
            sts = {sid: self.healthy_now(self.config.services[sid], self.ams_status(sid))[0] for sid in repo.services}
            healthy = all(sts.values())
            return done({"ok": True, "outcome": "already-running", "commit": sha, "healthy": healthy,
                         "message": f"{svc.id} 已经在运行 {sha[:12]}，没有改动" + ("" if healthy else "；但现在不健康，看 status 和 logs")})
        failure = ""
        try:
            self.install(repo, sha, run_log)
            if self.restart_all(repo):
                self.record_commit(repo, sha)
                return done({"ok": True, "outcome": "deployed", "commit": sha, "healthy": True,
                             "message": f"{svc.id} 已部署 {sha[:12]}，health 正常"})
            failure = "health 没有恢复"
        except (RuntimeError, subprocess.TimeoutExpired) as error:
            failure = str(error)
        log("warn", "deploy failed, rolling back", repo=repo.id, sha=sha, previous=fallback, error=failure)
        if fallback is None:
            if repo.recipe:
                self.record_commit(repo, None, None)
            return done({"ok": False, "outcome": "rollback-failed", "commit": None, "healthy": self.all_healthy(repo),
                         "message": f"{svc.id} 部署 {sha[:12]} 失败（{failure}），而且没有记录上一个提交，无法回滚"})
        try:
            self.install(repo, fallback, run_log)
            back = self.restart_all(repo)
        except (RuntimeError, subprocess.TimeoutExpired) as error:
            back, failure = False, f"{failure}；回滚时 {error}"
        if back:
            self.record_commit(repo, fallback)
            return done({"ok": False, "outcome": "rolled-back", "commit": fallback, "healthy": True,
                         "message": f"{svc.id} 部署 {sha[:12]} 失败（{failure}），已回滚到 {fallback[:12]}，health 正常"})
        if repo.recipe:
            self.record_commit(repo, None, fallback)
        healthy = self.all_healthy(repo)
        return done({"ok": False, "outcome": "rollback-failed", "commit": None, "healthy": healthy,
                     "message": f"{svc.id} 部署 {sha[:12]} 失败（{failure}），回滚到 {fallback[:12]} 也没完成；服务现在"
                                f"{'仍健康（跑的还是重启前的进程）' if healthy else '不健康'}，部署目录里的代码状态不明，修好原因后重新 deploy"})

    def all_healthy(self, repo: Repo) -> bool:
        return all(self.healthy_now(self.config.services[sid], self.ams_status(sid))[0] for sid in repo.services)

    @staticmethod
    def tail_file(path: Path, limit: int = 40) -> list[str]:
        try:
            return [mask(line)[:500] for line in path.read_text(errors="replace").splitlines()[-limit:]]
        except OSError:
            return []

    # ---- events

    def post_event(self, result: dict) -> str:
        if not self.events_url or not self.events_token:
            return "disabled"
        severity = "info" if result.get("ok") else "warn"
        body = {
            "kind": f"host.service-ops.{severity}",
            "key": f"service-ops-{result['request_id']}",
            "subject": result["service"],
            "title": f"[service-ops] {result['message']}"[:TITLE_MAX],
            "text": json.dumps({k: v for k, v in result.items() if k != "recipe_output"}, ensure_ascii=False)[:TEXT_MAX],
        }
        request = urllib.request.Request(self.events_url, data=json.dumps(body).encode(), method="POST",
                                         headers={"content-type": "application/json", "authorization": f"Bearer {self.events_token}"})
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                return json.loads(response.read() or b"{}").get("outcome", f"http-{response.status}")
        except urllib.error.HTTPError as error:
            return f"http-{error.code}"
        except (urllib.error.URLError, OSError, ValueError) as error:
            return f"failed: {error}"

    # ---- dispatch

    def handle(self, method: str, raw_path: str, authorization: str, body_length: int, token: str) -> tuple[int, dict]:
        request_id = uuid.uuid4().hex[:12]
        started = time.monotonic()
        safe_path = "".join(ch if ch.isprintable() else "?" for ch in raw_path)[:200]
        base: dict = {"request_id": request_id, "service": None, "verb": None}
        status, payload = 500, {}
        try:
            if not hmac.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
                raise Refused(401, "unauthorized", "缺少或错误的 token")
            svc, verb, sha = self.parse(method, raw_path, body_length, base)
            held = self.acquire(list(self.config.repos[svc.repo].services) if verb == "deploy" and svc.repo else [svc.id])
            try:
                if verb == "status":
                    payload = self.status(svc)
                elif verb == "logs":
                    payload = self.logs(svc)
                elif verb == "restart":
                    payload = self.restart(svc, dry_run=sha == "dry-run")
                else:
                    payload = self.deploy(svc, sha, request_id)  # type: ignore[arg-type]
            finally:
                for lock in held:
                    lock.release()
            status = 200
        except Refused as refusal:
            status, payload = refusal.status, {"ok": False, "outcome": refusal.outcome, "message": refusal.message}
        except Exception as error:  # an operation that broke: report it, never hide it
            status, payload = 500, {"ok": False, "outcome": "error", "message": f"service-ops 内部错误：{mask(str(error))[:300]}"}
            log("error", "operation failed", id=request_id, error=mask(repr(error))[:500])
        result = {**base, **payload}
        if base["verb"] in VERBS_POST and status != 401 and result.get("outcome") not in ("busy", "rejected", "dry-run"):
            result["event"] = self.post_event(result)
        log("info", "request", id=request_id, method=method, path=safe_path, target=base["service"], verb=base["verb"],
            verdict="accepted" if status < 400 or status == 500 else "refused", status=status, outcome=result.get("outcome"),
            commit=result.get("commit"), event=result.get("event"), duration_s=round(time.monotonic() - started, 1))
        return status, result

    def parse(self, method: str, raw_path: str, body_length: int, base: dict) -> tuple[Service, str, str | None]:
        if "?" in raw_path or "#" in raw_path:
            raise Refused(400, "rejected", "不接受查询参数")
        if body_length:
            raise Refused(400, "rejected", "不接受请求体")
        parts = raw_path.split("/")
        # "", "v1", "services", <name>, <verb>[, <sha>]
        if len(parts) < 5 or parts[:3] != ["", "v1", "services"]:
            raise Refused(404, "rejected", "路径只能是 /v1/services/<服务>/<status|logs|restart|deploy/<sha>>")
        name, verb, extra = parts[3], parts[4], parts[5:]
        base["service"] = name if NAME_RE.fullmatch(name) else "?"
        base["verb"] = verb if verb in VERBS_GET + VERBS_POST else "?"
        svc = self.config.services.get(name)
        if svc is None:
            raise Refused(404, "rejected", f"{base['service']} 不在允许名单上")
        if verb in VERBS_GET:
            if method != "GET":
                raise Refused(405, "rejected", f"{verb} 用 GET")
            if extra:
                raise Refused(400, "rejected", f"{verb} 不带参数")
            return svc, verb, None
        if verb not in VERBS_POST:
            raise Refused(404, "rejected", "动词只有 status、logs、restart、deploy")
        if method != "POST":
            raise Refused(405, "rejected", f"{verb} 用 POST")
        if verb == "restart":
            if extra == ["dry-run"]:
                return svc, verb, "dry-run"
            if extra:
                raise Refused(400, "rejected", "restart 只接受可选的 dry-run")
            return svc, verb, None
        if len(extra) != 1:
            raise Refused(400, "rejected", "deploy 只带一个参数：完整的 40 位提交 SHA")
        sha = extra[0]
        if not SHA_RE.fullmatch(sha):
            raise Refused(400, "rejected", "提交必须是 40 位小写十六进制 SHA")
        if svc.remote is not None:
            raise Refused(400, "rejected", f"{svc.id} 没有部署流程（镜像和配置由主人维护），只能 status、logs、restart")
        if svc.repo is None:
            raise Refused(400, "rejected", f"{svc.id} 没有配置部署方式（还没有 GitHub 远程或部署配方），只能 status、logs、restart")
        return svc, verb, sha


# --------------------------------------------------------------------------------------------------- HTTP

def serve(ops: Ops, token: str, host: str, port: int) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        server_version = "service-ops/1"
        sys_version = ""

        def log_message(self, format, *args):  # the dispatcher logs every request itself
            pass

        def reply(self, status: int, payload: dict) -> None:
            body = (json.dumps(payload, ensure_ascii=False) + "\n").encode()
            self.send_response(status)
            self.send_header("content-type", "application/json; charset=utf-8")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def dispatch(self) -> None:
            if self.path == "/healthz" and self.command == "GET":
                self.reply(200, {"ok": True})
                return
            try:
                length = int(self.headers.get("content-length") or 0)
            except ValueError:
                length = 1
            status, payload = ops.handle(self.command, self.path, self.headers.get("authorization", ""), length, token)
            self.reply(status, payload)

        do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = dispatch

    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    return server


def main() -> int:
    token = os.environ.get("SERVICE_OPS_TOKEN", "").strip()
    if len(token) < 32:
        log("error", "SERVICE_OPS_TOKEN is not set or shorter than 32 characters")
        return 78
    config_path = os.environ.get("SERVICE_OPS_CONFIG", "/Users/Shared/service-ops/services.toml")
    try:
        config = load_config(config_path)
    except (OSError, ValueError, KeyError, tomllib.TOMLDecodeError) as error:
        log("error", "config is invalid", path=config_path, error=str(error))
        return 78
    ops = Ops(config, os.environ.get("EVENT_INGEST_URL", ""), os.environ.get("EVENT_INGEST_TOKEN", "").strip())
    port = int(os.environ.get("SERVICE_OPS_PORT", "18091"))
    server = serve(ops, token, "127.0.0.1", port)
    log("info", "started", port=port, config=config_path, services=sorted(config.services),
        deployable=sorted(s for s, v in config.services.items() if v.repo), events="on" if ops.events_token else "off")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
