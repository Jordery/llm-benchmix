import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function createAppHarness() {
  const appSource = fs.readFileSync(path.join(REPO_ROOT, "assets/app.js"), "utf8");
  const strippedSource = appSource.replace(/main\(\)\.catch\([\s\S]*$/, "");

  const storage = new Map();
  let reloadCalls = 0;
  let replaceStateCalls = 0;

  const mockElement = () => ({
    value: "",
    textContent: "",
    innerHTML: "",
    className: "",
    checked: false,
    disabled: false,
    title: "",
    open: false,
    children: [],
    dataset: {},
    style: {
      setProperty() {},
    },
    classList: {
      toggle() {},
      add() {},
      remove() {},
      contains() {
        return false;
      },
    },
    setAttribute() {},
    appendChild(child) {
      this.children.push(child);
    },
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return mockElement();
    },
    focus() {},
    scrollIntoView() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, bottom: 0, right: 0, width: 0, height: 0 };
    },
  });

  const mockLocation = {
    hash: "",
    pathname: "/",
    search: "",
    href: "http://localhost/",
    reload() {
      reloadCalls += 1;
    },
  };
  const mockHistory = {
    replaceState() {
      replaceStateCalls += 1;
    },
  };
  const mockStorage = {
    getItem(k) {
      return storage.has(k) ? storage.get(k) : null;
    },
    setItem(k, v) {
      storage.set(k, String(v));
    },
    removeItem(k) {
      storage.delete(k);
    },
  };
  const mockDocument = {
    body: mockElement(),
    createElement() {
      return mockElement();
    },
    getElementById() {
      return mockElement();
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
  const mockWindow = {
    addEventListener() {},
    innerWidth: 1440,
    innerHeight: 900,
  };

  const factory = new Function(
    "location",
    "history",
    "localStorage",
    "document",
    "window",
    `${strippedSource}
    return {
      loadFixture(benchmarks, data, aliases) {
        BENCHMARKS = benchmarks;
        DATA = data;
        MODEL_ALIASES = aliases || {};
        applyDefaultState();
        REGISTRY = buildUnifiedTable();
        STATS = computeStatsByBenchmark(REGISTRY);
        return { registry: REGISTRY, stats: STATS };
      },
      getBenchmarks: () => BENCHMARKS,
      getRegistry: () => REGISTRY,
      getStats: () => STATS,
      getState: () => state,
      getUiFilter: () => uiFilter,
      PRESETS,
      MAX_WEIGHT,
      DEFAULT_MIN_COVERAGE,
      applyPreset,
      applyDefaultState,
      resetToDefaults,
      computeStatsByBenchmark,
      computeRows,
      sortRows,
      compositeFromScores,
      shiftedBoxCox,
      fitShiftedBoxCox,
      calibratedZScore,
      minmaxScore,
      effortRank,
      getActiveBenchmarks,
      getEnabledBenchmarks,
      computeEffectiveMinCoverage,
    };`
  );

  const api = factory(mockLocation, mockHistory, mockStorage, mockDocument, mockWindow);
  return {
    api,
    getReloadCalls: () => reloadCalls,
    getReplaceStateCalls: () => replaceStateCalls,
    storage,
  };
}

function loadLiveFixture(api) {
  const benchmarks = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "config/benchmarks.json"), "utf8")
  );
  const aliasesCfg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "config/model_aliases.json"), "utf8")
  );
  const data = {};
  for (const b of benchmarks) {
    data[b.id] = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, `data/${b.id}.json`), "utf8")
    );
  }
  return api.loadFixture(benchmarks, data, aliasesCfg.aliases || {});
}

function findEffortInversions(rows, effortRank) {
  const inversions = [];
  for (const row of rows) {
    const explicitTiers = row.qualifyingTiers.filter((t) => effortRank(t.effort) >= 0);
    for (let i = 0; i < explicitTiers.length; i += 1) {
      for (let j = i + 1; j < explicitTiers.length; j += 1) {
        const a = explicitTiers[i];
        const b = explicitTiers[j];
        const rankA = effortRank(a.effort);
        const rankB = effortRank(b.effort);
        if (rankA === rankB) continue;
        const higher = rankA > rankB ? a : b;
        const lower = rankA > rankB ? b : a;
        if (higher.composite < lower.composite - 1e-9) {
          inversions.push({
            model: row.displayName,
            higher: higher.effort,
            higherScore: higher.composite,
            lower: lower.effort,
            lowerScore: lower.composite,
          });
        }
      }
    }
  }
  return inversions;
}

