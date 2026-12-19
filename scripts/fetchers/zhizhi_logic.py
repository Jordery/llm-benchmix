"""致知·推理（Logic）抓取脚本 —— 直接读取 llm2014/llm_benchmark 仓库 docs/data/logic/ 下最新月份 CSV。

该表就是数字中位分（源站默认就按中位分排序，比取 3 次最高的 Max 更稳），
直接取「中位分数」列即可；过滤掉 "(low)" 低思考档位和 "(w/ refuse)" 重复行，
避免同一模型在榜里出现多条低配/重复记录干扰排序。
"""
import csv
import io
from datetime import datetime, timezone

from scripts.common import http_get, to_float

RAW_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/logic/"


def _try_month(year: int, month: int):
    url = f"{RAW_BASE}{year:04d}-{month:02d}.csv"
    try:
        return url, http_get(url).text
    except Exception:  # noqa: BLE001
        return None, None


def fetch() -> list[dict]:
    now = datetime.now(timezone.utc)
    year, month = now.year, now.month
    text = None
    for _ in range(6):
        _, text = _try_month(year, month)
        if text:
            break
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    if not text:
        raise RuntimeError("没能在最近 6 个月内找到 logic 目录的 CSV 文件")

    reader = csv.DictReader(io.StringIO(text))
    out = []
    for row in reader:
        model = row.get("模型")
        median = row.get("中位分数")
        if not model or median in (None, "", "-"):
            continue
        if "(low)" in model or "低思考" in model or "w/ refuse" in model:
            continue
        score = to_float(median)
        if score is None:
            continue
        out.append({
            "model": model,
            "vendor": "",
            "score": score,
            "rank": None,
            "extra": {},
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，logic CSV 的表头可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
