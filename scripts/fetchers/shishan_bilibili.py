"""屎山代码测评 抓取脚本 —— 直连赛事官方独立站点 shishan.hellomeng.com。

之前以为只能在 bilibili.com/toy/shishan 这个强 JS 渲染的小程序壳里拿数据，
实际上赛事有自己的独立官网，首页本身就是服务端渲染好的小组赛积分表（4 个小组，
每组 4 个模型，循环赛制，没有工具/浏览器依赖，直接 requests.get() 解析正文即可）。

口径说明：这是"打擂台"赛制，不是传统意义上的绝对分数基准 —— 每个模型的
「积分」是循环赛战绩换算的 3/1/0 分制（胜/平/负），「点数」是比赛净得分，
数值范围很小、同分并列很常见。这里用「点数」作为参与 BenchMix 加权的 score
（区分度比积分本身更高），把积分、战绩都存进 extra 供前端展示参考。
"""
import re

from scripts.common import fetch_text

PAGE_URL = "https://shishan.hellomeng.com/"

_ROW_RE = re.compile(
    r"^\s*(\d+)\s*\|\s*(\S+)\s+(.+?)\s*\|\s*(\d+)-(\d+)-(\d+)\s*\|\s*(\d+)\s*\u00b7\s*(\d+)",
    re.MULTILINE,
)
_BADGE_RE = re.compile(r"(\u51a0\u519b|\u516b\u5f3a|\u56db\u5f3a)\s*$")


def fetch() -> list[dict]:
    text = fetch_text(PAGE_URL)

    out = []
    for m in _ROW_RE.finditer(text):
        _group_rank, code, name, w, d, l, pts, tiebreak = m.groups()
        name = _BADGE_RE.sub("", name).strip()
        if not name:
            continue
        out.append({
            "model": name,
            "vendor": "",
            "score": float(tiebreak),
            "rank": None,
            "extra": {
                "code": code,
                "points": int(pts),
                "record_w_d_l": f"{w}-{d}-{l}",
            },
        })
    if not out:
        raise RuntimeError("解析到 0 条记录，官网页面结构可能变了")

    dedup: dict[str, dict] = {}
    for row in out:
        key = row["model"]
        if key not in dedup or row["score"] > dedup[key]["score"]:
            dedup[key] = row
    out = list(dedup.values())

    out.sort(key=lambda r: (r["extra"]["points"], r["score"]), reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
