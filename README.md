# BenchMix · AI聚合榜

聚合各大 LLM Benchmark 榜单的个人站点：收集公开 / 第三方评测结果，支持**自定义权重**和**自定义收纳榜单**，用 GitHub Actions 每日自动刷新数据，纯静态站点部署在 GitHub Pages。

灵感来自 [781316853/llm-benchmark](https://github.com/781316853/llm-benchmark)，架构更轻量、更易自行维护和扩展。

## 在线访问

部署到 GitHub Pages 后（见下方「部署」），地址形如：

```
https://<your-username>.github.io/llm-benchmix/
```

## 功能

- **多榜单聚合**：当前收纳 10 个榜单（见 `config/benchmarks.json`），覆盖编码 Agent、通用 Agent、科学推理、前端盲评等方向。
- **自定义权重**：网页上每个榜单都有一个滑块，可以实时调整权重，综合分数立即重算。
- **自定义收纳**：每个榜单都有开关，可以临时剔除某个榜单不计入综合分。
- **分享链接**：当前的权重/开关组合会编码进 URL hash，复制链接发给别人能还原同样的视图。
- **每日自动刷新**：`.github/workflows/refresh-data.yml` 每天跑一次抓取脚本，把最新数据提交回仓库。

## 目录结构

```
benchmix/
├── config/benchmarks.json      榜单注册表：每个榜单的名称、来源、抓取方式、默认权重
├── data/<id>.json              每个榜单的抓取结果（脚本自动生成/刷新）
├── scripts/
│   ├── common.py                共享的抓取工具函数
│   ├── run_all.py               主入口：读取 config，依次调用各 fetcher，写 data/*.json
│   └── fetchers/<id>.py         每个榜单一个抓取脚本
├── index.html / assets/         前端静态页面（纯 HTML + 原生 JS，无需构建）
└── .github/workflows/
    ├── refresh-data.yml         每日定时抓取并提交数据
    └── deploy-pages.yml         推送到 main 后自动发布 GitHub Pages
```

## 本地跑一次抓取

```bash
pip install -r requirements.txt
python scripts/run_all.py
```

会把结果写到 `data/<id>.json`，每个文件的结构大致是：

```json
{
  "id": "octathlon",
  "name": "AI十项全能挑战赛",
  "fetched_at": "2026-12-19T12:00:00Z",
  "status": "ok",
  "source_url": "https://octathlon.wendystars.com/decathlon/leaderboard/",
  "models": [
    {"model": "Claude Opus 5.5", "vendor": "Anthropic", "score": 63.5, "rank": 1}
  ]
}
```

`status` 为 `"error"` 时说明该次抓取失败（通常是源站改版），网页会照常显示其余榜单的数据，并在该榜单上标出「数据获取失败，沿用上次结果」。

## 部署到 GitHub Pages

仓库创建后，去 `Settings → Pages`，Source 选择 **GitHub Actions** 即可（只需要点一次）。之后每次 push 到 `main`，`deploy-pages.yml` 都会自动把根目录发布为 Pages 站点。

## 新增 / 调整榜单

1. 在 `config/benchmarks.json` 里加一条，填好 `id`、`name`、`default_weight`、`scrape_url` 等字段。
2. 在 `scripts/fetchers/` 下新建一个同名模块，实现 `fetch() -> list[dict]`，返回 `[{"model": ..., "vendor": ..., "score": ...}, ...]`。
3. 在 `scripts/run_all.py` 里会自动按 `fetcher` 字段加载对应模块，不需要额外注册。
4. 跑一次 `python scripts/run_all.py` 确认没问题，提交。

网页端会自动在控制面板里出现这个新榜单的权重滑块和开关，不需要改前端代码。

## 已知局限

- **屎山测评**（bilibili）目前没能找到可直接抓取的公开数据接口（强 JS 渲染、疑似有反爬），`scripts/fetchers/shishan_bilibili.py` 当前是占位实现：会尝试读取人工维护的 `data/shishan_bilibili.manual.json`（需要你手动整理该榜单的截图/数据填进去），找不到就把这个榜单标记为「数据缺失」，不参与计分。欢迎 PR 补上真实抓取逻辑。
- **跨榜单模型名归一化**是个长期活儿：不同榜单对同一模型的命名差异很大（如 "Claude Opus 5.5" vs "claude-opus-5.5|max"）。当前只做了基础的大小写/空格/标点归一化，复杂的别名映射见 `config/model_aliases.json`，可以持续补充。
- 各榜单原始量纲差异很大（Elo、百分比、0-1 分数等），网页端用 **min-max 归一化**到 0-100 再加权，所以"综合分"是相对值，不是绝对可比的分数。
