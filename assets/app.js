// BenchMix 前端逻辑：加载各榜单数据，支持自定义权重/自定义收纳榜单，纯前端计算。

const STORAGE_KEY = "benchmix_state_v1";

let BENCHMARKS = [];
let DATA = {}; // id -> {status, models: [{model, vendor, score, rank}]}
let state = { weights: {}, enabled: {}, sortKey: "composite", sortDir: "desc" };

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
  // key -> { displayName, vendor, perBenchmark: {id: score} }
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
      // 同一模型在同一榜单可能出现多个 effort 配置，取分数最高的一条
      if (!(b.id in entry.perBenchmark) || row.score > entry.perBenchmark[b.id]) {
        entry.perBenchmark[b.id] = row.score;
      }
    }
  }
  return registry;
}

function minMaxByBenchmark(registry) {
  const ranges = {};
  for (const b of BENCHMARKS) {
    let min = Infinity, max = -Infinity;
    for (const entry of registry.values()) {
      const v = entry.perBenchmark[b.id];
      if (v === undefined) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    ranges[b.id] = { min, max };
  }
  return ranges;
}

function computeRows(registry, ranges) {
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
      const { min, max } = ranges[b.id];
      const norm = max > min ? ((raw - min) / (max - min)) * 100 : 50;
      normalized[b.id] = norm;
      const w = Number(state.weights[b.id]) || 0;
      weightedSum += norm * w;
      weightTotal += w;
      coverage += 1;
    }
    const composite = weightTotal > 0 ? weightedSum / weightTotal : null;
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

function renderPanel() {
  const panel = document.getElementById("bench-list");
  panel.innerHTML = "";
  for (const b of BENCHMARKS) {
    const d = DATA[b.id];
    const status = d ? d.status : "unknown";
    const statusClass = status === "ok" ? "status-ok" : status === "empty" ? "status-empty" : "status-error";

    const row = document.createElement("div");
    row.className = "bench-row";
    row.innerHTML = `
      <div class="bench-row-top">
        <label>
          <input type="checkbox" data-id="${b.id}" class="enable-toggle" ${state.enabled[b.id] ? "checked" : ""}>
          ${b.name}
          <span class="status-dot ${statusClass}" title="状态: ${status}"></span>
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
}

function renderTable() {
  const registry = buildUnifiedTable();
  const ranges = minMaxByBenchmark(registry);
  const rows = sortRows(computeRows(registry, ranges));

  const enabledBenchmarks = BENCHMARKS.filter((b) => state.enabled[b.id]);

  const thead = document.getElementById("thead-row");
  thead.innerHTML = `
    <th data-sort="name">模型</th>
    <th data-sort="coverage">覆盖榜单数</th>
    ${enabledBenchmarks.map((b) => `<th data-sort="${b.id}" title="${b.name}">${b.name}</th>`).join("")}
    <th data-sort="composite">综合分（加权）</th>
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
