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
            text = resp.text
            if _looks_like_cloudflare_block(getattr(resp, "status_code", 200), text):
                raise RuntimeError("Cloudflare blocked the browser-impersonated request")
            return text
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            time.sleep(2 * (attempt + 1))
    raise last_exc  # type: ignore[misc]


def _looks_like_cloudflare_block(status: int, text: str) -> bool:
    if status == 403:
        return True
    head = (text or "")[:2500]
    needles = (
        "Just a moment",
        "Attention Required",
        "cf-browser-verification",
        "challenge-platform",
        "Enable JavaScript and cookies to continue",
    )
    return any(n in head for n in needles)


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


def _is_scored_model_array(parsed) -> bool:
    if not isinstance(parsed, list) or not parsed or not isinstance(parsed[0], dict):
        return False
    sample = parsed[0]
    has_name = any(k in sample for k in ("name", "shortName", "slug", "model"))
    has_score = "score" in sample
    return has_name and has_score


def fetch_aa_rsc_array(eval_url: str, markers: list[str], min_len: int = 5) -> list:
    """抓取 artificialanalysis.ai 某个 /evaluations/<slug> 页面，从内嵌的 Next.js RSC
    数据流（self.__next_f.push）里找出带 score 的模型数组。优先取「带分数的全量列表」
    中最长的那个，而不是默认图表勾选的 31 条子集。先尝试模拟 Chrome TLS 指纹抓取
    （绕 Cloudflare 403），失败再退回普通 GET。
    """
    try:
        html = fetch_text_browser(eval_url)
    except Exception:  # noqa: BLE001
        html = fetch_text(eval_url)
    rsc = _decode_rsc_chunks(html)
    if not rsc:
        raise RuntimeError("页面里没找到 Next.js RSC 数据流（self.__next_f.push），页面结构可能变了")
    scored = []
    marked = []
    pos = 0
    while True:
        pos = rsc.find("[{", pos)
        if pos == -1:
            break
        raw = _extract_balanced_array(rsc, pos)
        if raw:
            try:
                parsed = json.loads(raw)
            except (json.JSONDecodeError, ValueError):
                parsed = None
            if isinstance(parsed, list) and len(parsed) >= min_len:
                if _is_scored_model_array(parsed):
                    scored.append(parsed)
                if any(marker in raw for marker in markers):
                    marked.append(parsed)
        pos += 2
    pool = scored or marked
    if not pool:
        raise RuntimeError("RSC 数据流里没找到匹配关键字的模型数组，页面结构可能变了")
    pool.sort(key=len, reverse=True)
    return pool[0]


AA_EVAL_MODELS_API = "https://artificialanalysis.ai/api/evaluations/{slug}/models"


def _aa_label(val) -> str:
    if isinstance(val, dict):
        return (val.get("label") or val.get("name") or val.get("slug") or "").strip()
    if val is None:
        return ""
    return str(val).strip()


def fetch_aa_evaluation_models(eval_slug: str, min_len: int = 5) -> list[dict]:
    """抓取 Artificial Analysis 评测页的全量模型列表 JSON。

    /evaluations/<slug> 页面首屏 HTML 的 RSC payload 只内嵌约 31 条默认勾选模型；
    前端随后调用免鉴权 JSON 接口 /api/evaluations/<slug>/models 获取全部已评测模型
    与全部推理档位。这里直接请求该 JSON 接口，失败时直接抛错（由 save_result 保留旧的
    全量数据），绝不静默退回到残缺的 31 条 RSC 子集。
    """
    api_url = AA_EVAL_MODELS_API.format(slug=eval_slug)
    try:
        payload = json.loads(fetch_text_browser(api_url))
    except Exception:  # noqa: BLE001
        payload = fetch_json(api_url)
    if not isinstance(payload, list) or len(payload) < min_len:
        raise RuntimeError(
            f"AA API 返回结构异常或条数过少（{api_url}）："
            f"type={type(payload).__name__}, len={len(payload) if isinstance(payload, list) else 'n/a'}"
        )
    if not _is_scored_model_array(payload):
        sample_keys = list(payload[0].keys())[:20] if isinstance(payload[0], dict) else []
        raise RuntimeError(
            f"AA API 返回元素缺少 name/score 字段（{api_url}）：sample_keys={sample_keys}"
        )
    return payload


