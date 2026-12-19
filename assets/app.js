// BenchMix 前端逻辑：加载各榜单数据，支持自定义权重/自定义收纳榜单，纯前端计算。
//
// 计分方法（method）：
// - "zscore"（默认，推荐）：稳健 Z-Score 归一化 + 贝叶斯收缩，抗离群值、抗偏科刷榜。
//   公式：z = clamp((x - median) / (1.4826*MAD), -3, 3)；
//   缺考惩罚：Z_final = (Σ w_k·z_k) / (Σ w_k + λ)，λ = 当前总权重的 12.5%；
//   展示：DisplayScore = clamp(50 + 15*Z_final, 0, 100)，50 分 = 全池中位。
// - "minmax"：传统线性拉伸 (x-min)/(max-min)*100，直观但怕离群值/小样本池，仅供对照。
//
// 模型名跨榜对齐：先查 config/model_aliases.json 里的别名表（处理不同榜单命名词序/缩写
// 不一致的情况，比如 "Astra 6.2 (max)" 和 "GPT-6.2 Astra (Codex)" 其实是同一个模型），
// 查不到再退回内置的自动归一化规则（小写化 + 去括号 + 去标点）。
// 主表格里模型名一律显示「干净」的名字（不带档位/Agent 后缀），同一个模型在某个榜单下
// 测过多个档位/Agent（比如 low/high/max，或 Codex/Claude Code）时，主表格那一格显示
// 测到的最高分。点模型名左边的展开箭头，看到的是参考 ModelDial「实测档位」表的结构：
// 按档位分组（跨所有榜单，取每个档位下各榜单的最高分），一个档位一行、一个综合分
// （跟主列同一把 Z-Score 尺子），不是摊开成一堆各榜单自己单位不同的原始分堆在一起看。
//
// 列顺序参考 781316853/llm-benchmark 的布局：综合分紧跟在模型名后面（一眼就看到谁强），
// 各榜单明细排中间，覆盖榜单数放最后——越靠前的信息越重要，覆盖率不是最重要的。

const STORAGE_KEY = "benchmix_state_v1";

let BENCHMARKS = [];
let DATA = {}; // id -> {status, models: [{model, vendor, score, rank}]}
let MODEL_ALIASES = {}; // 归一化后的 key -> 人类可读的标准显示名

