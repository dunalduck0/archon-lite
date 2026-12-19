"""Planning Stop hook cases using an isolated repository and transcript."""

import json
import hashlib
import tempfile
import unittest
from pathlib import Path

from validate_planning_handoff import ARTIFACT_KEY_MAP, LIFECYCLE, TARGET_AGENTS, evaluate_hook

MAP = f"# Map\n[Review and PR lifecycle]({LIFECYCLE})"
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
PLAN_TEXT = """## Test approach
Use the focused command.
## Milestones
| ID | Depends on | Owns | Work | Done when |
|---|---|---|---|---|
| M-01 | None | `src/` | Prove S-1. | Acceptance: `S-1` and A-01; focused command: `npm run test:unit` in GitHub Actions; cumulative command: `npm run gate` in GitHub Actions. |
## Progress log
"""


class PlanningHandoffTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.events = [{"type": "user.message", "data": {"content": "Plan the saved design."}}]
        (self.root / LIFECYCLE).parent.mkdir(parents=True)
        (self.root / LIFECYCLE).write_text(LIFECYCLE_TEXT, encoding="utf-8")

    def approval(self):
        design = self.root / "docs/design-docs/design.md"
        return {
            "revision": f"sha256:{hashlib.sha256(design.read_bytes()).hexdigest()}",
            "source": "user-approved",
        }

    def check(self, reply, approve=True):
        if (self.root / "docs/design-docs/design.md").is_file():
            marker = f"design-approved:{self.approval()['revision']}" if approve else ""
            self.events[0]["data"]["content"] = "Plan the saved design." + (
                "\n" + marker if marker else ""
            )
        log = self.root / "events.jsonl"
        final = {"type": "assistant.message", "data": {"content": reply}}
        log.write_text("\n".join(map(json.dumps, [*self.events, final])), encoding="utf-8")
        return evaluate_hook({"cwd": str(self.root), "transcript_path": str(log)}, agent="plan-feature")

    def test_only_design_and_plan_authors_receive_handoff_checks(self):
        self.assertEqual(TARGET_AGENTS, {"talk-feature", "plan-feature"})
        payload = {"cwd": str(self.root), "prompt": "write-design: Update.", "response": "Done."}
        for agent in ("talk-feature", "plan-feature"):
            self.assertEqual(evaluate_hook({**payload, "agentName": agent})["decision"], "block")
        for agent in ("review-design-docs", "review-code-security", "review-code-quality", "code-feature"):
            self.assertEqual(evaluate_hook({**payload, "agentName": agent}), {})
            self.assertEqual(evaluate_hook({**payload, "agentName": "plan-feature"}, agent=agent), {})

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
            "success": True, "fileEdits": [{"kind": "create", "path": "docs/exec-plans/active/plan.md"}],
        }}
        self.assertEqual(self.check(reply)["decision"], "block")

    def test_written_plan_accepts_tasks_without_loosening_completion_checks(self):
        artifacts = {key: str(self.root / name) for key, name in ARTIFACT_KEY_MAP.items()}
        contents = {
            "agents": MAP,
            "design": "```mermaid\ngraph LR\n```\n| Contract ID | Component | Owning file | Callers |\n|---|---|---|---|\n| C-01 | app | `src/app/` | None |\n\n- **A-01** Boundaries.\n\n## 6. User scenarios\n| S-1 | Scenario. |",
            "plan": PLAN_TEXT.replace("M-01", "T-01"),
        }
        for key, path in artifacts.items():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text(contents[key], encoding="utf-8")
        self.events.append({"type": "tool.execution_start", "data": {"toolName": "edit"}})
        data = {
            "agent": "plan-feature", "status": "designed_not_enforced",
            "artifacts": {**artifacts, "feature_plans": []},
            "design_approval": self.approval(),
            "contracts": ["C-01"], "invariants": ["A-01"],
        }

        def handoff(*ids):
            return "```planning-handoff-json\n" + json.dumps({**data, "milestones": ids}) + "\n```"

        self.assertEqual(self.check(handoff("M-01")), {})
        self.assertEqual(self.check(handoff("T-01")), {})
        self.assertEqual(self.check(handoff("M-01", "T-02")), {})
        for reply in (handoff(), handoff("M-01", "T-1"), handoff("X-01"), "Done."):
            self.assertEqual(self.check(reply)["decision"], "block")
        missing_approval = handoff("T-01")
        parsed = json.loads(missing_approval.split("```planning-handoff-json\n", 1)[1].rsplit("\n```", 1)[0])
        del parsed["design_approval"]
        self.assertEqual(self.check(
            "```planning-handoff-json\n" + json.dumps(parsed) + "\n```"
        )["decision"], "block")
        wrong_author = handoff("T-01").replace('"plan-feature"', '"talk-feature"')
        self.assertEqual(self.check(wrong_author)["decision"], "block")
        Path(artifacts["agents"]).write_text(MAP + "\nStart with T-01.", encoding="utf-8")
        self.assertEqual(self.check(handoff("T-01"))["decision"], "block")
        Path(artifacts["agents"]).write_text(MAP, encoding="utf-8")

        feature = self.root / "docs/exec-plans/active/plan-feature.md"
        feature.write_text("## Test approach\n## Milestones\nM-02\n## Progress log", encoding="utf-8")
        Path(artifacts["plan"]).write_text(
            PLAN_TEXT.replace("M-01", "T-01") + "\n[Feature](plan-feature.md)",
            encoding="utf-8",
        )
        data["artifacts"]["feature_plans"] = [str(feature)]
        self.assertEqual(self.check(handoff("T-01"))["decision"], "block")
        data["artifacts"]["feature_plans"] = None
        self.assertEqual(self.check(handoff("T-01"))["decision"], "block")
        data["artifacts"]["feature_plans"] = [str(feature)]
        feature.write_text(PLAN_TEXT.replace("M-01", "M-02"), encoding="utf-8")
        self.assertEqual(self.check(handoff("T-01")), {})
        Path(artifacts["plan"]).write_text(
            PLAN_TEXT.replace("M-01", "T-01") + "\n[Feature][feature]\n\n"
            "[feature]: plan-feature.md", encoding="utf-8",
        )
        self.assertEqual(self.check(handoff("T-01")), {})
        data["artifacts"]["feature_plans"] = []
        self.assertEqual(self.check(handoff("T-01"))["decision"], "block")

    def test_written_plan_requires_a_linked_nonempty_lifecycle(self):
        artifacts = {key: str(self.root / name) for key, name in ARTIFACT_KEY_MAP.items()}
        contents = {
            "agents": MAP,
            "design": "```mermaid\ngraph LR\n```\n| Contract ID | Component | Owning file | Callers |\n|---|---|---|---|\n| C-01 | app | `src/app/` | None |\n\n- **A-01** Boundaries.\n\n## 6. User scenarios\n| S-1 | Scenario. |",
            "plan": PLAN_TEXT,
        }
        for key, path in artifacts.items():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text(contents[key], encoding="utf-8")
        self.events.append({"type": "tool.execution_start", "data": {"toolName": "edit"}})
        reply = "```planning-handoff-json\n" + json.dumps({
            "agent": "plan-feature", "status": "designed_not_enforced",
            "artifacts": {**artifacts, "feature_plans": []},
            "design_approval": self.approval(),
            "contracts": ["C-01"], "invariants": ["A-01"], "milestones": ["M-01"],
        }) + "\n```"
        self.assertEqual(self.check(reply), {})
        self.assertEqual(self.check(reply, approve=False)["decision"], "block")
        policy = self.root / LIFECYCLE
        for setup in (
            lambda: Path(artifacts["agents"]).write_text("# Map\n`docs/review-pr-lifecycle.md`", encoding="utf-8"),
            lambda: policy.write_text(" \n", encoding="utf-8"),
            lambda: policy.write_text("\ufeff \n", encoding="utf-8"),
            policy.unlink,
        ):
            Path(artifacts["agents"]).write_text(MAP, encoding="utf-8")
            policy.write_text(LIFECYCLE_TEXT, encoding="utf-8")
            setup()
            result = self.check(reply)
            self.assertEqual(result["decision"], "block")
            self.assertIn(LIFECYCLE, result["reason"])

        Path(artifacts["agents"]).write_text(MAP, encoding="utf-8")
        policy.write_text(LIFECYCLE_TEXT.replace(
            "Use `review-code-quality` and `review-code-security` in both rounds.", ""
        ), encoding="utf-8")
        result = self.check(reply)
        self.assertEqual(result["decision"], "block")
        self.assertIn("required lifecycle controls", result["reason"])

        policy.write_text(LIFECYCLE_TEXT, encoding="utf-8")
        nested = LIFECYCLE_TEXT.replace(
            "## Merge and outcome\nUse `gh pr merge --squash` with explicit authority.",
            "### Publish reviews\nPublish a `COMMENT` review.\n"
            "## Merge and outcome\nUse `gh pr merge --squash` with explicit authority.",
        )
        policy.write_text(nested, encoding="utf-8")
        self.assertEqual(self.check(reply), {})

        policy.write_text(LIFECYCLE_TEXT, encoding="utf-8")
        Path(artifacts["plan"]).write_text(
            PLAN_TEXT.replace("S-1", "S-99"), encoding="utf-8"
        )
        result = self.check(reply)
        self.assertEqual(result["decision"], "block")
        self.assertIn("scenario", result["reason"])

        Path(artifacts["plan"]).write_text(
            PLAN_TEXT.replace("cumulative command: `npm run gate` in GitHub Actions",
                              "cumulative command: `npm run gate`"),
            encoding="utf-8",
        )
        result = self.check(reply)
        self.assertEqual(result["decision"], "block")
        self.assertIn("run place", result["reason"])

        Path(artifacts["plan"]).write_text(PLAN_TEXT, encoding="utf-8")
        Path(artifacts["plan"]).write_text(
            "## Test approach\n## Milestones\nM-01\n## Progress log", encoding="utf-8"
        )
        result = self.check(reply)
        self.assertEqual(result["decision"], "block")
        self.assertIn("milestone", result["reason"])

        Path(artifacts["plan"]).write_text(PLAN_TEXT, encoding="utf-8")
        policy.write_text("# Lifecycle\n## Merge and outcome\n", encoding="utf-8")
        result = self.check(reply)
        self.assertEqual(result["decision"], "block")
        self.assertIn("required lifecycle sections", result["reason"])

    def test_written_plan_references_must_exist_in_either_design_format(self):
        artifacts = {key: str(self.root / name) for key, name in ARTIFACT_KEY_MAP.items()}
        legacy = (
            "```mermaid\ngraph LR\n```\n| Contract ID | Component | Owning file | Callers |\n"
            "|---|---|---|---|\n| C-01 | app | `src/app/` | None |\n"
            "| `C-03` (formerly C-02) | old | `src/old/` | None |\n\n- **A-01** Boundaries.\n"
            "## 6. User scenarios\n| S-1 | Scenario. |"
        )
        behavioral = (
            "## 2. Architecture\n```mermaid\nflowchart LR\n  Web --> Tools[\"Agent tools\"]\n```\n"
            "| Component | What it owns |\n|---|---|\n| Web | Requests. |\n| **Agent tools** | Tools. |\n\n"
            "## 4. System invariants\n| ID | What must always hold |\n|---|---|\n"
            "| INV-1 · Shared | Members read sessions. |\n| INV-8 · Redaction | Redact. |\n"
            "## 6. User scenarios\n| S-1 | Scenario. |"
        )
        contents = {
            "agents": MAP,
            "plan": PLAN_TEXT,
        }
        for key, path in artifacts.items():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text(contents.get(key, legacy), encoding="utf-8")
        self.events.append({"type": "tool.execution_start", "data": {"toolName": "edit"}})

        def handoff(contracts, invariants):
            return "```planning-handoff-json\n" + json.dumps({
                "agent": "plan-feature", "status": "designed_not_enforced",
                "artifacts": {**artifacts, "feature_plans": []},
                "design_approval": self.approval(),
                "contracts": contracts, "invariants": invariants, "milestones": ["M-01"],
            }) + "\n```"

        self.assertEqual(self.check(handoff(["C-01"], ["A-01"])), {})
        for refs in ((["C-02"], ["A-01"]), (["C-03"], ["A-01"]), (["C-01"], ["A-02"]), (["app"], ["A-01"])):
            self.assertEqual(self.check(handoff(*refs))["decision"], "block")

        Path(artifacts["design"]).write_text(behavioral, encoding="utf-8")
        Path(artifacts["plan"]).write_text(
            PLAN_TEXT.replace("A-01", "INV-1"), encoding="utf-8"
        )
        self.assertEqual(self.check(handoff(["Web", "agent tools"], ["INV-1", "INV-8"])), {})
        for refs in (
            (["C-01"], ["INV-1"]), (["Web"], ["A-01"]), (["Sessions"], ["INV-1"]),
            (["Web"], ["INV-9"]), ([], ["INV-1"]), (["Web"], []), ([""], ["INV-1"]),
        ):
            self.assertEqual(self.check(handoff(*refs))["decision"], "block")

        for design in (
            behavioral.replace("INV-", "RULE-"),
            behavioral.replace("| Component |", "| Module |"),
            behavioral.replace("```mermaid", "```text"),
            behavioral.replace("|---|---|\n| Web", "---\n| Web"),
            behavioral.replace("| Component | What it owns |\n|---|---|", "| Component |\n|---|"),
            behavioral.replace("| Component |", "<!--\n| Component |").replace("Tools. |", "Tools. |\n-->"),
        ):
            Path(artifacts["design"]).write_text(design, encoding="utf-8")
            self.assertEqual(self.check(handoff(["Web"], ["INV-1"]))["decision"], "block")

        stale = behavioral.replace("| INV-8 · Redaction | Redact. |", "") + "\nWeb redacts per INV-8."
        Path(artifacts["design"]).write_text(stale, encoding="utf-8")
        self.assertEqual(self.check(handoff(["Web"], ["INV-8"]))["decision"], "block")

        named = behavioral.replace("| Web | Requests. |", "| Access_Policy | Requests. |")
        Path(artifacts["design"]).write_text(named, encoding="utf-8")
        self.assertEqual(self.check(handoff(["access_policy"], ["INV-1"])), {})
        self.assertEqual(self.check(handoff(["AccessPolicy"], ["INV-1"]))["decision"], "block")
        coded = behavioral.replace("| Web | Requests. |", "| `__init__` | Requests. |\n| `src/*` | Files. |")
        Path(artifacts["design"]).write_text(coded, encoding="utf-8")
        self.assertEqual(self.check(handoff(["__init__", "src/*"], ["INV-1"])), {})
        for name in ("init", "src/"):
            self.assertEqual(self.check(handoff([name], ["INV-1"]))["decision"], "block")

        import os
        import subprocess
        import sys
        from unittest import mock

        import validate_planning_handoff as hook

        cafe = behavioral.replace("| Web | Requests. |", "| Café | Requests. |")
        Path(artifacts["design"]).write_text(cafe, encoding="utf-8")
        payload = {
            "cwd": str(self.root), "transcript_path": str(self.root / "events.jsonl"),
            "agentName": "plan-feature", "response": handoff(["Café"], ["INV-1"]).replace("\\u00e9", "é"),
        }
        self.assertEqual(self.check(payload["response"]), {})
        script = str(Path(hook.__file__).resolve())
        with mock.patch.dict(os.environ, {"PYTHONIOENCODING": "cp1252"}):
            out = subprocess.run(
                [sys.executable, "-B", script], input=json.dumps(payload, ensure_ascii=False).encode(),
                capture_output=True, timeout=60,
            )
        self.assertEqual(json.loads(out.stdout), {})

        Path(artifacts["agents"]).write_text("# Map\n" + " " * 60000 + "x", encoding="utf-8")
        with mock.patch.object(hook, "EVAL_DEADLINE_SECONDS", 2):
            result = hook._evaluate_isolated(payload, None)
        self.assertEqual(result.get("decision"), "block")
        self.assertIn("did not finish", result["reason"])
        Path(artifacts["agents"]).write_text(MAP, encoding="utf-8")

        Path(artifacts["design"]).write_bytes(legacy.encode() + b"\n\x97 Cp1252 dash.")
        Path(artifacts["plan"]).write_text(PLAN_TEXT, encoding="utf-8")
        self.assertEqual(self.check(handoff(["C-01"], ["A-01"])), {})
        self.assertEqual(self.check(handoff(["C-99"], ["A-99"]))["decision"], "block")

        import time
        from validate_planning_handoff import _TABLE_RULE_RE

        started = time.monotonic()
        self.assertIsNone(_TABLE_RULE_RE.match("| " + "--- " * 20000 + "x"))
        self.assertLess(time.monotonic() - started, 2)

    def test_slow_crashing_or_unreadable_checks_block_until_the_retry_limit(self):
        import subprocess
        import sys
        import time
        from unittest import mock

        import validate_planning_handoff as hook

        started = time.monotonic()
        hook._plain("[" * 30000 + "](" * 30000)
        self.assertEqual(len(hook._tables("| a |\n" + "|---|---|\n" * 5000)), 1)
        self.assertLess(time.monotonic() - started, 2)
        interior = "| Component | Owns |\n|---|---|\n| Web | Requests. |\n|---|---|\n| Tools | Tools. |"
        self.assertEqual(hook._tables(interior)[0][1], [["Web", "Requests."]])

        artifacts = {key: str(self.root / name) for key, name in ARTIFACT_KEY_MAP.items()}
        for path in artifacts.values():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text("text", encoding="utf-8")
        real_read = Path.read_text

        def read(path, *args, **kwargs):
            if path.name == Path(artifacts["plan"]).name:
                raise PermissionError("denied")
            return real_read(path, *args, **kwargs)

        with mock.patch.object(Path, "read_text", read):
            issues = hook.validate_planning_artifacts(self.root)
        self.assertTrue(any("Cannot read planning artifact" in issue for issue in issues))

        log = self.root / "events.jsonl"
        log.write_text(json.dumps(self.events[0]), encoding="utf-8")
        payload = {"cwd": str(self.root), "transcript_path": str(log), "agentName": "plan-feature"}
        no_write = {**payload, "response": "Design is current.\n<!-- plan-feature:no-write -->"}
        script = str(Path(hook.__file__).resolve())
        for case, expected in ((no_write, None), ({**payload, "response": "Done."}, "block")):
            out = subprocess.run(
                [sys.executable, "-B", script], input=json.dumps(case),
                capture_output=True, text=True, encoding="utf-8", timeout=60,
            )
            self.assertEqual(json.loads(out.stdout).get("decision"), expected)

        with mock.patch.object(hook, "EVAL_DEADLINE_SECONDS", 0.001):
            self.assertEqual(hook._evaluate_isolated(no_write, None).get("decision"), "block")
        for out, expected in (("", "block"), ('{"checked": false}\n', "block"),
                              ('{"checked": true}\n', "block")):
            crashed = subprocess.CompletedProcess([], 1, out, "Traceback")
            with mock.patch.object(hook.subprocess, "run", return_value=crashed):
                self.assertEqual(hook._evaluate_isolated(no_write, None).get("decision"), expected)
        blocked = {"type": "hook.end", "data": {"hookType": "agentStop", "output": {"decision": "block"}}}
        log.write_text("\n".join(map(json.dumps, [self.events[0], blocked, blocked])), encoding="utf-8")
        out = subprocess.run(
            [sys.executable, "-B", script, "--evaluate"], input=json.dumps({**payload, "response": "Done."}),
            capture_output=True, text=True, encoding="utf-8", timeout=60,
        )
        lines = out.stdout.splitlines()
        self.assertEqual(json.loads(lines[0]), {"checked": True})
        self.assertEqual(json.loads(lines[1]).get("decision"), "block")