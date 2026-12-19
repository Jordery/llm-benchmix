"""FrontierCode 2.0 抓取脚本 —— 直接读取 Cognition 官方自己的 JSON 数据。

官方接口 https://cognition.com/data/frontier-code-2.0/data.json 本身就是公开可访问的，
结构是给前端图表用的：{models, efforts, data: {model: {effort: {"main": {...}}}}}。
这里对每个模型取它所有测过的推理档位里 main 子集分数最高的那一档，
与 Cognition 官方榜单页「各推理档位最优」的口径一致。
"""
from scripts.common import fetch_json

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
        best_score = None
        best_effort = None
        for effort in efforts:
            main = data.get(model, {}).get(effort, {}).get("main")
            if not main:
                continue
            score = main.get("new_score")
            if score is None:
                continue
            score_pct = score * 100
            if best_score is None or score_pct > best_score:
                best_score = score_pct
                best_effort = effort
        if best_score is None:
            continue
        out.append({
            "model": model,
            "vendor": "",
            "score": round(best_score, 2),
            "rank": None,
            "extra": {
                "effort": best_effort,
                "harness": harness_map.get(model),
            },
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，官方数据结构可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
