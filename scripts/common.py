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


def _fix_response_encoding(resp: requests.Response) -> None:
    """requests 在响应头没声明 charset 时会默认猜成 ISO-8859-1，如果网页实际是 UTF-8
    （绝大多数中文站都是），会把中文字节错误解码成乱码。这里碰到这种情况就改用
    requests 自己基于内容猜的编码（chardet/charset-normalizer），通常更准。"""
    if resp.encoding and resp.encoding.lower() not in ("iso-8859-1", "latin-1"):
        return
    guessed = resp.apparent_encoding
    if guessed:
        resp.encoding = guessed


def http_get(url: str, **kwargs) -> requests.Response:
    """带重试的 GET 请求。"""
    last_exc = None
    for attempt in range(3):
        try:
            resp = requests.get(url, headers=HEADERS, timeout=30, **kwargs)
            resp.raise_for_status()
            _fix_response_encoding(resp)
            return resp
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            time.sleep(2 * (attempt + 1))
    raise last_exc  # type: ignore[misc]


def fetch_json(url: str, **kwargs):
    return http_get(url, **kwargs).json()


def fetch_text(url: str, **kwargs) -> str:
    return http_get(url, **kwargs).text


def fetch_json_post(url: str, json_body: dict, **kwargs):
    """带重试的 POST 请求，返回解析后的 JSON。"""
    last_exc = None
    for attempt in range(3):
        try:
            resp = requests.post(url, json=json_body, headers=HEADERS, timeout=30, **kwargs)
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            time.sleep(2 * (attempt + 1))
    raise last_exc  # type: ignore[misc]


def fetch_text_browser(url: str, **kwargs) -> str:
    """用模拟 Chrome TLS 指纹的方式抓取页面（需要 curl_cffi）。

    一些站点（artificialanalysis.ai 等）会对普通 Python requests 的 TLS 指纹（JA3）
    做 Cloudflare 层拦截，返回 403。curl_cffi 的 impersonate="chrome" 会在 TLS 握手阶段
    模拟真实 Chrome 的指纹，能绕开这类拦截，且不需要启动真实浏览器。
    如果 curl_cffi 没装上（比如本地临时跑），自动退回普通 requests，不会直接挂掉。
    """
    try:
        from curl_cffi import requests as cffi_requests  # type: ignore
    except ImportError:
        return fetch_text(url, **kwargs)

    last_exc = None
    for attempt in range(3):
        try:
            resp = cffi_requests.get(
                url,
                impersonate="chrome",
                headers={"Accept-Language": "en-US,en;q=0.9", **HEADERS},
                timeout=30,
                **kwargs,
            )
            resp.raise_for_status()
            return resp.text
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            time.sleep(2 * (attempt + 1))
    raise last_exc  # type: ignore[misc]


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
    """在页面里找包含某些关键字的标题/段落，返回其后紧跟的第一个 <table>。"""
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


# --- 复用 781316853/llm-benchmark 预清洗数据文件（单引号 JS 对象字面量）---
_SQ_STRING_RE = re.compile(r"'(?:\\.|[^'\\])*'")


def _js_single_quoted_to_json(body: str) -> str:
    def _convert(m: re.Match) -> str:
        inner = m.group(0)[1:-1]
        inner = inner.replace('\\"', '\u0000').replace('"', '\\"').replace('\u0000', '\\"')
        inner = inner.replace("\\'", "'")
        return '"' + inner + '"'

    return _SQ_STRING_RE.sub(_convert, body)


def fetch_js_object(url: str, var_name: str):
    """抓取形如 `window.VAR_NAME = {...};` 的 JS 数据文件，解析成 Python 对象。"""
    text = fetch_text(url)
    text = "\n".join(line for line in text.splitlines() if not line.strip().startswith("//"))
    pattern = re.compile(r"window\." + re.escape(var_name) + r"\s*=\s*(\{.*\})\s*;?\s*$", re.DOTALL)
    match = pattern.search(text)
    if not match:
        raise RuntimeError(f"没能在文件里定位到 window.{var_name} = {{...}} 赋值语句")
    return json.loads(_js_single_quoted_to_json(match.group(1)))