test("Preset weights remain completely unchanged", () => {
  const { api } = createAppHarness();
  assert.deepEqual(api.PRESETS.balanced.weights, {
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
  });
  assert.deepEqual(api.PRESETS.coding.weights, {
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
  });
  assert.deepEqual(api.PRESETS.reasoning.weights, {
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
  });
  assert.deepEqual(api.PRESETS.community.weights, {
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
  });
  assert.deepEqual(api.PRESETS.equal.weights, {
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
  });
});

test("C1 Shifted Box-Cox is strictly increasing and C1-smooth at u = 0", () => {
  const { api } = createAppHarness();
  const eps = 1e-6;
  for (let step = 0; step <= 20; step += 1) {
    const lam = Number((step * 0.05).toFixed(2));
    assert.equal(api.shiftedBoxCox(0, lam), 0);
    const leftDeriv = (api.shiftedBoxCox(0, lam) - api.shiftedBoxCox(-eps, lam)) / eps;
    const rightDeriv = (api.shiftedBoxCox(eps, lam) - api.shiftedBoxCox(0, lam)) / eps;
    assert.ok(Math.abs(leftDeriv - 1) < 1e-4, `left derivative at u=0 for λ=${lam}`);
    assert.ok(Math.abs(rightDeriv - 1) < 1e-4, `right derivative at u=0 for λ=${lam}`);

    let prev = -Infinity;
    for (const u of [-5, -1, -0.01, 0, 0.01, 0.5, 2, 10, 50]) {
      const val = api.shiftedBoxCox(u, lam);
      assert.ok(Number.isFinite(val), `finite value for u=${u}, λ=${lam}`);
      assert.ok(val > prev, `strictly increasing at u=${u}, λ=${lam}`);
      prev = val;
    }
  }
});

test("Candidate C calibration produces valid finite stats on live dataset", () => {
  const { api } = createAppHarness();
  const { stats } = loadLiveFixture(api);
  const benchmarks = api.getBenchmarks();

  assert.equal(benchmarks.length, 10);
  for (const b of benchmarks) {
    const s = stats[b.id];
    assert.ok(s, `missing stats for ${b.id}`);
    assert.ok(Number.isFinite(s.bcLo), `bcLo finite for ${b.id}`);
    assert.ok(Number.isFinite(s.bcScale) && s.bcScale > 0, `bcScale > 0 for ${b.id}`);
    assert.ok(s.bcLam >= 0 && s.bcLam <= 1, `bcLam in [0,1] for ${b.id}`);
    assert.ok(Number.isFinite(s.factorA) && s.factorA > 0, `factorA > 0 for ${b.id}`);
    assert.ok(Number.isFinite(s.factorB), `factorB finite for ${b.id}`);
    assert.ok(s.tau >= 0.15 && s.tau <= 1.5, `tau in bounds for ${b.id}`);
    assert.ok(s.tauLOO >= 0.15 && s.tauLOO <= 1.5, `tauLOO in bounds for ${b.id}`);
    assert.ok(s.minmaxTauLOO >= 3 && s.minmaxTauLOO <= 30, `minmaxTauLOO in bounds for ${b.id}`);
  }
  // Heavily right-skewed zero-floor benchmarks should learn concave λ < 0.5
  assert.ok(stats.terminal_bench_science_01.bcLam < 0.5);
  assert.ok(stats.hle_diamond.bcLam < 0.5);
  assert.ok(stats.swesweep.bcLam < 0.5);
});

