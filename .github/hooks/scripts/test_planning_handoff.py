"""Minimal planning and design Stop hook cases."""

import json
import tempfile
import unittest
from pathlib import Path

from hash_design_manifest import design_manifest_digest
from validate_planning_handoff import _clean, evaluate_hook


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

    def test_linked_plan_and_absolute_paths_are_accepted(self):
        linked = {
            "kind": "edit",
            "path": str(self.root / "docs/exec-plans/active/plan-browser.md"),
        }
        self.assertEqual(self.check("plan-feature", "Wrote plan.", [linked]), {})

    def test_design_manifest_evidence_files_are_accepted(self):
        evidence = {
            "kind": "edit",
            "path": "docs/design-docs/edge-ssh-probe.md",
        }
        self.assertEqual(self.check("talk-feature", "Wrote design evidence.", [evidence]), {})

    def test_extended_windows_paths_are_cleaned_without_losing_unc(self):
        self.assertEqual(_clean(r"\\?\C:\repo"), r"C:\repo")
        self.assertEqual(_clean(r"\\?\UNC\server\share\repo"), r"\\server\share\repo")

    def test_design_manifest_digest_binds_paths_bytes_and_terminators(self):
        folder = self.root / "docs/design-docs"
        folder.mkdir(parents=True)
        (folder / "b.md").write_bytes(b"b")
        (folder / "a.md").write_bytes(b"a")
        expected = __import__("hashlib").sha256(
            b"docs/design-docs/a.md\0a\0docs/design-docs/b.md\0b\0"
        ).hexdigest()
        self.assertEqual(
            design_manifest_digest(self.root),
            f"sha256:{expected}",
        )

    def test_other_agent_edits_do_not_satisfy_the_write(self):
        events = [
            {"type": "user.message", "data": {"content": "Do the work."}},
            {
                "type": "tool.execution_complete",
                "data": {
                    "success": True,
                    "agent_name": "review-design-docs",
                    "fileEdits": [
                        {
                            "kind": "edit",
                            "path": "docs/exec-plans/active/plan.md",
                        }
                    ],
                },
            },
            {"type": "assistant.message", "data": {"content": "Done."}},
        ]
        self.log.write_text(
            "\n".join(map(json.dumps, events)),
            encoding="utf-8",
        )
        result = evaluate_hook(
            {"cwd": str(self.root), "transcript_path": str(self.log)},
            "plan-feature",
        )
        self.assertEqual(result["decision"], "block")

    def test_invocation_id_and_stop_retry_preserve_the_author_write(self):
        events = [
            {"type": "user.message", "data": {"agentId": "planner-1"}},
            {
                "type": "tool.execution_complete",
                "data": {
                    "success": True,
                    "agentId": "planner-1",
                    "fileEdits": [
                        {
                            "kind": "edit",
                            "path": "docs/exec-plans/active/plan.md",
                        }
                    ],
                },
            },
            {
                "type": "assistant.message",
                "data": {"agentId": "planner-1", "content": "Wrote plan."},
            },
            {
                "type": "user.message",
                "data": {"agentId": "reviewer-1", "content": "Try again."},
            },
            {
                "type": "assistant.message",
                "data": {"agentId": "reviewer-1", "content": "Done."},
            },
        ]
        self.log.write_text(
            "\n".join(map(json.dumps, events)),
            encoding="utf-8",
        )
        result = evaluate_hook(
            {
                "cwd": str(self.root),
                "agent_id": "planner-1",
                "stop_hook_active": True,
                "transcript_path": str(self.log),
            },
            "plan-feature",
        )
        self.assertEqual(result, {})

    def test_stop_followup_cannot_erase_the_original_edit(self):
        events = [
            {"type": "user.message", "data": {"content": "Write the plan."}},
            {
                "type": "tool.execution_complete",
                "data": {
                    "success": True,
                    "fileEdits": [
                        {
                            "kind": "edit",
                            "path": "docs/exec-plans/active/plan.md",
                        }
                    ],
                },
            },
            {
                "type": "hook.execution_complete",
                "data": {"decision": "block", "reason": "missing marker"},
            },
            {
                "type": "user.message",
                "data": {"content": "Stop hook requested another reply."},
            },
            {
                "type": "assistant.message",
                "data": {"content": "No edit.\n<!-- plan-feature:no-write -->"},
            },
        ]
        self.log.write_text(
            "\n".join(map(json.dumps, events)),
            encoding="utf-8",
        )
        result = evaluate_hook(
            {
                "cwd": str(self.root),
                "stop_hook_active": True,
                "transcript_path": str(self.log),
            },
            "plan-feature",
        )
        self.assertEqual(result["decision"], "block")

        events[-1]["data"]["content"] = "Corrected plan handoff."
        self.log.write_text(
            "\n".join(map(json.dumps, events)),
            encoding="utf-8",
        )
        self.assertEqual(
            evaluate_hook(
                {
                    "cwd": str(self.root),
                    "stop_hook_active": True,
                    "transcript_path": str(self.log),
                },
                "plan-feature",
            ),
            {},
        )

    def test_invocation_id_rejects_another_instance_with_the_same_role(self):
        events = [
            {"type": "user.message", "data": {"agentId": "planner-a"}},
            {
                "type": "tool.execution_complete",
                "data": {
                    "success": True,
                    "agentId": "planner-b",
                    "agentName": "plan-feature",
                    "fileEdits": [
                        {
                            "kind": "edit",
                            "path": "docs/exec-plans/active/plan.md",
                        }
                    ],
                },
            },
            {
                "type": "assistant.message",
                "data": {"agentId": "planner-a", "content": "Done."},
            },
        ]
        self.log.write_text(
            "\n".join(map(json.dumps, events)),
            encoding="utf-8",
        )
        result = evaluate_hook(
            {
                "cwd": str(self.root),
                "agent_id": "planner-a",
                "transcript_path": str(self.log),
            },
            "plan-feature",
        )
        self.assertEqual(result["decision"], "block")

    def test_other_agents_are_not_checked(self):
        self.assertEqual(self.check("review-code-quality", "Done."), {})

    def test_write_must_be_a_successful_current_exact_path(self):
        good = {"kind": "edit", "path": "docs/exec-plans/active/plan.md"}
        self.assertEqual(
            self.check("plan-feature", "Wrote plan.", [good]), {}
        )
        bad = [
            {"kind": "delete", "path": "docs/exec-plans/active/plan.md"},
            {"kind": "edit", "path": "../docs/exec-plans/active/plan.md"},
            {"kind": "edit", "path": "/docs/exec-plans/active/plan.md"},
        ]
        self.log.write_text(
            "\n".join(map(json.dumps, [
                {"type": "user.message", "data": {"content": "Previous."}},
                {"type": "tool.execution_complete",
                 "data": {"success": True, "fileEdits": [good]}},
                {"type": "user.message", "data": {"content": "Current."}},
                {"type": "tool.execution_complete",
                 "data": {"success": True, "fileEdits": bad}},
                {"type": "assistant.message", "data": {"content": "Done."}},
            ])),
            encoding="utf-8",
        )
        result = evaluate_hook(
            {"cwd": str(self.root), "transcript_path": str(self.log)},
            "plan-feature",
        )
        self.assertEqual(result["decision"], "block")

    def test_no_write_marker_must_be_explicit_and_final(self):
        marker = "<!-- plan-feature:no-write -->"
        self.assertEqual(
            self.check("plan-feature", "Explaining the marker " + marker)["decision"],
            "block",
        )
        self.assertEqual(
            self.check("plan-feature", "Blocked because design is unresolved.\n" + marker),
            {},
        )
        self.assertEqual(self.check("plan-feature", marker), {})
        self.assertEqual(
            self.check("plan-feature", "    " + marker)["decision"], "block"
        )

    def test_no_write_marker_cannot_hide_a_write(self):
        edit = {"kind": "edit", "path": "docs/exec-plans/active/plan.md"}
        self.assertEqual(
            self.check(
                "plan-feature",
                "No write.\n<!-- plan-feature:no-write -->",
                [edit],
            )["decision"],
            "block",
        )

    def test_no_write_marker_rejects_ambiguous_shell_execution(self):
        events = [
            {"type": "user.message", "data": {"content": "Do the work."}},
            {
                "type": "tool.execution_complete",
                "data": {
                    "success": True,
                    "tool_name": "execute",
                    "input": "Write-Output test > AGENTS.md",
                },
            },
            {
                "type": "assistant.message",
                "data": {"content": "No edit.\n<!-- plan-feature:no-write -->"},
            },
        ]
        self.log.write_text(
            "\n".join(map(json.dumps, events)),
            encoding="utf-8",
        )
        result = evaluate_hook(
            {"cwd": str(self.root), "transcript_path": str(self.log)},
            "plan-feature",
        )
        self.assertEqual(result["decision"], "block")

    def test_sdk_shell_events_are_correlated_and_digest_tool_is_read_only(self):
        base = [
            {"type": "user.message", "data": {"content": "Check approval."}},
            {
                "type": "tool.execution_start",
                "data": {
                    "toolCallId": "hash-1",
                    "toolName": "execute",
                    "command": (
                        "python -B "
                        ".github/hooks/scripts/hash_design_manifest.py"
                    ),
                },
            },
            {
                "type": "tool.execution_complete",
                "data": {"toolCallId": "hash-1", "success": True},
            },
            {
                "type": "assistant.message",
                "data": {"content": "No edit.\n<!-- plan-feature:no-write -->"},
            },
        ]
        self.log.write_text(
            "\n".join(map(json.dumps, base)),
            encoding="utf-8",
        )
        self.assertEqual(
            evaluate_hook(
                {"cwd": str(self.root), "transcript_path": str(self.log)},
                "plan-feature",
            ),
            {},
        )
        base[1]["data"]["command"] = (
            "python -c \"import hashlib;"
            "open('docs/design-docs/design.md','a').write('x');"
            "print(hashlib.sha256(b'x').hexdigest())\""
        )
        self.log.write_text(
            "\n".join(map(json.dumps, base)),
            encoding="utf-8",
        )
        self.assertEqual(
            evaluate_hook(
                {"cwd": str(self.root), "transcript_path": str(self.log)},
                "plan-feature",
            )["decision"],
            "block",
        )

    def test_partial_file_edits_are_not_hidden_by_no_write(self):
        self.assertEqual(
            self.check(
                "plan-feature",
                "No edit.\n<!-- plan-feature:no-write -->",
                [{"kind": "edit", "path": "docs/exec-plans/active/plan.md"}],
            )["decision"],
            "block",
        )


if __name__ == "__main__":
    unittest.main()
