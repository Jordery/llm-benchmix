"""屎山测评（bilibili）抓取脚本 —— 占位实现。

该页面是强 JS 渲染的 bilibili 小程序/活动页，暂未找到可直接抓取的公开数据接口
（也可能有反爬措施）。在找到真实数据源之前，这里改为读取人工维护的
config/shishan_bilibili.manual.json；如果这个文件不存在或为空，就返回空列表，
由 run_all.py 把这个榜单标记成「数据缺失」，不参与前端计分。

如果你找到了真实的数据接口，欢迎直接改写这个函数并提 PR。
"""
import json
import os

from scripts.common import DATA_DIR


def fetch() -> list[dict]:
    manual_path = os.path.join(DATA_DIR, "shishan_bilibili.manual.json")
    if not os.path.exists(manual_path):
        return []
    with open(manual_path, "r", encoding="utf-8") as f:
        manual = json.load(f)
    return manual.get("models", [])
