"""HLE-Diamond 抓取脚本 —— 直连 Artificial Analysis 官网，解析内嵌的 Next.js RSC 数据流。
不用浏览器、不用 API Key：AA 的评测页是 Next.js App Router 页面，全量模型数据以
`self.__next_f.push([1,"..."])` 的形式明文嵌在原始 HTML 里，普通 requests.get() 就能拿到。
单一口径：只用 AA 自己这一套复测结果，不混 benchlm/datalearner。

✅ 已通过线上真实跑出来的诊断信息确认字段结构（见 git log，两次修正）：
- 模型对象顶层直接有一个 score 字段（这个评测页面专属的分数，不用再按榜单 id 嵌套找）；
- **name 字段本身已经带档位/回退策略后缀**（比如 "Gemini Helium (Xhigh)"、
  "Claude Fable 5.2 (Max, Default Fallback)"），不需要也不能再手动拼一次
  suffix/effort，之前拼了一次导致出现 "(Xhigh) (Xhigh)" 这种重复，而且这个重复
  后缀还导致没法跟别的榜单对齐去重；
- **creator 字段是个对象**（不是纯字符串），比如 {"label": "Google"}，直接当字符串用
  会在前端显示成 "[object Object]"，这里统一用 _label() 解出来。
"""
from scripts.common import fetch_aa_rsc_array

EVAL_URL = "https://artificialanalysis.ai/evaluations/hle-diamond"
MARKERS = ['Fable 5.2', 'Astra', 'Gemini 4']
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
        if score <= 1.0:  # AA 内部有时存成 0-1 小数
            score = score * 100
        out.append({
            "model": name,  # name 本身已经带档位后缀了，不要再手动拼一次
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
