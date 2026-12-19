"""亿模亿样 ArenaOfBias「精选总榜」抓取脚本 —— 直连官方 curated 排行榜 API。

接口：https://api.arenaofbias.icu/api/leaderboard?by=config&audience=curated
对应页面：https://gallery.arenaofbias.icu/#/leaderboard/curated（按配置/档位展示 Elo）。
保留每个模型的全部非灰度推理档位（extra.effort），不预先按模型去重。

过滤掉「灰度」条目（如 "claude-sonnet-5.6-gray"、"GPT-6.3 Astra（灰度）"）。
"""
from scripts.common import fetch_json, normalize_effort

API_URL = "https://api.arenaofbias.icu/api/leaderboard?by=config&audience=curated"


def _is_gray_release(raw_key: str, raw_model: str, display_name: str) -> bool:
    for token in (raw_key, raw_model):
        if token and "-gray" in token.lower():
            return True
    if display_name and "灰度" in display_name:
        return True
    return False


def fetch() -> list[dict]:
    payload = fetch_json(API_URL)
    if payload.get("audience") != "curated":
        raise RuntimeError(f"意外的榜单 audience={payload.get('audience')!r}，预期 'curated'")

    rows = payload.get("rows")
    if not isinstance(rows, list):
        raise RuntimeError("接口响应缺少 rows 列表，官方接口格式可能变了")

    out = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        score = row.get("score")
        raw_key = str(row.get("key") or "")
        raw_model = str(row.get("model") or "")
        display_name = str(row.get("modelName") or raw_model).strip()
        if score is None or not display_name:
            continue
        if _is_gray_release(raw_key, raw_model, display_name):
            continue
        extra = {
            "games": row.get("games"),
            "winRate": row.get("winRate"),
            "interval": row.get("interval"),
            "tasks": row.get("tasks"),
            "provisional": row.get("provisional"),
            "audience": payload.get("audience"),
        }
        effort = normalize_effort(row.get("effort"))
        if effort:
            extra["effort"] = effort
        out.append({
            "model": display_name,
            "vendor": row.get("vendor") or "",
            "score": float(score),
            "rank": row.get("rank"),
            "extra": extra,
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，官方接口格式可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
