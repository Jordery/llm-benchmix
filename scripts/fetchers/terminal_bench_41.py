"""Terminal-Bench 4.1 抓取脚本 —— 直连 Harbor 官方公开、免鉴权的榜单读取接口。

POST https://api.harborframework.com/functions/v1/leaderboard-read
body {"package": "terminal-bench/terminal-bench", "name": "4-1-0", "page": 1, "page_size": 100}
"4-1-0" 对应 Terminal-Bench 4.1（4.0 是 "4-0-0"）。

⚠️ 这个接口没法在没有网络的开发环境里验证返回的真实字段名，下面按常见命名做了
防御性的多候选字段尝试；线上跑出来如果解析不到，把 run_all.py 的报错贴回来，
对照真实响应调整 _pick 里的候选字段名即可。暂不实现兜底通道——先看官方接口能不能
直接跑通，跑不通再根据实际报错决定怎么加兜底。
"""
from __future__ import annotations

from scripts.common import fetch_json_post, to_float

API_URL = "https://api.harborframework.com/functions/v1/leaderboard-read"
PACKAGE = "terminal-bench/terminal-bench"
LEADERBOARD_NAME = "4-1-0"


def _pick(d: dict, *keys):
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return None


def _label(val):
    if isinstance(val, dict):
        return (val.get("label") or val.get("name") or "").strip()
    if val is None:
        return ""
    return str(val).strip()


def fetch() -> list[dict]:
    all_rows = []
    page = 1
    while True:
        data = fetch_json_post(
            API_URL,
            {"package": PACKAGE, "name": LEADERBOARD_NAME, "page": page, "page_size": 100},
        )
        rows = data.get("rows") or data.get("data") or []
        all_rows.extend(rows)
        pagination = data.get("pagination", {}) or {}
        total_pages = pagination.get("total_pages") or 1
        if page >= total_pages or not rows:
            break
        page += 1

    out = []
    for row in all_rows:
        if not isinstance(row, dict):
            continue
        meta = row.get("metadata") or row
        metrics = row.get("metrics") or row
        name = _label(_pick(meta, "model_display", "model", "model_name", "name", "modelName"))
        agent = _label(_pick(meta, "agent_display", "agent", "agent_name", "harness"))
        vendor = _label(_pick(meta, "model_org", "org", "vendor"))
        score_raw = _pick(metrics, "accuracy", "score", "resolution_rate", "resolve_rate")
        score = to_float(score_raw)
        if not name or score is None:
            continue
        if score <= 1.0:
            score *= 100
        out.append({
            "model": f"{name} ({agent})" if agent else name,
            "vendor": vendor,
            "score": round(score, 2),
            "rank": None,
            "extra": {"agent": agent},
        })
    if not out:
        raise RuntimeError("解析到 0 条记录：接口返回的字段名可能和预期不一致，"
                            "需要对照真实响应调整 _pick 的候选字段名")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
