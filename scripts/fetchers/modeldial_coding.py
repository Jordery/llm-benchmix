"""ModelDial Coding 榜单抓取脚本（解析页面内嵌的 modeldial-publication JSON，保留全部推理档位）。"""
import json

from bs4 import BeautifulSoup

from scripts.common import fetch_text, normalize_effort, to_float

PAGE_URL = "https://modeldial.com/leaderboard/coding?axis=overall"


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")

    script = soup.find("script", id="modeldial-publication")
    if script is None or not script.string:
        raise RuntimeError("页面结构变化，没找到 modeldial-publication JSON 数据块")

    pub = json.loads(script.string)
    snapshot = pub.get("snapshot") or {}
    entries = snapshot.get("entries")
    if not isinstance(entries, list):
        raise RuntimeError("modeldial-publication 缺少 snapshot.entries 列表")

    hidden = set(pub.get("hiddenModelIds") or [])
    display_names = pub.get("displayNames") or {}
    effort_names = pub.get("effortDisplayNames") or {}

    out = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        model_id = entry.get("model_id")
        candidate_id = entry.get("candidate_id")
        if not model_id or model_id in hidden or candidate_id in hidden:
            continue
        score = to_float(entry.get("overall_score"))
        if score is None:
            continue
        raw_effort = str(entry.get("reasoning_effort") or "").strip()
        effort_display = (effort_names.get(model_id) or {}).get(raw_effort) or raw_effort
        effort = normalize_effort(effort_display)
        extra = {}
        if effort:
            extra["effort"] = effort
        out.append({
            "model": display_names.get(model_id) or model_id,
            "vendor": "",
            "score": round(score, 2),
            "rank": None,
            "extra": extra,
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，可能是页面数据结构变化")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
