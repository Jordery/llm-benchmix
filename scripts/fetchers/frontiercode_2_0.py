"""FrontierCode 2.0 抓取脚本 —— 直接读取 Cognition 官方自己的 JSON 数据。

官方接口 https://cognition.com/data/frontier-code-2.0/data.json 的结构是
{models, efforts, data: {model: {effort: {"main": {...}}}}}。
这里保留每个模型测过的全部推理档位，写入 extra.effort，供前端按档位展开。
主榜展示仍由前端取该模型各档位中的最高分。
"""
from scripts.common import fetch_json, normalize_effort

DATA_URL = "https://cognition.com/data/frontier-code-2.0/data.json"


def fetch() -> list[dict]:
    payload = fetch_json(DATA_URL)
    models = payload.get("models", [])
    efforts_map = payload.get("efforts", {})
    data = payload.get("data", {})
    harness_map = payload.get("harness", {})

    out = []
    for model in models:
        efforts = efforts_map.get(model, [])
        for effort in efforts:
            main = data.get(model, {}).get(effort, {}).get("main")
            if not main:
                continue
            score = main.get("new_score")
            if score is None:
                continue
            score_pct = float(score) * 100
            extra = {"harness": harness_map.get(model)}
            norm_effort = normalize_effort(effort)
            if norm_effort:
                extra["effort"] = norm_effort
            out.append({
                "model": model,
                "vendor": "",
                "score": round(score_pct, 2),
                "rank": None,
                "extra": extra,
            })
    if not out:
        raise RuntimeError("解析到 0 条记录，官方数据结构可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
