"""Terminal-Bench 4.1 抓取脚本 —— 直连 Harbor 官方公开、免鉴权的榜单读取接口。

tbench.ai 官网本身是空壳骨架 + 前端异步拉数据（纯 HTTP GET 拿不到内容），但它底层调的
就是 Harbor 框架官方公开的 POST 接口，不需要 API Key：

    POST https://api.harborframework.com/functions/v1/leaderboard-read
    {"package": "terminal-bench/terminal-bench", "name": "4-1-0", "page": 1, "page_size": 100}

"4-1-0" 对应 Terminal-Bench 4.1（4.0 是 "4-0-0"）。

⚠️ 这个接口没法在没有网络的开发环境里验证返回的真实字段名，下面按常见命名做了
防御性的多候选字段尝试；线上跑出来如果解析不到，把 run_all.py 的报错贴回来，
对照真实响应调整 _pick 里的候选字段名即可。
"""
from scripts.common import HEADERS, to_float
import requests

API_URL = "https://api.harborframework.com/functions/v1/leaderboard-read"
PACKAGE = "terminal-bench/terminal-bench"
LEADERBOARD_NAME = "4-1-0"


def _pick(d: dict, *keys):
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return None


def fetch() -> list[dict]:
    all_rows = []
    page = 1
    while True:
        resp = requests.post(
            API_URL,
            json={
                "package": PACKAGE,
                "name": LEADERBOARD_NAME,
                "page": page,
                "page_size": 100,
            },
            headers={**HEADERS, "Content-Type": "application/json"},
            timeout=30,
        )
        resp.raise_for_status()
        data = resp.json()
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
        name = _pick(row, "model", "model_name", "name", "modelName")
        agent = _pick(row, "agent", "agent_name", "harness")
        score_raw = _pick(row, "accuracy", "score", "resolution_rate", "resolve_rate")
        score = to_float(score_raw)
        if name is None or score is None:
            continue
        if score <= 1.0:
            score *= 100
        out.append({
            "model": f"{name} ({agent})" if agent else name,
            "vendor": "",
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
