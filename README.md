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
- **固定标尺与缺测处理**：实测直接计分；缺项用 M3 本档基准和合格邻档同榜实测各半，缺少参考则只用本档基准。表内仅展示实测；悬停缺测格或综合分可查看来源。
- **最低覆盖过滤**：每个档位至少实测 5 个已勾选且权重大于 0 的榜单，可以调高要求，不随正权榜数自动调低。致知单路只计 0.6 或 0.4，覆盖 4.6 或 4.4 均不达标。没有达标档位时不生成综合排名，仍可选择已勾选的单榜查看各档实测。
- **自定义收纳**：每个榜单都有开关，可以临时剔除某个榜单不计入综合分。
- **共测选主档、模型单一综合分与展开对照**：严格按 `(模型, 推理档位)` 分开保存实测成绩与覆盖；若某榜单对该模型仅测了单一未标注配置（无任何显式档位行），则自动归并到该模型覆盖最广的旗舰高推理档位（`high` / `xhigh` / `max`），避免因单榜漏标档位导致拆榜或丢分（与显式档位并存的未标注行仍保持独立不覆盖）。同一模型有至少 2 个达标档位（覆盖 ≥ 5）时，不直接比较各档综合分（避免不同覆盖导致的辛普森悖论），也不硬编码 `max`（尊重真实档位倒挂），而是严格在达标档位共同实测的正权通道上按当前尺度与权重加权择优为主档（无共同交集时回退为两两共测净加权平均优势）。主行展示该模型按主档计算的唯一综合分以及主档原样实测与覆盖；点击含「档」徽标的行可展开全部达标档位子行（主榜置顶，其余按共测表现排序），展开子行（含主榜）均不显示综合分，仅展示档位徽标、各榜原始实测与覆盖供横向对照。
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

所以默认采用 **C¹ 平移 Box-Cox 偏态矫正 + Huber-IRLS 跨榜潜因子校准 + M3 本档基准 + 邻档同榜实测**（网页控制面板仍可切换 Min-Max 百分制对照）：

1. **C¹ 平移 Box-Cox 偏态矫正**：以覆盖 ≥ 3 个榜单的主流模型为锚点池（每个模型在单榜仅取最高分一次，避免多档位拉偏分布），基于主流池 `p05–p95` 尺度拟合严格单调、平滑且无上界的平移 Box-Cox 变换 `T_{λ_j}(u)`（`λ_j ∈ [0, 1]`，正则化轮廓似然优选），自动拉直强右偏和零底压缩榜单的尺度失真。
2. **Huber-IRLS 跨榜潜因子校准**：在重叠主流模型上交替求解联合单因子模型 `T_{λ_j}(x_{ij}) ≈ a_j θ_i + b_j`（Huber 稳健加权 + 小样本岭收缩 + 精度上限控制），并将潜能力 `θ` 归一到均值为 0、标准差为 1，从而使所有榜单校准分 `z_{ij} = clamp((T_{λ_j}(x_{ij}) - b_j) / a_j, -3.5, 3.5)` 对齐到统一语义（`50 分 = 主流池均值`，`±1σ = ±15 分`）；同时基于主流池实证计算各榜留一法噪声 `τ_j^LOO`。
3. **本档优先**：只用勾选且权重为正的通道；零权列只展示。实测直接计分，缺测不补零。令 `p_j = 1/τ_j²`，本档所有有效实测的基准为 `μ_t = Σ p_k z_tk / Σ p_k`。滑块表达个人偏好，不参与拟合；未测项不计覆盖、单榜最高分或热力。
4. **缺项按通道处理**：同一模型版本、明确档位、档距 `d` 为 1 或 2、实测缺失通道 `j` 且另有至少两个共同实测父榜（排除 `j` 所属榜）的档位才可参考，不要求该档达到展示门槛。参考权重 `q_s ∝ exp(−d/2) / (τ_j² + 1/P_s,−j)` 归一化，`P_s,−j` 是参考档其余有效实测通道的精度总和。缺项取 `0.5 μ_t + 0.5 Σ q_s z_sj`，无参考时取 `μ_t`。只借同项实测，不递归引用估计，不以档位名称推断高低。
5. **两种尺度**：Z 模式取所有有效通道按用户权重的均值，再 `clamp(50 + 15 × 均值, 0, 100)`。Min-Max 用固定列极值将各档实测归一至 0–100；缺项先将 `μ_t` 经该列因子、逆 Box-Cox、Min-Max 映射到百分制，再在百分制内按相同比例混合，最后按用户权重平均。致知的权重和覆盖分为 Agentic 0.6、推理 0.4；仅有一路实测时显示 A 或 R，缺失子路单独处理。共同榜计数时两路合计最多一榜。
6. **共测选主档与模型单一综合分**：每个模型在实测覆盖 ≥ 5 的达标档位中，严格依据**共测正权通道**择优确定主档，既不比较各档综合分（防止辛普森悖论），也不硬编码 `max` 为最佳（尊重如 `xhigh > max` 的真实倒挂）：
   - 先取该模型全部达标档位共同实测的正权通道交集；若交集非空（总正权 > 0），按当前归一化尺度（Z-Score 或 Min-Max）下的用户加权均值排序；平局依次按实测覆盖、单档综合分（限幅前未舍入值）、档位高低打破。
   - 若全部达标档位的共同交集为空（如 3 个以上档位无公共榜），回退至**两两共测正权通道**：对每个达标档位累计其与其他达标档位在两两共测正权通道上的加权平均净优势（同样依次按覆盖、单档综合分、档位高低打破平局）。
   - 仅使用选出的主档按上述 50/50 公式计算该模型唯一的综合分，并原样保留主档实测（绝不用其他档位分数覆盖主档单元格）。前端仅在模型主行显示综合分；展开后的全部档位子行（含 `主榜`）均留空综合分列，专用于展示各档原始分项与覆盖数。

固定标尺、实测位置、档位归属、开关和权重下，50/50 公式中同一实测改善只通过非负系数传递：本档直接获得该通道的全部增量，其他档最多获得该通道一半增量。因此提升主档的任意实测项绝不会令主档失位，也绝不会令模型综合分下降；任意档位任意实测项提升亦不会令任何单档 50/50 分下降。同模型其他档位可以影响主档缺测估计，但不改变主档实测和覆盖。新增实测、换标尺与改权重不在此保证内。

### 显式更新标尺

网页只读取 `config/calibration.json`，缺失或异常会报错，不用当天数据临时拟合。日常抓取不更新标尺。需要换标尺（包括新增通道）时，确认所有数据抓取完备，运行下列命令；版本号必须为当前版本加一，示例由 v1 升至 v2：

```bash
node scripts/rebuild-calibration.mjs 2
node --test tests/scoring.test.mjs
```

脚本复用同一归档和拟合逻辑，记录数据时间、各列极值、Box-Cox 和因子参数、留一噪声。发布前审查参数与排名变动，将新版本随代码提交。历史对比需使用同一版本，可通过 Git 找回旧标尺。

## 目录结构

```
llm-benchmix/
├── config/benchmarks.json      榜单注册表：每个榜单的名称、来源、抓取方式、默认权重
├── config/model_aliases.json   跨榜单模型别名
├── config/calibration.json     版本化的固定标尺
├── data/<id>.json              每个榜单的抓取结果（脚本自动生成/刷新）
├── scripts/
│   ├── common.py                共享的抓取、尺度判断、档位和模型名规范化
│   ├── rebuild-calibration.mjs  仅在显式换标时运行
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

完成上述显式标尺更新后，网页端自动显示新榜单的权重滑块和开关。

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
