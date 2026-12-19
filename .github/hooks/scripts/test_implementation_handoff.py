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
        self.gh.side_effect = None
        self.gh.return_value = subprocess.CompletedProcess([], 0, stdout=json.dumps(pr))

    def check(self, prompt="Implement M-01."):
        message = f"Done.\n```implementation-handoff-json\n{json.dumps(self.handoff)}\n```"
        payload = {"cwd": str(self.root), "last_assistant_message": message, "prompt": prompt}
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
        for state, count in (("OPEN", 1), ("OPEN", 2), ("MERGED", 1)):
            with self.subTest(state=state, count=count):
                self.respond({"number": 7, "state": state,
                              "reviews": [{"state": "COMMENTED"}] * count})
                self.assertEqual(self.check(), {})
        args = self.gh.call_args
        self.assertEqual(args.args[0][:4], ["gh", "pr", "view", "feature"])
        self.assertLess(args.kwargs["timeout"], 15)
        outside = Path(tempfile.gettempdir()).parent.resolve()
        path = hook.os.pathsep.join([str(self.root / "bin"), ".", str(outside)])
        with mock.patch.dict(hook.os.environ, {"PATH": path}):
            self.assertEqual(self.check(), {})
        self.assertEqual(self.gh.call_args.kwargs["env"]["PATH"], str(outside))

    def test_pr_must_come_from_the_checked_out_branch(self):
        self.respond({"number": 7, "state": "OPEN", "headRefName": "other",
                      "reviews": [{"state": "COMMENTED"}]})
        self.assertIn("not from branch feature", self.check()["reason"])
        self.respond({"number": 7, "state": "OPEN", "reviews": [{"state": "COMMENTED"}]})
        (self.root / ".git/HEAD").write_text("0123456789abcdef\n", encoding="utf-8")
        self.assertIn("no checked-out branch", self.check()["reason"])
        (self.root / ".git/HEAD").unlink()
        (self.root / ".git").rmdir()
        worktree = self.root / "gitdir"
        worktree.mkdir()
        (worktree / "HEAD").write_text("ref: refs/heads/feature\n", encoding="utf-8")
        (self.root / ".git").write_text(f"gitdir: {worktree}\n", encoding="utf-8")
        self.assertEqual(self.check(), {})

    def test_decodes_utf8_gh_output(self):
        script = ("import sys; sys.stdout.buffer.write('{\"number\": 7, \"state\": \"OPEN\", "
                  "\"reviews\": [{\"state\": \"APPROVED\", \"body\": \"\\U0001F44D\"}]}'"
                  ".encode('utf-8'))")
        self.gh.side_effect = lambda _, **kwargs: REAL_RUN([sys.executable, "-c", script], **kwargs)
        self.assertEqual(self.check().get("decision"), "block")

    def test_gh_is_never_taken_from_the_repository_or_working_directory(self):
        mock.patch.stopall()
        name = "gh.exe" if hook.os.name == "nt" else "gh"
        planted = self.root / name
        planted.write_text("", encoding="utf-8")
        planted.chmod(0o755)
        with mock.patch.dict(hook.os.environ, {"PATH": f"{self.root}{hook.os.pathsep}."}):
            self.assertIsNone(hook._find_gh(self.root))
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

    def test_skips_non_completed_status_and_explicit_local_only_trial(self):
        self.gh.side_effect = AssertionError("gh must not run")
        for status in ("blocked", "needs_approved_plan"):
            with self.subTest(status=status):
                self.handoff.update(status=status, plan=None, blockers=["Needs approval."])
                self.assertEqual(self.check(), {})
        self.handoff.update(status="completed", blockers=[],
                            plan=str(self.root / "docs/exec-plans/active/plan.md"))
        self.assertEqual(self.check("local-only-trial: Run M-01."), {})
        self.respond({"number": 7, "state": "OPEN", "reviews": []})
        self.assertEqual(self.check("Use a PR, not a local-only-trial: run M-01.").get("decision"),
                         "block")

    def test_request_comes_from_this_agent_not_a_delegated_prompt(self):
        self.respond({"number": 7, "state": "OPEN", "reviews": []})
        message = f"Done.\n```implementation-handoff-json\n{json.dumps(self.handoff)}\n```"
        log = self.root / "events.jsonl"

        def run(request, nested):
            events = [{"type": "user.message", "data": {"content": request}},
                      {"type": "user.message", "agentId": "simplifier", "data": {"content": nested}}]
            log.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
            payload = {"cwd": str(self.root), "transcript_path": str(log),
                       "last_assistant_message": message}
            return hook.evaluate_hook(payload, agent="code-feature")

        self.assertEqual(run("local-only-trial: Run M-01.", "Simplify the diff."), {})
        self.assertEqual(run("Implement M-01.", "local-only-trial: Simplify.").get("decision"),
                         "block")

    def test_consecutive_block_limit_still_applies(self):
        log = self.root / "events.jsonl"
        stop = {"type": "hook.end", "data": {"hookType": "Stop", "output": {"decision": "block"}}}
        events = [{"type": "user.message", "data": {"content": "Implement M-01."}},
                  stop, {"type": "user.message", "data": {"content": "Fix it."}}, stop]
        log.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        payload = {"cwd": str(self.root), "transcript_path": str(log),
                   "last_assistant_message": "Done."}
        self.assertEqual(hook.evaluate_hook(payload, agent="code-feature"), {})


if __name__ == "__main__":
    unittest.main()
