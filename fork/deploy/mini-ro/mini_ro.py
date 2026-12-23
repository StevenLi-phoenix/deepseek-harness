#!/usr/bin/env python3
"""mini-ro: run any command on the mini, read-only by the kernel's sandbox (mini-ro.sb).

sshd starts this file for one dedicated key (`restrict,command="..."` in authorized_keys; RUNBOOK "Read-only commands on
the mini"), and it runs SSH_ORIGINAL_COMMAND in /bin/bash inside the sandbox. It never decides whether a command is safe
by reading it: whatever the command is, the kernel refuses its writes, network, signals and private files.

Outside the sandbox only two fixed programs run, because neither works inside it: /bin/ps (setuid), whose list of
processes without arguments the `ps` shim prints, and /usr/bin/log, which refuses any sandbox: `log show <options>` at
the start of a command runs here from checked options, its output piped into the sandboxed rest of the command.

Python 3.9 standard library only (the Command Line Tools' interpreter). Exit status: the command's own; 124 time limit,
125 stopped at the output or memory limit, 126 refused (busy, no or oversized command, bad `log show` options), 70 this
wrapper failed. A limit or refusal also writes one `mini-ro: ...` line to stderr.
"""
from __future__ import annotations

import argparse
import ctypes
import fcntl
import json
import os
import pwd
import re
import resource
import secrets
import selectors
import shlex
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
COMMAND_MAX = 8192
LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_COMMAND_MAX = 2000
# Processes a command may add to the user's: a fork bomb must not use up the limit the services share.
EXTRA_PROCESSES = 128
WATCH_S = 1.0

libc = ctypes.CDLL(None, use_errno=True)
IS_MAC = sys.platform == "darwin"


class Refused(Exception):
    """The command does not run; the message says why."""


# ---- log show --------------------------------------------------------------------------------------------------------

LOG_FLAGS = {"--info", "--debug", "--no-info", "--no-debug", "--backtrace", "--signpost", "--no-signpost", "--loss", "--no-pager"}
LOG_VALUES = {
    "--last": re.compile(r"\d{1,6}[smhd]?|boot"),
    "--start": re.compile(r"@\d{1,12}|\d{4}-\d\d-\d\d( \d\d:\d\d(:\d\d([+-]\d{4})?)?)?"),
    "--end": re.compile(r"@\d{1,12}|\d{4}-\d\d-\d\d( \d\d:\d\d(:\d\d([+-]\d{4})?)?)?"),
    "--style": re.compile(r"default|syslog|json|ndjson|compact"),
    "--process": re.compile(r"[\w .-]{1,100}"),
    "--predicate": None,
}
# `log` evaluates --predicate as an NSPredicate, whose FUNCTION() and CAST() call Objective-C methods, and it runs outside
# the sandbox: only comparisons of these fields with literals pass.
PREDICATE_WORDS = {
    "and", "or", "not", "in", "contains", "beginswith", "endswith", "like", "matches", "true", "false",
    "eventmessage", "messagetype", "process", "processid", "processimagepath", "sender", "senderimagepath", "subsystem",
    "category", "eventtype", "logtype", "composedmessage", "threadid", "useridentifier",
    "info", "debug", "error", "fault", "default", "logevent", "activitycreateevent", "statedumpevent",
}
PREDICATE_TOKEN = re.compile(r"""\s+|"[^"\\]*"|'[^'\\]*'|\[(?:c|d|cd)\]|&&|\|\||==|!=|<=|>=|=<|=>|[=<>!(){},]|\d+(?![\w.])|[A-Za-z]+(?![\w.])""")


def check_predicate(text: str) -> None:
    at = 0
    while at < len(text):
        token = PREDICATE_TOKEN.match(text, at)
        if not token:
            raise Refused(f"log show --predicate：第 {at + 1} 个字符起不认识，只能用字段和字面值的比较")
        word = token.group()
        if word[0].isalpha() and word.lower() not in PREDICATE_WORDS:
            raise Refused(f"log show --predicate 不认识 {word}")
        at = token.end()


