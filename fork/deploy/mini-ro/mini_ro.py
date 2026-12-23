#!/usr/bin/env python3
"""mini-ro: run any command on the mini, read-only by the kernel's sandbox (mini-ro.sb).

sshd starts this file for one dedicated key (`restrict,command="..."` in authorized_keys; RUNBOOK "Read-only commands on
the mini"), and it runs SSH_ORIGINAL_COMMAND in /bin/bash inside the sandbox. It never decides whether a command is safe
by reading it: whatever the command is, the kernel refuses its writes, network, signals and private files.

Outside the sandbox only two fixed programs run, because neither works inside it: /bin/ps (setuid), whose list of
processes without arguments the `ps` shim prints, and /usr/bin/log, which refuses any sandbox: `log show <options>` at
the start of a command runs here from checked options. Alone it ends with its own exit status; with `| rest` its output
goes to the sandboxed rest and the exit status is the rest's, as in a shell.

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
import select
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
# How long the end of a call tries to clear its processes, and how long a new call waits for a slot.
CLEANUP_S = 5.0
SLOT_WAIT_S = 20.0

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
    names: set[str] = set()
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
        names.add(name)
    if not {"--last", "--start"} & names:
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
    if size <= 0:  # The list always holds this process, so an empty one is a failed call, not a call without processes.
        raise OSError(ctypes.get_errno(), "proc_listpids failed")
    decoy = f"mini-ro.decoy.{secrets.token_hex(8)}"
    return [pid for pid in pids[:size // 4] if pid > 0 and pid != os.getpid()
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


def kill_call(marker: str, seconds: float) -> int:
    """Kill every process of the call, again until none is left (a fork can race one round) or the time is up. Returns how
    many remain, 1 when the processes could not be listed."""
    deadline = time.monotonic() + seconds
    while True:
        try:
            left = sandboxed_pids(marker)
        except OSError:
            left = None
        if left == []:
            return 0
        for pid in left or []:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        if time.monotonic() >= deadline:
            return len(left) if left else 1
        time.sleep(0.02)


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


def started(pid: int) -> str:
    """When the process began, "" when there is none: with the pid it names one process, also after the pid is reused."""
    return subprocess.run(["/bin/ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, timeout=20, env={"LC_ALL": "C"}).stdout.strip()


def clear_earlier(records: str) -> bool:
    """Try again to kill what the call recorded in a slot's file left behind; true when nothing of it is left."""
    clear = True
    for line in records.splitlines():
        try:
            earlier = json.loads(line)
        except ValueError:
            continue  # Cut short by a full disk: a call whose first line did not get written never ran.
        stuck = [int(pid) for pid, began in earlier["stuck"].items() if began and started(int(pid)) == began]
        for pid in stuck:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        if stuck or kill_call(earlier["marker"], 0):
            clear = False
    return clear


def record_call(slot, marker: str, stuck: dict) -> None:
    slot.write(json.dumps({"marker": marker, "stuck": stuck}) + "\n")
    slot.flush()


def take_slot(state: Path, slots: int, marker: str):
    """Hold one of the call slots until this process ends; a killed wrapper frees its slot with its file.

    The slot's file names the call that holds it and is emptied only when that call left no process. A name found there is
    a call that could not clear up (or whose wrapper was killed): its slot stays taken until its processes are gone, which
    every later call tries again."""
    deadline = time.monotonic() + SLOT_WAIT_S
    while True:
        for index in range(slots):
            handle = open(state / f"slot-{index}", "a+")
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                handle.close()
                continue
            handle.seek(0)
            earlier = handle.read()
            if earlier and not clear_earlier(earlier):
                handle.close()
                continue
            handle.truncate(0)
            record_call(handle, marker, {})
            return handle
        if time.monotonic() >= deadline:
            raise Refused(f"{slots} 个并发槽都占着（命令还在跑，或上次的进程还没清掉），稍后再试")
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


class Stream:
    """One output of a program on its way to the caller: read only when the caller has taken the last piece. The call does
    not wait for the end of an `aside` one."""

    def __init__(self, source, sink: int, aside: bool = False):
        self.source, self.sink, self.aside, self.pending = source, sink, aside, b""