test("Zero effort inversions on live dataset under Balanced Default and Equal-Weight presets", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  for (const presetId of ["balanced", "equal"]) {
    api.applyDefaultState();
    const presetWeights = api.PRESETS[presetId].weights;
    for (const [k, v] of Object.entries(presetWeights)) state.weights[k] = v;
    state.preset = presetId;
    state.method = "zscore";
    state.penaltyEnabled = true;
    state.minCoverage = 5;

    const rows = api.sortRows(api.computeRows(registry, stats));
    const inversions = findEffortInversions(rows, api.effortRank);
    assert.deepEqual(
      inversions,
      [],
      `Expected 0 effort inversions on preset=${presetId}, got: ${JSON.stringify(inversions)}`
    );

    const byName = new Map(rows.map((r) => [r.displayName, r]));
    const tierScore = (name, eff) => {
      const row = byName.get(name);
      assert.ok(row, `Expected model ${name} in rows for preset=${presetId}`);
      const tier = row.qualifyingTiers.find((t) => t.effort === eff);
      assert.ok(tier, `Expected tier ${eff} on ${name} for preset=${presetId}`);
      return tier.composite;
    };

    assert.ok(
      tierScore("GPT-6 Astra", "max") > tierScore("GPT-6 Astra", "xhigh"),
      `[${presetId}] GPT-6 Astra max > xhigh`
    );
    assert.ok(
      tierScore("GPT-6.2 Astra", "max") > tierScore("GPT-6.2 Astra", "xhigh") &&
        tierScore("GPT-6.2 Astra", "xhigh") > tierScore("GPT-6.2 Astra", "high"),
      `[${presetId}] GPT-6.2 Astra max > xhigh > high`
    );
    assert.ok(
      tierScore("GPT-6.2 Sol", "max") > tierScore("GPT-6.2 Sol", "xhigh"),
      `[${presetId}] GPT-6.2 Sol max > xhigh`
    );
    assert.ok(
      tierScore("Claude Fable 5.1", "max") > tierScore("Claude Fable 5.1", "xhigh"),
      `[${presetId}] Claude Fable 5.1 max > xhigh`
    );
  }
});

test("Main row composite, winning effort, coverage, and scores match top expanded subrow identically", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  for (const method of ["zscore", "minmax"]) {
    api.applyDefaultState();
    state.method = method;
    const rows = api.sortRows(api.computeRows(registry, stats));
    assert.ok(rows.length > 0);
    for (const row of rows) {
      const top = row.qualifyingTiers[0];
      assert.ok(top);
      assert.equal(row.composite, top.composite);
      assert.equal(row.winningEffort, top.effort);
      assert.equal(row.winningEffortLabel, top.displayLabel);
      assert.equal(row.coverage, top.coverage);
      assert.equal(row.scoresByBench, top.scoresByBench);
      assert.equal(row.hasMultipleEfforts, row.qualifyingTiers.length >= 2);
      for (let i = 0; i < row.qualifyingTiers.length; i += 1) {
        assert.ok(row.qualifyingTiers[i].coverage >= 5);
        if (i > 0) {
          assert.ok(row.qualifyingTiers[i - 1].composite >= row.qualifyingTiers[i].composite);
        }
      }
    }
  }
});

test("0.00 missing penalty for 10/10 full-coverage tiers in both Z-Score and Min-Max modes", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  for (const method of ["zscore", "minmax"]) {
    api.applyDefaultState();
    state.method = method;
    state.penaltyEnabled = true;
    const rowsOn = api.computeRows(registry, stats);
    state.penaltyEnabled = false;
    const rowsOff = api.computeRows(registry, stats);

    const offMap = new Map();
    for (const r of rowsOff) {
      for (const t of r.qualifyingTiers) offMap.set(`${r.key}::${t.effort}`, t.composite);
    }

    let fullCount = 0;
    let foundKimi = false;
    for (const r of rowsOn) {
      for (const t of r.qualifyingTiers) {
        if (t.coverage === 10) {
          fullCount += 1;
          const offScore = offMap.get(`${r.key}::${t.effort}`);
          assert.ok(
            Math.abs(t.composite - offScore) < 1e-12,
            `[${method}] 10/10 tier ${r.displayName} (${t.effort}) should have 0.00 penalty: on=${t.composite}, off=${offScore}`
          );
          if (r.displayName === "Kimi K3.1 Pro") foundKimi = true;
        }
      }
    }
    assert.ok(fullCount > 0, `Expected at least one 10/10 full-coverage tier in ${method}`);
    assert.ok(foundKimi, `Expected Kimi K3.1 Pro to have 10/10 coverage in ${method}`);
  }
});

