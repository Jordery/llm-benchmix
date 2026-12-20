# BenchMix · AI聚合榜

聚合各大 LLM Benchmark 榜单的个人站点：收集公开 / 第三方评测结果，支持**自定义权重**和**自定义收纳榜单**，用 GitHub Actions 每日自动刷新数据，纯静态站点部署在 GitHub Pages。

## 在线访问

部署到 GitHub Pages 后（见下方「部署」），地址形如：

```
https://<your-username>.github.io/llm-benchmix/
```

## 功能

- **多榜单聚合**：当前收纳 10 个榜单（见 `config/benchmarks.json`），覆盖编程开发、知识推理、科学研究、综合实践、人类盲评和前端盲评。
- **自定义权重**：网页上每个榜单都有一个滑块，可以实时调整权重，综合分数立即重算。
- **权重预设**：均衡全能 / 纯编程 Agent / 硬核推理 / 社区口碑 / 等权十项，一键切换。
- **隐式虚位配平**：缺测榜单不再直接扣分，而是在计算内部以单因子校准 EAP + 同模型跨档残差迁移生成虚拟补位分；有有效同模型供体的跨档预测格以弱化斜体 `~分值` 展示并支持悬停查看来源，纯虚位补位格仍显示 `—`，覆盖过滤仅统计真实已测榜单。
- **最低覆盖过滤**：默认要求至少覆盖 5 个榜单（同时作用于档位和模型），可用滑块调整；当启用的榜单数少于阈值时自动按当前启用榜单数封顶。
- **自定义收纳**：每个榜单都有开关，可以临时剔除某个榜单不计入综合分。
- **按档位独立计分与展开**：严格按 `(模型, 推理档位)` 独立计分，绝不跨显式档位混分；若某榜单对该模型仅测了单一未标注配置（无任何显式档位行），则自动归并到该模型覆盖最广的旗舰高推理档位（`high` / `xhigh` / `max`），避免因单榜漏标档位导致拆榜或丢分（与显式档位并存的未标注行仍保持独立不覆盖）。主行直接展示该模型得分最高的达标档位（及其档位徽标、综合分、各榜分、覆盖数）；仅当同一模型有至少 2 个达标档位时显示展开箭头，展开后按综合分降序展示全部达标档位子行，首行与主行完全一致。
- **分享链接**：当前的权重/开关/过滤组合会编码进 URL hash，复制链接发给别人能还原同样的视图。
- **每日自动刷新**：`.github/workflows/refresh-data.yml` 每天跑一次抓取脚本，把最新数据提交回仓库。

## 当前 10 个榜单

| 分组 | 榜单 | 说明 |
| --- | --- | --- |
| 编程开发 | Terminal-Bench 4.1 | Harbor 官方接口，百分制准确率 |
| 编程开发 | FrontierCode-AA 2.0 | Artificial Analysis 统一 Stirrup harness 复测（132 题，每题 3 次），保留全部推理档位 |
| 编程开发 | SWE-sweep | 官方榜单页 |
| 编程开发 | ModelDial 编程榜 | 官方内嵌 JSON，保留全部推理档位 |
| 知识推理 | HLE-Diamond | Artificial Analysis 复测 |
| 科学研究 | Terminal-Bench-Science 0.1 | Artificial Analysis 复测 |
| 综合实践 | 致知｜llm2014 | 双路独立校准：Agentic 60% + 推理 40%（无标注=双项均有，上标 A=仅 Agentic，R=仅推理） |
| 综合实践 | AI十项全能挑战赛 | 官方公开 JSON |
| 人类盲评 | Agent Arena Index | Arena.ai 默认 Agent 总榜 |
| 前端盲评 | 亿模亿样·精选总榜 | ArenaOfBias 官方 curated API（保留全部非灰度档位） |

## 算分方式

各榜单原始量纲与分布形态差异极大（如强右偏的零底准确率榜、近正态的 0~100% 榜、1000+ 起步的 Arena Elo 等）：简单的线性拉伸或 `MAD` Z-Score 容易在右偏榜上放大前排模型的虚高分数，而对缺测榜单直接扣分又会把「没测到」误判成「考差了」。

所以默认采用 **C¹ 平移 Box-Cox 偏态矫正 + Huber-IRLS 跨榜潜因子校准 + 隐式虚位配平**（网页控制面板仍可切换 Min-Max 百分制对照）：

