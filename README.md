# BenchMix · AI聚合榜

聚合各大 LLM Benchmark 榜单的个人站点：收集公开 / 第三方评测结果，支持**自定义权重**和**自定义收纳榜单**，用 GitHub Actions 每日自动刷新数据，纯静态站点部署在 GitHub Pages。

## 在线访问

部署到 GitHub Pages 后（见下方「部署」），地址形如：

```
https://<your-username>.github.io/llm-benchmix/
```

## 功能

- **多榜单聚合**：当前收纳 10 个榜单（见 `config/benchmarks.json`），覆盖编码 Agent、硬核推理 / 科学、综合实践和人类盲评。
- **自定义权重**：网页上每个榜单都有一个滑块，可以实时调整权重，综合分数立即重算。
- **权重预设**：均衡全能 / 纯编程 Agent / 硬核推理 / 社区口碑 / 等权十项，一键切换。
- **缺考惩罚开关**：可关闭贝叶斯收缩，只按已参赛榜单加权。
- **最低覆盖过滤**：默认要求至少覆盖 5 个榜单（同时作用于档位和模型），可用滑块调整；当启用的榜单数少于阈值时自动按当前启用榜单数封顶。
- **自定义收纳**：每个榜单都有开关，可以临时剔除某个榜单不计入综合分。
- **按档位独立计分与展开**：严格按 `(模型, 推理档位)` 独立计分，绝不跨档位混分；未标注档位的成绩仅归入「未标注」。主行直接展示该模型得分最高的达标档位（及其档位徽标、综合分、各榜分、覆盖数）；仅当同一模型有至少 2 个达标档位时显示展开箭头，展开后按综合分降序展示全部达标档位子行，首行与主行完全一致。
- **分享链接**：当前的权重/开关/过滤组合会编码进 URL hash，复制链接发给别人能还原同样的视图。
- **每日自动刷新**：`.github/workflows/refresh-data.yml` 每天跑一次抓取脚本，把最新数据提交回仓库。

## 当前 10 个榜单

| 分组 | 榜单 | 说明 |
| --- | --- | --- |
| 工程 / Code Agent | Terminal-Bench 4.1 | Harbor 官方接口，百分制准确率 |
| 工程 / Code Agent | FrontierCode 2.0 | Cognition 官方 JSON，保留全部推理档位 |
| 工程 / Code Agent | SWE-sweep | 官方榜单页 |
| 工程 / Code Agent | ModelDial Coding | 官方内嵌 JSON，保留全部推理档位 |
| 硬核推理 / 科学 | HLE-Diamond | Artificial Analysis 复测 |
| 硬核推理 / 科学 | Terminal-Bench-Science 0.1 | Artificial Analysis 复测 |
| 硬核推理 / 科学 | 致知｜llm2014 | 推理 50% + Agentic 50% 合成 |
| 综合实践 | AI十项全能挑战赛 | 官方公开 JSON |
| 人类盲评 | Agent Arena Index | Arena.ai 默认 Agent 总榜 |
| 人类盲评 | 亿模亿样·精选总榜 | ArenaOfBias 官方 curated API（保留全部非灰度档位） |

## 算分方式

各榜单原始量纲天差地别（0~100% 的准确率、1000+ 起步的 Index / Elo、满分 18 的考核分……），直接做 `(x-min)/(max-min)*100` 的线性拉伸会被两个问题坑：一是榜尾随便混进一个极端低分模型，会把前排模型的分差"压扁"；二是只有十几个模型的小众榜和上百个的大榜放在一起比，锚点天然不公平。

所以默认用**稳健 Z-Score**（网页控制面板右上角可以切换回传统 Min-Max 对照）：

1. 每个榜单算出分数的中位数 `med` 和稳健标准差 `σ = 1.4826 × MAD`（MAD 为绝对中位差；如果 MAD 为 0 则退回普通标准差），把每个模型的原始分转成 `z = clamp((x - med) / σ, -3, 3)`。
2. 按用户设定的权重加权平均这些 `z`。缺考惩罚开启时，分母额外加上「当前总权重 × 12.5%」，防止只考几个自己占优的榜单就能冲到第一——覆盖的榜单越少，分数越会被温和拉回中位线。
3. 最后映射回直观的 0~100 分展示：`DisplayScore = clamp(50 + 15 × 收缩后的z, 0, 100)`，50 分代表"全池中位水平"。

