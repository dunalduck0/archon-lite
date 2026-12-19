"""Run with python -m unittest discover -s .github/hooks/scripts."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import validate_implementation_handoff as hook

REAL_RUN = subprocess.run


class PostedReviewTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        plan = self.root / "docs/exec-plans/active/plan.md"
        plan.parent.mkdir(parents=True)
        plan.write_text("## Progress log\n- 2026-01-01 M-01 DONE — evidence\n", encoding="utf-8")
        (self.root / ".git").mkdir()
        (self.root / ".git/HEAD").write_text("ref: refs/heads/feature\n", encoding="utf-8")
        (self.root / ".git/refs/heads").mkdir(parents=True)
        (self.root / ".git/refs/heads/feature").write_text(
            "a" * 40 + "\n", encoding="utf-8"
        )
        changed = self.root / "src.py"
        changed.write_text("x = 1\n", encoding="utf-8")
        self.handoff = {
            "agent": "code-feature", "status": "completed", "plan": str(plan),
            "items": ["M-01"], "changed_files": [str(changed)],
            "verified_commands": ["npm run gate"], "blockers": [],
        }
        self.gh = mock.patch.object(hook.subprocess, "run").start()
        mock.patch.object(hook, "_find_gh", return_value="gh").start()
        self.addCleanup(mock.patch.stopall)

    def respond(self, pr):
        pr.setdefault("headRefName", "feature")
        pr.setdefault("headRefOid", "a" * 40)
        for review in pr.get("reviews") or []:
            if isinstance(review, dict):
                review.setdefault("commit", {"oid": pr["headRefOid"]})
        self.gh.side_effect = None
        self.gh.return_value = subprocess.CompletedProcess([], 0, stdout=json.dumps(pr))

    def check(self):
        message = f"Done.\n```implementation-handoff-json\n{json.dumps(self.handoff)}\n```"
        payload = {"cwd": str(self.root), "last_assistant_message": message}
        return hook.evaluate_hook(payload, agent="code-feature")

    def test_completed_needs_a_posted_comment_review(self):
        self.respond({"number": 7, "state": "OPEN", "reviews": []})
        result = self.check()
        self.assertEqual(result.get("decision"), "block")
        self.assertIn("no posted COMMENT review", result["reason"])
        self.assertIn(hook.POLICY_HINT, result["reason"])
        for reviews in ([{"state": "APPROVED"}], None, "COMMENTED"):
            with self.subTest(reviews=reviews):
                self.respond({"number": 7, "state": "OPEN", "reviews": reviews})
                self.assertEqual(self.check().get("decision"), "block")
        for state, count in (("OPEN", 1), ("OPEN", 2), ("MERGED", 1), ("CLOSED", 1)):
            with self.subTest(state=state, count=count):
                self.respond({"number": 7, "state": state,
                              "reviews": [{"state": "COMMENTED"}] * count})
                self.assertEqual(self.check().get("decision"), None if state == "OPEN" else "block")
        self.respond({"number": 7, "state": "OPEN", "reviews": [{"state": "COMMENTED"}]})
        args = self.gh.call_args
        self.assertEqual(args.args[0][-2:], ["--", "feature"])
        self.assertLess(args.kwargs["timeout"], 15)
        outside = Path(tempfile.gettempdir()).parent.resolve()
        path = hook.os.pathsep.join([str(self.root / "bin"), ".", str(outside)])
        with mock.patch.dict(hook.os.environ, {"PATH": path, "GH_REPO": "other/repo", "GH_HOST": "x"}):
            self.assertEqual(self.check(), {})
        env = self.gh.call_args.kwargs["env"]
        self.assertEqual(env["PATH"], str(outside))
        self.assertNotIn("GH_REPO", env)
        self.assertNotIn("GH_HOST", env)

    def test_posted_review_must_match_the_current_pr_head(self):
        self.respond({"number": 7, "state": "OPEN", "headRefOid": "a" * 40,
                      "reviews": [{"state": "COMMENTED", "commit": {"oid": "old-head"}}]})
        result = self.check()
        self.assertEqual(result.get("decision"), "block")
        self.assertIn("current head", result["reason"])

    def test_pr_must_come_from_the_checked_out_branch(self):
        self.respond({"number": 7, "state": "OPEN", "headRefName": "other",
                      "reviews": [{"state": "COMMENTED"}]})
        self.assertIn("not from branch feature", self.check()["reason"])
        self.respond({"number": 7, "state": "OPEN", "reviews": [{"state": "COMMENTED"}]})
        for head in ("0123456789abcdef", "ref: refs/heads/--jq=.", "ref: refs/heads/a\tb",
                     "ref: refs/heads/https://github.com/o/r/pull/1", "ref: refs/heads/a\x7fb"):
            with self.subTest(head=head):
                (self.root / ".git/HEAD").write_text(head + "\n", encoding="utf-8")
                self.assertIn("no checked-out branch", self.check()["reason"])
        (self.root / ".git/refs/heads/feature").unlink()
        (self.root / ".git/refs/heads").rmdir()
        (self.root / ".git/refs").rmdir()
        (self.root / ".git/HEAD").unlink()
        (self.root / ".git").rmdir()
        worktree = self.root / "gitdir"
        worktree.mkdir()
        (worktree / "HEAD").write_text("ref: refs/heads/feature\n", encoding="utf-8")
        (worktree / "refs/heads").mkdir(parents=True)
        (worktree / "refs/heads/feature").write_text("a" * 40 + "\n", encoding="utf-8")
        (self.root / ".git").write_text(f"gitdir: {worktree}\n", encoding="utf-8")
        self.assertEqual(self.check(), {})

    def test_posted_review_must_match_the_checked_out_head(self):
        self.respond({"number": 7, "state": "OPEN", "headRefOid": "b" * 40,
                      "reviews": [{"state": "COMMENTED",
                                   "commit": {"oid": "b" * 40}}]})
        result = self.check()
        self.assertEqual(result.get("decision"), "block")
        self.assertIn("does not match local HEAD", result["reason"])

    def test_decodes_utf8_gh_output(self):
        script = ("import sys; sys.stdout.buffer.write('{\"number\": 7, \"state\": \"OPEN\", "
                  "\"headRefName\": \"feature\", \"headRefOid\": \"" + "a" * 40 + "\", "
                  "\"reviews\": [{\"state\": \"COMMENTED\", \"commit\": "
                  "{\\\"oid\\\": \\\"" + "a" * 40 + "\\\"}, \"body\": \"\\U0001F44D\"}]}'"
                  ".encode('utf-8'))")
        self.gh.side_effect = lambda _, **kwargs: REAL_RUN([sys.executable, "-c", script], **kwargs)
        self.assertEqual(self.check(), {})

    def test_gh_is_never_taken_from_the_repository_or_working_directory(self):
        mock.patch.stopall()
        name = "gh.exe" if hook.os.name == "nt" else "gh"
        planted = self.root / name
        planted.write_text("", encoding="utf-8")
        planted.chmod(0o755)
        with mock.patch.dict(hook.os.environ, {"PATH": f"{self.root}{hook.os.pathsep}."}):
            self.assertIsNone(hook._find_gh(self.root))
        # A working subdirectory still never takes gh from elsewhere in the same worktree.
        (sub := self.root / "packages/app").mkdir(parents=True)
        with mock.patch.dict(hook.os.environ, {"PATH": str(self.root)}):
            self.assertIsNone(hook._find_gh(sub))
        if hook.os.name == "nt":
            with mock.patch.dict(hook.os.environ, {"PATH": "\\\\?\\" + str(self.root)}):
                self.assertIsNone(hook._find_gh(self.root))
        trusted = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: (trusted / name).unlink(missing_ok=True) or trusted.rmdir())
        try:
            (trusted / name).symlink_to(planted)
        except OSError:
            self.skipTest("symlinks unavailable")
        with mock.patch.dict(hook.os.environ, {"PATH": str(trusted)}):
            self.assertIsNone(hook._find_gh(self.root))
        # A link to a gh outside the repository runs as the PATH entry, like a snap launcher.
        (trusted / name).unlink()
        (outside_gh := Path(tempfile.mkdtemp()) / name).write_text("", encoding="utf-8")
        outside_gh.chmod(0o755)
        self.addCleanup(lambda: outside_gh.unlink() or outside_gh.parent.rmdir())
        (trusted / name).symlink_to(outside_gh)
        with mock.patch.dict(hook.os.environ, {"PATH": str(trusted)}):
            self.assertEqual(hook._find_gh(self.root), str(trusted / name))

    def test_unexpected_check_failure_blocks(self):
        with mock.patch.object(hook, "validate_handoff_message", side_effect=PermissionError("x")):
            self.assertEqual(self.check().get("decision"), "block")
        payload = {"cwd": "bad\x00cwd", "last_assistant_message": "Done."}
        self.assertEqual(hook.evaluate_hook(payload, agent="code-feature").get("decision"), "block")

    def test_main_reads_utf8_stdin_under_a_legacy_locale(self):
        payload = {"cwd": str(self.root), "last_assistant_message": "Done \U0001F4DD"}
        proc = REAL_RUN(
            [sys.executable, str(Path(hook.__file__)), "--agent", "code-feature"],
            input=json.dumps(payload, ensure_ascii=False).encode("utf-8"), capture_output=True,
            env={**hook.os.environ, "PYTHONIOENCODING": "cp1252"}, check=True,
        )
        self.assertEqual(json.loads(proc.stdout).get("decision"), "block")

    def test_missing_pr_or_gh_failure_blocks(self):
        self.respond({"number": 7, "state": "CLOSED", "reviews": [{"state": "COMMENTED"}]})
        self.assertEqual(self.check().get("decision"), "block")
        for error in (
            subprocess.CalledProcessError(1, "gh", stderr="no pull requests found for branch"),
            subprocess.CalledProcessError(4, "gh", stderr="gh auth login required"),
            subprocess.TimeoutExpired("gh", hook.GH_TIMEOUT_SECONDS),
            FileNotFoundError("gh"),
        ):
            with self.subTest(error=type(error).__name__):
                self.gh.side_effect = error
                result = self.check()
                self.assertEqual(result.get("decision"), "block")
                self.assertIn(hook.POLICY_HINT, result["reason"])
        self.gh.side_effect = None
        self.gh.return_value = subprocess.CompletedProcess([], 0, stdout="not json")
        self.assertEqual(self.check().get("decision"), "block")

    def test_skips_non_completed_status(self):
        self.gh.side_effect = AssertionError("gh must not run")
        for status in ("blocked", "needs_approved_plan"):
            with self.subTest(status=status):
                self.handoff.update(status=status, plan=None, blockers=["Needs approval."])
                self.assertEqual(self.check(), {})

    def test_unreadable_transcript_still_validates(self):
        self.respond({"number": 7, "state": "OPEN", "reviews": []})
        message = f"Done.\n```implementation-handoff-json\n{json.dumps(self.handoff)}\n```"
        payload = {"cwd": str(self.root), "transcript_path": str(self.root / "events.jsonl"),
                   "last_assistant_message": message}
        (self.root / "events.jsonl").write_text("{}", encoding="utf-8")
        with mock.patch.object(hook, "_load_turn_events", side_effect=PermissionError("denied")):
            self.assertEqual(hook.evaluate_hook(payload, agent="code-feature").get("decision"),
                             "block")
            for transcript in (str(self.root / "missing.jsonl"), None):
                retry = {**payload, "transcript_path": transcript, "stop_hook_active": True}
                self.assertEqual(hook.evaluate_hook(retry, agent="code-feature").get("decision"),
                                 "block")
            del payload["last_assistant_message"]
            self.assertEqual(hook.evaluate_hook(payload, agent="code-feature").get("decision"),
                             "block")

    def test_missing_transcript_without_reply_blocks(self):
        for payload in ({"cwd": str(self.root), "transcript_path": str(self.root / "missing.jsonl")},
                        {"cwd": str(self.root)}, {"cwd": str(self.root), "transcript_path": None}):
            with self.subTest(payload=payload):
                self.assertEqual(hook.evaluate_hook(payload, agent="code-feature").get("decision"),
                                 "block")

    def test_empty_transcript_without_reply_blocks(self):
        transcript = self.root / "events.jsonl"
        transcript.write_text("", encoding="utf-8")
        payload = {"cwd": str(self.root), "transcript_path": str(transcript)}
        self.assertEqual(hook.evaluate_hook(payload, agent="code-feature").get("decision"),
                         "block")

    def test_consecutive_block_limit_still_applies(self):
        log = self.root / "events.jsonl"
        stop = {"type": "hook.end", "data": {"hookType": "Stop", "output": {"decision": "block"}}}
        events = [{"type": "user.message", "data": {"content": "Implement M-01."}},
                  stop, {"type": "user.message", "data": {"content": "Fix it."}}, stop]
        log.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        payload = {"cwd": str(self.root), "transcript_path": str(log),
                   "last_assistant_message": "Done."}
        self.assertEqual(hook.evaluate_hook(payload, agent="code-feature").get("decision"),
                         "block")
        self.handoff.update(status="blocked", blockers=["Unable to obtain required review."])
        payload["last_assistant_message"] = (
            "Blocked.\n```implementation-handoff-json\n"
            f"{json.dumps(self.handoff)}\n```"
        )
        self.assertEqual(hook.evaluate_hook(payload, agent="code-feature"), {})


if __name__ == "__main__":
    unittest.main()
