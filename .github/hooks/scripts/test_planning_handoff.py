"""Minimal planning and design Stop hook cases."""

import json
import tempfile
import unittest
from pathlib import Path

from validate_planning_handoff import evaluate_hook


class PlanningHandoffTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.log = self.root / "events.jsonl"

    def check(self, agent, response, edits=()):
        events = [
            {"type": "user.message", "data": {"content": "Do the work."}},
            {
                "type": "tool.execution_complete",
                "data": {"success": True, "fileEdits": list(edits)},
            },
            {"type": "assistant.message", "data": {"content": response}},
        ]
        self.log.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        return evaluate_hook({"cwd": str(self.root), "transcript_path": str(self.log)},
                             agent)

    def test_design_write_or_explicit_no_write_is_required(self):
        edit = {"kind": "edit", "path": "docs/design-docs/design.md"}
        self.assertEqual(
            self.check("talk-feature", "Wrote design.", [edit]), {}
        )
        self.assertEqual(
            self.check(
                "talk-feature",
                "No change.\n<!-- talk-feature:no-write -->",
            ),
            {},
        )
        self.assertEqual(
            self.check("talk-feature", "Done.")["decision"], "block"
        )

    def test_plan_write_or_explicit_no_write_is_required(self):
        edit = {"kind": "create", "path": "docs/exec-plans/active/plan.md"}
        self.assertEqual(
            self.check("plan-feature", "Wrote plan.", [edit]), {}
        )
        self.assertEqual(
            self.check(
                "plan-feature",
                "Blocked.\n<!-- plan-feature:no-write -->",
            ),
            {},
        )
        self.assertEqual(
            self.check("plan-feature", "Done.")["decision"], "block"
        )

    def test_other_agents_are_not_checked(self):
        self.assertEqual(self.check("review-code-quality", "Done."), {})


if __name__ == "__main__":
    unittest.main()
