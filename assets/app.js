// BenchMix 前端：加载各榜单数据，支持自定义权重、预设和最低覆盖过滤。
//
// 计分方法：
// - zscore：C¹ 平移 Box-Cox 偏态矫正（主流池 p05–p95，λ_j ∈ [0, 1]）+ Huber-IRLS 联合潜因子
//   跨榜校准 + 实证留一法噪声 τ_j^LOO + 隐式虚位配平（单因子校准 EAP + 同模型跨档残差迁移）。
//   存在有效同模型跨档供体时在表内以弱化斜体展示跨档预测分及来源悬停提示；纯虚位补位仍显示 —。
// - minmax：传统线性拉伸（每档截断到 [0, 100]），缺测项经逆平移 Box-Cox 映射至虚拟原始分后再 Min-Max 归一，仅供对照。
// - 双路独立校准：致知在 UI 保持单列单滑块，内部自动按 60% Agentic + 40% 推理拆分为双路独立校准并按比例计入覆盖（0.6 / 0.4）。
//
// 模型对齐：先走与 scripts/common.py 一致的规范化（保留日期数字、补全 Claude/GPT 前缀），
// 再查 config/model_aliases.json。严格按 (model, effort) 独立计分，绝不跨显式档位混分；
// 若某榜单对某模型仅测了单一未标注配置（该榜单无任何显式档位行），则归并到该模型覆盖最广的
// 旗舰高推理档位（high/xhigh/max，平局取更高档），并存显式档位时的未标注行保持独立不覆盖。
// 默认最低覆盖为 5 个榜单，同时过滤档位和模型。
// 主行直接展示该模型得分最高的达标档位（及其真实档位徽标、综合分、各榜分、覆盖数），
// 仅当同一模型有 >= 2 个达标档位时才显示展开箭头，展开首行与主行 100% 一致。

const STORAGE_KEY = "benchmix_state_v3";
const DEFAULT_MIN_COVERAGE = 5;
const MAX_WEIGHT = 30;
const ANCHOR_MIN_BENCHMARKS = 3;
const ANCHOR_MIN_POOL = 5;
const BOXCOX_LAMBDA_STEP = 0.05;
const BOXCOX_LAMBDA_PRIOR = 0.25;
const FACTOR_HUBER_DELTA = 2.0;
const FACTOR_RIDGE_N0 = 3.0;
const FACTOR_MAX_ITER = 50;
const FACTOR_TOL = 1e-5;
const FACTOR_Z_CLAMP = 3.5;
const FACTOR_TAU_MIN = 0.15;
const FACTOR_TAU_MAX = 1.5;
const FACTOR_PREC_TAU_FLOOR = 0.25;
const IMPUTE_DONOR_MIN_OBS = 2;
const IMPUTE_DONOR_LAMBDA = 2.0;
const IMPUTE_RHO_MIN_OBS = 4;
const IMPUTE_RHO_MIN_PAIRS = 10;
const IMPUTE_RHO_RIDGE = 20 * 0.12;
const IMPUTE_RHO_MAX = 0.85;
const IMPUTE_RESID_CLAMP = 1.5;

// 双路独立校准配置：UI 保持单列与单滑块，内部将权重与覆盖按固定比例拆分为双路独立校准。
const BENCH_SUBCHANNELS = {
  zhizhi: [
    { id: "zhizhi_agentic", key: "agentic", label: "Agentic", tag: "A", ratio: 0.6 },
    { id: "zhizhi_logic", key: "logic", label: "推理", tag: "R", ratio: 0.4 },
  ],
};

const BENCH_COLORS = {
  terminal_bench_41: "#4f46e5",
  frontiercode_2_0: "#2563eb",
  swesweep: "#0ea5e9",
  modeldial_coding: "#06b6d4",
  hle_diamond: "#7c3aed",
  terminal_bench_science_01: "#a855f7",
  zhizhi: "#ec4899",
  octathlon: "#f59e0b",
  agent_arena: "#10b981",
  arenaofbias_curated: "#14b8a6",
};
const BENCH_COLOR_FALLBACK = [
  "#4f46e5",
  "#2563eb",
  "#0ea5e9",
  "#06b6d4",
  "#7c3aed",
  "#a855f7",
  "#ec4899",
  "#f59e0b",
  "#10b981",
  "#14b8a6",
];

const BENCH_UI_META = {
  terminal_bench_41: { shortName: "TB 4.1", colWeight: 0.92, categoryLabel: "编程开发" },
  frontiercode_2_0: { shortName: "FrontierCode", colWeight: 1.15, categoryLabel: "编程开发" },
  swesweep: { shortName: "SWE-sweep", colWeight: 1.06, categoryLabel: "编程开发" },
  modeldial_coding: { shortName: "ModelDial", colWeight: 1.02, categoryLabel: "编程开发" },
  hle_diamond: { shortName: "HLE-D", colWeight: 0.88, categoryLabel: "知识推理" },
  terminal_bench_science_01: { shortName: "TB-Sci", colWeight: 0.88, categoryLabel: "科学研究" },
  zhizhi: { shortName: "致知", colWeight: 0.84, categoryLabel: "综合实践" },
  octathlon: { shortName: "十项全能", colWeight: 0.98, categoryLabel: "综合实践" },
  agent_arena: { shortName: "Agent Arena", colWeight: 1.25, categoryLabel: "人类盲评" },
  arenaofbias_curated: { shortName: "亿模亿样", colWeight: 1.02, categoryLabel: "前端盲评" },
};

const CATEGORY_LABELS = {
  "coding-agent": "编程开发",
  "knowledge-reasoning": "知识推理",
  "science-agent": "科学研究",
  "general-agent": "综合实践",
  "human-arena": "人类盲评",
  "frontend-arena": "前端盲评",
};

const VENDOR_COLORS = {
  OpenAI: "#10a37f",
  Anthropic: "#d97757",
  Google: "#2563eb",
  DeepSeek: "#4f46e5",
  Alibaba: "#f97316",
  "Z.ai": "#0891b2",
  MiniMax: "#e11d48",
  "Moonshot AI": "#1e293b",
  xAI: "#0f172a",
  Meta: "#0284c7",
  Mistral: "#ea580c",
  Tencent: "#1d4ed8",
  Xiaomi: "#ff6700",
  StepFun: "#7c3aed",
  Amazon: "#d97706",
  "Thinking Machines Lab": "#6366f1",
  Reflection: "#059669",
};

const FEATURED_VENDORS = [
  { id: "all", label: "全部" },
  { id: "OpenAI", label: "OpenAI" },
  { id: "Anthropic", label: "Anthropic" },
  { id: "Google", label: "Google" },
  { id: "DeepSeek", label: "DeepSeek" },
  { id: "Z.ai", label: "Z.ai" },
  { id: "MiniMax", label: "MiniMax" },
  { id: "other", label: "其他" },
];
const FEATURED_VENDOR_IDS = new Set(
  FEATURED_VENDORS.filter((v) => v.id !== "all" && v.id !== "other").map((v) => v.id)
);

const EFFORT_CANON = {
  none: "none",
  minimal: "minimal",
  min: "minimal",
  low: "low",
  medium: "medium",
  med: "medium",
  high: "high",
  "高": "high",
  xhigh: "xhigh",
  "x-high": "xhigh",
  extrahigh: "xhigh",
  extra: "xhigh",
  "极高": "xhigh",
  max: "max",
  ultra: "ultra",
  ultracode: "ultracode",
  persistent: "persistent",
};

// Google Gemini 4 xhigh-tier models use minimal/low/medium/high/xhigh with no `max` tier.
const GEMINI_XHIGH_ONLY_MODELS = new Set([
  "gemini 4 neon",
  "gemini 4 helium",
  "gemini 4 hydrogen",
]);

const FLAGSHIP_EFFORTS = new Set(["high", "xhigh", "max"]);

const PRESETS = {
  balanced: {
    label: "均衡全能",
    weights: {
      terminal_bench_41: 12,
      frontiercode_2_0: 12,
      swesweep: 10,
      modeldial_coding: 11,
      hle_diamond: 13,
      terminal_bench_science_01: 11,
      zhizhi: 10,
      octathlon: 14,
      agent_arena: 13,
      arenaofbias_curated: 11,
    },
  },
  coding: {
    label: "纯编程 Agent",
    weights: {
      terminal_bench_41: 18,
      frontiercode_2_0: 18,
      swesweep: 16,
      modeldial_coding: 16,
      hle_diamond: 3,
      terminal_bench_science_01: 3,
      zhizhi: 3,
      octathlon: 6,
      agent_arena: 4,
      arenaofbias_curated: 3,
    },
  },
  reasoning: {
    label: "硬核推理",
    weights: {
      terminal_bench_41: 4,
      frontiercode_2_0: 4,
      swesweep: 3,
      modeldial_coding: 3,
      hle_diamond: 18,
      terminal_bench_science_01: 16,
      zhizhi: 16,
      octathlon: 8,
      agent_arena: 4,
      arenaofbias_curated: 3,
    },
  },
  community: {
    label: "社区口碑",
    weights: {
      terminal_bench_41: 4,
      frontiercode_2_0: 4,
      swesweep: 3,
      modeldial_coding: 3,
      hle_diamond: 4,
      terminal_bench_science_01: 3,
      zhizhi: 3,
      octathlon: 8,
      agent_arena: 18,
      arenaofbias_curated: 18,
    },
  },
  equal: {
    label: "等权十项",
    weights: {
      terminal_bench_41: 10,
      frontiercode_2_0: 10,
      swesweep: 10,
      modeldial_coding: 10,
      hle_diamond: 10,
      terminal_bench_science_01: 10,
      zhizhi: 10,
      octathlon: 10,
      agent_arena: 10,
      arenaofbias_curated: 10,
    },
  },
};

let BENCHMARKS = [];
let DATA = {};
let MODEL_ALIASES = {};
let REGISTRY = null;
let STATS = null;
let IMPUTATION_CACHE = { registry: null, stats: null, byKey: new Map() };

let state = {
  weights: {},
  enabled: {},
  sortKey: "composite",
  sortDir: "desc",
  method: "zscore",
  expanded: {},
  weightsPanelOpen: false,
  minCoverage: DEFAULT_MIN_COVERAGE,
  preset: "balanced",
};

const uiFilter = {
  query: "",
  vendor: "all",
  heatmap: false,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function escapeHTML(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function loadJSON(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

function loadStateFromURL() {
  const hash = location.hash.replace(/^#/, "");
  if (!hash) return null;
  try {
    return JSON.parse(decodeURIComponent(atob(hash)));
  } catch (e) {
    return null;
  }
}

function loadStateFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function persistState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    const encoded = btoa(encodeURIComponent(JSON.stringify(state)));
    history.replaceState(null, "", `#${encoded}`);
  } catch (e) {
    /* ignore quota / encoding issues */
  }
}

function parseWeight(value, fallback = 0) {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return clamp(Math.round(num), 0, MAX_WEIGHT);
}

function defaultWeight(bench) {
  return parseWeight(PRESETS.balanced.weights[bench.id] ?? bench.default_weight ?? 10, 10);
}

function parseMinCoverage(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_MIN_COVERAGE;
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_MIN_COVERAGE;
  return clamp(Math.round(num), 0, BENCHMARKS.length);
}

function applyDefaultState() {
  state.weights = {};
  state.enabled = {};
  state.sortKey = "composite";
  state.sortDir = "desc";
  state.method = "zscore";
  state.expanded = {};
  state.weightsPanelOpen = false;
  state.minCoverage = DEFAULT_MIN_COVERAGE;
  state.preset = "balanced";
  for (const b of BENCHMARKS) {
    state.weights[b.id] = defaultWeight(b);
    state.enabled[b.id] = true;
  }
}

function initState() {
  const fromURL = loadStateFromURL();
  const fromStorage = loadStateFromStorage();
  const base = fromURL || fromStorage || {};
  state.weights = { ...(base.weights || {}) };
  state.enabled = { ...(base.enabled || {}) };
  state.method = base.method === "minmax" ? "minmax" : "zscore";
  state.expanded = { ...(base.expanded || {}) };
  state.minCoverage = parseMinCoverage(base.minCoverage);
  state.preset = base.preset || "balanced";
  state.weightsPanelOpen = Boolean(base.weightsPanelOpen);
  state.sortKey = base.sortKey || "composite";
  state.sortDir = base.sortDir === "asc" ? "asc" : "desc";
  for (const b of BENCHMARKS) {
    state.weights[b.id] = parseWeight(state.weights[b.id], defaultWeight(b));
    if (!(b.id in state.enabled)) state.enabled[b.id] = true;
  }
  const validSortKeys = new Set(["composite", "coverage", "name"]);
  for (const b of BENCHMARKS) {
    if (state.enabled[b.id]) validSortKeys.add(b.id);
  }
  if (!validSortKeys.has(state.sortKey)) {
    state.sortKey = "composite";
    state.sortDir = "desc";
  }
}

function resetToDefaults() {
  applyDefaultState();
  uiFilter.query = "";
  uiFilter.vendor = "all";
  uiFilter.heatmap = false;
  const searchInput = document.getElementById("search-input");
  if (searchInput) searchInput.value = "";
  const searchClear = document.getElementById("search-clear");
  if (searchClear) searchClear.classList.add("hidden");
  syncHeatmapState();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    /* ignore quota / private-mode issues */
  }
  history.replaceState(null, "", location.pathname + location.search);
  applyWeightsPanelState();
  renderPresetBar();
  renderVendorChips();
  renderPanel();
  renderTable();
}

function normalizeEffort(value) {
  if (value === null || value === undefined) return null;
  let text = String(value).trim();
  if (!text) return null;
  text = text.replace(/,?\s*default fallback/gi, "").replace(/~?\s*estimated/gi, "").trim();
  const key = text.toLowerCase().replace(/[\s_]+/g, "");
  if (EFFORT_CANON[key]) return EFFORT_CANON[key];
  const first = text.split(/[,/|]/)[0].trim().toLowerCase().replace(/[\s_]+/g, "");
  return EFFORT_CANON[first] || null;
}

function extractEffortFromRow(row) {
  const extraEffort = normalizeEffort(row && row.extra && row.extra.effort);
  if (extraEffort) return extraEffort;
  const raw = String((row && row.model) || "");
  const matches = [...raw.matchAll(/\(([^)]*)\)/g)];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const effort = normalizeEffort(matches[i][1]);
    if (effort) return effort;
  }
  return null;
}

