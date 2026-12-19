"""Terminal-Bench 4.1 抓取脚本（通过 benchlm.ai 镜像的官方榜单表格）。"""
from bs4 import BeautifulSoup

from scripts.common import fetch_text, to_float

PAGE_URL = "https://benchlm.ai/benchmarks/terminalbench21"


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")

    # 页面里有 4.1 / 4.0 / 3.0 / 2.1 / 2.0 多张表格，取紧跟在
    # "Tasks completed table" 标题之后的第一张，即官方 4.1 榜单。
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
            "extra": {},
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面结构变化")
    return out