def parse_aa_evaluation_rows(models_raw: list, bench_key: str) -> list[dict]:
    """把 AA /api/evaluations/<slug>/models 返回的原始模型数组规范化为 BenchMix 行列表。

    - 优先读取结构化 effort.slug，其次解析模型名括号里的档位。
    - AA 会用 (Non-reasoning) / (Reasoning) 作为 suffix 区分非推理/推理变体（此时 effort
      字段为 null）；若直接拼进模型名会制造伪重复条目。这里改用 release.name 去掉该后缀，
      并将 Non-reasoning 映射为 effort="none"（与 FrontierCode 2.0 / Terminal-Bench 4.1 一致），
      Reasoning 变体保留不带虚构档位的干净模型名。
    """
    out = []
    n_total = len(models_raw)
    n_with_score = 0
    sample_keys = list(models_raw[0].keys())[:20] if n_total and isinstance(models_raw[0], dict) else []

    for m in models_raw:
        if not isinstance(m, dict):
            continue
        raw_name = _aa_label(m.get("name")) or _aa_label(m.get("shortName")) or _aa_label(m.get("slug"))
        score = m.get("score")
        if not raw_name or score is None or isinstance(score, bool) or not isinstance(score, (int, float)):
            continue
        n_with_score += 1

        suffix = str(m.get("suffix") or "").strip()
        suffix_low = suffix.lower()
        release_name = _aa_label(m.get("release"))
        if suffix_low in ("non-reasoning", "reasoning") and release_name:
            base, parsed_effort = extract_effort_from_name(release_name)
        else:
            base, parsed_effort = extract_effort_from_name(raw_name)

        effort = normalize_effort(m.get("effort")) or parsed_effort
        if not effort and suffix_low == "non-reasoning":
            effort = "none"

        extra = {"benchmark": bench_key}
        if effort:
            extra["effort"] = effort
        out.append({
            "model": base,
            "vendor": normalize_vendor_name(_aa_label(m.get("creator"))),
            "score": float(score),
            "rank": None,
            "extra": extra,
        })

    if not out:
        raise RuntimeError(
            f"解析到 0 条记录：共 {n_total} 个原始对象，{n_with_score} 个有有效 score。"
            f"样例字段名：{sample_keys}"
        )
    apply_percent_scale(out)
    out.sort(key=lambda r: (-r["score"], r["model"].lower(), r["extra"].get("effort") or ""))
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out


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


# --- 分数尺度：按整表最大值判断，避免把已经是百分制的 0.91% 误乘成 91% ---
def scale_percent_scores(scores: list[float]) -> list[float]:
    """If the whole dataset lives in 0~1, convert to 0~100. Never scale per row."""
    numeric = [s for s in scores if isinstance(s, (int, float))]
    if not numeric:
        return list(scores)
    if max(numeric) <= 1.0:
        return [None if s is None else float(s) * 100.0 for s in scores]
    return [None if s is None else float(s) for s in scores]


def apply_percent_scale(rows: list[dict], key: str = "score") -> list[dict]:
    scaled = scale_percent_scores([r.get(key) for r in rows])
    for row, value in zip(rows, scaled):
        if value is not None:
            row[key] = round(float(value), 2)
    return rows