function canonicalizeName(name, vendor) {
  let text = String(name || "");
  text = text.replace(/\(([^)]*)\)/g, (_, inner) => {
    const token = String(inner).trim();
    if (normalizeEffort(token)) return " ";
    if (/^\d{4}(\d{2})?(\d{2})?$/.test(token)) {
      const date = token.length === 6 ? token.slice(2) : token;
      return ` ${date} `;
    }
    if (/^\d+(\.\d+)?B(-A\d+(\.\d+)?B)?$/i.test(token) || /^(nvfp4|fp8|fp16|int8|int4)$/i.test(token)) {
      return " ";
    }
    return ` ${token} `;
  });
  text = text.replace(/[_/]+/g, " ").replace(/\s+/g, " ").trim();

  const deepseek = text.replace(/-/g, " ").match(/^DeepSeek\s*V?4\.1\s*Flash(?:\s*(?:20)?(\d{4}|\d{6}))?$/i);
  if (deepseek) {
    let date = deepseek[1] || "";
    if (date.length === 6) date = date.slice(2);
    text = "DeepSeek V4.1 Flash" + (date ? ` ${date}` : "");
  } else {
    const seed = text.replace(/-/g, " ").match(/^(?:Doubao\s*)?Seed\s*2\.1\s*Pro(?:\s*(?:20)?(\d{4}|\d{6}))?$/i);
    if (seed) {
      let date = seed[1] || "";
      if (date.length === 6) date = date.slice(2);
      text = "Seed 2.1 Pro" + (date ? ` ${date}` : "");
    } else {
      text = text.replace(/-/g, " ").replace(/\s+/g, " ").trim();
    }
  }

  text = text.replace(/^GPT\s+(\d)/i, "GPT-$1");
  text = text.replace(/^SWE\s+(\d)/i, "SWE-$1");
  if (/^(Fable|Opus|Sonnet|Haiku|Mythos)\s+/i.test(text) && !/^Claude\s+/i.test(text)) {
    text = `Claude ${text}`;
  }
  const lower = text.toLowerCase();
  const displayMap = {
    "gemini helium": "Gemini 4 Helium",
    "inkling small 2": "Inkling 2 Small",
    "muse wonder": "Muse Wonder 1.0",
    "amazon ergo": "Amazon Ergo 1.0",
    ergo: "Amazon Ergo 1.0",
    "nvidia nemotron 3 ultra": "Nemotron 3 Ultra",
    "tencent hy4": "Hy4",
    hy4: "Hy4",
    "qwen 4 max": "Qwen4 Max",
    beam: "Beam 1.0",
  };
  return displayMap[lower] || text;
}

function normalizeKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

function resolveCanonicalName(rawName, vendor) {
  const canonical = canonicalizeName(rawName, vendor);
  const key = normalizeKey(canonical);
  if (MODEL_ALIASES && MODEL_ALIASES[key]) return MODEL_ALIASES[key];
  return canonical;
}

function effortRank(effort) {
  const order = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "ultracode", "persistent"];
  const idx = order.indexOf(effort);
  return idx === -1 ? -1 : idx;
}

function normalizeVendorEffort(canonicalDisplay, effort) {
  if (effort === "max" && GEMINI_XHIGH_ONLY_MODELS.has(String(canonicalDisplay || "").trim().toLowerCase())) {
    return "xhigh";
  }
  return effort;
}

const UNLABELED_EFFORT = "__unlabeled__";

function getSubchannels(benchId) {
  return BENCH_SUBCHANNELS[benchId] || null;
}

function getScoringChannels(benchmarks) {
  const channels = [];
  for (let i = 0; i < benchmarks.length; i += 1) {
    const b = benchmarks[i];
    const subs = getSubchannels(b.id);
    if (subs) {
      for (let j = 0; j < subs.length; j += 1) {
        channels.push({ ...subs[j], parentId: b.id, bench: b });
      }
    } else {
      channels.push({
        id: b.id,
        key: null,
        label: b.name,
        tag: "",
        ratio: 1,
        parentId: b.id,
        bench: b,
      });
    }
  }
  return channels;
}

function roundCoverage(cov) {
  return Math.round(cov * 100) / 100;
}

