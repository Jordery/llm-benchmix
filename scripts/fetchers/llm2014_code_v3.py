"""致知｜llm2014 智力长期追踪榜单（code_v3）抓取脚本。

数据源是 llm2014/llm_benchmark 仓库里 docs/data/code_v3/<YYYY-MM>.csv，
每月一个文件。这里从当前月份往前最多探测 6 个月，取能拿到的最新一份。
"""
from datetime import datetime, timezone
import csv
import io

from scripts.common import fetch_text, http_get

RAW_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/code_v3/"


def _try_month(year: int, month: int):
    url = f"{RAW_BASE}{year:04d}-{month:02d}.csv"
    try:
        resp = http_get(url)
        return url, resp.text
    except Exception:  # noqa: BLE001
        return None, None


def fetch() -> list[dict]:
    now = datetime.now(timezone.utc)
    year, month = now.year, now.month
    text = None
    used_url = None
    for _ in range(6):
        used_url, text = _try_month(year, month)
        if text:
            break
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    if not text:
        raise RuntimeError("没能在最近 6 个月内找到 code_v3 的 CSV 文件")

    reader = csv.DictReader(io.StringIO(text))
    out = []
    for row in reader:
        # 列名在不同月份可能略有出入，做一个宽松的猜测
        model = row.get("model") or row.get("Model") or row.get("name")
        score = row.get("score") or row.get("Score") or row.get("total")
        if not model or score in (None, ""):
            continue
        try:
            score_f = float(score)
        except ValueError:
            continue
        out.append({
            "model": model,
            "vendor": row.get("vendor") or row.get("Vendor") or "",
            "score": score_f,
            "rank": None,
            "extra": {k: v for k, v in row.items() if k not in {"model", "Model", "name", "score", "Score", "total"}},
        })
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
