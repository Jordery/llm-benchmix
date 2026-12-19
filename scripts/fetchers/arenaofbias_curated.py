"""亿模亿样 ArenaOfBias「精选总榜」抓取脚本 —— 复用 781316853/llm-benchmark 的去重结果。

官方 API（https://api.arenaofbias.icu/api/leaderboard?by=config）直接请求拿到的是
按任务分类的名次表（没有可比的原始 Elo 分），没法自己还原出「同一模型取最高分档位」
这个去重聚合视图；而 781316853/llm-benchmark 已经用这同一个官方接口算好了这份
干净的总榜（排除了非官方/社区自跑的条目），所以这里直接复用它每日刷新的结果。

⚠️ 过滤掉「灰度」条目：亿模亿样是这 10 个榜单里唱一个会单独收录厂商灰度/A-B 测试版本的，
如 "Claude Sonnet 5.6（灰度）"、"GPT-6.3 Astra（灰度）" 这种（内部 id 带 "-gray" 后缀，
或展示名带 "（灰度）" 字样）。其他 9 个榜单都没有灰度版本的概念，混进来会在跨榜单模型名对齐时
制造噪音，所以这里直接剔除，不进入 BenchMix 的统一榜单。
"""
from scripts.common import fetch_js_object, normalize_effort

RAW_URL = "https://raw.githubusercontent.com/781316853/llm-benchmark/main/data/arenaofbias.js"
VAR_NAME = "ARENAOFBIAS"


def _is_gray_release(raw_name: str, display_name: str) -> bool:
    if raw_name and "-gray" in raw_name.lower():
        return True
    if display_name and "灰度" in display_name:
        return True
    return False


def fetch() -> list[dict]:
    payload = fetch_js_object(RAW_URL, VAR_NAME)

    out = []
    for m in payload.get("models", []):
        score = m.get("score")
        raw_name = m.get("name")
        display_name = m.get("modelName") or raw_name
        if score is None or not display_name:
            continue
        if _is_gray_release(raw_name, display_name):
            continue
        extra = {
            "games": m.get("games"),
            "winRate": m.get("winRate"),
            "provisional": m.get("provisional"),
        }
        effort = normalize_effort(m.get("effort"))
        if effort:
            extra["effort"] = effort
        out.append({
            "model": display_name,
            "vendor": m.get("vendor", ""),
            "score": float(score),
            "rank": m.get("rank"),
            "extra": extra,
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，上游文件格式可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