function formatCoverage(cov) {
  const rounded = Math.round(cov * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function computeFractionalUiCoverage(scoresByBench, benchmarks) {
  let cov = 0;
  for (let i = 0; i < benchmarks.length; i += 1) {
    const b = benchmarks[i];
    const subs = getSubchannels(b.id);
    if (subs) {
      for (let j = 0; j < subs.length; j += 1) {
        const v = scoresByBench[subs[j].id];
        if (v !== undefined && Number.isFinite(v)) cov += subs[j].ratio;
      }
    } else {
      const v = scoresByBench[b.id];
      if (v !== undefined && Number.isFinite(v)) cov += 1;
    }
  }
  return roundCoverage(cov);
}

function buildUnifiedTable() {
  const registry = new Map();
  for (const b of BENCHMARKS) {
    const d = DATA[b.id];
    if (!d || !Array.isArray(d.models)) continue;
    const subs = getSubchannels(b.id);
    for (const row of d.models) {
      if (row.score === null || row.score === undefined) continue;
      const canonicalDisplay = resolveCanonicalName(row.model, row.vendor);
      const key = normalizeKey(canonicalDisplay);
      if (!key) continue;
      const effort = normalizeVendorEffort(canonicalDisplay, extractEffortFromRow(row)) || UNLABELED_EFFORT;
      if (!registry.has(key)) {
        registry.set(key, {
          displayName: canonicalDisplay,
          vendor: row.vendor || "",
          tiers: new Map(), // effort -> { [channelId]: maxScoreWithinThatEffort }
          tierMeta: new Map(), // effort -> { [benchId]: metadata }
        });
      }
      const entry = registry.get(key);
      if (!entry.vendor && row.vendor) entry.vendor = row.vendor;
      if (!entry.tiers.has(effort)) entry.tiers.set(effort, {});
      if (!entry.tierMeta.has(effort)) entry.tierMeta.set(effort, {});
      const scoresByBench = entry.tiers.get(effort);
      const metaByBench = entry.tierMeta.get(effort);

      if (subs) {
        const extra = row.extra || {};
        let foundSubScore = false;
        for (let sIdx = 0; sIdx < subs.length; sIdx += 1) {
          const sub = subs[sIdx];
          const val = extra[sub.key];
          if (typeof val === "number" && Number.isFinite(val)) {
            foundSubScore = true;
            if (!(sub.id in scoresByBench) || val > scoresByBench[sub.id]) {
              scoresByBench[sub.id] = val;
              if (sub.key === "agentic") {
                metaByBench[b.id] = {
                  observed: typeof extra.observed === "number" && Number.isFinite(extra.observed) ? extra.observed : null,
                  totalTasks: typeof extra.total_tasks === "number" && Number.isFinite(extra.total_tasks) ? extra.total_tasks : null,
                };
              }
            }
          }
        }
        if (!foundSubScore && typeof row.score === "number" && Number.isFinite(row.score)) {
          for (let sIdx = 0; sIdx < subs.length; sIdx += 1) {
            const sub = subs[sIdx];
            if (!(sub.id in scoresByBench) || row.score > scoresByBench[sub.id]) {
              scoresByBench[sub.id] = row.score;
            }
          }
        }
      } else if (!(b.id in scoresByBench) || row.score > scoresByBench[b.id]) {
        scoresByBench[b.id] = row.score;
      }
    }
  }

  // Attach single-entry unlabeled benchmark/subchannel scores ONLY when that channel has zero
  // explicit-effort rows for the model, moving them onto the model's primary flagship tier (high/xhigh/max).
  const subchannelParentById = {};
  for (const [parentId, subs] of Object.entries(BENCH_SUBCHANNELS)) {
    for (const sub of subs) subchannelParentById[sub.id] = parentId;
  }

  for (const entry of registry.values()) {
    const unlabeled = entry.tiers.get(UNLABELED_EFFORT);
    if (!unlabeled) continue;
    const unlabeledMeta = entry.tierMeta.get(UNLABELED_EFFORT) || {};
    const explicitChannels = new Set();
    const flagshipCandidates = [];
    for (const [effort, scoresByBench] of entry.tiers.entries()) {
      if (effort === UNLABELED_EFFORT) continue;
      for (const chId of Object.keys(scoresByBench)) explicitChannels.add(chId);
      if (FLAGSHIP_EFFORTS.has(effort)) {
        flagshipCandidates.push({
          effort,
          count: computeFractionalUiCoverage(scoresByBench, BENCHMARKS),
        });
      }
    }
    if (!flagshipCandidates.length) continue;
    const loneChannels = Object.entries(unlabeled).filter(([chId]) => !explicitChannels.has(chId));
    if (!loneChannels.length) continue;
    flagshipCandidates.sort((a, b) => b.count - a.count || effortRank(b.effort) - effortRank(a.effort));
    const targetEffort = flagshipCandidates[0].effort;
    const targetScores = entry.tiers.get(targetEffort);
    const targetMeta = entry.tierMeta.get(targetEffort);
    for (const [chId, score] of loneChannels) {
      targetScores[chId] = score;
      delete unlabeled[chId];
      const parentId = subchannelParentById[chId];
      if (parentId && unlabeledMeta[parentId] && !targetMeta[parentId]) {
        targetMeta[parentId] = unlabeledMeta[parentId];
      }
    }
    if (Object.keys(unlabeled).length === 0) {
      entry.tiers.delete(UNLABELED_EFFORT);
      entry.tierMeta.delete(UNLABELED_EFFORT);
    }
  }

  return registry;
}

function median(values) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function meanStd(values) {
  if (!values.length) return { mean: 0, sd: 0 };
  const mean = values.reduce((a, c) => a + c, 0) / values.length;
  const variance = values.reduce((a, c) => a + (c - mean) ** 2, 0) / values.length;
  return { mean, sd: Math.sqrt(variance) };
}

function quantileSorted(sorted, p) {
  if (!sorted.length) return 0;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

function shiftedBoxCox(u, lam) {
  if (u < 0) return u;
  if (Math.abs(lam) < 1e-6) return Math.log1p(u);
  return (Math.pow(1 + u, lam) - 1) / lam;
}

function invShiftedBoxCox(y, bcLo, bcScale, bcLam) {
  const scale = bcScale > 0 ? bcScale : 1;
  if (!Number.isFinite(y)) return bcLo;
  if (y < 0) return bcLo + y * scale;
  if (Math.abs(bcLam) < 1e-6) {
    const u = Math.expm1(y);
    return Number.isFinite(u) ? bcLo + u * scale : Number.POSITIVE_INFINITY;
  }
  const base = bcLam * y + 1;
  if (base <= 0) return bcLo;
  const u = Math.pow(base, 1 / bcLam) - 1;
  return Number.isFinite(u) ? bcLo + u * scale : Number.POSITIVE_INFINITY;
}

function fitShiftedBoxCox(values) {
  if (!values.length) return { lo: 0, scale: 1, lam: 1 };
  const sorted = values.slice().sort((a, b) => a - b);
  let lo = quantileSorted(sorted, 0.05);
  let hi = quantileSorted(sorted, 0.95);
  if (hi <= lo) {
    lo = sorted[0];
    hi = sorted[sorted.length - 1];
  }
  const scale = hi > lo ? (hi - lo) / 10 : 1;
  if (sorted.length < 3 || hi <= lo) return { lo, scale, lam: 1 };

  const uVals = sorted.map((v) => (v - lo) / scale);
  const n = uVals.length;
  let bestLam = 1;
  let bestScore = -Infinity;
  const steps = Math.round(1 / BOXCOX_LAMBDA_STEP);
  for (let step = 0; step <= steps; step += 1) {
    const lam = Number((step * BOXCOX_LAMBDA_STEP).toFixed(2));
    const tVals = uVals.map((u) => shiftedBoxCox(u, lam));
    const { sd } = meanStd(tVals);
    if (sd <= 1e-9) continue;
    let jacobian = 0;
    for (let i = 0; i < n; i += 1) {
      if (uVals[i] >= 0) jacobian += Math.log1p(uVals[i]);
    }
    const score =
      -n * Math.log(sd) +
      (lam - 1) * jacobian -
      BOXCOX_LAMBDA_PRIOR * (lam - 1) * (lam - 1);
    if (score > bestScore) {
      bestScore = score;
      bestLam = lam;
    }
  }
  return { lo, scale, lam: bestLam };
}

function transformRawScore(raw, stat) {
  const u = (raw - stat.bcLo) / (stat.bcScale || 1);
  return shiftedBoxCox(u, stat.bcLam);
}

function calibratedZScore(raw, stat) {
  if (!stat || stat.max <= stat.min) return 0;
  const y = transformRawScore(raw, stat);
  const a = stat.factorA > 1e-9 ? stat.factorA : 1;
  const b = Number.isFinite(stat.factorB) ? stat.factorB : 0;
  return clamp((y - b) / a, -FACTOR_Z_CLAMP, FACTOR_Z_CLAMP);
}

function minmaxScore(raw, stat) {
  if (!stat || stat.max <= stat.min) return 50;
  return clamp(((raw - stat.min) / (stat.max - stat.min)) * 100, 0, 100);
}

function computeStatsByBenchmark(registry) {
  // Build one best raw score per (model, scoring channel) so multi-effort models don't skew scale stats.
  const channels = getScoringChannels(BENCHMARKS);
  const benchIds = channels.map((c) => c.id);
  const bestByModel = [];
  for (const entry of registry.values()) {
    const best = {};
    for (const scoresByBench of entry.tiers.values()) {
      for (const [channelId, v] of Object.entries(scoresByBench)) {
        if (v !== undefined && Number.isFinite(v) && (!(channelId in best) || v > best[channelId])) {
          best[channelId] = v;
        }
      }
    }
    const count = computeFractionalUiCoverage(best, BENCHMARKS);
    if (count > 0) bestByModel.push({ best, count });
  }

  // Stage 1: Fit C¹ Shifted Box-Cox (p05–p95, λ_j ∈ [0, 1]) & Min-Max scale on mainstream anchors.
  const stats = {};
  for (const ch of channels) {
    const allValues = [];
    const mainstreamValues = [];
    for (const m of bestByModel) {
      if (ch.id in m.best) {
        allValues.push(m.best[ch.id]);
        if (m.count >= ANCHOR_MIN_BENCHMARKS - 1e-9) mainstreamValues.push(m.best[ch.id]);
      }
    }
    if (!allValues.length) {
      stats[ch.id] = {
        min: 0,
        max: 0,
        bcLo: 0,
        bcScale: 1,
        bcLam: 1,
        factorA: 1,
        factorB: 0,
        tau: 0.4,
        tauLOO: 0.4,
        overlapCount: 0,
      };
      continue;
    }
    const min = Math.min(...allValues);
    const max = Math.max(...allValues);
    const scaleValues = mainstreamValues.length >= ANCHOR_MIN_POOL ? mainstreamValues : allValues;
    const bc = fitShiftedBoxCox(scaleValues);
    const transformed = scaleValues.map((v) => shiftedBoxCox((v - bc.lo) / (bc.scale || 1), bc.lam));
    const { mean: tMean, sd: tSd } = meanStd(transformed);

    stats[ch.id] = {
      min,
      max,
      bcLo: bc.lo,
      bcScale: bc.scale,
      bcLam: bc.lam,
      factorA: tSd > 1e-6 ? tSd : 1,
      factorB: tMean,
      tau: 0.4,
      tauLOO: 0.4,
      overlapCount: mainstreamValues.length,
    };
  }

  // Stage 2: Huber-IRLS Joint Latent-Factor calibration T_{λ_j}(x_{ij}) ≈ a_j θ_i + b_j.
  const mainstreamPool = bestByModel.filter((m) => m.count >= ANCHOR_MIN_BENCHMARKS - 1e-9);
  const anchorPool =
    mainstreamPool.length >= ANCHOR_MIN_POOL
      ? mainstreamPool
      : bestByModel.filter((m) => m.count >= 2 - 1e-9);
  const nModels = anchorPool.length;

  if (nModels >= 3) {
    const Y = anchorPool.map((m) => {
      const row = {};
      for (const j of benchIds) {
        if (j in m.best && stats[j] && stats[j].max > stats[j].min) {
          row[j] = transformRawScore(m.best[j], stats[j]);
        }
      }
      return row;
    });

    const a = {};
    const b = {};
    const marginalSd = {};
    const residSd = {};
    const tau = {};
    for (const j of benchIds) {
      const arr = [];
      for (let i = 0; i < nModels; i += 1) {
        if (j in Y[i]) arr.push(Y[i][j]);
      }
      if (arr.length >= 2) {
        const { mean, sd } = meanStd(arr);
        b[j] = mean;
        a[j] = sd > 1e-6 ? sd : 1;
      } else {
        b[j] = stats[j].factorB;
        a[j] = stats[j].factorA;
      }
      marginalSd[j] = a[j];
      residSd[j] = a[j] * 0.4;
      tau[j] = 0.4;
    }

    const theta = new Array(nModels).fill(0);
    for (let i = 0; i < nModels; i += 1) {
      let sum = 0;
      let cnt = 0;
      for (const j of benchIds) {
        if (j in Y[i]) {
          sum += (Y[i][j] - b[j]) / a[j];
          cnt += 1;
        }
      }
      theta[i] = cnt > 0 ? sum / cnt : 0;
    }

    for (let iter = 0; iter < FACTOR_MAX_ITER; iter += 1) {
      let maxChange = 0;

      for (const j of benchIds) {
        let sw = 0;
        let st = 0;
        let sy = 0;
        const pts = [];
        for (let i = 0; i < nModels; i += 1) {
          if (!(j in Y[i])) continue;
          const y = Y[i][j];
          const pred = a[j] * theta[i] + b[j];
          const r = Math.abs(y - pred) / Math.max(residSd[j], 1e-6);
          const w = r <= FACTOR_HUBER_DELTA ? 1 : FACTOR_HUBER_DELTA / r;
          sw += w;
          st += w * theta[i];
          sy += w * y;
          pts.push([theta[i], y, w]);
        }
        if (sw < 3) continue;
        const mt = st / sw;
        const my = sy / sw;
        let covTY = 0;
        let varT = 0;
        for (let p = 0; p < pts.length; p += 1) {
          const [th, y, w] = pts[p];
          covTY += w * (th - mt) * (y - my);
          varT += w * (th - mt) * (th - mt);
        }
        if (varT > 1e-8) {
          const olsA = covTY / varT;
          const shrink = sw / (sw + FACTOR_RIDGE_N0);
          const aNew = shrink * olsA + (1 - shrink) * marginalSd[j];
          if (aNew > 1e-6) {
            const bNew = my - aNew * mt;
            maxChange = Math.max(maxChange, Math.abs(aNew - a[j]), Math.abs(bNew - b[j]));
            a[j] = aNew;
            b[j] = bNew;
          }
        }
        let s2 = 0;
        for (let p = 0; p < pts.length; p += 1) {
          const [th, y] = pts[p];
          const diff = y - (a[j] * th + b[j]);
          s2 += diff * diff;
        }
        residSd[j] = Math.sqrt(s2 / Math.max(1, pts.length - 2));
        tau[j] = clamp(residSd[j] / Math.max(a[j], 1e-6), FACTOR_TAU_MIN, FACTOR_TAU_MAX);
      }

      for (let i = 0; i < nModels; i += 1) {
        let num = 0;
        let den = 0;
        for (const j of benchIds) {
          if (!(j in Y[i])) continue;
          const z = (Y[i][j] - b[j]) / a[j];
          const t = Math.max(tau[j], FACTOR_PREC_TAU_FLOOR);
          const r = Math.abs(z - theta[i]) / t;
          const w = (1 / (t * t)) * (r <= FACTOR_HUBER_DELTA ? 1 : FACTOR_HUBER_DELTA / r);
          num += w * z;
          den += w;
        }
        if (den > 0) {
          const thNew = num / den;
          maxChange = Math.max(maxChange, Math.abs(thNew - theta[i]));
          theta[i] = thNew;
        }
      }

      const { mean: mt, sd: st } = meanStd(theta);
      if (st > 1e-6) {
        for (let i = 0; i < nModels; i += 1) theta[i] = (theta[i] - mt) / st;
        for (const j of benchIds) {
          b[j] += a[j] * mt;
          a[j] *= st;
          tau[j] = clamp(residSd[j] / Math.max(a[j], 1e-6), FACTOR_TAU_MIN, FACTOR_TAU_MAX);
        }
      }

      if (maxChange < FACTOR_TOL && iter >= 5) break;
    }

    for (const j of benchIds) {
      stats[j].factorA = a[j];
      stats[j].factorB = b[j];
      stats[j].tau = tau[j];
    }

    // Stage 3: Empirical leave-one-benchmark-out RMSE (τ_j^LOO) for calibrated Z-Score channels.
    const zLooSumSq = {};
    const zLooCnt = {};
    for (const j of benchIds) {
      zLooSumSq[j] = 0;
      zLooCnt[j] = 0;
    }
    for (const m of anchorPool) {
      const obs = benchIds.filter((j) => j in m.best && stats[j] && stats[j].max > stats[j].min);
      if (obs.length < 3) continue;
      const zVals = obs.map((j) => calibratedZScore(m.best[j], stats[j]));
      let zSum = 0;
      for (let idx = 0; idx < obs.length; idx += 1) {
        zSum += zVals[idx];
      }
      const denom = obs.length - 1;
      for (let idx = 0; idx < obs.length; idx += 1) {
        const j = obs[idx];
        const zDiff = zVals[idx] - (zSum - zVals[idx]) / denom;
        zLooSumSq[j] += zDiff * zDiff;
        zLooCnt[j] += 1;
      }
    }
    for (const j of benchIds) {
      stats[j].tauLOO =
        zLooCnt[j] > 0
          ? clamp(Math.sqrt(zLooSumSq[j] / zLooCnt[j]), FACTOR_TAU_MIN, FACTOR_TAU_MAX)
          : stats[j].tau;
    }
  }

  return stats;
}

function getEnabledBenchmarks() {
  return BENCHMARKS.filter((b) => state.enabled[b.id]);
}

function getActiveBenchmarks(enabledBenchmarks) {
  return enabledBenchmarks.filter((b) => (Number(state.weights[b.id]) || 0) > 0);
}

function resolveChannelRawScore(scoresByBench, ch) {
  let raw = scoresByBench[ch.id];
  if (raw === undefined && ch.parentId !== ch.id) {
    const subs = getSubchannels(ch.parentId);
    let anySubPresent = false;
    if (subs) {
      for (let sIdx = 0; sIdx < subs.length; sIdx += 1) {
        const sv = scoresByBench[subs[sIdx].id];
        if (sv !== undefined && Number.isFinite(sv)) {
          anySubPresent = true;
          break;
        }
      }
    }
    if (!anySubPresent) raw = scoresByBench[ch.parentId];
  }
  return raw !== undefined && Number.isFinite(raw) ? raw : null;
}

function computeEapFromArrays(obsFlags, zArr, precArr, excludeIdx) {
  let num = 0;
  let precSum = 0;
  for (let k = 0; k < obsFlags.length; k += 1) {
    if (k === excludeIdx || !obsFlags[k]) continue;
    const p = precArr[k];
    if (p <= 0) continue;
    num += p * zArr[k];
    precSum += p;
  }
  if (precSum === 0) return { theta: 0, precSum: 0 };
  return { theta: num / (1 + precSum), precSum };
}

function clampPredictedRaw(raw, bench) {
  if (!Number.isFinite(raw)) return null;
  const hint = bench && bench.scale_hint;
  if (
    Array.isArray(hint) &&
    hint.length === 2 &&
    Number.isFinite(hint[0]) &&
    Number.isFinite(hint[1])
  ) {
    return clamp(raw, hint[0], hint[1]);
  }
  return Math.max(0, raw);
}

function formatEffortLabel(effort) {
  return effort === UNLABELED_EFFORT ? "未标注" : effort;
}

function computeDonorResidualForTier(
  modelTiers,
  targetEffort,
  targetRank,
  jIdx,
  precArr,
  tauSqArr,
  outDonors = null
) {
  const tauSqJ = tauSqArr[jIdx];
  if (tauSqJ <= 0) return null;
  let wNum = 0;
  let wDen = 0;
  for (let i = 0; i < modelTiers.length; i += 1) {
    const s = modelTiers[i];
    if (s.effort === targetEffort) continue;
    if (!s.obs[jIdx]) continue;
    // Guard #1: donor must have at least 2 other observed variance channels in E.
    if (s.varObsCount - 1 < IMPUTE_DONOR_MIN_OBS) continue;
    // Guard #2: leave-j-out donor EAP (never includes channel j).
    const { theta: thetaSJ, precSum: pSJ } = computeEapFromArrays(s.obs, s.z, precArr, jIdx);
    const w =
      Math.exp(-Math.abs(s.rank - targetRank) / IMPUTE_DONOR_LAMBDA) /
      (tauSqJ + 1 / (1 + pSJ));
    wNum += w * (s.z[jIdx] - thetaSJ);
    wDen += w;
    if (outDonors) {
      outDonors.push({
        effort: s.effort,
        raw: s.raw[jIdx],
        weight: w,
      });
    }
  }
  if (wDen <= 0) {
    if (outDonors) outDonors.length = 0;
    return null;
  }
  if (outDonors) {
    for (let i = 0; i < outDonors.length; i += 1) {
      outDonors[i].weightShare = outDonors[i].weight / wDen;
      delete outDonors[i].weight;
    }
    outDonors.sort(
      (a, b) =>
        b.weightShare - a.weightShare ||
        effortRank(b.effort) - effortRank(a.effort) ||
        b.raw - a.raw
    );
  }
  return wNum / wDen;
}

function buildImputationModel(registry, stats, enabledChannels) {
  const nCh = enabledChannels.length;
  const channelIds = new Array(nCh);
  const channelIndex = new Map();
  const ratios = new Float64Array(nCh);
  const tauSq = new Float64Array(nCh);
  const prec = new Float64Array(nCh);
  const hasVariance = new Uint8Array(nCh);
  const chStats = new Array(nCh);

  for (let c = 0; c < nCh; c += 1) {
    const ch = enabledChannels[c];
    channelIds[c] = ch.id;
    channelIndex.set(ch.id, c);
    ratios[c] = ch.ratio;
    const s = stats && stats[ch.id];
    chStats[c] = s || null;
    if (s && s.max > s.min && Number.isFinite(s.tauLOO) && s.tauLOO > 0) {
      hasVariance[c] = 1;
      tauSq[c] = s.tauLOO * s.tauLOO;
      prec[c] = 1 / tauSq[c];
    }
  }

  const key = channelIds.join("|");
  const modelTiersByKey = new Map();
  const models = [];

  if (registry) {
    for (const [modelKey, entry] of registry.entries()) {
      const tiers = [];
      for (const [effort, scoresByBench] of entry.tiers.entries()) {
        const obs = new Uint8Array(nCh);
        const rawVals = new Float64Array(nCh);
        const z = new Float64Array(nCh);
        const mm = new Float64Array(nCh);
        let varObsCount = 0;
        for (let c = 0; c < nCh; c += 1) {
          const raw = resolveChannelRawScore(scoresByBench, enabledChannels[c]);
          if (raw === null) {
            rawVals[c] = NaN;
            z[c] = NaN;
            mm[c] = NaN;
            continue;
          }
          obs[c] = 1;
          rawVals[c] = raw;
          z[c] = calibratedZScore(raw, chStats[c]);
          mm[c] = minmaxScore(raw, chStats[c]);
          if (hasVariance[c]) varObsCount += 1;
        }
        tiers.push({
          modelKey,
          effort,
          displayLabel: effort === UNLABELED_EFFORT ? "未标注" : effort,
          rank: effortRank(effort),
          scoresByBench,
          tierMeta: (entry.tierMeta && entry.tierMeta.get(effort)) || {},
          obs,
          raw: rawVals,
          z,
          mm,
          varObsCount,
          eap: 0,
          virtualZ: new Float64Array(nCh),
          virtualMM: new Float64Array(nCh),
          donorResiduals: new Float64Array(nCh),
          hasDonor: new Uint8Array(nCh),
          predictions: {},
        });
      }
      modelTiersByKey.set(modelKey, tiers);
      models.push({
        key: modelKey,
        displayName: entry.displayName,
        vendor: entry.vendor,
        tiers,
      });
    }
  }

  // Guard #3: Fit data-adaptive rho over observed cells where |(O_t ∩ E) \ {j}| >= 4 and a valid donor exists.
  let rhoNum = 0;
  let rhoDen = 0;
  let nPairs = 0;
  for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
    const tiers = models[mIdx].tiers;
    for (let tIdx = 0; tIdx < tiers.length; tIdx += 1) {
      const t = tiers[tIdx];
      if (t.varObsCount - 1 < IMPUTE_RHO_MIN_OBS) continue;
      for (let j = 0; j < nCh; j += 1) {
        if (!t.obs[j] || !hasVariance[j]) continue;
        const rDonor = computeDonorResidualForTier(tiers, t.effort, t.rank, j, prec, tauSq);
        if (rDonor === null) continue;
        const { theta: thetaTJ } = computeEapFromArrays(t.obs, t.z, prec, j);
        rhoNum += rDonor * (t.z[j] - thetaTJ);
        rhoDen += rDonor * rDonor;
        nPairs += 1;
      }
    }
  }
  const rho =
    nPairs >= IMPUTE_RHO_MIN_PAIRS
      ? clamp(rhoNum / (rhoDen + IMPUTE_RHO_RIDGE), 0, IMPUTE_RHO_MAX)
      : 0;

  // Guard #4: Precompute hidden virtual imputations for every tier and missing enabled channel.
  const tierMap = new Map();
  for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
    const tiers = models[mIdx].tiers;
    for (let tIdx = 0; tIdx < tiers.length; tIdx += 1) {
      const t = tiers[tIdx];
      const { theta: thetaT } = computeEapFromArrays(t.obs, t.z, prec, -1);
      t.eap = thetaT;
      const predictions = {};
      for (let c = 0; c < nCh; c += 1) {
        if (t.obs[c]) {
          t.virtualZ[c] = t.z[c];
          t.virtualMM[c] = t.mm[c];
          t.donorResiduals[c] = NaN;
          continue;
        }
        const donors = hasVariance[c] ? [] : null;
        const rDonor = hasVariance[c]
          ? computeDonorResidualForTier(tiers, t.effort, t.rank, c, prec, tauSq, donors)
          : null;
        if (rDonor !== null) {
          t.donorResiduals[c] = rDonor;
          t.hasDonor[c] = 1;
        } else {
          t.donorResiduals[c] = NaN;
        }
        const zHat =
          rDonor !== null
            ? clamp(
                thetaT + rho * clamp(rDonor, -IMPUTE_RESID_CLAMP, IMPUTE_RESID_CLAMP),
                -FACTOR_Z_CLAMP,
                FACTOR_Z_CLAMP
              )
            : clamp(thetaT, -FACTOR_Z_CLAMP, FACTOR_Z_CLAMP);
        t.virtualZ[c] = zHat;
        const s = chStats[c];
        if (hasVariance[c] && s) {
          const xHat = invShiftedBoxCox(s.factorA * zHat + s.factorB, s.bcLo, s.bcScale, s.bcLam);
          t.virtualMM[c] = minmaxScore(xHat, s);
          if (rDonor !== null && donors && donors.length > 0) {
            const predictedRaw = clampPredictedRaw(xHat, enabledChannels[c].bench);
            if (predictedRaw !== null) {
              predictions[channelIds[c]] = {
                predictedRaw,
                rawUnclamped: xHat,
                zHat,
                donors,
              };
            }
          }
        } else {
          t.virtualMM[c] = 50;
        }
      }
      t.predictions = predictions;
      tierMap.set(`${t.modelKey}\0${t.effort}`, t);
    }
  }

  return {
    key,
    channels: enabledChannels,
    channelIds,
    channelIndex,
    ratios,
    tauSq,
    prec,
    hasVariance,
    chStats,
    rho,
    nPairs,
    rhoNum,
    rhoDen,
    models,
    modelTiersByKey,
    tierMap,
  };
}

function getImputationModel(registry, stats, enabledChannels) {
  if (IMPUTATION_CACHE.registry !== registry || IMPUTATION_CACHE.stats !== stats) {
    IMPUTATION_CACHE = { registry, stats, byKey: new Map() };
  }
  const key = enabledChannels.map((c) => c.id).join("|");
  let model = IMPUTATION_CACHE.byKey.get(key);
  if (!model) {
    model = buildImputationModel(registry, stats, enabledChannels);
    IMPUTATION_CACHE.byKey.set(key, model);
  }
  return model;
}

function compositeFromScores(
  scoresByBench,
  activeBenchmarks,
  stats,
  totalActiveWeight,
  activeChannelsOverride = null,
  modelKey = null,
  effort = null,
  imputationModelOverride = null
) {
  const isMinmax = state.method === "minmax";
  const totalW = totalActiveWeight > 0 ? totalActiveWeight : 0;
  if (totalW <= 0) return { composite: null, coverage: 0 };

  const activeChannels = activeChannelsOverride || getScoringChannels(activeBenchmarks);
  if (!activeChannels.length) return { composite: null, coverage: 0 };

  let model = imputationModelOverride;
  if (!model && REGISTRY && stats === STATS) {
    const enabledChannels = getScoringChannels(getEnabledBenchmarks());
    model = getImputationModel(REGISTRY, stats, enabledChannels);
  }

  const cachedTier =
    model && modelKey !== null && effort !== null
      ? model.tierMap.get(`${modelKey}\0${effort}`)
      : null;

  if (cachedTier && cachedTier.scoresByBench === scoresByBench) {
    let weightedSum = 0;
    let weightTotal = 0;
    let coverage = 0;
    const vals = isMinmax ? cachedTier.virtualMM : cachedTier.virtualZ;
    let allInModel = true;
    for (let i = 0; i < activeChannels.length; i += 1) {
      const ch = activeChannels[i];
      const w = (Number(state.weights[ch.parentId]) || 0) * ch.ratio;
      if (w <= 0) continue;
      const cIdx = model.channelIndex.get(ch.id);
      if (cIdx === undefined) {
        allInModel = false;
        break;
      }
      weightedSum += vals[cIdx] * w;
      weightTotal += w;
      if (cachedTier.obs[cIdx]) coverage += ch.ratio;
    }
    if (allInModel) {
      coverage = roundCoverage(coverage);
      if (coverage <= 0 || weightTotal <= 0) return { composite: null, coverage: 0 };
      const mean = weightedSum / weightTotal;
      const composite = isMinmax ? clamp(mean, 0, 100) : clamp(50 + 15 * mean, 0, 100);
      return { composite, coverage };
    }
  }

  // Fallback for modified/synthetic score objects: compute EAP fresh while keeping model rho & donors.
  const eapChannels = model && model.channels.length ? model.channels : activeChannels;
  const nE = eapChannels.length;
  const obsE = new Uint8Array(nE);
  const zE = new Float64Array(nE);
  const precE = new Float64Array(nE);
  const tauSqE = new Float64Array(nE);
  for (let c = 0; c < nE; c += 1) {
    const ch = eapChannels[c];
    const s = stats && stats[ch.id];
    if (s && s.max > s.min && Number.isFinite(s.tauLOO) && s.tauLOO > 0) {
      tauSqE[c] = s.tauLOO * s.tauLOO;
      precE[c] = 1 / tauSqE[c];
    }
    const raw = resolveChannelRawScore(scoresByBench, ch);
    if (raw !== null) {
      obsE[c] = 1;
      zE[c] = calibratedZScore(raw, s);
    } else {
      zE[c] = NaN;
    }
  }
  const { theta: thetaT } = computeEapFromArrays(obsE, zE, precE, -1);
  const rho = model ? model.rho : 0;
  const donorTiers =
    model && modelKey !== null ? model.modelTiersByKey.get(modelKey) || null : null;
  const targetRank = effort !== null ? effortRank(effort) : -1;

  let weightedSum = 0;
  let weightTotal = 0;
  let coverage = 0;

  for (let i = 0; i < activeChannels.length; i += 1) {
    const ch = activeChannels[i];
    const w = (Number(state.weights[ch.parentId]) || 0) * ch.ratio;
    if (w <= 0) continue;
    const s = stats && stats[ch.id];
    const raw = resolveChannelRawScore(scoresByBench, ch);
    let val;
    if (raw !== null) {
      val = isMinmax ? minmaxScore(raw, s) : calibratedZScore(raw, s);
      coverage += ch.ratio;
    } else {
      let rDonor = null;
      const cIdx = model ? model.channelIndex.get(ch.id) : undefined;
      if (donorTiers && cIdx !== undefined && model.hasVariance[cIdx]) {
        rDonor = computeDonorResidualForTier(
          donorTiers,
          effort,
          targetRank,
          cIdx,
          model.prec,
          model.tauSq
        );
      }
      const zHat =
        rDonor !== null
          ? clamp(
              thetaT + rho * clamp(rDonor, -IMPUTE_RESID_CLAMP, IMPUTE_RESID_CLAMP),
              -FACTOR_Z_CLAMP,
              FACTOR_Z_CLAMP
            )
          : clamp(thetaT, -FACTOR_Z_CLAMP, FACTOR_Z_CLAMP);
      if (isMinmax) {
        if (s && s.max > s.min) {
          const xHat = invShiftedBoxCox(s.factorA * zHat + s.factorB, s.bcLo, s.bcScale, s.bcLam);
          val = minmaxScore(xHat, s);
        } else {
          val = 50;
        }
      } else {
        val = zHat;
      }
    }
    weightedSum += val * w;
    weightTotal += w;
  }

  coverage = roundCoverage(coverage);
  if (coverage <= 0 || weightTotal <= 0) return { composite: null, coverage: 0 };
  const mean = weightedSum / weightTotal;
  const composite = isMinmax ? clamp(mean, 0, 100) : clamp(50 + 15 * mean, 0, 100);
  return { composite, coverage };
}

function getBenchCellInfo(scoresByBench, tierMeta, benchId, stats = STATS, predictions = null) {
  const subs = getSubchannels(benchId);
  if (!subs) {
    const raw = scoresByBench[benchId];
    if (raw !== undefined && Number.isFinite(raw)) {
      return { raw, sortVal: raw, tag: "", isSubchannel: false, isPredicted: false };
    }
    const pred = predictions && predictions[benchId];
    if (pred && Number.isFinite(pred.predictedRaw)) {
      return {
        raw: pred.predictedRaw,
        sortVal: pred.predictedRaw,
        tag: "",
        isSubchannel: false,
        isPredicted: true,
        prediction: pred,
      };
    }
    return null;
  }
  const observedSubs = [];
  for (let i = 0; i < subs.length; i += 1) {
    const sub = subs[i];
    const val = scoresByBench[sub.id];
    if (val !== undefined && Number.isFinite(val)) {
      observedSubs.push({ sub, val });
    }
  }
  if (!observedSubs.length) {
    const fallback = scoresByBench[benchId];
    if (fallback !== undefined && Number.isFinite(fallback)) {
      return { raw: fallback, sortVal: fallback, tag: "", isSubchannel: false, isPredicted: false };
    }
    if (predictions) {
      const predictedSubs = [];
      for (let i = 0; i < subs.length; i += 1) {
        const sub = subs[i];
        const pred = predictions[sub.id];
        if (pred && Number.isFinite(pred.predictedRaw)) {
          predictedSubs.push({ sub, pred });
        }
      }
      if (predictedSubs.length > 0) {
        let raw = 0;
        let ratioSum = 0;
        let zSum = 0;
        for (let i = 0; i < predictedSubs.length; i += 1) {
          const { sub, pred } = predictedSubs[i];
          raw += sub.ratio * pred.predictedRaw;
          ratioSum += sub.ratio;
          const z =
            stats && stats[sub.id]
              ? calibratedZScore(pred.predictedRaw, stats[sub.id])
              : pred.zHat;
          zSum += sub.ratio * z;
        }
        raw /= ratioSum;
        const sortVal = zSum / ratioSum;
        const tag = predictedSubs.length === 1 ? predictedSubs[0].sub.tag : "";
        const subValues = {};
        const subPredictions = {};
        for (let i = 0; i < subs.length; i += 1) {
          const sub = subs[i];
          subValues[sub.key] = null;
          const pred = predictions[sub.id];
          subPredictions[sub.key] = pred && Number.isFinite(pred.predictedRaw) ? pred : null;
        }
        return {
          raw,
          sortVal,
          tag,
          isSubchannel: true,
          isPredicted: true,
          subValues,
          subPredictions,
          observed: null,
          totalTasks: null,
        };
      }
    }
    return null;
  }
  let raw = 0;
  let ratioSum = 0;
  let zSum = 0;
  for (let i = 0; i < observedSubs.length; i += 1) {
    const { sub, val } = observedSubs[i];
    raw += sub.ratio * val;
    ratioSum += sub.ratio;
    const z = stats && stats[sub.id] ? calibratedZScore(val, stats[sub.id]) : 0;
    zSum += sub.ratio * z;
  }
  raw /= ratioSum;
  const sortVal = zSum / ratioSum;
  const tag = observedSubs.length === 1 ? observedSubs[0].sub.tag : "";
  const meta = (tierMeta && tierMeta[benchId]) || {};
  const subValues = {};
  for (let i = 0; i < subs.length; i += 1) {
    const sub = subs[i];
    const v = scoresByBench[sub.id];
    subValues[sub.key] = v !== undefined && Number.isFinite(v) ? v : null;
  }
  return {
    raw,
    sortVal,
    tag,
    isSubchannel: true,
    isPredicted: false,
    subValues,
    observed: typeof meta.observed === "number" && Number.isFinite(meta.observed) ? meta.observed : null,
    totalTasks: typeof meta.totalTasks === "number" && Number.isFinite(meta.totalTasks) ? meta.totalTasks : null,
  };
}

function compareTiers(a, b) {
  const compDiff = (b.composite ?? -Infinity) - (a.composite ?? -Infinity);
  if (compDiff !== 0) return compDiff;
  if (b.coverage !== a.coverage) return b.coverage - a.coverage;
  return effortRank(b.effort) - effortRank(a.effort);
}

function computeEffectiveMinCoverage(activeBenchmarks) {
  return Math.min(state.minCoverage, activeBenchmarks.length);
}

function computeRows(registry, stats) {
  const enabledBenchmarks = getEnabledBenchmarks();
  const activeBenchmarks = getActiveBenchmarks(enabledBenchmarks);
  if (!activeBenchmarks.length) return [];
  const enabledChannels = getScoringChannels(enabledBenchmarks);
  const imputationModel = getImputationModel(registry, stats, enabledChannels);
  const effectiveMinCoverage = computeEffectiveMinCoverage(activeBenchmarks);
  const isMinmax = state.method === "minmax";
  const nCh = enabledChannels.length;

  const activeIndices = [];
  const activeWeights = [];
  const activeRatios = [];
  let weightTotal = 0;
  for (let c = 0; c < nCh; c += 1) {
    const ch = enabledChannels[c];
    const w = (Number(state.weights[ch.parentId]) || 0) * ch.ratio;
    if (w <= 0) continue;
    activeIndices.push(c);
    activeWeights.push(w);
    activeRatios.push(ch.ratio);
    weightTotal += w;
  }
  if (weightTotal <= 0) return [];
  const nAct = activeIndices.length;

  const rows = [];
  const models = imputationModel.models;
  for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
    const model = models[mIdx];
    const tiers = model.tiers;
    const qualifyingTiers = [];
    for (let tIdx = 0; tIdx < tiers.length; tIdx += 1) {
      const t = tiers[tIdx];
      const vals = isMinmax ? t.virtualMM : t.virtualZ;
      const obs = t.obs;
      let weightedSum = 0;
      let cov = 0;
      for (let a = 0; a < nAct; a += 1) {
        const c = activeIndices[a];
        weightedSum += vals[c] * activeWeights[a];
        if (obs[c]) cov += activeRatios[a];
      }
      const coverage = roundCoverage(cov);
      if (coverage <= 0 || coverage < effectiveMinCoverage - 1e-9) continue;
      const mean = weightedSum / weightTotal;
      const composite = isMinmax ? clamp(mean, 0, 100) : clamp(50 + 15 * mean, 0, 100);
      qualifyingTiers.push({
        effort: t.effort,
        displayLabel: t.displayLabel,
        scoresByBench: t.scoresByBench,
        tierMeta: t.tierMeta,
        predictions: t.predictions,
        composite,
        coverage,
      });
    }
    if (!qualifyingTiers.length) continue;
    qualifyingTiers.sort(compareTiers);
    const winner = qualifyingTiers[0];
    rows.push({
      key: model.key,
      displayName: model.displayName,
      vendor: model.vendor,
      winningEffort: winner.effort,
      winningEffortLabel: winner.displayLabel,
      scoresByBench: winner.scoresByBench,
      tierMeta: winner.tierMeta,
      predictions: winner.predictions,
      composite: winner.composite,
      coverage: winner.coverage,
      qualifyingTiers,
      hasMultipleEfforts: qualifyingTiers.length >= 2,
    });
  }
  return rows;
}