# --- 推理档位：只承认真正的 effort，不把 harness / 日期 / 参数量当成档位 ---
EFFORT_CANON = {
    "none": "none",
    "minimal": "minimal",
    "min": "minimal",
    "low": "low",
    "medium": "medium",
    "med": "medium",
    "high": "high",
    "高": "high",
    "xhigh": "xhigh",
    "x-high": "xhigh",
    "extrahigh": "xhigh",
    "extra": "xhigh",
    "极高": "xhigh",
    "max": "max",
    "ultra": "ultra",
    "ultracode": "ultracode",
    "persistent": "persistent",
}
EFFORT_WHITELIST = set(EFFORT_CANON.values())
# Google Gemini 4 xhigh-tier models use minimal/low/medium/high/xhigh with no `max` tier;
# third-party sites (e.g. SWE-sweep) occasionally label their top tier `(max)`.
_GEMINI_XHIGH_ONLY_MODELS = {
    "gemini 4 neon",
    "gemini 4 helium",
    "gemini 4 hydrogen",
}


def normalize_vendor_effort(model: str, effort: str | None) -> str | None:
    if effort == "max" and (model or "").strip().lower() in _GEMINI_XHIGH_ONLY_MODELS:
        return "xhigh"
    return effort
_DIRTY_EFFORT_RE = re.compile(
    r"(,?\s*default fallback)|(~?\s*estimated)|(~\s*estimated)",
    re.IGNORECASE,
)
_PAREN_RE = re.compile(r"\(([^)]*)\)")
_DATE_TOKEN_RE = re.compile(r"^(?:\d{4}|\d{6}|\d{8})$")
_PARAM_TOKEN_RE = re.compile(r"^\d+(?:\.\d+)?B(?:-A\d+(?:\.\d+)?B)?$", re.IGNORECASE)
_QUANT_TOKEN_RE = re.compile(r"^(?:nvfp4|fp8|fp16|int8|int4)$", re.IGNORECASE)


def normalize_effort(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, dict):
        value = value.get("slug") or value.get("label") or value.get("name")
    text = str(value).strip()
    if not text or text.lower() in {"$undefined", "undefined", "null", "none-specified"}:
        return None
    text = _DIRTY_EFFORT_RE.sub("", text).strip(" ,;/")
    if not text:
        return None
    key = re.sub(r"[\s_]+", "", text.lower())
    if key in EFFORT_CANON:
        return EFFORT_CANON[key]
    # "Max, Default Fallback" already stripped; still try the first token.
    first = re.split(r"[,/|]", text, maxsplit=1)[0].strip()
    key = re.sub(r"[\s_]+", "", first.lower())
    return EFFORT_CANON.get(key)


def extract_effort_from_name(name: str) -> tuple[str, str | None]:
    """Return (name_without_effort_parens, effort). Date/param parens stay as tokens."""
    effort = None
    kept = []
    last = 0
    raw = str(name or "")
    for match in _PAREN_RE.finditer(raw):
        kept.append(raw[last:match.start()])
        inner = match.group(1).strip()
        parsed = normalize_effort(inner)
        if parsed:
            effort = parsed
        elif _DATE_TOKEN_RE.match(inner):
            kept.append(f" {inner} ")
        elif _PARAM_TOKEN_RE.match(inner) or _QUANT_TOKEN_RE.match(inner):
            pass
        elif inner.lower() in _HARNESS_NAMES:
            pass
        else:
            # Unknown parenthetical: keep the inner text so version-like labels survive.
            kept.append(f" {inner} ")
        last = match.end()
    kept.append(raw[last:])
    cleaned = re.sub(r"\s+", " ", "".join(kept)).strip()
    return cleaned or raw.strip(), effort


# --- 跨榜单模型名规范化 ---
_HARNESS_NAMES = {
    "codex", "claude code", "antigravity cli", "mini-swe-agent", "mini swe agent",
    "muse code", "grok build", "github copilot", "devin cli", "swe-agent",
    "minimax agent", "kimi code",
}
_ANTHROPIC_BARE_RE = re.compile(
    r"^(Fable|Opus|Sonnet|Haiku|Mythos)\s+",
    re.IGNORECASE,
)
_GPT_SPACE_RE = re.compile(r"^GPT\s+(\d)", re.IGNORECASE)
_DEEPSEEK_FLASH_RE = re.compile(
    r"^DeepSeek[\s-]*V?4\.1[\s-]*Flash(?:[\s-]*?(?:20)?(\d{4}|\d{6}))?$",
    re.IGNORECASE,
)
_SEED_PRO_RE = re.compile(
    r"^(?:Doubao[\s-]*)?Seed[\s-]*2\.1[\s-]*Pro(?:[\s-]*?(?:20)?(\d{4}|\d{6}))?$",
    re.IGNORECASE,
)