def split_log_show(command: str) -> tuple[list[str], str | None] | None:
    """`log show ... [| rest]` as (checked log arguments, rest); None when the command does not start with `log show`."""
    if not re.match(r"\s*(/usr/bin/)?log\s+show(\s|\||$)", command):
        return None
    quote, end = "", len(command)
    for i, char in enumerate(command):
        if quote:
            quote = "" if char == quote else quote
        elif char in "'\"":
            quote = char
        elif char == "|":
            end = i
            break
    head, rest = command[:end], command[end + 1:] if end < len(command) else None
    if rest is not None and (rest.startswith("|") or not rest.strip()):
        raise Refused("log show 后面只能接 `| 命令`")
    head = re.sub(r"\s2>\s*(/dev/null|&1)\s*$", "", head)
    try:
        words = shlex.split(head)[2:]
    except ValueError as error:
        raise Refused(f"log show 的引号不完整：{error}") from None
    args: list[str] = []
    words.reverse()
    while words:
        name, eq, value = words.pop().partition("=")
        if name in LOG_FLAGS and not eq:
            args.append(name)
            continue
        if name not in LOG_VALUES:
            raise Refused(f"log show 不接受 {name[:60]!r}；可用 {' '.join(sorted(LOG_VALUES))} {' '.join(sorted(LOG_FLAGS))}，后面只能接 `| 命令`")
        if not eq:
            if not words:
                raise Refused(f"log show {name} 缺少值")
            value = words.pop()
        pattern = LOG_VALUES[name]
        if pattern is None:
            check_predicate(value)
        elif not pattern.fullmatch(value):
            raise Refused(f"log show {name} 的值不对：{value[:60]!r}")
        args += [name, value]
    if not {"--last", "--start"} & set(args):
        raise Refused("log show 要带 --last 或 --start：不限时间会扫完整个日志库")
    return args, rest


# ---- macOS calls -----------------------------------------------------------------------------------------------------

def child_setup(process_limit: int) -> None:
    """In the child, before the sandbox: limits it cannot raise, and no way to launchd."""
    os.setsid()
    for limit, value in ((resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, 0), (resource.RLIMIT_NOFILE, 512), (resource.RLIMIT_NPROC, process_limit)):
        _, hard = resource.getrlimit(limit)
        value = value if hard == resource.RLIM_INFINITY else min(value, hard)
        resource.setrlimit(limit, (value, value))
    lower_priority()
    # Reading a file iCloud evicted would download it: a write, and disk space.
    libc.setiopolicy_np(3, 0, 1)  # IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS, ..._OFF
    # The bootstrap port reaches launchd, which obeys `launchctl kill` and prints services' environments and which no
    # `mach-lookup` rule covers. Without it there is no Mach service to look up at all.
    task = ctypes.c_uint.in_dll(libc, "mach_task_self_").value
    if libc.task_set_special_port(task, 4, 0) != 0:  # TASK_BOOTSTRAP_PORT, MACH_PORT_NULL
        os._exit(70)


def lower_priority() -> None:
    os.setpriority(os.PRIO_PROCESS, 0, 19)
    libc.setiopolicy_np(0, 0, 3)  # IOPOL_TYPE_DISK, IOPOL_SCOPE_PROCESS, IOPOL_THROTTLE