1. **C¹ 平移 Box-Cox 偏态矫正**：以覆盖 ≥ 3 个榜单的主流模型为锚点池（每个模型在单榜仅取最高分一次，避免多档位拉偏分布），基于主流池 `p05–p95` 尺度拟合严格单调、平滑且无上界的平移 Box-Cox 变换 `T_{λ_j}(u)`（`λ_j ∈ [0, 1]`，正则化轮廓似然优选），自动拉直强右偏和零底压缩榜单的尺度失真。
2. **Huber-IRLS 跨榜潜因子校准**：在重叠主流模型上交替求解联合单因子模型 `T_{λ_j}(x_{ij}) ≈ a_j θ_i + b_j`（Huber 稳健加权 + 小样本岭收缩 + 精度上限控制），并将潜能力 `θ` 归一到均值为 0、标准差为 1，从而使所有榜单校准分 `z_{ij} = clamp((T_{λ_j}(x_{ij}) - b_j) / a_j, -3.5, 3.5)` 对齐到统一语义（`50 分 = 主流池均值`，`±1σ = ±15 分`）；同时基于主流池实证计算各榜留一法噪声 `τ_j^LOO`。
3. **隐式虚位配平（单因子校准 EAP + 同模型跨档残差迁移）**：对于当前已启用通道集合 `E`（数据加载或勾选/取消榜单时重算并缓存，拖动权重滑块零重算）：
   - **单因子校准 EAP**：对任意 `(模型, 推理档位)` 档位 `u`，按实测通道留一法精度 `τ_k⁻²` 计算 `θ̂_u^EAP = Σ τ_k⁻² z_{u,k} / (1 + Σ τ_k⁻²)`（以及留 `j` 外的 `θ̂_{u,-j}^EAP`；观测精度和为 0 时返回 0）。
   - **同模型跨档残差迁移**：对缺失通道 `j ∈ E \ O_t`，在**同一模型**其他测过 `j` 且满足 `|(O_s ∩ E) \ {j}| ≥ 2` 的供体档位 `s` 上，以留 `j` 外供体 EAP 计算残差 `z_{s,j} - θ̂_{s,-j}^EAP`，按 `exp(-|rank_s - rank_t| / 2) / (τ_j² + (1 + P_{s,-j})⁻¹)` 加权平均得到 `r_donor`。
   - **数据自适应收缩系数 `ρ̂`**：在全榜所有满足 `|(O_t ∩ E) \ {j}| ≥ 4` 且有有效供体的观测单元格上在线拟合 `ρ̂ = clamp(Σ r_donor (z_{t,j} - θ̂_{t,-j}^EAP) / (Σ r_donor² + 20 × 0.12), 0, 0.85)`（配对数 `< 10` 时退回 `0`）。
   - **跨档预测展示与纯虚位隐藏**：有供体时 `ẑ_{t,j} = clamp(θ̂_t^EAP + ρ̂ · clamp(r_donor, -1.5, 1.5), -3.5, 3.5)`，无供体时 `ẑ_{t,j} = clamp(θ̂_t^EAP, -3.5, 3.5)`。Z-Score 模式直接以 `z̃_{t,c}` 按有效权重加权并映射为 `clamp(50 + 15 × 加权均值, 0, 100)`；Min-Max 模式对缺测通道经逆平移 Box-Cox 映射为虚拟原分并做 Min-Max 归一后再加权汇总。存在有效同模型供体的跨档预测格在表内以弱化斜体 `~分值` 展示（`[0, 100]` 榜单截断至 `[0, 100]`），悬停可查看供体档位与实测原分；无有效供体的纯虚位补位格始终显示 `—`，且 `覆盖 ≥ 5` 仅统计真实已测榜单。
4. **致知双路独立校准与按比例覆盖**：`致知` 在页面上保持单列与单滑块（完整保留 10 列桌面零滚动布局），但抓取脚本严格按 `(模型, 推理档位)` 独立保留 `code_v3`（Agentic，两向加性难度校正）与 `logic`（推理中位分）两张表的真实成绩；计分引擎自动将 `致知` 的用户权重 `w` 拆分为 `0.60w`（Agentic）与 `0.40w`（推理）双路分别做 Box-Cox 偏态矫正、Huber-IRLS 潜因子校准与隐式虚位配平，并按 `0.6 / 0.4` 计入真实覆盖数（单测显示如 `9.6/10`、`9.4/10`，双项齐全才计 `1.0`）。表内单元格按原分展示（双测显示 `0.6A + 0.4R`，单测带轻量上标 `A` 或 `R`，悬停展示双项明细），列排序与热力图按已观测路的校准 Z 值对齐。

所有成绩严格按 `(模型, 推理档位)` 分组并独立计算综合分与覆盖数，绝不跨档位混分。跨榜对齐时会去掉档位括号、补全 `Claude` / `GPT-` / `SWE-` 前缀，并保留 `1214` 这类日期版本号。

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
- [FrontierCode-AA 2.0 / Artificial Analysis](https://artificialanalysis.ai/evaluations/frontiercode-2-0)
- [SWE-sweep](https://swesweep.com/)
- [ModelDial 编程榜](https://modeldial.com/leaderboard/coding?axis=overall)
- [HLE-Diamond / Artificial Analysis](https://artificialanalysis.ai/evaluations/hle-diamond)
- [Terminal-Bench-Science / Artificial Analysis](https://artificialanalysis.ai/evaluations/terminal-bench-science)
- [致知｜llm2014 智力长期追踪](https://llm2014.github.io/llm_benchmark/)
- [AI十项全能挑战赛](https://octathlon.wendystars.com/decathlon/leaderboard/)
- [Agent Arena Index / Arena.ai](https://arena.ai/leaderboard/agent) 与 [lmarena-ai/leaderboard-dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset)
- [亿模亿样 ArenaOfBias](https://gallery.arenaofbias.icu/#/leaderboard/curated)

也感谢 [781316853/llm-benchmark](https://github.com/781316853/llm-benchmark) 提供的架构思路和部分数据。
