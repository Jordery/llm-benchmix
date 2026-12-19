"""主入口：读取 config/benchmarks.json，依次调用每个榜单的 fetcher，写 data/<id>.json。

用法：
    python scripts/run_all.py            # 跑全部榜单
    python scripts/run_all.py octathlon  # 只跑某一个榜单（方便调试）
"""
from __future__ import annotations

import importlib
import json
import os
import sys
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.common import normalize_model_row, save_result  # noqa: E402

CONFIG_PATH = os.path.join(ROOT, "config", "benchmarks.json")


def load_config() -> list[dict]:
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def run_one(bench: dict) -> None:
    bench_id = bench["id"]
    fetcher_name = bench["fetcher"]
    module = importlib.import_module(f"scripts.fetchers.{fetcher_name}")
    try:
        models = module.fetch()
        if not models:
            save_result(bench_id, bench["name"], bench.get("official_url", ""), [],
                        status="empty")
            return
        models = [normalize_model_row(m) for m in models]
        save_result(bench_id, bench["name"], bench.get("official_url", ""), models,
                    status="ok")
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        save_result(bench_id, bench["name"], bench.get("official_url", ""), [],
                    status="error", error=str(exc))


def main() -> None:
    benchmarks = load_config()
    only = sys.argv[1] if len(sys.argv) > 1 else None
    if only:
        benchmarks = [b for b in benchmarks if b["id"] == only]
        if not benchmarks:
            print(f"未找到 id={only} 的榜单配置", file=sys.stderr)
            sys.exit(1)

    for bench in benchmarks:
        print(f"=== {bench['id']} ===")
        run_one(bench)

    # 汇总一份 index，前端用它知道现在有哪些榜单数据文件可以加载
    index = [{"id": b["id"]} for b in load_config()]
    with open(os.path.join(ROOT, "data", "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
