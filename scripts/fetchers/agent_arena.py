"""Agent Arena Index 抓取脚本。

Primary: 直连 https://arena.ai/leaderboard/agent，用 curl_cffi 模拟 Chrome TLS，
解析页面里的 Next.js RSC / flight 数据（snapshot.rows 提供展示名，
indexBoard.index.entries 提供 Agent Arena Index，约 1000–1450）。

Fallback: Cloudflare 拦截或解析失败时，改走 Hugging Face Datasets Server：
https://datasets-server.huggingface.co/rows?dataset=lmarena-ai/leaderboard-dataset&config=agent&split=latest

注意：只取 split=latest。HF 返回的 score 是 IPS τ̂（大约 -0.3~0.35），
需要按官方公式 index = 1000 * τ̂ + Δ 换算回 Agent Arena Index。
"""
from __future__ import annotations

import json
import os
import statistics

from scripts.common import (
    DATA_DIR,
    _decode_rsc_chunks,
    _looks_like_cloudflare_block,
    extract_effort_from_name,
    fetch_json,
    iter_rsc_arrays,
    normalize_effort,
)

PAGE_URL = "https://arena.ai/leaderboard/agent"
HF_ROWS_URL = (
    "https://datasets-server.huggingface.co/rows"
    "?dataset=lmarena-ai/leaderboard-dataset&config=agent&split=latest"
    "&offset={offset}&length=100"
)
PREVIOUS_PATH = os.path.join(DATA_DIR, "agent_arena.json")

_ORG_LABELS = {
    "anthropic": "Anthropic",
    "openai": "OpenAI",
    "google": "Google",
    "deepseek": "DeepSeek",
    "alibaba": "Alibaba",
    "moonshot": "Moonshot AI",
    "zai": "Z.ai",
    "minimax": "MiniMax",
    "meta": "Meta",
    "mistral": "Mistral AI",
    "xai": "xAI",
    "tencent": "Tencent",
    "xiaomi": "Xiaomi",
    "amazon": "Amazon",
    "nvidia": "NVIDIA",
    "thinky": "Thinking Machines Lab",
    "upstage": "Upstage",
    "stepfun": "StepFun",
    "reflection": "Reflection",
    "synlan": "Synlan",
}


def _org_label(value: str) -> str:
    raw = (value or "").strip()
    return _ORG_LABELS.get(raw.lower(), raw)


def _fetch_arena_html() -> str:
    from curl_cffi import requests as cffi_requests  # type: ignore

    last_exc = None
    header_sets = [
        {"Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9"},
        {"RSC": "1", "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9"},
    ]
    for headers in header_sets:
        try:
            resp = cffi_requests.get(
                PAGE_URL,
                impersonate="chrome",
                headers=headers,
                timeout=30,
            )
            text = resp.text or ""
            if resp.status_code != 200 or _looks_like_cloudflare_block(resp.status_code, text):
                raise RuntimeError(f"arena.ai blocked or HTTP {resp.status_code}")
            if "indexScore" in text or "Claude Fable" in text or "self.__next_f.push" in text:
                return text
            last_exc = RuntimeError("arena.ai 页面里没有 Agent Arena Index 数据")
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
    raise last_exc or RuntimeError("无法抓取 arena.ai Agent Arena 页面")


def _parse_arena_payload(text: str) -> list[dict]:
    blob = _decode_rsc_chunks(text) or text
    snapshot_rows = []
    index_entries = []
    for parsed in iter_rsc_arrays(blob):
        if not parsed or not isinstance(parsed[0], dict):
            continue
        sample = parsed[0]
        if "indexScore" in sample and ("modelKey" in sample or "contenderName" in sample):
            if len(parsed) > len(index_entries):
                index_entries = parsed
        if "avgScore" in sample and "model" in sample and "contenderName" in sample:
            if len(parsed) > len(snapshot_rows):
                snapshot_rows = parsed
    if not index_entries:
        # HTML 里的 JSON 可能被转义，再扫一遍原始文本。
        for parsed in iter_rsc_arrays(text):
            if parsed and isinstance(parsed[0], dict) and "indexScore" in parsed[0]:
                if len(parsed) > len(index_entries):
                    index_entries = parsed
            if (
                parsed
                and isinstance(parsed[0], dict)
                and "avgScore" in parsed[0]
                and "model" in parsed[0]
            ):
                if len(parsed) > len(snapshot_rows):
                    snapshot_rows = parsed
    if not index_entries:
        raise RuntimeError("arena.ai RSC 里没找到 indexScore 列表")

    names = {}
    orgs = {}
    for row in snapshot_rows:
        key = row.get("contenderName") or row.get("modelKey")
        if not key:
            continue
        names[key] = row.get("model") or names.get(key)
        orgs[key] = row.get("modelOrganization") or orgs.get(key)

    out = []
    for entry in index_entries:
        score = entry.get("indexScore")
        if score is None:
            continue
        key = entry.get("contenderName") or entry.get("modelKey")
        raw_name = names.get(key) or entry.get("model") or entry.get("model_name") or key
        if not raw_name:
            continue
        base, effort = extract_effort_from_name(str(raw_name))
        effort = effort or normalize_effort(entry.get("effort"))
        extra = {
            "effort": effort,
            "source": "arena.ai",
            "session_count": entry.get("sessionCount"),
            "index_ci_lower": entry.get("indexScoreCiLower"),
            "index_ci_upper": entry.get("indexScoreCiUpper"),
        }
        out.append({
            "model": base,
            "vendor": orgs.get(key) or "",
            "score": round(float(score), 2),
            "rank": entry.get("rank"),
            "extra": extra,
        })
    if len(out) < 10:
        raise RuntimeError(f"arena.ai 只解析到 {len(out)} 条 Agent Arena Index 记录")
    return out


