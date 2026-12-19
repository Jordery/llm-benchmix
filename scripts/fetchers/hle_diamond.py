"""HLE-Diamond 抓取脚本 —— 直接复用 781316853/llm-benchmark 仓库每日刷新的聚合数据。

该仓库自己已经做了一轮很完整的多源聚合与优先级合并（主源 benchlm.ai 的 HLE-Diamond
专属页 + datalearner 转录 + Artificial Analysis 独立复测补缺，约 120+ 个模型/配置）。

⚠️ 已知局限（讨论见 README「致谢」附近的 issue /  PR）：benchlm(CAIS 官方口径) 与
AA/DataLearner 补缺条目之间存在约 5~6 分的系统性口径差（harness、判分模型不同），
混合聚合后可能出现「未上官方榜但补缺口径宽松的模型」反超「官方榜模型」的情况。
如果后续切换为单一口径源（如直接只用 benchlm.ai 的官方镜像表），改这个文件即可。
"""
from scripts.common import fetch_js_object

RAW_URL = "https://raw.githubusercontent.com/781316853/llm-benchmark/main/data/hle_diamond.js"
VAR_NAME = "HLE_DIAMOND"


def fetch() -> list[dict]:
    payload = fetch_js_object(RAW_URL, VAR_NAME)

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