function sortRows(rows, stats = STATS) {
  const dir = state.sortDir === "asc" ? 1 : -1;
  const sortKey = state.sortKey;
  const sortIsSubchannel = Boolean(getSubchannels(sortKey));
  return rows.slice().sort((a, b) => {
    let av, bv;
    if (sortKey === "composite") {
      av = a.composite ?? -Infinity;
      bv = b.composite ?? -Infinity;
    } else if (sortKey === "coverage") {
      av = a.coverage;
      bv = b.coverage;
    } else if (sortKey === "name") {
      return dir * a.displayName.localeCompare(b.displayName);
    } else if (sortIsSubchannel) {
      const ca = getBenchCellInfo(a.scoresByBench, a.tierMeta, sortKey, stats);
      const cb = getBenchCellInfo(b.scoresByBench, b.tierMeta, sortKey, stats);
      av = ca ? ca.sortVal : -Infinity;
      bv = cb ? cb.sortVal : -Infinity;
    } else {
      av = a.scoresByBench[sortKey] ?? -Infinity;
      bv = b.scoresByBench[sortKey] ?? -Infinity;
    }
    if (av === bv) {
      return (b.composite ?? -Infinity) - (a.composite ?? -Infinity);
    }
    return dir * (av - bv);
  });
}

function fmt(n, bench = null) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  const rounded = Math.round(n * 10) / 10;
  if (bench && bench.unit === "elo" && Number.isInteger(rounded)) {
    return String(rounded);
  }
  return rounded.toFixed(1);
}

