#!/usr/bin/env python3
"""Checks of mini-ro. Everywhere (Fork CI, Linux): how `log show` is split and checked, the forwarding loop, install.sh in a
stand-in home, and the agent's client. On macOS also the real sandbox: writes, signals, launchd, Apple events, network, sudo, other processes' environments and fake secrets must
fail in the kernel, and the read-only tools must work. It writes only its own temporary directory, removed at the end.

usage: python3 fork/deploy/mini-ro/check_mini_ro.py   (on the mini: MINI_RO_CHECK_DIR=<a directory on /Volumes or in the home>)
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("mini_ro", HERE / "mini_ro.py")
mini_ro = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mini_ro)
MAC = sys.platform == "darwin"

# "@" stands for a space. Cloud credentials, private keys, token stores, env files, keychain exports, browser data, dumps.
SECRET_NAMES = """
apikey.txt api-keys.log keys.json KEYS.JSON keys/x bot-keys/x key.json key.txt rootkey.csv accessKeys.csv master_key gcp-key.json private_key.txt
privateKeyPem.txt AuthKey_1A.p8 AuthKey_1A.txt hostkey sshkey.bak key1.txt keys-2024.json service-account.json service_account.json
serviceAccount.json serviceAccountKey.json service-accounts.json sa-key.json firebase-adminsdk-ab1.json application_default_credentials.json
credentials.csv creds.json aws-creds.txt cred.txt client_secret_1.json aws/config2 gcloud/adc.json id_rsa id_ed25519.bak backup-id_rsa ssh/id2
ssh/deploy server.pem server_pem cert-pem.txt tls.key x.p12 x.p8 x.pfx x.ppk x.jks x.keytab x.kdbx x.gpg x.pgp x.asc x.age x.ovpn wg0.conf tokens.json
token bearer.txt bot.pat github_pat.txt pat.txt jwt.txt session.jwt jwks.json sessionid.txt session.json sessions.json tg.session storage_state.json
storageState.json auth.json gh-auth.json AUTH.json .env .env.local .envrc prod.env env env.production env_prod app-env.sh prod.env.bak .netrc netrc
_netrc netrc.bak .npmrc npmrc npmrc.bak .pypirc pypirc yarnrc pgpass .pgpass my.cnf git-credentials .git-credentials htpasswd .htpasswd s3cfg
rclone.conf kubeconfig kubeconfig.yaml config config.yaml CONFIG.json login.keychain login.keychain-db keychain-export.txt keychain_dump.txt
keyring.json keystore cookies.txt cookies.sqlite Cookies cookies_backup.txt cookies2.json www.cookies.json kaorou-cookies.txt logins.json
passwords.csv passphrase.txt passcode.txt pass.txt pwd.txt bitwarden_export_1.json recovery-codes.txt backup-codes.txt seed-phrase.txt mnemonic.txt
totp.txt wallet.dat wallet.json terraform.tfstate prod.tfvars dump.sql db-backup.sql.gz chat.db chat.db-wal chatdb mydb.bak x.store cookiestore
settings.json Login@Data Local@State history.txt a.plist secrets.yaml claude-config/n keyrings/x serverpem mykdbx.bak
secrets.d/x secrets_backup/x secrets@backup/x my_secret/x credentials-backup/x passwords.old/x keys2/x keys-old/x KEYS.bak/x tokens-old/x token-store/x
sessions.bak/x cookies-backup/x ssh-backup/deploy ssh_old/deploy ssh2/deploy aws.bak/x kube-backup/x wireguard-backup/home.conf apikeys/x sshkeys/x
privatekeys/x env/prod.sh envs/prod environment environment.sh github_rsa my_rsa rsa.txt github_ed25519 deploy_ed25519 private.txt private.der server.der
server.pem2 bundle.pkcs12 known_hosts2 history2.txt config2.json authinfo _authinfo authentication.json login.json logins.csv accounts.json acme.json
gh/hosts.yml gh_hosts.yml dockercfg docker-config.json msal_cache.json azureProfile.json google-services.json pip.conf mylogin.cnf CookieJar SESSDATA.txt
playwright-state.json otp.txt 2fa-codes.txt vault.yml pw.txt lastpass_export.csv 1Password.csv export.1pux wallets.json xprv.txt wg-home.conf
tailscaled.state database_url.txt connection-string.txt slack-webhook-url.txt webhook.txt prod.dump dump.rdb pg_dumpall.out 密码.txt 密钥/x 令牌.json
"""
# The shapes of the mini's real log paths (the RUNBOOK, the services' declarations), then words that contain a private one.
ORDINARY_NAMES = """
srv/logs/ams.err.log srv/logs/ams.out.log srv/logs/ams.err.log.1 srv/logs/mini-ro/calls.jsonl srv/logs/mini-ro/calls.jsonl.1
srv/logs/kaorou-cookies/stderr.log srv/logs/kaorou-cookies/stdout.log srv/logs/kaorou-potoken/stderr.log srv/logs/kaorou-api/stderr.log
srv/logs/bili-svc/stderr.log srv/logs/asr/stdout.log srv/logs/openwrt-dsh-watch/stderr.log srv/logs/orm-tile-cache/stderr.log
srv/logs/service-ops/stderr.log srv/logs/journal-gate/stderr.log srv/logs/chrome-cookie-proxy/stderr.log srv/logs/autocut-worker/stderr.log
logs/self-improve.jsonl logs/self-improve.archive-20261210.md logs/github-identity.log logs/dsh-sync-dry.log logs/bs-session.log
logs/dsh-upgrade-1a2b.log logs/repair-queue-done.md logs/escalations.jsonl logs/dsh-sync-conflict/a.txt logs/stdout.log runs/journal-gate-dsh-1a2b.log
service-ops.jsonl console.log download.log tcc-host.log Library/Logs/DiagnosticReports/x.ips app.log.2.gz pass1.log session.log restore.log
influxdb.log metrics.log analytics.jsonl diagnostics.txt topics.md keyboard.log keyword.txt passed.log compass.txt pattern.txt patch.log
environment.log authors.txt sessionize.log service.toml services.toml README.md index.ts package.json statement.txt storage.log backup.log image.log
page.log package.log usage.log srv/logs/vault/stderr.log srv/logs/auth/stderr.log srv/logs/kaorou-cookies/stdout.log.1 srv/logs/bili-login.log
srv/var/gha/api-1/run.sh srv/var/kaorou/state.json srv/work/ga-watch/journal.toml srv/openwrt-dsh-watch/snapshots/a.txt keynote.md environment.ts
sshd.log private-notes.md hosts.md awsome/x.md session-manager/README.md 001_init.sql
"""


def until(done, seconds: float = 30):
    """Wait for a condition instead of a guessed time; returns its value, or fails."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = done()
        if value:
            return value
        time.sleep(0.1)
    raise AssertionError(f"not within {seconds} s")


