"""BenchMix 抓取脚本共享工具函数。"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from datetime import datetime, timezone

import requests

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36 BenchMixBot/1.0"
    )
}

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")


def http_get(url: str, **kwargs) -> requests.Response:
    """带重试的 GET 请求。"""
    last_exc = None
    for attempt in range(3):
        try:
            resp = requests.get(url, headers=HEADERS, timeout=30, **kwargs)
            resp.raise_for_status()
            return resp
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            time.sleep(2 * (attempt + 1))
    raise last_exc  # type: ignore[misc]


def fetch_json(url: str, **kwargs):
    return http_get(url, **kwargs).json()


def fetch_text(url: str, **kwargs) -> str:
    return http_get(url, **kwargs).text


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def save_result(benchmark_id: str, name: str, source_url: str, models: list[dict],
                 status: str = "ok", error: str | None = None) -> None:
    """把一个榜单的抓取结果写到 data/<id>.json。失败时保留旧数据，只更新状态字段。"""
    os.makedirs(DATA_DIR, exist_ok=True)
    path = os.path.join(DATA_DIR, f"{benchmark_id}.json")

    payload = {
        "id": benchmark_id,
        "name": name,
        "source_url": source_url,
        "fetched_at": now_iso(),
        "status": status,
        "models": models,
    }
    if error:
        payload["error"] = str(error)[:500]

    if status == "error" and os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                old = json.load(f)
            payload["models"] = old.get("models", [])
            payload["stale_since"] = old.get("fetched_at")
        except Exception:  # noqa: BLE001
            pass

    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    print(f"[{benchmark_id}] status={status} models={len(payload['models'])}", file=sys.stderr)


def to_float(value) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    s = str(value).strip().replace(",", "")
    if s.endswith("%"):
        s = s[:-1]
    try:
        return float(s)
    except ValueError:
        return None


def find_table_near_text(soup, *needles: str):
    """在页面里找包含某些关键字的标题/段落，返回其后紧跟的第一个 <table>。
    用于从 bs4 解析的 HTML 里定位目标榜单表格（当页面里有多张表格时）。
    """
    for needle in needles:
        pattern = re.compile(re.escape(needle), re.IGNORECASE)
        node = soup.find(string=pattern)
        if node is None:
            continue
        table = node.find_next("table")
        if table is not None:
            return table
    return None


def parse_html_table(table) -> list[list[str]]:
    """把 bs4 <table> 解析成按行的字符串矩阵（含表头行）。"""
    rows = []
    for tr in table.find_all("tr"):
        cells = tr.find_all(["th", "td"])
        rows.append([c.get_text(" ", strip=True) for c in cells])
    return [r for r in rows if any(r)]


_SQ_STRING_RE = re.compile(r"'(?:\\.|[^'\\])*'")


def _js_single_quoted_to_json(body: str) -> str:
    def _convert(m: re.Match) -> str:
        inner = m.group(0)[1:-1]
        inner = inner.replace('\\"', '\u0000').replace('"', '\\"').replace('\u0000', '\\"')
        inner = inner.replace("\\'", "'")
        return '"' + inner + '"'
    return _SQ_STRING_RE.sub(_convert, body)


def fetch_js_object(url: str, var_name: str):
    """抓取形如 `window.VAR_NAME = {...};` 的 JS 数据文件，解析成 Python 对象。

    主要用于直接复用 781316853/llm-benchmark 仓库里那些预先清洗/去重好的数据文件
    （单引号 JS 对象字面量，字段名也是单引号字符串，整行 // 注释）。
    """
    text = fetch_text(url)
    text = "\n".join(line for line in text.splitlines() if not line.strip().startswith("//"))
    pattern = re.compile(r"window\." + re.escape(var_name) + r"\s*=\s*(\{.*\})\s*;?\s*$", re.DOTALL)
    match = pattern.search(text)
    if not match:
        raise RuntimeError(f"没能在文件里定位到 window.{var_name} = {{...}} 赋值语句")
    return json.loads(_js_single_quoted_to_json(match.group(1)))
