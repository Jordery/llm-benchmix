// BenchMix 前端逻辑：加载各榜单数据，支持自定义权重/自定义收纳榜单，纯前端计算。
//
// 计分方法（method）：
// - "zscore"（默认，推荐）：稳健 Z-Score 归一化 + 贝叶斯收缩，抗离群值、抗偏科刷榜。
//   公式：z = clamp((x - median) / (1.4826*MAD), -3, 3)；
//   缺考惩罚：Z_final = (Σ w_k·z_k) / (Σ w_k + λ)，λ = 当前总权重的 12.5%；
//   展示：DisplayScore = clamp(50 + 15*Z_final, 0, 100)，50 分 = 全池中位。
// - "minmax"：传统线性拉伸 (x-min)/(max-min)*100，直观但怕离群值/小样本池，仅供对照。

const STORAGE_KEY = "benchmix_state_v1";

let BENCHMARKS = [];
let DATA = {}; // id -> {status, models: [{model, vendor, score, rank}]}
let state = {
  weights: {},
  enabled: {},
  sortKey: "composite",
  sortDir: "desc",
  method: "zscore",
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
  for (const b of BENCHMARKS) {
    if (!(b.id in state.weights)) state.weights[b.id] = b.default_weight ?? 10;
    if (!(b.id in state.enabled)) state.enabled[b.id] = true;
  }
}

// --- 模型名归一化，用于跨榜单对齐同一模型 ---
function normalizeKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

function buildUnifiedTable() {
  const registry = new Map();

  for (const b of BENCHMARKS) {
    const d = DATA[b.id];
    if (!d || !Array.isArray(d.models)) continue;
    for (const row of d.models) {
      if (row.score === null || row.score === undefined) continue;
      const key = normalizeKey(row.model);
      if (!key) continue;
      if (!registry.has(key)) {
        registry.set(key, { displayName: row.model, vendor: row.vendor || "", perBenchmark: {} });
      }
      const entry = registry.get(key);
      if (!entry.vendor && row.vendor) entry.vendor = row.vendor;
      if (!(b.id in entry.perBenchmark) || row.score > entry.perBenchmark[b.id]) {
        entry.perBenchmark[b.id] = row.score;
      }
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

function computeRows(registry, stats) {
  const method = state.method;
  let totalActiveWeight = 0;
  for (const b of BENCHMARKS) {
    if (state.enabled[b.id]) totalActiveWeight += Number(state.weights[b.id]) || 0;
  }
  const lambda = totalActiveWeight * 0.125;

  const rows = [];
  for (const [key, entry] of registry.entries()) {
    let weightedSum = 0;
    let weightTotal = 0;
    let coverage = 0;
    const normalized = {};
    for (const b of BENCHMARKS) {
      if (!state.enabled[b.id]) continue;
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

    rows.push({
      key,
      displayName: entry.displayName,
      vendor: entry.vendor,
      perBenchmark: entry.perBenchmark,
      normalized,
      coverage,
      composite,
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
      av = a.coverage; bv = b.coverage;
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
          <input type="checkbox" data-id="${b.id}" class="enable-toggle" ${state.enabled[b.id] ? "checked" : ""}>
          ${b.name}
          <span class="status-dot ${statusClass}" title="状态: ${statusLabel}"></span>
        </label>
        <a href="${b.official_url}" target="_blank" rel="noopener">来源↗</a>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <input type="range" min="0" max="100" step="1" value="${state.weights[b.id]}" data-id="${b.id}" class="weight-slider">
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

function renderTable() {
  const registry = buildUnifiedTable();
  const stats = computeStatsByBenchmark(registry);
  const rows = sortRows(computeRows(registry, stats));

  const enabledBenchmarks = BENCHMARKS.filter((b) => state.enabled[b.id]);
  const compositeLabel = state.method === "minmax" ? "综合分（Min-Max 加权）" : "综合分（稳健 Z-Score 加权）";

  const thead = document.getElementById("thead-row");
  thead.innerHTML = `
    <th data-sort="name">模型</th>
    <th data-sort="coverage">覆盖榜单数</th>
    ${enabledBenchmarks.map((b) => `<th data-sort="${b.id}" title="${b.name}">${b.name}</th>`).join("")}
    <th data-sort="composite">${compositeLabel}</th>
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
    tbody.innerHTML = `<tr><td colspan="10">还没有数据——可能是 GitHub Actions 的 Refresh benchmark data 还没跑过，去 Actions 里手动 Run workflow 一次。</td></tr>`;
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
        return `
          <tr>
            <td><span class="model-name">${r.displayName}</span><span class="vendor-tag">${r.vendor || ""}</span></td>
            <td class="coverage-tag">${r.coverage} / ${enabledBenchmarks.length}</td>
            ${cells}
            <td class="composite-cell">${fmt(r.composite)}</td>
          </tr>
        `;
      })
      .join("");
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

async function main() {
  BENCHMARKS = await loadJSON("config/benchmarks.json");
  initState();
  await loadAllData();
  renderPanel();
  renderTable();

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
  document.getElementById("tbody").innerHTML =
    `<tr><td colspan="10">加载失败：${err.message}</td></tr>`;
});
