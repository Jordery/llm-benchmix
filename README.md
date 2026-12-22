# BenchMix · AI 聚合榜

[![Live Site](https://img.shields.io/badge/Live-GitHub%20Pages-4f46e5?style=flat-square)](https://jordery.github.io/llm-benchmix/)
[![Benchmarks](https://img.shields.io/badge/Benchmarks-10%20Boards%20%2F%2011%20Channels-2563eb?style=flat-square)](#数据来源与-10-榜--11-通道阵容)
[![Calibration](https://img.shields.io/badge/Calibration-Fixed%20Scale%20v3-0ea5e9?style=flat-square)](#3-版本化固定跨榜校准)
[![Refresh](https://img.shields.io/badge/Data%20Refresh-Daily%20UTC%2020%3A00-10b981?style=flat-square)](#自动化与部署)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748b?style=flat-square)](LICENSE)

**BenchMix** 是一个零构建、纯静态的 LLM 多榜单聚合排行站点：每日自动抓取 **10 个公开权威评测榜单（11 条独立校准计分通道）**，采用**版本化跨榜潜因子校准**、**纯实测共测择优主档**与**两层缺测估计（M3 本档基准 + 75%/25% 非负提升邻档融合）**，在浏览器端即时响应自定义权重、计分尺度与覆盖门槛调整。

- **在线访问**：<https://jordery.github.io/llm-benchmix/>

---

## 核心特性

- **10 榜 / 11 通道覆盖**：涵盖编程开发、知识推理、科学研究、综合实践、人类盲评与前端盲评六大维度；其中「致知｜llm2014」在 UI 上保持单列与单滑块，内部拆分为 `Agentic`（60%）与 `推理`（40%）双路独立校准。
- **纯实测共测选主档（消除辛普森悖论）**：同一模型存在多个达标推理档位时，严格按达标档位共同实测的正权通道加权择优（无全部交集时回退两两共测净加权平均优势），平局也只按纯实测指标打破，既不以估计综合分比大小，也不硬编码 `max` 为最优，忠实保留真实档位倒挂（如 `xhigh > max`）并随用户权重自适应。
- **模型单一综合分 + 展开分项对照**：每个模型仅以选出的主档计算唯一综合分并展示在主行，**实测分一律原样保留**；点击多档位徽标（如 `max · 3档`）可展开查看全部达标档位的原始各榜分数与覆盖数，所有展开子行（含 `主榜`）均留空综合分列。
- **两层缺测估计与诚实 UI**：使用版本固定的标尺，缺测不补零、不扣分、不计覆盖；无合格邻档时采用精度加权跨榜基准（M3），有合格邻档时以 **75% 邻档实测 + 非负档位提升校准，25% 主档跨榜基准**（经验混合权重）融合，且仅对有明确定义物理上下界的缺测预测做截断；缺测格始终显示干净的 `—`，悬停综合分或缺测格可查看完整权重与邻档来源。
- **即时交互与零刷新重置**：5 套内置预设一键切换、`0–30` 相对权重滑块自动归一到 100%、`Z-Score` / `Min-Max` 切换、最低覆盖过滤（`5–10`）、厂商筛选、搜索、分位热力底色、URL Hash 状态分享，以及原地无刷新「恢复默认」。
- **纯静态零构建 + 每日自动更新**：前端由原生 HTML / CSS / JavaScript 构成，通过 GitHub Actions 每日定时抓取数据并自动发布至 GitHub Pages。

---

## 数据来源与 10 榜 / 11 通道阵容

| 类别 | 榜单 | 数据来源 / 接口 | 指标与方向 | 推理档位粒度 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 编程开发 | [Terminal-Bench 4.1](https://www.tbench.ai/) | Harbor 官方免鉴权 API | 准确率 `%`（越高越好） | 保留全部显式档位 | 终端与系统工程 Agent 评测 |
| 编程开发 | [FrontierCode-AA 2.0](https://artificialanalysis.ai/evaluations/frontiercode-2-0) | Artificial Analysis API | 通过率 `%`（越高越好） | 保留全部显式档位 | 统一 Stirrup harness 复测 132 题（每题 3 次） |
| 编程开发 | [SWE-sweep](https://swesweep.com/) | 官方榜单页面 | 解决率 `%`（越高越好） | 按官方条目保留 | 真实软件工程仓库任务 |
| 编程开发 | [ModelDial 编程榜](https://modeldial.com/leaderboard/coding?axis=overall) | 官方内嵌 JSON | 综合分 `0–100`（越高越好） | 保留全部显式档位 | 多维编程能力综合评测 |
| 知识推理 | [HLE-Diamond](https://lastexam.ai/blog/hle-diamond) | Artificial Analysis API | 准确率 `%`（越高越好） | 保留全部显式档位 | Humanity's Last Exam 高难知识推理复测 |
| 科学研究 | [Terminal-Bench-Science 0.1](https://snorkel.ai/leaderboard/terminal-bench-science/) | Artificial Analysis API | 准确率 `%`（越高越好） | 保留全部显式档位 | 科研计算与实验工作流 Agent 评测 |
| 综合实践 | [致知｜llm2014 智力长期追踪](https://llm2014.github.io/llm_benchmark/) | GitHub 官方数据仓库 | 百分制 `%`（越高越好） | 按官方配置规范化 | **双路独立校准**：`Agentic 60%` + `推理 40%`（见下说明） |
| 综合实践 | [AI十项全能挑战赛](https://octathlon.wendystars.com/decathlon/leaderboard/) | 官方公开 JSON | 综合分（越高越好） | 按官方配置保留 | 跨领域综合实践十项评测 |
| 人类盲评 | [Agent Arena Index](https://arena.ai/leaderboard/agent) | Arena.ai（回退 HF 数据集） | Arena Index（越高越好） | 按官方默认 Agent 总榜 | 人类真实交互 Agent 盲测排名 |
| 前端盲评 | [亿模亿样·精选总榜](https://gallery.arenaofbias.icu/#/leaderboard/curated) | ArenaOfBias Curated API | Elo（越高越好） | 保留全部非灰度档位 | 前端审美与交互开发人工盲评 |

> **「致知｜llm2014」双路独立校准说明**
>
> 「致知」在表格中占 1 列、权重面板中占 1 个滑块，内部按固定比例拆分为 **`zhizhi_agentic`（60%）** 与 **`zhizhi_logic`（40%）** 两条独立校准通道：
> - 双路均实测：显示加权合并分，无上标，计 `1.0` 覆盖；
> - 仅实测 Agentic：显示上标 `A`（如 `98.0ᴬ`），计 `0.6` 覆盖，缺失的推理子路独立估计；
> - 仅实测推理：显示上标 `R`（如 `61.7ᴿ`），计 `0.4` 覆盖，缺失的 Agentic 子路独立估计；
> - 点击「致知」表头排序时，严格按实测子路的**校准 Z 值**排序而非原始分；在共同父榜计数时，双路合计最多记为 1 个父榜。

---

## 算分方法论

各榜单原始量纲与分布形态差异显著（例如强右偏的零底准确率榜、近正态的百分制榜、以及千分制 Elo 榜）。BenchMix 的计分管线按以下六个原则依次工作：

### 1. 推理档位规范化与最低覆盖门槛

- **按 `(模型, 推理档位)` 独立归档**：先通过与 `scripts/common.py` 一致的模型名规范化和 `config/model_aliases.json` 别名表跨榜对齐模型，再严格按规范档位（`none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` / `ultra` / `ultracode` / `persistent`，含厂商特例规范化如 Gemini 4 `xhigh`-only 系列）分开保存实测与覆盖。
- **单榜未标注成绩归并**：仅当某模型在某条通道上**完全没有显式档位记录**时，才将该通道唯一的未标注成绩归并到该模型覆盖最广的旗舰高推理档位（`high` / `xhigh` / `max`，平局取更高档）；与显式档位并存的未标注行保持独立，不互相覆盖。
- **最低 5 个正权实测榜单**：参与综合排名的每个档位必须实测至少 **5** 个当前已勾选且权重 > 0 的榜单（用户可将门槛调高至 `6–10`，不可低于 `5`）。单路致知仅计 `0.6` 或 `0.4` 覆盖，因此 `4.6` 或 `4.4` 不会向上取整为 `5`。当正权榜单不足或无任何达标档位时，系统不生成综合排名，同时提供单榜实测视图供浏览原始成绩。

### 2. 零权与禁用榜单完全退出

将某个榜单的滑块调为 `0`（或取消勾选）时，该榜单从 **M3 基准估计、邻档资格判定、主档择优、综合分计算与覆盖统计** 中完全退出——`权重 = 0` 与「取消勾选」在算分结果和缓存键上严格逐比特等价，区别仅在于 `权重 = 0` 仍在表格中保留灰显列供对照。

### 3. 版本化固定跨榜校准

网页只加载仓库中锁定的 `config/calibration.json`（当前 `v3`），日常抓取新成绩**不会**在线重新拟合标尺，避免因个别榜单刷新或新模型入榜引发全榜标尺漂移。离线标尺拟合（`scripts/rebuild-calibration.mjs`）包含四个部分：

1. **C¹ 平移 Box-Cox 偏态矫正**：以覆盖 ≥ 3 个榜单的主流模型为锚点池（每模型单通道仅取最高分一次，避免多档位拉偏分布），基于主流池 `p05–p95` 尺度通过正则化轮廓似然拟合严格单调、平滑且无上界的平移 Box-Cox 变换 $`y_{ij} = T_{\lambda_j}(x_{ij})`$（$`\lambda_j \in [0, 1]`$），初步拉直强右偏与零底压缩榜单的尺度失真。
2. **2 结平滑单调 Softplus 样条潜因子校准（`InvMonoSpline`）**：在重叠主流模型上先以修正范围限制的岭收缩（先验 $`\mathrm{sd}(Y_j) / \mathrm{sd}(\theta_{\mathrm{obs},j})`$）做线性 Huber-IRLS 热启动，随后交替拟合生成式逆回归 2 结 $`C^\infty`$ 严格单调 Softplus 样条（节点 $`\theta \in \{0.0,\; 1.15\}`$，平滑度 $`s = 0.35`$，相邻段斜率差 L2 正则 $`0.05`$，正斜率下界与线性尾部外推）：

   $`\displaystyle y_{ij} = g_j(\theta_i) + \varepsilon_{ij} = b_{0j} + \sum_{m=0}^{2} c_{jm}\,\phi_m(\theta_i) + \varepsilon_{ij},\quad c_{jm} > 0`$

   将潜能力 $`\theta`$ 标准化为零均值、单位方差，通过确定性 Newton 法精确求逆 $`g_j^{-1}`$ 将各通道校准分对齐到统一标准语义，消除有界百分制上尾天花板压缩、零底堆积斜率偏移与无界 Elo 上尾曲率失真：

   $`\displaystyle z_{ij} = \mathrm{clamp}\!\left(g_j^{-1}\!\bigl(T_{\lambda_j}(x_{ij})\bigr),\; -3.5,\; 3.5\right)`$

3. **实证留一法噪声估计**：基于主流锚点池计算各通道留一法 RMSE $`\tau_j^{\mathrm{LOO}} \in [0.15, 1.5]`$，定义通道稳定度（精度）为 $`p_j = (\tau_j^{\mathrm{LOO}})^{-2}`$。
4. **冻结全局档位势能与通道物理边界**：
   - 在全部同模型、同通道、相隔 $`1 \le d \le 2`$ 的显式可靠档位对（`low` / `medium` / `high` / `xhigh` / `max`）上使用 Huber IRLS（$`\delta = 0.5`$，锚定 $`\phi(\mathrm{max}) = 0`$）离线估计并冻结全局档位势能 $`\phi(e)`$；`none` / `minimal` 及未收录稀疏档位不纳入势能表，跨档提升恒取 $`0`$。
   - 在 `config/calibration.json` 中按**榜单定义域**显式声明每条通道的 `physicalBounds`（绝不以历史样本极值充当物理边界）：8 条百分制/准确率通道（`terminal_bench_41`、`frontiercode_2_0`、`swesweep`、`modeldial_coding`、`hle_diamond`、`terminal_bench_science_01`、`zhizhi_logic`、`octathlon`）边界为 $`[0, 100]`$；3 条无硬上限通道（`zhizhi_agentic` 两向加性难度校正分、`agent_arena` Arena Index、`arenaofbias_curated` Elo）设为 `null`。

前端同时支持两种归一化尺度：
- **校准 Z-Score（推荐）**：在统一标准尺度下按用户权重加权平均得到 $`\bar{z}`$，再经 $`\mathrm{clamp}(50 + 15 \times \bar{z},\; 0,\; 100)`$ 映射（`50 分 = 主流池均值`，`±1σ = ±15 分`）。
- **Min-Max 百分制**：基于固定标尺的列极值 $`[\min_j, \max_j]`$ 将各通道线性映射到 `0–100`；缺测项先将各估计分量（$`A_j`$ 与 $`\mu_{t^*}`$）分别经精确正向样条 $`y = g_j(z)`$ 与逆 Box-Cox 还原为原始尺度（与 Newton 求逆满足 $`g_j(g_j^{-1}(y)) = y`$ 机器精度一致）、按通道 `physicalBounds`（若存在）截断并线性映射到该榜 Min-Max 百分制，**然后再**按 `75% / 25%` 做同尺度混合（第一层缺测同样在 Min-Max 映射前遵守物理上下界）。

### 4. 纯实测共测主档择优（`主档`）

当同一模型有多个满足 `覆盖 ≥ 5` 的达标档位时，BenchMix **既不比较各档估计综合分**（避免因覆盖子集不同引发辛普森悖论，如 `GPT-6.2 Sol`、`GPT-6 Astra`），也 **不硬编码 `max` 为最佳**（充分尊重 `GPT-6.2 Astra` `xhigh > max`、`Claude Fable 5.1` `xhigh > max` 等真实档位倒挂，并允许如 `Grok 4.7` 随权重动态切换主档）：

1. **全交集共测比较（首选）**：找出该模型**所有达标档位共同实测**的正权计分通道集合 $`J_{\mathrm{all}}`$。若非空（总正权 > 0），在当前所选归一化尺度（Z-Score 或 Min-Max）下，按各档位在 $`J_{\mathrm{all}}`$ 上的用户加权平均分从高到低排序。
2. **两两共测回退**：若全部达标档位的公共交集为空（例如 3 个以上档位没有共同实测榜），则回退至两两共测正权通道：对每一对达标档位 $`(a, b)`$ 在其共测正权通道 $`J_{a,b}`$ 上计算加权平均优势 $`\Delta(a, b) = \bar{v}_a(J_{a,b}) - \bar{v}_b(J_{a,b})`$，按每个档位的净加权平均优势 $`\sum_{b \ne a} \Delta(a, b)`$ 排序。
3. **纯实测平局打破顺序**：全程不使用估计综合分或档位高低先验，依次按 **(1) 更高的有效正权实测覆盖数 → (2) 正权实测通道上的精度加权校准均值 $`\mu`$ → (3) 档位标识的确定性字典序** 打破平局。

### 5. 模型单一综合分：两层缺测估计（`MonoBlendPos_0.75`）与物理截断

仅使用选出的**主档** $`t^*`$ 计算该模型唯一的综合分：

- **实测分一律原样采用**：只要主档 $`t^*`$ 在通道 $`j`$ 有实测成绩，无论其是否触及满分或低于其他档位，一律 100% 原样计分，**绝不截断、收缩或修改任何实测分**。
- **第一层（无合格邻档）— M3 稳健精度加权跨榜基准**：先独立解析全部合格第二层邻档的非负提升估计 $`A_j`$（仅依赖实测掩码、邻档真实实测分与冻结势能，完全无环），再在主档全部有效实测通道（精度 $`p_k = (\tau_k^{\mathrm{LOO}})^{-2}`$）与合格第二层邻档通道（折减精度 $`0.5\,p_j`$）上求解严格凸、$`C^\infty`$ 严格单调的 **Pseudo-Huber M 估计**（$`\delta = 0.35`$），抑制单榜极端离群值对跨榜基准的过度杠杆：

  $`\displaystyle \mu_{t^*} = \arg\min_{\mu}\;\sum_{k \in \mathrm{obs}(t^*)} p_k\,\delta^2\!\left(\sqrt{1 + \left(\frac{z_{t^*k} - \mu}{\delta}\right)^2} - 1\right) + \sum_{j \in L_2(t^*)} 0.5\,p_j\,\delta^2\!\left(\sqrt{1 + \left(\frac{A_j - \mu}{\delta}\right)^2} - 1\right)`$

  无合格邻档时直接取 $`\hat{z}_{t^*j}^{\mathrm{raw}} = \mu_{t^*}`$（且上述主档平局打破仍严格使用纯实测精度均值，不引入任何邻档信息）。
- **第二层（有合格邻档）— 75%/25% 非负提升经验混合（`MonoBlendPos_0.75`）**：对主档（显式档位 $`t^*`$）缺失的正权通道 $`j`$，若同一模型存在显式档位 $`s \in D(t^*, j)`$ 满足：(a) 档位距离 $`d = |\mathrm{rank}(t^*) - \mathrm{rank}(s)| \in \{1, 2\}`$，(b) 实测了通道 $`j`$，且 (c) 在排除通道 $`j`$ 所属父榜后与主档另有至少 **2 个共同实测父榜**（参考档无需满足 ≥ 5 的展示门槛），则按 $`q_s \propto \exp(-d/2) / \bigl((\tau_j^{\mathrm{LOO}})^2 + 1/P_{s,-j}\bigr)`$ 归一化加权（$`P_{s,-j}`$ 为参考档其余有效实测通道的精度和），先构造非负档位提升校准的邻档估计：

  $`\displaystyle L_+(s \to t^*) = \begin{cases} \max\!\bigl(0,\; \phi(t^*) - \phi(s)\bigr), & t^*, s \text{ 均在可靠冻结势能表内} \\ 0, & \text{任一端为 } \mathrm{none}/\mathrm{minimal} \text{ 或未收录档位} \end{cases}`$

  $`\displaystyle A_j = \sum_{s \in D(t^*, j)} q_s \bigl(z_{sj} + L_+(s \to t^*)\bigr)`$

  再以 **75% 邻档实测 + 非负档位提升校准，25% 主档跨榜基准** 的**经验混合权重**融合：

  $`\displaystyle \hat{z}_{t^*j}^{\mathrm{raw}} = 0.75\,A_j + 0.25\,\mu_{t^*}`$

  > 说明：`75% / 25%` 为跨榜经验混合权重，并非对所有榜单均可证明最优的 BLUP；在跨档配对数为 0 的榜单（如 `AI十项全能挑战赛`、`致知`）上，全局势能 $`\phi(e)`$ 仅作为来自其余榜单的经验迁移先验。

- **仅对缺测预测做物理上下界截断**：无论第一层还是第二层，若通道 $`j`$ 在标尺中定义了物理上下界 $`[L_j, U_j]`$，则仅对**缺测预测**使用该通道同一套 Box-Cox + 单调样条校准变换截断至定义域区间：

  $`\displaystyle \hat{z}_{t^*j} = \mathrm{clamp}\!\bigl(\hat{z}_{t^*j}^{\mathrm{raw}},\; z_j(L_j),\; z_j(U_j)\bigr)`$

  无界通道（`physicalBounds: null`）不做物理截断；缺测项不补零、不扣分、不计覆盖、不参与单榜最高分或热力着色，表内始终显示干净的 `—`。
- **单调性保证**：在固定标尺、实测掩码、开关与权重下，同一实测分数提升仅经非负系数与单调截断传递——固定主档时，提升主档或任一邻档的任意实测项绝不会令综合分下降（Z-Score 与 Min-Max 模式下均无违例）。

### 6. 多档位展开对比 UI

- **主行唯一综合分**：综合分仅显示在模型主行（含悬停详情，列出主档择优依据与逐通道实测 / 本档基准 / 邻档占比）。
- **展开子行纯实测对照**：拥有 ≥ 2 个达标档位的模型支持点击展开，子行按「`主榜` 置顶 + 其余达标档位按共测表现降序」排列；**全部展开子行（包括 `主榜` 子行）均留空综合分列**，完整保留档位标签与 `主榜` 徽标、10 个原始分项实测分与覆盖数，方便直观横向对比各推理档位的真实得失。

---

## 5 套内置预设与自定义权重

网页顶部提供 5 套内置预设（权重合计均为 **100**），首屏默认加载 **「综合推荐」**；展开「调整权重」面板可通过 `0–30` 滑块微调任意榜单权重或勾选/剔除榜单，系统自动按比例归一到 `100%`。当前组合会自动编码至 URL Hash 供「复制分享链接」一键复现，点击「恢复默认」将在原地无刷新重置回「综合推荐」默认视图。

| 榜单 | 综合推荐（默认） | 均衡全能 | 编程工作 | 科研推理 | 等权十项 |
| --- | :---: | :---: | :---: | :---: | :---: |
| Terminal-Bench 4.1 | **10** | 8 | 20 | 5 | 10 |
| FrontierCode-AA 2.0 | **10** | 8 | 15 | 5 | 10 |
| SWE-sweep | **10** | 6 | 15 | 3 | 10 |
| ModelDial 编程榜 | **5** | 6 | 10 | 3 | 10 |
| HLE-Diamond | **10** | 12 | 2 | 24 | 10 |
| Terminal-Bench-Science 0.1 | **10** | 12 | 2 | 24 | 10 |
| 致知｜llm2014 | **15** | 12 | 8 | 18 | 10 |
| AI十项全能挑战赛 | **15** | 12 | 10 | 14 | 10 |
| Agent Arena Index | **10** | 14 | 10 | 4 | 10 |
| 亿模亿样·精选总榜 | **5** | 10 | 8 | 0 | 10 |
| **合计** | **100** | **100** | **100** | **100** | **100** |

> 维度配比概览：**综合推荐**（编程 35% / 科推 20% / 综合 30% / 盲评 15%）· **均衡全能**（编程 28% / 科推 24% / 综合 24% / 盲评 24%）· **编程工作**（编程 60% / 综合 18% / 盲评 18% / 科推 4%）· **科研推理**（科推 48% / 综合 32% / 编程 16% / 人类盲评 4%，前端盲评 0% 仅展示不计权）· **等权十项**（每榜均等 10%）。

---

## 项目结构、数据管线与本地开发

### 目录结构

```text
llm-benchmix/
├── index.html                        单页入口（纯静态，无需打包构建）
├── favicon.svg                       站点图标
├── assets/
│   ├── app.js                        模型对齐、固定标尺加载、主档择优、两层缺测估计与表格交互
│   └── style.css                     响应式样式（桌面 10 榜零横向滚动，窄屏粘性模型列）
├── config/
│   ├── benchmarks.json               10 个榜单元数据、默认权重与官方来源
│   ├── calibration.json              版本化固定校准标尺（v3，含 2 结单调样条、冻结档位势能与通道物理边界）
│   └── model_aliases.json            跨榜单模型别名映射表
├── data/
│   ├── index.json                    榜单数据索引
│   └── <benchmark_id>.json           各榜单每日抓取生成的标准化 JSON
├── scripts/
│   ├── common.py                     共享抓取工具、尺度判断、档位与模型名规范化
│   ├── run_all.py                    数据抓取总入口
│   ├── rebuild-calibration.mjs       显式离线标尺重建脚本（仅换标尺版本时运行）
│   └── fetchers/<benchmark_id>.py    10 个榜单各自的抓取器
├── tests/
│   ├── scoring.test.mjs              核心校准、主档择优、单调性与 UI 渲染单元测试
│   └── test_zhizhi.py                致知双路抓取器单元测试
└── .github/workflows/
    ├── refresh-data.yml              每日 UTC 20:00 自动抓取并提交 data/
    └── deploy-pages.yml              推送到 main 后自动部署静态站点到 GitHub Pages
```

### 本地预览与测试

前端不依赖任何构建工具，只需用任意静态文件服务器打开仓库根目录即可预览：

```bash
# 启动本地预览（访问 http://127.0.0.1:4173/）
python3 -m http.server 4173 --bind 127.0.0.1

# 运行前端算分与渲染测试套件（需 Node.js >= 20）
node --test tests/scoring.test.mjs
```

### 本地运行数据抓取

```bash
pip install -r requirements.txt

# 抓取全部 10 个榜单并写入 data/*.json
python3 scripts/run_all.py

# 单独调试某一个榜单
python3 scripts/run_all.py octathlon
```

抓取结果遵循统一结构（以 `data/agent_arena.json` 为例）：

```json
{
  "id": "agent_arena",
  "name": "Agent Arena Index",
  "fetched_at": "2026-12-19T22:53:27Z",
  "status": "ok",
  "source_url": "https://arena.ai/leaderboard/agent",
  "models": [
    {
      "model": "Claude Fable 5.2",
      "vendor": "Anthropic",
      "score": 1448.4,
      "rank": 1,
      "extra": { "effort": "max" }
    }
  ]
}
```

### 显式更新固定标尺

常规每日数据刷新**不会**改动 `config/calibration.json`。仅当需要升级标尺或新增通道时，在确认全部榜单数据最新后手动递增版本号重建，并在提交前审查参数与测试结果：

```bash
node scripts/rebuild-calibration.mjs 4
node --test tests/scoring.test.mjs
```

### 自动化与部署

- **每日自动刷新（`.github/workflows/refresh-data.yml`）**：每天 `UTC 20:00`（北京时间次日 `04:00`）或手动 `workflow_dispatch` 运行 `python scripts/run_all.py`，有数据变更时自动提交至 `data/`。
- **GitHub Pages 自动发布（`.github/workflows/deploy-pages.yml`）**：每次推送到 `main` 自动打包 `index.html`、`favicon.svg`、`assets/`、`config/`、`data/` 发布至 GitHub Pages（首次在仓库 `Settings → Pages` 将 Source 设为 **GitHub Actions** 即可）。
- **新增或调整榜单**：在 `config/benchmarks.json` 中新增条目 → 在 `scripts/fetchers/` 添加同名抓取模块 → 运行 `python3 scripts/run_all.py` 生成数据 → 显式重建 `config/calibration.json` 新版本并运行测试验证。

---

## 许可协议、免责声明与致谢

- **开源协议**：本项目代码基于 [MIT License](LICENSE) 开源。
- **数据声明**：BenchMix 仅聚合公开可访问的第三方评测结果用于研究与横向参考，与各上游评测机构或模型厂商无隶属关系；各榜单原始分数及评测标准的版权归各自原作者所有。

衷心感谢以下公开榜单与社区项目：

- [Terminal-Bench / Harbor](https://www.tbench.ai/)
- [FrontierCode-AA 2.0 / Artificial Analysis](https://artificialanalysis.ai/evaluations/frontiercode-2-0)
- [SWE-sweep](https://swesweep.com/)
- [ModelDial 编程榜](https://modeldial.com/leaderboard/coding?axis=overall)
- [HLE-Diamond / Artificial Analysis](https://artificialanalysis.ai/evaluations/hle-diamond)
- [Terminal-Bench-Science 0.1 / Artificial Analysis](https://artificialanalysis.ai/evaluations/terminal-bench-science)
- [致知｜llm2014 智力长期追踪](https://llm2014.github.io/llm_benchmark/)
- [AI十项全能挑战赛](https://octathlon.wendystars.com/decathlon/leaderboard/)
- [Agent Arena Index / Arena.ai](https://arena.ai/leaderboard/agent) 与 [lmarena-ai/leaderboard-dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset)
- [亿模亿样 ArenaOfBias](https://gallery.arenaofbias.icu/#/leaderboard/curated)
- 致谢 [781316853/llm-benchmark](https://github.com/781316853/llm-benchmark) 提供的架构启发与早期思路