_DISPLAY_ALIASES = {
    "gemini helium": "Gemini 4 Helium",
    "gemini 4 helium": "Gemini 4 Helium",
    "inkling small 2": "Inkling 2 Small",
    "inkling 2 small": "Inkling 2 Small",
    "inkling small": "Inkling Small",
    "inkling-small": "Inkling Small",
    "muse wonder": "Muse Wonder 1.0",
    "muse wonder 1.0": "Muse Wonder 1.0",
    "amazon ergo": "Amazon Ergo 1.0",
    "amazon ergo 1.0": "Amazon Ergo 1.0",
    "ergo": "Amazon Ergo 1.0",
    "nvidia nemotron 3 ultra": "Nemotron 3 Ultra",
    "nemotron 3 ultra": "Nemotron 3 Ultra",
    "tencent hy4": "Hy4",
    "hy4": "Hy4",
    "hy 4": "Hy4",
    "qwen 4 max": "Qwen4 Max",
    "qwen4 max": "Qwen4 Max",
    "qwen4max": "Qwen4 Max",
    "beam": "Beam 1.0",
    "beam 1.0": "Beam 1.0",
    "minimax m4": "MiniMax M4",
    "glm 5.4": "GLM 5.4",
    "glm 5.3": "GLM 5.3",
    "glm 5.3 flash": "GLM 5.3 Flash",
    "mimo v2.6 pro": "MiMo V2.6 Pro",
    "mimo v2.6 flash": "MiMo V2.6 Flash",
    "longcat 2.5": "LongCat 2.5",
    "step 5": "Step 5",
    "step 5 preview": "Step 5 Preview",
    "seed 2.1 pro": "Seed 2.1 Pro",
}


