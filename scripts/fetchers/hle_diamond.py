"""HLE-Diamond 抓取脚本 —— 直连 Artificial Analysis 官网，解析内嵌的 Next.js RSC 数据流。

不用浏览器、不用 API Key：AA 的评测页是 Next.js App Router 页面，全量模型数据以
`self.__next_f.push([1,"..."])` 的形式明文嵌在原始 HTML 里，普通 requests.get() 就能
拿到；常见的"网页转可读正文"工具会把 <script> 标签剥掉才导致看起来拿不到完整数据。

单一口径：只用 AA 自己这一套复测结果，不混 benchlm/datalearner，避免跨源评分口径
（harness、判分模型不同）导致的系统性偏差（benchlm 官方口径与 AA 复测口径实测相差
约 5~6 分）。

⚠️ 以下解析逻辑在没有网络的开发环境里无法针对真实页面结构验证，用了防御性的
find_nested + aa_extract_score 做深度查找；线上跑出来如果抓不到分数，把 run_all.py
的报错贴回来，照着真实字段名调整 BENCH_KEY 即可。
"""
from scripts.common import aa_extract_score, fetch_aa_rsc_array, find_nested

EVAL_URL = "https://artificialanalysis.ai/evaluations/hle-diamond"
MARKERS = ["Fable 5.2", "Gemini 4 Carbon", "Astra"]
BENCH_KEY = "hle_diamond"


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
        if score <= 1.0:  # AA 内部有时存成 0-1 小数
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
