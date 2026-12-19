"""Terminal-Bench-Science 0.1 抓取脚本 —— 直连 Artificial Analysis 官网，解析内嵌的 Next.js RSC 数据流。
不用浏览器、不用 API Key：AA 的评测页是 Next.js App Router 页面，全量模型数据以
`self.__next_f.push([1,"..."])` 的形式明文嵌在原始 HTML 里，普通 requests.get() 就能拿到。
单一口径：只用 AA 自己这一套复测结果，不混 benchlm/datalearner。

✅ 已通过线上真实跑出来的诊断信息确认字段结构（和 hle_diamond.py 同样）：模型对象顶层直接
就有一个 score 字段，不需要按榜单 id 去嵌套查找。真实字段样例：
['id', 'slug', 'name', 'shortName', 'suffix', 'release', 'releaseDate', 'deprecated',
 'chartDefaultSelected', 'isReasoning', 'effort', 'isOpenWeights', 'sizeClass', 'parameters',
 'inputModalityImage', 'inputModalitySpeech', 'inputModalityVideo', 'creator',
 'intelligenceIndex', 'score']

⚠️ 已知局限：这版线上只抓到 31 个模型（命中的是 chartDefaultSelected 那个候选数组），覆盖面的
事以后再跟进。
"""
from scripts.common import fetch_aa_rsc_array

EVAL_URL = "https://artificialanalysis.ai/evaluations/terminal-bench-science"
MARKERS = ['Astra', 'Fable', 'Gemini 4']
BENCH_KEY = "terminal_bench_science"


def fetch() -> list[dict]:
    models_raw = fetch_aa_rsc_array(EVAL_URL, MARKERS)

    out = []
    n_total = len(models_raw)
    n_with_score = 0
    sample_keys = list(models_raw[0].keys())[:20] if n_total and isinstance(models_raw[0], dict) else []

    for m in models_raw:
        if not isinstance(m, dict):
            continue
        name = m.get("name") or m.get("shortName") or m.get("slug")
        score = m.get("score")
        if not name or score is None or not isinstance(score, (int, float)):
            continue
        n_with_score += 1
        if score <= 1.0:
            score = score * 100
        suffix = m.get("suffix") or m.get("effort") or ""
        out.append({
            "model": f"{name} ({suffix})" if suffix else name,
            "vendor": m.get("creator") or "",
            "score": round(score, 2),
            "rank": None,
            "extra": {"benchmark": BENCH_KEY},
        })

    if not out:
        raise RuntimeError(
            f"解析到 0 条记录：共 {n_total} 个原始对象，{n_with_score} 个有有效 score。"
            f"样例字段名：{sample_keys}"
        )
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
