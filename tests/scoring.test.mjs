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
      _set: new Set(),
      toggle(name, force) {
        if (force === undefined) {
          if (this._set.has(name)) this._set.delete(name);
          else this._set.add(name);
        } else if (force) this._set.add(name);
        else this._set.delete(name);
      },
      add(name) {
        this._set.add(name);
      },
      remove(name) {
        this._set.delete(name);
      },
      contains(name) {
        return this._set.has(name);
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
  const tooltipEl = mockElement();
  const mockDocument = {
    body: mockElement(),
    createElement() {
      return mockElement();
    },
    getElementById(id) {
      if (id === "bench-tooltip") return tooltipEl;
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
        IMPUTATION_CACHE = { registry: null, stats: null, byKey: new Map() };
        return { registry: REGISTRY, stats: STATS };
      },
      getBenchmarks: () => BENCHMARKS,
      getRegistry: () => REGISTRY,
      getStats: () => STATS,
      getState: () => state,
      getUiFilter: () => uiFilter,
      BENCH_SUBCHANNELS,
      PRESETS,
      MAX_WEIGHT,
      DEFAULT_MIN_COVERAGE,
      IMPUTE_DONOR_MIN_OBS,
      IMPUTE_DONOR_LAMBDA,
      IMPUTE_RHO_MIN_OBS,
      IMPUTE_RHO_MIN_PAIRS,
      IMPUTE_RHO_RIDGE,
      IMPUTE_RHO_MAX,
      IMPUTE_RESID_CLAMP,
      applyPreset,
      applyDefaultState,
      resetToDefaults,
      computeStatsByBenchmark,
      computeRows,
      sortRows,
      compositeFromScores,
      shiftedBoxCox,
      invShiftedBoxCox,
      fitShiftedBoxCox,
      calibratedZScore,
      minmaxScore,
      buildImputationModel,
      getImputationModel,
      computeMleFromArrays,
      computeDonorResidualForTier,
      effortRank,
      getActiveBenchmarks,
      getEnabledBenchmarks,
      getScoringChannels,
      getBenchCellInfo,
      resolveBenchBoundInfo,
      buildCompositeTooltipData,
      renderBenchCell,
      showBoundTooltip,
      showCompositeTooltip,
      clampToScaleHint,
      computeTierCompositeFromModel,
      compareTierPairOnShared,
      formatCoverage,
      computeEffectiveMinCoverage,
    };`
  );

  const api = factory(mockLocation, mockHistory, mockStorage, mockDocument, mockWindow);
  return {
    api,
    tooltipEl,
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

function makeSyntheticLinearStats(channelIds, tauById = {}) {
  const stats = {};
  for (const id of channelIds) {
    stats[id] = {
      min: 0,
      max: 100,
      bcLo: 0,
      bcScale: 10,
      bcLam: 1,
      factorA: 1,
      factorB: 0,
      tau: tauById[id] ?? 0.5,
      tauLOO: tauById[id] ?? 0.5,
      overlapCount: 10,
    };
  }
  return stats;
}

function makeSyntheticRegistry(modelSpecs) {
  const registry = new Map();
  for (const m of modelSpecs) {
    const tiers = new Map();
    const tierMeta = new Map();
    for (const [effort, scores] of Object.entries(m.tiers)) {
      tiers.set(effort, { ...scores });
      tierMeta.set(effort, {});
    }
    registry.set(m.key, {
      displayName: m.name || m.key,
      vendor: m.vendor || "Test",
      tiers,
      tierMeta,
    });
  }
  return registry;
}

function makeChannels(channelIds) {
  return channelIds.map((id) => ({
    id,
    key: null,
    label: id,
    tag: "",
    ratio: 1,
    parentId: id,
    bench: { id, name: id },
  }));
}

function scoresFromZ(zMap) {
  // Under makeSyntheticLinearStats (bcLo=0, bcScale=10, bcLam=1, a=1, b=0):
  // z = (raw - 0) / 10 => raw = 10 * z
  const out = {};
  for (const [k, z] of Object.entries(zMap)) out[k] = 10 * z;
  return out;
}

test("Preset weights remain completely unchanged and Candidate C penalty artifacts are removed", () => {
  const { api } = createAppHarness();
  assert.equal(api.MAX_WEIGHT, 30);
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

  const appSrc = fs.readFileSync(path.join(REPO_ROOT, "assets/app.js"), "utf8");
  const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, "index.html"), "utf8");
  const readmeSrc = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  for (const forbidden of [
    "MISSING_EB_GAMMA",
    "MISSING_LCB_KAPPA",
    "penaltyEnabled",
    "penalty-toggle",
    "Candidate C",
    "缺测惩罚",
    "缺考惩罚",
    "γ = 0.20",
    "κ = 0.75",
    "γ=0.20",
    "κ=0.75",
    "隐式虚位配平",
    "单因子校准 EAP",
    "虚拟补位分",
    "computeEapFromArrays",
  ]) {
    assert.equal(appSrc.includes(forbidden), false, `assets/app.js should not contain ${forbidden}`);
    assert.equal(htmlSrc.includes(forbidden), false, `index.html should not contain ${forbidden}`);
    assert.equal(readmeSrc.includes(forbidden), false, `README.md should not contain ${forbidden}`);
  }
  assert.equal("penaltyEnabled" in api.getState(), false);
  const expectedPhrase = "实测权重重分配（按已测榜稳定度分摊）+ 同模型跨档校准";
  assert.ok(appSrc.includes(expectedPhrase), "assets/app.js must include new methodology copy");
  assert.ok(htmlSrc.includes(expectedPhrase), "index.html must include new methodology copy");
  assert.ok(readmeSrc.includes(expectedPhrase), "README.md must include new methodology copy");
  assert.ok(htmlSrc.includes("assets/app.js?v=20"), "index.html must bump app.js cache query");
  assert.ok(htmlSrc.includes("assets/style.css?v=16"), "index.html must bump style.css cache query");
});

test("C1 Shifted Box-Cox and inverse roundtrip accurately (< 1e-10) with domain boundary safety", () => {
  const { api } = createAppHarness();
  const eps = 1e-6;
  const bcLo = 12.5;
  const bcScale = 4.2;

  for (let step = 0; step <= 20; step += 1) {
    const lam = Number((step * 0.05).toFixed(2));
    assert.equal(api.shiftedBoxCox(0, lam), 0);
    assert.equal(api.invShiftedBoxCox(0, bcLo, bcScale, lam), bcLo);
    const leftDeriv = (api.shiftedBoxCox(0, lam) - api.shiftedBoxCox(-eps, lam)) / eps;
    const rightDeriv = (api.shiftedBoxCox(eps, lam) - api.shiftedBoxCox(0, lam)) / eps;
    assert.ok(Math.abs(leftDeriv - 1) < 1e-4, `left derivative at u=0 for λ=${lam}`);
    assert.ok(Math.abs(rightDeriv - 1) < 1e-4, `right derivative at u=0 for λ=${lam}`);

    let prevY = -Infinity;
    let prevRaw = -Infinity;
    for (const u of [-5, -1, -0.01, -1e-7, 0, 1e-7, 0.01, 0.5, 2, 10, 50]) {
      const y = api.shiftedBoxCox(u, lam);
      assert.ok(Number.isFinite(y), `finite value for u=${u}, λ=${lam}`);
      assert.ok(y > prevY, `strictly increasing at u=${u}, λ=${lam}`);
      prevY = y;

      const raw = bcLo + u * bcScale;
      const recovered = api.invShiftedBoxCox(y, bcLo, bcScale, lam);
      assert.ok(
        Math.abs(recovered - raw) < 1e-10,
        `roundtrip mismatch for u=${u}, λ=${lam}: raw=${raw}, recovered=${recovered}`
      );
      assert.ok(recovered > prevRaw, `inverse strictly increasing at y=${y}, λ=${lam}`);
      prevRaw = recovered;
    }
  }

  // Domain boundary safety when bcLam * y + 1 <= 0, NaN, Infinity, or extreme y
  assert.equal(api.invShiftedBoxCox(2.0, bcLo, bcScale, -0.5), bcLo);
  assert.equal(api.invShiftedBoxCox(5.0, bcLo, bcScale, -0.5), bcLo);
  assert.equal(api.invShiftedBoxCox(Number.NaN, bcLo, bcScale, 0.5), bcLo);
  assert.equal(api.invShiftedBoxCox(Number.POSITIVE_INFINITY, bcLo, bcScale, 0.5), bcLo);
  assert.equal(api.invShiftedBoxCox(Number.NEGATIVE_INFINITY, bcLo, bcScale, 0.5), bcLo);
  assert.equal(api.invShiftedBoxCox(10000, bcLo, bcScale, 0), Number.POSITIVE_INFINITY);
  assert.equal(api.minmaxScore(Number.POSITIVE_INFINITY, { min: 0, max: 100 }), 100);
});

test("Calibration produces valid finite stats on all 11 channels and live rho in (0, 0.85]", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const benchmarks = api.getBenchmarks();
  const channels = api.getScoringChannels(benchmarks);

  assert.equal(benchmarks.length, 10);
  assert.equal(channels.length, 11);

  // Verify A / R tags (never L) and 60/40 split on zhizhi
  const zzSubs = api.BENCH_SUBCHANNELS.zhizhi;
  assert.equal(zzSubs.length, 2);
  assert.equal(zzSubs[0].id, "zhizhi_agentic");
  assert.equal(zzSubs[0].tag, "A");
  assert.equal(zzSubs[0].ratio, 0.6);
  assert.equal(zzSubs[1].id, "zhizhi_logic");
  assert.equal(zzSubs[1].tag, "R");
  assert.equal(zzSubs[1].ratio, 0.4);

  for (const ch of channels) {
    const s = stats[ch.id];
    assert.ok(s, `missing stats for ${ch.id}`);
    assert.ok(Number.isFinite(s.bcLo), `bcLo finite for ${ch.id}`);
    assert.ok(Number.isFinite(s.bcScale) && s.bcScale > 0, `bcScale > 0 for ${ch.id}`);
    assert.ok(s.bcLam >= 0 && s.bcLam <= 1, `bcLam in [0,1] for ${ch.id}`);
    assert.ok(Number.isFinite(s.factorA) && s.factorA > 0, `factorA > 0 for ${ch.id}`);
    assert.ok(Number.isFinite(s.factorB), `factorB finite for ${ch.id}`);
    assert.ok(s.tau >= 0.15 && s.tau <= 1.5, `tau in bounds for ${ch.id}`);
    assert.ok(s.tauLOO >= 0.15 && s.tauLOO <= 1.5, `tauLOO in bounds for ${ch.id}`);
  }
  assert.ok(stats.terminal_bench_science_01.bcLam < 0.5);
  assert.ok(stats.hle_diamond.bcLam < 0.5);
  assert.ok(stats.swesweep.bcLam < 0.5);
  assert.ok(stats.zhizhi_agentic.tauLOO < stats.zhizhi_logic.tauLOO);

  const model = api.getImputationModel(registry, stats, channels);
  assert.ok(model.nPairs >= 10, `expected nPairs >= 10, got ${model.nPairs}`);
  assert.ok(model.rho > 0 && model.rho <= 0.85, `expected live rho in (0, 0.85], got ${model.rho}`);
});

test("Fused M3 Guard #1 & #2: unshrunk MLE (lam=0), donor min-obs >= 2 (no cov>=5 req), leave-j-out MLE", () => {
  const { api } = createAppHarness();
  const chIds = ["c0", "c1", "c2", "c3", "c4", "c5"];
  const channels = makeChannels(chIds);
  const stats = makeSyntheticLinearStats(chIds, {
    c0: 0.5,
    c1: 0.5,
    c2: 1.0,
    c3: 0.5,
    c4: 0.5,
    c5: 0.5,
  });

  // Model A: donor "low" has ONLY 1 other observed channel besides c0 => REJECTED (Guard #1).
  const regRejected = makeSyntheticRegistry([
    {
      key: "m_rej",
      tiers: {
        max: scoresFromZ({ c1: 1.0, c2: 1.0 }),
        low: scoresFromZ({ c0: 2.5, c1: 0.0 }),
      },
    },
  ]);
  const modRejected = api.buildImputationModel(regRejected, stats, channels);
  const targetRej = modRejected.tierMap.get("m_rej\0max");
  assert.equal(targetRej.hasDonor[0], 0);
  assert.ok(Number.isNaN(targetRej.donorResiduals[0]));

  // Model B: two valid donors ("xhigh" with 2 other obs, "high" with 3 other obs; BOTH < 5 total obs!).
  const regAccepted = makeSyntheticRegistry([
    {
      key: "m_acc",
      tiers: {
        max: scoresFromZ({ c1: 1.0, c2: 1.0 }),
        xhigh: scoresFromZ({ c0: 2.0, c1: 0.4, c3: 0.8 }),
        high: scoresFromZ({ c0: 1.0, c1: 0.2, c2: 0.5, c4: 0.6 }),
      },
    },
  ]);
  const modAccepted = api.buildImputationModel(regAccepted, stats, channels);
  const targetAcc = modAccepted.tierMap.get("m_acc\0max");
  assert.equal(targetAcc.hasDonor[0], 1);

  // Hand-compute exact weighted donor residual using unshrunk Guard #2 (leave-c0-out MLE, lam = 0)
  const p1 = 4, p2 = 1, p3 = 4, p4 = 4, tauSq0 = 0.25;
  const pX = p1 + p3;
  const thX = (p1 * 0.4 + p3 * 0.8) / pX;
  const rX = 2.0 - thX;
  const wX = Math.exp(-Math.abs(5 - 6) / 2) / (tauSq0 + 1 / pX);

  const pH = p1 + p2 + p4;
  const thH = (p1 * 0.2 + p2 * 0.5 + p4 * 0.6) / pH;
  const rH = 1.0 - thH;
  const wH = Math.exp(-Math.abs(4 - 6) / 2) / (tauSq0 + 1 / pH);

  const expectedR = (wX * rX + wH * rH) / (wX + wH);
  assert.ok(
    Math.abs(targetAcc.donorResiduals[0] - expectedR) < 1e-12,
    `donor residual mismatch: got ${targetAcc.donorResiduals[0]}, expected ${expectedR}`
  );

  // Unshrunk MLE has ZERO shrinkage bias toward 0: identical z=+2.0 => theta_MLE = 2.0 exact
  assert.ok(Math.abs(api.computeMleFromArrays(new Uint8Array([1, 1]), new Float64Array([2.0, 2.0]), new Float64Array([4, 4]), -1).theta - 2.0) < 1e-12);

  // Guard #2 direct check: changing donor xhigh's z_{s,c0} by +0.7 with a single donor shifts r_donor by EXACTLY +0.7
  const regSingle1 = makeSyntheticRegistry([
    { key: "m1", tiers: { max: scoresFromZ({ c1: 1.0 }), xhigh: scoresFromZ({ c0: 1.2, c1: 0.5, c2: 0.3 }) } },
  ]);
  const regSingle2 = makeSyntheticRegistry([
    { key: "m1", tiers: { max: scoresFromZ({ c1: 1.0 }), xhigh: scoresFromZ({ c0: 1.9, c1: 0.5, c2: 0.3 }) } },
  ]);
  const r1 = api.buildImputationModel(regSingle1, stats, channels).tierMap.get("m1\0max").donorResiduals[0];
  const r2 = api.buildImputationModel(regSingle2, stats, channels).tierMap.get("m1\0max").donorResiduals[0];
  assert.ok(Math.abs((r2 - r1) - 0.7) < 1e-12, `leave-j-out violated: delta=${r2 - r1}`);

  // Zero observed precision sum => MLE returns 0
  assert.equal(api.computeMleFromArrays(new Uint8Array([0, 0]), new Float64Array([1, 2]), new Float64Array([4, 4]), -1).theta, 0);
});

test("M3 precision-weighted redistribution equivalence (zero shrinkage bias, no cross-tier donors)", () => {
  const { api } = createAppHarness();
  const chIds = ["c0", "c1", "c2", "c3"];
  const channels = makeChannels(chIds);
  const stats = makeSyntheticLinearStats(chIds, { c0: 0.5, c1: 0.25, c2: 0.5, c3: 1.0 });
  const wById = { c0: 10, c1: 15, c2: 5, c3: 20 }; // total = 50, missing c0 & c3 => W_miss = 30
  const reg = makeSyntheticRegistry([
    { key: "solo", tiers: { max: scoresFromZ({ c1: 2.2, c2: 1.4 }) } },
  ]);
  const mod = api.buildImputationModel(reg, stats, channels);
  const t = mod.tierMap.get("solo\0max");
  const prec = chIds.map((_, i) => mod.prec[i]);
  const pObs = prec[1] + prec[2];
  const wTotal = 50;
  const wMiss = wById.c0 + wById.c3;

  // Formula 1: M3 redistributed weights directly onto observed channels
  const eff1 = wById.c1 + wMiss * (prec[1] / pObs);
  const eff2 = wById.c2 + wMiss * (prec[2] / pObs);
  assert.ok(Math.abs(eff1 + eff2 - wTotal) < 1e-12);
  const meanRedist = (eff1 * t.z[1] + eff2 * t.z[2]) / wTotal;

  // Formula 2: virtualZ using unshrunk theta_MLE
  let meanVirtual = 0;
  for (let i = 0; i < chIds.length; i += 1) {
    meanVirtual += (wById[chIds[i]] * t.virtualZ[i]) / wTotal;
  }
  assert.ok(Math.abs(meanRedist - meanVirtual) < 1e-12, `M3 equivalence violated: ${meanRedist} vs ${meanVirtual}`);
  assert.ok(t.mle > 1.8 && t.mle < 2.2, `Expected unshrunk theta_MLE weighted toward higher-precision c1, got ${t.mle}`);
});

test("Neon Guard #3: target min-obs >= 4, n_pairs < 10 fallback to rho=0, and rho clamp [0, 0.85]", () => {
  const { api } = createAppHarness();
  const chIds = ["c0", "c1", "c2", "c3", "c4", "c5"];
  const channels = makeChannels(chIds);
  const stats = makeSyntheticLinearStats(chIds);

  // 1. Target tiers with only 3 other obs (4 total including c0) produce 0 fit pairs even across 15 models
  const tooFewObsModels = [];
  for (let i = 0; i < 15; i += 1) {
    tooFewObsModels.push({
      key: `m_${i}`,
      tiers: {
        max: scoresFromZ({ c0: 1.0, c1: 0.0, c2: 0.0, c3: 0.0 }),
        xhigh: scoresFromZ({ c0: 1.0, c1: 0.0, c2: 0.0, c3: 0.0 }),
      },
    });
  }
  const modTooFewObs = api.buildImputationModel(makeSyntheticRegistry(tooFewObsModels), stats, channels);
  assert.equal(modTooFewObs.nPairs, 0);
  assert.equal(modTooFewObs.rho, 0);

  // 2. Build 10 models each with 5 observed channels on max & xhigh.
  //    With only 1 valid pair counted per model if we mask c1..c4? Better: each model has max (5 obs) and xhigh (3 obs: c0,c1,c2).
  //    Then ONLY max has >= 4 other obs, and only c0..c2 are shared with xhigh => we get exact control of nPairs!
  //    Actually: if xhigh has {c0, c1, c2} (2 other obs besides c0), and max has {c0, c3, c4, c5, c1} (4 other obs besides c0),
  //    only (max, c0) and (max, c1) have both donor & target >= threshold => 2 pairs per model!
  //    Even simpler: give max {c0, c1, c2, c3, c4} (5 obs) and xhigh {c0, c5, c1? wait} -> give xhigh {c0, c5, c4?}
  //    Just use 4 models (8 pairs? Wait: 1 pair per model if donor xhigh has {c0, c1_extra, c2_extra} where max has {c0, c3, c4, c5, c6}).
  const ch9 = ["c0", "c1", "c2", "c3", "c4", "c5", "c6"];
  const chans9 = makeChannels(ch9);
  const stats9 = makeSyntheticLinearStats(ch9);
  const makePairModel = (k, targetC0, donorC0) => ({
    key: k,
    tiers: {
      max: scoresFromZ({ c0: targetC0, c1: 0, c2: 0, c3: 0, c4: 0 }),
      xhigh: scoresFromZ({ c0: donorC0, c5: 0, c6: 0 }),
    },
  });

  // 9 pairs (< 10) => rho MUST equal 0
  const m9 = Array.from({ length: 9 }, (_, i) => makePairModel(`m${i}`, 1.2, 1.2));
  const mod9 = api.buildImputationModel(makeSyntheticRegistry(m9), stats9, chans9);
  assert.equal(mod9.nPairs, 9);
  assert.equal(mod9.rho, 0);

  // 10 pairs with exact positive correlation => matches exact closed form
  const m10 = Array.from({ length: 10 }, (_, i) => makePairModel(`m${i}`, 0.5, 1.0));
  const mod10 = api.buildImputationModel(makeSyntheticRegistry(m10), stats9, chans9);
  assert.equal(mod10.nPairs, 10);
  // theta_{t,-0}^MLE = 0, theta_{s,-0}^MLE = 0 => r_donor = 1.0, z_{t,0} - 0 = 0.5
  const expectedRho = (10 * 1.0 * 0.5) / (10 * 1.0 * 1.0 + 20 * 0.12);
  assert.ok(Math.abs(mod10.rho - expectedRho) < 1e-12, `rho=${mod10.rho}, expected=${expectedRho}`);

  // Negative correlation clamps to 0
  const mNeg = Array.from({ length: 12 }, (_, i) => makePairModel(`n${i}`, -1.0, 1.0));
  const modNeg = api.buildImputationModel(makeSyntheticRegistry(mNeg), stats9, chans9);
  assert.equal(modNeg.nPairs, 12);
  assert.equal(modNeg.rho, 0);

  // Very strong correlation clamps to 0.85
  const mHigh = Array.from({ length: 40 }, (_, i) => makePairModel(`h${i}`, 2.5, 2.5));
  const modHigh = api.buildImputationModel(makeSyntheticRegistry(mHigh), stats9, chans9);
  assert.equal(modHigh.nPairs, 40);
  assert.equal(modHigh.rho, 0.85);
});

test("Neon Guard #4: residual clamp [-1.5, 1.5], z_hat clamp [-3.5, 3.5], no-donor fallback, and hidden UI cells", () => {
  const { api } = createAppHarness();
  const chIds = ["c0", "c1", "c2", "c3", "c4", "c5", "c6"];
  const channels = makeChannels(chIds);
  const stats = makeSyntheticLinearStats(chIds);

  // Fit rho close to 0.85 while having two missing-c0 target tiers with extreme donor residuals (+3.5 and -3.5)
  const specs = Array.from({ length: 40 }, (_, i) => ({
    key: `fit_${i}`,
    tiers: {
      max: scoresFromZ({ c0: 2.5, c1: 0, c2: 0, c3: 0, c4: 0 }),
      xhigh: scoresFromZ({ c0: 2.5, c5: 0, c6: 0 }),
    },
  }));
  // Extreme positive residual + extreme positive MLE => z_hat clamped at +3.5
  specs.push({
    key: "pos_clamp",
    tiers: {
      max: scoresFromZ({ c1: 3.5, c2: 3.5 }),
      xhigh: scoresFromZ({ c0: 3.5, c5: 0, c6: 0 }),
    },
  });
  // Moderate MLE (0) + extreme donor residual (+3.5 -> clamped to +1.5) => z_hat = 0 + 0.85 * 1.5 = 1.275
  specs.push({
    key: "resid_pos",
    tiers: {
      max: scoresFromZ({ c1: 0, c2: 0 }),
      xhigh: scoresFromZ({ c0: 3.5, c5: 0, c6: 0 }),
    },
  });
  // Moderate MLE (0) + extreme negative donor residual (-3.5 -> clamped to -1.5) => z_hat = 0 - 0.85 * 1.5 = -1.275
  specs.push({
    key: "resid_neg",
    tiers: {
      max: scoresFromZ({ c1: 0, c2: 0 }),
      xhigh: scoresFromZ({ c0: -3.5, c5: 0, c6: 0 }),
    },
  });
  // No donor => z_hat = clamp(theta_t^MLE, -3.5, 3.5)
  specs.push({
    key: "no_donor",
    tiers: {
      max: scoresFromZ({ c1: 2.0, c2: 2.0 }),
    },
  });

  const reg = makeSyntheticRegistry(specs);
  const mod = api.buildImputationModel(reg, stats, channels);
  assert.equal(mod.rho, 0.85);

  const tPosClamp = mod.tierMap.get("pos_clamp\0max");
  assert.equal(tPosClamp.virtualZ[0], 3.5);

  const tResidPos = mod.tierMap.get("resid_pos\0max");
  assert.ok(tResidPos.donorResiduals[0] > 1.5);
  assert.ok(Math.abs(tResidPos.virtualZ[0] - 0.85 * 1.5) < 1e-12);

  const tResidNeg = mod.tierMap.get("resid_neg\0max");
  assert.ok(tResidNeg.donorResiduals[0] < -1.5);
  assert.ok(Math.abs(tResidNeg.virtualZ[0] - (-0.85 * 1.5)) < 1e-12);

  const tNoDonor = mod.tierMap.get("no_donor\0max");
  assert.equal(tNoDonor.hasDonor[0], 0);
  const expectedMle = (4 * 2.0 + 4 * 2.0) / 8;
  assert.ok(Math.abs(tNoDonor.virtualZ[0] - expectedMle) < 1e-12);

  // Virtual scores MUST NEVER leak into real scoresByBench or UI cell info
  assert.equal("c0" in tResidPos.scoresByBench, false);
  assert.equal(api.getBenchCellInfo(tResidPos.scoresByBench, tResidPos.tierMeta, "c0", stats), null);
});

test("Honest >donor / <donor bounds, tooltips, composite weight redistribution, and zhizhi single-subchannel rules", () => {
  const { api, tooltipEl } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benchmarks = api.getBenchmarks();
  const channels = api.getScoringChannels(benchmarks);
  const benchIndexMap = new Map(benchmarks.map((b, i) => [b.id, i]));
  const benchById = new Map(benchmarks.map((b) => [b.id, b]));

  api.applyDefaultState();
  const model = api.getImputationModel(registry, stats, channels);
  assert.equal(model.nPairs, 296);
  assert.ok(Math.abs(model.rho - 0.623635) < 1e-4, `expected live M3 rho ~0.6236, got ${model.rho}`);

  const activeIndices = [];
  const activeWeights = [];
  let weightTotal = 0;
  for (let c = 0; c < channels.length; c += 1) {
    const w = (Number(state.weights[channels[c].parentId]) || 0) * channels[c].ratio;
    if (w <= 0) continue;
    activeIndices.push(c);
    activeWeights.push(w);
    weightTotal += w;
  }

  const rows = api.sortRows(api.computeRows(registry, stats), stats);
  const byName = new Map(rows.map((r) => [r.displayName, r]));

  // 1. MiniMax M4 (max): high (cov=4) MUST stay hidden from leaderboard, yet provide >37.9 lower bound on octathlon!
  const mm = byName.get("MiniMax M4");
  assert.ok(mm);
  assert.equal(mm.winningEffort, "max");
  assert.equal(mm.coverage, 7);
  assert.equal(mm.qualifyingTiers.length, 1, "MiniMax M4 (high) with cov=4 must NOT be displayed on leaderboard");
  assert.equal(api.getBenchCellInfo(mm.scoresByBench, mm.tierMeta, "octathlon", stats), null);
  const mmTier = model.tierMap.get(`${mm.key}\0max`);
  const mmModelTiers = model.modelTiersByKey.get(mm.key);
  const octBench = benchById.get("octathlon");
  const mmOctBound = api.resolveBenchBoundInfo(
    mmTier,
    mmModelTiers,
    octBench,
    activeIndices,
    activeWeights,
    weightTotal,
    false,
    stats,
    model
  );
  assert.ok(mmOctBound, "MiniMax M4 (max) must resolve a lower bound on octathlon");
  assert.equal(mmOctBound.direction, ">");
  assert.equal(mmOctBound.isLower, true);
  assert.equal(mmOctBound.donorEffort, "high");
  assert.equal(mmOctBound.donorRaw, 37.9);
  assert.equal(mmOctBound.nShared, 3);
  assert.equal(mmOctBound.usedCompositeFallback, false);
  assert.ok(mmOctBound.predictedRaw > 45 && mmOctBound.predictedRaw < 49, `unexpected predictedRaw=${mmOctBound.predictedRaw}`);

  const mmCellHtml = api.renderBenchCell(
    octBench,
    benchIndexMap.get("octathlon"),
    null,
    {},
    {},
    false,
    [],
    [],
    mmOctBound,
    mm.displayName,
    mm.winningEffortLabel
  );
  assert.ok(mmCellHtml.includes("cell-bound"));
  assert.ok(mmCellHtml.includes("&gt;"));
  assert.ok(mmCellHtml.includes("37.9"));
  assert.equal(mmCellHtml.includes(mmOctBound.predictedRaw.toFixed(1)), false, "cell HTML must NEVER display predicted score");

  api.showBoundTooltip(
    { getBoundingClientRect: () => ({ left: 100, top: 100, bottom: 120, right: 160, width: 60, height: 20 }) },
    { bench: octBench, benchIdx: benchIndexMap.get("octathlon"), modelName: mm.displayName, effortLabel: mm.winningEffortLabel, boundInfo: mmOctBound }
  );
  assert.ok(tooltipEl.innerHTML.includes("本档未测，表内仅展示同模型实测下界（不填预测分）"));
  assert.ok(tooltipEl.innerHTML.includes("high"));
  assert.ok(tooltipEl.innerHTML.includes("37.9"));
  assert.ok(tooltipEl.innerHTML.includes("共同已测 3 项"));
  assert.ok(tooltipEl.innerHTML.includes(">37.9") || tooltipEl.innerHTML.includes("&gt;37.9"));
  assert.ok(tooltipEl.innerHTML.includes("后台跨档校准参考值"));
  assert.ok(tooltipEl.innerHTML.includes(mmOctBound.predictedRaw.toFixed(1)));
  assert.ok(tooltipEl.innerHTML.includes(`ρ̂=${model.rho.toFixed(2)}`));

  // 2. GPT-6.3 Astra (max): >92.1 on octathlon, >93.7A on zhizhi (clamped ref <= 100), pure "—" on swesweep
  const astra = byName.get("GPT-6.3 Astra");
  const astraMaxTier = model.tierMap.get(`${astra.key}\0max`);
  const astraTiers = model.modelTiersByKey.get(astra.key);
  const astraOct = api.resolveBenchBoundInfo(astraMaxTier, astraTiers, octBench, activeIndices, activeWeights, weightTotal, false, stats, model);
  assert.equal(astraOct.direction, ">");
  assert.equal(astraOct.donorEffort, "xhigh");
  assert.equal(astraOct.donorRaw, 92.1);
  assert.equal(astraOct.nShared, 5);

  const zzBench = benchById.get("zhizhi");
  const astraZz = api.resolveBenchBoundInfo(astraMaxTier, astraTiers, zzBench, activeIndices, activeWeights, weightTotal, false, stats, model);
  assert.equal(astraZz.direction, ">");
  assert.equal(astraZz.donorEffort, "high");
  assert.equal(astraZz.donorTag, "A");
  assert.ok(Math.abs(astraZz.donorRaw - 93.71) < 1e-6);
  assert.equal(astraZz.predictedTag, "A");
  assert.ok(astraZz.predictedRaw <= 100 && astraZz.predictedRaw >= 99, `expected clamped ref ~100, got ${astraZz.predictedRaw}`);
  const astraZzHtml = api.renderBenchCell(zzBench, benchIndexMap.get("zhizhi"), null, {}, {}, false, [], [], astraZz, astra.displayName, "max");
  assert.ok(astraZzHtml.includes(">A<"));
  assert.equal(astraZzHtml.includes(">L<"), false);

  const sweBench = benchById.get("swesweep");
  const astraSwe = api.resolveBenchBoundInfo(astraMaxTier, astraTiers, sweBench, activeIndices, activeWeights, weightTotal, false, stats, model);
  assert.equal(astraSwe, null, "swesweep with zero eligible donors must remain null ('—')");

  // 3. Upper bounds on expanded weaker tiers:
  //    GPT-6.3 Astra (medium) ignores ultra (cov=1, fails Guard #1) and shows <1400 on arenaofbias_curated from xhigh.
  const astraMedTier = model.tierMap.get(`${astra.key}\0medium`);
  const aobBench = benchById.get("arenaofbias_curated");
  const astraMedAob = api.resolveBenchBoundInfo(astraMedTier, astraTiers, aobBench, activeIndices, activeWeights, weightTotal, false, stats, model);
  assert.equal(astraMedAob.direction, "<");
  assert.equal(astraMedAob.donorEffort, "xhigh");
  assert.equal(astraMedAob.donorRaw, 1400);

  //    Claude Opus 5.5 (high) shows tightest raw upper bound <62.9R from xhigh (preserves R tag, never L).
  const opus = byName.get("Claude Opus 5.5");
  const opusHighTier = model.tierMap.get(`${opus.key}\0high`);
  const opusTiers = model.modelTiersByKey.get(opus.key);
  const opusHighZz = api.resolveBenchBoundInfo(opusHighTier, opusTiers, zzBench, activeIndices, activeWeights, weightTotal, false, stats, model);
  assert.equal(opusHighZz.direction, "<");
  assert.equal(opusHighZz.donorEffort, "xhigh");
  assert.equal(opusHighZz.donorTag, "R");
  assert.ok(Math.abs(opusHighZz.donorRaw - 62.87) < 1e-6);

  //    Claude Opus 5.5 (max) and Gemini 4 Neon (xhigh) keep real observed A score (never overwritten by bound).
  assert.equal(api.getBenchCellInfo(opus.scoresByBench, opus.tierMeta, "zhizhi", stats).tag, "A");
  assert.equal(api.getBenchCellInfo(byName.get("Gemini 4 Neon").scoresByBench, byName.get("Gemini 4 Neon").tierMeta, "zhizhi", stats).tag, "A");

  // 4. Composite score tooltip data: effective redistributed weights sum to 100%, delta matches exact cross-tier effect.
  for (const row of [mm, astra, opus]) {
    const tTier = model.tierMap.get(`${row.key}\0${row.winningEffort}`);
    const compData = api.buildCompositeTooltipData(
      tTier,
      row.displayName,
      row.composite,
      row.coverage,
      10,
      activeIndices,
      activeWeights,
      weightTotal,
      false,
      stats,
      model,
      benchIndexMap
    );
    const effSum = compData.channelRows.reduce((s, r) => s + r.effShare, 0);
    assert.ok(Math.abs(effSum - 100) < 1e-9, `${row.displayName} effective weights summed to ${effSum}`);
    let pureM3Sum = 0;
    for (let a = 0; a < activeIndices.length; a += 1) {
      const ci = activeIndices[a];
      pureM3Sum += (tTier.obs[ci] ? tTier.z[ci] : tTier.mle) * activeWeights[a];
    }
    const pureM3Comp = Math.max(0, Math.min(100, 50 + 15 * (pureM3Sum / weightTotal)));
    assert.ok(
      Math.abs((row.composite - pureM3Comp) - compData.totalDeltaComp) < 1e-9,
      `${row.displayName} cross-tier delta mismatch: ${row.composite - pureM3Comp} vs ${compData.totalDeltaComp}`
    );
    api.showCompositeTooltip(
      { getBoundingClientRect: () => ({ left: 100, top: 100, bottom: 120, right: 160, width: 60, height: 20 }) },
      compData
    );
    assert.ok(tooltipEl.innerHTML.includes("实测权重重分配（按已测榜稳定度分摊）+ 同模型跨档校准"));
  }
});

test("Synthetic bound resolution: tightest lower/upper, tie-break by closest rank, Guard #1, zero-shared fallback", () => {
  const { api } = createAppHarness();
  const chIds = ["b0", "b1", "b2", "b3", "b4", "b5"];
  const channels = makeChannels(chIds);
  const stats = makeSyntheticLinearStats(chIds);
  const state = api.getState();
  state.weights = { b0: 10, b1: 10, b2: 10, b3: 10, b4: 10, b5: 10 };
  const activeIndices = [0, 1, 2, 3, 4, 5];
  const activeWeights = [10, 10, 10, 10, 10, 10];
  const weightTotal = 60;
  const b0Bench = { id: "b0", name: "B0", unit: "score", scale_hint: null };

  // 1. Beats two eligible donors (high raw 40, medium raw 50) + one weaker-rank tied raw 50 (low)
  //    Must pick highest raw (50), tie-break by closest effort rank to max (rank 6 => xhigh/medium beats low).
  const regLower = makeSyntheticRegistry([
    {
      key: "ml",
      tiers: {
        max: scoresFromZ({ b1: 2.0, b2: 2.0, b3: 2.0 }),
        high: scoresFromZ({ b0: 4.0, b1: 1.0, b2: 1.0 }),
        medium: scoresFromZ({ b0: 5.0, b1: 0.5, b2: 0.5 }),
        low: scoresFromZ({ b0: 5.0, b1: 0.5, b2: 0.5 }),
        ultra: scoresFromZ({ b0: 9.0, b1: -3.0 }), // only 1 other obs => MUST be rejected by Guard #1
      },
    },
  ]);
  const modLower = api.buildImputationModel(regLower, stats, channels);
  const resLower = api.resolveBenchBoundInfo(
    modLower.tierMap.get("ml\0max"),
    modLower.modelTiersByKey.get("ml"),
    b0Bench,
    activeIndices,
    activeWeights,
    weightTotal,
    false,
    stats,
    modLower
  );
  assert.equal(resLower.direction, ">");
  assert.equal(resLower.donorRaw, 50);
  assert.equal(resLower.donorEffort, "medium");

  // 2. Loses to two donors (high raw 60, medium raw 70) => picks lowest raw (60), tie-break closest rank.
  const regUpper = makeSyntheticRegistry([
    {
      key: "mu",
      tiers: {
        low: scoresFromZ({ b1: 0.0, b2: 0.0, b3: 0.0 }),
        high: scoresFromZ({ b0: 6.0, b1: 1.0, b2: 1.0 }),
        xhigh: scoresFromZ({ b0: 6.0, b1: 1.0, b2: 1.0 }),
        max: scoresFromZ({ b0: 7.0, b1: 2.0, b2: 2.0 }),
      },
    },
  ]);
  const modUpper = api.buildImputationModel(regUpper, stats, channels);
  const resUpper = api.resolveBenchBoundInfo(
    modUpper.tierMap.get("mu\0low"),
    modUpper.modelTiersByKey.get("mu"),
    b0Bench,
    activeIndices,
    activeWeights,
    weightTotal,
    false,
    stats,
    modUpper
  );
  assert.equal(resUpper.direction, "<");
  assert.equal(resUpper.donorRaw, 60);
  assert.equal(resUpper.donorEffort, "high");

  // 3. Zero shared active channels => falls back to composite score comparison
  const regZeroShared = makeSyntheticRegistry([
    {
      key: "mz",
      tiers: {
        max: scoresFromZ({ b1: 2.0, b2: 2.0 }),
        high: scoresFromZ({ b0: 4.0, b3: 0.5, b4: 0.5 }),
      },
    },
  ]);
  const modZeroShared = api.buildImputationModel(regZeroShared, stats, channels);
  const resZeroShared = api.resolveBenchBoundInfo(
    modZeroShared.tierMap.get("mz\0max"),
    modZeroShared.modelTiersByKey.get("mz"),
    b0Bench,
    activeIndices,
    activeWeights,
    weightTotal,
    false,
    stats,
    modZeroShared
  );
  assert.equal(resZeroShared.usedCompositeFallback, true);
  assert.equal(resZeroShared.nShared, 0);
  assert.equal(resZeroShared.direction, ">");
  assert.equal(resZeroShared.donorRaw, 40);

  // 4. Exact tie on both shared and composite => returns null ("—")
  const regTie = makeSyntheticRegistry([
    {
      key: "mt",
      tiers: {
        max: scoresFromZ({ b1: 1.0, b2: 1.0 }),
        high: scoresFromZ({ b0: 1.0, b1: 1.0, b2: 1.0 }),
      },
    },
  ]);
  const modTie = api.buildImputationModel(regTie, stats, channels);
  const resTie = api.resolveBenchBoundInfo(
    modTie.tierMap.get("mt\0max"),
    modTie.modelTiersByKey.get("mt"),
    b0Bench,
    activeIndices,
    activeWeights,
    weightTotal,
    false,
    stats,
    modTie
  );
  assert.equal(resTie, null);
});

test("Dual-subchannel fractional coverage, cell display tags (A/R), calibrated-Z sort, and hidden missing cells", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  api.applyDefaultState();
  const rows = api.sortRows(api.computeRows(registry, stats), stats);
  const byName = new Map(rows.map((r) => [r.displayName, r]));

  const astra63 = byName.get("GPT-6.3 Astra");
  assert.ok(astra63);
  assert.equal(astra63.winningEffort, "max");
  assert.equal(astra63.coverage, 7);
  // Missing cells on GPT-6.3 Astra (max) must remain null (rendered as "—")
  assert.equal(api.getBenchCellInfo(astra63.scoresByBench, astra63.tierMeta, "swesweep", stats), null);
  assert.equal(api.getBenchCellInfo(astra63.scoresByBench, astra63.tierMeta, "zhizhi", stats), null);
  assert.equal(api.getBenchCellInfo(astra63.scoresByBench, astra63.tierMeta, "octathlon", stats), null);

  const neon = byName.get("Gemini 4 Neon");
  assert.ok(neon);
  assert.equal(neon.coverage, 9.6);
  assert.equal(api.formatCoverage(neon.coverage), "9.6");
  const neonCell = api.getBenchCellInfo(neon.scoresByBench, neon.tierMeta, "zhizhi", stats);
  assert.equal(neonCell.tag, "A");
  assert.ok(Math.abs(neonCell.raw - 92.59) < 0.05);
  assert.equal(neonCell.subValues.logic, null);
  assert.equal(neonCell.observed, 7);
  assert.equal(neonCell.totalTasks, 9);

  const carbon = byName.get("Gemini 4 Carbon");
  assert.ok(carbon);
  assert.equal(carbon.coverage, 9.4);
  assert.equal(api.formatCoverage(carbon.coverage), "9.4");
  const carbonCell = api.getBenchCellInfo(carbon.scoresByBench, carbon.tierMeta, "zhizhi", stats);
  assert.equal(carbonCell.tag, "R");
  assert.ok(Math.abs(carbonCell.raw - 61.73) < 0.05);
  assert.equal(carbonCell.subValues.agentic, null);

  const opus = byName.get("Claude Opus 5.5");
  assert.ok(opus);
  assert.equal(opus.winningEffort, "max");
  assert.equal(opus.coverage, 7.6);
  const opusCell = api.getBenchCellInfo(opus.scoresByBench, opus.tierMeta, "zhizhi", stats);
  assert.equal(opusCell.tag, "A");
  assert.ok(Math.abs(opusCell.raw - 97.99) < 0.05);
  assert.equal(opusCell.observed, 7);
  assert.equal(opusCell.totalTasks, 9);

  const mm = byName.get("MiniMax M4");
  assert.ok(mm);
  const mmCell = api.getBenchCellInfo(mm.scoresByBench, mm.tierMeta, "zhizhi", stats);
  assert.equal(mmCell.tag, "");
  assert.ok(Math.abs(mmCell.raw - 60.96) < 0.05);
  assert.ok(mmCell.subValues.agentic > 70 && mmCell.subValues.logic > 44);

  const kimi = byName.get("Kimi K3.1 Pro");
  assert.ok(kimi);
  assert.equal(kimi.coverage, 10);
  assert.equal(api.formatCoverage(kimi.coverage), "10");

  // Sorting by zhizhi column must use calibrated Z:
  // GPT-6 Astra (xhigh, 79.54R, z=2.358) leads, Claude Opus 5.5 (max, 97.99A, z=1.998) is #2,
  // and Gemini 4 Carbon (61.7R) ranks above MiniMax M4 (61.0).
  state.sortKey = "zhizhi";
  state.sortDir = "desc";
  const sortedByZhizhi = api.sortRows(rows, stats);
  const idxAstra6 = sortedByZhizhi.findIndex((r) => r.displayName === "GPT-6 Astra");
  const idxOpus = sortedByZhizhi.findIndex((r) => r.displayName === "Claude Opus 5.5");
  const idxCarbon = sortedByZhizhi.findIndex((r) => r.displayName === "Gemini 4 Carbon");
  const idxMM = sortedByZhizhi.findIndex((r) => r.displayName === "MiniMax M4");
  assert.equal(idxAstra6, 0, "GPT-6 Astra (xhigh, 79.54R) should lead zhizhi calibrated-Z sort");
  assert.equal(idxOpus, 1, "Claude Opus 5.5 (max, 98.0A) should be #2 in zhizhi calibrated-Z sort");
  assert.ok(idxCarbon >= 0 && idxMM >= 0 && idxCarbon < idxMM, "Gemini 4 Carbon (61.7R) must sort above MiniMax M4 (61.0)");
});

test("Main row matches top expanded subrow 100% identically across all models and all 5 presets", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  for (const method of ["zscore", "minmax"]) {
    for (const presetId of Object.keys(api.PRESETS)) {
      api.applyDefaultState();
      api.applyPreset(presetId);
      state.method = method;
      const rows = api.sortRows(api.computeRows(registry, stats), stats);
      assert.ok(rows.length > 0);
      for (const row of rows) {
        const top = row.qualifyingTiers[0];
        assert.ok(top);
        assert.equal(row.composite, top.composite);
        assert.equal(row.winningEffort, top.effort);
        assert.equal(row.winningEffortLabel, top.displayLabel);
        assert.equal(row.coverage, top.coverage);
        assert.equal(row.scoresByBench, top.scoresByBench);
        assert.equal(row.tierMeta, top.tierMeta);
        assert.equal(row.hasMultipleEfforts, row.qualifyingTiers.length >= 2);
        for (let i = 0; i < row.qualifyingTiers.length; i += 1) {
          assert.ok(row.qualifyingTiers[i].coverage >= 5 - 1e-9);
          if (i > 0) {
            assert.ok(row.qualifyingTiers[i - 1].composite >= row.qualifyingTiers[i].composite);
          }
        }
      }
    }
  }
});

test("7-0 dominance check on live data under user screenshot weights", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const channels = api.getScoringChannels(api.getBenchmarks());

  const userWeights = {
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
  };

  // Verify literal 7-0 observed head-to-head dominance over Gemini 4 Neon (xhigh)
  const getTierScores = (name, effort) => {
    for (const entry of registry.values()) {
      if (entry.displayName === name) return entry.tiers.get(effort);
    }
    return null;
  };
  const neonScores = getTierScores("Gemini 4 Neon", "xhigh");
  for (const name of ["GPT-6.3 Astra", "Claude Fable 5.2"]) {
    const s = getTierScores(name, "max");
    let wins = 0;
    let losses = 0;
    for (const ch of channels) {
      if (s[ch.id] !== undefined && neonScores[ch.id] !== undefined) {
        if (s[ch.id] > neonScores[ch.id]) wins += 1;
        else losses += 1;
      }
    }
    assert.equal(wins, 7, `${name} (max) should win 7 head-to-head benchmarks vs Gemini 4 Neon (xhigh)`);
    assert.equal(losses, 0, `${name} (max) should lose 0 head-to-head benchmarks vs Gemini 4 Neon (xhigh)`);
  }

  // Z-Score mode checks
  api.applyDefaultState();
  for (const [k, v] of Object.entries(userWeights)) state.weights[k] = v;
  state.method = "zscore";
  const zRows = api.sortRows(api.computeRows(registry, stats), stats);
  const zTier = (name, eff) => {
    const row = zRows.find((r) => r.displayName === name);
    assert.ok(row, `missing row for ${name}`);
    const t = row.qualifyingTiers.find((x) => x.effort === eff);
    assert.ok(t, `missing tier ${eff} for ${name}`);
    return t.composite;
  };
  const zAstra = zTier("GPT-6.3 Astra", "max");
  const zFable = zTier("Claude Fable 5.2", "max");
  const zOpus = zTier("Claude Opus 5.5", "max");
  const zNeon = zTier("Gemini 4 Neon", "xhigh");

  assert.ok(zAstra - zNeon > 3.5, `Expected GPT-6.3 Astra (max) ${zAstra} decisively > Gemini 4 Neon (xhigh) ${zNeon}`);
  assert.ok(zFable - zNeon > 3.5, `Expected Claude Fable 5.2 (max) ${zFable} decisively > Gemini 4 Neon (xhigh) ${zNeon}`);
  assert.ok(zOpus > zNeon, `Expected Claude Opus 5.5 (max) ${zOpus} > Gemini 4 Neon (xhigh) ${zNeon}`);

  // Min-Max mode also keeps both 7-0 models decisively ahead
  state.method = "minmax";
  const mmRows = api.sortRows(api.computeRows(registry, stats), stats);
  const mmTier = (name, eff) =>
    mmRows.find((r) => r.displayName === name).qualifyingTiers.find((x) => x.effort === eff).composite;
  assert.ok(mmTier("GPT-6.3 Astra", "max") - mmTier("Gemini 4 Neon", "xhigh") > 5);
  assert.ok(mmTier("Claude Fable 5.2", "max") - mmTier("Gemini 4 Neon", "xhigh") > 5);
});

test("100% own-tier monotonicity across presets and adversarial slider weights (0..30) in Z-Score & Min-Max", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benchmarks = api.getBenchmarks();
  const allChannels = api.getScoringChannels(benchmarks);

  // Build preset + adversarial weight profiles covering 0, 1, and 30 extremes
  const weightProfiles = Object.values(api.PRESETS).map((p) => ({ ...p.weights }));
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = 0; i < 6; i += 1) {
    const w = {};
    for (const b of benchmarks) {
      const r = rand();
      w[b.id] = r < 0.25 ? 0 : r > 0.8 ? api.MAX_WEIGHT : Math.floor(rand() * api.MAX_WEIGHT) + 1;
    }
    if (Object.values(w).every((x) => x === 0)) w.terminal_bench_41 = 30;
    weightProfiles.push(w);
  }
  // Adversarial: max weight on zhizhi (split 60/40) and zeros on several other benchmarks
  weightProfiles.push({
    terminal_bench_41: 0,
    frontiercode_2_0: 30,
    swesweep: 30,
    modeldial_coding: 0,
    hle_diamond: 0,
    terminal_bench_science_01: 30,
    zhizhi: 30,
    octathlon: 0,
    agent_arena: 0,
    arenaofbias_curated: 30,
  });

  for (const method of ["zscore", "minmax"]) {
    for (let pIdx = 0; pIdx < weightProfiles.length; pIdx += 1) {
      const wObj = weightProfiles[pIdx];
      api.applyDefaultState();
      state.method = method;
      for (const b of benchmarks) state.weights[b.id] = wObj[b.id];

      const active = api.getActiveBenchmarks(api.getEnabledBenchmarks());
      const activeChannels = api.getScoringChannels(active);
      const totalW = active.reduce((s, b) => s + (Number(state.weights[b.id]) || 0), 0);
      const rows = api.computeRows(registry, stats);
      const impModel = api.getImputationModel(registry, stats, allChannels);

      for (const r of rows) {
        for (const t of r.qualifyingTiers) {
          // Verify bit-for-bit parity between computeRows and compositeFromScores
          const direct = api.compositeFromScores(
            t.scoresByBench,
            active,
            stats,
            totalW,
            activeChannels,
            r.key,
            t.effort,
            impModel
          );
          assert.equal(direct.composite, t.composite, `parity composite mismatch on ${r.displayName} (${t.effort})`);
          assert.equal(direct.coverage, t.coverage, `parity coverage mismatch on ${r.displayName} (${t.effort})`);

          const baseScore = t.composite;
          for (const ch of allChannels) {
            if (t.scoresByBench[ch.id] === undefined) continue;
            const raised = { ...t.scoresByBench, [ch.id]: t.scoresByBench[ch.id] + 1.0 };
            const after = api.compositeFromScores(
              raised,
              active,
              stats,
              totalW,
              activeChannels,
              r.key,
              t.effort,
              impModel
            ).composite;
            assert.ok(
              after >= baseScore - 1e-12,
              `[${method}/profile#${pIdx}] Own-tier monotonicity violated on ${r.displayName} (${t.effort}) for ${ch.id}: ${baseScore} -> ${after}`
            );
          }
        }
      }
    }
  }
});

