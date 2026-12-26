"""致知（llm2014 智力长期追踪）抓取脚本 —— 保留 Agentic 与推理双路真实成绩。

- 「Agentic」：读 docs/data/code_v3/ 最新月 JSON（若缺失则回退 CSV），字母档位量化 + 两向加性难度校正
  （min_observed = 3，防止"跳过难任务"刷分），映射到 Perfect=100 的百分制。
- 「推理」：读 docs/data/logic/ 最新月 CSV 的「中位分数」列（0~100 分制），过滤 low 档位。
- 严格按 (canonical_model, effort) 独立保留两张表的真实推理档位，绝不跨档位混拼
  （如 Opus 5.5 / GPT-6 Astra 在 Agentic 测 max、在推理测 xhigh，会分别独立输出）。
- 只要某 (model, effort) 至少测了一张子表即输出；extra 中分别保存 agentic 与 logic 原分
  （缺项为 null），由前端实测权重重分配（按已测榜稳定度分摊）+ 同模型跨档校准引擎按 60% Agentic + 40% 推理独立校准。
"""
from __future__ import annotations

import csv
import io
import json
import re
from datetime import datetime, timezone

from scripts.common import (
    _alias_lookup_key,
    canonicalize_model_name,
    extract_effort_from_name,
    http_get,
    load_alias_map,
    normalize_vendor_effort,
    to_float,
)

LOGIC_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/logic/"
AGENTIC_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/code_v3/"

AGENTIC_WEIGHT = 0.60
LOGIC_WEIGHT = 0.40

GRADE_SCORE = {
    "Perfect": 4.5,
    "A+": 4.25,
    "Pass": 4.2,
    "A": 4.0,
    "B+": 3.5,
    "B": 3.0,
    "C+": 2.5,
    "C": 2.0,
    "D+": 1.5,
    "D": 1.0,
    "Timeout": 0.0,
    "Failed": 0.0,
}
_GRADE_SCORE_LOWER = {k.lower(): v for k, v in GRADE_SCORE.items()}
_MISSING_PREFIX_RE = re.compile(r"^(?:skip|pending)(?:\b|\s|\(|$)", re.IGNORECASE)
_ZERO_PREFIX_RE = re.compile(r"^(?:failed|timeout)(?:\b|\s|\(|$)", re.IGNORECASE)
_AGENTIC_META_COLUMNS = {"model", "scaffold", "think", "unprompted"}


def _canonical_model_and_effort(raw_name: str, aliases: dict[str, str] | None = None) -> tuple[str, str | None, tuple[str, str]]:
    base, effort = extract_effort_from_name(raw_name)
    canonical = canonicalize_model_name(base)
    alias_map = aliases if aliases is not None else load_alias_map()
    lookup = _alias_lookup_key(canonical)
    canonical = alias_map.get(lookup, canonical)
    effort = normalize_vendor_effort(canonical, effort)
    key = (_alias_lookup_key(canonical), effort or "")
    return canonical, effort, key


def _try_month(base_url: str, year: int, month: int, ext: str = "csv") -> str | None:
    url = f"{base_url}{year:04d}-{month:02d}.{ext}"
    try:
        return http_get(url).text
    except Exception:  # noqa: BLE001
        return None


def _fetch_latest_file(base_url: str, exts: tuple[str, ...] = ("csv",)) -> tuple[str, str]:
    now = datetime.now(timezone.utc)
    year, month = now.year, now.month
    for _ in range(6):
        for ext in exts:
            text = _try_month(base_url, year, month, ext=ext)
            if text:
                return ext, text
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    exts_label = " / ".join(f".{ext}" for ext in exts)
    raise RuntimeError(f"没能在最近 6 个月内找到 {base_url} 下的 {exts_label} 文件")


def _fetch_latest_csv(base_url: str) -> str:
    _, text = _fetch_latest_file(base_url, ("csv",))
    return text


def _parse_agentic_cell(raw: str | None) -> float | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or _MISSING_PREFIX_RE.match(s):
        return None
    if _ZERO_PREFIX_RE.match(s):
        return 0.0
    before_paren = s.split("(", 1)[0].strip()
    if not before_paren or _MISSING_PREFIX_RE.match(before_paren):
        return None
    if _ZERO_PREFIX_RE.match(before_paren):
        return 0.0
    token = before_paren.split("/")[-1].strip()
    if _MISSING_PREFIX_RE.match(token):
        return None
    if _ZERO_PREFIX_RE.match(token):
        return 0.0
    return _GRADE_SCORE_LOWER.get(token.lower())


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


def parse_logic_csv(text: str, aliases: dict[str, str] | None = None) -> dict[tuple[str, str], dict]:
    alias_map = aliases if aliases is not None else load_alias_map()
    reader = csv.DictReader(io.StringIO(text))
    out: dict[tuple[str, str], dict] = {}
    for row in reader:
        model = (row.get("模型") or "").strip()
        median = row.get("中位分数")
        if not model or median in (None, "", "-"):
            continue
        low_model = model.lower()
        if "(low)" in low_model or "低思考" in model or "w/ refuse" in low_model:
            continue
        score = to_float(median)
        if score is None:
            continue
        canonical, effort, key = _canonical_model_and_effort(model, alias_map)
        if effort == "low":
            continue
        if key not in out or score > out[key]["score"]:
            out[key] = {
                "model": canonical,
                "effort": effort,
                "score": score,
            }
    return out