function statusInfo(status) {
  if (status === "ok") return { cls: "status-ok", label: "正常" };
  if (status === "pending") return { cls: "status-empty", label: "还没抓取过" };
  if (status === "empty") return { cls: "status-empty", label: "本次没抓到数据" };
  return { cls: "status-error", label: "抓取失败" };
}

function benchColor(bench, idx) {
  return BENCH_COLORS[bench.id] || BENCH_COLOR_FALLBACK[idx % BENCH_COLOR_FALLBACK.length];
}

function benchMeta(bench) {
  const custom = BENCH_UI_META[bench.id] || {};
  return {
    shortName: custom.shortName || bench.name,
    colWeight: custom.colWeight || 1.0,
    categoryLabel: custom.categoryLabel || CATEGORY_LABELS[bench.category] || bench.category || "",
  };
}

function normalizeVendorGroup(vendor) {
  const v = String(vendor || "").trim();
  if (!v) return "";
  if (v === "Mistral AI") return "Mistral";
  return v;
}

function vendorColor(vendor) {
  const group = normalizeVendorGroup(vendor);
  return VENDOR_COLORS[group] || "#94a3b8";
}

function formatRank(rank) {
  return rank < 10 ? `0${rank}` : String(rank);
}

function formatFetchedDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

function formatFetchedFull(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function updateLatestTimestamp() {
  let latestMs = 0;
  let latestIso = "";
  for (const b of BENCHMARKS) {
    const iso = DATA[b.id] && DATA[b.id].fetched_at;
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = iso;
    }
  }
  const el = document.getElementById("last-updated");
  const wrap = document.getElementById("updated-wrap");
  const foot = document.getElementById("footer-updated-text");
  if (latestIso) {
    if (el) el.textContent = formatFetchedDate(latestIso);
    const full = formatFetchedFull(latestIso);
    if (wrap) wrap.title = `最新数据抓取时间：${full}（每日自动刷新）`;
    if (foot) foot.textContent = `最近自动刷新：${full} · 共收录 ${BENCHMARKS.length} 个公开榜单`;
  }
}

function applyPreset(presetId) {
  const preset = PRESETS[presetId];
  if (!preset) return;
  state.preset = presetId;
  for (const b of BENCHMARKS) {
    state.weights[b.id] = preset.weights[b.id] ?? defaultWeight(b);
    state.enabled[b.id] = true;
  }
}

function renderPresetBar() {
  const bar = document.getElementById("preset-bar");
  if (!bar) return;
  bar.innerHTML = Object.entries(PRESETS)
    .map(
      ([id, preset]) =>
        `<button type="button" class="preset-btn${state.preset === id ? " preset-active" : ""}" data-preset="${id}">${preset.label}</button>`
    )
    .join("");
  bar.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyPreset(btn.dataset.preset);
      persistState();
      renderPanel();
      renderTable();
      renderPresetBar();
    });
  });
}

function renderVendorChips() {
  const container = document.getElementById("vendor-chips");
  if (!container) return;
  container.innerHTML = FEATURED_VENDORS.map((v) => {
    const active = uiFilter.vendor === v.id ? " is-active" : "";
    const dot =
      v.id !== "all" && v.id !== "other"
        ? `<span class="chip-dot" style="background:${vendorColor(v.id)}"></span>`
        : "";
    return `<button type="button" class="chip-btn${active}" data-vendor="${escapeHTML(v.id)}">${dot}${escapeHTML(v.label)}</button>`;
  }).join("");

  container.querySelectorAll(".chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiFilter.vendor = btn.dataset.vendor;
      renderVendorChips();
      renderTable();
    });
  });
}

function syncHeatmapState() {
  const btn = document.getElementById("heatmap-toggle");
  const table = document.getElementById("leaderboard-table");
  if (btn) btn.setAttribute("aria-pressed", String(uiFilter.heatmap));
  if (table) table.classList.toggle("heatmap-on", uiFilter.heatmap);
}

function computeActiveWeightTotal() {
  let total = 0;
  for (const b of BENCHMARKS) {
    if (state.enabled[b.id]) total += Number(state.weights[b.id]) || 0;
  }
  return total;
}

function formatSharePercent(share) {
  if (!Number.isFinite(share) || share <= 0) return "0%";
  return `${share.toFixed(1)}%`;
}

function ensureWeightBarSegments() {
  const bar = document.getElementById("weight-bar");
  if (!bar) return;
  if (bar.children.length === BENCHMARKS.length) return;
  bar.innerHTML = "";
  BENCHMARKS.forEach((b, idx) => {
    const seg = document.createElement("div");
    seg.className = "weight-bar-segment";
    seg.dataset.id = b.id;
    seg.style.backgroundColor = benchColor(b, idx);
    bar.appendChild(seg);
  });
}

