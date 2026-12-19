"""Terminal-Bench-Science 0.1 抓取脚本 —— 直连 Artificial Analysis 公开 JSON API。
单一口径：只用 AA 自己这一套复测结果。

AA 评测页首屏 RSC 数据流只内嵌约 31 条默认勾选模型；客户端随后请求免鉴权接口
https://artificialanalysis.ai/api/evaluations/terminal-bench-science/models 拉取全部
已评测模型及全部推理档位。这里直接调用该接口，分数按整表尺度从 0~1 转百分制，
推理档位写入 extra.effort，模型名去掉括号后缀。
"""
from scripts.common import fetch_aa_evaluation_models, parse_aa_evaluation_rows

EVAL_SLUG = "terminal-bench-science"
EVAL_URL = f"https://artificialanalysis.ai/evaluations/{EVAL_SLUG}"
BENCH_KEY = "terminal_bench_science"


def fetch() -> list[dict]:
    models_raw = fetch_aa_evaluation_models(EVAL_SLUG)
    return parse_aa_evaluation_rows(models_raw, BENCH_KEY)
