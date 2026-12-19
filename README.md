# BenchMix · AI聚合榜

聚合各大 LLM Benchmark 榜单的个人站点：收集公开 / 第三方评测结果，支持**自定义权重**和**自定义收纳榜单**，用 GitHub Actions 每日自动刷新数据，纯静态站点部署在 GitHub Pages。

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

## 算分方式

各榜单原始量纲天差地别（0~100% 的准确率、1000+ 起步的 Elo、满分 18 的考核分、1~16 的排名……），直接做 `(x-min)/(max-min)*100` 的线性拉伸会被两个问题坑：一是榜尾随便混进一个极端低分模型，会把前排模型的分差"压扁"；二是只有十几个模型的小众榜和上百个的大榜放在一起比，锚点天然不公平。

所以默认用**稳健 Z-Score**（网页控制面板右上角可以切换回传统 Min-Max 对照）：

1. 每个榜单算出分数的中位数 `med` 和稳健标准差 `σ = 1.4826 × MAD`（MAD 为绝对中位差；如果 MAD 为 0 则退回普通标准差），把每个模型的原始分转成 `z = clamp((x - med) / σ, -3, 3)`。
2. 按用户设定的权重加权平均这些 `z`，同时加一个**贝叶斯收缩项**：分母额外加上「当前总权重 × 12.5%」，防止只考几个自己占优的榜单就能冲到第一——覆盖的榜单越少，分数越会被温和拉回中位线。
3. 最后映射回直观的 0~100 分展示：`DisplayScore = clamp(50 + 15 × 收缩后的z, 0, 100)`，50 分代表"全池中位水平"。

## 目录结构

```
llm-benchmix/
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

## 部署到 GitHub Pages

仓库创建后，去 `Settings → Pages`，Source 选择 **GitHub Actions** 即可（只需要点一次）。之后每次 push 到 `main`，`deploy-pages.yml` 都会自动把根目录发布为 Pages 站点。

## 新增 / 调整榜单

1. 在 `config/benchmarks.json` 里加一条，填好 `id`、`name`、`default_weight`、`scrape_url` 等字段。
2. 在 `scripts/fetchers/` 下新建一个同名模块，实现 `fetch() -> list[dict]`，返回 `[{"model": ..., "vendor": ..., "score": ...}, ...]`。
3. `scripts/run_all.py` 会自动按 `fetcher` 字段加载对应模块，不需要额外注册。
4. 跑一次 `python scripts/run_all.py` 确认没问题，提交。

网页端会自动在控制面板里出现这个新榜单的权重滑块和开关，不需要改前端代码。

## 致谢

感谢 [781316853/llm-benchmark](https://github.com/781316853/llm-benchmark) 提供的架构思路和部分数据。