function updateWeightSummary() {
  const total = computeActiveWeightTotal();
  const totalEl = document.getElementById("weight-total");
  if (totalEl) {
    totalEl.textContent = `合计 ${total}%`;
    totalEl.classList.toggle("is-zero", total <= 0);
    totalEl.classList.toggle("is-non100", total > 0 && total !== 100);
  }

  ensureWeightBarSegments();
  const bar = document.getElementById("weight-bar");

  BENCHMARKS.forEach((b) => {
    const enabled = Boolean(state.enabled[b.id]);
    const w = Number(state.weights[b.id]) || 0;
    const share = enabled && w > 0 && total > 0 ? (w / total) * 100 : 0;
    const shareText = formatSharePercent(share);

    const valEl = document.getElementById(`weight-val-${b.id}`);
    if (valEl) valEl.textContent = `${w}%`;

    const shareEl = document.getElementById(`weight-share-${b.id}`);
    if (shareEl) shareEl.textContent = `实际 ${shareText}`;

    const thShareEl = document.getElementById(`th-share-${b.id}`);
    if (thShareEl) thShareEl.textContent = w > 0 ? shareText : "未计权";

    const rowEl = document.querySelector(`.bench-row[data-id="${b.id}"]`);
    if (rowEl) rowEl.classList.toggle("is-disabled", !enabled);

    if (bar) {
      const seg = bar.querySelector(`.weight-bar-segment[data-id="${b.id}"]`);
      if (seg) {
        seg.style.width = `${share}%`;
        seg.classList.toggle("is-hidden", share <= 0);
        seg.title = `${b.name}: 实际 ${shareText}`;
      }
    }
  });
}

function renderPanel() {
  const panel = document.getElementById("bench-list");
  panel.innerHTML = "";
  BENCHMARKS.forEach((b, idx) => {
    const d = DATA[b.id];
    const status = d ? d.status : "unknown";
    const { cls: statusClass, label: statusLabel } = statusInfo(status);
    const meta = benchMeta(b);
    const w = Number(state.weights[b.id]) || 0;
    const enabled = Boolean(state.enabled[b.id]);
    const row = document.createElement("div");
    row.className = `bench-row${enabled ? "" : " is-disabled"}`;
    row.dataset.id = b.id;
    row.style.setProperty("--bench-color", benchColor(b, idx));
    row.innerHTML = `
      <div class="bench-row-top">
        <label title="${escapeHTML(b.name)}">
          <input type="checkbox" class="enable-toggle" data-id="${b.id}" ${enabled ? "checked" : ""} />
          <span class="status-dot ${statusClass}" title="${statusLabel}"></span>
          <span class="bench-row-name">${escapeHTML(b.name)}</span>
        </label>
        <a href="${escapeHTML(b.official_url)}" target="_blank" rel="noopener">来源 ↗</a>
      </div>
      <div class="bench-slider-row">
        <input type="range" class="weight-slider" data-id="${b.id}" min="0" max="${MAX_WEIGHT}" step="1" value="${w}" />
        <span class="weight-value" id="weight-val-${b.id}">${w}%</span>
      </div>
      <div class="bench-row-foot">
        <span class="weight-share" id="weight-share-${b.id}">实际 0%</span>
        <span class="bench-cat-tag">${escapeHTML(meta.categoryLabel)}</span>
      </div>
    `;
    panel.appendChild(row);
  });

  updateWeightSummary();

  panel.querySelectorAll(".weight-slider").forEach((el) => {
    el.addEventListener("input", (e) => {
      const id = e.target.dataset.id;
      const w = parseWeight(e.target.value, state.weights[id] ?? 0);
      state.weights[id] = w;
      state.preset = "custom";
      updateWeightSummary();
      persistState();
      renderPresetBar();
      renderTable();
    });
  });
  panel.querySelectorAll(".enable-toggle").forEach((el) => {
    el.addEventListener("change", (e) => {
      const id = e.target.dataset.id;
      state.enabled[id] = e.target.checked;
      state.preset = "custom";
      if (!e.target.checked && state.sortKey === id) {
        state.sortKey = "composite";
        state.sortDir = "desc";
      }
      updateWeightSummary();
      persistState();
      renderPresetBar();
      renderTable();
    });
  });

  const methodSelect = document.getElementById("method-select");
  if (methodSelect) {
    methodSelect.value = state.method;
    methodSelect.onchange = (e) => {
      state.method = e.target.value;
      persistState();
      renderTable();
    };
  }

  const coverageSlider = document.getElementById("coverage-slider");
  const coverageValue = document.getElementById("coverage-val");
  if (coverageSlider) {
    coverageSlider.max = String(BENCHMARKS.length);
    coverageSlider.value = String(state.minCoverage);
    if (coverageValue) coverageValue.textContent = String(state.minCoverage);
    coverageSlider.oninput = (e) => {
      state.minCoverage = parseMinCoverage(e.target.value);
      if (coverageValue) coverageValue.textContent = String(state.minCoverage);
      persistState();
      renderTable();
    };
  }
}

function renderSourcesFooter() {
  const grid = document.getElementById("sources-grid");
  if (!grid) return;
  grid.innerHTML = BENCHMARKS.map((b, idx) => {
    const d = DATA[b.id];
    const status = d ? d.status : "unknown";
    const { cls: statusClass, label: statusLabel } = statusInfo(status);
    const meta = benchMeta(b);
    const count = d && Array.isArray(d.models) ? d.models.length : 0;
    const dateStr = d && d.fetched_at ? formatFetchedDate(d.fetched_at) : "";
    return `
      <a class="source-item" href="${escapeHTML(b.official_url)}" target="_blank" rel="noopener" style="--bench-color:${benchColor(b, idx)}" title="${escapeHTML(b.name)} — ${escapeHTML(b.notes || "")}">
        <div class="source-item-top">
          <span class="source-name">${escapeHTML(b.name)}</span>
          <span class="source-arrow" aria-hidden="true">↗</span>
        </div>
        <div class="source-meta">
          <span class="status-dot ${statusClass}" title="${statusLabel}"></span>
          <span>${escapeHTML(meta.categoryLabel)}</span>
          <span>·</span>
          <span>${count} 条</span>
          ${dateStr ? `<span>·</span><span>${dateStr}</span>` : ""}
        </div>
      </a>
    `;
  }).join("");
}

function applyWeightsPanelState() {
  const toggleBtn = document.getElementById("weights-toggle");
  const panelEl = document.getElementById("weights-panel");
  if (!toggleBtn || !panelEl) return;
  panelEl.classList.toggle("hidden", !state.weightsPanelOpen);
  toggleBtn.setAttribute("aria-expanded", String(state.weightsPanelOpen));
}

function setupWeightsToggle() {
  const toggleBtn = document.getElementById("weights-toggle");
  applyWeightsPanelState();
  toggleBtn.addEventListener("click", () => {
    state.weightsPanelOpen = !state.weightsPanelOpen;
    persistState();
    applyWeightsPanelState();
  });
}