# --- 直连 artificialanalysis.ai，解析页面内嵌的 Next.js RSC 数据流 ---
_RSC_PUSH_RE = re.compile(r'self\.__next_f\.push\(\[\s*\d+\s*,\s*"((?:\\.|[^"\\])*)"\s*\]\)')


def _decode_rsc_chunks(html: str) -> str:
    chunks = []
    for m in _RSC_PUSH_RE.finditer(html):
        try:
            chunks.append(json.loads('"' + m.group(1) + '"'))
        except (json.JSONDecodeError, ValueError):
            continue
    return "\n".join(chunks)


def _extract_balanced_array(text: str, start_idx: int) -> str | None:
    depth = 0
    in_str = False
    esc = False
    for i in range(start_idx, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    return text[start_idx:i + 1]
    return None


def fetch_aa_rsc_array(eval_url: str, markers: list[str], min_len: int = 5) -> list:
    """抓取 artificialanalysis.ai 某个 /evaluations/<slug> 页面，从内嵌的 Next.js RSC
    数据流（self.__next_f.push）里找出包含指定关键字、长度最大的那个 JSON 数组
    （通常就是全量模型列表）。先尝试模拟 Chrome TLS 指纹抓取（绕 Cloudflare 403），
    失败再退回普通 GET。
    """
    try:
        html = fetch_text_browser(eval_url)
    except Exception:  # noqa: BLE001
        html = fetch_text(eval_url)
    rsc = _decode_rsc_chunks(html)
    if not rsc:
        raise RuntimeError("页面里没找到 Next.js RSC 数据流（self.__next_f.push），页面结构可能变了")
    candidates = []
    pos = 0
    while True:
        pos = rsc.find("[{", pos)
        if pos == -1:
            break
        raw = _extract_balanced_array(rsc, pos)
        if raw and any(marker in raw for marker in markers):
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, list) and len(parsed) >= min_len:
                    candidates.append(parsed)
            except (json.JSONDecodeError, ValueError):
                pass
            pos += 2
        else:
            pos += 2
    if not candidates:
        raise RuntimeError("RSC 数据流里没找到匹配关键字的模型数组，页面结构可能变了")
    candidates.sort(key=len, reverse=True)
    return candidates[0]


def find_nested(obj, key_substr: str, _depth: int = 0):
    """在嵌套 dict/list 里递归找第一个 key 包含 key_substr 的值（忽略大小写/下划线/连字符）。"""
    if _depth > 6:
        return None
    norm = lambda s: s.lower().replace("_", "").replace("-", "")
    target = norm(key_substr)
    if isinstance(obj, dict):
        for k, v in obj.items():
            if isinstance(k, str) and target in norm(k):
                return v
        for v in obj.values():
            found = find_nested(v, key_substr, _depth + 1)
            if found is not None:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = find_nested(item, key_substr, _depth + 1)
            if found is not None:
                return found
    return None


def aa_as_number(v):
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        try:
            return float(v.rstrip("%"))
        except ValueError:
            return None
    return None


def aa_extract_score(obj):
    """从 AA 模型对象里某个基准的评测结果（数字/字典/列表）里挖出一个代表性分数
    （多个推理档位/字段时取最高）。"""
    if obj is None:
        return None
    num = aa_as_number(obj)
    if num is not None:
        return num
    if isinstance(obj, dict):
        for key in ("score", "value", "accuracy", "percentage", "result"):
            if key in obj:
                num = aa_as_number(obj[key])
                if num is not None:
                    return num
        best = None
        for v in obj.values():
            got = aa_extract_score(v)
            if got is not None and (best is None or got > best):
                best = got
        return best
    if isinstance(obj, list):
        best = None
        for item in obj:
            got = aa_extract_score(item)
            if got is not None and (best is None or got > best):
                best = got
        return best
    return None