test("Zero weak-tier missingness rewards and zero missing-weight & raw-score monotonicity violations across all presets", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benchmarks = api.getBenchmarks();

  for (const method of ["zscore", "minmax"]) {
    for (const presetId of Object.keys(api.PRESETS)) {
      api.applyDefaultState();
      state.method = method;
      const baseWeights = { ...api.PRESETS[presetId].weights };
      for (const [k, v] of Object.entries(baseWeights)) state.weights[k] = v;

      state.penaltyEnabled = true;
      const rowsOn = api.computeRows(registry, stats);
      state.penaltyEnabled = false;
      const rowsOff = api.computeRows(registry, stats);
      state.penaltyEnabled = true;

      const offMap = new Map();
      for (const r of rowsOff) {
        for (const t of r.qualifyingTiers) offMap.set(`${r.key}::${t.effort}`, t.composite);
      }

      const activeBenchmarks = api.getActiveBenchmarks(api.getEnabledBenchmarks());
      const activeCount = activeBenchmarks.length;

      const evalTier = (scoresByBench, weightsObj) => {
        for (const b of benchmarks) state.weights[b.id] = weightsObj[b.id];
        const active = api.getActiveBenchmarks(api.getEnabledBenchmarks());
        let totalW = 0;
        for (const b of active) totalW += Number(state.weights[b.id]) || 0;
        return api.compositeFromScores(scoresByBench, active, stats, totalW);
      };

      for (const r of rowsOn) {
        for (const t of r.qualifyingTiers) {
          const offScore = offMap.get(`${r.key}::${t.effort}`);
          assert.ok(
            t.composite <= offScore + 1e-12,
            `[${method}/${presetId}] Weak-tier missingness reward on ${r.displayName} (${t.effort}): on=${t.composite} > off=${offScore}`
          );
          if (t.coverage < activeCount && offScore > 0) {
            assert.ok(
              t.composite < offScore,
              `[${method}/${presetId}] Incomplete tier ${r.displayName} (${t.effort}) must be penalized strictly`
            );
          }

          const baseScore = t.composite;
          for (const b of benchmarks) {
            if (t.scoresByBench[b.id] === undefined) {
              for (const delta of [1, 5, 10, api.MAX_WEIGHT - baseWeights[b.id]]) {
                if (delta <= 0) continue;
                const bumped = {
                  ...baseWeights,
                  [b.id]: Math.min(api.MAX_WEIGHT, baseWeights[b.id] + delta),
                };
                const after = evalTier(t.scoresByBench, bumped).composite;
                assert.ok(
                  after <= baseScore + 1e-12,
                  `[${method}/${presetId}] Missing-weight monotonicity violated on ${r.displayName} (${t.effort}) for ${b.id} +${delta}: ${baseScore} -> ${after}`
                );
              }
            } else {
              const raisedScores = { ...t.scoresByBench, [b.id]: t.scoresByBench[b.id] + 1.0 };
              const after = evalTier(raisedScores, baseWeights).composite;
              assert.ok(
                after >= baseScore - 1e-12,
                `[${method}/${presetId}] Raw-score monotonicity violated on ${r.displayName} (${t.effort}) on ${b.id}: ${baseScore} -> ${after}`
              );
            }
          }
          for (const b of benchmarks) state.weights[b.id] = baseWeights[b.id];
        }
      }
    }
  }
});

test("resetToDefaults restores default state in place with zero page reload", () => {
  const { api, getReloadCalls, getReplaceStateCalls, storage } = createAppHarness();
  loadLiveFixture(api);
  const state = api.getState();
  const uiFilter = api.getUiFilter();

  storage.set("benchmix_state_v3", "{}");
  state.weights.terminal_bench_41 = 30;
  state.enabled.zhizhi = false;
  state.method = "minmax";
  state.penaltyEnabled = false;
  state.minCoverage = 8;
  state.preset = null;
  uiFilter.query = "Astra";
  uiFilter.vendor = "openai";
  uiFilter.heatmap = true;

  const beforeReplace = getReplaceStateCalls();
  api.resetToDefaults();

  assert.equal(getReloadCalls(), 0, "resetToDefaults must never reload the page");
  assert.equal(getReplaceStateCalls(), beforeReplace + 1);
  assert.equal(storage.has("benchmix_state_v3"), false);
  assert.equal(state.method, "zscore");
  assert.equal(state.penaltyEnabled, true);
  assert.equal(state.minCoverage, api.DEFAULT_MIN_COVERAGE);
  assert.equal(state.preset, "balanced");
  assert.equal(state.weights.terminal_bench_41, 12);
  assert.equal(state.enabled.zhizhi, true);
  assert.equal(uiFilter.query, "");
  assert.equal(uiFilter.vendor, "all");
  assert.equal(uiFilter.heatmap, false);
});