function setupSearchAndControls() {
  const searchInput = document.getElementById("search-input");
  const searchClear = document.getElementById("search-clear");
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      uiFilter.query = searchInput.value.trim();
      if (searchClear) searchClear.classList.toggle("hidden", !uiFilter.query);
      renderTable();
    });
  }
  if (searchClear && searchInput) {
    searchClear.addEventListener("click", () => {
      searchInput.value = "";
      uiFilter.query = "";
      searchClear.classList.add("hidden");
      searchInput.focus();
      renderTable();
    });
  }

  const heatmapBtn = document.getElementById("heatmap-toggle");
  if (heatmapBtn) {
    heatmapBtn.addEventListener("click", () => {
      uiFilter.heatmap = !uiFilter.heatmap;
      syncHeatmapState();
    });
  }

  const methodologyJump = document.getElementById("methodology-jump");
  if (methodologyJump) {
    methodologyJump.addEventListener("click", () => {
      const drawer = document.getElementById("methodology-drawer");
      const section = document.getElementById("methodology-section");
      if (drawer) drawer.open = true;
      if (section) section.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
}

/* ---------- Floating Benchmark Header & Subchannel Cell Tooltip ---------- */
function hideBenchTooltip() {
  const tip = document.getElementById("bench-tooltip");
  if (tip) tip.classList.add("hidden");
}

function positionFloatingTooltip(anchor, tip) {
  tip.classList.remove("hidden");
  const rect = anchor.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const pad = 10;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = clamp(left, pad, window.innerWidth - tipRect.width - pad);
  let top = rect.bottom + 8;
  if (top + tipRect.height > window.innerHeight - pad) {
    top = Math.max(pad, rect.top - tipRect.height - 8);
  }
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function showBenchTooltip(th, bench, idx) {
  const tip = document.getElementById("bench-tooltip");
  if (!tip || !bench) return;
  const total = computeActiveWeightTotal();
  const w = Number(state.weights[bench.id]) || 0;
  const share = state.enabled[bench.id] && w > 0 && total > 0 ? (w / total) * 100 : 0;
  const d = DATA[bench.id];
  const count = d && Array.isArray(d.models) ? d.models.length : 0;
  const meta = benchMeta(bench);
  const { label: statusLabel } = statusInfo(d ? d.status : "unknown");

  tip.innerHTML = `
    <div class="tt-head">
      <span class="tt-swatch" style="background:${benchColor(bench, idx)}"></span>
      <span class="tt-title">${escapeHTML(bench.name)}</span>
    </div>
    <div class="tt-meta">
      <span class="tt-pill">${escapeHTML(meta.categoryLabel)}</span>
      <span class="tt-pill">权重 ${w}% · 实际 ${formatSharePercent(share)}</span>
      <span class="tt-pill">${count} 条 · ${statusLabel}</span>
    </div>
    ${bench.notes ? `<p class="tt-notes">${escapeHTML(bench.notes)}</p>` : ""}
    <div class="tt-foot">
      <span>点击表头按该榜排序</span>
      <span>来源见权重面板 / 页脚</span>
    </div>
  `;

  positionFloatingTooltip(th, tip);
}

function showSubchannelTooltip(td, payload) {
  const tip = document.getElementById("bench-tooltip");
  if (!tip || !payload) return;
  const { bench, benchIdx, modelName, effortLabel, cellInfo } = payload;
  const subs = getSubchannels(bench.id);
  if (!subs) return;
  const meta = benchMeta(bench);
  const rowsHtml = subs
    .map((sub) => {
      const val = cellInfo.subValues ? cellInfo.subValues[sub.key] : null;
      const hasVal = typeof val === "number" && Number.isFinite(val);
      let taskNote = "";
      if (hasVal && sub.key === "agentic" && cellInfo.observed !== null) {
        taskNote =
          cellInfo.totalTasks !== null
            ? ` <span class="tt-sub-meta">(${cellInfo.observed}/${cellInfo.totalTasks} 题)</span>`
            : ` <span class="tt-sub-meta">(${cellInfo.observed} 题)</span>`;
      }
      return `
        <div class="tt-sub-row">
          <span class="tt-sub-label">${escapeHTML(sub.label)} <span class="tt-sub-ratio">${Math.round(sub.ratio * 100)}%</span></span>
          <span class="tt-sub-val${hasVal ? "" : " is-missing"}">${hasVal ? `${fmt(val, bench)}${taskNote}` : "—"}</span>
        </div>
      `;
    })
    .join("");

  tip.innerHTML = `
    <div class="tt-head">
      <span class="tt-swatch" style="background:${benchColor(bench, benchIdx)}"></span>
      <span class="tt-title">${escapeHTML(meta.shortName)} · ${escapeHTML(modelName)} (${escapeHTML(effortLabel)})</span>
    </div>
    <div class="tt-sub-rows">${rowsHtml}</div>
    <div class="tt-foot">
      <span>内部按 60% Agentic + 40% 推理独立校准</span>
    </div>
  `;

  positionFloatingTooltip(td, tip);
}

function formatPredictedTooltipSummary(bench, cellInfo) {
  if (!cellInfo || !cellInfo.isPredicted) return "";
  if (!cellInfo.isSubchannel) {
    const donors = (cellInfo.prediction && cellInfo.prediction.donors) || [];
    if (donors.length === 1) {
      const d = donors[0];
      return `跨档预测：基于同模型 ${formatEffortLabel(d.effort)} 档实测 ${fmt(d.raw, bench)}（结合本档能力水平与同模型单榜残差迁移）`;
    }
    const list = donors
      .map((d) => `${formatEffortLabel(d.effort)}(${fmt(d.raw, bench)})`)
      .join("、");
    return `跨档预测：基于同模型 ${list} 实测（按档位距离与精度加权迁移）`;
  }
  const subs = getSubchannels(bench.id) || [];
  const activeSubs = subs.filter(
    (sub) => cellInfo.subPredictions && cellInfo.subPredictions[sub.key]
  );
  if (activeSubs.length === 1) {
    const sub = activeSubs[0];
    const donors = cellInfo.subPredictions[sub.key].donors || [];
    if (donors.length === 1) {
      const d = donors[0];
      return `跨档预测（仅 ${sub.label}）：基于同模型 ${formatEffortLabel(d.effort)} 档实测 ${fmt(d.raw, bench)}${sub.tag}（结合本档能力水平与同模型单榜残差迁移）`;
    }
    const list = donors
      .map((d) => `${formatEffortLabel(d.effort)}(${fmt(d.raw, bench)}${sub.tag})`)
      .join("、");
    return `跨档预测（仅 ${sub.label}）：基于同模型 ${list} 实测（按档位距离与精度加权迁移）`;
  }
  const parts = activeSubs.map((sub) => {
    const donors = cellInfo.subPredictions[sub.key].donors || [];
    const list = donors
      .map((d) => `${formatEffortLabel(d.effort)}(${fmt(d.raw, bench)})`)
      .join("、");
    return `${sub.label} 基于 ${list}`;
  });
  return `跨档预测：${parts.join("；")} 实测（按 60% Agentic + 40% 推理加权迁移）`;
}

function formatClampHint(pred, bench) {
  if (!pred || !bench || !Array.isArray(bench.scale_hint) || bench.scale_hint.length !== 2) {
    return "";
  }
  if (Math.abs(pred.predictedRaw - pred.rawUnclamped) <= 1e-9) return "";
  return `原外推 ${fmt(pred.rawUnclamped, bench)}，已截断至 ${bench.scale_hint[0]}–${bench.scale_hint[1]}`;
}

function showPredictedTooltip(td, payload) {
  const tip = document.getElementById("bench-tooltip");
  if (!tip || !payload) return;
  const { bench, benchIdx, modelName, effortLabel, cellInfo } = payload;
  const meta = benchMeta(bench);
  const summary = formatPredictedTooltipSummary(bench, cellInfo);

  if (cellInfo.isSubchannel) {
    const subs = getSubchannels(bench.id) || [];
    const rowsHtml = subs
      .map((sub) => {
        const pred = cellInfo.subPredictions ? cellInfo.subPredictions[sub.key] : null;
        if (!pred) {
          return `
            <div class="tt-sub-row">
              <span class="tt-sub-label">${escapeHTML(sub.label)} <span class="tt-sub-ratio">${Math.round(sub.ratio * 100)}%</span></span>
              <span class="tt-sub-val is-missing">—</span>
            </div>
          `;
        }
        const donorNote = pred.donors
          .map((d) => {
            const pct = pred.donors.length > 1 ? ` ${Math.round(d.weightShare * 100)}%` : "";
            return `${formatEffortLabel(d.effort)} ${fmt(d.raw, bench)}${pct}`;
          })
          .join(" / ");
        const clampNote = formatClampHint(pred, bench);
        const detailNote = clampNote ? `${donorNote} · ${clampNote}` : donorNote;
        return `
          <div class="tt-sub-row">
            <span class="tt-sub-label">${escapeHTML(sub.label)} <span class="tt-sub-ratio">${Math.round(sub.ratio * 100)}%</span></span>
            <span class="tt-sub-val is-predicted">~${fmt(pred.predictedRaw, bench)}</span>
          </div>
          <div class="tt-pred-donor-line">供体：${escapeHTML(detailNote)}</div>
        `;
      })
      .join("");

    tip.innerHTML = `
      <div class="tt-head">
        <span class="tt-swatch" style="background:${benchColor(bench, benchIdx)}"></span>
        <span class="tt-title">${escapeHTML(meta.shortName)} · ${escapeHTML(modelName)} (${escapeHTML(effortLabel)})</span>
      </div>
      <p class="tt-notes">${escapeHTML(summary)}</p>
      <div class="tt-sub-rows">${rowsHtml}</div>
      <div class="tt-foot">
        <span>不计入真实覆盖数</span>
        <span>60% Agentic + 40% 推理</span>
      </div>
    `;
    positionFloatingTooltip(td, tip);
    return;
  }

  const pred = cellInfo.prediction;
  const donors = (pred && pred.donors) || [];
  const clampNote = formatClampHint(pred, bench);
  const donorRows = donors
    .map((d) => {
      const shareTxt = donors.length > 1 ? `${Math.round(d.weightShare * 100)}%` : "100%";
      return `
        <div class="tt-sub-row">
          <span class="tt-sub-label">${escapeHTML(formatEffortLabel(d.effort))} 档实测 <span class="tt-sub-ratio">${shareTxt}</span></span>
          <span class="tt-sub-val">${fmt(d.raw, bench)}</span>
        </div>
      `;
    })
    .join("");

  tip.innerHTML = `
    <div class="tt-head">
      <span class="tt-swatch" style="background:${benchColor(bench, benchIdx)}"></span>
      <span class="tt-title">${escapeHTML(meta.shortName)} · ${escapeHTML(modelName)} (${escapeHTML(effortLabel)})</span>
    </div>
    <p class="tt-notes">${escapeHTML(summary)}</p>
    <div class="tt-sub-rows">
      <div class="tt-sub-row">
        <span class="tt-sub-label">跨档预测分</span>
        <span class="tt-sub-val is-predicted">~${fmt(cellInfo.raw, bench)}${clampNote ? ` <span class="tt-sub-meta">(${escapeHTML(clampNote)})</span>` : ""}</span>
      </div>
      ${donorRows}
    </div>
    <div class="tt-foot">
      <span>不计入真实覆盖数</span>
      <span>同模型跨档残差迁移</span>
    </div>
  `;

  positionFloatingTooltip(td, tip);
}

function buildColumnDistributions(rows, enabledBenchmarks, stats) {
  const bestByBench = {};
  const quantilesByBench = {};
  for (const b of enabledBenchmarks) {
    const vals = [];
    let best = -Infinity;
    for (const r of rows) {
      const info = getBenchCellInfo(r.scoresByBench, r.tierMeta, b.id, stats);
      if (info && Number.isFinite(info.sortVal)) {
        vals.push(info.sortVal);
        if (info.sortVal > best) best = info.sortVal;
      }
    }
    bestByBench[b.id] = vals.length ? best : null;
    if (vals.length >= 4) {
      vals.sort((a, bVal) => a - bVal);
      quantilesByBench[b.id] = {
        p80: vals[Math.floor(vals.length * 0.8)],
        p55: vals[Math.floor(vals.length * 0.55)],
        p20: vals[Math.floor(vals.length * 0.2)],
      };
    } else {
      quantilesByBench[b.id] = null;
    }
  }
  return { bestByBench, quantilesByBench };
}

function heatBucket(val, quantiles) {
  if (val === undefined || val === null || !Number.isFinite(val) || !quantiles) return "";
  if (val >= quantiles.p80) return "high";
  if (val >= quantiles.p55) return "mid-high";
  if (val <= quantiles.p20) return "low";
  return "";
}

function renderBenchCell(
  bench,
  benchIdx,
  cellInfo,
  bestByBench,
  quantilesByBench,
  includeHeat,
  subTipRegistry,
  predTipRegistry,
  modelName,
  effortLabel
) {
  const isZeroWeight = (Number(state.weights[bench.id]) || 0) <= 0;
  const isMissing = !cellInfo;
  const isPredicted = Boolean(!isMissing && cellInfo.isPredicted);
  const isBest =
    !isMissing &&
    !isPredicted &&
    bestByBench[bench.id] !== null &&
    Math.abs(cellInfo.sortVal - bestByBench[bench.id]) < 1e-9;
  const heat =
    includeHeat && !isMissing && !isPredicted
      ? heatBucket(cellInfo.sortVal, quantilesByBench[bench.id])
      : "";
  const isSub = Boolean(!isMissing && cellInfo.isSubchannel);
  const cls = [
    "cell-score",
    isMissing ? "missing" : "",
    isPredicted ? "cell-predicted" : "",
    isZeroWeight ? "is-zero-weight" : "",
    isBest ? "is-best" : "",
    isSub ? "has-subchannel" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const heatAttr = heat ? ` data-heat="${heat}"` : "";
  let tipAttr = "";
  if (isPredicted) {
    const summary = formatPredictedTooltipSummary(bench, cellInfo);
    if (predTipRegistry) {
      const tipId = predTipRegistry.length;
      predTipRegistry.push({ bench, benchIdx, modelName, effortLabel, cellInfo });
      tipAttr = ` data-pred-tip="${tipId}" aria-label="${escapeHTML(summary)}"`;
    } else if (summary) {
      tipAttr = ` title="${escapeHTML(summary)}"`;
    }
  } else if (isSub && subTipRegistry) {
    const tipId = subTipRegistry.length;
    subTipRegistry.push({ bench, benchIdx, modelName, effortLabel, cellInfo });
    tipAttr = ` data-sub-tip="${tipId}"`;
  }
  let content = "—";
  if (!isMissing) {
    const numStr = fmt(cellInfo.raw, bench);
    const tagHtml = cellInfo.tag ? `<sup class="subchannel-tag">${escapeHTML(cellInfo.tag)}</sup>` : "";
    if (isPredicted) {
      content = `<span class="score-wrap"><span class="pred-val"><span class="pred-tilde">~</span>${numStr}${tagHtml}</span></span>`;
    } else if (isBest) {
      content = `<span class="score-wrap"><span class="best-dot" title="该榜最高分"></span><span>${numStr}${tagHtml}</span></span>`;
    } else if (tagHtml) {
      content = `<span class="score-wrap"><span>${numStr}${tagHtml}</span></span>`;
    } else {
      content = numStr;
    }
  }
  return `<td class="${cls}"${heatAttr}${tipAttr}>${content}</td>`;
}

function matchesFilter(row) {
  if (uiFilter.vendor !== "all") {
    const group = normalizeVendorGroup(row.vendor);
    if (uiFilter.vendor === "other") {
      if (FEATURED_VENDOR_IDS.has(group)) return false;
    } else if (group !== uiFilter.vendor) {
      return false;
    }
  }
  if (uiFilter.query) {
    const q = uiFilter.query.toLowerCase();
    const hay = `${row.displayName} ${row.vendor} ${row.winningEffortLabel}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function renderColgroup(enabledBenchmarks) {
  const colgroup = document.getElementById("table-colgroup");
  if (!colgroup) return;
  const rankPct = 3.0;
  const modelPct = 16.0;
  const compPct = 6.0;
  const covPct = 4.6;
  const benchBudgetPct = 100 - rankPct - modelPct - compPct - covPct; // 70.4%

  const weights = enabledBenchmarks.map((b) => benchMeta(b).colWeight);
  const weightSum = weights.reduce((a, c) => a + c, 0) || 1;

  colgroup.innerHTML = `
    <col class="col-rank" style="width:${rankPct.toFixed(2)}%">
    <col class="col-model" style="width:${modelPct.toFixed(2)}%">
    <col class="col-composite" style="width:${compPct.toFixed(2)}%">
    ${enabledBenchmarks
      .map((_, i) => {
        const pct = (benchBudgetPct * weights[i]) / weightSum;
        return `<col class="col-bench" style="width:${pct.toFixed(3)}%">`;
      })
      .join("")}
    <col class="col-coverage" style="width:${covPct.toFixed(2)}%">
  `;
}

function sortArrowMarkup(sortKey) {
  if (state.sortKey === sortKey) {
    return `<span class="sort-indicator" aria-hidden="true">${state.sortDir === "asc" ? "↑" : "↓"}</span>`;
  }
  return `<span class="sort-indicator is-idle" aria-hidden="true">${sortKey === "name" ? "↑" : "↓"}</span>`;
}

function renderEffortSubRows(
  row,
  enabledBenchmarks,
  benchIndexMap,
  activeCount,
  bestByBench,
  stats,
  subTipRegistry,
  predTipRegistry
) {
  if (!row.hasMultipleEfforts || !row.qualifyingTiers || row.qualifyingTiers.length < 2) return "";
  const totalTiers = row.qualifyingTiers.length;
  return row.qualifyingTiers
    .map((tier, idx) => {
      const cells = enabledBenchmarks
        .map((b) => {
          const bIdx = benchIndexMap.get(b.id) ?? 0;
          const cellInfo = getBenchCellInfo(
            tier.scoresByBench,
            tier.tierMeta,
            b.id,
            stats,
            tier.predictions
          );
          return renderBenchCell(
            b,
            bIdx,
            cellInfo,
            bestByBench,
            null,
            false,
            subTipRegistry,
            predTipRegistry,
            row.displayName,
            tier.displayLabel
          );
        })
        .join("");
      const compositeClass =
        tier.composite === null
          ? "composite-cell effort-composite missing"
          : "composite-cell effort-composite";
      const rowClasses = [
        "effort-subrow",
        idx === 0 ? "is-winner" : "",
        idx === totalTiers - 1 ? "is-last-subrow" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const winnerBadge = idx === 0 ? `<span class="subrow-winner-tag">主榜</span>` : "";
      const tierCovCls =
        Math.abs(tier.coverage - activeCount) < 1e-9 && activeCount > 0
          ? "coverage-tag is-full"
          : "coverage-tag";
      return `
        <tr class="${rowClasses}" data-parent-key="${row.key}" data-effort="${escapeHTML(tier.effort)}">
          <td class="col-rank"></td>
          <td class="col-model model-name effort-label">
            <span class="subrow-effort-line">
              <span class="subrow-arrow" aria-hidden="true">↳</span>
              <span class="subrow-effort-name">${escapeHTML(tier.displayLabel)}</span>
              ${winnerBadge}
            </span>
          </td>
          <td class="${compositeClass}">${fmt(tier.composite)}</td>
          ${cells}
          <td class="${tierCovCls}">${formatCoverage(tier.coverage)}/${activeCount}</td>
        </tr>
      `;
    })
    .join("");
}

function renderTable() {
  hideBenchTooltip();
  const registry = REGISTRY || buildUnifiedTable();
  const stats = STATS || computeStatsByBenchmark(registry);
  const allRows = sortRows(computeRows(registry, stats), stats);
  const enabledBenchmarks = getEnabledBenchmarks();
  const activeBenchmarks = getActiveBenchmarks(enabledBenchmarks);
  const activeCount = activeBenchmarks.length;
  const effectiveMinCoverage = computeEffectiveMinCoverage(activeBenchmarks);
  const totalWeight = computeActiveWeightTotal();

  const coverageValue = document.getElementById("coverage-val");
  if (coverageValue) {
    coverageValue.title =
      state.minCoverage > activeCount
        ? `当前仅 ${activeCount} 个有效权重榜单（权重 > 0%），实际按最低覆盖 ${effectiveMinCoverage} 计算`
        : "";
  }

  const colCount = 4 + enabledBenchmarks.length;
  renderColgroup(enabledBenchmarks);

  const methodSub = state.method === "minmax" ? "Min-Max" : "Z-Score";
  const compositeTitle =
    state.method === "minmax"
      ? "Min-Max 百分制（缺测通道内部经逆平移 Box-Cox 映射隐式补位；有同模型供体的跨档预测格以 ~ 分值展示并可悬停查看来源，纯虚位补位仍显示 —，覆盖仅计真实已测项）"
      : "C¹ 平移 Box-Cox + Huber-IRLS 跨榜潜因子校准（50 = 主流池均值，±1σ = ±15 分；有同模型供体的跨档预测格以 ~ 分值展示并可悬停查看来源，纯虚位补位仍显示 —）";
  const benchIndexMap = new Map(BENCHMARKS.map((b, i) => [b.id, i]));

  const thead = document.getElementById("thead-row");
  thead.innerHTML = `
    <th class="col-rank" scope="col">#</th>
    <th class="col-model is-sortable" data-sort="name" scope="col">
      <div class="th-stack">
        <span class="th-title-row"><span class="th-label">模型</span>${sortArrowMarkup("name")}</span>
        <span class="th-sub">档位 · 厂商</span>
      </div>
    </th>
    <th class="col-composite is-sortable" data-sort="composite" scope="col" title="${escapeHTML(compositeTitle)}">
      <div class="th-stack">
        <span class="th-title-row"><span class="th-label">综合分</span>${sortArrowMarkup("composite")}</span>
        <span class="th-sub">${methodSub}</span>
      </div>
    </th>
    ${enabledBenchmarks
      .map((b) => {
        const idx = benchIndexMap.get(b.id) ?? 0;
        const meta = benchMeta(b);
        const w = Number(state.weights[b.id]) || 0;
        const share = w > 0 && totalWeight > 0 ? (w / totalWeight) * 100 : 0;
        const shareLabel = w > 0 ? formatSharePercent(share) : "未计权";
        const zeroCls = w <= 0 ? " is-zero-weight" : "";
        return `
          <th class="col-bench is-sortable${zeroCls}" data-sort="${b.id}" data-bench-id="${b.id}" scope="col" style="--bench-color:${benchColor(b, idx)}" title="${escapeHTML(b.name)}">
            <div class="th-stack">
              <span class="th-title-row"><span class="th-label">${escapeHTML(meta.shortName)}</span>${sortArrowMarkup(b.id)}</span>
              <span class="th-sub" id="th-share-${b.id}">${shareLabel}</span>
            </div>
          </th>
        `;
      })
      .join("")}
    <th class="col-coverage is-sortable" data-sort="coverage" scope="col" title="在当前权重 > 0% 的有效榜单中覆盖的数量（致知双路独立校准按 0.6 Agentic + 0.4 推理计入覆盖）">
      <div class="th-stack">
        <span class="th-title-row"><span class="th-label">覆盖</span>${sortArrowMarkup("coverage")}</span>
        <span class="th-sub">/${activeCount}</span>
      </div>
    </th>
  `;

  thead.querySelectorAll("th.is-sortable").forEach((th) => {
    th.classList.toggle("sort-active", th.dataset.sort === state.sortKey);
    th.addEventListener("click", () => {
      if (state.sortKey === th.dataset.sort) {
        state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      } else {
        state.sortKey = th.dataset.sort;
        state.sortDir = th.dataset.sort === "name" ? "asc" : "desc";
      }
      persistState();
      renderTable();
    });
  });

  thead.querySelectorAll("th.col-bench").forEach((th) => {
    const id = th.dataset.benchId;
    const idx = benchIndexMap.get(id) ?? 0;
    const bench = BENCHMARKS[idx];
    th.addEventListener("mouseenter", () => showBenchTooltip(th, bench, idx));
    th.addEventListener("mouseleave", hideBenchTooltip);
  });

  // Preserve global rank (1..N) under the active scoring/sort before applying search/vendor filter.
  const rankedRows = allRows.map((r, i) => ({ ...r, rank: i + 1 }));
  const visibleRows = rankedRows.filter(matchesFilter);

  const { bestByBench, quantilesByBench } = buildColumnDistributions(
    allRows,
    enabledBenchmarks,
    stats
  );
  const isDefaultRankOrder = state.sortKey === "composite" && state.sortDir === "desc";
  const subTipRegistry = [];
  const predTipRegistry = [];

  const tbody = document.getElementById("tbody");
  if (!allRows.length) {
    let emptyMsg;
    if (!enabledBenchmarks.length) {
      emptyMsg = "请至少勾选 1 个榜单以计算综合分。";
    } else if (!activeCount) {
      emptyMsg = "当前已启用榜单的权重合计为 0%，请将至少 1 个榜单的权重调高至大于 0%。";
    } else {
      emptyMsg = `没有符合当前过滤条件的模型（当前最低覆盖 ${effectiveMinCoverage} 个有效榜单）。`;
    }
    tbody.innerHTML = `<tr><td class="empty-cell" colspan="${colCount}">${emptyMsg}</td></tr>`;
  } else if (!visibleRows.length) {
    const filterDesc = uiFilter.query
      ? `匹配「${escapeHTML(uiFilter.query)}」`
      : "符合所选厂商筛选";
    tbody.innerHTML = `
      <tr>
        <td class="empty-cell" colspan="${colCount}">
          未找到${filterDesc}的模型（当前共有 ${allRows.length} 个达标模型）。
          <button type="button" class="empty-action-btn" id="clear-filter-inline">清空筛选</button>
        </td>
      </tr>
    `;
    const clearBtn = document.getElementById("clear-filter-inline");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        uiFilter.query = "";
        uiFilter.vendor = "all";
        const searchInput = document.getElementById("search-input");
        if (searchInput) searchInput.value = "";
        const searchClear = document.getElementById("search-clear");
        if (searchClear) searchClear.classList.add("hidden");
        renderVendorChips();
        renderTable();
      });
    }
  } else {
    tbody.innerHTML = visibleRows
      .map((r) => {
        const isExpanded = Boolean(state.expanded[r.key]);
        const cells = enabledBenchmarks
          .map((b) => {
            const bIdx = benchIndexMap.get(b.id) ?? 0;
            const cellInfo = getBenchCellInfo(
              r.scoresByBench,
              r.tierMeta,
              b.id,
              stats,
              r.predictions
            );
            return renderBenchCell(
              b,
              bIdx,
              cellInfo,
              bestByBench,
              quantilesByBench,
              true,
              subTipRegistry,
              predTipRegistry,
              r.displayName,
              r.winningEffortLabel
            );
          })
          .join("");

        let effortEl;
        if (r.hasMultipleEfforts) {
          effortEl = `
            <button type="button" class="effort-badge effort-badge-expandable expand-toggle" data-key="${r.key}" aria-expanded="${isExpanded}" title="点击展开全部 ${r.qualifyingTiers.length} 个达标推理档位">
              <span>${escapeHTML(r.winningEffortLabel)}</span>
              <span class="tier-sep" aria-hidden="true">·</span>
              <span class="tier-count">${r.qualifyingTiers.length}档</span>
              <span class="tier-chev" aria-hidden="true">${isExpanded ? "▴" : "▾"}</span>
            </button>
          `;
        } else {
          const badgeCls =
            r.winningEffort === UNLABELED_EFFORT
              ? "effort-badge effort-badge-unlabeled"
              : "effort-badge";
          effortEl = `<span class="${badgeCls}">${escapeHTML(r.winningEffortLabel)}</span>`;
        }

        const rankCls =
          isDefaultRankOrder && r.rank <= 3 ? `rank-num rank-${r.rank}` : "rank-num";
        const rowCls =
          isDefaultRankOrder && r.rank === 1 ? "model-main-row rank-1-row" : "model-main-row";
        const covCls =
          Math.abs(r.coverage - activeCount) < 1e-9 && activeCount > 0
            ? "coverage-tag is-full"
            : "coverage-tag";
        const modelTdCls = r.hasMultipleEfforts ? "col-model model-name is-expandable" : "col-model model-name";

        const mainRow = `
          <tr class="${rowCls}" data-key="${r.key}" data-effort="${escapeHTML(r.winningEffort)}">
            <td class="col-rank"><span class="${rankCls}">${formatRank(r.rank)}</span></td>
            <td class="${modelTdCls}" ${r.hasMultipleEfforts ? `data-expand-key="${r.key}"` : ""}>
              <div class="model-cell-inner">
                <div class="model-title-line">
                  <span class="vendor-dot" style="background:${vendorColor(r.vendor)}" aria-hidden="true"></span>
                  <span class="model-title" title="${escapeHTML(r.displayName)}">${escapeHTML(r.displayName)}</span>
                </div>
                <div class="model-meta-line">
                  ${effortEl}
                  ${r.vendor ? `<span class="vendor-tag" title="${escapeHTML(r.vendor)}">${escapeHTML(r.vendor)}</span>` : ""}
                </div>
              </div>
            </td>
            <td class="composite-cell">${fmt(r.composite)}</td>
            ${cells}
            <td class="${covCls}">${formatCoverage(r.coverage)}/${activeCount}</td>
          </tr>
        `;
        const detailRows = isExpanded
          ? renderEffortSubRows(
              r,
              enabledBenchmarks,
              benchIndexMap,
              activeCount,
              bestByBench,
              stats,
              subTipRegistry,
              predTipRegistry
            )
          : "";
        return mainRow + detailRows;
      })
      .join("");

    const toggleKey = (key) => {
      if (!key) return;
      state.expanded[key] = !state.expanded[key];
      persistState();
      renderTable();
    };

    tbody.querySelectorAll("td.col-model.is-expandable").forEach((td) => {
      td.addEventListener("click", (e) => {
        if (window.getSelection && window.getSelection().toString()) return;
        toggleKey(td.dataset.expandKey);
      });
    });

    tbody.querySelectorAll("td[data-sub-tip]").forEach((td) => {
      const tipId = Number(td.dataset.subTip);
      const payload = subTipRegistry[tipId];
      if (!payload) return;
      td.addEventListener("mouseenter", () => showSubchannelTooltip(td, payload));
      td.addEventListener("mouseleave", hideBenchTooltip);
    });

    tbody.querySelectorAll("td[data-pred-tip]").forEach((td) => {
      const tipId = Number(td.dataset.predTip);
      const payload = predTipRegistry[tipId];
      if (!payload) return;
      td.addEventListener("mouseenter", () => showPredictedTooltip(td, payload));
      td.addEventListener("mouseleave", hideBenchTooltip);
    });
  }

  const countEl = document.getElementById("model-count");
  if (countEl) {
    countEl.textContent =
      visibleRows.length === allRows.length
        ? String(allRows.length)
        : `${visibleRows.length}/${allRows.length}`;
  }

  const statusText = document.getElementById("table-status-text");
  if (statusText) {
    const multiCount = visibleRows.filter((r) => r.hasMultipleEfforts).length;
    if (visibleRows.length !== allRows.length) {
      statusText.textContent = `已筛选显示 ${visibleRows.length} / ${allRows.length} 个达标模型（保留全榜排名）`;
    } else {
      statusText.textContent = `展示各模型得分最高的达标档位（共 ${allRows.length} 个模型，其中 ${multiCount} 个支持展开多档位对比）`;
    }
  }
}

async function loadAllData() {
  const results = await Promise.allSettled(
    BENCHMARKS.map((b) => loadJSON(`data/${b.id}.json`))
  );
  results.forEach((res, i) => {
    const id = BENCHMARKS[i].id;
    if (res.status === "fulfilled") {
      DATA[id] = res.value;
    } else {
      DATA[id] = { status: "error", models: [] };
    }
  });
}

async function loadModelAliases() {
  try {
    const cfg = await loadJSON("config/model_aliases.json");
    MODEL_ALIASES = cfg.aliases || {};
  } catch (e) {
    MODEL_ALIASES = {};
  }
}

async function main() {
  BENCHMARKS = await loadJSON("config/benchmarks.json");
  initState();
  document.getElementById("bench-count").textContent = BENCHMARKS.length;
  await Promise.all([loadAllData(), loadModelAliases()]);
  updateLatestTimestamp();
  REGISTRY = buildUnifiedTable();
  STATS = computeStatsByBenchmark(REGISTRY);
  renderPresetBar();
  renderVendorChips();
  syncHeatmapState();
  renderPanel();
  renderSourcesFooter();
  renderTable();
  setupWeightsToggle();
  setupSearchAndControls();

  window.addEventListener("scroll", hideBenchTooltip, { passive: true });
  window.addEventListener("resize", hideBenchTooltip, { passive: true });

  document.getElementById("reset-btn").addEventListener("click", () => {
    resetToDefaults();
  });

  document.getElementById("share-btn").addEventListener("click", async () => {
    persistState();
    const btn = document.getElementById("share-btn");
    try {
      await navigator.clipboard.writeText(location.href);
      const old = btn.textContent;
      btn.textContent = "已复制链接";
      btn.classList.add("is-copied");
      setTimeout(() => {
        btn.textContent = old;
        btn.classList.remove("is-copied");
      }, 1500);
    } catch (e) {
      alert("复制失败，请手动复制地址栏链接");
    }
  });
}

main().catch((err) => {
  console.error(err);
  document.getElementById("tbody").innerHTML = `<tr><td class="empty-cell">加载失败：${escapeHTML(err.message)}</td></tr>`;
});
