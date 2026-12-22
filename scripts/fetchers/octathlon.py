"""AI 十项全能挑战赛（octathlon.wendystars.com）抓取脚本。"""
from scripts.common import fetch_json, normalize_effort, normalize_vendor_name

MODELS_URL = "https://octathlon.wendystars.com/decathlon/data/models.json"
SCORES_URL = "https://octathlon.wendystars.com/decathlon/data/scores.json"


def fetch() -> list[dict]:
    models_raw = fetch_json(MODELS_URL)
    scores_raw = fetch_json(SCORES_URL)

    # models.json 可能直接是列表，也可能包了一层 {"models": [...]}
    model_list = models_raw if isinstance(models_raw, list) else models_raw.get("models", [])
    info_by_id = {m["id"]: m for m in model_list if isinstance(m, dict) and "id" in m}

    scores = scores_raw.get("scores", {})
    out = []
    for model_id, s in scores.items():
        info = info_by_id.get(model_id, {})
        total = s.get("total")
        if total is None:
            continue
        extra = {
            "agent": info.get("agent"),
            "tested": info.get("tested"),
            "categories": s.get("categories"),
        }
        effort = normalize_effort(info.get("effort"))
        if effort:
            extra["effort"] = effort
        out.append({
            "model": info.get("name", model_id),
            "vendor": normalize_vendor_name(info.get("vendor")),
            "score": float(total),
            "rank": s.get("rank"),
            "extra": extra,
        })
    out.sort(key=lambda r: r["score"], reverse=True)
    return out