let state = {
  weights: {},
  enabled: {},
  sortKey: "composite",
  sortDir: "desc",
  method: "zscore",
  expanded: {}, // canonicalKey -> true/false，是否展开档位明细
  weightsPanelOpen: false,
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

function initState() {
  const fromURL = loadStateFromURL();
  const fromStorage = loadStateFromStorage();
  const base = fromURL || fromStorage || { weights: {}, enabled: {} };
  state.weights = { ...base.weights };
  state.enabled = { ...base.enabled };
  state.method = base.method || "zscore";
  state.expanded = { ...(base.expanded || {}) };
  for (const b of BENCHMARKS) {
    if (!(b.id in state.weights)) state.weights[b.id] = b.default_weight ?? 10;
    if (!(b.id in state.enabled)) state.enabled[b.id] = true;
  }
}

// --- 模型名归一化 + 别名表，用于跨榜单对齐同一模型 ---
function normalizeKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

// 主表格展示用的"干净模型名"：去掉括号里的档位/Agent/回退策略后缀，多余空格收一下。
// 不用于分组 key（分组 key 用 normalizeKey，逻辑一致但顺带去掉了所有标点）。
function cleanDisplayName(name) {
  const cleaned = String(name || "")
    .replace(/\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || String(name || "").trim();
}

function resolveCanonicalName(rawName) {
  const generic = normalizeKey(rawName);
  if (MODEL_ALIASES && MODEL_ALIASES[generic]) return MODEL_ALIASES[generic];
  return rawName;
}

function buildUnifiedTable() {
  const registry = new Map();
  for (const b of BENCHMARKS) {
    const d = DATA[b.id];
    if (!d || !Array.isArray(d.models)) continue;
    for (const row of d.models) {
      if (row.score === null || row.score === undefined) continue;
      const canonicalDisplay = resolveCanonicalName(row.model);
      const key = normalizeKey(canonicalDisplay);
      if (!key) continue;
      if (!registry.has(key)) {
        registry.set(key, {
          displayName: cleanDisplayName(canonicalDisplay), // 主行永远干净，不带档位后缀
          vendor: row.vendor || "",
          perBenchmark: {}, // b.id -> 最高分
          perBenchmarkDetail: {}, // b.id -> [{raw, score}]，全部测过的档位（保留原始带后缀的名字）
        });
      }
      const entry = registry.get(key);
      if (!entry.vendor && row.vendor) entry.vendor = row.vendor;
      if (!(b.id in entry.perBenchmark) || row.score > entry.perBenchmark[b.id]) {
        entry.perBenchmark[b.id] = row.score;
      }
      if (!entry.perBenchmarkDetail[b.id]) entry.perBenchmarkDetail[b.id] = [];
      entry.perBenchmarkDetail[b.id].push({ raw: row.model, score: row.score });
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

// 把一组 {benchmarkId: rawScore} 按跟主综合分完全相同的公式（Z-Score 归一化 +
// 贝叶斯收缩 / Min-Max）折算成一个综合分，用于效果展开面板。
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

// 从一条原始记录名字里把"档位"摘出来（取最后一个括号里的内容，比如
// "GPT-6.2 Astra (Codex)" -> "Codex"，"Astra 6.2 (max)" -> "max"）。
// 不同榜单的"档位"其实可能是思考强度（max/high/xhigh）也可能是 Agent/Harness
// （Codex/Claude Code），但站在"这个模型用这一种配置能打多少分"的角度，统一按
// 这个标签分组是合理的——跟 ModelDial 的"实测档位"概念对应。
function extractEffortLabel(raw) {
  const matches = [...String(raw || "").matchAll(/\(([^)]*)\)/g)];
  if (!matches.length) return "默认";
  return matches[matches.length - 1][1].trim() || "默认";
}

// 按档位分组，对每个档位（跨所有榜单取该档位下各榜单的最高分）算一个综合分，
// 效果等同于 ModelDial 的"实测档位"表：一个档位一行、一个综合分，不是摊开成
// 一堆各榜单原始分。
function computeEffortGroups(entry, enabledBenchmarks, stats, lambda) {
  const effortMap = new Map(); // label -> { bid: score }
  for (const b of enabledBenchmarks) {
    const detail = entry.perBenchmarkDetail[b.id];
    if (!detail) continue;
    for (const d of detail) {
      const label = extractEffortLabel(d.raw);
      if (!effortMap.has(label)) effortMap.set(label, {});
      const g = effortMap.get(label);
      if (!(b.id in g) || d.score > g[b.id]) g[b.id] = d.score;
    }
  }
  const groups = [];
  for (const [label, scoresByBench] of effortMap.entries()) {
    const { composite, coverage } = compositeFromScores(scoresByBench, enabledBenchmarks, stats, lambda);
    groups.push({ label, composite, coverage });
  }
  groups.sort((a, b) => (b.composite ?? -Infinity) - (a.composite ?? -Infinity));
  return groups;
}

function computeRows(registry, stats) {
  const method = state.method;
  const enabledBenchmarks = BENCHMARKS.filter((b) => state.enabled[b.id]);
  let totalActiveWeight = 0;
  for (const b of enabledBenchmarks) totalActiveWeight += Number(state.weights[b.id]) || 0;
  const lambda = totalActiveWeight * 0.125;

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
      hasMultipleEfforts: effortGroups.length > 1,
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
      document.getElementById(`weight-val-${id}`).textContent = e.target.value;
      persistState();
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
    methodSelect.addEventListener("change", (e) => {
      state.method = e.target.value;
      persistState();
      renderTable();
    });
  }
}

function setupWeightsToggle() {
  const toggleBtn = document.getElementById("weights-toggle");
  const panelEl = document.getElementById("weights-panel");
  const applyOpenState = () => {
    panelEl.classList.toggle("hidden", !state.weightsPanelOpen);
    toggleBtn.setAttribute("aria-expanded", String(state.weightsPanelOpen));
  };
  applyOpenState();
  toggleBtn.addEventListener("click", () => {
    state.weightsPanelOpen = !state.weightsPanelOpen;
    applyOpenState();
  });
}

// 展开面板：参考 ModelDial 的「实测档位」表——按档位分组，一个档位一行、
// 一个综合分，不是摊开成一堆各榜单自己单位不同的原始分。
function renderDetailRow(row, colCount) {
  if (!row.effortGroups || !row.effortGroups.length) {
    return `<tr class="detail-row"><td colspan="${colCount}">（只测过一个档位，主行已经是最高分）</td></tr>`;
  }
  const rowsHtml = row.effortGroups
    .map(
      (g) => `
      <tr>
        <td>${g.label}</td>
        <td class="detail-composite">${fmt(g.composite)}</td>
        <td class="detail-coverage">${g.coverage} 个榜单</td>
      </tr>
    `
    )
    .join("");
  return `
    <tr class="detail-row">
      <td colspan="${colCount}">
        <div class="detail-title">${row.displayName} · 实测档位</div>
        <table class="detail-table">
          <thead><tr><th>档位</th><th>综合分</th><th>覆盖</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </td>
    </tr>
  `;
}

function renderTable() {
  const registry = buildUnifiedTable();
  const stats = computeStatsByBenchmark(registry);
  const rows = sortRows(computeRows(registry, stats));
  const enabledBenchmarks = BENCHMARKS.filter((b) => state.enabled[b.id]);
  const compositeLabel = state.method === "minmax" ? "综合分（Min-Max）" : "综合分（Z-Score）";
  const colCount = 3 + enabledBenchmarks.length;

  // 列顺序参考 781316853/llm-benchmark 的布局：综合分紧跟在模型名后面（一眼就看到谁强），
  // 各榜单明细排中间，覆盖榜单数（命中率）放最后——不是越靠前越重要的信息。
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
    tbody.innerHTML = `<tr><td colspan="${colCount}">还没有数据——可能是 GitHub Actions 的 Refresh benchmark data 还没跑过，去 Actions 里手动 Run workflow 一次。</td></tr>`;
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
        const mainRow = `
          <tr>
            <td class="model-name">${expandToggle}${r.displayName}<span class="vendor-tag">${r.vendor}</span></td>
            <td class="composite-cell">
              <span class="score-bar"><span class="score-bar-fill" style="width:${compositePct}%"></span></span>
              ${fmt(r.composite)}
            </td>
            ${cells}
            <td class="coverage-tag">${r.coverage} / ${enabledBenchmarks.length}</td>
          </tr>
        `;
        const detailRow = state.expanded[r.key] ? renderDetailRow(r, colCount) : "";
        return mainRow + detailRow;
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
  renderPanel();
  renderTable();
  setupWeightsToggle();

  document.getElementById("reset-btn").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    location.hash = "";
    location.reload();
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