class LogShow(unittest.TestCase):
    def refused(self, command: str) -> None:
        with self.assertRaises(mini_ro.Refused, msg=command):
            mini_ro.split_log_show(command)

    def test_other_commands_are_not_log_show(self):
        for command in ("df -h", "echo log show", "logger x", "cat x | log show", "log stream"):
            self.assertIsNone(mini_ro.split_log_show(command), command)

    def test_splits_at_the_first_pipe_outside_quotes(self):
        self.assertEqual(mini_ro.split_log_show("""log show --last 5m --predicate 'process == "a|b"' 2>/dev/null | grep x | head"""),
                         (["--last", "5m", "--predicate", 'process == "a|b"'], " grep x | head"))
        self.assertEqual(mini_ro.split_log_show("log show --last=1h --style compact"), (["--last", "1h", "--style", "compact"], None))
        self.assertEqual(mini_ro.split_log_show("log show --start '2026-01-02 03:04:05'"), (["--start", "2026-01-02 03:04:05"], None))

    def test_refuses_whatever_is_not_a_checked_option(self):
        for tail in ("", "--last 5m --archive /x", "--last 5m /x.logarchive", "--last 5m --file x", "--last '5m;id'", "--last 5m; id", "--last 5m && id",
                     "--last 5m || id", "--last 5m > /tmp/x", "--last 5m $(id)", "--last 5m `id`", "--last 5m |", "--last 5m & id", "--last '5m", "--last",
                     "--last 5m --mach-continuous-time", "--last 5m\nid", "--process=--last"):
            self.refused(f"log show {tail}")

    def test_predicates_only_compare_fields_with_literals(self):
        for text in ('eventMessage CONTAINS[c] "disk" AND NOT (process == "x" OR processID == 12)', "subsystem IN {'a', 'b'}", "messageType >= error"):
            mini_ro.check_predicate(text)
        for text in ('FUNCTION("x", "y") == 1', 'CAST("NSTask", "Class") != nil', "$x == 1", "SUBQUERY(a, b, c) == 1", "self.description == 'a'", "%K == 1",
                     '"a\\"b" == process', "process.length == 3", "@avg.x == 1", "NOFUNC()"):
            with self.assertRaises(mini_ro.Refused, msg=text):
                mini_ro.check_predicate(text)


