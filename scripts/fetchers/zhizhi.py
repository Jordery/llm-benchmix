"""致知（llm2014 智力长期追踪）抓取脚本 —— 内部按「推理 50% + Agentic 50%」合成单一综合分。

与 HLE-Diamond 的「知识 50% + 推理 50%」同样的设计：不在 BenchMix 首页拆成两个榜单，
而是在这一个脚本内部把两张表合成好，直接产出一列综合分。

- 「推理」：读 docs/data/logic/ 最新月 CSV 的「中位分数」列（0~100 分制），过滤 (low) 档位。
- 「Agentic」：读 docs/data/code_v3/ 最新月 CSV，字母档位量化 + 两向加性难度校正
  （防止"跳过难任务"刷分），映射到 Perfect=100 的百分制。
- 两张表的模型命名可能带不同推理档位后缀（如 "GPT-6 Astra (xhigh)" vs "(max)"），
  这里按「去掉括号后缀」的基础模型名做匹配。
- 综合分 = 0.5 × 推理分 + 0.5 × Agentic分，**只对两边都有成绩的模型计算**（只测了一边的
  模型暂不计入这个榜单，避免单边估算引入偏差；后续如果需要覆盖单边模型可以再加估算逻辑）。
"""
import csv
import io
import re
from datetime import datetime, timezone

from scripts.common import extract_effort_from_name, http_get, to_float

LOGIC_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/logic/"
AGENTIC_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/code_v3/"

GRADE_SCORE = {
    "Perfect": 4.5, "A+": 4.25, "Pass": 4.2, "A": 4.0,
    "B+": 3.5, "B": 3.0, "C+": 2.5, "C": 2.0, "D+": 1.5, "D": 1.0,
    "Timeout": 0.0, "Failed": 0.0,
}
MISSING_TOKENS = {"Skip", "Pending", ""}

_PAREN_RE = re.compile(r"\(.*?\)")


def _base_name(name: str) -> str:
    return _PAREN_RE.sub("", name).strip().lower()


def _try_month(base_url: str, year: int, month: int):
    url = f"{base_url}{year:04d}-{month:02d}.csv"
    try:
        return http_get(url).text
    except Exception:  # noqa: BLE001
        return None


def _fetch_latest_csv(base_url: str) -> str:
    now = datetime.now(timezone.utc)
    year, month = now.year, now.month
    for _ in range(6):
        text = _try_month(base_url, year, month)
        if text:
            return text
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    raise RuntimeError(f"没能在最近 6 个月内找到 {base_url} 下的 CSV 文件")


def _fetch_logic_scores() -> dict:
    text = _fetch_latest_csv(LOGIC_BASE)
    reader = csv.DictReader(io.StringIO(text))
    out = {}
    for row in reader:
        model = row.get("模型")
        median = row.get("中位分数")
        if not model or median in (None, "", "-"):
            continue
        if "(low)" in model or "低思考" in model or "w/ refuse" in model:
            continue
        score = to_float(median)
        if score is None:
            continue
        key = _base_name(model)
        if key not in out or score > out[key][1]:
            out[key] = (model, score)
    return out


def _parse_agentic_cell(raw: str):
    if raw is None:
        return None
    s = raw.strip()
    if s in MISSING_TOKENS:
        return None
    token = s.split("/")[-1].split("(")[0].strip()
    return GRADE_SCORE.get(token)


def _two_way_additive(matrix, min_observed: int = 3, iters: int = 80):
    n_models = len(matrix)
    n_tasks = len(matrix[0]) if matrix else 0
    valid_idx = [i for i in range(n_models) if sum(1 for v in matrix[i] if v is not None) >= min_observed]
    if not valid_idx or not n_tasks:
        return [None] * n_models

    all_vals = [v for i in valid_idx for v in matrix[i] if v is not None]
    mu = sum(all_vals) / len(all_vals)
    alpha = {i: 0.0 for i in valid_idx}
    beta = [0.0] * n_tasks

    for _ in range(iters):
        for j in range(n_tasks):
            s, c = 0.0, 0
            for i in valid_idx:
                v = matrix[i][j]
                if v is not None:
                    s += v - mu - alpha[i]
                    c += 1
            beta[j] = s / c if c else 0.0
        beta_mean = sum(beta) / n_tasks
        beta = [b - beta_mean for b in beta]

        for i in valid_idx:
            s, c = 0.0, 0
            for j in range(n_tasks):
                v = matrix[i][j]
                if v is not None:
                    s += v - mu - beta[j]
                    c += 1
            alpha[i] = s / c if c else 0.0
        alpha_mean = sum(alpha.values()) / len(valid_idx)
        for i in valid_idx:
            alpha[i] -= alpha_mean

    result = [None] * n_models
    for i in valid_idx:
        result[i] = mu + alpha[i]
    return result


def _fetch_agentic_scores() -> dict:
    text = _fetch_latest_csv(AGENTIC_BASE)
    reader = csv.reader(io.StringIO(text))
    rows = [r for r in reader if r]
    header = rows[0]
    try:
        scaffold_idx = header.index("Scaffold")
    except ValueError:
        scaffold_idx = len(header) - 2
    task_cols = list(range(1, scaffold_idx))

    models = []
    matrix = []
    for row in rows[1:]:
        if not row or not row[0]:
            continue
        models.append(row[0])
        matrix.append([_parse_agentic_cell(row[i]) if i < len(row) else None for i in task_cols])

    raw_scores = _two_way_additive(matrix, min_observed=3)

    out = {}
    for name, sc in zip(models, raw_scores):
        if sc is None:
            continue
        pct = sc * (100 / 4.5)
        key = _base_name(name)
        if key not in out or pct > out[key][1]:
            out[key] = (name, pct)
    return out


def fetch() -> list[dict]:
    logic = _fetch_logic_scores()
    agentic = _fetch_agentic_scores()

    common_keys = set(logic) & set(agentic)
    out = []
    for key in common_keys:
        logic_name, logic_score = logic[key]
        agentic_name, agentic_score = agentic[key]
        composite = 0.5 * logic_score + 0.5 * agentic_score
        base, effort = extract_effort_from_name(logic_name)
        extra = {
            "reasoning": round(logic_score, 2),
            "agentic": round(agentic_score, 2),
        }
        if effort:
            extra["effort"] = effort
        out.append({
            "model": base,
            "vendor": "",
            "score": round(composite, 2),
            "rank": None,
            "extra": extra,
        })
    if not out:
        raise RuntimeError("解析到 0 条记录：推理表和 Agentic 表之间没有匹配上任何同名模型，"
                            "可能是两表的命名差异超出了简单去括号匹配的范围")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
