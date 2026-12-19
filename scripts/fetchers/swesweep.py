"""SWE-sweep 榜单抓取脚本（服务端渲染页面，解析 HTML 表格）。"""
from bs4 import BeautifulSoup

from scripts.common import fetch_text, find_table_near_text, parse_html_table, to_float

PAGE_URL = "https://swesweep.com/"


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")

    table = find_table_near_text(soup, "Rank", "Model") or soup.find("table")
    if table is None:
        raise RuntimeError("页面结构变化，没找到榜单表格")

    rows = parse_html_table(table)
    header = [h.lower() for h in rows[0]] if rows else []

    def col_index(*names):
        for name in names:
            for i, h in enumerate(header):
                if name in h:
                    return i
        return None

    model_i = col_index("model") or 1
    score_i = col_index("bugs resolved", "score")

    out = []
    for row in rows[1:]:
        if len(row) <= max(model_i, score_i or 0):
            continue
        score = to_float(row[score_i]) if score_i is not None else None
        if score is None:
            continue
        out.append({
            "model": row[model_i],
            "vendor": "",
            "score": score,
            "rank": None,
            "extra": {},
        })
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面结构变化")
    return out
