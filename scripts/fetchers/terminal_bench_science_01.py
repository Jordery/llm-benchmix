"""Terminal-Bench-Science 0.1 抓取脚本 —— 直连 Artificial Analysis 官网，
解析内嵌的 Next.js RSC 数据流（原理同 hle_diamond.py，见那边的注释）。

按用户要求采用 Artificial Analysis 独立复测结果作为单一口径。
"""
from scripts.common import aa_extract_score, fetch_aa_rsc_array, find_nested

EVAL_URL = "https://artificialanalysis.ai/evaluations/terminal-bench-science"
MARKERS = ["Astra", "Claude Mythos", "Gemini 4 Neon"]
BENCH_KEY = "terminal_bench_science"


def fetch() -> list[dict]:
    models_raw = fetch_aa_rsc_array(EVAL_URL, MARKERS)

    out = []
    for m in models_raw:
        if not isinstance(m, dict):
            continue
        name = m.get("name") or m.get("model") or m.get("modelName") or m.get("label")
        if not name:
            continue
        bench_obj = find_nested(m, BENCH_KEY)
        score = aa_extract_score(bench_obj)
        if score is None:
            continue
        if score <= 1.0:
            score *= 100
        out.append({
            "model": name,
            "vendor": m.get("creator") or m.get("org") or m.get("vendor") or "",
            "score": round(score, 2),
            "rank": None,
            "extra": {"benchmark": BENCH_KEY},
        })
    if not out:
        raise RuntimeError("解析到 0 条记录：可能是 AA 页面的对象字段名变了，"
                            "需要对照真实样本调整 BENCH_KEY / 解析逻辑")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
