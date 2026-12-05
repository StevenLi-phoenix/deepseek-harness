#!/usr/bin/python3
"""Per-profile GitHub identity for `gh` and git: the owner's login or the GitHub App's bot.

One script, three entry points chosen by the name it is called under:

* `gh` (`<DSH_HOME>/bin/gh`): finds the repository a gh command targets, asks the profile's identity map who acts
  there, and runs the real gh with an installation token (bot) or untouched (owner).
* `git-credential-github-identity` (git's credential helper for github.com, with `credential.useHttpPath=true`):
  answers a bot repository with an installation token and hands every other repository to `gh auth git-credential`.
* `github-identity.py token|resolve <owner/repo>`: prints the token or the identity, for checks and operators.

Calls that carry no repository (`gh api graphql`, `gh search`, `gh auth`) act as the owner.

The real gh is `DSH_REAL_GH` when set, else the first of `REAL_GH_CANDIDATES` that exists (Homebrew's on the mini,
Debian's in the container image), never this script.

The map is `<profile dir>/github-identity.json` (profile dir = `$DSH_PROFILE_DIR`, set by the host for shell calls,
else `<DSH_HOME>/profiles/event`): `{"app": {"id": N, "privateKey": "<file under DSH_HOME>"}, "default": "owner",
"bot": ["owner/repo", "org/*"]}`. A profile without the file acts as the owner everywhere. A repository the map
gives to the bot never falls back to the owner's login: a missing key, an uninstalled App, or a failed mint stops
the command with a message.

Tokens are cached under `<DSH_HOME>/github-identity/` (mode 600, refreshed five minutes before expiry) and never
printed except by `token`. Every resolution appends one line (time, repository, identity) to the log file.
"""
from __future__ import annotations

import base64
import fnmatch
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from typing import Optional

# Where the real gh lives: Homebrew on the mini, Debian's package in the container image. The host's shell tool passes
# no `DSH_*` variable to the commands it runs, so the agent's shell cannot rely on `DSH_REAL_GH`.
REAL_GH_CANDIDATES = ("/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh")
REFRESH_MARGIN_S = 300
API = "https://api.github.com"
REPO_RE = r"([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?"


class IdentityError(Exception):
    """A bot repository could not get its token; the caller must stop rather than act as the owner."""


def real_gh(env: Optional[dict] = None, candidates: tuple = REAL_GH_CANDIDATES, self_path: str = __file__) -> str:
    """The real gh: `DSH_REAL_GH` when set, else the first existing executable of `candidates`; never this script.

    Exits with a one-line message naming what was tried when there is none, or when `DSH_REAL_GH` names this script.
    """
    env = os.environ if env is None else env
    own = os.path.realpath(self_path)
    explicit = env.get("DSH_REAL_GH")
    if explicit:
        if os.path.realpath(explicit) == own:
            sys.exit(f"github-identity: DSH_REAL_GH={explicit} is this shim; set it to the gh binary itself")
        return explicit
    for candidate in candidates:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK) and os.path.realpath(candidate) != own:
            return candidate
    sys.exit(f"github-identity: no gh found at {', '.join(candidates)}; install gh there or set DSH_REAL_GH to its path")


def dsh_home() -> str:
    return os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")


def profile_dir() -> str:
    return os.environ.get("DSH_PROFILE_DIR") or os.path.join(dsh_home(), "profiles", "event")


def load_map(directory: Optional[str] = None) -> Optional[dict]:
    """The profile's identity map, or None when the profile has none (owner everywhere)."""
    path = os.path.join(directory or profile_dir(), "github-identity.json")
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return None


def resolve(identity_map: Optional[dict], repo: Optional[str]) -> str:
    """'bot' when the map gives `repo` ('owner/name') to the bot, else the map's default ('owner')."""
    if identity_map is None or repo is None:
        return "owner"
    name = repo.lower()
    if any(fnmatch.fnmatchcase(name, pattern.lower()) for pattern in identity_map.get("bot", [])):
        return "bot"
    return identity_map.get("default", "owner")


def repo_from_url(text: str) -> Optional[str]:
    """'owner/name' from a github.com URL or scp-style remote, else None."""
    match = re.search(r"github\.com[:/]" + REPO_RE + r"(?:[/?#]|$)", text)
    return f"{match.group(1)}/{match.group(2)}" if match else None


def gh_target_repo(args: list, env: dict, cwd: str) -> Optional[str]:
    """The repository a gh command line targets: -R/--repo, an api path, a github.com URL, GH_REPO, else cwd's origin."""
    for index, arg in enumerate(args):
        value = None
        if arg in ("-R", "--repo") and index + 1 < len(args):
            value = args[index + 1]
        elif arg.startswith("--repo="):
            value = arg[len("--repo="):]
        elif arg.startswith("-R") and len(arg) > 2:
            value = arg[2:]
        if value is not None:
            return repo_from_url(value) or (value if re.fullmatch(REPO_RE, value) else None)
    if args[:1] == ["api"]:
        for arg in args[1:]:
            match = re.match(r"/?repos/" + REPO_RE + r"(?:/|$)", arg)
            if match:
                return f"{match.group(1)}/{match.group(2)}"
    if args[:1] == ["repo"] and len(args) > 2 and args[1] in ("clone", "view", "fork", "sync", "edit", "archive", "rename"):
        positional = [arg for arg in args[2:] if not arg.startswith("-")]
        if positional and (repo_from_url(positional[0]) or re.fullmatch(REPO_RE, positional[0])):
            return repo_from_url(positional[0]) or positional[0]
    for arg in args:
        found = repo_from_url(arg) if arg.startswith("http") else None
        if found:
            return found
    if env.get("GH_REPO"):
        return repo_from_url(env["GH_REPO"]) or env["GH_REPO"]
    result = subprocess.run(["/usr/bin/git", "-C", cwd, "config", "--get", "remote.origin.url"],
                            capture_output=True, text=True, check=False)
    return repo_from_url(result.stdout.strip()) if result.returncode == 0 else None