test("Edge cases: single-benchmark weight, extreme scores, zero/missing data, constant benchmark", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benchmarks = api.getBenchmarks();

  // 1. Single active benchmark (9 at 0, 1 at 15)
  api.applyDefaultState();
  for (const b of benchmarks) state.weights[b.id] = 0;
  state.weights.terminal_bench_41 = 15;
  state.minCoverage = 5; // effectiveMinCoverage clamps to 1
  const singleRows = api.computeRows(registry, stats);
  assert.ok(singleRows.length > 0);
  for (const r of singleRows) {
    assert.equal(r.coverage, 1);
    assert.ok(Number.isFinite(r.composite) && r.composite >= 0 && r.composite <= 100);
  }
  // Full coverage on the single active benchmark => 0.00 penalty
  state.penaltyEnabled = false;
  const singleRowsOff = api.computeRows(registry, stats);
  assert.equal(singleRows[0].composite, singleRowsOff[0].composite);

  // 2. All weights zero => empty rows
  for (const b of benchmarks) state.weights[b.id] = 0;
  assert.deepEqual(api.computeRows(registry, stats), []);

  // 3. Extreme raw scores & non-finite inputs
  api.applyDefaultState();
  const active = api.getActiveBenchmarks(api.getEnabledBenchmarks());
  const totalW = active.reduce((s, b) => s + state.weights[b.id], 0);
  const extremeLow = api.compositeFromScores(
    { terminal_bench_41: -1e6, hle_diamond: -500, zhizhi: 0, octathlon: 0, agent_arena: 0 },
    active,
    stats,
    totalW
  );
  assert.ok(
    Number.isFinite(extremeLow.composite) && extremeLow.composite >= 0 && extremeLow.composite <= 100
  );
  const extremeHigh = api.compositeFromScores(
    { terminal_bench_41: 1e6, hle_diamond: 1e5, zhizhi: 999, octathlon: 999, agent_arena: 99999 },
    active,
    stats,
    totalW
  );
  assert.ok(
    Number.isFinite(extremeHigh.composite) &&
      extremeHigh.composite >= 0 &&
      extremeHigh.composite <= 100
  );
  assert.ok(extremeHigh.composite > extremeLow.composite);
  const nanScore = api.compositeFromScores(
    { terminal_bench_41: Number.NaN, hle_diamond: Number.POSITIVE_INFINITY },
    active,
    stats,
    totalW
  );
  assert.equal(nanScore.composite, null);
  assert.equal(nanScore.coverage, 0);

  // 4. Empty & constant synthetic datasets
  const synthBench = [
    { id: "b_empty", name: "Empty", default_weight: 10, higher_is_better: true },
    { id: "b_const", name: "Const", default_weight: 10, higher_is_better: true },
    { id: "b_small", name: "Small", default_weight: 10, higher_is_better: true },
  ];
  const synthData = {
    b_empty: { status: "ok", models: [] },
    b_const: {
      status: "ok",
      models: [
        { model: "M1", vendor: "V", score: 50 },
        { model: "M2", vendor: "V", score: 50 },
      ],
    },
    b_small: {
      status: "ok",
      models: [
        { model: "M1", vendor: "V", score: 20 },
        { model: "M2", vendor: "V", score: 80 },
      ],
    },
  };
  const { registry: sReg, stats: sStats } = api.loadFixture(synthBench, synthData, {});
  assert.equal(sStats.b_empty.max, 0);
  assert.equal(sStats.b_const.min, 50);
  assert.equal(api.calibratedZScore(50, sStats.b_const), 0);
  assert.equal(api.minmaxScore(50, sStats.b_const), 50);
  api.getState().minCoverage = 1;
  const sRows = api.sortRows(api.computeRows(sReg, sStats));
  assert.equal(sRows.length, 2);
  assert.equal(sRows[0].displayName, "M2");
  assert.ok(sRows[0].composite > sRows[1].composite);
});

test("Performance: memoized calibration is fast and slider recomputation < 2 ms", () => {
  const { api } = createAppHarness();
  const { registry } = loadLiveFixture(api);

  // Measure calibration
  const t0 = performance.now();
  const calStats = api.computeStatsByBenchmark(registry);
  const calMs = performance.now() - t0;
  assert.ok(calStats && calMs < 100, `Calibration took ${calMs.toFixed(2)} ms (expected < 100 ms)`);

  // Warm up JIT then measure 100 slider-drag recomputations
  for (let i = 0; i < 20; i += 1) api.sortRows(api.computeRows(registry, calStats));
  const iterations = 100;
  const t1 = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    api.getState().weights.terminal_bench_41 = (i % 30) + 1;
    api.sortRows(api.computeRows(registry, calStats));
  }
  const avgMs = (performance.now() - t1) / iterations;
  assert.ok(
    avgMs < 2.0,
    `Average slider recomputation took ${avgMs.toFixed(3)} ms (budget < 2.0 ms)`
  );
});
