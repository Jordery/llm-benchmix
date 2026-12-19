"""Terminal-Bench-Science 0.1 抓取脚本 —— 直连 Artificial Analysis 官网，解析内嵌的 Next.js RSC 数据流。
不用浏览器、不用 API Key：AA 的评测页是 Next.js App Router 页面，全量模型数据以
`self.__next_f.push([1,"..."])` 的形式明文嵌在原始 HTML 里，普通 requests.get() 就能拿到。
单一口径：只用 AA 自己这一套复测结果，不混 benchlm/datalearner。

✅ 已通过线上真实跑出来的诊断信息确认字段结构（和 hle_diamond.py 同样）：
- 模型对象顶层直接有一个 score 字段；
- **name 字段本身已经带档位后缀**，不要再手动拼一次，之前拼了一次导致出现
  "(Xhigh) (Xhigh)" 这种重复；
- **creator 字段是个对象**，直接当字符串用会在前端显示成 "[object Object]"，
  这里统一用 _label() 解出来。
"""
from scripts.common import fetch_aa_rsc_array

EVAL_URL = "https://artificialanalysis.ai/evaluations/terminal-bench-science"
MARKERS = ['Astra', 'Fable', 'Gemini 4']
BENCH_KEY = "terminal_bench_science"


def _label(val):
    if isinstance(val, dict):
        return (val.get("label") or val.get("name") or val.get("slug") or "").strip()
    if val is None:
        return ""
    return str(val).strip()


def fetch() -> list[dict]:
    models_raw = fetch_aa_rsc_array(EVAL_URL, MARKERS)

    out = []
    n_total = len(models_raw)
    n_with_score = 0
    sample_keys = list(models_raw[0].keys())[:20] if n_total and isinstance(models_raw[0], dict) else []

    for m in models_raw:
        if not isinstance(m, dict):
            continue
        name = _label(m.get("name")) or _label(m.get("shortName")) or _label(m.get("slug"))
        score = m.get("score")
        if not name or score is None or not isinstance(score, (int, float)):
            continue
        n_with_score += 1
        if score <= 1.0:
            score = score * 100
        out.append({
            "model": name,
            "vendor": _label(m.get("creator")),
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
