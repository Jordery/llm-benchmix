"""HLE-Diamond 抓取脚本（Scale AI 官方榜单页面，解析 Main Results 表格）。"""
from bs4 import BeautifulSoup

from scripts.common import fetch_text, find_table_near_text, parse_html_table, to_float

PAGE_URL = "https://labs.scale.com/leaderboard/hle-diamond"


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")

    table = find_table_near_text(soup, "Main Results") or soup.find("table")
    if table is None:
        raise RuntimeError("页面结构变化，没找到 Main Results 表格")

    rows = parse_html_table(table)
    header = [h.lower() for h in rows[0]] if rows else []
    overall_i = next((i for i, h in enumerate(header) if "overall" in h), 1)

    out = []
    for row in rows[1:]:
        if len(row) <= overall_i:
            continue
        score = to_float(row[overall_i])
        if score is None:
            continue
        out.append({
            "model": row[0],
            "vendor": "",
            "score": score,
            "rank": None,
            "extra": {
                "reasoning": to_float(row[2]) if len(row) > 2 else None,
                "knowledge": to_float(row[3]) if len(row) > 3 else None,
            },
        })
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面结构变化")
    return out