test("Checkbox toggle recomputes and caches imputation model by enabled-channel set", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  api.applyDefaultState();
  const allChannels = api.getScoringChannels(api.getEnabledBenchmarks());
  const modelAll1 = api.getImputationModel(registry, stats, allChannels);
  const rowsAll1 = api.sortRows(api.computeRows(registry, stats), stats);

  // Uncheck a benchmark (arenaofbias_curated) => fresh imputation cache entry & changed coverage
  state.enabled.arenaofbias_curated = false;
  const subChannels = api.getScoringChannels(api.getEnabledBenchmarks());
  assert.equal(subChannels.length, 10);
  const modelSub = api.getImputationModel(registry, stats, subChannels);
  assert.notEqual(modelSub, modelAll1);
  assert.notEqual(modelSub.key, modelAll1.key);
  assert.notEqual(modelSub.nPairs, modelAll1.nPairs);

  const rowsSub = api.sortRows(api.computeRows(registry, stats), stats);
  const neonSub = rowsSub.find((r) => r.displayName === "Gemini 4 Neon");
  assert.equal(neonSub.coverage, 8.6);

  // Also uncheck zhizhi (removes 2 subchannels cleanly)
  state.enabled.zhizhi = false;
  const noZzChannels = api.getScoringChannels(api.getEnabledBenchmarks());
  assert.equal(noZzChannels.length, 8);
  const modelNoZz = api.getImputationModel(registry, stats, noZzChannels);
  assert.notEqual(modelNoZz, modelSub);
  const rowsNoZz = api.computeRows(registry, stats);
  assert.ok(rowsNoZz.length > 0);

  // Re-check both => exact cached model object reused and identical scores restored
  state.enabled.arenaofbias_curated = true;
  state.enabled.zhizhi = true;
  const modelAll2 = api.getImputationModel(registry, stats, api.getScoringChannels(api.getEnabledBenchmarks()));
  assert.equal(modelAll2, modelAll1);
  const rowsAll2 = api.sortRows(api.computeRows(registry, stats), stats);
  assert.equal(rowsAll2[0].displayName, rowsAll1[0].displayName);
  assert.equal(rowsAll2[0].composite, rowsAll1[0].composite);
});