def log(message: str) -> None:
    directory = os.path.join(os.path.dirname(dsh_home()), "logs")
    if not os.path.isdir(directory):
        return
    with open(os.path.join(directory, "github-identity.log"), "a", encoding="utf-8") as handle:
        handle.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {message}\n")


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def app_jwt(app: dict) -> str:
    key = os.path.join(dsh_home(), app["privateKey"])
    now = int(time.time())
    unsigned = b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode()) + "." + b64url(
        json.dumps({"iat": now - 30, "exp": now + 300, "iss": str(app["id"])}).encode())
    signed = subprocess.run(["/usr/bin/openssl", "dgst", "-sha256", "-sign", key], input=unsigned.encode(),
                            capture_output=True, check=False)
    if signed.returncode != 0:
        raise IdentityError(f"cannot sign the App JWT with {key}: {signed.stderr.decode().strip()}")
    return unsigned + "." + b64url(signed.stdout)


def api(method: str, path: str, bearer: str) -> dict:
    request = urllib.request.Request(API + path, method=method, headers={
        "Authorization": f"Bearer {bearer}", "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "dsh-github-identity"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise IdentityError(f"GitHub answered {error.code} for {method} {path}") from error
    except urllib.error.URLError as error:
        raise IdentityError(f"cannot reach GitHub for {method} {path}: {error.reason}") from error


def mint_token(identity_map: dict, repo: str) -> str:
    """An installation token for the App on `repo`'s account, cached until five minutes before it expires."""
    app = identity_map.get("app")
    if not app:
        raise IdentityError("the identity map gives repositories to the bot but names no `app`")
    owner = repo.split("/")[0].lower()
    cache_dir = os.path.join(dsh_home(), "github-identity")
    os.makedirs(cache_dir, mode=0o700, exist_ok=True)
    cache = os.path.join(cache_dir, f"token-{owner}.json")
    try:
        with open(cache, encoding="utf-8") as handle:
            cached = json.load(handle)
        if cached["expiresAt"] - time.time() > REFRESH_MARGIN_S:
            return cached["token"]
    except (FileNotFoundError, KeyError, ValueError):
        pass  # no usable cache entry: mint below
    jwt = app_jwt(app)
    installation = api("GET", f"/repos/{repo}/installation", jwt)
    minted = api("POST", f"/app/installations/{installation['id']}/access_tokens", jwt)
    expires = time.mktime(time.strptime(minted["expires_at"], "%Y-%m-%dT%H:%M:%SZ")) - time.timezone
    descriptor = os.open(cache, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump({"token": minted["token"], "expiresAt": expires}, handle)
    return minted["token"]


def run_gh(args: list) -> None:
    identity_map = load_map()
    repo = gh_target_repo(args, os.environ, os.getcwd())
    identity = resolve(identity_map, repo)
    log(f"gh repo={repo} identity={identity}")
    env = dict(os.environ)
    if identity == "bot":
        try:
            env["GH_TOKEN"] = mint_token(identity_map, repo)
        except IdentityError as error:
            sys.exit(f"github-identity: {repo} acts as the GitHub App bot, and no token could be minted: {error}")
        env.pop("GITHUB_TOKEN", None)
    gh = real_gh()
    os.execve(gh, [gh, *args], env)


def run_credential(operation: str) -> None:
    request = sys.stdin.read()
    fields = dict(line.split("=", 1) for line in request.splitlines() if "=" in line)
    repo = repo_from_url(f"{fields.get('host', '')}/{fields.get('path', '')}") if fields.get("host") == "github.com" else None
    identity_map = load_map()
    identity = resolve(identity_map, repo)
    log(f"git-credential {operation} repo={repo} identity={identity}")
    if identity == "bot":
        if operation == "get":
            try:
                token = mint_token(identity_map, repo)
            except IdentityError as error:
                sys.exit(f"github-identity: {repo} acts as the GitHub App bot, and no token could be minted: {error}")
            sys.stdout.write(f"username=x-access-token\npassword={token}\n")
        return
    delegated = subprocess.run([real_gh(), "auth", "git-credential", operation], input=request, text=True, check=False)
    sys.exit(delegated.returncode)


def main(argv: list) -> None:
    program = os.path.basename(argv[0])
    if program == "gh":
        run_gh(argv[1:])
    elif program == "git-credential-github-identity":
        run_credential(argv[1] if len(argv) > 1 else "get")
    elif len(argv) == 3 and argv[1] in ("token", "resolve"):
        identity_map = load_map()
        if argv[1] == "resolve":
            print(resolve(identity_map, argv[2]))
        elif resolve(identity_map, argv[2]) != "bot":
            sys.exit(f"github-identity: {argv[2]} acts as the owner; no installation token applies")
        else:
            print(mint_token(identity_map, argv[2]))
    else:
        sys.exit("usage: github-identity.py token|resolve <owner/repo>  (or run as `gh` / `git-credential-github-identity`)")


if __name__ == "__main__":
    main(sys.argv)