所有成绩严格按 `(模型, 推理档位)` 分组并独立计算综合分与覆盖数，绝不跨档位混分；基准归一化统计量（`min`/`max`/`med`/`sigma`）按每个模型在该榜单的最高分取样一次，避免多档位模型因低档位行较多而拉偏中位数。跨榜对齐时会去掉档位括号、补全 `Claude` / `GPT-` 前缀，并保留 `1214` 这类日期版本号。

## 目录结构

```
llm-benchmix/
├── config/benchmarks.json      榜单注册表：每个榜单的名称、来源、抓取方式、默认权重
├── config/model_aliases.json   跨榜单模型别名
├── data/<id>.json              每个榜单的抓取结果（脚本自动生成/刷新）
├── scripts/
│   ├── common.py                共享的抓取、尺度判断、档位和模型名规范化
│   ├── run_all.py               主入口：读取 config，依次调用各 fetcher，写 data/*.json
│   └── fetchers/<id>.py         每个榜单一个抓取脚本
├── index.html / assets/         前端静态页面（纯 HTML + 原生 JS，无需构建）
└── .github/workflows/
    ├── refresh-data.yml         每日定时抓取并提交数据
    └── deploy-pages.yml         推送到 main 后只发布静态站点文件
```

## 本地跑一次抓取

```bash
pip install -r requirements.txt
python scripts/run_all.py
```

会把结果写到 `data/<id>.json`，每个文件的结构大致是：

```json
{
  "id": "agent_arena",
  "name": "Agent Arena Index",
  "fetched_at": "2026-12-19T12:00:00Z",
  "status": "ok",
  "source_url": "https://arena.ai/leaderboard/agent",
  "models": [
    {"model": "Claude Fable 5.2", "vendor": "Anthropic", "score": 1448.40, "rank": 1, "extra": {"effort": "max"}}
  ]
}
```

## 部署到 GitHub Pages

仓库创建后，去 `Settings → Pages`，Source 选择 **GitHub Actions** 即可（只需要点一次）。之后每次 push 到 `main`，`deploy-pages.yml` 都会把 `index.html`、`assets/`、`config/`、`data/` 发布为 Pages 站点。

## 新增 / 调整榜单

1. 在 `config/benchmarks.json` 里加一条，填好 `id`、`name`、`default_weight`、`scrape_url` 等字段。
2. 在 `scripts/fetchers/` 下新建一个同名模块，实现 `fetch() -> list[dict]`，返回 `[{"model": ..., "vendor": ..., "score": ...}, ...]`。
3. `scripts/run_all.py` 会自动按 `fetcher` 字段加载对应模块，不需要额外注册。
4. 跑一次 `python scripts/run_all.py` 确认没问题，提交。

网页端会自动在控制面板里出现这个新榜单的权重滑块和开关，不需要改前端代码。

## 致谢

感谢以下公开数据源：

- [Terminal-Bench / Harbor](https://www.tbench.ai/)
- [FrontierCode 2.0 / Cognition](https://cognition.com/data/frontier-code-2.0/data.json)
- [SWE-sweep](https://swesweep.com/)
- [ModelDial Coding](https://modeldial.com/leaderboard/coding?axis=overall)
- [HLE-Diamond / Artificial Analysis](https://artificialanalysis.ai/evaluations/hle-diamond)
- [Terminal-Bench-Science / Artificial Analysis](https://artificialanalysis.ai/evaluations/terminal-bench-science)
- [致知｜llm2014 智力长期追踪](https://llm2014.github.io/llm_benchmark/)
- [AI十项全能挑战赛](https://octathlon.wendystars.com/decathlon/leaderboard/)
- [Agent Arena Index / Arena.ai](https://arena.ai/leaderboard/agent) 与 [lmarena-ai/leaderboard-dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset)
- [亿模亿样 ArenaOfBias](https://gallery.arenaofbias.icu/#/leaderboard/curated)

也感谢 [781316853/llm-benchmark](https://github.com/781316853/llm-benchmark) 提供的架构思路和部分数据。
