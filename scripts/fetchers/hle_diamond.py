"""HLE-Diamond 抓取脚本 —— 直连 Artificial Analysis 官网，解析内嵌的 Next.js RSC 数据流。
单一口径：只用 AA 自己这一套复测结果，不混 benchlm/datalearner。

页面 RSC 里目前能解析到的是带 score 的公开成绩列表（站点标注 31 of 240 models）。
fetch_aa_rsc_array 会优先取最长的带分数组，若日后页面内嵌全量成绩会自动吃到。
分数在源数据里是 0~1 小数，按整表最大值决定是否乘 100。
档位优先读结构化 effort.slug，其次从模型名括号里解析。
"""
from scripts.common import apply_percent_scale, extract_effort_from_name, fetch_aa_rsc_array, normalize_effort

EVAL_URL = "https://artificialanalysis.ai/evaluations/hle-diamond"
MARKERS = ["Fable 5.2", "Astra", "Gemini 4"]
BENCH_KEY = "hle_diamond"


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
        base, parsed_effort = extract_effort_from_name(name)
        effort = normalize_effort(m.get("effort")) or parsed_effort
        extra = {"benchmark": BENCH_KEY}
        if effort:
            extra["effort"] = effort
        out.append({
            "model": base,
            "vendor": _label(m.get("creator")),
            "score": float(score),
            "rank": None,
            "extra": extra,
        })

    if not out:
        raise RuntimeError(
            f"解析到 0 条记录：共 {n_total} 个原始对象，{n_with_score} 个有有效 score。"
            f"样例字段名：{sample_keys}"
        )
    apply_percent_scale(out)
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
