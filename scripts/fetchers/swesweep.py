"""SWE-sweep 榜单抓取脚本（服务端渲染页面，解析 HTML 表格）。

⚠️ 这个站的「Model」列单元格是「模型名 (+可选思考档位) + 厂商名」整段连在一起的文本，
比如 "Astra 6.2 (max) OpenAI"、"Gemini 4 Carbon Google"，没有单独的厂商列。
之前直接把整段塞进了 model 字段、vendor 留空，导致：
1. 和其他榜单的同一模型对不上号（比如 "Gemini 4 Carbon Google" 不等于其他榜单的
   "Gemini 4 Carbon"，光去括号救不了，因为厂商名是直接拼在模型名尾巴上的）；
2. 这个站对 OpenAI / Anthropic 的模型只显示代号（Astra/Sol/Luna/Terra 对应 OpenAI，
   Opus/Sonnet/Fable/Mythos 对应 Anthropic），没有 "GPT-"/"Claude" 前缀，和其他榜单的
   "GPT-6.2 Astra"/"Claude Opus 5.5" 这种全称完全对不上。
下面先按已知厂商名列表把厂商从尾部切出来，再对 OpenAI/Anthropic 的「代号+版本号」
两段式裸写法补全成跟其他榜单一致的全称；Google 系（Gemini 4 Carbon/Neon/Hydrogen...）
这个站本来就是全称，不用动；其他厂商（DeepSeek/Kimi/GLM/MiniMax 等）本来也是全称，
也不用动。
"""
import re

from bs4 import BeautifulSoup

from scripts.common import (
    canonicalize_model_name,
    extract_effort_from_name,
    fetch_text,
    find_table_near_text,
    normalize_effort,
    normalize_vendor_effort,
    normalize_vendor_name,
    to_float,
)

PAGE_URL = "https://swesweep.com/"

_SLUG_EFFORT_RE = re.compile(r"-(minimal|low|medium|high|xhigh|max)/?$")

# 厂商名列表，按词数从多到少排列，保证优先匹配 "Moonshot AI" 这种两个词的
_VENDOR_SUFFIXES = [
    "Moonshot AI", "Zhipu AI", "Mistral AI",
    "OpenAI", "Anthropic", "Google", "DeepSeek", "MiniMax", "xAI", "Meta", "Alibaba", "Amazon", "Z.ai",
]

# 这个站对 OpenAI / Anthropic 模型只用代号（不带 "GPT-"/"Claude" 前缀），
# 这里按厂商补全成跟其他榜单一致的全称模板
_OPENAI_CODENAMES = {"astra", "terra", "sol", "luna", "mini"}
_ANTHROPIC_CODENAMES = {"opus", "sonnet", "fable", "mythos"}

_BARE_CODENAME_RE = re.compile(r"^([A-Za-z]+)\s+([0-9][0-9.]*)$")


def _split_vendor(raw: str):
    """从单元格尾部切出厂商名，返回 (模型+档位部分, 厂商名)。"""
    text = raw.strip()
    for vendor in _VENDOR_SUFFIXES:
        if text.endswith(" " + vendor):
            return text[: -(len(vendor) + 1)].strip(), vendor
        if text == vendor:
            return "", vendor
    return text, ""


def _canonicalize(model_part: str, vendor: str) -> str:
    """把 OpenAI/Anthropic 的裸代号写法补全成跟其他榜单一致的全称。"""
    effort_match = re.search(r"\s*(\([^)]*\))\s*$", model_part)
    effort = effort_match.group(1) if effort_match else ""
    base = model_part[: effort_match.start()].strip() if effort_match else model_part.strip()

    m = _BARE_CODENAME_RE.match(base)
    if not m:
        return model_part  # 不是裸代号写法（已经是全称，或者是未知厂商），原样返回
    codename, version = m.group(1), m.group(2)
    low = codename.lower()
    if vendor == "OpenAI" and low in _OPENAI_CODENAMES:
        base = f"GPT-{version} {codename}"
    elif vendor == "Anthropic" and low in _ANTHROPIC_CODENAMES:
        base = f"Claude {codename} {version}"
    else:
        return model_part  # 不认识的代号，别睇改，原样返回
    return f"{base} {effort}".strip() if effort else base


def _effort_from_href(href: str | None) -> str | None:
    """SWE-sweep omits `(max)` from display text on a few older rows (e.g. `Astra 6` ->
    `/model/astra-max/`, `Fable 5.1` -> `/model/fable-max/`) while keeping it in `data-href`."""
    if not href:
        return None
    m = _SLUG_EFFORT_RE.search(href.strip().lower())
    return normalize_effort(m.group(1)) if m else None


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")
    table = find_table_near_text(soup, "Rank", "Model") or soup.find("table")
    if table is None:
        raise RuntimeError("页面结构变化，没找到榜单表格")
    parsed_trs = []
    for tr in table.find_all("tr"):
        cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
        if any(cells):
            parsed_trs.append((cells, tr.get("data-href")))
    header = [h.lower() for h in parsed_trs[0][0]] if parsed_trs else []

    def col_index(*names):
        for name in names:
            for i, h in enumerate(header):
                if name in h:
                    return i
        return None

    model_i = col_index("model") or 1
    score_i = col_index("bugs resolved", "score")

    out = []
    for row, href in parsed_trs[1:]:
        if len(row) <= max(model_i, score_i or 0):
            continue
        score = to_float(row[score_i]) if score_i is not None else None
        if score is None:
            continue
        model_part, vendor = _split_vendor(row[model_i])
        vendor = normalize_vendor_name(vendor)
        model_name = _canonicalize(model_part, vendor)
        base, effort = extract_effort_from_name(model_name)
        if not effort:
            effort = _effort_from_href(href)
        effort = normalize_vendor_effort(canonicalize_model_name(base, vendor), effort)
        extra = {}
        if effort:
            extra["effort"] = effort
        out.append({
            "model": base,
            "vendor": vendor,
            "score": score,
            "rank": None,
            "extra": extra,
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面结构变化")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
