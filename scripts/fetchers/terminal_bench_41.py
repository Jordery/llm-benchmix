"""Terminal-Bench 4.1 抓取脚本 —— 直连 Harbor 官方公开、免鉴权的榜单读取接口。

POST https://api.harborframework.com/functions/v1/leaderboard-read
body {"package": "terminal-bench/terminal-bench", "name": "4-1-0", "page": 1, "page_size": 100}

Harbor 的 metrics.accuracy 已经是百分制（例如 Inkling Small = 0.91），
不能对单行做 `if score <= 1.0: score *= 100`。
推理档位取 metadata.reasoning_effort，写入 extra.effort；模型名保持干净，
不再把 Codex / Claude Code 这类 harness 拼进 model。
"""
from __future__ import annotations

from scripts.common import fetch_json_post, normalize_effort, normalize_vendor_name, to_float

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
        vendor = normalize_vendor_name(_label(_pick(meta, "model_org", "org", "vendor")))
        effort = normalize_effort(_pick(meta, "reasoning_effort", "effort", "reasoningEffort"))
        # Harbor's JSON schema marks reasoning_effort as a required non-null string and uses
        # "none" as the sentinel when no reasoning_effort parameter was passed (not non-reasoning).
        if effort == "none":
            effort = None
        score_raw = _pick(metrics, "accuracy", "score", "resolution_rate", "resolve_rate")
        score = to_float(score_raw)
        if not name or score is None:
            continue
        extra = {"agent": agent}
        if effort:
            extra["effort"] = effort
        out.append({
            "model": name,
            "vendor": vendor,
            "score": round(score, 2),
            "rank": None,
            "extra": extra,
        })
    if not out:
        raise RuntimeError("解析到 0 条记录：接口返回的字段名可能和预期不一致，"
                            "需要对照真实响应调整 _pick 的候选字段名")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
