"""Terminal-Bench 4.1 抓取脚本。

主方案：直连 Harbor 官方公开接口（未鉴权 POST，用户提供的线索未经我方验证，
标为「待验证」），失败时自动回退到已验证可用的 benchlm.ai 镜像页解析。
"""
from bs4 import BeautifulSoup

from scripts.common import fetch_json_post, fetch_text, to_float

HARBOR_URL = "https://api.harborframework.com/functions/v1/leaderboard-read"
HARBOR_BODY = {
    "package": "terminal-bench/terminal-bench",
    "name": "4-1-0",
    "page": 1,
    "page_size": 100,
}

MIRROR_URL = "https://benchlm.ai/benchmarks/terminalbench21"


def _try_harbor() -> list[dict]:
    payload = fetch_json_post(HARBOR_URL, HARBOR_BODY)
    rows = payload.get("rows") or payload.get("data") or []
    if not rows:
        raise RuntimeError("Harbor 接口返回里没有 rows/data 字段，结构可能和预期不一致")

    out = []
    for r in rows:
        model = r.get("model") or r.get("model_name") or r.get("name")
        score = r.get("accuracy") or r.get("score")
        if not model or score is None:
            continue
        score_val = to_float(score)
        if score_val is None:
            continue
        if score_val <= 1.0:
            score_val *= 100
        out.append({
            "model": model,
            "vendor": "",
            "score": round(score_val, 2),
            "rank": r.get("rank"),
            "extra": {"agent": r.get("agent"), "src": "harbor-official"},
        })
    if not out:
        raise RuntimeError("Harbor 接口解析到 0 条记录")
    return out


def _fallback_mirror() -> list[dict]:
    html = fetch_text(MIRROR_URL)
    soup = BeautifulSoup(html, "lxml")

    import re
    heading = soup.find(string=re.compile("Tasks completed table", re.IGNORECASE))
    table = heading.find_next("table") if heading else soup.find("table")
    if table is None:
        raise RuntimeError("页面结构变化，没找到 4.1 榜单表格")

    out = []
    for tr in table.find_all("tr"):
        cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
        if len(cells) < 3:
            continue
        rank = to_float(cells[0])
        if rank is None:
            continue
        model_cell = cells[1]
        score = None
        for cell in cells[2:]:
            score = to_float(cell)
            if score is not None:
                break
        if score is None:
            continue
        out.append({
            "model": model_cell,
            "vendor": "",
            "score": score,
            "rank": int(rank),
            "extra": {"src": "benchlm-mirror"},
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面结构变化")
    return out


def fetch() -> list[dict]:
    try:
        return _try_harbor()
    except Exception:  # noqa: BLE001  —— Harbor 接口未经验证，失败就退回镜像源
        return _fallback_mirror()