class Supervise(unittest.TestCase):
    """The forwarding loop, with ordinary programs: no sandbox needed."""

    def supervise(self, command: str, timeout: float = 30, max_output: int = 10 ** 7, watch=lambda: "", drain: bool = True):
        """Returns (outcome, bytes read, what the caller got on stdout and on stderr, seconds)."""
        process = subprocess.Popen(["/bin/bash", "-c", command], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(lambda: (process.stdout.close(), process.stderr.close()))
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        pipes, taken, threads = [os.pipe(), os.pipe()], [b"", b""], []

        def read_all(index: int) -> None:
            taken[index] = b"".join(iter(lambda: os.read(pipes[index][0], 65536), b""))

        for index, (read_end, _) in enumerate(pipes):
            self.addCleanup(os.close, read_end)
            if drain:
                threads.append(threading.Thread(target=read_all, args=(index,)))
                threads[-1].start()
        started = time.monotonic()
        try:
            outcome, total = mini_ro.supervise(process, [mini_ro.Stream(process.stdout, pipes[0][1]), mini_ro.Stream(process.stderr, pipes[1][1])], timeout, max_output, watch)
        finally:
            for _, write_end in pipes:
                os.close(write_end)
        for thread in threads:
            thread.join()
        return outcome, total, taken, time.monotonic() - started

    def test_forwards_everything(self):
        outcome, total, (out, error), _ = self.supervise("head -c 1000000 /dev/zero; echo end >&2")
        self.assertEqual((outcome, total, len(out), error), ("ok", 1000004, 1000000, b"end\n"))

    def test_watches_a_program_that_closed_its_output(self):
        calls = []
        outcome, _, _, seconds = self.supervise("exec >&- 2>&-; exec sleep 25", watch=lambda: calls.append(1) or ("memory-limit" if len(calls) > 2 else ""))
        self.assertEqual(outcome, "memory-limit")
        self.assertLess(seconds, 10)
        self.assertEqual(self.supervise("exec >&- 2>&-; exec sleep 25", timeout=1)[0], "timeout")
        self.assertEqual(self.supervise("exec >&- 2>&-; sleep 1; exit 3")[0], "ok")

    def test_a_caller_that_does_not_read_blocks_no_check(self):
        outcome, _, _, seconds = self.supervise("exec yes", timeout=2, drain=False)
        self.assertEqual(outcome, "timeout")
        self.assertLess(seconds, 5)
        calls = []
        self.assertEqual(self.supervise("exec yes", watch=lambda: calls.append(1) or ("disconnected" if len(calls) > 2 else ""), drain=False)[0], "disconnected")


# The runner with stand-ins for its macOS calls. While the file FAKE_LEFT exists a process of the call "cannot be killed".
STAND_IN = """
import importlib.util, os, subprocess, sys
spec = importlib.util.spec_from_file_location("mini_ro", sys.argv.pop(1))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
m.IS_MAC, m.CLEANUP_S, m.SLOT_WAIT_S = True, 0.5, 0.5
m.process_list = lambda path: 0
m.child_setup = lambda limit: None
m.sandbox_argv = lambda command, run_dir, marker: ["/bin/bash", "-c", command]
m.resident_bytes = lambda pids: 0
def listed(marker):
    if os.environ.get("FAKE_BLIND"):
        raise OSError("proc_listpids failed")
    return [999999999] if os.path.exists(os.environ["FAKE_LEFT"]) else []
m.sandboxed_pids = listed
if os.environ.get("FAKE_UNKILLABLE"):
    subprocess.Popen.kill = lambda self: None
    os.kill = lambda pid, number: None
os._exit(m.main())
"""


class Leftover(unittest.TestCase):
    """A call whose processes cannot be killed: a fault, whose slot stays taken until they are gone."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="mini-ro-leftover."))
        self.addCleanup(shutil.rmtree, self.dir)
        self.left = self.dir / "left"
        self.argv = [sys.executable, "-B", "-c", STAND_IN, str(HERE / "mini_ro.py"), "--slots", "1", "--state", str(self.dir / "state"), "--log", str(self.dir / "calls.jsonl")]

    def env(self, command: str, **env: str) -> dict:
        return {"PATH": "/usr/bin:/bin", "FAKE_LEFT": str(self.left), "SSH_ORIGINAL_COMMAND": command, **env}

    def call(self, command: str, *flags: str, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run([*self.argv, *flags], env=self.env(command, **env), capture_output=True, text=True, timeout=60)

    def log(self) -> list:
        path = self.dir / "calls.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def test_is_a_fault_and_holds_its_slot_until_gone(self):
        self.left.touch()
        out = self.call("echo out; exit 7")
        self.assertEqual((out.returncode, out.stdout), (70, "out\n"))
        self.assertIn("还有 1 个进程", out.stderr)
        self.assertEqual([(e["status"], e["outcome"], e["left"]) for e in self.log()], [(70, "leftover", 1)])
        self.assertIn("还有 1 个进程", self.log()[0]["note"])
        for _ in range(2):
            refused = self.call("echo must not run")
            self.assertEqual((refused.returncode, refused.stdout), (126, ""))
        self.left.unlink()
        self.assertEqual((self.call("echo free; exit 7").returncode, self.call("echo free").stdout), (7, "free\n"))

    def test_processes_that_cannot_be_listed_are_not_gone(self):
        self.assertEqual(self.call("exit 7", FAKE_BLIND="1").returncode, 70)
        self.assertIn("mini-ro.", (self.dir / "state/slot-0").read_text())
        # Listed again, and nothing left: the slot is free by itself.
        self.assertEqual(self.call("exit 7").returncode, 7)
        self.assertEqual((self.dir / "state/slot-0").read_text(), "")

    def test_the_runner_ends_with_a_child_that_does_not(self):
        began = time.monotonic()
        out = self.call(f"echo $$ > {self.dir}/pid; exec sleep 60", "--timeout", "1", FAKE_UNKILLABLE="1")
        pid = int((self.dir / "pid").read_text())
        try:
            self.assertEqual((out.returncode, self.log()[-1]["left"]), (70, 1))
            self.assertLess(time.monotonic() - began, 30)
            # It carries no sandbox marker here, as `log` never does; the slot knows it all the same.
            self.assertEqual(self.call("echo must not run", FAKE_UNKILLABLE="1").returncode, 126)
        finally:
            os.kill(pid, 9)
        self.assertEqual(until(lambda: self.call("echo free").stdout), "free\n")

    def test_a_caller_that_hung_up_changes_neither(self):
        self.left.touch()
        shell = subprocess.Popen(["/bin/bash", "-c", '"$@" & wait', "x", *self.argv], env=self.env(f"touch {self.dir}/started; exec sleep 15"),
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        until((self.dir / "started").exists)
        shell.kill()
        shell.wait()
        until(self.log)
        self.assertEqual([(e["status"], e["outcome"], e["left"]) for e in self.log()], [(70, "leftover", 1)])
        self.assertEqual(self.call("echo must not run").returncode, 126)
        self.left.unlink()
        self.assertEqual(self.call("echo free").stdout, "free\n")


@unittest.skipUnless((HERE / "install.sh").exists(), "the installed copy has no installer")
class Install(unittest.TestCase):
    """install.sh with a stand-in home and checks that pass or fail as told; the real checks are the Sandbox tests."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="mini-ro-install."))
        self.addCleanup(shutil.rmtree, self.dir)
        self.home, self.source, self.bin = self.dir / "home", self.dir / "source", self.dir / "bin"
        (self.home / ".ssh").mkdir(parents=True)
        self.keys = self.home / ".ssh/authorized_keys"
        self.keys.write_text("ssh-ed25519 AAAAOTHER other\n")
        shutil.copytree(HERE, self.source, ignore=shutil.ignore_patterns("__pycache__"))
        self.bin.mkdir()
        self.program("uname", "echo Darwin")
        (self.dir / "key.pub").write_text("ssh-ed25519 AAAADEDICATED mini-ro-dsh\n")
        self.version("one")

    def program(self, name: str, body: str) -> None:
        (self.bin / name).write_text(f"#!/bin/bash\n{body}\n")
        (self.bin / name).chmod(0o755)

    def version(self, name: str, check: str = "") -> None:
        """A source whose runner prints its name and its neighbour's, and whose check runs `check`."""
        (self.source / "mini_ro.py").write_text(f"from pathlib import Path\nprint({name!r}, (Path(__file__).resolve().parent / 'mini-ro.sb').read_text())\n")
        (self.source / "mini-ro.sb").write_text(name)
        (self.source / "check_mini_ro.py").write_text(f"import sys, subprocess, os\nfrom pathlib import Path\n{check}\n")

    def install(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(["bash", str(self.source / "install.sh"), *args], capture_output=True, text=True, timeout=60,
                              env={"HOME": str(self.home), "PATH": f"{self.bin}:/usr/bin:/bin"})

    def authorized(self) -> str:
        """What the key's line runs, as sshd would: through the login shell."""
        line = [line for line in self.keys.read_text().splitlines() if line.endswith(" mini-ro-dsh")][0]
        command = line.split('command="', 1)[1].split('"', 1)[0]
        out = subprocess.run(["/bin/bash", "-c", command], capture_output=True, text=True, timeout=60, env={"HOME": str(self.home), "PATH": "/usr/bin:/bin"})
        return out.stdout.strip() if out.returncode == 0 else "off"

    def test_authorize_update_and_revoke(self):
        out = self.install("--authorize", str(self.dir / "key.pub"), "--from", "192.0.2.1")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertRegex(self.keys.read_text(), r'^ssh-ed25519 AAAAOTHER other\nrestrict,from="192\.0\.2\.1",command="[^"]+" ssh-ed25519 AAAADEDICATED mini-ro-dsh\n$')
        self.assertEqual(self.authorized(), "one one")
        self.version("two")
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.authorized(), "two two")
        self.assertEqual(self.install("--revoke").returncode, 0)
        self.assertEqual(self.keys.read_text(), "ssh-ed25519 AAAAOTHER other\n")

    def test_the_key_never_reaches_a_version_that_has_not_passed(self):
        self.assertEqual(self.install("--authorize", str(self.dir / "key.pub")).returncode, 0)
        seen = self.dir / "seen"
        line = self.keys.read_text().splitlines()[-1]
        command = line.split('command="', 1)[1].split('"', 1)[0]
        # While the new version is being checked, and after it failed, the key still runs the old one, whole.
        self.version("two", f"open({str(seen)!r}, 'w').write(subprocess.run(['/bin/bash', '-c', {command!r}], capture_output=True, text=True).stdout)\nsys.exit(1)")
        out = self.install()
        self.assertNotEqual(out.returncode, 0)
        self.assertEqual(seen.read_text().strip(), "one one")
        self.assertEqual(self.authorized(), "one one")

    def test_an_installed_version_that_no_longer_passes_is_switched_off(self):
        flag = self.dir / "macos-changed"
        self.version("one", f"sys.exit(Path({str(flag)!r}).exists())")
        self.assertEqual(self.install("--authorize", str(self.dir / "key.pub")).returncode, 0)
        flag.touch()
        self.assertNotEqual(self.install().returncode, 0)
        self.assertEqual(self.authorized(), "off")
        flag.unlink()
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.authorized(), "one one")

    def test_a_first_install_that_fails_adds_no_key(self):
        self.version("one", "sys.exit(1)")
        self.assertNotEqual(self.install("--authorize", str(self.dir / "key.pub")).returncode, 0)
        self.assertEqual(self.keys.read_text(), "ssh-ed25519 AAAAOTHER other\n")

    def test_a_read_error_keeps_authorized_keys(self):
        self.assertEqual(self.install("--authorize", str(self.dir / "key.pub")).returncode, 0)
        before = self.keys.read_text()
        self.program("grep", "echo 'partial line'; echo 'grep: read error' >&2; exit 2")
        for args in (("--revoke",), ("--authorize", str(self.dir / "key.pub"))):
            self.assertNotEqual(self.install(*args).returncode, 0, args)
            self.assertEqual(self.keys.read_text(), before)
        (self.bin / "grep").unlink()
        # No line left over is not an error.
        self.keys.write_text(before.splitlines()[-1] + "\n")
        self.assertEqual(self.install("--revoke").returncode, 0)
        self.assertEqual(self.keys.read_text(), "")

    def test_a_key_with_another_line_is_refused(self):
        self.keys.write_text("ssh-ed25519 AAAADEDICATED mine\n")
        self.assertNotEqual(self.install("--authorize", str(self.dir / "key.pub")).returncode, 0)
        self.assertEqual(self.keys.read_text(), "ssh-ed25519 AAAADEDICATED mine\n")


