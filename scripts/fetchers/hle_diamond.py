"""HLE-Diamond 抓取脚本 —— 直连 Artificial Analysis 官网，解析内嵌的 Next.js RSC 数据流。
不用浏览器、不用 API Key：AA 的评测页是 Next.js App Router 页面，全量模型数据以
`self.__next_f.push([1,"..."])` 的形式明文嵌在原始 HTML 里，普通 requests.get() 就能拿到。
单一口径：只用 AA 自己这一套复测结果，不混 benchlm/datalearner。

✅ 已通过线上真实跑出来的诊断信息确认字段结构：这个评测页面的模型对象是"页面专属"的，
不需要再按榜单 id 去嵌套查找分数——每个模型对象顶层直接就有一个 score 字段
（就是这个评测页面对应的那个基准分数），旁边的 intelligenceIndex 是该模型的 AA 综合
智力指数（仅供参考，不是这个基准的分数，别用错）。真实字段样例：
['id', 'slug', 'name', 'shortName', 'suffix', 'release', 'releaseDate', 'deprecated',
 'chartDefaultSelected', 'isReasoning', 'effort', 'isOpenWeights', 'sizeClass', 'parameters',
 'inputModalityImage', 'inputModalitySpeech', 'inputModalityVideo', 'creator',
 'intelligenceIndex', 'score']

⚠️ 已知局限：这版线上只抓到 31 个模型（命中的是 chartDefaultSelected 那个候选数组），
比 AA 页面正文摘要里说的「约 97/100 个模型」少不少，大概率是页面里还有一个更完整的模型
列表没被 markers 关键字命中（比如模型名在那个数组里是嵌套在别的字段里，没有直接出现在
JSON 文本的顶层）。先用这 31 个把状态从「抓不到」改成「抓得到但不全」，覆盖面的事以后
再跟进。
"""
from scripts.common import fetch_aa_rsc_array

EVAL_URL = "https://artificialanalysis.ai/evaluations/hle-diamond"
MARKERS = ['Fable 5.2', 'Astra', 'Gemini 4']
BENCH_KEY = "hle_diamond"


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
        if score <= 1.0:  # AA 内部有时存成 0-1 小数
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
