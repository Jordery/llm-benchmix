"""屎山代码测评抓取脚本 —— 直连赛事官方主站 shishan.hellomeng.com。

bilibili.com/toy/shishan 只是搬到 B 站的小组件版壳子（真实前端资源在 bilibilitoy 的
带版本哈希路径下，直接请求拿不到东西）；UP 主在视频简介里挂的官方赛事主站
https://shishan.hellomeng.com/ 才是真正的数据源，是普通的服务端渲染页面，
直接 requests.get() 解析 HTML 表格即可，不需要 Playwright / 浏览器。

⚠️ 该站的积分口径有点特殊，不是单纯的百分制准确率：
- 页面上有「小组赛 GROUP STANDINGS」（4 个小组各 4 个模型，含小组内 PTS·得分）
  和「TOP 8 STANDINGS」（淘汰赛阶段重新计分的总榜，PTS 0~12）两套表。
- 这里把两套表都解析出来，按模型名合并，取两边里数值更大的那个分数作为代表分
  （TOP 8 的 PTS 和小组赛 PTS 不是同一把尺子，这只是权宜的桥接方案，
  后续如果找到官方统一的"总分"字段，应该替换成那个）。
"""
from bs4 import BeautifulSoup

from scripts.common import fetch_text, to_float

PAGE_URL = "https://shishan.hellomeng.com/"


def _rows_with_trailing_number(table):
    """从一张表格里挑出"最后一个数字格"作为分数的 (模型名, 分数) 行。"""
    out = []
    for tr in table.find_all("tr"):
        cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
        if len(cells) < 3:
            continue
        score = None
        score_idx = None
        for i in range(len(cells) - 1, -1, -1):
            candidate = cells[i].split("·")[0].split(":")[0]
            num = to_float(candidate)
            if num is not None:
                score = num
                score_idx = i
                break
        if score is None or score_idx is None or score_idx < 1:
            continue
        name = cells[1] if len(cells) > 1 else cells[0]
        if not name or name.strip().upper() in {"MODEL", "PTS", "#"}:
            continue
        out.append((name, score))
    return out


def fetch() -> list[dict]:
    html = fetch_text(PAGE_URL)
    soup = BeautifulSoup(html, "lxml")

    scores: dict[str, float] = {}
    for table in soup.find_all("table"):
        for name, score in _rows_with_trailing_number(table):
            if name not in scores or score > scores[name]:
                scores[name] = score

    if not scores:
        raise RuntimeError("解析到 0 条记录，页面结构可能变了（或者不是预期的表格布局）")

    out = [{"model": name, "vendor": "", "score": score, "rank": None, "extra": {}}
           for name, score in scores.items()]
    out.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out
