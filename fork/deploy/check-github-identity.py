#!/usr/bin/python3
"""Regression check for github-identity.py: identity resolution and gh target detection, with no network.

usage: check-github-identity.py
"""
from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC = importlib.util.spec_from_file_location("github_identity", os.path.join(HERE, "github-identity.py"))
gi = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gi)

MAP = {"default": "owner", "bot": ["org/final-project", "team/*"]}


class ResolveTest(unittest.TestCase):
    def test_exact_and_glob_repositories_go_to_the_bot(self) -> None:
        self.assertEqual(gi.resolve(MAP, "org/final-project"), "bot")
        self.assertEqual(gi.resolve(MAP, "Team/Anything"), "bot")

    def test_other_repositories_and_no_repository_act_as_the_owner(self) -> None:
        self.assertEqual(gi.resolve(MAP, "me/site"), "owner")
        self.assertEqual(gi.resolve(MAP, None), "owner")

    def test_a_profile_without_a_map_acts_as_the_owner_everywhere(self) -> None:
        self.assertEqual(gi.resolve(None, "org/final-project"), "owner")

    def test_a_default_of_bot_applies_to_unlisted_repositories(self) -> None:
        self.assertEqual(gi.resolve({"default": "bot", "bot": []}, "me/site"), "bot")


class TargetTest(unittest.TestCase):
    def target(self, args: list, env: dict | None = None) -> str | None:
        return gi.gh_target_repo(args, env or {}, "/")

    def test_repo_flags_in_every_spelling(self) -> None:
        for args in (["pr", "list", "-R", "a/b"], ["pr", "list", "--repo", "a/b"], ["pr", "list", "--repo=a/b"], ["pr", "list", "-Ra/b"]):
            self.assertEqual(self.target(args), "a/b", args)

    def test_api_path_url_and_positional_repo(self) -> None:
        self.assertEqual(self.target(["api", "-X", "POST", "repos/a/b/issues"]), "a/b")
        self.assertEqual(self.target(["api", "/repos/a/b"]), "a/b")
        self.assertEqual(self.target(["pr", "view", "https://github.com/a/b/pull/3"]), "a/b")
        self.assertEqual(self.target(["repo", "clone", "a/b", "--", "--depth=1"]), "a/b")

    def test_gh_repo_environment_names_the_repository(self) -> None:
        self.assertEqual(self.target(["issue", "list"], {"GH_REPO": "a/b"}), "a/b")

    def test_a_call_with_no_repository_and_no_origin_has_none(self) -> None:
        self.assertIsNone(self.target(["auth", "status"]))

    def test_remote_urls(self) -> None:
        self.assertEqual(gi.repo_from_url("git@github.com:a/b.git"), "a/b")
        self.assertEqual(gi.repo_from_url("https://github.com/a/b"), "a/b")
        self.assertIsNone(gi.repo_from_url("https://example.com/a/b"))


class TokenTest(unittest.TestCase):
    def test_a_bot_repository_without_an_app_in_the_map_stops(self) -> None:
        with self.assertRaises(gi.IdentityError):
            gi.mint_token({"bot": ["a/b"]}, "a/b")


class RealGhTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.shim = os.path.join(self.dir.name, "github-identity.py")
        self.homebrew = self.executable("homebrew-gh")
        self.debian = self.executable("debian-gh")
        self.missing = os.path.join(self.dir.name, "missing-gh")
        self.link = os.path.join(self.dir.name, "gh")
        open(self.shim, "w").close()
        os.symlink(self.shim, self.link)

    def executable(self, name: str) -> str:
        path = os.path.join(self.dir.name, name)
        with open(path, "w") as handle:
            handle.write("#!/bin/sh\n")
        os.chmod(path, 0o755)
        return path

    def test_an_explicit_dsh_real_gh_wins(self) -> None:
        self.assertEqual(gi.real_gh({"DSH_REAL_GH": "/x/gh"}, (self.homebrew,), self.shim), "/x/gh")

    def test_without_dsh_real_gh_the_first_existing_location_answers(self) -> None:
        self.assertEqual(gi.real_gh({}, (self.missing, self.debian, self.homebrew), self.shim), self.debian)

    def test_the_shim_itself_is_never_the_real_gh(self) -> None:
        self.assertEqual(gi.real_gh({}, (self.link, self.debian), self.shim), self.debian)
        with self.assertRaises(SystemExit) as raised:
            gi.real_gh({"DSH_REAL_GH": self.link}, (self.debian,), self.shim)
        self.assertIn("is this shim", str(raised.exception.code))

    def test_no_real_gh_stops_with_one_actionable_line(self) -> None:
        with self.assertRaises(SystemExit) as raised:
            gi.real_gh({}, (self.missing, self.link), self.shim)
        message = str(raised.exception.code)
        self.assertNotIn("\n", message)
        self.assertIn(self.missing, message)
        self.assertIn("DSH_REAL_GH", message)

    def test_the_known_locations_cover_homebrew_and_debian(self) -> None:
        self.assertEqual(gi.REAL_GH_CANDIDATES[0], "/opt/homebrew/bin/gh")
        self.assertIn("/usr/bin/gh", gi.REAL_GH_CANDIDATES)


if __name__ == "__main__":
    sys.exit(0 if unittest.main(exit=False).result.wasSuccessful() else 1)
