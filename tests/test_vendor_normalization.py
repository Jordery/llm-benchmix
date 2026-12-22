import glob
import json
import os
import re
import unittest
from collections import defaultdict

from scripts.common import (
    VENDOR_ALIASES,
    normalize_model_row,
    normalize_vendor_name,
    parse_aa_evaluation_rows,
)
from scripts.fetchers import agent_arena

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestVendorNormalization(unittest.TestCase):
    def test_moonshot_and_common_aliases(self):
        cases = {
            "Kimi": "Moonshot AI",
            "kimi": "Moonshot AI",
            "  KIMI  ": "Moonshot AI",
            "Moonshot": "Moonshot AI",
            "moonshot": "Moonshot AI",
            "Moonshot AI": "Moonshot AI",
            "MoonshotAI": "Moonshot AI",
            "Mistral AI": "Mistral",
            "SpaceXAI": "xAI",
            "Zhipu": "Z.ai",
            "Zhipu AI": "Z.ai",
            "Thinking Machines": "Thinking Machines Lab",
            "thinky": "Thinking Machines Lab",
            "Reflection AI": "Reflection",
            "Nvidia": "NVIDIA",
            "inclusionAI": "InclusionAI",
            "ByteDance Seed": "ByteDance",
            "LongCat": "Meituan",
            "rednote hilab": "Xiaohongshu",
            "": "",
            None: "",
            "Unknown Lab": "Unknown Lab",
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(normalize_vendor_name(raw), expected)

    def test_normalize_model_row_and_aa_parser(self):
        row = normalize_model_row({
            "model": "Kimi K3.2 Flash (max)",
            "vendor": "Kimi",
            "score": 30.33,
            "rank": 1,
            "extra": {},
        })
        self.assertEqual(row["model"], "Kimi K3.2 Flash")
        self.assertEqual(row["vendor"], "Moonshot AI")
        self.assertEqual(row["extra"]["effort"], "max")

        parsed = parse_aa_evaluation_rows(
            [
                {
                    "name": "Kimi K3.2 Flash",
                    "creator": {"name": "Kimi"},
                    "score": 0.3033,
                    "effort": {"slug": "max"},
                },
                {
                    "name": "Grok 4.7",
                    "creator": {"name": "SpaceXAI"},
                    "score": 0.412,
                    "effort": {"slug": "xhigh"},
                },
                {
                    "name": "Inkling 2 Small",
                    "creator": {"name": "Thinking Machines"},
                    "score": 0.25,
                    "effort": {"slug": "high"},
                },
            ],
            bench_key="frontiercode_2_0",
        )
        by_model = {r["model"]: r for r in parsed}
        self.assertEqual(by_model["Kimi K3.2 Flash"]["vendor"], "Moonshot AI")
        self.assertEqual(by_model["Grok 4.7"]["vendor"], "xAI")
        self.assertEqual(by_model["Inkling 2 Small"]["vendor"], "Thinking Machines Lab")

    def test_agent_arena_org_label_normalizes_direct_payload(self):
        self.assertEqual(agent_arena._org_label("Moonshot"), "Moonshot AI")
        self.assertEqual(agent_arena._org_label("Kimi"), "Moonshot AI")
        self.assertEqual(agent_arena._org_label("SpaceXAI"), "xAI")
        self.assertEqual(agent_arena._org_label("Nvidia"), "NVIDIA")
        self.assertEqual(agent_arena._org_label("mistral"), "Mistral")

        snapshot_rows = [
            {
                "contenderName": f"m{i}",
                "model": f"Model {i}",
                "modelOrganization": org,
                "avgScore": 0.5,
            }
            for i, org in enumerate(
                [
                    "Moonshot",
                    "SpaceXAI",
                    "Nvidia",
                    "Thinking Machines",
                    "Mistral AI",
                    "OpenAI",
                    "Anthropic",
                    "Google",
                    "DeepSeek",
                    "Z.ai",
                ]
            )
        ]
        index_entries = [
            {"contenderName": f"m{i}", "indexScore": 1200.0 + i, "rank": i + 1}
            for i in range(10)
        ]
        blob = json.dumps(snapshot_rows) + "\n" + json.dumps(index_entries)
        rows = agent_arena._parse_arena_payload(blob)
        vendors = {r["model"]: r["vendor"] for r in rows}
        self.assertEqual(vendors["Model 0"], "Moonshot AI")
        self.assertEqual(vendors["Model 1"], "xAI")
        self.assertEqual(vendors["Model 2"], "NVIDIA")
        self.assertEqual(vendors["Model 3"], "Thinking Machines Lab")
        self.assertEqual(vendors["Model 4"], "Mistral")

    def test_frontend_and_backend_vendor_aliases_in_sync(self):
        with open(os.path.join(REPO_ROOT, "assets", "app.js"), "r", encoding="utf-8") as f:
            app_js = f.read()
        match = re.search(r"const VENDOR_ALIASES = \{([\s\S]*?)\};", app_js)
        self.assertIsNotNone(match, "assets/app.js must define VENDOR_ALIASES")
        js_aliases = {}
        for line in match.group(1).splitlines():
            line = line.strip().rstrip(",")
            if not line or line.startswith("//"):
                continue
            m = re.match(r'^(?:"([^"]+)"|([A-Za-z0-9_]+))\s*:\s*"([^"]+)"$', line)
            self.assertIsNotNone(m, f"Unparseable VENDOR_ALIASES line: {line}")
            key = m.group(1) or m.group(2)
            js_aliases[key] = m.group(3)
        self.assertEqual(js_aliases, VENDOR_ALIASES)

    def test_live_data_files_have_normalized_consistent_vendors(self):
        by_model = defaultdict(set)
        for path in sorted(glob.glob(os.path.join(REPO_ROOT, "data", "*.json"))):
            if os.path.basename(path) == "index.json":
                continue
            with open(path, "r", encoding="utf-8") as f:
                payload = json.load(f)
            for row in payload.get("models", []):
                vendor = row.get("vendor") or ""
                self.assertEqual(
                    vendor,
                    normalize_vendor_name(vendor),
                    f"{os.path.basename(path)}: un-normalized vendor {vendor!r} on {row.get('model')!r}",
                )
                if vendor:
                    by_model[row.get("model")].add(vendor)
        splits = {m: sorted(vs) for m, vs in by_model.items() if len(vs) > 1}
        self.assertEqual(splits, {}, f"Found models with split vendors across benchmarks: {splits}")


if __name__ == "__main__":
    unittest.main()
