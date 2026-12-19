"""Run with python -m unittest discover -s .github/hooks/scripts."""

import json
import tempfile
import unittest
from pathlib import Path

from validate_planning_handoff import DESIGN_MARKER, NO_WRITE_MARKER, evaluate_hook

LIFECYCLE_TEXT = """# Lifecycle
## Create the draft before PR review
Use `gh pr create --draft`.
## Independent local review
Use `review-code-quality` and `review-code-security` in both rounds.
Publish a `COMMENT` review.
## Count rounds per PR head
Every new commit pushed resets the round count.
## Ready and native review
Require `copilot-pull-request-reviewer`.
## Merge and outcome
Use `gh pr merge --squash` with explicit authority.
"""

class DesignHandoffTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.design = self.root / "docs/design-docs/design.md"
        self.design.parent.mkdir(parents=True)
        self.map = self.root / "AGENTS.md"
        self.lifecycle = self.root / "docs/review-pr-lifecycle.md"
        self.map.write_text(
            "Keep our custom instructions.\n[Design](docs/design-docs/design.md)\n"
            "[Review](docs/review-pr-lifecycle.md)", encoding="utf-8",
        )
        self.lifecycle.write_text(LIFECYCLE_TEXT, encoding="utf-8")
        self.events = [{"type": "user.message", "data": {"content": "Discuss tradeoffs."}}]

    def record(self, kind="edit", success=True, path=None):
        self.events.append({
            "type": "tool.execution_complete",
            "data": {
                "success": success,
                "fileEdits": [{"kind": kind, "path": str(path or self.design)}],
            },
        })

    def check(self, reply, **hook):
        log = self.root / "events.jsonl"
        final = {"type": "assistant.message", "data": {"content": reply}}
        if author := hook.get("agent_id") or hook.get("agentId"):
            final["agentId"] = author
        log.write_text("\n".join(map(json.dumps, [*self.events, final])), encoding="utf-8")
        payload = {"cwd": str(self.root), "transcript_path": str(log), **hook}
        return evaluate_hook(payload, agent="talk-feature").get("decision")

    def test_discussion_and_explicit_request_without_a_write(self):
        self.map.unlink()
        self.lifecycle.unlink()
        self.assertIsNone(self.check("Consider using a local index."))
        self.events[0]["data"]["content"] = "write-design: Use our discussion."
        self.assertEqual(self.check("Done."), "block")
        self.assertIsNone(self.check("Missing the decision on storage.\n" + NO_WRITE_MARKER))

    def test_design_requires_a_linked_lifecycle(self):
        self.map.unlink()
        self.lifecycle.unlink()
        self.design.write_text("# Initial design", encoding="utf-8")
        self.record("create")
        self.assertEqual(self.check(DESIGN_MARKER), "block")
        self.map.write_text("[Design](docs/design-docs/design.md)", encoding="utf-8")
        self.record("create", path=self.map)
        self.assertEqual(self.check(DESIGN_MARKER), "block")
        self.map.write_text("[Review](docs/review-pr-lifecycle.md)", encoding="utf-8")
        self.assertEqual(self.check(DESIGN_MARKER), "block")
        self.lifecycle.write_text(LIFECYCLE_TEXT, encoding="utf-8")
        self.record("create", path=self.lifecycle)
        self.assertIsNone(self.check(DESIGN_MARKER))
        self.map.write_text("Keep our inline policy.", encoding="utf-8")
        self.assertEqual(self.check(DESIGN_MARKER), "block")

    def test_existing_lifecycle_needs_content_and_a_visible_link(self):
        self.design.write_text("# Design", encoding="utf-8")
        self.record()
        link = "[Policy](docs/review-pr-lifecycle.md)"
        for text in (
            "[Design](docs/design-docs/design.md)", f"```\n{link}\n```",
            f"`{link}`", f"<!--\n{link}\n-->", f"!{link}",
            "[unused]: docs/review-pr-lifecycle.md",
        ):
            with self.subTest(text=text):
                self.map.write_text(text, encoding="utf-8")
                self.assertEqual(self.check(DESIGN_MARKER), "block")
        for text in (
            link, '[Policy](./docs/review-pr-lifecycle.md#review "Details")',
            '[Policy][pr]\n\n[PR]: <docs/review-pr-lifecycle.md> "Details"',
            '[PR][]\n\n[PR]: docs/review-pr-lifecycle.md',
            '[PR]\n\n[PR]: docs/review-pr-lifecycle.md',
        ):
            with self.subTest(text=text):
                self.map.write_text(text, encoding="utf-8")
                self.assertIsNone(self.check(DESIGN_MARKER))
        self.lifecycle.write_text(" \n", encoding="utf-8-sig")
        self.assertEqual(self.check(DESIGN_MARKER), "block")

    def test_current_design_accepts_only_companion_writes(self):
        self.design.write_text("# Unchanged", encoding="utf-8")
        self.events[0]["data"]["content"] = "write-design: Use our discussion."
        for path in (self.map, self.lifecycle):
            with self.subTest(path=path):
                self.events = self.events[:1]
                self.record("create", path=path)
                self.assertEqual(self.check(NO_WRITE_MARKER), "block")
                self.assertIsNone(self.check(DESIGN_MARKER))
        self.assertEqual(self.design.read_text(encoding="utf-8"), "# Unchanged")
        self.assertIn("custom instructions", self.map.read_text(encoding="utf-8"))
        self.assertEqual(self.lifecycle.read_text(encoding="utf-8"), LIFECYCLE_TEXT)

    def test_existing_design_does_not_prove_delivery(self):
        self.design.write_text("# Existing design", encoding="utf-8")
        self.record("create")
        self.events.append({"type": "user.message", "data": {"content": "Update design."}})
        self.record(success=False)
        self.record(path=self.root / "other" / "design.md")
        self.assertEqual(self.check(DESIGN_MARKER), "block")
        self.lifecycle.write_text("# Lifecycle\n## Merge and outcome\n", encoding="utf-8")
        self.assertEqual(self.check(DESIGN_MARKER), "block")
        self.assertIsNone(self.check("The design is already current."))

    def test_current_write_needs_content_and_handoff(self):
        self.record("create")
        self.assertEqual(self.check(DESIGN_MARKER), "block")
        self.design.write_text(" \n", encoding="utf-8-sig")
        self.assertEqual(self.check(DESIGN_MARKER), "block")
        self.design.write_text("# Local index", encoding="utf-8")
        self.assertEqual(self.check("Done."), "block")
        self.assertIsNone(self.check(DESIGN_MARKER))

    def test_marker_retry_keeps_the_original_edit(self):
        self.design.write_text("# Revised design", encoding="utf-8")
        self.record(path="docs/design-docs/design.md")
        self.events.extend([
            {"type": "hook.end", "data": {"hookType": "agentStop", "output": {"decision": "block"}}},
            {"type": "user.message", "data": {"content": "Include the handoff marker."}},
        ])
        self.assertIsNone(self.check("Updated the design.\r\n" + DESIGN_MARKER))

    def test_review_turn_neither_hides_nor_supplies_the_design_write(self):
        self.design.write_text("# Draft", encoding="utf-8")
        self.record()
        self.events.extend([
            {"type": "user.message", "agentId": "reviewer", "data": {"content": "Review."}},
            {"type": "assistant.message", "agentId": "reviewer", "data": {"content": "No change needed."}},
        ])
        self.assertIsNone(self.check(DESIGN_MARKER))
        self.events.append({"type": "user.message", "data": {"content": "Update the draft."}})
        self.record()
        self.events[-1]["agentId"] = "reviewer"
        self.assertEqual(self.check(DESIGN_MARKER), "block")

    def test_delegated_designer_only_gets_credit_for_its_own_write(self):
        self.design.write_text("# Revised design", encoding="utf-8")
        self.record()  # Parent's edit cannot satisfy the delegated request.
        self.events.append({
            "type": "user.message", "agentId": "designer", "data": {"content": "write-design: Revise it."},
        })
        self.record()
        edit = self.events[-1]
        edit["agentId"] = "reviewer"
        direct = {"agent_id": "designer", "last_assistant_message": DESIGN_MARKER}
        self.assertEqual(self.check("", **direct), "block")
        edit["agentId"] = "designer"
        self.events.append({"type": "user.message", "agentId": "reviewer", "data": {"content": "Review."}})
        self.assertIsNone(self.check("", **direct))
        self.assertIsNone(self.check(DESIGN_MARKER, agentId="designer"))
        self.assertEqual(self.check("Done.", agentId="designer"), "block")