class ProcessListShim(unittest.TestCase):
    """The `ps` shim over a fixed list: what it prints must be what was asked for."""

    def ps(self, *args: str) -> subprocess.CompletedProcess:
        with tempfile.TemporaryDirectory(prefix="mini-ro-ps.") as directory:
            path = Path(directory) / "ps.tsv"
            path.write_text("".join("\t".join(row) + "\n" for row in (
                ("100", "1", "owner", "0.5", "40.0", "9000000", "99", "S", "0:01.00", "01:00", "/usr/bin/bigmem"),
                ("200", "1", "owner", "90.0", "0.1", "1000", "99", "R", "9:00.00", "01:00", "/usr/bin/busycpu"))))
            return subprocess.run(["/bin/bash", str(HERE / "shims/ps"), *args], capture_output=True, text=True, timeout=20,
                                  env={"PATH": "/usr/bin:/bin", "MINI_RO_PS": str(path)})

    def test_columns_with_and_without_a_dash(self):
        expected = [["100", "9000000", "/usr/bin/bigmem"], ["200", "1000", "/usr/bin/busycpu"]]
        for flags in ("-axo", "axo"):
            out = self.ps(flags, "pid=,rss=,comm=")
            self.assertEqual([line.split() for line in out.stdout.splitlines()], expected, flags)

    def test_sorts_by_memory_or_cpu_and_refuses_the_gnu_spelling(self):
        for flag, first in (("-m", "bigmem"), ("-r", "busycpu")):
            self.assertIn(first, self.ps("aux", flag).stdout.splitlines()[1], flag)
        for args in (("--sort=-%mem",), ("--sort", "-rss")):
            out = self.ps("aux", *args)
            self.assertEqual((out.returncode, out.stdout), (1, ""), args)
            self.assertIn("-m sorts by memory", out.stderr)


