"""Planning Stop hook cases using an isolated repository and transcript."""

import json
import tempfile
import unittest
from pathlib import Path

from validate_implementation_handoff import evaluate_hook as evaluate_implementation_hook
from validate_planning_handoff import ARTIFACT_KEY_MAP, TARGET_AGENTS, evaluate_hook


class PlanningHandoffTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.events = [{"type": "user.message", "data": {"content": "Plan the saved design."}}]

    def check(self, reply):
        log = self.root / "events.jsonl"
        final = {"type": "assistant.message", "data": {"content": reply}}
        log.write_text("\n".join(map(json.dumps, [*self.events, final])), encoding="utf-8")
        return evaluate_hook({"cwd": str(self.root), "transcript_path": str(log)}, agent="plan-feature")

    def test_only_design_and_plan_authors_receive_handoff_checks(self):
        self.assertEqual(TARGET_AGENTS, {"talk-feature", "plan-feature"})
        payload = {"cwd": str(self.root), "prompt": "write-design: Update.", "response": "Done."}
        for agent in ("talk-feature", "plan-feature"):
            self.assertEqual(evaluate_hook({**payload, "agentName": agent})["decision"], "block")
        for agent in (
            "review-design-docs", "review-code-security", "review-code-quality",
            "simplify-feature", "simplify-code", "code-feature",
        ):
            self.assertEqual(evaluate_hook({**payload, "agentName": agent}), {})
            self.assertEqual(evaluate_hook({**payload, "agentName": "plan-feature"}, agent=agent), {})

    def test_standalone_advice_neither_requires_nor_replaces_an_author_handoff(self):
        payload = {
            "cwd": str(self.root),
            "agentName": "simplify-feature",
            "response": "No worthwhile simplification found. The existing check covers both cases.",
        }
        for hook, author in (
            (evaluate_hook, "plan-feature"),
            (evaluate_implementation_hook, "code-feature"),
        ):
            with self.subTest(author=author):
                self.assertEqual(hook(payload), {})
                self.assertEqual(hook(payload, agent=author)["decision"], "block")

    def test_no_write_needs_an_explanation_and_is_specific_to_the_planner(self):
        marker = "<!-- plan-feature:no-write -->"
        reply = "Resolve the conflicting contracts with talk-feature.\n" + marker
        self.assertEqual(self.check(reply), {})
        for invalid in (
            marker, "Done.", reply + "\nDone.", "```planning-handoff-json\n{}\n```\n" + marker,
            "Current.\n<!-- talk-feature:no-write -->",
        ):
            self.assertEqual(self.check(invalid)["decision"], "block")

    def test_no_write_requires_a_request_from_the_active_planner(self):
        payload = {
            "cwd": str(self.root),
            "response": "The design is current.\n<!-- plan-feature:no-write -->",
            "agent_id": "planner",
        }
        self.assertEqual(evaluate_hook(payload, agent="plan-feature").get("decision"), "block")
        log = self.root / "events.jsonl"
        payload["transcript_path"] = str(log)
        log.write_text(json.dumps({**self.events[0], "agentId": "reviewer"}), encoding="utf-8")
        self.assertEqual(evaluate_hook(payload, agent="plan-feature").get("decision"), "block")
        log.write_text(json.dumps({**self.events[0], "agentId": "planner"}), encoding="utf-8")
        self.assertEqual(evaluate_hook(payload, agent="plan-feature"), {})

    def test_review_and_stop_retry_cannot_hide_a_write(self):
        self.events.extend([
            {"type": "tool.execution_start", "data": {"toolName": "apply_patch"}},
            {"type": "user.message", "agentId": "reviewer", "data": {"content": "Review."}},
            {"type": "hook.end", "data": {"hookType": "agentStop", "output": {"decision": "block"}}},
            {"type": "user.message", "data": {"content": "Retry handoff."}},
        ])
        reply = "Already current.\n<!-- plan-feature:no-write -->"
        self.assertEqual(self.check(reply)["decision"], "block")
        self.events[1] = {"type": "tool.execution_complete", "data": {
            "success": True, "fileEdits": [{"kind": "create", "path": "docs/verification.md"}],
        }}
        self.assertEqual(self.check(reply)["decision"], "block")

    def test_written_plan_accepts_tasks_without_loosening_completion_checks(self):
        artifacts = {key: str(self.root / name) for key, name in ARTIFACT_KEY_MAP.items()}
        contents = {
            "agents": "# Map",
            "design": "```mermaid\ngraph LR\n```\n| Contract ID | Component | Owning file | Callers |\n|---|---|---|---|",
            "plan": "## Milestones\nT-01\n## Progress log",
            "verification": "| Rule | Positive case | Negative case | Command | Expected result |\n|---|---|---|---|---|",
        }
        for key, path in artifacts.items():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text(contents[key], encoding="utf-8")
        self.events.append({"type": "tool.execution_start", "data": {"toolName": "edit"}})
        data = {
            "agent": "plan-feature", "status": "designed_not_enforced",
            "artifacts": {**artifacts, "feature_plans": []},
            "contracts": ["C-01"], "invariants": ["A-01"],
        }

        def handoff(*ids):
            return "```planning-handoff-json\n" + json.dumps({**data, "milestones": ids}) + "\n```"

        self.assertEqual(self.check(handoff("M-01")), {})
        self.assertEqual(self.check(handoff("T-01")), {})
        self.assertEqual(self.check(handoff("M-01", "T-02")), {})
        for reply in (handoff(), handoff("M-01", "T-1"), handoff("X-01"), "Done."):
            self.assertEqual(self.check(reply)["decision"], "block")
        wrong_author = handoff("T-01").replace('"plan-feature"', '"talk-feature"')
        self.assertEqual(self.check(wrong_author)["decision"], "block")
        Path(artifacts["agents"]).write_text("Start with T-01.", encoding="utf-8")
        self.assertEqual(self.check(handoff("T-01"))["decision"], "block")
