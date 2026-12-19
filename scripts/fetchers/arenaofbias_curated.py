"""亿模亿样 ArenaOfBias 「精选总榜」抓取脚本。"""
from scripts.common import fetch_json

API_URL = "https://api.arenaofbias.icu/api/leaderboard?by=config"


def fetch() -> list[dict]:
    data = fetch_json(API_URL)
    rows = data.get("rows", [])
    out = []
    for r in rows:
        score = r.get("score")
        if score is None:
            continue
        out.append({
            "model": r.get("modelName") or r.get("model") or r.get("key"),
            "vendor": r.get("vendor", ""),
            "score": float(score),
            "rank": r.get("rank"),
            "extra": {
                "effort": r.get("effort"),
                "win_rate": r.get("winRate"),
                "games": r.get("games"),
                "provisional": r.get("provisional"),
            },
        })
    out.sort(key=lambda r: r["score"], reverse=True)
    return out
