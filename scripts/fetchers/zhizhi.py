"""致知（llm2014 智力长期追踪）抓取脚本 —— 纯 Agentic（code_v3 最新月度榜单）。

- 仅读取 `docs/data/code_v3/` 下最新月度 CSV（不再与 `docs/data/logic/` 求交集，也不再做 50/50 合成）。
- 评分方式：字母档位量化（Perfect=4.5 ... D=1.0，Timeout/Failed=0.0，Skip/Pending 记为缺失）
  + 两向加性难度校正（y ≈ μ + α_i + β_j，min_observed=3，防止跳过难任务刷分），按 100 / 4.5
  映射到 Perfect=100 的百分制。
- 保留 `code_v3` 原始推理档位（extra.effort），并交由 BenchMix 规范化与别名表对齐。
"""
import csv
import io
import re
from datetime import datetime, timezone

from scripts.common import canonicalize_model_name, extract_effort_from_name, http_get

AGENTIC_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/code_v3/"

GRADE_SCORE = {
    "Perfect": 4.5, "A+": 4.25, "Pass": 4.2, "A": 4.0,
    "B+": 3.5, "B": 3.0, "C+": 2.5, "C": 2.0, "D+": 1.5, "D": 1.0,
    "Timeout": 0.0, "Failed": 0.0,
}
MISSING_TOKENS = {"Skip", "Pending", ""}
_MISSING_TOKENS_LOWER = {tok.lower() for tok in MISSING_TOKENS}
_ZERO_SCORE_PREFIX_RE = re.compile(r"^(?:failed|timeout)(?:[\s(/]|$)", re.IGNORECASE)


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


def _parse_agentic_cell(raw: str):
    if raw is None:
        return None
    s = raw.strip()
    if s.lower() in _MISSING_TOKENS_LOWER:
        return None
    if _ZERO_SCORE_PREFIX_RE.match(s):
        return 0.0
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


def _parse_agentic_csv(text: str) -> list[dict]:
    reader = csv.reader(io.StringIO(text))
    rows = [r for r in reader if r]
    if not rows:
        return []
    header = rows[0]
    try:
        scaffold_idx = header.index("Scaffold")
    except ValueError:
        scaffold_idx = len(header) - 2
    task_cols = list(range(1, scaffold_idx))

    models = []
    matrix = []
    for row in rows[1:]:
        if not row or not row[0].strip():
            continue
        models.append(row[0])
        matrix.append([_parse_agentic_cell(row[i]) if i < len(row) else None for i in task_cols])

    raw_scores = _two_way_additive(matrix, min_observed=3)

    deduped = {}
    for name, mrow, sc in zip(models, matrix, raw_scores):
        if sc is None:
            continue
        pct = round(sc * (100 / 4.5), 2)
        obs = sum(1 for v in mrow if v is not None)
        base, effort = extract_effort_from_name(name)
        key = (canonicalize_model_name(base).lower(), effort or "")
        if key not in deduped or pct > deduped[key]["score"]:
            extra = {
                "agentic": pct,
                "observed": obs,
            }
            if effort:
                extra["effort"] = effort
            deduped[key] = {
                "model": base,
                "vendor": "",
                "score": pct,
                "rank": None,
                "extra": extra,
            }
    out = list(deduped.values())
    out.sort(key=lambda r: (-r["score"], r["model"].lower(), r["extra"].get("effort") or ""))
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out


def fetch() -> list[dict]:
    text = _fetch_latest_csv(AGENTIC_BASE)
    out = _parse_agentic_csv(text)
    if not out:
        raise RuntimeError("解析到 0 条记录：Agentic (code_v3) 表中没有满足最少观测任务数要求的模型")
    return out