def sandboxed_pids(marker: str) -> list[int]:
    """The processes of this call, found by the kernel's own record of their sandbox: a child that left the process group
    or its parent (`setsid`, `script`, a double fork) still carries it, so none outlives the call.

    Three facts together, because the answer is a list to kill: the process is sandboxed, may look up this call's marker,
    and may not look up another random name. The last one spares other tools' sandboxes that allow every lookup."""
    sandbox = ctypes.CDLL("/usr/lib/libsandbox.1.dylib")

    def allowed(pid: int, name: str) -> bool:
        # SANDBOX_FILTER_GLOBAL_NAME | SANDBOX_CHECK_NO_REPORT
        return sandbox.sandbox_check(ctypes.c_int(pid), b"mach-lookup", ctypes.c_int(2 | 0x40000000), *varargs(name)) == 0

    pids = (ctypes.c_int * 16384)()
    size = libc.proc_listpids(4, os.getuid(), pids, ctypes.sizeof(pids))  # PROC_UID_ONLY
    decoy = f"mini-ro.decoy.{secrets.token_hex(8)}"
    return [pid for pid in pids[:max(size, 0) // 4] if pid > 0 and pid != os.getpid()
            and sandbox.sandbox_check(pid, None, 0) == 1 and allowed(pid, marker) and not allowed(pid, decoy)]


def varargs(marker: str) -> list:
    # arm64 macOS passes variadic arguments on the stack. ctypes does not know sandbox_check is variadic, so fill the
    # five remaining argument registers; the ninth argument is the first on the stack. x86_64 reads the register.
    text = ctypes.c_char_p(marker.encode())
    return [text] if os.uname().machine == "x86_64" else [ctypes.c_void_p(0)] * 5 + [text]


def resident_bytes(pids: list[int]) -> int:
    total = 0
    for pid in pids:
        info = (ctypes.c_uint64 * 40)()
        if libc.proc_pid_rusage(pid, 0, ctypes.byref(info)) == 0:
            total += info[8]  # rusage_info_v0.ri_resident_size, after 16 bytes of UUID
    return total


def kill_call(marker: str) -> int:
    """Kill every process of the call, again until none is left (a fork can race one round). Returns how many remain."""
    left: list[int] = []
    for _ in range(50):
        left = sandboxed_pids(marker)
        if not left:
            return 0
        for pid in left:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        time.sleep(0.02)
    return len(left)


# ---- one call --------------------------------------------------------------------------------------------------------

PS_COLUMNS = ("pid", "ppid", "user", "%cpu", "%mem", "rss", "vsz", "state", "time", "etime", "ucomm")


def process_list(path: Path) -> int:
    """Write the process list the `ps` shim prints (tab-separated; the program's path, never its arguments). Returns the
    number of this user's processes."""
    out = subprocess.run(["/bin/ps", "-axww", *(x for name in PS_COLUMNS for x in ("-o", f"{name}="))], capture_output=True, text=True,
                         errors="replace", timeout=20, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"}, check=True).stdout
    user, mine, rows = pwd.getpwuid(os.getuid()).pw_name, 0, []
    buffer = ctypes.create_string_buffer(4096)
    for line in out.splitlines():
        fields = line.split(None, len(PS_COLUMNS) - 1)
        if len(fields) < len(PS_COLUMNS):
            continue
        mine += fields[2] == user
        size = libc.proc_pidpath(int(fields[0]), buffer, 4096)
        if size > 0:
            fields[-1] = buffer.raw[:size].decode("utf-8", "replace")
        rows.append("\t".join(field.replace("\t", " ") for field in fields))
    path.write_text("\n".join(rows) + "\n")
    return mine


def take_slot(state: Path, slots: int, wait_s: float):
    """Hold one of the call slots until this process ends; a killed wrapper frees its slot with its file."""
    deadline = time.monotonic() + wait_s
    while True:
        for index in range(slots):
            handle = open(state / f"slot-{index}", "a")
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return handle
            except OSError:
                handle.close()
        if time.monotonic() >= deadline:
            raise Refused(f"已有 {slots} 条命令在跑，稍后再试")
        time.sleep(0.25)


def write_log(path: Path, entry: dict) -> None:
    if path.exists() and path.stat().st_size > LOG_MAX_BYTES:
        path.replace(path.with_suffix(".jsonl.1"))
    with open(os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600), "a") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def sandbox_argv(command: str, run_dir: Path, marker: str) -> list[str]:
    home = os.path.realpath(pwd.getpwuid(os.getuid()).pw_dir)
    params = {"HOME": home, "HOME_RE": re.sub(r"([^\w/ -])", r"\\\1", home), "SHIMS": str(HERE / "shims"), "RUN": str(run_dir), "MARKER": marker}
    return ["/usr/bin/sandbox-exec", *(x for key, value in params.items() for x in ("-D", f"{key}={value}")), "-f", str(HERE / "mini-ro.sb"),
            "/bin/bash", "--noprofile", "--norc", "-c", command]


def run(command: str, args: argparse.Namespace, run_dir: Path, marker: str) -> tuple[int, str, dict]:
    """Run the command; returns (exit status, outcome, counts)."""
    log_show = split_log_show(command)
    mine = process_list(run_dir / "ps.tsv")
    user = pwd.getpwuid(os.getuid())
    env = {"HOME": user.pw_dir, "USER": user.pw_name, "LOGNAME": user.pw_name, "SHELL": "/bin/bash", "TERM": "dumb", "LANG": "en_US.UTF-8",
           "PATH": f"{HERE / 'shims'}:/usr/bin:/bin:/usr/sbin:/sbin", "MINI_RO_PS": str(run_dir / "ps.tsv")}
    logger = None
    stdin = subprocess.DEVNULL
    body = command
    if log_show:
        logger = subprocess.Popen(["/usr/bin/log", "show", *log_show[0]], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  env={"PATH": "/usr/bin:/bin", "HOME": user.pw_dir, "LANG": "en_US.UTF-8"}, cwd="/", preexec_fn=lower_priority)
        stdin, body = logger.stdout, log_show[1] or "exec /bin/cat"
    process = subprocess.Popen(sandbox_argv(body, run_dir, marker), stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
                               cwd=user.pw_dir, close_fds=True, preexec_fn=lambda: child_setup(mine + EXTRA_PROCESSES))
    if logger:
        logger.stdout.close()

    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ, sys.stdout.buffer)
    selector.register(process.stderr, selectors.EVENT_READ, sys.stderr.buffer)
    counts = {"bytes": 0}
    outcome, deadline, next_watch = "ok", time.monotonic() + args.timeout, 0.0
    try:
        while selector.get_map():
            now = time.monotonic()
            if now >= deadline:
                outcome = "timeout"
                break
            if now >= next_watch:
                next_watch = now + WATCH_S
                # The caller hung up: sshd leaves the wrapper running, reparented.
                if os.getppid() == 1:
                    outcome = "disconnected"
                    break
                if resident_bytes(sandboxed_pids(marker)) > args.max_memory:
                    outcome = "memory-limit"
                    break
            for key, _ in selector.select(timeout=min(WATCH_S, deadline - now)):
                chunk = os.read(key.fileobj.fileno(), 65536)
                if not chunk:
                    selector.unregister(key.fileobj)
                    continue
                chunk = chunk[:args.max_output - counts["bytes"]]
                counts["bytes"] += len(chunk)
                key.data.write(chunk)
                key.data.flush()
                if counts["bytes"] >= args.max_output:
                    outcome = "output-limit"
                    break
            if outcome != "ok":
                break
        if outcome == "ok":
            # Both pipes are closed; a command that closed them itself still has the rest of its time.
            try:
                process.wait(timeout=max(0.1, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                outcome = "timeout"
    except BrokenPipeError:
        outcome = "disconnected"
    finally:
        if logger:
            logger.kill()
            logger.wait()
        counts["left"] = kill_call(marker)
        # Between fork and exec the child is not in the sandbox yet, so the marker does not find it.
        if process.poll() is None:
            process.kill()
        process.wait()
    status = {"ok": process.returncode, "timeout": 124, "output-limit": 125, "memory-limit": 125, "disconnected": 125}[outcome]
    return 128 - status if status < 0 else status, outcome, counts


def main() -> int:
    parser = argparse.ArgumentParser(description="Run SSH_ORIGINAL_COMMAND read-only (see the RUNBOOK).")
    parser.add_argument("--timeout", type=int, default=300, help="seconds, at most 900")
    parser.add_argument("--max-output", type=int, default=256 * 1024, help="bytes of stdout and stderr together, at most 4 MiB")
    parser.add_argument("--max-memory", type=int, default=1024 ** 3, help="resident bytes of all the command's processes, at most 4 GiB")
    parser.add_argument("--slots", type=int, default=2, help="commands at once, at most 4")
    parser.add_argument("--state", type=Path, default=Path.home() / "srv/var/mini-ro")
    parser.add_argument("--log", type=Path, default=Path.home() / "srv/logs/mini-ro/calls.jsonl")
    args = parser.parse_args()
    args.timeout = min(max(args.timeout, 1), 900)
    args.max_output = min(max(args.max_output, 1024), 4 * 1024 ** 2)
    args.max_memory = min(max(args.max_memory, 64 * 1024 ** 2), 4 * 1024 ** 3)
    args.slots = min(max(args.slots, 1), 4)

    os.umask(0o077)
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    started = time.time()
    call = secrets.token_hex(8)
    entry = {"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started)), "call": call,
             "from": os.environ.get("SSH_CONNECTION", "").split(" ")[0], "command": command[:LOG_COMMAND_MAX]}
    status, outcome, note, counts = 70, "error", "", {}
    run_dir = args.state / f"run-{call}"
    try:
        args.state.mkdir(parents=True, exist_ok=True)
        args.log.parent.mkdir(parents=True, exist_ok=True)
        if not IS_MAC:
            raise Refused("只在 mini（macOS）上运行")
        if not command.strip():
            raise Refused("没有命令：mini-ro '<命令>'；没有交互式 shell")
        if len(command.encode()) > COMMAND_MAX or "\0" in command:
            raise Refused(f"命令超过 {COMMAND_MAX} 字节")
        slot = take_slot(args.state, args.slots, 20)
        run_dir.mkdir()
        status, outcome, counts = run(command, args, run_dir, f"mini-ro.{call}")
        slot.close()
        note = {"timeout": f"超过 {args.timeout} 秒，已停止", "output-limit": f"输出超过 {args.max_output} 字节，已截断并停止",
                "memory-limit": "命令占用的内存超过上限，已停止"}.get(outcome, "")
    except Refused as refusal:
        status, outcome, note = 126, "refused", str(refusal)
    except Exception as error:  # Fail closed: whatever broke, the log says so and the caller sees a wrapper failure.
        note = f"执行器出错：{type(error).__name__}: {error}"
    finally:
        shutil.rmtree(run_dir, ignore_errors=True)
    entry.update(outcome=outcome, status=status, seconds=round(time.time() - started, 2), **counts)
    if note:
        entry["note"] = note
    try:
        write_log(args.log, entry)
    except OSError as error:
        note = note or f"调用日志写不进去：{error}"
    if note:
        try:
            print(f"mini-ro: {note}", file=sys.stderr, flush=True)
        except BrokenPipeError:
            pass
    return status


if __name__ == "__main__":
    code = main()
    try:
        sys.stdout.flush()
    except BrokenPipeError:
        pass
    os._exit(code)
