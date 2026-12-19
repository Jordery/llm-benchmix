// BenchMix 前端：加载各榜单数据，支持自定义权重、预设、缺考惩罚开关和最低覆盖过滤。
//
// 计分方法：
// - zscore：稳健 Z-Score + 可选贝叶斯收缩。
// - minmax：传统线性拉伸，仅供对照。
//
// 模型对齐：先走与 scripts/common.py 一致的规范化（保留日期数字、补全 Claude/GPT 前缀），
// 再查 config/model_aliases.json。主行只显示干净模型名，分数取该模型全部推理档位中的最高分。
// 展开后用与主表相同列的档位子行展示各档位原始分；只有该档位覆盖了模型全部已测榜单时才显示综合分。
// 主行档位徽标仅在所有已测榜单的最高分都来自同一档位时显示。

const STORAGE_KEY = "benchmix_state_v2";

const EFFORT_CANON = {
  none: "none",
  minimal: "minimal",
  min: "minimal",
  low: "low",
  medium: "medium",
  med: "medium",
  high: "high",
  xhigh: "xhigh",
  "x-high": "xhigh",
  extrahigh: "xhigh",
  extra: "xhigh",
  max: "max",
  ultra: "ultra",
  persistent: "persistent",
};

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

let state = {
  weights: {},
  enabled: {},
  sortKey: "composite",
  sortDir: "desc",
  method: "zscore",
  expanded: {},
  weightsPanelOpen: false,
  penaltyEnabled: true,
  minCoverage: 0,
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

function defaultWeight(bench) {
  return PRESETS.balanced.weights[bench.id] ?? bench.default_weight ?? 10;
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
  state.minCoverage = 0;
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
  state.method = base.method || "zscore";
  state.expanded = { ...(base.expanded || {}) };
  state.penaltyEnabled = base.penaltyEnabled !== false;
  state.minCoverage = Number(base.minCoverage) || 0;
  state.preset = base.preset || "balanced";
  state.weightsPanelOpen = Boolean(base.weightsPanelOpen);
  state.sortKey = base.sortKey || "composite";
  state.sortDir = base.sortDir === "asc" ? "asc" : "desc";
  for (const b of BENCHMARKS) {
    if (!(b.id in state.weights)) state.weights[b.id] = defaultWeight(b);
    if (!(b.id in state.enabled)) state.enabled[b.id] = true;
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
  const order = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
  const idx = order.indexOf(effort);
  return idx === -1 ? -1 : idx;
}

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
      if (!registry.has(key)) {
        registry.set(key, {
          displayName: canonicalDisplay,
          vendor: row.vendor || "",
          perBenchmark: {},
          perBenchmarkEffort: {},
          perBenchmarkDetail: {},
        });
      }
      const entry = registry.get(key);
      if (!entry.vendor && row.vendor) entry.vendor = row.vendor;
      const effort = extractEffortFromRow(row);
      if (!(b.id in entry.perBenchmark) || row.score > entry.perBenchmark[b.id]) {
        entry.perBenchmark[b.id] = row.score;
        entry.perBenchmarkEffort[b.id] = effort;
      }
      if (!entry.perBenchmarkDetail[b.id]) entry.perBenchmarkDetail[b.id] = [];
      entry.perBenchmarkDetail[b.id].push({
        raw: row.model,
        score: row.score,
        effort,
      });
    }
  }
  for (const entry of registry.values()) {
    for (const bid of Object.keys(entry.perBenchmarkDetail)) {
      entry.perBenchmarkDetail[bid].sort((a, c) => c.score - a.score);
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

function computeStatsByBenchmark(registry) {
  const stats = {};
  for (const b of BENCHMARKS) {
    const values = [];
    for (const entry of registry.values()) {
      const v = entry.perBenchmark[b.id];
      if (v !== undefined) values.push(v);
    }
    if (!values.length) {
      stats[b.id] = { min: 0, max: 0, med: 0, sigma: 1 };
      continue;
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const med = median(values);
    const absDev = values.map((v) => Math.abs(v - med));
    const mad = median(absDev);
    let sigma = 1.4826 * mad;
    if (!sigma || sigma <= 0) {
      const mean = values.reduce((a, c) => a + c, 0) / values.length;
      const variance = values.reduce((a, c) => a + (c - mean) ** 2, 0) / values.length;
      sigma = Math.sqrt(variance) || 1;
    }
    stats[b.id] = { min, max, med, sigma };
  }
  return stats;
}

function currentLambda(totalActiveWeight) {
  return state.penaltyEnabled ? totalActiveWeight * 0.125 : 0;
}

function compositeFromScores(scoresByBench, enabledBenchmarks, stats, lambda) {
  const method = state.method;
  let weightedSum = 0;
  let weightTotal = 0;
  let coverage = 0;
  for (const b of enabledBenchmarks) {
    const raw = scoresByBench[b.id];
    if (raw === undefined) continue;
    const w = Number(state.weights[b.id]) || 0;
    const s = stats[b.id];
    let z;
    if (method === "minmax") {
      z = s.max > s.min ? ((raw - s.min) / (s.max - s.min)) * 100 : 50;
    } else {
      z = s.sigma > 0 ? clamp((raw - s.med) / s.sigma, -3, 3) : 0;
    }
    weightedSum += z * w;
    weightTotal += w;
    coverage += 1;
  }
  if (weightTotal <= 0) return { composite: null, coverage: 0 };
  const composite =
    method === "minmax"
      ? weightedSum / weightTotal
      : clamp(50 + 15 * (weightedSum / (weightTotal + lambda)), 0, 100);
  return { composite, coverage };
}

const UNLABELED_EFFORT = "__unlabeled__";
const PARTIAL_EFFORT_COMPOSITE_HINT = "仅部分榜单测了该档位，不单独计算全榜综合分";

function computeEffortGroups(entry, enabledBenchmarks, stats, lambda) {
  const effortMap = new Map();
  for (const b of enabledBenchmarks) {
    const detail = entry.perBenchmarkDetail[b.id];
    if (!detail) continue;
    for (const d of detail) {
      const label = d.effort || UNLABELED_EFFORT;
      if (!effortMap.has(label)) effortMap.set(label, {});
      const g = effortMap.get(label);
      if (!(b.id in g) || d.score > g[b.id]) g[b.id] = d.score;
    }
  }
  const activeBenchIds = enabledBenchmarks
    .filter((b) => entry.perBenchmark[b.id] !== undefined)
    .map((b) => b.id);
  const groups = [];
  for (const [label, scoresByBench] of effortMap.entries()) {
    const coverage = Object.keys(scoresByBench).length;
    const coversAll =
      activeBenchIds.length > 0 && activeBenchIds.every((id) => scoresByBench[id] !== undefined);
    const composite = coversAll
      ? compositeFromScores(scoresByBench, enabledBenchmarks, stats, lambda).composite
      : null;
    groups.push({
      label,
      displayLabel: label === UNLABELED_EFFORT ? "未标注" : label,
      scoresByBench,
      composite,
      coverage,
      coversAll,
    });
  }
  groups.sort((a, b) => {
    if (a.label === UNLABELED_EFFORT) return 1;
    if (b.label === UNLABELED_EFFORT) return -1;
    return effortRank(b.label) - effortRank(a.label);
  });
  return groups;
}

function sharedEffortBadge(entry, enabledBenchmarks) {
  const efforts = [];
  for (const b of enabledBenchmarks) {
    if (entry.perBenchmark[b.id] === undefined) continue;
    efforts.push(entry.perBenchmarkEffort[b.id] || null);
  }
  if (!efforts.length) return null;
  const first = efforts[0];
  if (!first) return null;
  return efforts.every((effort) => effort === first) ? first : null;
}

function computeRows(registry, stats) {
  const method = state.method;
  const enabledBenchmarks = BENCHMARKS.filter((b) => state.enabled[b.id]);
  let totalActiveWeight = 0;
  for (const b of enabledBenchmarks) totalActiveWeight += Number(state.weights[b.id]) || 0;
  const lambda = currentLambda(totalActiveWeight);

  const rows = [];
  for (const [key, entry] of registry.entries()) {
    let weightedSum = 0;
    let weightTotal = 0;
    let coverage = 0;
    const normalized = {};
    for (const b of enabledBenchmarks) {
      const raw = entry.perBenchmark[b.id];
      if (raw === undefined) continue;
      const w = Number(state.weights[b.id]) || 0;
      const s = stats[b.id];
      let z;
      if (method === "minmax") {
        z = s.max > s.min ? ((raw - s.min) / (s.max - s.min)) * 100 : 50;
      } else {
        z = s.sigma > 0 ? clamp((raw - s.med) / s.sigma, -3, 3) : 0;
      }
      normalized[b.id] = z;
      weightedSum += z * w;
      weightTotal += w;
      coverage += 1;
    }
    let composite = null;
    if (weightTotal > 0) {
      if (method === "minmax") {
        composite = weightedSum / weightTotal;
      } else {
        const shrunk = weightedSum / (weightTotal + lambda);
        composite = clamp(50 + 15 * shrunk, 0, 100);
      }
    }
    const effortGroups = computeEffortGroups(entry, enabledBenchmarks, stats, lambda);
    rows.push({
      key,
      displayName: entry.displayName,
      vendor: entry.vendor,
      perBenchmark: entry.perBenchmark,
      perBenchmarkDetail: entry.perBenchmarkDetail,
      normalized,
      coverage,
      composite,
      effortGroups,
      perBenchmarkEffort: entry.perBenchmarkEffort,
      topEffort: sharedEffortBadge(entry, enabledBenchmarks),
      hasMultipleEfforts: effortGroups.length >= 2,
    });
  }
  return rows.filter((r) => r.coverage >= (Number(state.minCoverage) || 0));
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
      av = a.perBenchmark[state.sortKey] ?? -Infinity;
      bv = b.perBenchmark[state.sortKey] ?? -Infinity;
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

function renderPanel() {
  const panel = document.getElementById("bench-list");
  panel.innerHTML = "";
  for (const b of BENCHMARKS) {
    const d = DATA[b.id];
    const status = d ? d.status : "unknown";
    const { cls: statusClass, label: statusLabel } = statusInfo(status);
    const row = document.createElement("div");
    row.className = "bench-row";
    row.innerHTML = `
      <div class="bench-row-top">
        <label>
          <input type="checkbox" class="enable-toggle" data-id="${b.id}" ${state.enabled[b.id] ? "checked" : ""} />
          <span class="status-dot ${statusClass}" title="${statusLabel}"></span>
          ${b.name}
        </label>
        <a href="${b.official_url}" target="_blank" rel="noopener">来源 ↗</a>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <input type="range" class="weight-slider" data-id="${b.id}" min="0" max="20" step="1" value="${state.weights[b.id]}" />
        <span class="weight-value" id="weight-val-${b.id}">${state.weights[b.id]}</span>
      </div>
    `;
    panel.appendChild(row);
  }

  panel.querySelectorAll(".weight-slider").forEach((el) => {
    el.addEventListener("input", (e) => {
      const id = e.target.dataset.id;
      state.weights[id] = Number(e.target.value);
      state.preset = "custom";
      document.getElementById(`weight-val-${id}`).textContent = e.target.value;
      persistState();
      renderPresetBar();
      renderTable();
    });
  });
  panel.querySelectorAll(".enable-toggle").forEach((el) => {
    el.addEventListener("change", (e) => {
      const id = e.target.dataset.id;
      state.enabled[id] = e.target.checked;
      persistState();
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
    coverageSlider.value = String(state.minCoverage || 0);
    if (coverageValue) coverageValue.textContent = String(state.minCoverage || 0);
    coverageSlider.oninput = (e) => {
      state.minCoverage = Number(e.target.value);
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

function renderEffortSubRows(row, enabledBenchmarks) {
  if (!row.hasMultipleEfforts || !row.effortGroups || row.effortGroups.length < 2) return "";
  return row.effortGroups
    .map((g) => {
      const cells = enabledBenchmarks
        .map((b) => {
          const raw = g.scoresByBench[b.id];
          const winning = raw !== undefined && row.perBenchmark[b.id] === raw;
          const classes = ["cell-score"];
          if (raw === undefined) classes.push("missing");
          if (winning) classes.push("winning");
          return `<td class="${classes.join(" ")}">${raw === undefined ? "—" : fmt(raw)}</td>`;
        })
        .join("");
      const compositeCell = g.coversAll
        ? `<td class="composite-cell effort-composite">${fmt(g.composite)}</td>`
        : `<td class="composite-cell effort-composite missing" title="${PARTIAL_EFFORT_COMPOSITE_HINT}">—</td>`;
      return `
        <tr class="effort-subrow">
          <td class="model-name effort-label">↳ ${g.displayLabel}</td>
          ${compositeCell}
          ${cells}
          <td class="coverage-tag">${g.coverage} / ${enabledBenchmarks.length}</td>
        </tr>
      `;
    })
    .join("");
}

function renderTable() {
  const registry = buildUnifiedTable();
  const stats = computeStatsByBenchmark(registry);
  const rows = sortRows(computeRows(registry, stats));
  const enabledBenchmarks = BENCHMARKS.filter((b) => state.enabled[b.id]);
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
    tbody.innerHTML = `<tr><td colspan="${colCount}">没有符合当前过滤条件的模型。</td></tr>`;
  } else {
    tbody.innerHTML = rows
      .map((r) => {
        const cells = enabledBenchmarks
          .map((b) => {
            const raw = r.perBenchmark[b.id];
            const cls = raw === undefined ? "missing" : "";
            return `<td class="cell-score ${cls}">${raw === undefined ? "—" : fmt(raw)}</td>`;
          })
          .join("");
        const expandToggle = r.hasMultipleEfforts
          ? `<span class="expand-toggle" data-key="${r.key}">${state.expanded[r.key] ? "▾" : "▸"}</span>`
          : `<span class="expand-toggle placeholder"></span>`;
        const compositePct = r.composite === null ? 0 : clamp(r.composite, 0, 100);
        const effortBadge = r.topEffort ? `<span class="effort-badge">${r.topEffort}</span>` : "";
        const mainRow = `
          <tr>
            <td class="model-name">${expandToggle}${r.displayName}${effortBadge}<span class="vendor-tag">${r.vendor}</span></td>
            <td class="composite-cell">
              <span class="score-bar"><span class="score-bar-fill" style="width:${compositePct}%"></span></span>
              ${fmt(r.composite)}
            </td>
            ${cells}
            <td class="coverage-tag">${r.coverage} / ${enabledBenchmarks.length}</td>
          </tr>
        `;
        const detailRows = state.expanded[r.key] ? renderEffortSubRows(r, enabledBenchmarks) : "";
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