def _fetch_hf_rows() -> list[dict]:
    rows = []
    offset = 0
    while True:
        payload = fetch_json(HF_ROWS_URL.format(offset=offset))
        batch = payload.get("rows") or []
        for item in batch:
            row = item.get("row") if isinstance(item, dict) else None
            if isinstance(row, dict):
                rows.append(row)
        total = payload.get("num_rows_total")
        offset += len(batch)
        if not batch or (isinstance(total, int) and offset >= total) or len(batch) < 100:
            break
        if offset > 500:
            break
    latest = [
        r for r in rows
        if (r.get("category") in (None, "", "overall"))
        and r.get("model_name")
        and r.get("score") is not None
    ]
    if not latest:
        raise RuntimeError("Hugging Face split=latest 没有返回 overall 记录")
    return latest


def _previous_index_by_name() -> dict[str, float]:
    if not os.path.exists(PREVIOUS_PATH):
        return {}
    try:
        with open(PREVIOUS_PATH, "r", encoding="utf-8") as f:
            payload = json.load(f)
    except Exception:  # noqa: BLE001
        return {}
    out = {}
    for row in payload.get("models") or []:
        score = row.get("score")
        name = row.get("model")
        effort = (row.get("extra") or {}).get("effort")
        if name and isinstance(score, (int, float)) and score > 50:
            key = name if not effort else f"{name} ({effort})"
            out[key] = float(score)
            out[name] = max(float(score), out.get(name, float("-inf")))
    return out


def _recover_delta(hf_rows: list[dict]) -> float:
    previous = _previous_index_by_name()
    deltas = []
    if previous:
        for row in hf_rows:
            raw_name = row["model_name"]
            base, effort = extract_effort_from_name(raw_name)
            ips = float(row["score"])
            for key in (f"{base} ({effort})" if effort else base, base, raw_name):
                if key in previous:
                    deltas.append(previous[key] - 1000.0 * ips)
                    break
    if len(deltas) >= 3:
        return float(statistics.median(deltas))

    # 首次运行且 arena.ai 被拦截时，用同一发布日的公开 Index 对照 IPS 反推 Δ。
    # 排名字段与 HF latest 一致，按 rank 对齐即可。
    try:
        html = _fetch_arena_html()
        live = _parse_arena_payload(html)
        live_by_rank = {r.get("rank"): r["score"] for r in live if r.get("rank") is not None}
        for row in hf_rows:
            rank = row.get("rank")
            if rank in live_by_rank:
                deltas.append(float(live_by_rank[rank]) - 1000.0 * float(row["score"]))
    except Exception:  # noqa: BLE001
        pass
    if len(deltas) >= 3:
        return float(statistics.median(deltas))

    # Cloudflare 拦截时，用 Wayback 上同一天的公开 Index 只反推 Δ，模型列表仍以 HF latest 为准。
    try:
        from scripts.common import fetch_text
        archived = fetch_text(
            "https://web.archive.org/web/2026id_/https://arena.ai/leaderboard/agent"
        )
        live = _parse_arena_payload(archived)
        live_by_rank = {r.get("rank"): r["score"] for r in live if r.get("rank") is not None}
        for row in hf_rows:
            rank = row.get("rank")
            if rank in live_by_rank:
                deltas.append(float(live_by_rank[rank]) - 1000.0 * float(row["score"]))
    except Exception:  # noqa: BLE001
        pass
    if len(deltas) >= 3:
        return float(statistics.median(deltas))
    raise RuntimeError("无法把 Hugging Face IPS 分数换算成 Agent Arena Index（缺少锚点 Δ）")


def _rows_from_hf() -> list[dict]:
    hf_rows = _fetch_hf_rows()
    scores = [float(r["score"]) for r in hf_rows]
    already_index = max(scores) > 50
    delta = 0.0 if already_index else _recover_delta(hf_rows)
    out = []
    for row in hf_rows:
        raw = float(row["score"])
        score = raw if already_index else (1000.0 * raw + delta)
        base, effort = extract_effort_from_name(row["model_name"])
        out.append({
            "model": base,
            "vendor": _org_label(row.get("organization") or ""),
            "score": round(score, 2),
            "rank": row.get("rank"),
            "extra": {
                "effort": effort,
                "source": "huggingface-latest",
                "ips_score": None if already_index else raw,
                "session_count": row.get("session_count"),
                "publish_date": row.get("leaderboard_publish_date"),
            },
        })
    return out


def fetch() -> list[dict]:
    errors = []
    try:
        html = _fetch_arena_html()
        out = _parse_arena_payload(html)
    except Exception as exc:  # noqa: BLE001
        errors.append(f"arena.ai: {exc}")
        out = _rows_from_hf()
    if not out:
        raise RuntimeError("Agent Arena Index 两条通道都没有解析到记录: " + " | ".join(errors))
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, row in enumerate(out, 1):
        row["rank"] = i
    return out