def _alias_lookup_key(name: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", name.lower())


def canonicalize_model_name(name: str, vendor: str = "") -> str:
    text, _effort = extract_effort_from_name(name)
    text = text.replace("_", " ").replace("/", " ")
    text = text.replace("–", "-").replace("—", "-")
    # Keep hyphens that belong to version tokens after we split DeepSeek/Seed forms.
    compact = re.sub(r"\s+", " ", text).strip()

    deepseek = _DEEPSEEK_FLASH_RE.match(compact.replace("-", " ").replace("  ", " "))
    if not deepseek:
        deepseek = _DEEPSEEK_FLASH_RE.match(re.sub(r"[\s-]+", " ", compact))
    if deepseek:
        date = deepseek.group(1)
        if date and len(date) == 6:
            date = date[2:]
        compact = "DeepSeek V4.1 Flash" + (f" {date}" if date else "")
    else:
        seed = _SEED_PRO_RE.match(re.sub(r"[\s-]+", " ", compact))
        if seed:
            date = seed.group(1)
            if date and len(date) == 6:
                date = date[2:]
            compact = "Seed 2.1 Pro" + (f" {date}" if date else "")
        else:
            compact = compact.replace("-", " ")
            compact = re.sub(r"\s+", " ", compact).strip()

    compact = _GPT_SPACE_RE.sub(r"GPT-\1", compact)
    compact = re.sub(r"^SWE\s+(\d)", r"SWE-\1", compact, flags=re.IGNORECASE)
    compact = re.sub(r"^GLM\s+(\d)", r"GLM \1", compact, flags=re.IGNORECASE)
    vendor_l = (vendor or "").strip().lower()
    if _ANTHROPIC_BARE_RE.match(compact) and not compact.lower().startswith("claude"):
        if vendor_l in {"", "anthropic"} or vendor_l.startswith("anthropic"):
            compact = "Claude " + compact
        elif compact.split()[0].lower() in {"fable", "opus", "sonnet", "haiku", "mythos"}:
            compact = "Claude " + compact

    # Drop leftover harness labels that survived as bare tokens.
    tokens = [t for t in compact.split() if t.lower() not in _HARNESS_NAMES]
    compact = " ".join(tokens).strip() or compact

    alias = _DISPLAY_ALIASES.get(compact.lower())
    if alias:
        return alias
    return compact


# --- 跨榜单厂商/提供方名规范化 ---
VENDOR_ALIASES = {
    "anthropic": "Anthropic",
    "openai": "OpenAI",
    "google": "Google",
    "deepseek": "DeepSeek",
    "alibaba": "Alibaba",
    "kimi": "Moonshot AI",
    "moonshot": "Moonshot AI",
    "moonshot ai": "Moonshot AI",
    "moonshotai": "Moonshot AI",
    "z.ai": "Z.ai",
    "zai": "Z.ai",
    "zhipu": "Z.ai",
    "zhipu ai": "Z.ai",
    "zhipuai": "Z.ai",
    "minimax": "MiniMax",
    "meta": "Meta",
    "mistral": "Mistral",
    "mistral ai": "Mistral",
    "xai": "xAI",
    "spacexai": "xAI",
    "spacex ai": "xAI",
    "tencent": "Tencent",
    "xiaomi": "Xiaomi",
    "amazon": "Amazon",
    "nvidia": "NVIDIA",
    "thinky": "Thinking Machines Lab",
    "thinking machines": "Thinking Machines Lab",
    "thinking machines lab": "Thinking Machines Lab",
    "upstage": "Upstage",
    "stepfun": "StepFun",
    "reflection": "Reflection",
    "reflection ai": "Reflection",
    "inclusionai": "InclusionAI",
    "inclusion ai": "InclusionAI",
    "bytedance": "ByteDance",
    "bytedance seed": "ByteDance",
    "meituan": "Meituan",
    "longcat": "Meituan",
    "xiaohongshu": "Xiaohongshu",
    "rednote hilab": "Xiaohongshu",
    "baidu": "Baidu",
    "synlan": "Synlan",
}


def normalize_vendor_name(vendor: str | None) -> str:
    raw = re.sub(r"\s+", " ", str(vendor or "")).strip()
    if not raw:
        return ""
    return VENDOR_ALIASES.get(raw.lower(), raw)


def normalize_model_row(row: dict) -> dict:
    extra = dict(row.get("extra") or {})
    raw_name = row.get("model") or ""
    effort = normalize_effort(extra.get("effort"))
    name_wo_effort, parsed_effort = extract_effort_from_name(raw_name)
    if not effort:
        effort = parsed_effort
    vendor = normalize_vendor_name(row.get("vendor"))
    canonical_model = canonicalize_model_name(name_wo_effort, vendor)
    effort = normalize_vendor_effort(canonical_model, effort)
    if effort:
        extra["effort"] = effort
    elif "effort" in extra:
        extra["effort"] = None
    row = dict(row)
    row["model"] = canonical_model
    row["vendor"] = vendor
    row["extra"] = extra
    return row


def load_alias_map() -> dict:
    path = os.path.join(ROOT, "config", "model_aliases.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            payload = json.load(f)
        return payload.get("aliases") or {}
    except Exception:  # noqa: BLE001
        return {}


def iter_rsc_arrays(text: str):
    blobs = []
    decoded = _decode_rsc_chunks(text)
    if decoded:
        blobs.append(decoded)
    blobs.append(text)
    seen = set()
    for blob in blobs:
        pos = 0
        while True:
            pos = blob.find("[{", pos)
            if pos == -1:
                break
            raw = _extract_balanced_array(blob, pos)
            if raw and raw not in seen:
                seen.add(raw)
                try:
                    parsed = json.loads(raw)
                except (json.JSONDecodeError, ValueError):
                    parsed = None
                if isinstance(parsed, list):
                    yield parsed
            pos += 2

