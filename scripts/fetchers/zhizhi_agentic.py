"""致知·Agentic 抓取脚本 —— 读取 llm2014/llm_benchmark 仓库 docs/data/code_v3/ 最新月份 CSV，
做档位量化 + 两向加性难度校正。

该表每一格是字母档位（含 Pass / Skip / Pending / Timeout / Failed 等特殊状态），不是分数，
不同任务的扣分刻度也不统一，只有字母档位是作者跨任务校准过的唯一标尺：
  Perfect=4.5  A+=4.25  Pass=4.2  A=4.0  B+=3.5  B=3.0  C+=2.5  C=2.0  D+=1.5  D=1.0
  Timeout/Failed=0.0（必须记作 0，不能当缺失）
  Skip/Pending=缺失（不计分，不惩罚，交给下面的难度校正模型处理）

直接对"已测项目"求平均会被"只跳着挑简单任务考"的模型钻空子（例如跳过最难的任务反而
排名靠前）。这里用两向加性模型（Model ability + Task difficulty，类似最简单的双向 ANOVA /
Item-Response 近似）做交替迭代校正，让分数不再因为"跳过了哪几个任务"而失真。

最后把 0~4.5 的档位分，按 Perfect=100 的比例映射成百分制，方便和其它榜单一起用同一套
归一化逻辑。

⚠️ 目前只用最新一个月的数据（单月模型数有限）；781316853/llm-benchmark 的做法是合并近
6 个月数据再跑校正，覆盖面更全，后续可以把这个脚本升级成同样的多月合并逻辑。
"""
import csv
import io
from datetime import datetime, timezone

from scripts.common import http_get

RAW_BASE = "https://raw.githubusercontent.com/llm2014/llm_benchmark/main/docs/data/code_v3/"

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
MISSING_TOKENS = {"Skip", "Pending", ""}


def _parse_cell(raw: str):
    if raw is None:
        return None
    s = raw.strip()
    if s in MISSING_TOKENS:
        return None
    token = s.split("/")[-1]
    token = token.split("(")[0].strip()
    return GRADE_SCORE.get(token)


def _try_month(year: int, month: int):
    url = f"{RAW_BASE}{year:04d}-{month:02d}.csv"
    try:
        return url, http_get(url).text
    except Exception:  # noqa: BLE001
        return None, None


def _fetch_latest_csv():
    now = datetime.now(timezone.utc)
    year, month = now.year, now.month
    for _ in range(6):
        url, text = _try_month(year, month)
        if text:
            return url, text
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    raise RuntimeError("没能在最近 6 个月内找到 code_v3 目录的 CSV 文件")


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


def fetch() -> list[dict]:
    _, text = _fetch_latest_csv()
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
        matrix.append([_parse_cell(row[i]) if i < len(row) else None for i in task_cols])

    scores = _two_way_additive(matrix, min_observed=3)

    out = []
    for name, sc in zip(models, scores):
        if sc is None:
            continue
        out.append({
            "model": name,
            "vendor": "",
            "score": round(sc * (100 / 4.5), 2),
            "rank": None,
            "extra": {},
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，code_v3 CSV 的表头/格子格式可能变了")
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
