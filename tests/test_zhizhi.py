import unittest
from unittest.mock import patch

from scripts.common import normalize_model_row
from scripts.fetchers import zhizhi


class TestParseAgenticCell(unittest.TestCase):
    def test_failed_and_timeout_variants_score_zero(self):
        zero_cases = [
            "Failed",
            "failed",
            "FAILED",
            "Failed(5/9)",
            "failed(5/9)",
            "Failed (5/9)",
            "Failed($12.34)",
            "Timeout",
            "timeout",
            "TIMEOUT",
            "Timeout(132.23)",
            "timeout(132.23)",
            "Timeout (132.23)",
            "Timeout($4.50)",
        ]
        for raw in zero_cases:
            with self.subTest(raw=raw):
                self.assertEqual(zhizhi._parse_agentic_cell(raw), 0.0)

    def test_missing_tokens_return_none(self):
        for raw in [None, "", "   ", "Skip", "skip", "Pending", "pending", "Unknown"]:
            with self.subTest(raw=raw):
                self.assertIsNone(zhizhi._parse_agentic_cell(raw))

    def test_grade_mapping(self):
        cases = [
            ("Perfect($33.44)", 4.5),
            ("4/A+($53.57)", 4.25),
            ("Pass", 4.2),
            ("6/A($46.49)", 4.0),
            ("B+($14.64)", 3.5),
            ("18/B($142.89)", 3.0),
            ("30/C+($5.77)", 2.5),
            ("C(1.20)", 2.0),
            ("19/D+(6.07)", 1.5),
            ("D(54.30)", 1.0),
        ]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(zhizhi._parse_agentic_cell(raw), expected)


class TestTwoWayAdditive(unittest.TestCase):
    def test_min_observed_filter_and_ordering(self):
        matrix = [
            [4.5, 4.0, 4.2, None],  # strong, 3 observed
            [3.0, 3.0, 3.0, 3.0],   # mid, 4 observed
            [1.0, 0.0, 0.0, None],  # weak with failed/timeout, 3 observed
            [4.5, 4.5, None, None], # only 2 observed -> excluded
        ]
        scores = zhizhi._two_way_additive(matrix, min_observed=3)
        self.assertIsNotNone(scores[0])
        self.assertIsNotNone(scores[1])
        self.assertIsNotNone(scores[2])
        self.assertIsNone(scores[3])
        self.assertGreater(scores[0], scores[1])
        self.assertGreater(scores[1], scores[2])

    def test_hard_task_difficulty_adjustment(self):
        # Task 0 is easy (everyone scores high); Task 3 is hard.
        # Model A completes the hard task (score 2.0); Model B skips it.
        # Under exact additive effects, skipping the hard task must not inflate Model B's score.
        matrix = [
            [4.5, 4.0, 3.0, 2.0],
            [4.5, 4.0, 3.0, None],
            [4.0, 3.5, 2.5, 1.5],
            [3.5, 3.0, 2.0, 1.0],
        ]
        scores = zhizhi._two_way_additive(matrix, min_observed=3)
        self.assertAlmostEqual(scores[0], scores[1], places=6)


class TestParseAgenticCsvAndFetch(unittest.TestCase):
    SAMPLE_CSV = "\n".join([
        "Model,T1,T2,T3,T4,Scaffold,Think",
        "Opus 5.5 (max),Pass,Perfect($10),6/A($20),Pending,Claude Code,1",
        "GPT-6.3 Astra (high),Pass,4/A+($5),B($3),Skip,Codex CLI,1",
        "GPT-6 Astra (max),5/A+($6),Failed(5/9),Timeout(132.23),B+($4),Codex CLI,1",
        "Gemini 4 Neon (xhigh),4/A($1),6/A+($2),Pass,8/B+($3),OpenCode CLI,1",
        "Grok 4.7 (high),8/B($7),14/C+($4),12/C+($20),Skip,Grok Build,1",
        "Qwen4-Max(xhigh),10/B($8),20/C($21),8/B($15),D($11),Claude Code,1",
        "DroppedModel (high),8/B($1),Failed,Skip,Pending,Claude Code,1",
        "GPT-6 Astra (high),Pass,Pass,Pass,Skip,Codex CLI,1",
    ])

    def test_preserves_effort_tags_and_separate_tiers(self):
        rows = [normalize_model_row(r) for r in zhizhi._parse_agentic_csv(self.SAMPLE_CSV)]
        keys = {(r["model"], r["extra"].get("effort")) for r in rows}
        self.assertIn(("Claude Opus 5.5", "max"), keys)
        self.assertIn(("GPT-6.3 Astra", "high"), keys)
        self.assertIn(("GPT-6 Astra", "max"), keys)
        self.assertIn(("GPT-6 Astra", "high"), keys)
        self.assertIn(("Gemini 4 Neon", "xhigh"), keys)
        self.assertIn(("Grok 4.7", "high"), keys)
        self.assertIn(("Qwen4 Max", "xhigh"), keys)
        self.assertNotIn(("DroppedModel", "high"), keys)
        for idx, row in enumerate(rows, 1):
            self.assertEqual(row["rank"], idx)
            self.assertNotIn("reasoning", row["extra"])

    def test_fetch_uses_only_code_v3_latest_csv(self):
        with patch.object(zhizhi, "_fetch_latest_csv", return_value=self.SAMPLE_CSV) as mock_fetch:
            rows = zhizhi.fetch()
        mock_fetch.assert_called_once_with(zhizhi.AGENTIC_BASE)
        self.assertEqual(len(rows), 7)

    def test_fetch_raises_when_no_qualifying_rows(self):
        empty_csv = "Model,T1,T2,T3,Scaffold,Think\nOnlyTwo (high),Pass,Skip,Pending,CLI,1\n"
        with patch.object(zhizhi, "_fetch_latest_csv", return_value=empty_csv):
            with self.assertRaises(RuntimeError):
                zhizhi.fetch()

    def test_dedupes_same_canonical_model_and_effort(self):
        dup_csv = "\n".join([
            "Model,T1,T2,T3,Scaffold,Think",
            "Qwen4-Max(xhigh),Pass,Pass,Pass,Claude Code,1",
            "Qwen4 Max (xhigh),B,B,B,Claude Code,1",
            "Other (high),A,A,A,Claude Code,1",
        ])
        rows = zhizhi._parse_agentic_csv(dup_csv)
        qwen_rows = [r for r in rows if "qwen4" in r["model"].lower()]
        self.assertEqual(len(qwen_rows), 1)
        self.assertEqual(qwen_rows[0]["extra"]["effort"], "xhigh")


if __name__ == "__main__":
    unittest.main()