def write_some(sink: int, data: bytes) -> bytes:
    """Write what the non-blocking `sink` takes now; returns the rest."""
    try:
        return data[os.write(sink, data):]
    except BlockingIOError:
        return data


def flush(streams: list[Stream], seconds: float) -> None:
    """Hand over what was already read, to a caller that still reads."""
    deadline = time.monotonic() + seconds
    while any(s.pending for s in streams) and time.monotonic() < deadline:
        _, writable, _ = select.select([], [s.sink for s in streams if s.pending], [], 0.1)
        for stream in streams:
            if stream.pending and stream.sink in writable:
                stream.pending = write_some(stream.sink, stream.pending)


def supervise(process: subprocess.Popen, streams: list[Stream], timeout: float, max_output: int, watch) -> tuple[str, int]:
    """Forward the output until the program has ended and its pipes are closed. Returns (outcome, bytes read).

    Every wait here is short and no write blocks, so the time limit and `watch` (memory, a caller that hung up) hold also
    while the caller does not read, and after the program has closed its output but goes on."""
    for stream in streams:
        os.set_blocking(stream.sink, False)
    total, deadline, next_watch = 0, time.monotonic() + timeout, 0.0
    try:
        while True:
            reading = [s for s in streams if s.source and not s.pending]
            writing = [s for s in streams if s.pending]
            if not writing and all(s.aside for s in reading) and process.poll() is not None:
                return "ok", total
            now = time.monotonic()
            if now >= deadline:
                return "timeout", total
            if now >= next_watch:
                next_watch = now + WATCH_S
                stop = watch()
                if stop:
                    return stop, total
            pause = min(0.05 if all(s.aside for s in reading + writing) else WATCH_S, deadline - now)
            readable, writable, _ = select.select([s.source for s in reading], [s.sink for s in writing], [], pause)
            for stream in writing:
                if stream.sink in writable:
                    stream.pending = write_some(stream.sink, stream.pending)
            for stream in reading:
                if stream.source not in readable:
                    continue
                chunk = os.read(stream.source.fileno(), 65536)[:max_output - total]
                if not chunk:
                    stream.source = None
                    continue
                total += len(chunk)
                stream.pending = write_some(stream.sink, chunk)
                if total >= max_output:
                    return "output-limit", total
    except ConnectionError:
        return "disconnected", total


