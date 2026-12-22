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
        self.local_head = "a" * 40
        mock.patch.object(
            hook,
            "_local_head",
            return_value=self.local_head,
        ).start()
        mock.patch.object(
            hook,
            "_authenticated_login",
            return_value="author",
        ).start()
        self.addCleanup(mock.patch.stopall)

    def respond(self, pr):
        self.run.side_effect = None
        self.run.return_value = subprocess.CompletedProcess([], 0, stdout=json.dumps(pr))

    def review(self, head, *, body=None, author="author"):
        return {
            "state": "COMMENTED",
            "commit": {"oid": head},
            "author": {"login": author},
            "body": body or f"# Local review — Round 1\nHead: {head}",
        }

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
        head = self.local_head
        pr = {
            "number": 7,
            "state": "OPEN",
            "headRefOid": head,
            "author": {"login": "author"},
        }
        self.respond({**pr, "reviews": []})
        self.assertEqual(self.check()["decision"], "block")
        self.respond({**pr, "reviews": [self.review("b" * 40)]})
        self.assertEqual(self.check()["decision"], "block")
        self.respond({**pr, "reviews": [self.review(head, body="thread reply")]})
        self.assertEqual(self.check()["decision"], "block")
        self.respond({**pr, "reviews": [self.review(head, author="outsider")]})
        self.assertEqual(self.check()["decision"], "block")
        self.respond({**pr, "reviews": [self.review(head)]})
        self.assertEqual(self.check(), {})
        self.respond({**pr, "state": "MERGED", "reviews": [self.review(head)]})
        self.assertEqual(self.check(), {})
        self.respond({**pr, "state": "CLOSED", "reviews": [self.review(head)]})
        self.assertEqual(self.check()["decision"], "block")

    def test_gh_failure_blocks(self):
        self.run.side_effect = subprocess.CalledProcessError(1, "gh")
        self.assertEqual(self.check()["decision"], "block")
        self.run.side_effect = subprocess.TimeoutExpired("gh", hook.GH_TIMEOUT_SECONDS)
        self.assertEqual(self.check()["decision"], "block")

    def test_blocked_status_does_not_require_a_review(self):
        self.run.side_effect = AssertionError("gh should not run")
        self.assertEqual(self.check("blocked"), {})
        self.assertEqual(self.check("needs_approved_plan"), {})

    def test_only_the_final_terminal_handoff_selects_the_status(self):
        blocked = (
            "```implementation-handoff-json\n"
            '{"status": "blocked"}\n'
            "```\n"
        )
        completed = (
            "```implementation-handoff-json\n"
            '{"status": "completed"}\n'
            "```\n"
        )
        self.run.side_effect = subprocess.CalledProcessError(1, "gh")
        self.assertEqual(
            hook.evaluate_hook(
                {"cwd": str(self.root),
                 "last_assistant_message": blocked + completed},
                agent="code-feature",
            )["decision"],
            "block",
        )
        self.assertEqual(
            hook.evaluate_hook(
                {"cwd": str(self.root),
                 "last_assistant_message": completed + "trailing text"},
                agent="code-feature",
            )["decision"],
            "block",
        )

    def test_valid_review_does_not_replace_a_terminal_handoff(self):
        head = self.local_head
        self.respond({
            "number": 7,
            "state": "OPEN",
            "headRefOid": head,
            "author": {"login": "author"},
            "reviews": [self.review(head)],
        })
        for response in (
            "Done.",
            "```implementation-handoff-json\nnot-json\n```",
            self.check.__name__,
            (
                "```implementation-handoff-json\n"
                '{"status": "completed"}\n'
                "```\ntrailing"
            ),
        ):
            self.assertEqual(
                hook.evaluate_hook(
                    {"cwd": str(self.root), "last_assistant_message": response},
                    agent="code-feature",
                )["decision"],
                "block",
            )

    def test_local_head_must_match_the_pr_head(self):
        self.respond({
            "number": 7,
            "state": "OPEN",
            "headRefOid": "b" * 40,
            "author": {"login": "author"},
            "reviews": [self.review("b" * 40)],
        })
        self.assertEqual(self.check()["decision"], "block")

    def test_authorized_publisher_can_differ_from_pr_author(self):
        head = self.local_head
        self.respond({
            "number": 7,
            "state": "OPEN",
            "headRefOid": head,
            "author": {"login": "author"},
            "reviews": [self.review(head, author="automation")],
        })
        with mock.patch.object(
            hook,
            "_authenticated_login",
            return_value="automation",
        ):
            self.assertEqual(self.check(), {})

    def test_formal_heading_must_start_the_review_body(self):
        head = self.local_head
        self.respond({
            "number": 7,
            "state": "OPEN",
            "headRefOid": head,
            "author": {"login": "author"},
            "reviews": [self.review(
                head,
                body=f"Advisory note.\n# Local review — Round 1\nHead: {head}",
            )],
        })
        self.assertEqual(self.check()["decision"], "block")

    def test_transcript_content_is_scoped_to_the_author(self):
        log = self.root / "events.jsonl"
        events = [
            {
                "type": "assistant.message",
                "data": {
                    "agent_id": "code-1",
                    "content": [
                        {"type": "text", "text": (
                            "```implementation-handoff-json\n"
                            '{"status": "blocked"}\n'
                            "```"
                        )},
                    ],
                },
            },
            {
                "type": "assistant.message",
                "data": {
                    "agent_id": "review-1",
                    "content": "Done.",
                },
            },
        ]
        log.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        self.run.side_effect = AssertionError("gh should not run")
        self.assertEqual(
            hook.evaluate_hook(
                {
                    "cwd": str(self.root),
                    "agent_id": "code-1",
                    "transcript_path": str(log),
                },
                agent="code-feature",
            ),
            {},
        )

    def test_transcript_tool_activity_invalidates_an_earlier_handoff(self):
        log = self.root / "events.jsonl"
        events = [
            {"type": "user.message", "data": {"agentId": "code-1"}},
            {
                "type": "assistant.message",
                "data": {
                    "agentId": "code-1",
                    "content": (
                        "```implementation-handoff-json\n"
                        '{"status": "blocked"}\n'
                        "```"
                    ),
                },
            },
            {
                "type": "tool.execution_complete",
                "data": {"agentId": "code-1", "success": True},
            },
        ]
        log.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        self.assertEqual(
            hook.evaluate_hook(
                {
                    "cwd": str(self.root),
                    "agent_id": "code-1",
                    "transcript_path": str(log),
                },
                agent="code-feature",
            )["decision"],
            "block",
        )

    def test_other_agents_are_not_checked(self):
        self.assertEqual(hook.evaluate_hook({}, agent="plan-feature"), {})


if __name__ == "__main__":
    unittest.main()
