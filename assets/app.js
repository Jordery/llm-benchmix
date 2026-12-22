// BenchMix 前端：加载各榜单数据，支持自定义权重、预设和最低覆盖过滤。
//
// 固定标尺 + 两层缺测处理（Layer 1：M3 本档基准 — Pseudo-Huber 稳健精度加权估计，并按 0.5/τ² 折减纳入合格邻档实测；
// Layer 2：MonoBlendPos_0.75，75% 同模型邻档非负档位提升校准 + 25% 主档跨榜基准，经验混合权重，仅对有明确定义物理上下界
// 的缺测预测做截断；主档实测分一律原样采用）；表内仅显示本档实测。
// 模型对齐：先走与 scripts/common.py 一致的规范化（保留日期数字、补全 Claude/GPT 前缀），
// 再查 config/model_aliases.json。按 (model, effort) 分开保留实测和覆盖；
// 若某榜单对某模型仅测了单一未标注配置（该榜单无任何显式档位行），则归并到该模型覆盖最广的
// 旗舰高推理档位（high/xhigh/max，平局取更高档），并存显式档位时的未标注行保持独立不覆盖。
// 主榜至少实测 5 个正权榜单，用户只能提高门槛。
// 同一模型有多个达标档位时，严格按纯实测指标选出主档：先取全部达标档位共同实测的正权通道
// （当前归一化尺度下的加权均值，无共同交集时回退两两共测净加权平均优势），平局依次按正权实测
// 覆盖数、正权实测精度加权校准均值 μ、档位标识确定性序打破，全程不依赖估计综合分或档位高低。
// 仅以选出的主档计算该模型唯一的综合分并展示在主行，主档实测原样保留；
// 仅当同一模型有 >= 2 个达标档位时才显示展开箭头，展开后展示全部达标档位的分项实测与覆盖，
// 所有展开子行（含主榜）均不显示综合分。

const STORAGE_KEY = "benchmix_state_v4";
const LEGACY_STORAGE_KEYS = ["benchmix_state_v3"];
const DEFAULT_MIN_COVERAGE = 5;
const DEFAULT_PRESET = "recommended";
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
const SPLINE_KNOTS = Object.freeze([0.0, 1.15]);
const SPLINE_SMOOTH = 0.35;
const SPLINE_REG = 0.05;
const SPLINE_MIN_SLOPE_RATIO = 0.25;
const SPLINE_MAX_ITER = 20;
const SPLINE_IRLS_STEPS = 5;
const SPLINE_CD_STEPS = 80;
const SPLINE_NEWTON_MAX_ITER = 30;
const SPLINE_NEWTON_TOL = 1e-13;
const EFFORT_POTENTIAL_HUBER_DELTA = 0.5;
const EFFORT_POTENTIAL_MAX_ITER = 100;
const EFFORT_POTENTIAL_TOL = 1e-10;
const RELIABLE_EFFORT_TIERS = Object.freeze(["low", "medium", "high", "xhigh", "max"]);
const RELIABLE_EFFORT_SET = new Set(RELIABLE_EFFORT_TIERS);
const ZERO_LIFT_EFFORTS = new Set(["none", "minimal"]);
const LAYER1_PSEUDO_HUBER_DELTA = 0.35;
const LAYER1_PSEUDO_HUBER_MAX_ITER = 50;
const LAYER1_PSEUDO_HUBER_TOL = 1e-12;
const LAYER2_MU_PREC_SCALE = 0.5;
const LAYER2_DONOR_WEIGHT = 0.75;
const LAYER2_OWN_WEIGHT = 0.25;

// Strict physical [L_j, U_j] bounds by benchmark definition (null = unbounded).
// Never derive bounds from historical sample min/max.
const CHANNEL_PHYSICAL_BOUNDS = Object.freeze({
  terminal_bench_41: Object.freeze([0, 100]),
  frontiercode_2_0: Object.freeze([0, 100]),
  swesweep: Object.freeze([0, 100]),
  modeldial_coding: Object.freeze([0, 100]),
  hle_diamond: Object.freeze([0, 100]),
  terminal_bench_science_01: Object.freeze([0, 100]),
  zhizhi_agentic: null,
  zhizhi_logic: Object.freeze([0, 100]),
  octathlon: Object.freeze([0, 100]),
  agent_arena: null,
  arenaofbias_curated: null,
});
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
  NVIDIA: "#76b900",
  InclusionAI: "#0d9488",
};

