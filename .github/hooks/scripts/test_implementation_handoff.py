"""Minimal code-feature Stop hook cases."""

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
        self.root = Path(temp.name)
        self.run = mock.patch.object(hook.subprocess, "run").start()
        self.addCleanup(mock.patch.stopall)

    def respond(self, pr):
        self.run.side_effect = None
        self.run.return_value = subprocess.CompletedProcess([], 0, stdout=json.dumps(pr))

    def check(self, status="completed"):
        response = (
            "Done.\n```implementation-handoff-json\n"
            f'{{"status": "{status}"}}\n'
            "```\n"
        )
        return hook.evaluate_hook(
            {"cwd": str(self.root), "last_assistant_message": response},
            agent="code-feature",
        )

    def test_completed_requires_a_comment_review_on_an_open_pr(self):
        head = "a" * 40
        self.respond({"number": 7, "state": "OPEN", "headRefOid": head, "reviews": []})
        self.assertEqual(self.check()["decision"], "block")
        self.respond({"number": 7, "state": "OPEN", "headRefOid": head,
                      "reviews": [{"state": "COMMENTED",
                                   "commit": {"oid": "b" * 40}}]})
        self.assertEqual(self.check()["decision"], "block")
        self.respond({"number": 7, "state": "OPEN", "headRefOid": head,
                      "reviews": [{"state": "COMMENTED",
                                   "commit": {"oid": head}}]})
        self.assertEqual(self.check(), {})
        self.respond({"number": 7, "state": "CLOSED", "headRefOid": head,
                      "reviews": [{"state": "COMMENTED",
                                   "commit": {"oid": head}}]})
        self.assertEqual(self.check()["decision"], "block")

    def test_gh_failure_blocks(self):
        self.run.side_effect = subprocess.CalledProcessError(1, "gh")
        self.assertEqual(self.check()["decision"], "block")
        self.run.side_effect = subprocess.TimeoutExpired("gh", hook.GH_TIMEOUT_SECONDS)
        self.assertEqual(self.check()["decision"], "block")

    def test_blocked_status_does_not_require_a_review(self):
        self.respond({"number": 7, "state": "OPEN", "reviews": []})
        self.assertEqual(self.check("blocked"), {})
        self.assertEqual(self.check("needs_approved_plan"), {})

    def test_other_agents_are_not_checked(self):
        self.assertEqual(hook.evaluate_hook({}, agent="plan-feature"), {})


if __name__ == "__main__":
    unittest.main()