def _parse_agentic_json_cell(cell) -> float | None:
    if isinstance(cell, dict):
        return _parse_agentic_cell(cell.get("grade"))
    return _parse_agentic_cell(cell)


def _score_agentic_matrix(
    models: list[str],
    matrix: list[list[float | None]],
    total_tasks: int,
    aliases: dict[str, str] | None = None,
    min_observed: int = 3,
) -> dict[tuple[str, str], dict]:
    alias_map = aliases if aliases is not None else load_alias_map()
    raw_scores = _two_way_additive(matrix, min_observed=min_observed)

    out: dict[tuple[str, str], dict] = {}
    for name, vals, sc in zip(models, matrix, raw_scores):
        if sc is None:
            continue
        pct = sc * (100.0 / 4.5)
        observed = sum(1 for v in vals if v is not None)
        canonical, effort, key = _canonical_model_and_effort(name, alias_map)
        if key not in out or pct > out[key]["score"]:
            out[key] = {
                "model": canonical,
                "effort": effort,
                "score": pct,
                "observed": observed,
                "total_tasks": total_tasks,
            }
    return out


def parse_agentic_json(
    payload: dict | str | bytes | bytearray,
    aliases: dict[str, str] | None = None,
    min_observed: int = 3,
) -> dict[tuple[str, str], dict]:
    data = json.loads(payload) if isinstance(payload, (str, bytes, bytearray)) else payload
    if not data:
        return {}
    if not isinstance(data, dict):
        raise ValueError(f"Agentic JSON payload must be a dict, got {type(data).__name__}")
    columns = data.get("columns")
    rows = data.get("rows")
    if not isinstance(columns, dict) or not isinstance(rows, list) or not rows:
        return {}
    task_cols = [k for k in columns if str(k).lower() not in _AGENTIC_META_COLUMNS]
    if not task_cols:
        return {}

    models = []
    matrix = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        cells = row.get("cells")
        if not isinstance(cells, dict):
            continue
        model = str(cells.get("model") or "").strip()
        if not model:
            continue
        models.append(model)
        matrix.append([_parse_agentic_json_cell(cells.get(col)) for col in task_cols])

    return _score_agentic_matrix(
        models,
        matrix,
        total_tasks=len(task_cols),
        aliases=aliases,
        min_observed=min_observed,
    )


def parse_agentic_csv(text: str, aliases: dict[str, str] | None = None, min_observed: int = 3) -> dict[tuple[str, str], dict]:
    reader = csv.reader(io.StringIO(text))
    rows = [r for r in reader if r]
    if len(rows) < 2:
        return {}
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
        models.append(row[0].strip())
        matrix.append([_parse_agentic_cell(row[i]) if i < len(row) else None for i in task_cols])

    return _score_agentic_matrix(
        models,
        matrix,
        total_tasks=len(task_cols),
        aliases=aliases,
        min_observed=min_observed,
    )


def _fetch_logic_scores() -> dict[tuple[str, str], dict]:
    return parse_logic_csv(_fetch_latest_csv(LOGIC_BASE))


def _fetch_agentic_scores() -> dict[tuple[str, str], dict]:
    ext, text = _fetch_latest_file(AGENTIC_BASE, ("json", "csv"))
    if ext == "json":
        return parse_agentic_json(text)
    return parse_agentic_csv(text)


def merge_subchannel_rows(
    logic: dict[tuple[str, str], dict],
    agentic: dict[tuple[str, str], dict],
) -> list[dict]:
    all_keys = set(logic) | set(agentic)
    out = []
    for key in all_keys:
        l_entry = logic.get(key)
        a_entry = agentic.get(key)
        model_name = (a_entry or l_entry)["model"]
        effort = (a_entry or l_entry)["effort"]

        a_score = a_entry["score"] if a_entry else None
        l_score = l_entry["score"] if l_entry else None

        if a_score is not None and l_score is not None:
            display_score = AGENTIC_WEIGHT * a_score + LOGIC_WEIGHT * l_score
        elif a_score is not None:
            display_score = a_score
        else:
            display_score = l_score

        extra = {
            "agentic": round(a_score, 2) if a_score is not None else None,
            "logic": round(l_score, 2) if l_score is not None else None,
            "observed": a_entry["observed"] if a_entry else None,
            "total_tasks": a_entry["total_tasks"] if a_entry else None,
            "effort": effort,
        }
        out.append({
            "model": model_name,
            "vendor": "",
            "score": round(display_score, 2),
            "rank": None,
            "extra": extra,
        })

    if not out:
        raise RuntimeError("解析到 0 条记录：致知推理表和 Agentic 表均未解析出有效模型成绩")

    out.sort(key=lambda r: (-r["score"], r["model"].lower(), r["extra"].get("effort") or ""))
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out


def fetch() -> list[dict]:
    logic = _fetch_logic_scores()
    agentic = _fetch_agentic_scores()
    return merge_subchannel_rows(logic, agentic)