def run(command: str, args: argparse.Namespace, run_dir: Path, marker: str) -> tuple[int, str, dict]:
    """Run the command; returns (exit status, outcome, counts)."""
    log_show = split_log_show(command)
    mine = process_list(run_dir / "ps.tsv")
    user = pwd.getpwuid(os.getuid())
    env = {"HOME": user.pw_dir, "USER": user.pw_name, "LOGNAME": user.pw_name, "SHELL": "/bin/bash", "TERM": "dumb", "LANG": "en_US.UTF-8",
           "PATH": f"{HERE / 'shims'}:/usr/bin:/bin:/usr/sbin:/sbin", "MINI_RO_PS": str(run_dir / "ps.tsv")}
    parent = os.getppid()
    logger = process = None
    streams: list[Stream] = []
    counts = {"bytes": 0}

    def watch() -> str:
        # The caller hung up: sshd leaves the wrapper running, with another parent.
        if os.getppid() != parent or parent == 1:
            return "disconnected"
        outside = [logger.pid] if logger and logger.poll() is None else []
        return "memory-limit" if resident_bytes(sandboxed_pids(marker) + outside) > args.max_memory else ""

    try:
        if log_show:
            logger = subprocess.Popen(["/usr/bin/log", "show", *log_show[0]], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      env={"PATH": "/usr/bin:/bin", "HOME": user.pw_dir, "LANG": "en_US.UTF-8"}, cwd="/", preexec_fn=lower_priority)
        if log_show and log_show[1] is None:
            # Nothing of the caller's runs, so no sandboxed shell stands between `log` and its exit status.
            process, streams = logger, [Stream(logger.stdout, 1), Stream(logger.stderr, 2)]
        else:
            process = subprocess.Popen(sandbox_argv(log_show[1] if log_show else command, run_dir, marker), stdin=logger.stdout if logger else subprocess.DEVNULL,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=user.pw_dir, close_fds=True,
                                       preexec_fn=lambda: child_setup(mine + EXTRA_PROCESSES))
            streams = [Stream(process.stdout, 1), Stream(process.stderr, 2)]
            if logger:
                logger.stdout.close()
                streams.append(Stream(logger.stderr, 2, aside=True))
        outcome, counts["bytes"] = supervise(process, streams, args.timeout, args.max_output, watch)
        if outcome == "ok" and logger and process is not logger:
            log_pipeline_status(logger, counts)
    finally:
        if logger and logger.poll() is None:
            logger.kill()
        counts["left"] = kill_call(marker, CLEANUP_S)
        # Between fork and exec the child is not in the sandbox yet, so the marker does not find it. The wait ends: a
        # process the kernel cannot finish must not keep the wrapper.
        for child in (process, logger):
            if child:
                if child.poll() is None:
                    child.kill()
                try:
                    child.wait(timeout=CLEANUP_S)
                except subprocess.TimeoutExpired:
                    counts["left"] = max(counts["left"], 1)
                    # `log` and a child caught before its exec carry no marker, so the slot's file names them itself.
                    counts["stuck"] = {**counts.get("stuck", {}), child.pid: started(child.pid)}
    if outcome != "disconnected":
        # The slot stays taken these two seconds at most, whatever the caller does with the output.
        try:
            flush(streams, 2.0)
        except ConnectionError:
            outcome = "disconnected"
    if counts["left"]:
        return 70, "leftover", counts
    status = {"ok": process.returncode, "timeout": 124, "output-limit": 125, "memory-limit": 125, "disconnected": 125}[outcome]
    return 128 - status if status < 0 else status, outcome, counts


def log_pipeline_status(logger: subprocess.Popen, counts: dict) -> None:
    """As in any shell pipeline the exit status is the last command's. `log`'s diagnostics go to the caller's stderr, not
    down the pipe, and a failure of its own is named there and in the call log, so an empty result does not pass for one."""
    try:
        logger.wait(timeout=0.5)
    except subprocess.TimeoutExpired:
        return  # Still writing to a command that has seen enough (`| head`).
    error = logger.stderr.read(4096)
    if error:
        tell(error.decode("utf-8", "replace").rstrip("\n"))
    if logger.returncode not in (0, -signal.SIGPIPE):
        counts["log_status"] = logger.returncode
        tell(f"mini-ro: log show 自己失败了（退出码 {logger.returncode}），管道后面的命令没有拿到完整的日志")


def tell(text: str) -> None:
    """One message to the caller's stderr, given up after a second when nobody reads."""
    message = Stream(None, 2)
    message.pending = text.encode() + b"\n"
    try:
        os.set_blocking(2, False)
        flush([message], 1.0)
    except OSError:
        pass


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
        marker = f"mini-ro.{call}"
        slot = take_slot(args.state, args.slots, marker)
        run_dir.mkdir()
        status, outcome, counts = run(command, args, run_dir, marker)
        stuck = counts.pop("stuck", None)
        if stuck:
            record_call(slot, marker, stuck)
        if not counts["left"]:
            slot.truncate(0)
        slot.close()
        note = {"timeout": f"超过 {args.timeout} 秒，已停止", "output-limit": f"输出超过 {args.max_output} 字节，已截断并停止",
                "memory-limit": "命令占用的内存超过上限，已停止",
                "leftover": f"执行器出错：命令结束后还有 {counts['left']} 个进程杀不掉，它们退出之前这个并发槽停用"}.get(outcome, "")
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
        tell(f"mini-ro: {note}")
    return status


if __name__ == "__main__":
    # Not sys.exit: nothing is buffered, and the interpreter's own flush could wait for a caller that does not read.
    os._exit(main())
