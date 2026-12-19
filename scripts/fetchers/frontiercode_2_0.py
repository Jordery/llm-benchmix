"""FrontierCode 2.0 抓取脚本（通过 llm-stats.com 聚合页）。"""
from bs4 import BeautifulSoup

from scripts.common import fetch_text, find_table_near_text, parse_html_table, to_float

PAGE_URL = "https://llm-stats.com/benchmarks/frontiercode-2.0"


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")

    table = find_table_near_text(soup, "Leaderboard") or soup.find("table")
    if table is None:
        raise RuntimeError("页面结构变化，没找到榜单表格")

    rows = parse_html_table(table)
    out = []
    for row in rows[1:]:
        if len(row) < 2:
            continue
        rank = to_float(row[0])
        if rank is None:
            continue
        model_cell = row[1]
        score = None
        for cell in row[2:]:
            score = to_float(cell)
            if score is not None:
                break
        out.append({
            "model": model_cell,
            "vendor": "",
            "score": score,  # 可能为 None（表格里有的行分数未公开），前端会跳过
            "rank": int(rank),
            "extra": {},
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面结构变化")
    return out