const VENDOR_ALIASES = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  deepseek: "DeepSeek",
  alibaba: "Alibaba",
  kimi: "Moonshot AI",
  moonshot: "Moonshot AI",
  "moonshot ai": "Moonshot AI",
  moonshotai: "Moonshot AI",
  "z.ai": "Z.ai",
  zai: "Z.ai",
  zhipu: "Z.ai",
  "zhipu ai": "Z.ai",
  zhipuai: "Z.ai",
  minimax: "MiniMax",
  meta: "Meta",
  mistral: "Mistral",
  "mistral ai": "Mistral",
  xai: "xAI",
  spacexai: "xAI",
  "spacex ai": "xAI",
  tencent: "Tencent",
  xiaomi: "Xiaomi",
  amazon: "Amazon",
  nvidia: "NVIDIA",
  thinky: "Thinking Machines Lab",
  "thinking machines": "Thinking Machines Lab",
  "thinking machines lab": "Thinking Machines Lab",
  upstage: "Upstage",
  stepfun: "StepFun",
  reflection: "Reflection",
  "reflection ai": "Reflection",
  inclusionai: "InclusionAI",
  "inclusion ai": "InclusionAI",
  bytedance: "ByteDance",
  "bytedance seed": "ByteDance",
  meituan: "Meituan",
  longcat: "Meituan",
  xiaohongshu: "Xiaohongshu",
  "rednote hilab": "Xiaohongshu",
  baidu: "Baidu",
  synlan: "Synlan",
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
  recommended: {
    label: "综合推荐",
    weights: {
      terminal_bench_41: 10,
      frontiercode_2_0: 10,
      swesweep: 10,
      modeldial_coding: 5,
      hle_diamond: 10,
      terminal_bench_science_01: 10,
      zhizhi: 15,
      octathlon: 15,
      agent_arena: 10,
      arenaofbias_curated: 5,
    },
  },
  balanced: {
    label: "均衡全能",
    weights: {
      terminal_bench_41: 8,
      frontiercode_2_0: 8,
      swesweep: 6,
      modeldial_coding: 6,
      hle_diamond: 12,
      terminal_bench_science_01: 12,
      zhizhi: 12,
      octathlon: 12,
      agent_arena: 14,
      arenaofbias_curated: 10,
    },
  },
  coding: {
    label: "编程工作",
    weights: {
      terminal_bench_41: 20,
      frontiercode_2_0: 15,
      swesweep: 15,
      modeldial_coding: 10,
      hle_diamond: 2,
      terminal_bench_science_01: 2,
      zhizhi: 8,
      octathlon: 10,
      agent_arena: 10,
      arenaofbias_curated: 8,
    },
  },
  science: {
    label: "科研推理",
    weights: {
      terminal_bench_41: 5,
      frontiercode_2_0: 5,
      swesweep: 3,
      modeldial_coding: 3,
      hle_diamond: 24,
      terminal_bench_science_01: 24,
      zhizhi: 18,
      octathlon: 14,
      agent_arena: 4,
      arenaofbias_curated: 0,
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
let EFFORT_POTENTIAL = Object.freeze({});
let calibrationVersion = null;
let IMPUTATION_CACHE = { registry: null, stats: null, effortPotential: null, byKey: new Map() };

let state = {
  weights: {},
  enabled: {},
  sortKey: "composite",
  sortDir: "desc",
  method: "zscore",
  expanded: {},
  weightsPanelOpen: false,
  minCoverage: DEFAULT_MIN_COVERAGE,
  preset: DEFAULT_PRESET,
};

const uiFilter = {
  query: "",
  vendor: "all",
  heatmap: false,
  preview: null,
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
  return parseWeight(PRESETS[DEFAULT_PRESET].weights[bench.id] ?? bench.default_weight ?? 10, 10);
}

function matchesPresetWeights(presetId) {
  const preset = PRESETS[presetId];
  if (!preset) return false;
  return BENCHMARKS.every(
    (b) => state.enabled[b.id] && state.weights[b.id] === (preset.weights[b.id] ?? defaultWeight(b))
  );
}

function resolveActivePreset(preferredId) {
  if (preferredId && matchesPresetWeights(preferredId)) return preferredId;
  for (const id of Object.keys(PRESETS)) {
    if (matchesPresetWeights(id)) return id;
  }
  return "custom";
}

function parseMinCoverage(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_MIN_COVERAGE;
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_MIN_COVERAGE;
  return Math.max(DEFAULT_MIN_COVERAGE, Math.min(Math.round(num), BENCHMARKS.length));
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
  state.preset = DEFAULT_PRESET;
  for (const b of BENCHMARKS) {
    state.weights[b.id] = defaultWeight(b);
    state.enabled[b.id] = true;
  }
}

function initState() {
  const fromURL = loadStateFromURL();
  const fromStorage = loadStateFromStorage();
  const hasSavedState = Boolean(fromURL || fromStorage);
  const base = fromURL || fromStorage || {};
  state.weights = { ...(base.weights || {}) };
  state.enabled = { ...(base.enabled || {}) };
  state.method = base.method === "minmax" ? "minmax" : "zscore";
  state.expanded = { ...(base.expanded || {}) };
  state.minCoverage = parseMinCoverage(base.minCoverage);
  state.weightsPanelOpen = Boolean(base.weightsPanelOpen);
  state.sortKey = base.sortKey || "composite";
  state.sortDir = base.sortDir === "asc" ? "asc" : "desc";
  for (const b of BENCHMARKS) {
    state.weights[b.id] = parseWeight(state.weights[b.id], defaultWeight(b));
    if (!(b.id in state.enabled)) state.enabled[b.id] = true;
  }
  state.preset = hasSavedState ? resolveActivePreset(base.preset) : DEFAULT_PRESET;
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
  uiFilter.preview = null;
  const searchInput = document.getElementById("search-input");
  if (searchInput) searchInput.value = "";
  const searchClear = document.getElementById("search-clear");
  if (searchClear) searchClear.classList.add("hidden");
  syncHeatmapState();
  try {
    localStorage.removeItem(STORAGE_KEY);
    for (const legacyKey of LEGACY_STORAGE_KEYS) localStorage.removeItem(legacyKey);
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
      if (!Number.isFinite(row.score)) continue;
      // A combined score alone is not evidence that either individual route ran.
      if (subs && !subs.some((sub) => Number.isFinite(row.extra?.[sub.key]))) continue;
      const canonicalDisplay = resolveCanonicalName(row.model, row.vendor);
      const key = normalizeKey(canonicalDisplay);
      if (!key) continue;
      const effort = normalizeVendorEffort(canonicalDisplay, extractEffortFromRow(row)) || UNLABELED_EFFORT;
      const normalizedVendor = normalizeVendorGroup(row.vendor);
      if (!registry.has(key)) {
        registry.set(key, {
          displayName: canonicalDisplay,
          vendor: normalizedVendor,
          tiers: new Map(), // effort -> { [channelId]: maxScoreWithinThatEffort }
          tierMeta: new Map(), // effort -> { [benchId]: metadata }
        });
      }
      const entry = registry.get(key);
      if (!entry.vendor && normalizedVendor) entry.vendor = normalizedVendor;
      if (!entry.tiers.has(effort)) entry.tiers.set(effort, {});
      if (!entry.tierMeta.has(effort)) entry.tierMeta.set(effort, {});
      const scoresByBench = entry.tiers.get(effort);
      const metaByBench = entry.tierMeta.get(effort);

      if (subs) {
        const extra = row.extra || {};
        for (let sIdx = 0; sIdx < subs.length; sIdx += 1) {
          const sub = subs[sIdx];
          const val = extra[sub.key];
          if (typeof val === "number" && Number.isFinite(val)) {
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

function softplus(u) {
  if (u > 35) return u;
  if (u < -35) return Math.exp(u);
  return Math.log1p(Math.exp(u));
}

function sigmoid(u) {
  if (u > 35) return 1;
  if (u < -35) return 0;
  return 1 / (1 + Math.exp(-u));
}

// Cancellation-free C∞ strictly monotone softplus spline basis satisfying sum_m phi_m(t) === t.
function monoSplineBasis(t, knots, smooth) {
  const K = knots.length;
  const phi = new Array(K + 1);
  phi[0] = knots[0] - smooth * softplus((knots[0] - t) / smooth);
  for (let m = 1; m < K; m += 1) {
    const kPrev = knots[m - 1];
    const kCurr = knots[m];
    if (t <= 0.5 * (kPrev + kCurr)) {
      phi[m] = smooth * (softplus((t - kPrev) / smooth) - softplus((t - kCurr) / smooth));
    } else {
      phi[m] = (kCurr - kPrev) + smooth * (softplus((kPrev - t) / smooth) - softplus((kCurr - t) / smooth));
    }
  }
  phi[K] = smooth * softplus((t - knots[K - 1]) / smooth);
  return phi;
}

function evalMonoSpline(t, spline) {
  const phi = monoSplineBasis(t, spline.knots, spline.smooth);
  let val = spline.b0;
  for (let m = 0; m < spline.slopes.length; m += 1) {
    val += spline.slopes[m] * phi[m];
  }
  return val;
}

function derivMonoSpline(t, spline) {
  const { knots, smooth, slopes } = spline;
  const K = knots.length;
  const sigs = new Array(K);
  for (let m = 0; m < K; m += 1) {
    sigs[m] = sigmoid((t - knots[m]) / smooth);
  }
  let d = slopes[0] * (1 - sigs[0]);
  for (let m = 1; m < K; m += 1) {
    d += slopes[m] * (sigs[m - 1] - sigs[m]);
  }
  d += slopes[K] * sigs[K - 1];
  return d;
}

// Deterministic safeguarded Newton inverse z = g^{-1}(y) to machine precision.
// Because every slope > 0 and g'(t) in [min(slopes), max(slopes)], g is a C∞ bijection R -> R.
function invertMonoSpline(y, spline) {
  if (!Number.isFinite(y)) return 0;
  const { knots, slopes } = spline;
  const kLo = knots[0];
  const kHi = knots[knots.length - 1];
  const yLo = evalMonoSpline(kLo, spline);
  const yHi = evalMonoSpline(kHi, spline);
  let t;
  if (y < yLo) {
    t = kLo + (y - yLo) / slopes[0];
  } else if (y > yHi) {
    t = kHi + (y - yHi) / slopes[slopes.length - 1];
  } else if (yHi > yLo) {
    t = kLo + ((y - yLo) / (yHi - yLo)) * (kHi - kLo);
  } else {
    t = kLo;
  }

  let lo = -Infinity;
  let hi = Infinity;
  const yScale = Math.max(1, Math.abs(y));
  for (let iter = 0; iter < SPLINE_NEWTON_MAX_ITER; iter += 1) {
    const f = evalMonoSpline(t, spline) - y;
    const d = Math.max(derivMonoSpline(t, spline), 1e-12);
    const tScale = Math.max(1, Math.abs(t));
    if (Math.abs(f) <= SPLINE_NEWTON_TOL * yScale && Math.abs(f) <= SPLINE_NEWTON_TOL * d * tScale) break;
    if (f < 0) lo = Math.max(lo, t);
    else hi = Math.min(hi, t);
    let next = t - f / d;
    if (Number.isFinite(lo) && Number.isFinite(hi) && (next <= lo || next >= hi)) {
      next = 0.5 * (lo + hi);
    }
    const step = Math.abs(next - t);
    t = next;
    if (step <= SPLINE_NEWTON_TOL * Math.max(1, Math.abs(t))) break;
  }
  return t;
}

// Fixed small-sample ridge prior: shrink OLS slope toward sd(Y)/sd(theta) on the observed subset
// (accounting for range restriction) rather than raw marginal sd(Y).
function computeRidgeShrunkSlope(covTY, varT, varY, sw, n0 = FACTOR_RIDGE_N0) {
  if (varT <= 1e-8 || sw <= 0) return null;
  const olsA = covTY / varT;
  const sdT = Math.sqrt(varT / sw);
  const sdY = Math.sqrt(Math.max(varY, 0) / sw);
  const priorSlope = sdT > 1e-6 ? sdY / sdT : sdY;
  const shrink = sw / (sw + n0);
  return shrink * olsA + (1 - shrink) * priorSlope;
}

function makeLinearSpline(a, b, knots = SPLINE_KNOTS, smooth = SPLINE_SMOOTH) {
  const slope = a > 1e-6 ? a : 1;
  return {
    knots: Array.from(knots),
    smooth,
    b0: Number.isFinite(b) ? b : 0,
    slopes: new Array(knots.length + 1).fill(slope),
  };
}

function fitMonoSpline(
  thetas,
  ys,
  {
    knots = SPLINE_KNOTS,
    smooth = SPLINE_SMOOTH,
    reg = SPLINE_REG,
    minSlopeRatio = SPLINE_MIN_SLOPE_RATIO,
    fallbackA = 1,
    fallbackB = 0,
  } = {}
) {
  const n = thetas.length;
  const M = knots.length + 1;
  if (n < 4) return makeLinearSpline(fallbackA, fallbackB, knots, smooth);

  const phis = thetas.map((t) => monoSplineBasis(t, knots, smooth));
  let mt = 0;
  let my = 0;
  for (let i = 0; i < n; i += 1) {
    mt += thetas[i];
    my += ys[i];
  }
  mt /= n;
  my /= n;
  let covTY = 0;
  let varT = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dt = thetas[i] - mt;
    const dy = ys[i] - my;
    covTY += dt * dy;
    varT += dt * dt;
    varY += dy * dy;
  }
  const sLinRaw = computeRidgeShrunkSlope(covTY, varT, varY, n, FACTOR_RIDGE_N0);
  const sLin = sLinRaw !== null && sLinRaw > 1e-6 ? sLinRaw : Math.max(fallbackA, 1e-4);
  const sMin = minSlopeRatio * sLin;

  let b0 = my - sLin * mt;
  const slopes = new Array(M).fill(sLin);
  const w = new Array(n).fill(1);
  const effReg = reg * (30 / Math.max(15, n));

  for (let irls = 0; irls < SPLINE_IRLS_STEPS; irls += 1) {
    if (irls > 0) {
      let s2 = 0;
      const res = new Array(n);
      for (let i = 0; i < n; i += 1) {
        let g = b0;
        for (let m = 0; m < M; m += 1) g += slopes[m] * phis[i][m];
        res[i] = ys[i] - g;
        s2 += res[i] * res[i];
      }
      const rSd = Math.max(1e-6, Math.sqrt(s2 / Math.max(1, n - 3)));
      for (let i = 0; i < n; i += 1) {
        const r = Math.abs(res[i]) / rSd;
        w[i] = r <= FACTOR_HUBER_DELTA ? 1 : FACTOR_HUBER_DELTA / r;
      }
    }
    let sw = 0;
    for (let i = 0; i < n; i += 1) sw += w[i];
    if (sw <= 1e-9) break;

    for (let cd = 0; cd < SPLINE_CD_STEPS; cd += 1) {
      let sr = 0;
      for (let i = 0; i < n; i += 1) {
        let f = 0;
        for (let m = 0; m < M; m += 1) f += slopes[m] * phis[i][m];
        sr += w[i] * (ys[i] - f);
      }
      b0 = sr / sw;

      for (let m = 0; m < M; m += 1) {
        let num = 0;
        let den = 0;
        for (let i = 0; i < n; i += 1) {
          let other = b0;
          for (let k = 0; k < M; k += 1) {
            if (k !== m) other += slopes[k] * phis[i][k];
          }
          const p = phis[i][m];
          num += w[i] * p * (ys[i] - other);
          den += w[i] * p * p;
        }
        num /= sw;
        den /= sw;
        if (m > 0) {
          num += effReg * slopes[m - 1];
          den += effReg;
        }
        if (m < M - 1) {
          num += effReg * slopes[m + 1];
          den += effReg;
        }
        slopes[m] = Math.max(sMin, num / Math.max(den, 1e-9));
      }
    }
  }

  return { knots: Array.from(knots), smooth, b0, slopes };
}

function evalChannelLink(zVal, stat) {
  if (stat && stat.spline) return evalMonoSpline(zVal, stat.spline);
  const a = stat && stat.factorA > 1e-9 ? stat.factorA : 1;
  const b = stat && Number.isFinite(stat.factorB) ? stat.factorB : 0;
  return a * zVal + b;
}

function invertChannelLink(yVal, stat) {
  if (stat && stat.spline) return invertMonoSpline(yVal, stat.spline);
  const a = stat && stat.factorA > 1e-9 ? stat.factorA : 1;
  const b = stat && Number.isFinite(stat.factorB) ? stat.factorB : 0;
  return (yVal - b) / a;
}

function transformRawScore(raw, stat) {
  const u = (raw - stat.bcLo) / (stat.bcScale || 1);
  return shiftedBoxCox(u, stat.bcLam);
}

function calibratedZScore(raw, stat) {
  if (!stat || stat.max <= stat.min) return 0;
  const y = transformRawScore(raw, stat);
  return clamp(invertChannelLink(y, stat), -FACTOR_Z_CLAMP, FACTOR_Z_CLAMP);
}

function minmaxScore(raw, stat) {
  if (!stat || stat.max <= stat.min) return 50;
  return clamp(((raw - stat.min) / (stat.max - stat.min)) * 100, 0, 100);
}

function invMinmaxScore(mmVal, stat) {
  if (!stat || !Number.isFinite(mmVal) || !Number.isFinite(stat.min) || !Number.isFinite(stat.max)) {
    return null;
  }
  if (stat.max <= stat.min) return stat.min;
  return stat.min + (clamp(mmVal, 0, 100) / 100) * (stat.max - stat.min);
}

function getValidPhysicalBounds(stat) {
  const bounds = stat && Array.isArray(stat.physicalBounds) ? stat.physicalBounds : null;
  if (!bounds || bounds.length !== 2) return null;
  const [lo, hi] = bounds;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  return bounds;
}

// Non-negative global effort lift L_+(s -> t) = max(0, phi(t) - phi(s)).
// Guard: always 0 when either effort is none/minimal or absent from the frozen reliable table.
function effortLift(donorEffort, targetEffort, effortPotential = EFFORT_POTENTIAL) {
  if (!effortPotential || !donorEffort || !targetEffort) return 0;
  if (ZERO_LIFT_EFFORTS.has(donorEffort) || ZERO_LIFT_EFFORTS.has(targetEffort)) return 0;
  if (
    !Object.prototype.hasOwnProperty.call(effortPotential, donorEffort) ||
    !Object.prototype.hasOwnProperty.call(effortPotential, targetEffort)
  ) {
    return 0;
  }
  const phiDonor = effortPotential[donorEffort];
  const phiTarget = effortPotential[targetEffort];
  if (!Number.isFinite(phiDonor) || !Number.isFinite(phiTarget)) return 0;
  return Math.max(0, phiTarget - phiDonor);
}

// Clip a PREDICTED missing-cell Z-value to [z_j(L_j), z_j(U_j)] when physicalBounds exist.
// Never call on real observed scores.
function clipPredictedZ(zVal, stat) {
  const bounds = getValidPhysicalBounds(stat);
  if (!bounds) return zVal;
  return clamp(zVal, calibratedZScore(bounds[0], stat), calibratedZScore(bounds[1], stat));
}

// Map a PREDICTED Z-value through the exact forward channel link y = g_j(z) and inverse Box-Cox
// to raw scale, clipping to physicalBounds if defined.
function zToClippedRaw(zVal, stat) {
  let raw = invShiftedBoxCox(
    evalChannelLink(zVal, stat),
    stat.bcLo,
    stat.bcScale,
    stat.bcLam
  );
  const bounds = getValidPhysicalBounds(stat);
  if (bounds) raw = clamp(raw, bounds[0], bounds[1]);
  return raw;
}

function predictedZToMM(zVal, stat) {
  if (!stat || stat.max <= stat.min) return 50;
  return minmaxScore(zToClippedRaw(zVal, stat), stat);
}

function defaultPhysicalBounds(channelId) {
  if (!Object.prototype.hasOwnProperty.call(CHANNEL_PHYSICAL_BOUNDS, channelId)) return null;
  const b = CHANNEL_PHYSICAL_BOUNDS[channelId];
  return b ? [b[0], b[1]] : null;
}

// Only used by the explicit offline rebuild. Never fit a scale to a live score update.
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
        spline: makeLinearSpline(1, 0),
        tau: 0.4,
        tauLOO: 0.4,
        overlapCount: 0,
        physicalBounds: defaultPhysicalBounds(ch.id),
      };
      continue;
    }
    const min = Math.min(...allValues);
    const max = Math.max(...allValues);
    const scaleValues = mainstreamValues.length >= ANCHOR_MIN_POOL ? mainstreamValues : allValues;
    const bc = fitShiftedBoxCox(scaleValues);
    const transformed = scaleValues.map((v) => shiftedBoxCox((v - bc.lo) / (bc.scale || 1), bc.lam));
    const { mean: tMean, sd: tSd } = meanStd(transformed);
    const initA = tSd > 1e-6 ? tSd : 1;

    stats[ch.id] = {
      min,
      max,
      bcLo: bc.lo,
      bcScale: bc.scale,
      bcLam: bc.lam,
      factorA: initA,
      factorB: tMean,
      spline: makeLinearSpline(initA, tMean),
      tau: 0.4,
      tauLOO: 0.4,
      overlapCount: mainstreamValues.length,
      physicalBounds: defaultPhysicalBounds(ch.id),
    };
  }

  // Stage 2a: Huber-IRLS linear latent-factor warm-start with range-restriction-corrected ridge prior.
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
        let varY = 0;
        for (let p = 0; p < pts.length; p += 1) {
          const [th, y, w] = pts[p];
          const dt = th - mt;
          const dy = y - my;
          covTY += w * dt * dy;
          varT += w * dt * dt;
          varY += w * dy * dy;
        }
        const aNew = computeRidgeShrunkSlope(covTY, varT, varY, sw, FACTOR_RIDGE_N0);
        if (aNew !== null && aNew > 1e-6) {
          const bNew = my - aNew * mt;
          maxChange = Math.max(maxChange, Math.abs(aNew - a[j]), Math.abs(bNew - b[j]));
          a[j] = aNew;
          b[j] = bNew;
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

    // Stage 2b: Generative inverse-regression smooth 2-knot monotone softplus spline y_j = g_j(θ) + ε_j.
    const splines = {};
    const fitChannelSpline = (j) => {
      const ths = [];
      const ys = [];
      for (let i = 0; i < nModels; i += 1) {
        if (j in Y[i]) {
          ths.push(theta[i]);
          ys.push(Y[i][j]);
        }
      }
      const sp = fitMonoSpline(ths, ys, {
        knots: SPLINE_KNOTS,
        smooth: SPLINE_SMOOTH,
        reg: SPLINE_REG,
        minSlopeRatio: SPLINE_MIN_SLOPE_RATIO,
        fallbackA: a[j],
        fallbackB: b[j],
      });
      let s2 = 0;
      for (let k = 0; k < ths.length; k += 1) {
        const diff = invertMonoSpline(ys[k], sp) - ths[k];
        s2 += diff * diff;
      }
      const tVal =
        ths.length >= 4
          ? clamp(Math.sqrt(s2 / Math.max(1, ths.length - 3)), FACTOR_TAU_MIN, FACTOR_TAU_MAX)
          : tau[j];
      return { spline: sp, tau: tVal };
    };

    for (let iter = 0; iter < SPLINE_MAX_ITER; iter += 1) {
      for (const j of benchIds) {
        const fitted = fitChannelSpline(j);
        splines[j] = fitted.spline;
        tau[j] = fitted.tau;
      }

      for (let i = 0; i < nModels; i += 1) {
        let num = 0;
        let den = 0;
        for (const j of benchIds) {
          if (!(j in Y[i])) continue;
          const z = clamp(invertMonoSpline(Y[i][j], splines[j]), -FACTOR_Z_CLAMP, FACTOR_Z_CLAMP);
          const t = Math.max(tau[j], FACTOR_PREC_TAU_FLOOR);
          const r = Math.abs(z - theta[i]) / t;
          const w = (1 / (t * t)) * (r <= FACTOR_HUBER_DELTA ? 1 : FACTOR_HUBER_DELTA / r);
          num += w * z;
          den += w;
        }
        if (den > 0) theta[i] = num / den;
      }

      const { mean: mt, sd: st } = meanStd(theta);
      if (st > 1e-6) {
        for (let i = 0; i < nModels; i += 1) theta[i] = (theta[i] - mt) / st;
      }
    }

    // Final spline fit aligned to the final standardized θ (mean 0, sd 1).
    for (const j of benchIds) {
      const fitted = fitChannelSpline(j);
      splines[j] = fitted.spline;
      tau[j] = fitted.tau;
      stats[j].factorA = a[j];
      stats[j].factorB = b[j];
      stats[j].spline = splines[j];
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

// Stage 4 (offline calibration): Huber-IRLS (delta = 0.5) global effort potentials phi(e)
// on same-model explicit reliable effort pairs with 1 <= d <= 2, anchored at max = 0.
function calibrateEffortPotential(registry, stats, benchmarks = BENCHMARKS) {
  const channels = getScoringChannels(benchmarks);
  const obs = [];
  const adj = new Map();
  const addEdge = (u, v) => {
    if (!adj.has(u)) adj.set(u, new Set());
    if (!adj.has(v)) adj.set(v, new Set());
    adj.get(u).add(v);
    adj.get(v).add(u);
  };

  for (const entry of registry.values()) {
    const tiers = [];
    for (const [effort, scores] of entry.tiers.entries()) {
      if (RELIABLE_EFFORT_SET.has(effort) && effortRank(effort) >= 0) {
        tiers.push([effort, scores, effortRank(effort)]);
      }
    }
    for (let i = 0; i < tiers.length; i += 1) {
      for (let j = i + 1; j < tiers.length; j += 1) {
        let [e1, s1, r1] = tiers[i];
        let [e2, s2, r2] = tiers[j];
        if (r1 > r2) {
          [e1, s1, r1, e2, s2, r2] = [e2, s2, r2, e1, s1, r1];
        }
        const dist = r2 - r1;
        if (dist < 1 || dist > 2) continue;
        for (let c = 0; c < channels.length; c += 1) {
          const chId = channels[c].id;
          const stat = stats[chId];
          if (!stat || stat.max <= stat.min) continue;
          const v1 = s1[chId];
          const v2 = s2[chId];
          if (Number.isFinite(v1) && Number.isFinite(v2)) {
            obs.push({
              e1,
              e2,
              dz: calibratedZScore(v2, stat) - calibratedZScore(v1, stat),
            });
            addEdge(e1, e2);
          }
        }
      }
    }
  }

  // Only solve potentials for reliable tiers connected to the anchor "max".
  const connected = new Set();
  if (adj.has("max")) {
    const queue = ["max"];
    connected.add("max");
    while (queue.length) {
      const cur = queue.shift();
      for (const nxt of adj.get(cur) || []) {
        if (!connected.has(nxt)) {
          connected.add(nxt);
          queue.push(nxt);
        }
      }
    }
  }
  const free = RELIABLE_EFFORT_TIERS.filter((e) => e !== "max" && connected.has(e));
  if (!free.length) return { max: 0 };

  const idx = Object.fromEntries(free.map((e, i) => [e, i]));
  const filteredObs = obs.filter((o) => connected.has(o.e1) && connected.has(o.e2));
  const m = free.length;
  let phi = new Array(m).fill(0);

  for (let iter = 0; iter < EFFORT_POTENTIAL_MAX_ITER; iter += 1) {
    const A = Array.from({ length: m }, () => new Array(m).fill(0));
    const b = new Array(m).fill(0);
    for (let k = 0; k < filteredObs.length; k += 1) {
      const o = filteredObs[k];
      const i1 = o.e1 === "max" ? -1 : idx[o.e1];
      const i2 = o.e2 === "max" ? -1 : idx[o.e2];
      const pred = (i2 >= 0 ? phi[i2] : 0) - (i1 >= 0 ? phi[i1] : 0);
      const res = Math.abs(o.dz - pred);
      const w =
        res <= EFFORT_POTENTIAL_HUBER_DELTA ? 1 : EFFORT_POTENTIAL_HUBER_DELTA / res;
      if (i2 >= 0) {
        A[i2][i2] += w;
        b[i2] += w * o.dz;
      }
      if (i1 >= 0) {
        A[i1][i1] += w;
        b[i1] -= w * o.dz;
      }
      if (i1 >= 0 && i2 >= 0) {
        A[i1][i2] -= w;
        A[i2][i1] -= w;
      }
    }

    const aug = A.map((row, r) => [...row, b[r]]);
    for (let col = 0; col < m; col += 1) {
      let piv = col;
      for (let r = col + 1; r < m; r += 1) {
        if (Math.abs(aug[r][col]) > Math.abs(aug[piv][col])) piv = r;
      }
      if (Math.abs(aug[piv][col]) < 1e-12) continue;
      [aug[col], aug[piv]] = [aug[piv], aug[col]];
      for (let r = 0; r < m; r += 1) {
        if (r === col) continue;
        const factor = aug[r][col] / aug[col][col];
        for (let c = col; c <= m; c += 1) aug[r][c] -= factor * aug[col][c];
      }
    }

    let maxDiff = 0;
    const next = new Array(m);
    for (let i = 0; i < m; i += 1) {
      next[i] = Math.abs(aug[i][i]) > 1e-12 ? aug[i][m] / aug[i][i] : phi[i];
      maxDiff = Math.max(maxDiff, Math.abs(next[i] - phi[i]));
    }
    phi = next;
    if (maxDiff < EFFORT_POTENTIAL_TOL) break;
  }

  const out = {};
  for (const e of RELIABLE_EFFORT_TIERS) {
    if (e === "max") out[e] = 0;
    else if (e in idx) out[e] = phi[idx[e]];
  }
  return out;
}

function validateMonoSpline(spline, channelId) {
  if (!spline || typeof spline !== "object" || Array.isArray(spline)) {
    throw new Error(`校准标尺样条参数缺失或无效：${channelId}，请重建标尺`);
  }
  const { knots, smooth, b0, slopes } = spline;
  if (
    !Array.isArray(knots) ||
    knots.length < 1 ||
    !knots.every((k) => Number.isFinite(k))
  ) {
    throw new Error(`校准标尺样条节点无效：${channelId}，请重建标尺`);
  }
  for (let i = 1; i < knots.length; i += 1) {
    if (!(knots[i] > knots[i - 1])) {
      throw new Error(`校准标尺样条节点必须严格递增：${channelId}，请重建标尺`);
    }
  }
  if (!Number.isFinite(smooth) || smooth <= 0 || !Number.isFinite(b0)) {
    throw new Error(`校准标尺样条平滑或截距无效：${channelId}，请重建标尺`);
  }
  if (
    !Array.isArray(slopes) ||
    slopes.length !== knots.length + 1 ||
    !slopes.every((sl) => Number.isFinite(sl) && sl > 1e-9)
  ) {
    throw new Error(`校准标尺样条斜率必须严格为正：${channelId}，请重建标尺`);
  }
  Object.freeze(knots);
  Object.freeze(slopes);
  Object.freeze(spline);
}

function validateCalibration(snapshot, benchmarks = BENCHMARKS) {
  if (!Number.isSafeInteger(snapshot?.version) || snapshot.version < 1) {
    throw new Error("校准标尺版本无效");
  }
  const fields = ["min", "max", "bcLo", "bcScale", "bcLam", "factorA", "factorB", "tauLOO"];
  for (const { id } of getScoringChannels(benchmarks)) {
    const s = snapshot.channels?.[id];
    if (!s || !fields.every((k) => Number.isFinite(s[k])) || s.max <= s.min ||
        s.bcScale <= 0 || s.bcLam < 0 || s.bcLam > 1 || s.factorA <= 1e-9 ||
        s.tauLOO < FACTOR_TAU_MIN || s.tauLOO > FACTOR_TAU_MAX) {
      throw new Error(`校准标尺缺失或无效：${id}，请重建标尺`);
    }
    if (snapshot.version >= 3 || s.spline !== undefined) {
      validateMonoSpline(s.spline, id);
    }
    if (s.physicalBounds !== undefined && s.physicalBounds !== null) {
      if (
        !Array.isArray(s.physicalBounds) ||
        s.physicalBounds.length !== 2 ||
        !Number.isFinite(s.physicalBounds[0]) ||
        !Number.isFinite(s.physicalBounds[1]) ||
        s.physicalBounds[1] < s.physicalBounds[0]
      ) {
        throw new Error(`校准标尺物理上下界无效：${id}，请重建标尺`);
      }
      Object.freeze(s.physicalBounds);
    }
    Object.freeze(s);
  }
  if (snapshot.effortPotential !== undefined) {
    const ep = snapshot.effortPotential;
    if (!ep || typeof ep !== "object" || Array.isArray(ep)) {
      throw new Error("校准标尺档位势能表无效，请重建标尺");
    }
    for (const [k, v] of Object.entries(ep)) {
      if (ZERO_LIFT_EFFORTS.has(k) || !Number.isFinite(v)) {
        throw new Error(`校准标尺档位势能无效：${k}，请重建标尺`);
      }
    }
    if (Object.prototype.hasOwnProperty.call(ep, "max") && Math.abs(ep.max) > 1e-12) {
      throw new Error("校准标尺档位势能锚点 max 必须为 0");
    }
    Object.freeze(ep);
  }
  return Object.freeze(snapshot.channels);
}

function getEnabledBenchmarks() {
  return BENCHMARKS.filter((b) => state.enabled[b.id]);
}

function getActiveBenchmarks(enabledBenchmarks) {
  return enabledBenchmarks.filter((b) => (Number(state.weights[b.id]) || 0) > 0);
}

function resolveChannelRawScore(scoresByBench, ch) {
  const raw = scoresByBench[ch.id];
  return Number.isFinite(raw) ? raw : null;
}

function computeMleFromArrays(obsFlags, zArr, precArr, excludeIdx) {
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
  return { theta: num / precSum, precSum };
}

// Strictly convex, C∞ strictly monotone Pseudo-Huber M-estimator for Layer-1 μ.
// Optional (extraZ, extraPrec) injects eligible Layer-2 lifted donors at discounted precision
// without ever feeding back virtualZ or tier baselines (strictly non-circular DAG).
function computePseudoHuberMu(
  obsFlags,
  zArr,
  precArr,
  excludeIdx = -1,
  extraZ = null,
  extraPrec = null,
  delta = LAYER1_PSEUDO_HUBER_DELTA
) {
  let num = 0;
  let precSum = 0;
  let count = 0;
  for (let k = 0; k < obsFlags.length; k += 1) {
    if (k === excludeIdx) continue;
    if (obsFlags[k] && precArr[k] > 0) {
      num += precArr[k] * zArr[k];
      precSum += precArr[k];
      count += 1;
    } else if (!obsFlags[k] && extraPrec && extraPrec[k] > 0) {
      num += extraPrec[k] * extraZ[k];
      precSum += extraPrec[k];
      count += 1;
    }
  }
  if (precSum === 0) return { theta: 0, precSum: 0 };
  let mu = num / precSum;
  if (count <= 1 || !Number.isFinite(delta) || delta <= 0) {
    return { theta: mu, precSum };
  }
  const invDelta = 1 / delta;
  for (let iter = 0; iter < LAYER1_PSEUDO_HUBER_MAX_ITER; iter += 1) {
    let wNum = 0;
    let wDen = 0;
    for (let k = 0; k < obsFlags.length; k += 1) {
      if (k === excludeIdx) continue;
      let p = 0;
      let zk = 0;
      if (obsFlags[k] && precArr[k] > 0) {
        p = precArr[k];
        zk = zArr[k];
      } else if (!obsFlags[k] && extraPrec && extraPrec[k] > 0) {
        p = extraPrec[k];
        zk = extraZ[k];
      }
      if (p <= 0) continue;
      const r = (zk - mu) * invDelta;
      const w = p / Math.sqrt(1 + r * r);
      wNum += w * zk;
      wDen += w;
    }
    if (wDen <= 0) break;
    const next = wNum / wDen;
    if (Math.abs(next - mu) <= LAYER1_PSEUDO_HUBER_TOL) {
      mu = next;
      break;
    }
    mu = next;
  }
  return { theta: mu, precSum };
}

function measuredTier(effort, scoresByBench, tierMeta, model) {
  const { channels, stats, prec } = model;
  const n = channels.length;
  const obs = new Uint8Array(n);
  const z = new Float64Array(n);
  const mm = new Float64Array(n);
  let coverage = 0;
  channels.forEach((ch, j) => {
    const raw = resolveChannelRawScore(scoresByBench, ch);
    if (raw === null) return;
    obs[j] = 1;
    coverage += ch.ratio;
    z[j] = calibratedZScore(raw, stats[ch.id]);
    mm[j] = minmaxScore(raw, stats[ch.id]);
  });
  const { theta: obsMle, precSum } = computeMleFromArrays(obs, z, prec, -1);
  const { theta: obsOnlyMu } = computePseudoHuberMu(obs, z, prec, -1);
  return {
    effort, rank: effortRank(effort), displayLabel: effort === UNLABELED_EFFORT ? "未标注" : effort,
    scoresByBench, tierMeta, obs, z, mm, obsMle, obsOnlyMu, mle: obsOnlyMu, precSum,
    coverage: roundCoverage(coverage),
    virtualZ: z.slice(), virtualMM: mm.slice(), donors: new Array(n),
  };
}

// Eligibility and weights depend only on the measurement mask and the fixed scale.
// In particular, improving a donor's unrelated score cannot reduce the target.
function channelDonors(target, tiers, j, model) {
  const { channels, prec, effortPotential } = model;
  if (target.rank < 0 || !prec[j]) return [];
  const donors = [];
  let total = 0;
  for (const s of tiers) {
    const distance = Math.abs(target.rank - s.rank);
    if (s.rank < 0 || distance < 1 || distance > 2 || !s.obs[j]) continue;
    const shared = new Set();
    for (let k = 0; k < channels.length; k++) {
      if (prec[k] && target.obs[k] && s.obs[k] && channels[k].parentId !== channels[j].parentId) {
        shared.add(channels[k].parentId);
      }
    }
    if (shared.size < 2) continue;
    const otherPrecision = s.precSum - prec[j];
    const weight = Math.exp(-distance / 2) / (1 / prec[j] + 1 / otherPrecision);
    const lift = effortLift(s.effort, target.effort, effortPotential);
    total += weight;
    donors.push({
      effort: s.effort,
      weight,
      raw: resolveChannelRawScore(s.scoresByBench, channels[j]),
      z: s.z[j],
      mm: s.mm[j],
      lift,
      liftedZ: s.z[j] + lift,
    });
  }
  for (const donor of donors) donor.weight /= total;
  return donors;
}

function completeTier(t, tiers, model) {
  const n = model.channels.length;
  const liftedDonorZByChannel = new Float64Array(n);
  const donorMuPrec = new Float64Array(n);
  let hasAnyDonor = false;

  // Pass 1 (strictly non-circular): resolve eligible Layer-2 donors from observed masks and real donor scores only.
  model.channels.forEach((ch, j) => {
    // Real observed scores are SACRED: never clip, shrink, or modify them.
    if (t.obs[j]) return;
    const donors = channelDonors(t, tiers, j, model);
    t.donors[j] = donors;
    if (donors.length) {
      let liftedDonorZ = 0;
      for (const donor of donors) {
        liftedDonorZ += donor.weight * donor.liftedZ;
      }
      liftedDonorZByChannel[j] = liftedDonorZ;
      donorMuPrec[j] = LAYER2_MU_PREC_SCALE * model.prec[j];
      hasAnyDonor = true;
    }
  });

  // Pass 2: Compute Layer-1 baseline μ via strictly monotone Pseudo-Huber M-estimator over
  // own observed channels plus eligible Layer-2 lifted donors at discounted precision (0.5 / τ_j²).
  t.mle = hasAnyDonor
    ? computePseudoHuberMu(t.obs, t.z, model.prec, -1, liftedDonorZByChannel, donorMuPrec).theta
    : t.obsOnlyMu;

  // Pass 3: Populate missing-cell virtual Z and Min-Max predictions (physicalBounds clip missing cells ONLY).
  model.channels.forEach((ch, j) => {
    if (t.obs[j]) return;
    const stat = model.stats[ch.id];
    const donors = t.donors[j];
    if (!donors || !donors.length) {
      t.virtualZ[j] = clipPredictedZ(t.mle, stat);
      t.virtualMM[j] = predictedZToMM(t.mle, stat);
      return;
    }
    const liftedDonorZ = liftedDonorZByChannel[j];
    const zHatRaw = LAYER2_DONOR_WEIGHT * liftedDonorZ + LAYER2_OWN_WEIGHT * t.mle;
    t.virtualZ[j] = clipPredictedZ(zHatRaw, stat);
    // Min-Max scale-consistent blending: map each component through exact forward spline + inverse Box-Cox,
    // clip to physicalBounds if defined, and convert to Min-Max [0, 100] before blending.
    t.virtualMM[j] =
      LAYER2_DONOR_WEIGHT * predictedZToMM(liftedDonorZ, stat) +
      LAYER2_OWN_WEIGHT * predictedZToMM(t.mle, stat);
  });
  return t;
}

function buildImputationModel(registry, stats, channels, effortPotential = EFFORT_POTENTIAL) {
  const prec = channels.map(({ id }) => {
    const s = stats[id];
    return s && s.max > s.min && s.tauLOO > 0 ? 1 / (s.tauLOO ** 2) : 0;
  });
  const model = {
    key: channels.map((ch) => ch.id).join("|"),
    channels,
    registry,
    stats,
    effortPotential,
    prec,
    tierMap: new Map(),
    modelTiersByKey: new Map(),
    models: [],
  };
  for (const [key, entry] of registry) {
    const tiers = Array.from(entry.tiers, ([effort, scores]) =>
      measuredTier(effort, scores, entry.tierMeta?.get(effort) || {}, model)
    );
    for (const t of tiers) {
      completeTier(t, tiers, model);
      model.tierMap.set(`${key}\0${t.effort}`, t);
    }
    model.modelTiersByKey.set(key, tiers);
    model.models.push({ key, displayName: entry.displayName, vendor: entry.vendor, tiers });
  }
  return model;
}

function getImputationModel(registry, stats, channels, effortPotential = EFFORT_POTENTIAL) {
  if (
    IMPUTATION_CACHE.registry !== registry ||
    IMPUTATION_CACHE.stats !== stats ||
    IMPUTATION_CACHE.effortPotential !== effortPotential
  ) {
    IMPUTATION_CACHE = { registry, stats, effortPotential, byKey: new Map() };
  }
  const active = channels.filter((ch) => state.enabled[ch.parentId] && state.weights[ch.parentId] > 0);
  const key = active.map((ch) => ch.id).join("|");
  const cache = IMPUTATION_CACHE.byKey;
  if (!cache.has(key)) {
    if (cache.size >= 8) cache.delete(cache.keys().next().value);
    cache.set(key, buildImputationModel(registry, stats, active, effortPotential));
  }
  return cache.get(key);
}

function scoringWeights(channels) {
  const weights = channels.map((ch) => state.weights[ch.parentId] * ch.ratio);
  return { weights, total: weights.reduce((a, b) => a + b, 0), minmax: state.method === "minmax" };
}

function scoreTier(t, { weights, total, minmax }) {
  if (!total || !t.coverage || !t.precSum) return { composite: null, coverage: 0 };
  const values = minmax ? t.virtualMM : t.virtualZ;
  let sum = 0;
  for (let j = 0; j < weights.length; j++) sum += weights[j] * values[j];
  const mean = sum / total;
  const unbounded = minmax ? mean : 50 + 15 * mean;
  return { composite: clamp(unbounded, 0, 100), unbounded, coverage: t.coverage };
}

// Modified/synthetic scores follow the same completion and aggregation as the cached table.
function compositeFromScores(scores, active, stats, total, channels = getScoringChannels(active),
                             modelKey = null, effort = null, model = null) {
  if (total <= 0) return { composite: null, coverage: 0 };
  const valid = (channels || getScoringChannels(active))
    .filter((ch) => state.enabled[ch.parentId] && state.weights[ch.parentId] > 0);
  const ep = model?.effortPotential ?? EFFORT_POTENTIAL;
  if (
    !model ||
    model.stats !== stats ||
    model.effortPotential !== ep ||
    model.key !== valid.map((ch) => ch.id).join("|")
  ) {
    model = getImputationModel(model?.registry || (stats === STATS && REGISTRY) || new Map(), stats, valid, ep);
  }
  const t = measuredTier(effort, scores, {}, model);
  if (t.coverage < computeEffectiveMinCoverage()) return { composite: null, coverage: t.coverage };
  completeTier(t, model.modelTiersByKey.get(modelKey) || [], model);
  return scoreTier(t, scoringWeights(model.channels));
}

function getBenchCellInfo(scoresByBench, tierMeta, benchId, stats = STATS) {
  const subs = getSubchannels(benchId);
  if (!subs) {
    const raw = scoresByBench[benchId];
    if (raw === undefined || !Number.isFinite(raw)) return null;
    return { raw, sortVal: raw, tag: "", isSubchannel: false };
  }
  const observedSubs = [];
  for (let i = 0; i < subs.length; i += 1) {
    const sub = subs[i];
    const val = scoresByBench[sub.id];
    if (val !== undefined && Number.isFinite(val)) {
      observedSubs.push({ sub, val });
    }
  }
  if (!observedSubs.length) return null;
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
    subValues,
    observed: typeof meta.observed === "number" && Number.isFinite(meta.observed) ? meta.observed : null,
    totalTasks: typeof meta.totalTasks === "number" && Number.isFinite(meta.totalTasks) ? meta.totalTasks : null,
  };
}

function rankQualifyingTiers(qualifyingTiers, channels, prec, scoring) {
  const count = qualifyingTiers.length;
  if (count <= 1) {
    if (count === 1) {
      const only = qualifyingTiers[0];
      only.isPrimary = true;
      only.selectionMode = "single";
      only.selectionScore = null;
      only.sharedChannelCount = 0;
      only.tierCount = 1;
    }
    return qualifyingTiers;
  }

  const { weights, minmax } = scoring;
  const sharedIndices = [];
  let sharedWeightTotal = 0;
  for (let j = 0; j < channels.length; j += 1) {
    const w = weights[j];
    if (w <= 0 || !prec[j]) continue;
    let allObserved = true;
    for (let i = 0; i < count; i += 1) {
      if (!qualifyingTiers[i].source.obs[j]) {
        allObserved = false;
        break;
      }
    }
    if (allObserved) {
      sharedIndices.push(j);
      sharedWeightTotal += w;
    }
  }

  if (sharedIndices.length > 0 && sharedWeightTotal > 0) {
    for (let i = 0; i < count; i += 1) {
      const t = qualifyingTiers[i];
      const vals = minmax ? t.source.mm : t.source.z;
      let sum = 0;
      for (let k = 0; k < sharedIndices.length; k += 1) {
        const j = sharedIndices[k];
        sum += weights[j] * vals[j];
      }
      t.selectionScore = sum / sharedWeightTotal;
      t.selectionMode = "intersection";
      t.sharedChannelCount = sharedIndices.length;
      t.tierCount = count;
    }
  } else {
    const netAdv = new Float64Array(count);
    let overlapPairs = 0;
    for (let a = 0; a < count; a += 1) {
      const srcA = qualifyingTiers[a].source;
      const valsA = minmax ? srcA.mm : srcA.z;
      for (let b = a + 1; b < count; b += 1) {
        const srcB = qualifyingTiers[b].source;
        const valsB = minmax ? srcB.mm : srcB.z;
        let num = 0;
        let den = 0;
        for (let j = 0; j < channels.length; j += 1) {
          const w = weights[j];
          if (w > 0 && prec[j] && srcA.obs[j] && srcB.obs[j]) {
            num += w * (valsA[j] - valsB[j]);
            den += w;
          }
        }
        if (den > 0) {
          const adv = num / den;
          netAdv[a] += adv;
          netAdv[b] -= adv;
          overlapPairs += 1;
        }
      }
    }
    for (let i = 0; i < count; i += 1) {
      const t = qualifyingTiers[i];
      t.selectionScore = netAdv[i];
      t.selectionMode = "pairwise";
      t.sharedChannelCount = overlapPairs;
      t.tierCount = count;
    }
  }

  // Strictly observed-only tie-breaking:
  // 1) shared active positive-weight observed score (intersection or pairwise fallback),
  // 2) active positive-weight observed coverage count,
  // 3) precision-weighted observed Z-mean μ on active positive-weight benchmarks,
  // 4) deterministic stable tie-breaker on tier id (never estimated composite or effortRank).
  qualifyingTiers.sort((a, b) => {
    const selDiff = b.selectionScore - a.selectionScore;
    if (Math.abs(selDiff) > 1e-12) return selDiff;
    const covDiff = b.coverage - a.coverage;
    if (Math.abs(covDiff) > 1e-9) return covDiff;
    const mleDiff = b.source.obsMle - a.source.obsMle;
    if (Math.abs(mleDiff) > 1e-12) return mleDiff;
    return a.effort < b.effort ? -1 : a.effort > b.effort ? 1 : 0;
  });

  for (let i = 0; i < count; i += 1) {
    qualifyingTiers[i].isPrimary = i === 0;
  }
  return qualifyingTiers;
}

function computeEffectiveMinCoverage() {
  return Math.max(DEFAULT_MIN_COVERAGE, state.minCoverage);
}

function computeRows(registry, stats, effortPotential = EFFORT_POTENTIAL) {
  const enabledBenchmarks = getEnabledBenchmarks();
  const activeBenchmarks = getActiveBenchmarks(enabledBenchmarks);
  const effectiveMinCoverage = computeEffectiveMinCoverage();
  if (activeBenchmarks.length < effectiveMinCoverage) return [];
  const imputationModel = getImputationModel(
    registry,
    stats,
    getScoringChannels(activeBenchmarks),
    effortPotential
  );
  const scoring = scoringWeights(imputationModel.channels);
  const rows = [];
  const models = imputationModel.models;
  for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
    const model = models[mIdx];
    const tiers = model.tiers;
    const qualifyingTiers = [];
    for (let tIdx = 0; tIdx < tiers.length; tIdx += 1) {
      const t = tiers[tIdx];
      if (t.coverage < effectiveMinCoverage - 1e-9 || !t.precSum) continue;
      qualifyingTiers.push({
        effort: t.effort,
        displayLabel: t.displayLabel,
        scoresByBench: t.scoresByBench,
        tierMeta: t.tierMeta,
        composite: null,
        unbounded: null,
        coverage: t.coverage,
        isPrimary: false,
        selectionMode: "single",
        selectionScore: null,
        sharedChannelCount: 0,
        tierCount: 1,
        source: t,
      });
    }
    if (!qualifyingTiers.length) continue;
    rankQualifyingTiers(qualifyingTiers, imputationModel.channels, imputationModel.prec, scoring);
    const winner = qualifyingTiers[0];
    const { composite, unbounded } = scoreTier(winner.source, scoring);
    winner.composite = composite;
    winner.unbounded = unbounded;
    rows.push({
      key: model.key,
      displayName: model.displayName,
      vendor: model.vendor,
      winningEffort: winner.effort,
      winningEffortLabel: winner.displayLabel,
      scoresByBench: winner.scoresByBench,
      tierMeta: winner.tierMeta,
      composite,
      unbounded,
      coverage: winner.coverage,
      selectionMode: winner.selectionMode,
      sharedChannelCount: winner.sharedChannelCount,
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

function formatEquivalentRaw(raw, bench = null) {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return "—";
  if (bench && bench.unit === "elo") {
    const roundedInt = Math.round(raw);
    return String(Object.is(roundedInt, -0) ? 0 : roundedInt);
  }
  const rounded = Math.round(raw * 10) / 10;
  return (Object.is(rounded, -0) ? 0 : rounded).toFixed(1);
}

// Compute the active-mode raw-scale equivalent for a Layer 2 (donor-backed) missing channel
// on a primary tier ONLY. Returns null for observed cells, Layer 1 (no-donor) cells,
// inactive/zero-weight channels, or non-primary effort tiers.
function getLayer2ChannelEquivalent(tier, channelIndex, channelId, bench, stats = STATS, method = state.method) {
  if (!tier || tier.isPrimary !== true || !tier.source) return null;
  const src = tier.source;
  if (channelIndex < 0 || channelIndex >= src.obs.length || src.obs[channelIndex]) return null;
  const donors = src.donors[channelIndex];
  if (!donors || !donors.length) return null;
  const stat = stats?.[channelId];
  if (!stat) return null;
  const isMinmax = method === "minmax";
  const blendedValue = isMinmax ? src.virtualMM[channelIndex] : src.virtualZ[channelIndex];
  const raw = isMinmax
    ? invMinmaxScore(blendedValue, stat)
    : zToClippedRaw(blendedValue, stat);
  if (raw === null || !Number.isFinite(raw)) return null;
  return {
    channelId,
    method: isMinmax ? "minmax" : "zscore",
    raw,
    formatted: formatEquivalentRaw(raw, bench),
    blendedValue,
    donors,
  };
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
  const v = String(vendor || "").replace(/\s+/g, " ").trim();
  if (!v) return "";
  return VENDOR_ALIASES[v.toLowerCase()] || v;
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
    totalEl.textContent = `权重合计 ${total}`;
    totalEl.classList.toggle("is-zero", total <= 0);
  }

  ensureWeightBarSegments();
  const bar = document.getElementById("weight-bar");

  BENCHMARKS.forEach((b) => {
    const enabled = Boolean(state.enabled[b.id]);
    const w = Number(state.weights[b.id]) || 0;
    const share = enabled && w > 0 && total > 0 ? (w / total) * 100 : 0;
    const shareText = formatSharePercent(share);

    const valEl = document.getElementById(`weight-val-${b.id}`);
    if (valEl) valEl.textContent = String(w);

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
        <span class="weight-value" id="weight-val-${b.id}">${w}</span>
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
      const unchangedMask = (state.weights[id] > 0) === (w > 0);
      state.weights[id] = w;
      if (state.preset !== "custom") document.querySelector(".preset-active")?.classList.remove("preset-active");
      state.preset = "custom";
      updateWeightSummary();
      persistState();
      if (!unchangedMask || !refreshWeightedRows?.()) renderTable();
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
    coverageSlider.min = String(DEFAULT_MIN_COVERAGE);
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

/* ---------- Floating Benchmark Header, Channel & Composite Tooltips ---------- */
function hideBenchTooltip() {
  const tip = document.getElementById("bench-tooltip");
  if (tip) {
    tip.classList.add("hidden");
    tip.classList.remove("is-wide");
  }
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
  tip.classList.remove("is-wide");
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
      <span class="tt-pill">权重 ${w} · 实际 ${formatSharePercent(share)}</span>
      <span class="tt-pill">${count} 条 · ${statusLabel}</span>
    </div>
    ${bench.notes ? `<p class="tt-notes">${escapeHTML(bench.notes)}</p>` : ""}
    <div class="tt-foot">
      <span>${getSubchannels(bench.id) ? "按实测分路的校准 Z 值排序，非原始分" : "点击表头按该榜排序"}</span>
      <span>来源见权重面板 / 页脚</span>
    </div>
  `;

  positionFloatingTooltip(th, tip);
}

function buildCellTooltipData(payload) {
  if (!payload) return null;
  const { bench, benchIdx, modelName, effortLabel, cellInfo, tier } = payload;
  const channels = getScoringChannels(getActiveBenchmarks(getEnabledBenchmarks()));
  const subs = getScoringChannels([bench]);
  const isMinmax = state.method === "minmax";
  const isActiveBench = (Number(state.weights[bench.id]) || 0) > 0 && Boolean(state.enabled[bench.id]);
  const items = subs.map((sub) => {
    const val = sub.key ? cellInfo?.subValues?.[sub.key] : cellInfo?.raw;
    const hasVal = typeof val === "number" && Number.isFinite(val);
    const j = channels.findIndex((ch) => ch.id === sub.id);
    let layer = hasVal ? "observed" : "inactive";
    let equivalent = null;
    let donors = [];
    let bounds = null;
    if (!hasVal && j >= 0 && tier) {
      if (tier.isPrimary !== true) {
        layer = "non-primary";
      } else {
        donors = tier.source?.donors?.[j] || [];
        bounds = getValidPhysicalBounds(STATS?.[sub.id]);
        if (donors.length) {
          layer = "layer2";
          equivalent = getLayer2ChannelEquivalent(tier, j, sub.id, bench, STATS, state.method);
        } else {
          layer = "layer1";
        }
      }
    }
    return {
      sub,
      val: hasVal ? val : null,
      hasVal,
      channelIndex: j,
      layer,
      equivalent,
      donors,
      bounds,
    };
  });
  return {
    bench,
    benchIdx,
    modelName,
    effortLabel,
    cellInfo,
    tier,
    method: isMinmax ? "minmax" : "zscore",
    isActiveBench,
    items,
  };
}

function showCellTooltip(td, payload) {
  const tip = document.getElementById("bench-tooltip");
  if (!tip || !payload) return;
  const data = buildCellTooltipData(payload);
  if (!data) return;
  tip.classList.add("is-wide");
  const { bench, benchIdx, modelName, effortLabel, cellInfo, tier, method, isActiveBench, items } = data;
  const meta = benchMeta(bench);
  const methodLabel = method === "minmax" ? "Min-Max" : "Z-Score";
  const rowsHtml = items
    .map((item) => {
      const { sub, val, hasVal, layer, equivalent, donors, bounds } = item;
      let taskNote = "";
      if (hasVal && sub.key === "agentic" && cellInfo?.observed !== null && cellInfo?.observed !== undefined) {
        taskNote =
          cellInfo.totalTasks !== null && cellInfo.totalTasks !== undefined
            ? ` <span class="tt-sub-meta">(${cellInfo.observed}/${cellInfo.totalTasks} 题)</span>`
            : ` <span class="tt-sub-meta">(${cellInfo.observed} 题)</span>`;
      }
      let equivHtml = "";
      let source = "";
      if (layer === "non-primary") {
        source = "该档位仅作分项实测对照，不单独计综合分；主档缺测时若满足邻档条件可作参考。";
      } else if (layer === "layer2") {
        const boundNote = bounds
          ? `；缺测预测按 [${bounds[0]}, ${bounds[1]}] 物理上下界截断`
          : "";
        const references = donors.map((d) => {
          const liftNote = d.lift > 1e-9 ? `，非负档位提升 +${d.lift.toFixed(2)}σ` : "";
          return `${escapeHTML(d.effort)} 实测 ${fmt(d.raw, bench)}（占该项 ${(LAYER2_DONOR_WEIGHT * 100 * d.weight).toFixed(1)}%${liftNote}）`;
        }).join("、");
        if (equivalent) {
          const prefix = sub.tag ? `${escapeHTML(sub.label)} ` : "";
          equivHtml = `<div class="tt-equiv-line">${prefix}后台计权等效约 <strong class="tt-equiv-val">${escapeHTML(equivalent.formatted)}</strong><span class="tt-equiv-note">（仅参与综合分权重，非实测）</span></div>`;
        }
        source = `经验混合权重：75% 邻档实测 + 非负档位提升校准，25% 主档跨榜基准（M3）：${references}${boundNote}。本档实际高低未知，实测分一律原样采用。`;
      } else if (layer === "layer1") {
        const boundNote = bounds
          ? `；缺测预测按 [${bounds[0]}, ${bounds[1]}] 物理上下界截断`
          : "";
        source = `无合格邻档，该项权重全部使用主档精度加权跨榜基准（M3）${boundNote}。`;
      }
      return `
        <div class="tt-sub-block">
          <div class="tt-sub-row">
            <span class="tt-sub-label">${sub.tag ? `${escapeHTML(sub.label)} · ${sub.ratio * 100}%` : "本档"}</span>
            <span class="tt-sub-val">${hasVal ? `实测 ${fmt(val, bench)}${taskNote}` : "未测 · 不计覆盖"}</span>
          </div>
          ${equivHtml}
          ${source ? `<div class="tt-source-note">${source}</div>` : ""}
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
      <span>${isActiveBench
        ? tier?.isPrimary !== true
          ? `本档实测覆盖 ${formatCoverage(tier.coverage)} · 仅作分项对照，不单独计综合分`
          : `本档实测覆盖 ${formatCoverage(tier.coverage)} · ${methodLabel} · 估计不参与单榜排名`
        : "权重为 0，仅展示，不参与估计、计分或覆盖"}</span>
    </div>
  `;

  positionFloatingTooltip(td, tip);
}

function registerCompositeTip(registry, modelName, tier) {
  const id = registry.push({ modelName, tier }) - 1;
  return ` data-comp-tip="${id}" tabindex="0"`;
}

// Derive the explanation from the same active mask and completed vectors, on demand.
function buildCompositeTooltipData(tier) {
  const t = tier.source;
  const active = getActiveBenchmarks(getEnabledBenchmarks());
  const channels = getScoringChannels(active);
  const { weights, total, minmax } = scoringWeights(channels);
  const values = minmax ? t.virtualMM : t.virtualZ;
  const ownOnlyMu = Number.isFinite(t.obsOnlyMu) ? t.obsOnlyMu : t.mle;
  let measured = 0;
  let neighbor = 0;
  let delta = 0;
  const items = channels.map((ch, j) => {
    const share = weights[j] / total;
    const label = `${benchMeta(ch.bench).shortName}${ch.tag ? ` · ${ch.tag}` : ""}`;
    let source = "实测";
    if (t.obs[j]) {
      measured += share;
    } else {
      const ownBase = minmax
        ? predictedZToMM(ownOnlyMu, STATS[ch.id])
        : clipPredictedZ(ownOnlyMu, STATS[ch.id]);
      delta += share * (values[j] - ownBase) * (minmax ? 1 : 15);
      if (t.donors[j].length) {
        source = "邻档 75% / 基准 25%";
        neighbor += LAYER2_DONOR_WEIGHT * share;
      } else {
        source = "M3 本档基准";
      }
    }
    return { label, share, source };
  });
  return {
    items, measured, neighbor, own: Math.max(0, 1 - measured - neighbor),
    baseline: tier.unbounded - delta, delta, activeCount: active.length, minmax,
  };
}

function showCompositeTooltip(td, { modelName, tier }) {
  const tip = document.getElementById("bench-tooltip");
  const data = buildCompositeTooltipData(tier);
  const pct = (share) => `${(share * 100).toFixed(1)}%`;
  let primaryNote = "";
  if (tier.tierCount >= 2) {
    if (tier.selectionMode === "intersection") {
      primaryNote = `主档由 ${tier.tierCount} 个达标档位在 ${tier.sharedChannelCount} 个共测正权通道上加权择优；`;
    } else if (tier.selectionMode === "pairwise" && tier.sharedChannelCount > 0) {
      primaryNote = `主档由 ${tier.tierCount} 个达标档位两两共测正权通道净优势择优；`;
    } else {
      primaryNote = `各达标档位无共测正权通道，按纯实测覆盖与精度均值择优为主档；`;
    }
  }
  tip.classList.add("is-wide");
  tip.innerHTML = `
    <div class="tt-head"><span class="tt-title">${escapeHTML(modelName)} (${escapeHTML(tier.displayLabel)}) · ${tier.composite.toFixed(2)}</span></div>
    <div class="tt-meta">
      <span class="tt-pill">实测覆盖 ${formatCoverage(tier.coverage)}/${data.activeCount}</span>
      <span class="tt-pill">固定标尺 v${calibrationVersion} · ${data.minmax ? "Min-Max" : "Z-Score"}</span>
    </div>
    <div>实测 ${pct(data.measured)} · 本档基准 ${pct(data.own)} · 邻档 ${pct(data.neighbor)}</div>
    <div class="tt-sub-rows tt-comp-list">${data.items.map((item) => `
      <div class="tt-comp-row">
        <span class="tt-comp-name">${escapeHTML(item.label)}</span>
        <span class="tt-comp-val">${item.source} · ${pct(item.share)}</span>
      </div>`).join("")}</div>
    <div class="tt-comp-note">${primaryNote}无合格邻档用稳健跨榜基准（M3 本档基准，Pseudo-Huber 精度加权并按 0.5/τ² 折减纳入合格邻档）；有合格邻档用 75% 邻档实测 + 非负档位提升校准、25% 主档跨榜基准（经验混合权重${data.minmax ? "，先经单调样条与逆 Box-Cox 还原、按物理上下界截断并映射到各榜百分制再混合" : "，仅对有明确定义上下界的缺测预测做物理截断"}）。实测分一律原样采用，估计不计覆盖。</div>
    <div class="tt-foot">仅本档 ${data.baseline.toFixed(3)} · 邻档调整 ${data.delta >= 0 ? "+" : ""}${data.delta.toFixed(3)}${tier.unbounded !== tier.composite ? " · 限至 0–100" : ""}</div>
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
  tier,
  modelName,
  effortLabel
) {
  const isZeroWeight = (Number(state.weights[bench.id]) || 0) <= 0;
  const isMissing = !cellInfo;
  const isBest =
    !isMissing &&
    bestByBench[bench.id] !== null &&
    Math.abs(cellInfo.sortVal - bestByBench[bench.id]) < 1e-9;
  const heat = includeHeat && !isMissing ? heatBucket(cellInfo.sortVal, quantilesByBench[bench.id]) : "";
  const isSub = Boolean(!isMissing && cellInfo.isSubchannel);
  const cls = [
    "cell-score",
    isMissing ? "missing" : "",
    isZeroWeight ? "is-zero-weight" : "",
    isBest ? "is-best" : "",
    isSub ? "has-subchannel" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const heatAttr = heat ? ` data-heat="${heat}"` : "";
  let tipAttr = "";
  if ((isSub || isMissing) && subTipRegistry) {
    const tipId = subTipRegistry.length;
    subTipRegistry.push({ bench, benchIdx, modelName, effortLabel, cellInfo, tier });
    tipAttr = ` data-cell-tip="${tipId}" tabindex="0"`;
  }
  let content = "—";
  if (!isMissing) {
    const numStr = fmt(cellInfo.raw, bench);
    const tagHtml = cellInfo.tag ? `<sup class="subchannel-tag">${escapeHTML(cellInfo.tag)}</sup>` : "";
    if (isBest) {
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
  subTipRegistry
) {
  if (!row.hasMultipleEfforts || !row.qualifyingTiers || row.qualifyingTiers.length < 2) return "";
  const totalTiers = row.qualifyingTiers.length;
  return row.qualifyingTiers
    .map((tier, idx) => {
      const cells = enabledBenchmarks
        .map((b) => {
          const bIdx = benchIndexMap.get(b.id) ?? 0;
          const cellInfo = getBenchCellInfo(tier.scoresByBench, tier.tierMeta, b.id, stats);
          return renderBenchCell(
            b,
            bIdx,
            cellInfo,
            bestByBench,
            null,
            false,
            subTipRegistry,
            tier,
            row.displayName,
            tier.displayLabel
          );
        })
        .join("");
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
          <td class="composite-cell effort-composite is-empty"></td>
          ${cells}
          <td class="${tierCovCls}">${formatCoverage(tier.coverage)}/${activeCount}</td>
        </tr>
      `;
    })
    .join("");
}

// When the same tiers win, changing positive weights cannot alter cells, coverage
// or column distributions. Keep those DOM nodes and their measured-score tips.
let refreshWeightedRows = null;

function makeWeightRefresh(tbody, tips, rankedRows, defaultOrder) {
  const rendered = new Map(rankedRows.map((row, i) => {
    const tr = tbody.rows[i];
    const cell = tr.querySelector(".composite-cell");
    return [row.key, { tr, cell, rank: tr.querySelector(".rank-num"), tip: tips[cell.dataset.compTip] }];
  }));
  return () => {
    const rows = sortRows(computeRows(REGISTRY, STATS), STATS);
    if (rows.length !== rendered.size ||
        rows.some((r) => rendered.get(r.key)?.tip.tier.source !== r.qualifyingTiers[0].source)) {
      return false;
    }
    hideBenchTooltip();
    rows.forEach((row, i) => {
      const { tr, cell, rank, tip } = rendered.get(row.key);
      tip.tier = row.qualifyingTiers[0];
      const value = fmt(row.composite);
      if (cell.textContent !== value) cell.textContent = value;
      const n = i + 1;
      if (rank.textContent !== formatRank(n)) {
        rank.textContent = formatRank(n);
        rank.className = defaultOrder && n <= 3 ? `rank-num rank-${n}` : "rank-num";
        tr.classList.toggle("rank-1-row", defaultOrder && n === 1);
      }
      if (tr !== tbody.rows[i]) tbody.insertBefore(tr, tbody.rows[i]);
    });
    return true;
  };
}

// Raw evidence is still available when no tier qualifies. This path never
// computes a composite or picks a winning tier.
function singleBoardMeasurements(registry, stats, benchId) {
  const rows = [];
  for (const entry of registry.values()) {
    for (const [effort, scores] of entry.tiers) {
      const info = getBenchCellInfo(scores, entry.tierMeta.get(effort), benchId, stats);
      if (!info) continue;
      const label = effort === UNLABELED_EFFORT ? "未标注" : effort;
      if (!matchesFilter({ ...entry, winningEffortLabel: label })) continue;
      rows.push({ name: entry.displayName, label, info });
    }
  }
  const dir = state.sortKey === benchId && state.sortDir === "asc" ? 1 : -1;
  return rows.sort((a, b) => dir * (a.info.sortVal - b.info.sortVal));
}

function renderCoverageNotice(tbody, colCount, enabled, active, minimum) {
  const reason = !enabled.length ? "尚未勾选榜单"
    : !active.length ? "已勾选榜单的权重全部为 0"
    : active.length < minimum ? `当前只有 ${active.length} 个正权榜单`
    : "没有档位满足当前实测覆盖要求";
  const message = `${reason}，不生成综合排名。每个档位须实测至少 ${minimum} 个正权榜单。`;
  const bench = enabled.find(b => b.id === uiFilter.preview) || active[0] || enabled[0];
  tbody.innerHTML = `<tr><td class="empty-cell" colspan="${colCount}">
    <div role="status">${message}</div>
    ${bench ? `<div class="measurement-preview">
      <label>查看单榜实测 <select class="compact-select" id="measurement-select">
        ${enabled.map(b => `<option value="${escapeHTML(b.id)}"${b === bench ? " selected" : ""}>${escapeHTML(b.name)}</option>`).join("")}
      </select></label>
      <ul id="measurement-list" aria-live="polite"></ul>
    </div>` : "请先勾选榜单以查看单榜实测。"}
  </td></tr>`;
  if (!bench) return;
  const select = document.getElementById("measurement-select");
  const list = document.getElementById("measurement-list");
  const show = (b) => {
    const rows = singleBoardMeasurements(REGISTRY, STATS, b.id);
    list.innerHTML = rows.map(({ name, label, info }) =>
      `<li><span>${escapeHTML(name)} · ${escapeHTML(label)}</span><strong>${fmt(info.raw, b)}${escapeHTML(info.tag)}</strong></li>`
    ).join("") || "<li>当前筛选下没有该榜实测记录。</li>";
  };
  select.onchange = () => {
    uiFilter.preview = select.value;
    show(enabled.find(b => b.id === select.value));
  };
  show(bench);
}

function renderTable() {
  hideBenchTooltip();
  refreshWeightedRows = null;
  const stats = STATS;
  const allRows = sortRows(computeRows(REGISTRY, stats), stats);
  const enabledBenchmarks = getEnabledBenchmarks();
  const activeBenchmarks = getActiveBenchmarks(enabledBenchmarks);
  const activeCount = activeBenchmarks.length;
  const effectiveMinCoverage = computeEffectiveMinCoverage();
  const totalWeight = computeActiveWeightTotal();
  const isMinmax = state.method === "minmax";
  const coverageValue = document.getElementById("coverage-val");
  if (coverageValue) {
    coverageValue.title =
      effectiveMinCoverage > activeCount
        ? `当前只有 ${activeCount} 个正权榜单，未达到最低覆盖 ${effectiveMinCoverage}`
        : "";
  }

  const colCount = 4 + enabledBenchmarks.length;
  renderColgroup(enabledBenchmarks);

  const methodSub = isMinmax ? "Min-Max" : "Z-Score";
  const compositeTitle = `标尺 v${calibrationVersion} · ${methodSub} · 纯实测共测选主档 + M3 本档基准与 75%/25% 非负提升邻档融合。悬停综合分查看权重来源`;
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
      if (!allRows.length && th.dataset.benchId) uiFilter.preview = th.dataset.benchId;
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
  const compTipRegistry = [];

  const tbody = document.getElementById("tbody");
  if (!allRows.length) {
    renderCoverageNotice(tbody, colCount, enabledBenchmarks, activeBenchmarks, effectiveMinCoverage);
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
            const cellInfo = getBenchCellInfo(r.scoresByBench, r.tierMeta, b.id, stats);
            return renderBenchCell(
              b,
              bIdx,
              cellInfo,
              bestByBench,
              quantilesByBench,
              true,
              subTipRegistry,
              r.qualifyingTiers[0],
              r.displayName,
              r.winningEffortLabel
            );
          })
          .join("");

        const compTipAttr = registerCompositeTip(compTipRegistry, r.displayName, r.qualifyingTiers[0]);
        const compCls = "composite-cell has-comp-tip";

        let effortEl;
        if (r.hasMultipleEfforts) {
          effortEl = `
            <button type="button" class="effort-badge effort-badge-expandable expand-toggle" data-key="${r.key}" aria-expanded="${isExpanded}" title="点击展开全部 ${r.qualifyingTiers.length} 个达标推理档位的分项实测对比">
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
        const vendorLabel = normalizeVendorGroup(r.vendor);

        const mainRow = `
          <tr class="${rowCls}" data-key="${r.key}" data-effort="${escapeHTML(r.winningEffort)}">
            <td class="col-rank"><span class="${rankCls}">${formatRank(r.rank)}</span></td>
            <td class="${modelTdCls}" ${r.hasMultipleEfforts ? `data-expand-key="${r.key}"` : ""}>
              <div class="model-cell-inner">
                <div class="model-title-line">
                  <span class="vendor-dot" style="background:${vendorColor(vendorLabel)}" aria-hidden="true"></span>
                  <span class="model-title" title="${escapeHTML(r.displayName)}">${escapeHTML(r.displayName)}</span>
                </div>
                <div class="model-meta-line">
                  ${effortEl}
                  ${vendorLabel ? `<span class="vendor-tag" title="${escapeHTML(vendorLabel)}">${escapeHTML(vendorLabel)}</span>` : ""}
                </div>
              </div>
            </td>
            <td class="${compCls}"${compTipAttr}>${fmt(r.composite)}</td>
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
              subTipRegistry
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

    const showTip = (event) => {
      const td = event.target.closest("td");
      if (!td) return;
      if (td.dataset.compTip !== undefined) showCompositeTooltip(td, compTipRegistry[td.dataset.compTip]);
      if (td.dataset.cellTip !== undefined) showCellTooltip(td, subTipRegistry[td.dataset.cellTip]);
    };
    tbody.onmouseover = tbody.onfocusin = tbody.onclick = showTip;
    tbody.onmouseout = tbody.onfocusout = hideBenchTooltip;
    tbody.onkeydown = (event) => {
      if (event.key === "Escape") hideBenchTooltip();
    };
    if (visibleRows.length === allRows.length && tbody.rows?.length === allRows.length) {
      refreshWeightedRows = makeWeightRefresh(tbody, compTipRegistry, rankedRows, isDefaultRankOrder);
    }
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
    if (!allRows.length) {
      statusText.textContent = `综合榜暂无达标档位 · 最低实测覆盖 ${effectiveMinCoverage}`;
    } else if (visibleRows.length !== allRows.length) {
      statusText.textContent = `已筛选显示 ${visibleRows.length} / ${allRows.length} 个达标模型（保留全榜排名）`;
    } else {
      statusText.textContent = `每模型按共测榜单择优展示主档综合分（共 ${allRows.length} 个模型，其中 ${multiCount} 个可展开各档实测对比）`;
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
  const [snapshot] = await Promise.all([
    loadJSON("config/calibration.json"), loadAllData(), loadModelAliases(),
  ]);
  STATS = validateCalibration(snapshot);
  EFFORT_POTENTIAL = snapshot.effortPotential || Object.freeze({});
  calibrationVersion = snapshot.version;
  document.getElementById("scale-version").textContent = `固定标尺 v${calibrationVersion}`;
  updateLatestTimestamp();
  REGISTRY = buildUnifiedTable();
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

// Node entry for scripts/rebuild-calibration.mjs. The browser only reads the snapshot.
if (typeof module !== "undefined" && module.exports) {
  module.exports = function buildCalibration(benchmarks, data, aliases, version) {
    BENCHMARKS = benchmarks;
    DATA = data;
    MODEL_ALIASES = aliases;
    const registry = buildUnifiedTable();
    const channels = computeStatsByBenchmark(registry);
    const effortPotential = calibrateEffortPotential(registry, channels, benchmarks);
    const snapshot = { version, channels, effortPotential };
    validateCalibration(snapshot);
    return snapshot;
  };
} else {
  main().catch((err) => {
    console.error(err);
    document.getElementById("tbody").innerHTML = `<tr><td class="empty-cell">加载失败：${escapeHTML(err.message)}</td></tr>`;
  });
}
