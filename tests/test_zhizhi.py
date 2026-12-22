import json
import os
import unittest

from scripts.fetchers.zhizhi import (
    _parse_agentic_cell,
    _two_way_additive,
    merge_subchannel_rows,
    parse_agentic_csv,
    parse_logic_csv,
)

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestZhizhiFetcher(unittest.TestCase):
    def test_parse_agentic_cell_zero_and_missing_tokens(self):
        zero_cases = [
            "Failed",
            "failed",
            "Failed(5/9)",
            "FAILED (3/9)",
            "Timeout",
            "timeout",
            "Timeout(132.23)",
            "TIMEOUT (60s)",
            "12/Failed(5/9)",
            "8/Timeout(99.5)",
        ]
        for raw in zero_cases:
            with self.subTest(raw=raw):
                self.assertEqual(_parse_agentic_cell(raw), 0.0)

        missing_cases = ["Skip", "skip", "Skip(cost)", "Pending", "pending", "", "   ", None]
        for raw in missing_cases:
            with self.subTest(raw=raw):
                self.assertIsNone(_parse_agentic_cell(raw))

    def test_parse_agentic_cell_letter_grades(self):
        expected = {
            "Perfect($33.44)": 4.5,
            "4/A+($53.57)": 4.25,
            "Pass": 4.2,
            "6/A($46.49)": 4.0,
            "8/B+($7.71)": 3.5,
            "18/B($142.89)": 3.0,
            "30/C+($5.77)": 2.5,
            "34/C(9.9)": 2.0,
            "19/D+(6.07)": 1.5,
            "26/D($0.15)": 1.0,
        }
        for raw, val in expected.items():
            with self.subTest(raw=raw):
                self.assertAlmostEqual(_parse_agentic_cell(raw), val, places=6)

    def test_two_way_additive_difficulty_adjustment_and_min_observed(self):
        # Task 0 is easy (+1), Task 1 is medium (0), Task 2 & 3 are hard (-1).
        # Model 0: all 4 tasks, avg = 3.0
        # Model 1: same ability as Model 0, skips easy task 0, only runs medium+hard -> should match Model 0!
        # Model 2: only 2 observed tasks (< min_observed=3) -> must return None.
        matrix = [
            [4.0, 3.0, 2.0, 2.0],
            [None, 3.0, 2.0, 2.0],
            [4.0, 3.0, None, None],
            [3.0, 2.0, 1.0, 1.0],
        ]
        scores = _two_way_additive(matrix, min_observed=3, iters=120)
        self.assertIsNotNone(scores[0])
        self.assertIsNotNone(scores[1])
        self.assertIsNone(scores[2])
        self.assertIsNotNone(scores[3])
        self.assertAlmostEqual(scores[0], scores[1], places=4)
        self.assertGreater(scores[0], scores[3])

    def test_strict_per_effort_separation_and_dual_subchannel_merge(self):
        agentic_csv = "\n".join([
            "Model,T1,T2,T3,T4,Scaffold,Think",
            "Opus 5.5 (max),Perfect($1),4/A+($2),6/A($3),Skip,Claude Code,Yes",
            "GPT-6 Astra (max),4/A+($1),5/A($2),8/B+($3),Pending,Codex,Yes",
            "Grok 4.7 (high),8/B($1),14/C+($2),12/C+($3),Skip,OpenCode,Yes",
            "MiniMax-M4 (max),4/A(1),7/A(2),Timeout(132.23),Failed(5/9),MiniMax,Yes",
            "Gemini 4 Neon (xhigh),4/A($1),6/A+($2),Pass,Perfect($3),Gemini,Yes",
            "GLM-5.3-Flash (max),9/B(1),Failed(2/9),Skip,Skip,OpenCode,Yes",
        ])
        logic_csv = "\n".join([
            "模型,极限分数,中位分数",
            "Opus 5.5 (xhigh ~Estimated),70.0,62.87",
            "Opus 5.5 (low),50.0,43.02",
            "GPT-6 Astra (xhigh),85.0,79.54",
            "Grok 4.7 (xhigh),44.0,38.68",
            "MiniMax-M4 (max),50.0,45.08",
            "Gemini 4 Carbon (high),68.0,61.73",
            "GLM-5.3-Flash (max),35.0,28.80",
        ])
        aliases = {
            "opus55": "Claude Opus 5.5",
            "gpt6astra": "GPT-6 Astra",
            "minimaxm4": "MiniMax M4",
            "glm53flash": "GLM 5.3 Flash",
        }
        a_scores = parse_agentic_csv(agentic_csv, aliases=aliases, min_observed=3)
        l_scores = parse_logic_csv(logic_csv, aliases=aliases)
        rows = merge_subchannel_rows(l_scores, a_scores)

        by_pair = {(r["model"], r["extra"]["effort"]): r for r in rows}

        # Opus 5.5 max (Agentic) and xhigh (Logic) MUST stay strictly separate; low filtered out.
        self.assertIn(("Claude Opus 5.5", "max"), by_pair)
        self.assertIn(("Claude Opus 5.5", "xhigh"), by_pair)
        self.assertNotIn(("Claude Opus 5.5", "low"), by_pair)

        opus_max = by_pair[("Claude Opus 5.5", "max")]
        self.assertIsNotNone(opus_max["extra"]["agentic"])
        self.assertIsNone(opus_max["extra"]["logic"])
        self.assertEqual(opus_max["extra"]["observed"], 3)
        self.assertEqual(opus_max["extra"]["total_tasks"], 4)
        self.assertAlmostEqual(opus_max["score"], opus_max["extra"]["agentic"], places=2)

        opus_xhigh = by_pair[("Claude Opus 5.5", "xhigh")]
        self.assertIsNone(opus_xhigh["extra"]["agentic"])
        self.assertAlmostEqual(opus_xhigh["extra"]["logic"], 62.87, places=2)
        self.assertIsNone(opus_xhigh["extra"]["observed"])
        self.assertAlmostEqual(opus_xhigh["score"], 62.87, places=2)

        # GPT-6 Astra and Grok 4.7 also strictly separated across efforts.
        self.assertIsNotNone(by_pair[("GPT-6 Astra", "max")]["extra"]["agentic"])
        self.assertIsNone(by_pair[("GPT-6 Astra", "max")]["extra"]["logic"])
        self.assertIsNone(by_pair[("GPT-6 Astra", "xhigh")]["extra"]["agentic"])
        self.assertAlmostEqual(by_pair[("GPT-6 Astra", "xhigh")]["extra"]["logic"], 79.54, places=2)

        self.assertIsNotNone(by_pair[("Grok 4.7", "high")]["extra"]["agentic"])
        self.assertIsNone(by_pair[("Grok 4.7", "high")]["extra"]["logic"])
        self.assertIsNone(by_pair[("Grok 4.7", "xhigh")]["extra"]["agentic"])
        self.assertAlmostEqual(by_pair[("Grok 4.7", "xhigh")]["extra"]["logic"], 38.68, places=2)

        # MiniMax M4 (max) appears in BOTH sub-boards with Timeout/Failed counted as 0.0 -> observed=4/4.
        mm = by_pair[("MiniMax M4", "max")]
        self.assertIsNotNone(mm["extra"]["agentic"])
        self.assertAlmostEqual(mm["extra"]["logic"], 45.08, places=2)
        self.assertEqual(mm["extra"]["observed"], 4)
        self.assertEqual(mm["extra"]["total_tasks"], 4)
        expected_combo = round(0.6 * mm["extra"]["agentic"] + 0.4 * mm["extra"]["logic"], 2)
        self.assertAlmostEqual(mm["score"], expected_combo, delta=0.02)

        # Single-sided models preserved.
        self.assertIsNotNone(by_pair[("Gemini 4 Neon", "xhigh")]["extra"]["agentic"])
        self.assertIsNone(by_pair[("Gemini 4 Neon", "xhigh")]["extra"]["logic"])
        self.assertIsNone(by_pair[("Gemini 4 Carbon", "high")]["extra"]["agentic"])
        self.assertAlmostEqual(by_pair[("Gemini 4 Carbon", "high")]["extra"]["logic"], 61.73, places=2)

        # GLM-5.3-Flash had only 2 Agentic tasks (< 3) so Agentic is None, while Logic is preserved.
        glm_flash = by_pair[("GLM 5.3 Flash", "max")]
        self.assertIsNone(glm_flash["extra"]["agentic"])
        self.assertAlmostEqual(glm_flash["extra"]["logic"], 28.80, places=2)

    def test_live_zhizhi_json_schema_and_effort_separation(self):
        path = os.path.join(REPO_ROOT, "data", "zhizhi.json")
        with open(path, "r", encoding="utf-8") as f:
            payload = json.load(f)
        self.assertEqual(payload["status"], "ok")
        models = payload["models"]
        self.assertGreaterEqual(len(models), 40)

        a_cnt = sum(1 for m in models if m["extra"]["agentic"] is not None)
        l_cnt = sum(1 for m in models if m["extra"]["logic"] is not None)
        self.assertGreaterEqual(a_cnt, 25)
        self.assertGreaterEqual(l_cnt, 34)

        by_pair = {(m["model"], m["extra"].get("effort")): m for m in models}
        self.assertIsNotNone(by_pair[("Claude Opus 5.5", "max")]["extra"]["agentic"])
        self.assertIsNone(by_pair[("Claude Opus 5.5", "max")]["extra"]["logic"])
        self.assertIsNone(by_pair[("Claude Opus 5.5", "xhigh")]["extra"]["agentic"])
        self.assertIsNotNone(by_pair[("Claude Opus 5.5", "xhigh")]["extra"]["logic"])

        self.assertIsNotNone(by_pair[("GPT-6 Astra", "max")]["extra"]["agentic"])
        self.assertIsNone(by_pair[("GPT-6 Astra", "max")]["extra"]["logic"])
        self.assertIsNone(by_pair[("GPT-6 Astra", "xhigh")]["extra"]["agentic"])
        self.assertIsNotNone(by_pair[("GPT-6 Astra", "xhigh")]["extra"]["logic"])

        for m in models:
            a = m["extra"]["agentic"]
            l = m["extra"]["logic"]
            self.assertTrue(a is not None or l is not None)
            if a is not None and l is not None:
                self.assertAlmostEqual(m["score"], round(0.6 * a + 0.4 * l, 2), delta=0.02)
            elif a is not None:
                self.assertAlmostEqual(m["score"], a, delta=0.02)
            else:
                self.assertAlmostEqual(m["score"], l, delta=0.02)


if __name__ == "__main__":
    unittest.main()
