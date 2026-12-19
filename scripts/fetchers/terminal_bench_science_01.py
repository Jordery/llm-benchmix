"""terminal_bench_science 抓取脚本 —— 直连 Artificial Analysis 官网，解析内嵌的 Next.js RSC 数据流。
不用浏览器、不用 API Key：AA 的评测页是 Next.js App Router 页面，全量模型数据以
`self.__next_f.push([1,"..."])` 的形式明文嵌在原始 HTML 里，普通 requests.get() 就能
拿到；常见的"网页转可读正文"工具会把 <script> 标签剥掉才导致看起来拿不到完整数据。
单一口径：只用 AA 自己这一套复测结果，不混 benchlm/datalearner，避免跨源评分口径
（harness、判分模型不同）导致的系统性偏差。

⚠️ 上一轮线上跑出来是「解析到 0 条记录」，但报错信息太粗看不出卡在哪一步，这版加了诊断
信息：会在报错里带上原始对象总数、成功提取到 name 的个数、成功提取到 score 的
个数，以及第一个对象的顶层字段名样例。下次报错把这段贴回来，就能照着真实字段名精确改
find_nested 的 BENCH_KEY 或者下面的候选字段名列表。
"""
from scripts.common import aa_extract_score, fetch_aa_rsc_array, find_nested

EVAL_URL = "https://artificialanalysis.ai/evaluations/terminal-bench-science"
MARKERS = ['Astra', 'Fable', 'Gemini 4']
BENCH_KEY = "terminal_bench_science"


def _name_of(m: dict):
    return m.get("name") or m.get("model") or m.get("modelName") or m.get("label") \
        or m.get("slug") or m.get("displayName")


def fetch() -> list[dict]:
    models_raw = fetch_aa_rsc_array(EVAL_URL, MARKERS)

    out = []
    n_total = len(models_raw)
    n_with_name = 0
    n_with_score = 0
    sample_keys = list(models_raw[0].keys())[:20] if n_total and isinstance(models_raw[0], dict) else []

    for m in models_raw:
        if not isinstance(m, dict):
            continue
        name = _name_of(m)
        if not name:
            continue
        n_with_name += 1
        bench_obj = find_nested(m, BENCH_KEY)
        score = aa_extract_score(bench_obj)
        if score is None:
            continue
        n_with_score += 1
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
        raise RuntimeError(
            f"解析到 0 条记录：共 {n_total} 个原始对象，{n_with_name} 个找到了 name，"
            f"{n_with_score} 个找到了 {BENCH_KEY} 分数。样例字段名：{sample_keys}"
        )
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
