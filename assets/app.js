// BenchMix 前端：加载各榜单数据，支持自定义权重、预设、缺考惩罚开关和最低覆盖过滤。
//
// 计分方法：
// - zscore：主流模型池稳健 Z-Score + 跨榜锚点对齐（按主流池重中心化）+ 可选贝叶斯收缩。
// - minmax：传统线性拉伸（每档截断到 [0, 100]）+ 向各榜主流池经验中位加权先验贝叶斯收缩，仅供对照。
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
const ALIGN_ITERATIONS = 5;
const ALIGN_DAMPING = 0.6;
const ALIGN_SCALE_MIN = 0.4;
const ALIGN_SCALE_MAX = 2.5;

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

let state = {
  weights: {},
  enabled: {},
  sortKey: "composite",
  sortDir: "desc",
  method: "zscore",
  expanded: {},
  weightsPanelOpen: false,
  penaltyEnabled: true,
  minCoverage: DEFAULT_MIN_COVERAGE,
  preset: "balanced",
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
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
  state.penaltyEnabled = true;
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
  state.penaltyEnabled = base.penaltyEnabled !== false;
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
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    /* ignore quota / private-mode issues */
  }
  history.replaceState(null, "", location.pathname + location.search);
  applyWeightsPanelState();
  renderPresetBar();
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

