"""亿模亿样 ArenaOfBias「精选总榜」抓取脚本 —— 复用 781316853/llm-benchmark 的去重结果。

官方 API（https://api.arenaofbias.icu/api/leaderboard?by=config）直接请求拿到的是
按任务分类的名次表（没有可比的原始 Elo 分），没法自己还原出「同一模型取最高分档位」
这个去重聚合视图；而 781316853/llm-benchmark 已经用这同一个官方接口算好了这份
干净的总榜（排除了非官方/社区自跑的条目），所以这里直接复用它每日刷新的结果。
"""
from scripts.common import fetch_js_object

RAW_URL = "https://raw.githubusercontent.com/781316853/llm-benchmark/main/data/arenaofbias.js"
VAR_NAME = "ARENAOFBIAS"


def fetch() -> list[dict]:
    payload = fetch_js_object(RAW_URL, VAR_NAME)

    out = []
    for m in payload.get("models", []):
        score = m.get("score")
        name = m.get("modelName") or m.get("name")
        if score is None or not name:
            continue
        out.append({
            "model": name,
            "vendor": m.get("vendor", ""),
            "score": float(score),
            "rank": m.get("rank"),
            "extra": {
                "effort": m.get("effort"),
                "games": m.get("games"),
                "winRate": m.get("winRate"),
                "provisional": m.get("provisional"),
            },
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，上游文件格式可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    return out