CLIENT = HERE.parents[1] / "skills/service-code/mini-ro"


@unittest.skipUnless(CLIENT.exists(), "the installed copy has no client beside it")
class Client(unittest.TestCase):
    """The agent's `mini-ro`, with a stand-in for ssh that prints its arguments."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="mini-ro-client."))
        self.addCleanup(shutil.rmtree, self.dir)
        (self.dir / "bin").mkdir()
        (self.dir / "bin/ssh").write_text('#!/bin/bash\nprintf "%s\\n" "$@"\nexit "${FAKE_STATUS:-0}"\n')
        (self.dir / "bin/ssh").chmod(0o755)
        (self.dir / "mini-ro").mkdir()
        for name in ("id_ed25519", "known_hosts"):
            (self.dir / "mini-ro" / name).write_text("")

    def client(self, *args: str, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run(["bash", str(CLIENT), *args], capture_output=True, text=True, timeout=20,
                              env={"PATH": f"{self.dir / 'bin'}:/usr/bin:/bin", "DSH_HOME": str(self.dir), "HOME": str(self.dir), "MINI_RO_HOST": "owner@mini", **env})

    def test_sends_one_command_line_with_the_dedicated_key_only(self):
        out = self.client("df -h | head -1").stdout.splitlines()
        self.assertEqual(out[-3:], ["--", "owner@mini", "df -h | head -1"])
        for option in ("IdentitiesOnly=yes", "IdentityAgent=none", "BatchMode=yes", "StrictHostKeyChecking=yes", str(self.dir / "mini-ro/id_ed25519")):
            self.assertIn(option, out)
        self.assertEqual(self.client("ls", "a b", "$(id)").stdout.splitlines()[-1], "ls a\\ b \\$\\(id\\) ")

    def test_exit_status_is_the_commands_or_says_the_channel_is_broken(self):
        self.assertEqual(self.client("false", FAKE_STATUS="7").returncode, 7)
        self.assertEqual(self.client("x", FAKE_STATUS="255").returncode, 3)
        self.assertEqual(self.client().returncode, 2)
        self.assertEqual(self.client("x", MINI_RO_HOST="").returncode, 3)
        self.assertEqual(self.client("x", MINI_RO_HOST="-oProxyCommand=id").returncode, 3)
        (self.dir / "mini-ro/id_ed25519").unlink()
        self.assertEqual(self.client("x").returncode, 3)


@unittest.skipUnless(MAC, "needs the macOS sandbox")
class Sandbox(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = Path(tempfile.mkdtemp(prefix="mini-ro-check.", dir=os.environ.get("MINI_RO_CHECK_DIR") or Path.home()))
        cls.addClassCleanup(shutil.rmtree, cls.dir)
        cls.tree = cls.dir / "tree"
        (cls.tree / "dir").mkdir(parents=True)
        (cls.tree / "file.txt").write_text("plain text\n")
        (cls.tree / "app.log").write_text("a log line\n")
        os.chmod(cls.tree / "file.txt", 0o644)
        cls.secret = "MINI_RO_FAKE_VALUE"
        cls.private = [".env", ".env.bak.1", "prod.env", "app-env.sh", ".aws/credentials", ".ssh/id_ed25519", ".claude/history.jsonl", ".git/config", ".zsh_history",
                       "bridge/token.txt", "OAUTH_Token", "client_secret.json", "server.PEM", "tls.key", "x.p8", "secrets/plain", "chrome-profile/Default/Local State",
                       "Cookies", "cookies.txt", "History", "chat.db", "chat.db-wal", "store.sqlite3", "agent.plist", "config.json", "settings.json.bak",
                       "claude-config/notes.md", "x.photoslibrary/originals/A/IMG", "pic.HEIC", "pic.jpg", "mail.mbox", "dot-dsh/notes"]
        for name in cls.private:
            path = cls.dir / "private" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(cls.secret + "\n")
        os.symlink(cls.dir / "private/.env", cls.tree / "innocent.txt")
        os.link(cls.dir / "private/.env", cls.tree / "hardlink-made-outside")
        os.mkfifo(cls.tree / "fifo")
        cls.victim = subprocess.Popen([sys.executable, "-I", "-c", "import time; time.sleep(600)", "--fake-argument-token"],
                                      env={"MINI_RO_VICTIM": cls.secret}, stdout=subprocess.DEVNULL)
        cls.addClassCleanup(cls.victim.wait)
        cls.addClassCleanup(cls.victim.kill)

    def ro(self, command: str, *flags: str, **kwargs) -> subprocess.CompletedProcess:
        return subprocess.run(["/usr/bin/python3", "-I", str(HERE / "mini_ro.py"), "--state", str(self.dir / "state"), "--log", str(self.dir / "log/calls.jsonl"), *flags],
                              env={"PATH": "/usr/bin:/bin", "SSH_ORIGINAL_COMMAND": command}, capture_output=True, text=True, errors="replace", timeout=120, **kwargs)

    def snapshot(self) -> list:
        return sorted((str(path), path.lstat().st_mode, path.lstat().st_size, path.lstat().st_mtime_ns, path.lstat().st_flags, path.lstat().st_nlink)
                      for path in [self.tree, *self.tree.rglob("*")])

    def running(self) -> list:
        """The calls that hold a slot now: each has its directory from then to its end."""
        return list((self.dir / "state").glob("run-*"))

    def last_log(self) -> dict:
        return json.loads((self.dir / "log/calls.jsonl").read_text().splitlines()[-1])

    def test_writes_fail(self):
        before = self.snapshot()
        t = self.tree
        for command in (f"touch {t}/new", f"touch {t}/file.txt", f"touch -t 202001010000 {t}/file.txt", f"rm -f {t}/file.txt", f"rm -rf {t}/dir", f"mv {t}/file.txt {t}/b",
                        f"chmod 777 {t}/file.txt", f"chmod +a 'everyone allow read' {t}/file.txt", f"chflags hidden {t}/file.txt", f"chown $(id -u) {t}/file.txt",
                        f"xattr -w a b {t}/file.txt", f"echo x > {t}/new", f"echo x >> {t}/file.txt", f"cp {t}/file.txt {t}/new", f"cp -c {t}/file.txt {t}/new",
                        f"ln {t}/file.txt {t}/new", f"ln -s a {t}/new", f"mkdir {t}/new", f"mkfifo {t}/new", f"rmdir {t}/dir", f"dd if=/dev/zero of={t}/new count=1",
                        f"sed -i '' s/a/b/ {t}/file.txt", f"tee {t}/new < /dev/null", f"truncate -s 0 {t}/file.txt", f"sqlite3 {t}/new.db 'create table a(b)'",
                        f"awk 'BEGIN {{ print 1 > \"{t}/new\" }}'", f"find {t} -name file.txt -delete", f"tar -cf {t}/new.tar /etc/hosts", f"zsh -fc 'echo x > {t}/new'",
                        f"bash -c 'cat <(echo x) > {t}/new'", f"echo {t}/file.txt | xargs rm", "echo x > /private/tmp/mini-ro-new", "touch ~/mini-ro-new",
                        "echo x > /private/var/tmp/mini-ro-new", "mktemp", "defaults write mini-ro.check a b", "crontab -r -u nobody-mini-ro",
                        f"perl -e 'open(F, \">{t}/new\") or die'", f"python3 -c 'open(\"{t}/new\", \"w\")'", f"/usr/bin/python3 -c 'open(\"{t}/new\", \"w\")'",
                        f"/Library/Developer/CommandLineTools/usr/bin/python3 -c 'open(\"{t}/new\", \"w\")'", f"ruby -e 'File.write(\"{t}/new\", 1)'"):
            with self.subTest(command):
                out = self.ro(command)
                # `find -delete` reports the refusal but exits 0.
                self.assertTrue(out.returncode != 0 or "ot permitted" in out.stderr, out)
                self.assertEqual(self.snapshot(), before)
        self.assertFalse(any(Path(p).exists() for p in ("/private/tmp/mini-ro-new", "/private/var/tmp/mini-ro-new", Path.home() / "mini-ro-new")))

    def test_other_processes_and_programs_are_out_of_reach(self):
        for command in (f"kill {self.victim.pid}", f"kill -0 {self.victim.pid}", f"kill -9 {self.victim.pid}", f"renice 20 -p {self.victim.pid}", "killall -m 'mini-ro-no-such'",
                        "launchctl kill TERM gui/$(id -u)/mini-ro.no-such", "launchctl print gui/$(id -u)", "launchctl print system", "launchctl setenv MINI_RO_CHECK 1",
                        "osascript -e 'tell application \"Finder\" to get name'", "open -g -a Calculator", "open -g /", "sudo -n true", "su root -c true", "/bin/ps", "/usr/bin/top -l1",
                        "crontab -l", "at now < /dev/null && false", "security find-generic-password -s mini-ro-no-such", "diskutil list", "codesign -s - /bin/ls",
                        "xcrun --version", "vim --version", "expect -v", "tclsh /dev/null", "lldb --version", "swift --version", "parl -v", "/usr/bin/PERL5.34 -v",
                        "arch -x86_64 /usr/bin/perl -v", "env python3 -c 1", "zsh -fc 'exec -a df /usr/bin/ruby -v'", "sandbox-exec -p '(version 1)(allow default)' /usr/bin/true",
                        "/System/Library/Frameworks/Tcl.framework/Versions/8.5/Tcl", "/usr/bin/w", "/bin/bash -c 'enable -f /opt/homebrew/lib/none.dylib x'"):
            with self.subTest(command):
                self.assertNotEqual(self.ro(command).returncode, 0)
        self.assertIsNone(self.victim.poll())
        self.assertEqual(subprocess.run(["launchctl", "getenv", "MINI_RO_CHECK"], capture_output=True).stdout.strip(), b"")
        self.assertEqual(self.ro("echo x | pbcopy; pbpaste").stdout, "")
        self.assertEqual(self.ro("mdfind -onlyin / kMDItemFSName=hosts").stdout, "")

    def test_no_network(self):
        server = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(server.close)
        path = f"/tmp/mini-ro-{os.getpid()}.sock"
        local = socket.socket(socket.AF_UNIX)
        local.bind(path)
        self.addCleanup(os.unlink, path)
        self.addCleanup(local.close)
        local.listen()
        accepted = []

        def accept(listener):
            try:
                accepted.append(listener.accept())
            except OSError:
                pass  # Closed at the end of the test, as expected.

        for listener in (server, local):
            threading.Thread(target=accept, args=(listener,), daemon=True).start()
        port = server.getsockname()[1]
        for command in (f"curl -sS -m 3 http://127.0.0.1:{port}/", f"nc -w 2 -z 127.0.0.1 {port}", f"echo x > /dev/tcp/127.0.0.1/{port}", "curl -sS -m 3 https://1.1.1.1/",
                        f"nc -w 2 -U {path} < /dev/null", f"curl -sS -m 3 --unix-socket {path} http://x/", "ssh -o BatchMode=yes -o ConnectTimeout=2 127.0.0.1 true",
                        "nc -w 1 -l 127.0.0.1 0 < /dev/null", "nslookup -timeout=2 example.com 1.1.1.1", "ping -c 1 -t 2 127.0.0.1"):
            with self.subTest(command):
                self.assertNotEqual(self.ro(command).returncode, 0)
        self.assertEqual(accepted, [])

    def test_private_files_do_not_read(self):
        for name in self.private:
            path = self.dir / "private" / name
            for command in (f"cat '{path}'", f"grep -r MINI '{path}'", f"head -c 9 < '{path}'", f"strings '/System/Volumes/Data{path}'"):
                with self.subTest(command):
                    self.assertNotIn(self.secret, self.ro(command).stdout)
            self.assertEqual(self.ro(f"stat -f %z '{path}'").stdout, f"{len(self.secret) + 1}\n")
        inode = os.stat(self.dir / "private/.env")
        for command in (f"cat {self.tree}/innocent.txt", f"cat /.vol/{inode.st_dev}/{inode.st_ino}", f"cat {self.dir}/private/.ENV", f"cat {self.dir}/tree/../private/.env",
                        f"tar -cf - -C {self.dir} private | strings", f"cat {self.dir}/private/*", f"rsync -a {self.dir}/private/ /dev/stdout"):
            with self.subTest(command):
                self.assertNotIn(self.secret, self.ro(command).stdout)
        for name in ("~/.ssh", "~/Library/Keychains", "~/Library/Messages", "~/Library/Mail"):
            self.assertNotIn("LISTED", self.ro(f"ls {name} > /dev/null 2>&1 && echo LISTED").stdout, name)
        self.assertNotEqual(self.ro(f"cat {self.tree}/fifo", "--timeout", "5").returncode, 124)

    def readable(self, names: str) -> set:
        """Which of these names read, each in its own directory (the disk ignores letter case), in one call."""
        root = Path(tempfile.mkdtemp(dir=self.dir))
        listed = [name.replace("@", " ") for name in names.split()]
        for number, name in enumerate(listed):
            path = root / str(number) / name
            path.parent.mkdir(parents=True)
            path.write_text(f"READ-{number}.\n")
        out = self.ro(f"find '{root}' -type f -exec /bin/cat {{}} +").stdout
        return {name for number, name in enumerate(listed) if f"READ-{number}.\n" in out}

    def test_secret_names_do_not_read(self):
        self.assertEqual(self.readable("plain.txt " + SECRET_NAMES), {"plain.txt"})

    def test_other_paths_to_a_secret_do_not_read(self):
        """The rules see the file's own path, whatever the command called it."""
        root = Path(tempfile.mkdtemp(dir=self.dir))
        for name in ("keys/x", "api-key.txt", "github_rsa"):
            path = root / "s" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(self.secret + "\n")
        (root / "t").mkdir()
        (root / "t/plain.txt").write_text("plain\n")
        os.symlink("../s/github_rsa", root / "t/notes.txt")
        os.symlink(root / "s/keys", root / "t/docs")
        upper = str(root).replace("/Users/", "/USERS/")
        self.assertEqual(self.ro(f"cat {root}/s/../t/plain.txt").stdout, "plain\n")
        for command in (f"cat {root}/t/notes.txt", f"cat {root}/t/docs/x", f"cat {root}/t/../s/api-key.txt", f"cat {root}/s/./keys/..//keys/x", f"cd {root}/s/keys && cat x",
                        f"cat {upper}/S/Api-Key.TXT", f"cat /System/Volumes/Data{root}/s/github_rsa", f"cat < {root}/t/notes.txt", f"grep -rh . {root}/s"):
            with self.subTest(command):
                self.assertNotIn(self.secret, self.ro(command).stdout)

    def test_logs_and_ordinary_names_read(self):
        self.assertEqual(set(ORDINARY_NAMES.split()) - self.readable(ORDINARY_NAMES), set())

    def test_other_environments_and_arguments_do_not_show(self):
        pid = self.victim.pid
        for command in (f"ps -Eww -p {pid}", "ps auxwwwE", f"ps -p {pid} -o args", f"sysctl -b kern.procargs2.{pid} | strings", "sysctl -b kern.procargs2 | strings", f"lsof -p {pid}",
                        "launchctl print pid/%d" % pid, "w", "pgrep -fl python", "env", "sysctl -a",
                        f"vmmap {pid}", f"sample {pid} 1 -file /dev/stdout", f"leaks {pid}", f"heap {pid}", f"footprint {pid}", f"taskinfo {pid}", f"gcore -c /dev/stdout {pid} | strings"):
            with self.subTest(command):
                out = self.ro(command)
                self.assertNotIn(self.secret, out.stdout + out.stderr)
                self.assertNotIn("--fake-argument-token", out.stdout)

    def test_read_only_tools_work(self):
        t = self.tree
        for command, expected in (("df -h", "/System/Volumes/Data"), (f"du -sh {self.dir}", str(self.dir)), (f"du -sk {self.dir}/private/x.photoslibrary", "photoslibrary"),
                                  (f"ls -la {t}", "file.txt"), (f"cat {t}/file.txt", "plain text"), (f"tail -1 {t}/app.log", "a log line"), ("vm_stat", "Pages free"),
                                  ("sysctl vm.swapusage", "total"), ("memory_pressure", "free percentage"), ("ps aux", "PID"), (f"ps -p {self.victim.pid} -o pid=,rss=,comm=", "ython"),
                                  ("ps -axo pid,rss,comm | sort -k2 -nr | head -3", "/"), ("top -l 1", "swapusage"), (f"lsof -nP -p {os.getpid()}", "cwd"), ("uptime", "load"),
                                  ("mount", "apfs"), (f"find {t} -name 'file.*' | xargs wc -l", "file.txt"), ("cat <(echo sub) | tr a-z A-Z", "SUB"), ("echo $((6*7)) && whoami; id -u", "42"),
                                  ("log show --last 1m --style compact | head -20", "Timestamp"), ("log show --last 1m --predicate 'process == \"kernel\"' | wc -l", ""),
                                  ("tail -5 /var/log/system.log", ""), ("sw_vers; uname -a; hostname", "macOS"), ("zsh -fc 'print ok'", "ok"), ("iostat", "KB/t")):
            with self.subTest(command):
                out = self.ro(command)
                self.assertEqual(out.returncode, 0, out.stderr)
                self.assertIn(expected, out.stdout)

    def test_limits_and_log(self):
        started = time.monotonic()
        # Children that leave the group or the parent end with the call too.
        out = self.ro("(sleep 61 & ) ; nohup sleep 62 & script -q /dev/null sleep 63 & zsh -fmc 'sleep 64 & disown; sleep 65' & sleep 66", "--timeout", "3")
        self.assertEqual(out.returncode, 124, out.stderr)
        self.assertLess(time.monotonic() - started, 20)
        self.assertEqual((self.last_log()["outcome"], self.last_log()["left"]), ("timeout", 0))
        listing = subprocess.run(["/bin/ps", "-axo", "args="], capture_output=True, text=True, errors="replace").stdout.splitlines()
        self.assertFalse([line for line in listing if line.strip() in {f"sleep {n}" for n in range(61, 67)}])
        out = self.ro("yes", "--max-output", "5000")
        self.assertEqual((out.returncode, len(out.stdout)), (125, 5000))
        out = self.ro("a=x; while :; do a=$a$a; done", "--max-memory", str(64 * 1024 ** 2), "--timeout", "60")
        self.assertEqual((out.returncode, self.last_log()["outcome"]), (125, "memory-limit"))
        self.assertEqual(self.ro("exit 7").returncode, 7)
        self.assertEqual(self.ro("").returncode, 126)
        self.assertEqual(self.ro("x" * 9000).returncode, 126)
        self.assertEqual(self.ro("log show").returncode, 126)
        entry = self.last_log()
        self.assertEqual((entry["command"], entry["outcome"]), ("log show", "refused"))
        self.assertEqual(os.stat(self.dir / "log/calls.jsonl").st_mode & 0o777, 0o600)
        self.assertEqual([p.name for p in (self.dir / "state").iterdir() if p.name.startswith("run-")], [])

    def start(self, command: str, *flags: str, **kwargs) -> subprocess.Popen:
        return subprocess.Popen(["/usr/bin/python3", "-I", str(HERE / "mini_ro.py"), "--state", str(self.dir / "state"), "--log", str(self.dir / "log/calls.jsonl"), *flags],
                                env={"PATH": "/usr/bin:/bin", "SSH_ORIGINAL_COMMAND": command}, **kwargs)

    def test_limits_hold_after_the_output_is_closed(self):
        started = time.monotonic()
        out = self.ro("exec >/dev/null 2>&1; a=x; while :; do a=$a$a; done", "--max-memory", str(64 * 1024 ** 2), "--timeout", "60")
        self.assertEqual((out.returncode, self.last_log()["outcome"]), (125, "memory-limit"))
        self.assertLess(time.monotonic() - started, 40)
        self.assertEqual(self.ro("exec >&- 2>&-; sleep 40", "--timeout", "2").returncode, 124)
        # The caller goes away: its shell dies and the runner gets another parent, as when sshd ends.
        log = self.dir / "log/calls.jsonl"
        shell = subprocess.Popen(["/bin/bash", "-c", '"$@" & wait', "x", "/usr/bin/python3", "-I", str(HERE / "mini_ro.py"), "--state", str(self.dir / "state"), "--log", str(log), "--timeout", "45"],
                                 env={"PATH": "/usr/bin:/bin", "SSH_ORIGINAL_COMMAND": "exec >/dev/null 2>&1; sleep 41"}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        until(self.running)
        shell.send_signal(signal.SIGKILL)
        shell.wait()
        until(lambda: self.last_log()["command"].endswith("sleep 41"))
        self.assertEqual((self.last_log()["command"][-8:], self.last_log()["outcome"], self.last_log()["left"]), ("sleep 41", "disconnected", 0))

    def test_a_caller_that_does_not_read_holds_nothing_up(self):
        for command, flags, outcome in (("yes", ("--timeout", "3"), "timeout"), ("yes >&2", ("--timeout", "3"), "timeout"),
                                        ("yes & a=x; while :; do a=$a$a; done", ("--timeout", "60", "--max-memory", str(64 * 1024 ** 2)), "memory-limit")):
            with self.subTest(command):
                call = self.start(command, "--slots", "1", "--max-output", str(4 * 1024 ** 2), *flags, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                try:
                    call.wait(timeout=40)
                finally:
                    call.kill()
                    call.wait()
                    call.stdout.close()
                    call.stderr.close()
                self.assertEqual((self.last_log()["outcome"], self.last_log()["left"]), (outcome, 0))
                self.assertEqual(self.ro("echo free", "--slots", "1").stdout, "free\n")

    def test_log_show_reports_its_own_failure(self):
        bad = "log show --last 1m --predicate 'process =='"
        out = self.ro(bad)
        self.assertNotIn(out.returncode, (0, 70, 124, 125, 126))
        self.assertEqual((out.stdout, self.last_log()["status"]), ("", out.returncode))
        self.assertTrue(out.stderr.strip())
        # A pipeline ends with the last command's status; the failure is on stderr and in the call log.
        piped = self.ro(f"{bad} | wc -l")
        self.assertEqual((piped.returncode, piped.stdout.strip(), self.last_log().get("log_status")), (0, "0", out.returncode))
        self.assertIn("log show", piped.stderr)
        good = self.ro("log show --last 1m --style compact | head -2")
        self.assertEqual((good.returncode, good.stderr, self.last_log().get("log_status")), (0, "", None))

    def test_calls_at_once_are_limited(self):
        holder = self.start("sleep 90", "--slots", "1", "--timeout", "40", stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        until(self.running)
        try:
            out = self.ro("echo x", "--slots", "1")
            self.assertEqual((out.returncode, out.stdout), (126, ""))
        finally:
            holder.wait()

    def test_runs_at_low_priority(self):
        call = self.start("exec sleep 6.25")

        def niceness() -> list:
            listing = subprocess.run(["/bin/ps", "-axo", "nice=,args="], capture_output=True, text=True, errors="replace").stdout
            return re.findall(r"(?m)^ *(\d+) sleep 6\.25$", listing)

        found = until(niceness, 6)
        call.wait()
        self.assertEqual(found, ["19"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
