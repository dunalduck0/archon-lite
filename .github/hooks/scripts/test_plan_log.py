"""Plan progress history guard cases."""

import subprocess
import tempfile
import unittest
from pathlib import Path

from check_plan_log import check_plan_log, choose_plan_history, read_plan_history

HEADING = "## Progress log\n\n"
HISTORY = "- Started\n  Details\n- Done"
BASE = f"Status: draft\n{HEADING}{HISTORY}\n\n## Notes\nOld notes\n"


class PlanLogTest(unittest.TestCase):
    def test_allows_external_changes_crlf_and_multiple_appended_entries(self):
        current = (
            f"Status: approved\n{HEADING}{HISTORY}\n- New\n- More\n\n"
            "## Notes\nRevised\n"
        )
        check_plan_log(BASE, current.replace("\n", "\r\n"))
        check_plan_log(BASE, HEADING + HISTORY)

    def test_allows_a_restored_log_but_validates_its_first_entry(self):
        check_plan_log(None, HEADING + HISTORY)
        with self.assertRaisesRegex(ValueError, "Progress log"):
            check_plan_log(None, HEADING + "Status: draft")

    def test_rejects_historical_changes(self):
        changes = (
            "- Started\n  Details \n- Done",
            "- Started\n  Details",
            "- Done\n- Started\n  Details",
            "- Started\n  Details\n- Extra\n- Done",
            HISTORY + " now",
            HISTORY + "\n  More details",
        )
        for changed in changes:
            with self.subTest(changed=changed):
                with self.assertRaisesRegex(ValueError, "Progress log"):
                    check_plan_log(BASE, HEADING + changed)

    def test_rejects_missing_or_ambiguous_log_sections(self):
        with self.assertRaisesRegex(ValueError, "exactly one"):
            check_plan_log(BASE, "## Notes\n")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            check_plan_log(BASE, BASE + HEADING)

    def test_uses_feature_history_when_base_history_is_unrelated(self):
        feature = HEADING + HISTORY + "\n- Feature\n"
        self.assertEqual(
            choose_plan_history(HEADING + "- Unrelated\n", feature),
            feature,
        )
        self.assertEqual(
            choose_plan_history(HEADING + HISTORY, feature),
            HEADING + HISTORY,
        )

    def test_finds_the_last_plan_before_a_deletion(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.git(root, "init", "--quiet")
            self.git(root, "config", "user.email", "test@example.invalid")
            self.git(root, "config", "user.name", "Test")
            plan = root / "docs/exec-plans/active/plan.md"
            plan.parent.mkdir(parents=True)
            plan.write_text(BASE, encoding="utf-8")
            self.git(root, "add", ".")
            self.git(root, "commit", "--quiet", "-m", "add plan")
            plan.unlink()
            self.git(root, "add", ".")
            self.git(root, "commit", "--quiet", "-m", "delete plan")
            self.assertEqual(read_plan_history("HEAD", root), BASE)

    @staticmethod
    def git(root: Path, *args: str) -> str:
        return subprocess.run(
            ["git", *args],
            cwd=root,
            check=True,
            capture_output=True,
            encoding="utf-8",
        ).stdout


if __name__ == "__main__":
    unittest.main()
