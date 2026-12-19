"""Run with python -m unittest discover -s .github/hooks/scripts."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import validate_implementation_handoff as hook


class PostedReviewTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        plan = self.root / "docs/exec-plans/active/plan.md"
        plan.parent.mkdir(parents=True)
        plan.write_text("## Progress log\n- 2026-01-01 M-01 DONE — evidence\n", encoding="utf-8")
        changed = self.root / "src.py"
        changed.write_text("x = 1\n", encoding="utf-8")
        self.handoff = {
            "agent": "code-feature", "status": "completed", "plan": str(plan),
            "items": ["M-01"], "changed_files": [str(changed)],
            "verified_commands": ["npm run gate"], "blockers": [],
        }
        self.gh = mock.patch.object(hook.subprocess, "run").start()
        self.addCleanup(mock.patch.stopall)

    def respond(self, pr):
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
        self.assertIn(hook.LIFECYCLE, result["reason"])
        self.respond({"number": 7, "state": "OPEN", "reviews": [{"state": "APPROVED"}]})
        self.assertEqual(self.check().get("decision"), "block")
        for count in (1, 2):
            with self.subTest(count=count):
                self.respond({"number": 7, "state": "OPEN",
                              "reviews": [{"state": "COMMENTED"}] * count})
                self.assertEqual(self.check(), {})
        args = self.gh.call_args
        self.assertEqual(args.args[0][:3], ["gh", "pr", "view"])
        self.assertLess(args.kwargs["timeout"], 15)

    def test_missing_pr_or_gh_failure_blocks(self):
        self.respond({"number": 7, "state": "MERGED", "reviews": [{"state": "COMMENTED"}]})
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
                self.assertIn(hook.LIFECYCLE, result["reason"])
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
        self.assertEqual(self.check("Run M-01 as an explicit local-only trial."), {})

    def test_consecutive_block_limit_still_applies(self):
        self.respond({"number": 7, "state": "OPEN", "reviews": []})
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