test("resetToDefaults restores default state in place with zero page reload", () => {
  const { api, getReloadCalls, getReplaceStateCalls, storage } = createAppHarness();
  loadLiveFixture(api);
  const state = api.getState();
  const uiFilter = api.getUiFilter();

  storage.set("benchmix_state_v3", JSON.stringify({ penaltyEnabled: false, method: "minmax" }));
  state.weights.terminal_bench_41 = 30;
  state.enabled.zhizhi = false;
  state.method = "minmax";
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
  assert.equal(state.minCoverage, api.DEFAULT_MIN_COVERAGE);
  assert.equal(state.preset, "balanced");
  assert.equal(state.weights.terminal_bench_41, 12);
  assert.equal(state.enabled.zhizhi, true);
  assert.equal(uiFilter.query, "");
  assert.equal(uiFilter.vendor, "all");
  assert.equal(uiFilter.heatmap, false);
});

test("Edge cases: single-benchmark weight, zero weights, extreme scores, constant/empty datasets", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benchmarks = api.getBenchmarks();

  // 1. Single active benchmark (9 at 0, 1 at 15)
  api.applyDefaultState();
  for (const b of benchmarks) state.weights[b.id] = 0;
  state.weights.terminal_bench_41 = 15;
  state.minCoverage = 5;
  const singleRows = api.computeRows(registry, stats);
  assert.ok(singleRows.length > 0);
  for (const r of singleRows) {
    assert.equal(r.coverage, 1);
    assert.ok(Number.isFinite(r.composite) && r.composite >= 0 && r.composite <= 100);
  }

  // 2. All weights zero => empty rows
  for (const b of benchmarks) state.weights[b.id] = 0;
  assert.deepEqual(api.computeRows(registry, stats), []);

  // 3. Extreme raw scores & non-finite inputs
  api.applyDefaultState();
  const active = api.getActiveBenchmarks(api.getEnabledBenchmarks());
  const totalW = active.reduce((s, b) => s + state.weights[b.id], 0);
  const extremeLow = api.compositeFromScores(
    {
      terminal_bench_41: -1e6,
      hle_diamond: -500,
      zhizhi_agentic: 0,
      zhizhi_logic: 0,
      octathlon: 0,
      agent_arena: 0,
    },
    active,
    stats,
    totalW
  );
  assert.ok(Number.isFinite(extremeLow.composite) && extremeLow.composite >= 0 && extremeLow.composite <= 100);
  const extremeHigh = api.compositeFromScores(
    {
      terminal_bench_41: 1e6,
      hle_diamond: 1e5,
      zhizhi_agentic: 999,
      zhizhi_logic: 999,
      octathlon: 999,
      agent_arena: 99999,
    },
    active,
    stats,
    totalW
  );
  assert.ok(Number.isFinite(extremeHigh.composite) && extremeHigh.composite >= 0 && extremeHigh.composite <= 100);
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
  const sRows = api.sortRows(api.computeRows(sReg, sStats), sStats);
  assert.equal(sRows.length, 2);
  assert.equal(sRows[0].displayName, "M2");
  assert.ok(sRows[0].composite > sRows[1].composite);
});

test("Performance: memoized calibration is fast and cached slider drags stay < 0.05 ms", () => {
  const { api } = createAppHarness();
  const { registry } = loadLiveFixture(api);

  const t0 = performance.now();
  const calStats = api.computeStatsByBenchmark(registry);
  const calMs = performance.now() - t0;
  assert.ok(calStats && calMs < 100, `Calibration took ${calMs.toFixed(2)} ms (expected < 100 ms)`);

  // Warm cache & JIT
  for (let i = 0; i < 50; i += 1) {
    api.getState().weights.terminal_bench_41 = (i % 30) + 1;
    api.computeRows(registry, calStats);
  }
  const iterations = 500;
  const t1 = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    api.getState().weights.terminal_bench_41 = (i % 30) + 1;
    api.computeRows(registry, calStats);
  }
  const avgMs = (performance.now() - t1) / iterations;
  assert.ok(
    avgMs < 0.05,
    `Average cached slider recomputation took ${avgMs.toFixed(4)} ms (budget < 0.05 ms)`
  );
});
