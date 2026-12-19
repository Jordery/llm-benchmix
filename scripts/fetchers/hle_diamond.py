"""HLE-Diamond 抓取脚本 —— 直接复用 781316853/llm-benchmark 仓库每日刷新的聚合数据。

该仓库自己已经做了一轮很完整的多源聚合与优先级合并（主源 benchlm.ai 的 HLE-Diamond
专属页 + datalearner 转录 + Artificial Analysis 独立复测补缺，约 120+ 个模型/配置），
直接读取它每日更新的 data/hle_diamond.js 比我们自己重新抓那几个源更省事也更全。
"""
import json
import re

from scripts.common import fetch_text

RAW_URL = "https://raw.githubusercontent.com/781316853/llm-benchmark/main/data/hle_diamond.js"

_ASSIGN_RE = re.compile(r"window\.HLE_DIAMOND\s*=\s*(\{.*\})\s*;?\s*$", re.DOTALL)
_SQ_STRING_RE = re.compile(r"'(?:\\.|[^'\\])*'")


def _js_object_to_json(text: str) -> str:
    """把该文件里那种单引号 JS 对象字面量转成标准 JSON 文本。"""
    # 去掉整行注释（// 开头的说明行）
    text = "\n".join(line for line in text.splitlines() if not line.strip().startswith("//"))

    match = _ASSIGN_RE.search(text)
    if not match:
        raise RuntimeError("没能在文件里定位到 window.HLE_DIAMOND = {...} 赋值语句")
    body = match.group(1)

    def _convert(m: re.Match) -> str:
        inner = m.group(0)[1:-1]
        inner = inner.replace('\\"', '\u0000').replace('"', '\\"').replace('\u0000', '\\"')
        inner = inner.replace("\\'", "'")
        return '"' + inner + '"'

    return _SQ_STRING_RE.sub(_convert, body)


def fetch() -> list[dict]:
    raw = fetch_text(RAW_URL)
    payload = json.loads(_js_object_to_json(raw))

    out = []
    for m in payload.get("models", []):
        score = m.get("score")
        model = m.get("model")
        if score is None or not model:
            continue
        out.append({
            "model": model,
            "vendor": m.get("org", ""),
            "score": float(score),
            "rank": m.get("rank"),
            "extra": {
                "effort": m.get("effort"),
                "src": m.get("src"),
                "overallScore": m.get("overallScore"),
                "date": m.get("date"),
            },
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，上游文件格式可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    return out
