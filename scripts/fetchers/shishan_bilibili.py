"""屎山代码测评抓取脚本 —— 直连赛事官方主站 shishan.hellomeng.com。
bilibili.com/toy/shishan 只是搬到 B 站的小组件版壳子（真实前端资源在 bilibilitoy 的
带版本哈希路径下，直接请求拿不到东西）；UP 主在视频简介里挂的官方赛事主站
https://shishan.hellomeng.com/ 才是真正的数据源，是普通的服务端渲染页面，
直接 requests.get() 解析 HTML 表格即可，不需要 Playwright / 浏览器。

⚠️ 三个坑点：
1. 这个站的响应头没声明字符集，requests 默认猜成 ISO-8859-1，会把 UTF-8 的中文字节
   错误解码成乱码（这个坑已经在 scripts/common.py 的 http_get 里统一修了，不用在这个
   脚本里单独处理）。
2. 「模型」这一列的单元格是「短代码 + 模型名 + 晋级轮次标签（八强/四强/冠军...）」
   全挤在一个单元格里的，比如 "G62A GPT-6.2 Astra 八强 四强"，之前直接把整段塞进了
model 字段。这里先去掉开头的短代码 token（全大写字母数字、长度 2~6），再从结尾
   把已知的晋级轮次标签词摈掉，只留中间真正的模型名。
3. 这个站对 OpenAI/Anthropic 模型也是只用代号（不带 "GPT-"/"Claude" 前缀，跟
swesweep 一个毛病），这里按代号本身（跟具体厂商文本无关，代号本来就是一对一绑定
某个厂商的）直接补全成跟其他榜单一致的全称。
4. 该站的积分口径有点特殊，不是单纯的百分制准确率：
   - 页面上有「小组赛 GROUP STANDINGS」（4 个小组各 4 个模型，含小组内 PTS·得分）
     和「TOP 8 STANDINGS」（淘汰赛阶段重新计分的总榜，PTS 0~12）两套表。
   - 这里把两套表都解析出来，按模型名合并，取两边里数值更大的那个分数作为代表分
     （TOP 8 的 PTS 和小组赛 PTS 不是同一把尺子，这只是权宜的桥接方案，
     后续如果找到官方统一的"总分"字段，应该替换成那个）。
"""
import re

from bs4 import BeautifulSoup

from scripts.common import fetch_text, to_float

PAGE_URL = "https://shishan.hellomeng.com/"

_SHORT_CODE_RE = re.compile(r"^[A-Z0-9]{2,6}$")
_STAGE_BADGES = {"八强", "四强", "冠军", "亚军", "季军", "总决赛", "决赛", "半决赛", "小组赛"}

# 代号本身就唯一对应一个厂商，跟 swesweep.py 共用同一张表
_OPENAI_CODENAMES = {"astra", "terra", "sol", "luna", "mini"}
_ANTHROPIC_CODENAMES = {"opus", "sonnet", "fable", "mythos"}
_BARE_CODENAME_RE = re.compile(r"^([A-Za-z]+)\s+([0-9][0-9.]*)$")


def _canonicalize_bare_codename(name: str) -> str:
    m = _BARE_CODENAME_RE.match(name.strip())
    if not m:
        return name
    codename, version = m.group(1), m.group(2)
    low = codename.lower()
    if low in _OPENAI_CODENAMES:
        return f"GPT-{version} {codename}"
    if low in _ANTHROPIC_CODENAMES:
        return f"Claude {codename} {version}"
    return name


def _clean_model_name(raw: str) -> str:
    tokens = raw.split()
    if not tokens:
        return raw
    # 开头的短代码（比如 "G62A"、"FB52"）摈掉
    if _SHORT_CODE_RE.match(tokens[0]) and len(tokens) > 1:
        tokens = tokens[1:]
    # 结尾的晋级轮次标签词摈掉（可能有多个，从后往前摈）
    while tokens and tokens[-1] in _STAGE_BADGES:
        tokens.pop()
    cleaned = " ".join(tokens).strip()
    cleaned = cleaned or raw
    return _canonicalize_bare_codename(cleaned)


def _rows_with_trailing_number(table):
    """从一张表格里挑出“最后一个数字格”作为分数的 (模型名, 分数) 行。"""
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
        out.append((_clean_model_name(name), score))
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