function buildUnifiedTable() {
  const registry = new Map();
  for (const b of BENCHMARKS) {
    const d = DATA[b.id];
    if (!d || !Array.isArray(d.models)) continue;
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
          tiers: new Map(), // effort -> { [benchId]: maxScoreWithinThatEffort }
        });
      }
      const entry = registry.get(key);
      if (!entry.vendor && row.vendor) entry.vendor = row.vendor;
      if (!entry.tiers.has(effort)) entry.tiers.set(effort, {});
      const scoresByBench = entry.tiers.get(effort);
      if (!(b.id in scoresByBench) || row.score > scoresByBench[b.id]) {
        scoresByBench[b.id] = row.score;
      }
    }
  }

  // Attach single-entry unlabeled benchmark scores ONLY when that benchmark has zero explicit-effort
  // rows for the model, moving them onto the model's primary flagship tier (high/xhigh/max).
  for (const entry of registry.values()) {
    const unlabeled = entry.tiers.get(UNLABELED_EFFORT);
    if (!unlabeled) continue;
    const explicitBenches = new Set();
    const flagshipCandidates = [];
    for (const [effort, scoresByBench] of entry.tiers.entries()) {
      if (effort === UNLABELED_EFFORT) continue;
      const benches = Object.keys(scoresByBench);
      for (const bid of benches) explicitBenches.add(bid);
      if (FLAGSHIP_EFFORTS.has(effort)) {
        flagshipCandidates.push({ effort, count: benches.length });
      }
    }
    if (!flagshipCandidates.length) continue;
    const loneBenches = Object.entries(unlabeled).filter(([bid]) => !explicitBenches.has(bid));
    if (!loneBenches.length) continue;
    flagshipCandidates.sort((a, b) => b.count - a.count || effortRank(b.effort) - effortRank(a.effort));
    const targetScores = entry.tiers.get(flagshipCandidates[0].effort);
    for (const [bid, score] of loneBenches) {
      targetScores[bid] = score;
      delete unlabeled[bid];
    }
    if (Object.keys(unlabeled).length === 0) {
      entry.tiers.delete(UNLABELED_EFFORT);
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

function computeStatsByBenchmark(registry) {
  // Build one best raw score per (model, benchmark) so multi-effort models don't skew scale stats.
  const bestByModel = [];
  for (const entry of registry.values()) {
    const best = {};
    for (const scoresByBench of entry.tiers.values()) {
      for (const [benchId, v] of Object.entries(scoresByBench)) {
        if (v !== undefined && (!(benchId in best) || v > best[benchId])) {
          best[benchId] = v;
        }
      }
    }
    const count = Object.keys(best).length;
    if (count > 0) bestByModel.push({ best, count });
  }

  // v1 Anchor Scale: compute robust med/sigma on the mainstream pool (>= 3 benchmarks).
  const stats = {};
  for (const b of BENCHMARKS) {
    const allValues = [];
    const mainstreamValues = [];
    for (const m of bestByModel) {
      if (b.id in m.best) {
        allValues.push(m.best[b.id]);
        if (m.count >= ANCHOR_MIN_BENCHMARKS) mainstreamValues.push(m.best[b.id]);
      }
    }
    if (!allValues.length) {
      stats[b.id] = {
        min: 0,
        max: 0,
        med: 0,
        sigma: 1,
        minmaxMed: 50,
        alignA: 1,
        alignB: 0,
        muOther: 0,
        sdOther: 1,
        overlapCount: 0,
      };
      continue;
    }
    const min = Math.min(...allValues);
    const max = Math.max(...allValues);
    const scaleValues = mainstreamValues.length >= ANCHOR_MIN_POOL ? mainstreamValues : allValues;
    const med = median(scaleValues);
    const mad = median(scaleValues.map((v) => Math.abs(v - med)));
    let sigma = 1.4826 * mad;
    if (!sigma || sigma <= 0) {
      sigma = meanStd(scaleValues).sd || 1;
    }
    const minmaxScaleValues =
      max > min
        ? scaleValues.map((v) => clamp(((v - min) / (max - min)) * 100, 0, 100))
        : [50];
    const minmaxMed = median(minmaxScaleValues) ?? 50;
    stats[b.id] = {
      min,
      max,
      med,
      sigma,
      minmaxMed,
      alignA: 1,
      alignB: 0,
      muOther: 0,
      sdOther: 1,
      overlapCount: mainstreamValues.length,
    };
  }

  // v2 Anchor Alignment: damped iterative affine calibration over overlapping models.
  const zModels = bestByModel.map((m) => {
    const rawZ = {};
    for (const [k, v] of Object.entries(m.best)) {
      const s = stats[k];
      rawZ[k] = s && s.sigma > 0 ? (v - s.med) / s.sigma : 0;
    }
    return { count: m.count, rawZ };
  });
  const currentZ = (m, k) => {
    const s = stats[k];
    return clamp(s.alignA * m.rawZ[k] + s.alignB, -3, 3);
  };

  for (let iter = 0; iter < ALIGN_ITERATIONS; iter += 1) {
    const next = {};
    for (const b of BENCHMARKS) {
      const k = b.id;
      const s = stats[k];
      const zkValues = [];
      const otherValues = [];
      for (const m of zModels) {
        if (m.count < ANCHOR_MIN_BENCHMARKS || !(k in m.rawZ)) continue;
        let otherSum = 0;
        let otherCount = 0;
        for (const j of Object.keys(m.rawZ)) {
          if (j === k) continue;
          otherSum += currentZ(m, j);
          otherCount += 1;
        }
        if (otherCount < ANCHOR_MIN_BENCHMARKS - 1) continue;
        zkValues.push(currentZ(m, k));
        otherValues.push(otherSum / otherCount);
      }
      if (zkValues.length < 3) {
        next[k] = {
          a: s.alignA,
          b: s.alignB,
          muOther: s.muOther,
          sdOther: s.sdOther,
          overlapCount: zkValues.length,
        };
        continue;
      }
      const { mean: muK, sd: sdK } = meanStd(zkValues);
      const { mean: muOther, sd: sdOther } = meanStd(otherValues);
      if (sdK <= 1e-6 || sdOther <= 1e-6) {
        next[k] = {
          a: s.alignA,
          b: s.alignB,
          muOther,
          sdOther,
          overlapCount: zkValues.length,
        };
        continue;
      }
      const stepRatio = clamp(sdOther / sdK, ALIGN_SCALE_MIN, ALIGN_SCALE_MAX);
      const targetA = clamp(stepRatio * s.alignA, ALIGN_SCALE_MIN, ALIGN_SCALE_MAX);
      const effectiveRatio = s.alignA > 1e-6 ? targetA / s.alignA : stepRatio;
      const targetB = muOther + effectiveRatio * (s.alignB - muK);
      next[k] = {
        a: s.alignA + ALIGN_DAMPING * (targetA - s.alignA),
        b: s.alignB + ALIGN_DAMPING * (targetB - s.alignB),
        muOther,
        sdOther,
        overlapCount: zkValues.length,
      };
    }

    for (const b of BENCHMARKS) {
      const k = b.id;
      const u = next[k];
      stats[k].alignA = u.a;
      stats[k].alignB = u.b;
      stats[k].muOther = u.muOther;
      stats[k].sdOther = u.sdOther;
      stats[k].overlapCount = u.overlapCount;
    }

    // Re-center and unit-scale across mainstream model entries (>= 3 benchmarks) so z = 0 (50)
    // matches the mainstream pool center, falling back to all entries only when < 2 exist.
    const mainstreamEntries = [];
    const allEntries = [];
    for (const m of zModels) {
      for (const k of Object.keys(m.rawZ)) {
        const z = currentZ(m, k);
        allEntries.push(z);
        if (m.count >= ANCHOR_MIN_BENCHMARKS) mainstreamEntries.push(z);
      }
    }
    const centerEntries = mainstreamEntries.length >= 2 ? mainstreamEntries : allEntries;
    const { mean: globalMean, sd: globalSd } = meanStd(centerEntries);
    if (globalSd > 1e-6) {
      for (const b of BENCHMARKS) {
        const s = stats[b.id];
        s.alignA = clamp(s.alignA / globalSd, ALIGN_SCALE_MIN, ALIGN_SCALE_MAX);
        s.alignB = (s.alignB - globalMean) / globalSd;
      }
    }
  }

  return stats;
}

function currentLambda(totalActiveWeight) {
  return state.penaltyEnabled ? totalActiveWeight * 0.125 : 0;
}

function getEnabledBenchmarks() {
  return BENCHMARKS.filter((b) => state.enabled[b.id]);
}

function getActiveBenchmarks(enabledBenchmarks) {
  return enabledBenchmarks.filter((b) => (Number(state.weights[b.id]) || 0) > 0);
}

function compositeFromScores(scoresByBench, activeBenchmarks, stats, lambda, minmaxPrior = 50) {
  const method = state.method;
  let weightedSum = 0;
  let weightTotal = 0;
  let coverage = 0;
  for (const b of activeBenchmarks) {
    const raw = scoresByBench[b.id];
    if (raw === undefined) continue;
    const w = Number(state.weights[b.id]) || 0;
    if (w <= 0) continue;
    const s = stats[b.id];
    let z;
    if (method === "minmax") {
      z = s.max > s.min ? clamp(((raw - s.min) / (s.max - s.min)) * 100, 0, 100) : 50;
    } else {
      const rawZ = s.sigma > 0 ? (raw - s.med) / s.sigma : 0;
      const alignA = Number.isFinite(s.alignA) ? s.alignA : 1;
      const alignB = Number.isFinite(s.alignB) ? s.alignB : 0;
      z = clamp(alignA * rawZ + alignB, -3, 3);
    }
    weightedSum += z * w;
    weightTotal += w;
    coverage += 1;
  }
  if (weightTotal <= 0) return { composite: null, coverage: 0 };
  const prior = Number.isFinite(minmaxPrior) ? minmaxPrior : 50;
  const composite =
    method === "minmax"
      ? clamp((weightedSum + lambda * prior) / (weightTotal + lambda), 0, 100)
      : clamp(50 + 15 * (weightedSum / (weightTotal + lambda)), 0, 100);
  return { composite, coverage };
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
  const effectiveMinCoverage = computeEffectiveMinCoverage(activeBenchmarks);
  let totalActiveWeight = 0;
  let minmaxPriorWeightedSum = 0;
  for (const b of activeBenchmarks) {
    const w = Number(state.weights[b.id]) || 0;
    totalActiveWeight += w;
    minmaxPriorWeightedSum += w * (stats[b.id] && Number.isFinite(stats[b.id].minmaxMed) ? stats[b.id].minmaxMed : 50);
  }
  const lambda = currentLambda(totalActiveWeight);
  const minmaxPrior = totalActiveWeight > 0 ? minmaxPriorWeightedSum / totalActiveWeight : 50;

  const rows = [];
  for (const [key, entry] of registry.entries()) {
    const qualifyingTiers = [];
    for (const [effort, scoresByBench] of entry.tiers.entries()) {
      const { composite, coverage } = compositeFromScores(
        scoresByBench,
        activeBenchmarks,
        stats,
        lambda,
        minmaxPrior
      );
      if (coverage <= 0 || coverage < effectiveMinCoverage) continue;
      qualifyingTiers.push({
        effort,
        displayLabel: effort === UNLABELED_EFFORT ? "未标注" : effort,
        scoresByBench,
        composite,
        coverage,
      });
    }
    if (!qualifyingTiers.length) continue;
    qualifyingTiers.sort(compareTiers);
    const winner = qualifyingTiers[0];
    rows.push({
      key,
      displayName: entry.displayName,
      vendor: entry.vendor,
      winningEffort: winner.effort,
      winningEffortLabel: winner.displayLabel,
      scoresByBench: winner.scoresByBench,
      composite: winner.composite,
      coverage: winner.coverage,
      qualifyingTiers,
      hasMultipleEfforts: qualifyingTiers.length >= 2,
    });
  }
  return rows;
}

function sortRows(rows) {
  const dir = state.sortDir === "asc" ? 1 : -1;
  return rows.slice().sort((a, b) => {
    let av, bv;
    if (state.sortKey === "composite") {
      av = a.composite ?? -Infinity;
      bv = b.composite ?? -Infinity;
    } else if (state.sortKey === "coverage") {
      av = a.coverage;
      bv = b.coverage;
    } else if (state.sortKey === "name") {
      return dir * a.displayName.localeCompare(b.displayName);
    } else {
      av = a.scoresByBench[state.sortKey] ?? -Infinity;
      bv = b.scoresByBench[state.sortKey] ?? -Infinity;
    }
    if (av === bv) {
      return (b.composite ?? -Infinity) - (a.composite ?? -Infinity);
    }
    return dir * (av - bv);
  });
}

function fmt(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return Math.round(n * 10) / 10;
}

function statusInfo(status) {
  if (status === "ok") return { cls: "status-ok", label: "正常" };
  if (status === "pending") return { cls: "status-empty", label: "还没抓取过" };
  if (status === "empty") return { cls: "status-empty", label: "本次没抓到数据" };
  return { cls: "status-error", label: "抓取失败" };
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
        `<button class="pill-btn preset-btn${state.preset === id ? " preset-active" : ""}" data-preset="${id}">${preset.label}</button>`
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

function benchColor(bench, idx) {
  return BENCH_COLORS[bench.id] || BENCH_COLOR_FALLBACK[idx % BENCH_COLOR_FALLBACK.length];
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
    const w = Number(state.weights[b.id]) || 0;
    const enabled = Boolean(state.enabled[b.id]);
    const row = document.createElement("div");
    row.className = `bench-row${enabled ? "" : " is-disabled"}`;
    row.dataset.id = b.id;
    row.style.setProperty("--bench-color", benchColor(b, idx));
    row.innerHTML = `
      <div class="bench-row-top">
        <label title="${b.name}">
          <input type="checkbox" class="enable-toggle" data-id="${b.id}" ${enabled ? "checked" : ""} />
          <span class="status-dot ${statusClass}" title="${statusLabel}"></span>
          <span class="bench-row-name">${b.name}</span>
        </label>
        <a href="${b.official_url}" target="_blank" rel="noopener">来源 ↗</a>
      </div>
      <div class="bench-slider-row">
        <input type="range" class="weight-slider" data-id="${b.id}" min="0" max="${MAX_WEIGHT}" step="1" value="${w}" />
        <span class="weight-value" id="weight-val-${b.id}">${w}%</span>
      </div>
      <div class="weight-share" id="weight-share-${b.id}">实际 0%</div>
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

  const penaltyToggle = document.getElementById("penalty-toggle");
  if (penaltyToggle) {
    penaltyToggle.checked = state.penaltyEnabled;
    penaltyToggle.onchange = (e) => {
      state.penaltyEnabled = e.target.checked;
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

function renderEffortSubRows(row, enabledBenchmarks, activeCount) {
  if (!row.hasMultipleEfforts || !row.qualifyingTiers || row.qualifyingTiers.length < 2) return "";
  return row.qualifyingTiers
    .map((tier, idx) => {
      const cells = enabledBenchmarks
        .map((b) => {
          const raw = tier.scoresByBench[b.id];
          const cls = raw === undefined ? "cell-score missing" : "cell-score";
          return `<td class="${cls}">${raw === undefined ? "—" : fmt(raw)}</td>`;
        })
        .join("");
      const compositeClass =
        tier.composite === null
          ? "composite-cell effort-composite missing"
          : "composite-cell effort-composite";
      const rowClass = idx === 0 ? "effort-subrow is-winner" : "effort-subrow";
      return `
        <tr class="${rowClass}" data-parent-key="${row.key}" data-effort="${tier.effort}">
          <td class="model-name effort-label">↳ ${tier.displayLabel}</td>
          <td class="${compositeClass}">${fmt(tier.composite)}</td>
          ${cells}
          <td class="coverage-tag">${tier.coverage} / ${activeCount}</td>
        </tr>
      `;
    })
    .join("");
}

function renderTable() {
  const registry = REGISTRY || buildUnifiedTable();
  const stats = STATS || computeStatsByBenchmark(registry);
  const rows = sortRows(computeRows(registry, stats));
  const enabledBenchmarks = getEnabledBenchmarks();
  const activeBenchmarks = getActiveBenchmarks(enabledBenchmarks);
  const activeCount = activeBenchmarks.length;
  const effectiveMinCoverage = computeEffectiveMinCoverage(activeBenchmarks);
  const coverageValue = document.getElementById("coverage-val");
  if (coverageValue) {
    coverageValue.title =
      state.minCoverage > activeCount
        ? `当前仅 ${activeCount} 个有效权重榜单（权重 > 0%），实际按最低覆盖 ${effectiveMinCoverage} 计算`
        : "";
  }
  const compositeLabel = state.method === "minmax" ? "综合分（Min-Max）" : "综合分（Z-Score）";
  const colCount = 3 + enabledBenchmarks.length;

  const thead = document.getElementById("thead-row");
  thead.innerHTML = `
    <th data-sort="name">模型</th>
    <th data-sort="composite">${compositeLabel}</th>
    ${enabledBenchmarks.map((b) => `<th data-sort="${b.id}">${b.name}</th>`).join("")}
    <th data-sort="coverage">覆盖榜单数</th>
  `;
  thead.querySelectorAll("th").forEach((th) => {
    th.classList.toggle("sort-active", th.dataset.sort === state.sortKey);
    th.addEventListener("click", () => {
      if (state.sortKey === th.dataset.sort) {
        state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      } else {
        state.sortKey = th.dataset.sort;
        state.sortDir = "desc";
      }
      persistState();
      renderTable();
    });
  });

  const tbody = document.getElementById("tbody");
  if (!rows.length) {
    let emptyMsg;
    if (!enabledBenchmarks.length) {
      emptyMsg = "请至少勾选 1 个榜单以计算综合分。";
    } else if (!activeCount) {
      emptyMsg = "当前已启用榜单的权重合计为 0%，请将至少 1 个榜单的权重调高至大于 0%。";
    } else {
      emptyMsg = `没有符合当前过滤条件的模型（当前最低覆盖 ${effectiveMinCoverage} 个有效榜单）。`;
    }
    tbody.innerHTML = `<tr><td colspan="${colCount}">${emptyMsg}</td></tr>`;
  } else {
    tbody.innerHTML = rows
      .map((r) => {
        const cells = enabledBenchmarks
          .map((b) => {
            const raw = r.scoresByBench[b.id];
            const cls = raw === undefined ? "missing" : "";
            return `<td class="cell-score ${cls}">${raw === undefined ? "—" : fmt(raw)}</td>`;
          })
          .join("");
        const expandToggle = r.hasMultipleEfforts
          ? `<span class="expand-toggle" data-key="${r.key}">${state.expanded[r.key] ? "▾" : "▸"}</span>`
          : `<span class="expand-toggle placeholder"></span>`;
        const badgeCls =
          r.winningEffort === UNLABELED_EFFORT
            ? "effort-badge effort-badge-unlabeled"
            : "effort-badge";
        const effortBadge = `<span class="${badgeCls}">${r.winningEffortLabel}</span>`;
        const mainRow = `
          <tr class="model-main-row" data-key="${r.key}" data-effort="${r.winningEffort}">
            <td class="model-name">${expandToggle}${r.displayName}${effortBadge}<span class="vendor-tag">${r.vendor}</span></td>
            <td class="composite-cell">${fmt(r.composite)}</td>
            ${cells}
            <td class="coverage-tag">${r.coverage} / ${activeCount}</td>
          </tr>
        `;
        const detailRows = state.expanded[r.key] ? renderEffortSubRows(r, enabledBenchmarks, activeCount) : "";
        return mainRow + detailRows;
      })
      .join("");

    tbody.querySelectorAll(".expand-toggle:not(.placeholder)").forEach((el) => {
      el.addEventListener("click", (e) => {
        const key = e.target.dataset.key;
        state.expanded[key] = !state.expanded[key];
        persistState();
        renderTable();
      });
    });
  }

  document.getElementById("model-count").textContent = rows.length;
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
  REGISTRY = buildUnifiedTable();
  STATS = computeStatsByBenchmark(REGISTRY);
  renderPresetBar();
  renderPanel();
  renderTable();
  setupWeightsToggle();

  document.getElementById("reset-btn").addEventListener("click", () => {
    resetToDefaults();
  });

  document.getElementById("share-btn").addEventListener("click", async () => {
    persistState();
    try {
      await navigator.clipboard.writeText(location.href);
      const btn = document.getElementById("share-btn");
      const old = btn.textContent;
      btn.textContent = "已复制链接";
      setTimeout(() => (btn.textContent = old), 1500);
    } catch (e) {
      alert("复制失败，请手动复制地址栏链接");
    }
  });
}

main().catch((err) => {
  console.error(err);
  document.getElementById("tbody").innerHTML = `<tr><td>加载失败：${err.message}</td></tr>`;
});
