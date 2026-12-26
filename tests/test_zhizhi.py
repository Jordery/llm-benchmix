import json
import os
import unittest
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import requests

from scripts.fetchers import zhizhi
from scripts.fetchers.zhizhi import (
    AGENTIC_BASE,
    _fetch_agentic_scores,
    _parse_agentic_cell,
    _two_way_additive,
    merge_subchannel_rows,
    parse_agentic_csv,
    parse_agentic_json,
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

    def test_parse_agentic_json_mixed_cells_and_string_or_dict_input(self):
        payload = {
            "schemaVersion": 2,
            "defaultLocale": "zh-CN",
            "columns": {
                "model": "Model",
                "H": "Simple Model(H)",
                "J": "Animation(J)",
                "K": "Data Process(K)",
                "L": "Metal(L)",
                "unprompted": "Unprompted",
                "scaffold": "Scaffold",
                "think": "Think",
            },
            "rows": [
                {
                    "cells": {
                        "model": "Opus 5.5 (max)",
                        "H": {"minus": 0, "grade": "Perfect", "cost": "10.00", "duration": 50.0},
                        "J": {"minus": 4, "grade": "A+", "cost": "12.00", "duration": 80.0},
                        "K": "Pass",
                        "L": "Skip",
                        "unprompted": "2",
                        "scaffold": "Claude Code",
                        "think": "1",
                    },
                    "insights": {},
                },
                {
                    "cells": {
                        "model": "MiniMax-M4 (max)",
                        "H": {"minus": 6, "grade": "A", "cost": "3.00", "duration": 60.0},
                        "J": {"grade": "Failed", "duration": 100.0},
                        "K": "Timeout",
                        "L": None,
                        "unprompted": "0",
                        "scaffold": "Claude Code",
                        "think": "1",
                    }
                },
                {
                    "cells": {
                        "model": "GLM-5.3-Flash (max)",
                        "H": {"grade": "B", "minus": 10},
                        "J": {"grade": None},
                        "K": {},
                        "L": "Pending",
                        "unprompted": "1",
                        "scaffold": "Claude Code",
                        "think": "1",
                    }
                },
                {
                    "cells": {
                        "model": "Qwen4-Max (xhigh)",
                        "H": "Failed",
                        "J": "Pass",
                        "K": "",
                        "L": {"grade": "B+", "minus": 8},
                        "unprompted": "3",
                        "scaffold": "Claude Code",
                        "think": "1",
                    }
                },
            ],
        }
        aliases = {
            "opus55": "Claude Opus 5.5",
            "minimaxm4": "MiniMax M4",
            "glm53flash": "GLM 5.3 Flash",
            "qwen4max": "Qwen4 Max",
        }
        from_dict = parse_agentic_json(payload, aliases=aliases, min_observed=3)
        from_str = parse_agentic_json(json.dumps(payload), aliases=aliases, min_observed=3)
        self.assertEqual(from_dict, from_str)

        # unprompted/model/scaffold/think are excluded -> 4 task columns (H, J, K, L).
        self.assertIn(("claudeopus55", "max"), from_dict)
        self.assertEqual(from_dict[("claudeopus55", "max")]["observed"], 3)
        self.assertEqual(from_dict[("claudeopus55", "max")]["total_tasks"], 4)

        self.assertIn(("minimaxm4", "max"), from_dict)
        self.assertEqual(from_dict[("minimaxm4", "max")]["observed"], 3)
        self.assertEqual(from_dict[("minimaxm4", "max")]["total_tasks"], 4)

        self.assertIn(("qwen4max", "xhigh"), from_dict)
        self.assertEqual(from_dict[("qwen4max", "xhigh")]["observed"], 3)

        # GLM-5.3-Flash has only 1 observed task ({"grade": None}, {}, "Pending" all missing).
        self.assertNotIn(("glm53flash", "max"), from_dict)

        # Merge contract unchanged.
        merged = merge_subchannel_rows(
            parse_logic_csv("模型,极限分数,中位分数\nMiniMax-M4 (max),50.0,45.08", aliases=aliases),
            from_dict,
        )
        mm = next(r for r in merged if r["model"] == "MiniMax M4")
        self.assertEqual(set(mm["extra"].keys()), {"agentic", "logic", "observed", "total_tasks", "effort"})
        self.assertEqual(mm["extra"]["observed"], 3)
        self.assertEqual(mm["extra"]["total_tasks"], 4)
        self.assertEqual(mm["extra"]["effort"], "max")
        self.assertAlmostEqual(mm["extra"]["logic"], 45.08, places=2)
        self.assertAlmostEqual(mm["score"], round(0.6 * mm["extra"]["agentic"] + 0.4 * 45.08, 2), delta=0.02)

    def test_parse_agentic_json_matches_equivalent_csv(self):
        csv_text = "\n".join([
            "Model,H,J,K,L,Scaffold,Think",
            "Opus 5.5 (max),Perfect($1),4/A+($2),Pass,Skip,Claude Code,Yes",
            "GPT-6 Astra (max),6/A($1),8/B+($2),Failed(5/9),Pending,Codex,Yes",
            "MiniMax-M4 (max),10/B($1),Timeout(60),14/C+($3),Skip,Claude Code,Yes",
        ])
        json_payload = {
            "schemaVersion": 2,
            "defaultLocale": "zh-CN",
            "columns": {
                "model": "Model",
                "H": "Simple Model(H)",
                "J": "Animation(J)",
                "K": "Data Process(K)",
                "L": "Metal(L)",
                "scaffold": "Scaffold",
                "think": "Think",
            },
            "rows": [
                {"cells": {"model": "Opus 5.5 (max)", "H": {"grade": "Perfect"}, "J": {"minus": 4, "grade": "A+"}, "K": "Pass", "L": "Skip", "scaffold": "Claude Code", "think": "1"}},
                {"cells": {"model": "GPT-6 Astra (max)", "H": {"minus": 6, "grade": "A"}, "J": {"minus": 8, "grade": "B+"}, "K": {"grade": "Failed"}, "L": "Pending", "scaffold": "Codex", "think": "1"}},
                {"cells": {"model": "MiniMax-M4 (max)", "H": {"minus": 10, "grade": "B"}, "J": {"grade": "Timeout"}, "K": {"minus": 14, "grade": "C+"}, "L": "Skip", "scaffold": "Claude Code", "think": "1"}},
            ],
        }
        aliases = {"opus55": "Claude Opus 5.5", "gpt6astra": "GPT-6 Astra", "minimaxm4": "MiniMax M4"}
        from_csv = parse_agentic_csv(csv_text, aliases=aliases, min_observed=3)
        from_json = parse_agentic_json(json_payload, aliases=aliases, min_observed=3)
        self.assertEqual(set(from_csv.keys()), set(from_json.keys()))
        for key in from_csv:
            self.assertEqual(from_csv[key]["model"], from_json[key]["model"])
            self.assertEqual(from_csv[key]["effort"], from_json[key]["effort"])
            self.assertEqual(from_csv[key]["observed"], from_json[key]["observed"])
            self.assertEqual(from_csv[key]["total_tasks"], from_json[key]["total_tasks"])
            self.assertAlmostEqual(from_csv[key]["score"], from_json[key]["score"], places=9)

    def test_parse_agentic_json_dual_scaffold_selects_higher_score(self):
        payload = {
            "schemaVersion": 2,
            "defaultLocale": "zh-CN",
            "columns": {
                "model": "Model",
                "H": "Simple Model(H)",
                "J": "Animation(J)",
                "K": "Data Process(K)",
                "L": "Metal(L)",
                "M": "Science(M)",
                "N": "Rust App(N)",
                "O": "Debug(O)",
                "P": "Layout(P)",
                "Q": "Optimization(Q)",
                "scaffold": "Scaffold",
                "think": "Think",
            },
            "rows": [
                {
                    "cells": {
                        "model": "Kimi-K3.2-Flash (max)",
                        "H": {"minus": 5, "grade": "B+"},
                        "J": {"minus": 15, "grade": "B"},
                        "K": {"minus": 13, "grade": "B"},
                        "L": "Skip",
                        "M": {"minus": 15, "grade": "B"},
                        "N": "Skip",
                        "O": {"minus": 30, "grade": "D"},
                        "P": {"minus": 34, "grade": "D"},
                        "Q": {"grade": "C+"},
                        "scaffold": "Kimi Code",
                        "think": "1",
                    }
                },
                {
                    "cells": {
                        "model": "Kimi-K3.2-Flash (max)",
                        "H": {"minus": 4, "grade": "A"},
                        "J": {"minus": 6, "grade": "A+"},
                        "K": {"minus": 8, "grade": "B+"},
                        "L": "Skip",
                        "M": {"minus": 9, "grade": "A"},
                        "N": "Skip",
                        "O": {"minus": 10, "grade": "B+"},
                        "P": "Skip",
                        "Q": {"grade": "A"},
                        "scaffold": "Claude Code",
                        "think": "1",
                    }
                },
                {
                    "cells": {
                        "model": "Opus 5.5 (max)",
                        "H": {"grade": "Perfect"},
                        "J": {"grade": "A+"},
                        "K": {"grade": "A+"},
                        "L": {"grade": "A"},
                        "M": {"grade": "A+"},
                        "N": "Skip",
                        "O": {"grade": "A+"},
                        "P": "Skip",
                        "Q": "Pass",
                        "scaffold": "Claude Code",
                        "think": "1",
                    }
                },
            ],
        }
        aliases = {"opus55": "Claude Opus 5.5"}
        parsed = parse_agentic_json(payload, aliases=aliases, min_observed=3)
        self.assertEqual(len(parsed), 2)
        kimi = parsed[("kimik32flash", "max")]
        self.assertEqual(kimi["model"], "Kimi K3.2 Flash")
        self.assertEqual(kimi["effort"], "max")
        # Claude Code row has 6 observed tasks and much higher grades than Kimi Code's 7 tasks.
        self.assertEqual(kimi["observed"], 6)
        self.assertEqual(kimi["total_tasks"], 9)

        # Score must strictly exceed what Kimi Code alone would produce.
        kimi_code_only = dict(payload, rows=[payload["rows"][0], payload["rows"][2]])
        lower = parse_agentic_json(kimi_code_only, aliases=aliases, min_observed=3)[("kimik32flash", "max")]
        self.assertGreater(kimi["score"], lower["score"])

    def test_parse_agentic_json_edge_cases(self):
        self.assertEqual(parse_agentic_json({}), {})
        self.assertEqual(parse_agentic_json({"columns": {}, "rows": []}), {})
        self.assertEqual(parse_agentic_json({"columns": {"model": "Model"}, "rows": [{"cells": {"model": "A"}}]}), {})
        with self.assertRaises(ValueError):
            parse_agentic_json(["not", "a", "dict"])

    def test_fetch_agentic_scores_prefers_json_and_falls_back_to_csv(self):
        sample_json = json.dumps({
            "schemaVersion": 2,
            "columns": {"model": "Model", "H": "H", "J": "J", "K": "K", "scaffold": "Scaffold", "think": "Think"},
            "rows": [
                {"cells": {"model": "Opus 5.5 (max)", "H": {"grade": "A"}, "J": {"grade": "A+"}, "K": "Pass", "scaffold": "Claude Code", "think": "1"}},
            ],
        })
        sample_csv = "\n".join([
            "Model,H,J,K,Scaffold,Think",
            "Opus 5.5 (max),6/A($1),4/A+($2),Pass,Claude Code,Yes",
        ])

        def _resp(text: str):
            r = MagicMock()
            r.text = text
            return r

        def _not_found(url: str):
            err_resp = MagicMock()
            err_resp.status_code = 404
            raise requests.HTTPError(f"404 Not Found: {url}", response=err_resp)

        fixed_now = datetime(2026, 12, 26, 12, 0, 0, tzinfo=timezone.utc)

        # Case 1: .json exists -> uses JSON and never fetches .csv.
        requested = []

        def fake_get_json(url: str):
            requested.append(url)
            if url == f"{AGENTIC_BASE}2026-12.json":
                return _resp(sample_json)
            _not_found(url)

        with patch.object(zhizhi, "datetime") as mock_dt, patch.object(zhizhi, "http_get", side_effect=fake_get_json):
            mock_dt.now.return_value = fixed_now
            res = _fetch_agentic_scores()
        self.assertEqual(requested, [f"{AGENTIC_BASE}2026-12.json"])
        self.assertIn(("claudeopus55", "max"), res)

        # Case 2: 2026-12.json returns 404 -> falls back to 2026-12.csv before checking 2026-11.
        requested = []

        def fake_get_csv_fallback(url: str):
            requested.append(url)
            if url == f"{AGENTIC_BASE}2026-12.csv":
                return _resp(sample_csv)
            _not_found(url)

        with patch.object(zhizhi, "datetime") as mock_dt, patch.object(zhizhi, "http_get", side_effect=fake_get_csv_fallback):
            mock_dt.now.return_value = fixed_now
            res = _fetch_agentic_scores()
        self.assertEqual(requested, [f"{AGENTIC_BASE}2026-12.json", f"{AGENTIC_BASE}2026-12.csv"])
        self.assertIn(("claudeopus55", "max"), res)

        # Case 3: both 2026-12.json and 2026-12.csv return 404 -> advances to 2026-11.json.
        requested = []

        def fake_get_prev_month(url: str):
            requested.append(url)
            if url == f"{AGENTIC_BASE}2026-11.json":
                return _resp(sample_json)
            _not_found(url)

        with patch.object(zhizhi, "datetime") as mock_dt, patch.object(zhizhi, "http_get", side_effect=fake_get_prev_month):
            mock_dt.now.return_value = fixed_now
            res = _fetch_agentic_scores()
        self.assertEqual(
            requested,
            [
                f"{AGENTIC_BASE}2026-12.json",
                f"{AGENTIC_BASE}2026-12.csv",
                f"{AGENTIC_BASE}2026-11.json",
            ],
        )
        self.assertIn(("claudeopus55", "max"), res)

        # Case 4: all 6 months missing for both .json and .csv -> raises RuntimeError.
        requested = []

        def fake_get_all_404(url: str):
            requested.append(url)
            _not_found(url)

        with patch.object(zhizhi, "datetime") as mock_dt, patch.object(zhizhi, "http_get", side_effect=fake_get_all_404):
            mock_dt.now.return_value = fixed_now
            with self.assertRaises(RuntimeError):
                _fetch_agentic_scores()
        self.assertEqual(len(requested), 12)
        self.assertEqual(requested[0], f"{AGENTIC_BASE}2026-12.json")
        self.assertEqual(requested[1], f"{AGENTIC_BASE}2026-12.csv")
        self.assertEqual(requested[-2], f"{AGENTIC_BASE}2026-07.json")
        self.assertEqual(requested[-1], f"{AGENTIC_BASE}2026-07.csv")


if __name__ == "__main__":
    unittest.main()
