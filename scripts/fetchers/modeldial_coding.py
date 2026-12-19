"""ModelDial Coding 榜单抓取脚本（服务端渲染页面，解析 HTML 表格）。"""
from bs4 import BeautifulSoup

from scripts.common import (
    extract_effort_from_name,
    fetch_text,
    find_table_near_text,
    parse_html_table,
    to_float,
)

PAGE_URL = "https://modeldial.com/leaderboard/coding?axis=overall"


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")

    table = find_table_near_text(soup, "综合分", "排名") or soup.find("table")
    if table is None:
        raise RuntimeError("页面结构变化，没找到榜单表格")

    rows = parse_html_table(table)
    out = []
    for row in rows[1:]:
        if len(row) < 2:
            continue
        rank_text, model_text = row[0], row[1]
        score = None
        for cell in row[2:]:
            score = to_float(cell)
            if score is not None:
                break
        if score is None:
            continue
        raw_name = model_text.split("新")[0].strip()
        base, effort = extract_effort_from_name(raw_name)
        extra = {}
        if effort:
            extra["effort"] = effort
        out.append({
            "model": base,
            "vendor": "",
            "score": score,
            "rank": int(to_float(rank_text)) if to_float(rank_text) else None,
            "extra": extra,
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面结构变化")
    return out
