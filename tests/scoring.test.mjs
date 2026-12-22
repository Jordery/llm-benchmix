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
  const theadEl = mockElement();
  const tbodyEl = mockElement();
  const mockDocument = {
    body: mockElement(),
    createElement() {
      return mockElement();
    },
    getElementById(id) {
      if (id === "bench-tooltip") return tooltipEl;
      if (id === "thead-row") return theadEl;
      if (id === "tbody") return tbodyEl;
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
    "module",
    `${appSource}
    return {
      loadFixture(benchmarks, data, aliases, snapshot) {
        BENCHMARKS = benchmarks;
        DATA = data;
        MODEL_ALIASES = aliases || {};
        applyDefaultState();
        REGISTRY = buildUnifiedTable();
        STATS = snapshot ? validateCalibration(snapshot) : computeStatsByBenchmark(REGISTRY);
        EFFORT_POTENTIAL = snapshot
          ? (snapshot.effortPotential || Object.freeze({}))
          : calibrateEffortPotential(REGISTRY, STATS, BENCHMARKS);
        calibrationVersion = snapshot?.version;
        IMPUTATION_CACHE = { registry: null, stats: null, effortPotential: null, byKey: new Map() };
        return { registry: REGISTRY, stats: STATS, effortPotential: EFFORT_POTENTIAL };
      },
      getBenchmarks: () => BENCHMARKS,
      getRegistry: () => REGISTRY,
      getStats: () => STATS,
      getEffortPotential: () => EFFORT_POTENTIAL,
      getState: () => state,
      getUiFilter: () => uiFilter,
      BENCH_SUBCHANNELS,
      CHANNEL_PHYSICAL_BOUNDS,
      VENDOR_COLORS,
      VENDOR_ALIASES,
      normalizeVendorGroup,
      vendorColor,
      LAYER1_PSEUDO_HUBER_DELTA,
      LAYER2_MU_PREC_SCALE,
      LAYER2_DONOR_WEIGHT,
      LAYER2_OWN_WEIGHT,
      SPLINE_KNOTS,
      SPLINE_SMOOTH,
      PRESETS,
      DEFAULT_PRESET,
      STORAGE_KEY,
      MAX_WEIGHT,
      DEFAULT_MIN_COVERAGE,
      validateMonoSpline,
      validateCalibration,
      buildCalibration: module.exports,
      calibrateEffortPotential,
      effortLift,
      clipPredictedZ,
      zToClippedRaw,
      predictedZToMM,
      applyPreset,
      applyDefaultState,
      initState,
      resetToDefaults,
      computeStatsByBenchmark,
      computeRows,
      rankQualifyingTiers,
      scoreTier,
      scoringWeights,
      sortRows,
      compositeFromScores,
      softplus,
      sigmoid,
      monoSplineBasis,
      evalMonoSpline,
      derivMonoSpline,
      invertMonoSpline,
      computeRidgeShrunkSlope,
      fitMonoSpline,
      evalChannelLink,
      invertChannelLink,
      shiftedBoxCox,
      invShiftedBoxCox,
      fitShiftedBoxCox,
      calibratedZScore,
      minmaxScore,
      invMinmaxScore,
      formatEquivalentRaw,
      getLayer2ChannelEquivalent,
      buildCellTooltipData,
      buildImputationModel,
      getImputationModel,
      computeMleFromArrays,
      computePseudoHuberMu,
      effortRank,
      getActiveBenchmarks,
      getEnabledBenchmarks,
      getScoringChannels,
      getBenchCellInfo,
      buildCompositeTooltipData,
      renderBenchCell,
      renderEffortSubRows,
      renderTable,
      showCellTooltip,
      showCompositeTooltip,
      formatCoverage,
      singleBoardMeasurements,
      parseMinCoverage,
      computeEffectiveMinCoverage,
    };`
  );

  const api = factory(mockLocation, mockHistory, mockStorage, mockDocument, mockWindow, { exports: {} });
  return {
    api,
    tooltipEl,
    theadEl,
    tbodyEl,
    location: mockLocation,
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
  const snapshot = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config/calibration.json"), "utf8"));
  return api.loadFixture(benchmarks, data, aliasesCfg.aliases || {}, snapshot);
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

test("Finalized 5 weight presets sum to 100 within 0..30, default to 综合推荐, and legacy artifacts are absent", () => {
  const { api } = createAppHarness();
  assert.equal(api.MAX_WEIGHT, 30);
  assert.equal(api.DEFAULT_PRESET, "recommended");
  assert.deepEqual(
    Object.entries(api.PRESETS).map(([id, p]) => [id, p.label]),
    [
      ["recommended", "综合推荐"],
      ["balanced", "均衡全能"],
      ["coding", "编程工作"],
      ["science", "科研推理"],
      ["equal", "等权十项"],
    ]
  );
  assert.deepEqual(api.PRESETS.recommended.weights, {
    terminal_bench_41: 10,
    frontiercode_2_0: 5,
    swesweep: 10,
    modeldial_coding: 5,
    hle_diamond: 10,
    terminal_bench_science_01: 10,
    zhizhi: 15,
    octathlon: 20,
    agent_arena: 10,
    arenaofbias_curated: 5,
  });
  assert.deepEqual(api.PRESETS.balanced.weights, {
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
  });
  assert.deepEqual(api.PRESETS.coding.weights, {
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
  });
  assert.deepEqual(api.PRESETS.science.weights, {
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
  for (const [id, preset] of Object.entries(api.PRESETS)) {
    const vals = Object.values(preset.weights);
    assert.equal(vals.length, 10, `preset ${id} must cover all 10 benchmarks`);
    assert.equal(vals.reduce((a, b) => a + b, 0), 100, `preset ${id} weights must sum to 100`);
    assert.ok(vals.every((v) => Number.isInteger(v) && v >= 0 && v <= api.MAX_WEIGHT), `preset ${id} weights in 0..30`);
  }
  const benchesCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config/benchmarks.json"), "utf8"));
  for (const b of benchesCfg) {
    assert.equal(
      b.default_weight,
      api.PRESETS.recommended.weights[b.id],
      `config/benchmarks.json default_weight for ${b.id} must match 综合推荐`
    );
  }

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
    "computeDonorResidualForTier",
    "IMPUTE_RHO",
    "resolveBenchBoundInfo",
    "cell-bound",
  ]) {
    assert.equal(appSrc.includes(forbidden), false, `assets/app.js should not contain ${forbidden}`);
    assert.equal(htmlSrc.includes(forbidden), false, `index.html should not contain ${forbidden}`);
    assert.equal(readmeSrc.includes(forbidden), false, `README.md should not contain ${forbidden}`);
  }
  assert.equal("penaltyEnabled" in api.getState(), false);
  const expectedPhrase = "M3 本档基准";
  assert.ok(appSrc.includes(expectedPhrase), "assets/app.js must include new methodology copy");
  assert.ok(htmlSrc.includes(expectedPhrase), "index.html must include new methodology copy");
  assert.ok(readmeSrc.includes(expectedPhrase), "README.md must include new methodology copy");
  assert.ok(htmlSrc.includes("assets/app.js?v=29"), "index.html must bump app.js cache query");
  assert.ok(htmlSrc.includes("assets/style.css?v=20"), "index.html must bump style.css cache query");
  assert.ok(htmlSrc.includes("经验混合权重"), "index.html must describe 75%/25% honestly as 经验混合权重");
  assert.ok(readmeSrc.includes("经验混合权重"), "README.md must describe 75%/25% honestly as 经验混合权重");
  for (const dishonest of ["已证明最优 BLUP", "零倒挂风险"]) {
    assert.equal(appSrc.includes(dishonest), false, `assets/app.js must not claim ${dishonest}`);
    assert.equal(htmlSrc.includes(dishonest), false, `index.html must not claim ${dishonest}`);
    assert.equal(readmeSrc.includes(dishonest), false, `README.md must not claim ${dishonest}`);
  }

  // Guard README.md against GitHub MathJax incompatibilities:
  // - disallowed \operatorname macro
  // - fenced ```math blocks (GitHub renders them as raw <pre lang="math"> code blocks inside lists)
  // - $$ display-math blocks (GitHub fails to emit <math-renderer> for indented $$ inside lists)
  // - bare $...$ delimiters outside $`...`$ (fragile around CJK punctuation on GitHub)
  assert.equal(readmeSrc.includes("\\operatorname"), false, "README.md must not use disallowed \\operatorname macro");
  assert.equal(/^[^\S\n]*```math\b/m.test(readmeSrc), false, "README.md must not use fenced ```math blocks");
  assert.equal(readmeSrc.includes("$$"), false, "README.md must not use $$ blocks inside lists");
  const readmeWithoutBacktickMath = readmeSrc.replace(/\$`[^`\n]+`\$/g, "");
  assert.equal(readmeWithoutBacktickMath.includes("$"), false, "README.md math must exclusively use balanced $`...`$ delimiters");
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

test("Calibration produces valid finite stats, physicalBounds, and frozen effortPotential on all 11 channels", () => {
  const { api } = createAppHarness();
  const { stats, effortPotential } = loadLiveFixture(api);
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

  const expectedBounded = new Set([
    "terminal_bench_41",
    "frontiercode_2_0",
    "swesweep",
    "modeldial_coding",
    "hle_diamond",
    "terminal_bench_science_01",
    "zhizhi_logic",
    "octathlon",
  ]);
  const expectedUnbounded = new Set([
    "zhizhi_agentic",
    "agent_arena",
    "arenaofbias_curated",
  ]);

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
    if (expectedBounded.has(ch.id)) {
      assert.deepEqual(s.physicalBounds, [0, 100], `${ch.id} must have strict [0, 100] physicalBounds`);
      assert.ok(Object.isFrozen(s.physicalBounds), `${ch.id} physicalBounds must be frozen`);
    } else {
      assert.ok(expectedUnbounded.has(ch.id), `unexpected channel ${ch.id}`);
      assert.equal(s.physicalBounds, null, `${ch.id} must be unbounded (null physicalBounds)`);
    }
  }
  assert.ok(stats.terminal_bench_science_01.bcLam < 0.5);
  assert.ok(stats.hle_diamond.bcLam < 0.5);
  assert.ok(stats.swesweep.bcLam < 0.5);
  assert.ok(stats.zhizhi_agentic.tauLOO < stats.zhizhi_logic.tauLOO);
  assert.ok(Object.isFrozen(stats) && Object.isFrozen(stats.zhizhi_agentic));

  // Verify frozen global effortPotential table (reliable tiers only, anchored at max = 0)
  assert.ok(Object.isFrozen(effortPotential));
  assert.deepEqual(Object.keys(effortPotential), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(effortPotential.max, 0);
  assert.ok(
    effortPotential.low < effortPotential.medium &&
      effortPotential.medium < effortPotential.high &&
      effortPotential.high < effortPotential.xhigh &&
      effortPotential.xhigh < effortPotential.max,
    "reliable effortPotential must be strictly increasing from low to max"
  );
  assert.equal("none" in effortPotential, false);
  assert.equal("minimal" in effortPotential, false);

  assert.throws(() => api.validateCalibration({ version: 0, channels: stats }), /版本/);
  for (const bad of [
    null,
    { ...stats.hle_diamond, tauLOO: 0 },
    { ...stats.hle_diamond, factorA: -1 },
    { ...stats.hle_diamond, physicalBounds: [100, 0] },
    { ...stats.hle_diamond, physicalBounds: [0] },
  ]) {
    assert.throws(() => api.validateCalibration({
      version: 2, channels: { ...stats, hle_diamond: bad },
    }), /hle_diamond/);
  }
  assert.throws(
    () => api.validateCalibration({ version: 2, channels: stats, effortPotential: { none: -1, max: 0 } }),
    /none/
  );
  assert.throws(
    () => api.validateCalibration({ version: 2, channels: stats, effortPotential: { minimal: -1, max: 0 } }),
    /minimal/
  );
  assert.throws(
    () => api.validateCalibration({ version: 2, channels: stats, effortPotential: { max: 0.1 } }),
    /max/
  );
});

test("A new live observation does not move the frozen calibration", () => {
  const { api } = createAppHarness();
  const ids = ["a", "b", "c", "d", "e"];
  const benches = ids.map(id => ({ id, default_weight: 10 }));
  const snapshot = { version: 1, channels: makeSyntheticLinearStats(ids) };
  function score(extra, method) {
    const models = [{ model: "A", score: 15 }, ...extra];
    const data = Object.fromEntries(ids.map(id => [id, { models }]));
    const { registry, stats } = api.loadFixture(benches, data, {}, snapshot);
    api.getState().method = method;
    return api.computeRows(registry, stats)[0].composite;
  }
  for (const method of ["zscore", "minmax"]) {
    assert.equal(score([], method), score([{ model: "B", score: 1000 }], method));
    assert.equal(score([], method), method === "zscore" ? 72.5 : 15);
  }
});

test("M3 Pseudo-Huber precision-weighted redistribution equivalence (zero shrinkage bias, no cross-tier donors)", () => {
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
  const delta = api.LAYER1_PSEUDO_HUBER_DELTA;
  const effPrec1 = prec[1] / Math.sqrt(1 + ((t.z[1] - t.mle) / delta) ** 2);
  const effPrec2 = prec[2] / Math.sqrt(1 + ((t.z[2] - t.mle) / delta) ** 2);
  const pObsEff = effPrec1 + effPrec2;
  const wTotal = 50;
  const wMiss = wById.c0 + wById.c3;

  // Formula 1: M3 redistributed weights onto observed channels using Pseudo-Huber effective precision
  const eff1 = wById.c1 + wMiss * (effPrec1 / pObsEff);
  const eff2 = wById.c2 + wMiss * (effPrec2 / pObsEff);
  assert.ok(Math.abs(eff1 + eff2 - wTotal) < 1e-12);
  const meanRedist = (eff1 * t.z[1] + eff2 * t.z[2]) / wTotal;

  // Formula 2: virtualZ using unshrunk Pseudo-Huber μ
  let meanVirtual = 0;
  for (let i = 0; i < chIds.length; i += 1) {
    meanVirtual += (wById[chIds[i]] * t.virtualZ[i]) / wTotal;
  }
  assert.ok(Math.abs(meanRedist - meanVirtual) < 1e-12, `M3 equivalence violated: ${meanRedist} vs ${meanVirtual}`);
  assert.ok(t.mle > 2.0 && t.mle < 2.2, `Expected unshrunk Pseudo-Huber μ weighted toward higher-precision c1, got ${t.mle}`);
  // Observed-only linear precision mean remains preserved on obsMle for tie-breaking
  assert.ok(Math.abs(t.obsMle - (prec[1] * 2.2 + prec[2] * 1.4) / (prec[1] + prec[2])) < 1e-12);
});

test("Only measured neighbors within two steps with two shared parent benchmarks contribute (MonoBlendPos_0.75 + L2-informed μ)", () => {
  const { api } = createAppHarness();
  const ch = makeChannels(["x", "a", "b", "c", "d"]);
  const stats = makeSyntheticLinearStats(ch.map(c => c.id));
  stats.x.bcLam = 0; // nonlinear inverse: averaging before mapping vs mapping before blending differs
  const ep = { low: -0.8, medium: -0.45, high: -0.25, xhigh: -0.1, max: 0 };
  const specs = {
    max: { a: 10, b: 10 },
    xhigh: { x: 40, a: 10, b: 20 },
    high: { x: 20, a: 20, b: 30, c: 10 },
    medium: { x: 100, a: 10, b: 10 }, // too far (d = 3)
    __unlabeled__: { x: 100, a: 10, b: 10 },
  };
  function target(tiers, channels = ch, effortPotential = ep) {
    const registry = makeSyntheticRegistry([{ key: "m", tiers }]);
    return api.buildImputationModel(registry, stats, channels, effortPotential).tierMap.get("m\0max");
  }
  const t = target(specs);
  assert.deepEqual(t.donors[0].map(d => d.effort), ["xhigh", "high"]);
  const q1 = Math.exp(-0.5) / (0.25 + 1 / 8);
  const q2 = Math.exp(-1) / (0.25 + 1 / 12);
  const lift1 = 0 - (-0.1); // max - xhigh = +0.1
  const lift2 = 0 - (-0.25); // max - high = +0.25
  const A_j = (q1 * (Math.log(5) + lift1) + q2 * (Math.log(3) + lift2)) / (q1 + q2);
  // Eligible Layer-2 lifted donors on missing channels x (A_j from xhigh+high) and c (1 + lift2 from high)
  // enter Pseudo-Huber μ at discounted precision 0.5 / τ_j²
  const A_c = 1 + lift2;
  const expectedMu = api.computePseudoHuberMu(
    new Uint8Array([0, 1, 1, 0, 0]),
    new Float64Array([0, 1, 1, 0, 0]),
    [4, 4, 4, 4, 4],
    -1,
    new Float64Array([A_j, 0, 0, A_c, 0]),
    new Float64Array([4 * api.LAYER2_MU_PREC_SCALE, 0, 0, 4 * api.LAYER2_MU_PREC_SCALE, 0])
  ).theta;
  assert.ok(expectedMu > 1 && expectedMu < A_j);
  assert.ok(Math.abs(t.mle - expectedMu) < 1e-12);
  assert.equal(t.obsOnlyMu, 1);
  const expectedZ = 0.75 * A_j + 0.25 * expectedMu;
  // Scale-consistent Min-Max: convert A_j and mu individually through forward link + inverse Box-Cox to raw -> Min-Max BEFORE 75/25 blend
  const expectedMM =
    0.75 * Math.min(100, Math.max(0, 10 * Math.expm1(A_j))) +
    0.25 * Math.min(100, Math.max(0, 10 * Math.expm1(expectedMu)));
  assert.ok(Math.abs(t.virtualZ[0] - expectedZ) < 1e-12);
  assert.ok(Math.abs(t.virtualMM[0] - expectedMM) < 1e-12);
  assert.equal(t.virtualZ[1], 1);
  assert.equal(t.virtualZ[4], t.mle);
  assert.equal(t.coverage, 2);
  assert.equal(t.scoresByBench.x, undefined);

  // Downward direction (target = high, donor = max): non-negative lift L_+(max -> high) = max(0, -0.25 - 0) = 0
  const downSpecs = {
    high: { a: 10, b: 10 },
    max: { x: 40, a: 20, b: 20 },
  };
  const downReg = makeSyntheticRegistry([{ key: "m", tiers: downSpecs }]);
  const tDown = api.buildImputationModel(downReg, stats, ch, ep).tierMap.get("m\0high");
  assert.equal(tDown.donors[0].length, 1);
  assert.equal(tDown.donors[0][0].lift, 0, "higher donor -> lower target must have non-negative lift = 0");
  const expectedDownMu = api.computePseudoHuberMu(
    new Uint8Array([0, 1, 1, 0, 0]),
    new Float64Array([0, 1, 1, 0, 0]),
    [4, 4, 4, 4, 4],
    -1,
    new Float64Array([Math.log(5), 0, 0, 0, 0]),
    new Float64Array([4 * api.LAYER2_MU_PREC_SCALE, 0, 0, 0, 0])
  ).theta;
  assert.ok(Math.abs(tDown.virtualZ[0] - (0.75 * Math.log(5) + 0.25 * expectedDownMu)) < 1e-12);
  assert.ok(Math.abs(tDown.virtualMM[0] - (0.75 * 40 + 0.25 * 10 * Math.expm1(expectedDownMu))) < 1e-12);

  const oneParent = ch.map(c => ["a", "b"].includes(c.id) ? { ...c, parentId: "ab" } : c);
  const sibling = ch.map(c => c.id === "a" ? { ...c, parentId: "x" } : c);
  for (const channels of [oneParent, sibling]) {
    const tBlocked = target(specs, channels);
    assert.equal(tBlocked.donors[0].length, 0);
    assert.equal(tBlocked.virtualZ[0], tBlocked.mle);
    assert.equal(tBlocked.obsOnlyMu, 1);
  }
  assert.equal(target(specs, oneParent).mle, 1);
  const sparse = { max: specs.max, xhigh: { x: 40, a: 10, c: 20 } };
  assert.equal(target(sparse).donors[0].length, 0);
});

test("Missing child measurements never inherit an aggregate as two real results", () => {
  const { api } = createAppHarness();
  const benchmarks = [{ id: "zhizhi", default_weight: 10 }];
  const { registry, stats } = api.loadFixture(benchmarks, {
    zhizhi: { models: [{ model: "Missing routes", score: 88 }] },
  });
  assert.deepEqual(api.computeRows(registry, stats), []);
  assert.equal(api.getBenchCellInfo({ zhizhi: 88 }, {}, "zhizhi"), null);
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
  assert.ok(Math.abs(neonCell.raw - 92.07) < 0.05);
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
  assert.ok(Math.abs(opusCell.raw - 97.88) < 0.05);
  assert.equal(opusCell.observed, 7);
  assert.equal(opusCell.totalTasks, 9);

  const mm = byName.get("MiniMax M4");
  assert.ok(mm);
  const mmCell = api.getBenchCellInfo(mm.scoresByBench, mm.tierMeta, "zhizhi", stats);
  assert.equal(mmCell.tag, "");
  assert.ok(Math.abs(mmCell.raw - 60.68) < 0.05);
  assert.ok(mmCell.subValues.agentic > 70 && mmCell.subValues.logic > 44);

  const kimi = byName.get("Kimi K3.1 Pro");
  assert.ok(kimi);
  assert.equal(kimi.coverage, 10);
  assert.equal(api.formatCoverage(kimi.coverage), "10");

  // Sorting by zhizhi column must use calibrated Z while keeping primary-tier observed cells verbatim:
  // Claude Opus 5.5 (max, 97.88A) leads, Gemini 4 Neon (xhigh, 92.07A) is #2,
  // GPT-6 Astra selects max as primary and preserves max's own 90.61A (never overwritten by xhigh's 79.54R),
  // and Gemini 4 Carbon (61.7R) ranks above MiniMax M4 (60.7).
  state.sortKey = "zhizhi";
  state.sortDir = "desc";
  const sortedByZhizhi = api.sortRows(rows, stats);
  const idxOpus = sortedByZhizhi.findIndex((r) => r.displayName === "Claude Opus 5.5");
  const idxNeon = sortedByZhizhi.findIndex((r) => r.displayName === "Gemini 4 Neon");
  const idxAstra6 = sortedByZhizhi.findIndex((r) => r.displayName === "GPT-6 Astra");
  const idxCarbon = sortedByZhizhi.findIndex((r) => r.displayName === "Gemini 4 Carbon");
  const idxMM = sortedByZhizhi.findIndex((r) => r.displayName === "MiniMax M4");
  assert.equal(idxOpus, 0, "Claude Opus 5.5 (max, 97.9A) should lead zhizhi calibrated-Z sort");
  assert.equal(idxNeon, 1, "Gemini 4 Neon (xhigh, 92.1A) should be #2 in zhizhi calibrated-Z sort");
  assert.equal(idxAstra6, 2, "GPT-6 Astra (max, 90.6A) should be #3 with verbatim primary-tier observed cell");
  const astra6Cell = api.getBenchCellInfo(
    sortedByZhizhi[idxAstra6].scoresByBench,
    sortedByZhizhi[idxAstra6].tierMeta,
    "zhizhi",
    stats
  );
  assert.equal(sortedByZhizhi[idxAstra6].winningEffort, "max");
  assert.equal(astra6Cell.tag, "A");
  assert.ok(Math.abs(astra6Cell.raw - 90.61) < 0.05);
  assert.ok(idxCarbon >= 0 && idxMM >= 0 && idxCarbon < idxMM, "Gemini 4 Carbon (61.7R) must sort above MiniMax M4 (61.0)");
});

test("Main row matches selected primary tier identically and non-primary tiers carry no composite across all 5 presets", () => {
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
        assert.equal(top.isPrimary, true);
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
            assert.equal(row.qualifyingTiers[i].isPrimary, false);
            assert.equal(row.qualifyingTiers[i].composite, null);
            assert.ok(
              row.qualifyingTiers[i - 1].selectionScore >= row.qualifyingTiers[i].selectionScore - 1e-12
            );
          }
        }
      }
    }
  }
});

const screenshotWeights = {
  terminal_bench_41: 10, frontiercode_2_0: 10, swesweep: 10, modeldial_coding: 5,
  hle_diamond: 10, terminal_bench_science_01: 10, zhizhi: 15, octathlon: 15,
  agent_arena: 10, arenaofbias_curated: 5,
};

test("7-0 dominance check on live data under user screenshot weights", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const channels = api.getScoringChannels(api.getBenchmarks());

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
  Object.assign(state.weights, screenshotWeights);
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
  // Opus 5.5 vs Neon isn't a 7-0 case; both remain tightly matched (< 0.5 pt apart) on v3.
  assert.ok(Math.abs(zOpus - zNeon) < 0.5, `Neon ${zNeon}, Opus ${zOpus}`);

  // Min-Max mode also keeps both 7-0 models decisively ahead
  state.method = "minmax";
  const mmRows = api.sortRows(api.computeRows(registry, stats), stats);
  const mmTier = (name, eff) =>
    mmRows.find((r) => r.displayName === name).qualifyingTiers.find((x) => x.effort === eff).composite;
  assert.ok(mmTier("GPT-6.3 Astra", "max") - mmTier("Gemini 4 Neon", "xhigh") > 5);
  assert.ok(mmTier("Claude Fable 5.2", "max") - mmTier("Gemini 4 Neon", "xhigh") > 5);
});

test("Sol: shared-benchmark selects max as primary, neighboring scores affect only missing channels and are explained", () => {
  const { api, tooltipEl } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  Object.assign(api.getState().weights, screenshotWeights);
  const row = api.computeRows(registry, stats).find(r => r.displayName === "GPT-6.2 Sol");
  const [max, xhigh] = row.qualifyingTiers;
  assert.equal(row.winningEffort, "max");
  assert.equal(max.effort, "max");
  assert.equal(xhigh.effort, "xhigh");
  assert.equal(max.coverage, 7);
  assert.equal(xhigh.coverage, 6.4);
  assert.equal(xhigh.composite, null);
  assert.ok(Math.abs(row.composite - 75.45378) < 1e-4, `Got Sol composite ${row.composite}`);

  // Raising a channel max already measured on xhigh cannot change max's composite.
  const changedShared = structuredClone(registry);
  changedShared.get(row.key).tiers.get("xhigh").modeldial_coding += 1;
  const afterShared = api.computeRows(changedShared, stats).find(r => r.key === row.key);
  assert.equal(afterShared.winningEffort, "max");
  assert.equal(afterShared.composite, row.composite);

  // Raising a channel max missed (octathlon) on eligible neighbor xhigh increases max's composite.
  const changedMissing = structuredClone(registry);
  changedMissing.get(row.key).tiers.get("xhigh").octathlon += 1;
  const afterMissing = api.computeRows(changedMissing, stats).find(r => r.key === row.key);
  assert.equal(afterMissing.winningEffort, "max");
  assert.ok(afterMissing.composite > row.composite);

  // Primary tier missing cell (octathlon) shows clean "—" with honest 75%/25% neighbor tooltip.
  const oct = api.getBenchmarks().find(b => b.id === "octathlon");
  const primaryTips = [];
  const primaryHtml = api.renderBenchCell(oct, 7, null, {}, {}, true, primaryTips, max, row.displayName, max.effort);
  assert.match(primaryHtml, />—<\/td>/);
  assert.doesNotMatch(primaryHtml, /data-heat|is-best|74\.3|&[lg]t;/);
  api.showCellTooltip(tooltipEl, primaryTips[0]);
  assert.match(tooltipEl.innerHTML, /未测 · 不计覆盖/);
  assert.match(tooltipEl.innerHTML, /经验混合权重/);
  assert.match(tooltipEl.innerHTML, /xhigh 实测 74\.3/);
  assert.match(tooltipEl.innerHTML, /75\.0%/);
  assert.match(tooltipEl.innerHTML, /非负档位提升 \+0\.11σ/);

  // Non-primary subrow missing cell (TB 4.1 on xhigh) explains it is raw-only without a composite score.
  const tb = api.getBenchmarks().find(b => b.id === "terminal_bench_41");
  const subTips = [];
  const subHtml = api.renderBenchCell(tb, 0, null, {}, {}, false, subTips, xhigh, row.displayName, xhigh.effort);
  assert.match(subHtml, />—<\/td>/);
  api.showCellTooltip(tooltipEl, subTips[0]);
  assert.match(tooltipEl.innerHTML, /未测 · 不计覆盖/);
  assert.match(tooltipEl.innerHTML, /不单独计综合分/);

  for (const method of ["zscore", "minmax"]) {
    api.getState().method = method;
    const solRow = api.computeRows(registry, stats).find(r => r.key === row.key);
    const tier = solRow.qualifyingTiers[0];
    assert.equal(tier.effort, "max");
    const account = api.buildCompositeTooltipData(tier);
    assert.ok(Math.abs(account.measured - 0.60) < 1e-12);
    // Donor-backed missing channels on Sol: octathlon (15%) + zhizhi_logic (6%) => 0.75 * 21% = 15.75%
    assert.ok(Math.abs(account.neighbor - 0.1575) < 1e-12);
    assert.ok(Math.abs(account.own - 0.2425) < 1e-12);
    assert.ok(Math.abs(account.baseline + account.delta - tier.unbounded) < 1e-10);
    api.showCompositeTooltip(tooltipEl, { tier, modelName: row.displayName });
    assert.match(tooltipEl.innerHTML, /邻档 15\.7%/);
    assert.match(tooltipEl.innerHTML, /共测正权通道/);
  }
});

test("Shared-benchmark primary tier selection on live data (eliminates Simpson's paradox, respects inversions, adapts with weights)", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  const winnerFor = (presetOrWeights, method, modelName) => {
    api.applyDefaultState();
    if (typeof presetOrWeights === "string") api.applyPreset(presetOrWeights);
    else Object.assign(state.weights, presetOrWeights);
    state.method = method;
    const row = api.computeRows(registry, stats).find((r) => r.displayName === modelName);
    assert.ok(row, `missing row for ${modelName}`);
    return row;
  };

  // Simpson's paradox fixes: GPT-6.2 Sol and GPT-6 Astra both pick max across all presets & modes.
  for (const method of ["zscore", "minmax"]) {
    for (const profile of [...Object.keys(api.PRESETS), screenshotWeights]) {
      const sol = winnerFor(profile, method, "GPT-6.2 Sol");
      assert.equal(sol.winningEffort, "max", `GPT-6.2 Sol should pick max (${method})`);
      assert.equal(sol.selectionMode, "intersection");

      const astra6 = winnerFor(profile, method, "GPT-6 Astra");
      assert.equal(astra6.winningEffort, "max", `GPT-6 Astra should pick max (${method})`);
      assert.equal(astra6.selectionMode, "intersection");
    }
  }

  // Genuine effort inversions respected (never hardcoding max):
  // GPT-6.2 Astra -> xhigh under coding/equal in both modes, recommended/balanced in zscore;
  // under recommended in minmax (octathlon 20 / frontiercode 5) and science in both modes it adapts to max.
  for (const method of ["zscore", "minmax"]) {
    for (const profile of ["coding", "equal"]) {
      assert.equal(
        winnerFor(profile, method, "GPT-6.2 Astra").winningEffort,
        "xhigh",
        `GPT-6.2 Astra should respect genuine xhigh > max inversion (${method}/${profile})`
      );
    }
    assert.equal(winnerFor("science", method, "GPT-6.2 Astra").winningEffort, "max");
  }
  assert.equal(winnerFor("recommended", "zscore", "GPT-6.2 Astra").winningEffort, "xhigh");
  assert.equal(winnerFor("recommended", "minmax", "GPT-6.2 Astra").winningEffort, "max");
  assert.equal(winnerFor("balanced", "zscore", "GPT-6.2 Astra").winningEffort, "xhigh");

  // Claude Fable 5.1 -> xhigh under recommended/balanced/coding/equal in both modes; adapts to max under science.
  for (const method of ["zscore", "minmax"]) {
    for (const profile of ["recommended", "balanced", "coding", "equal"]) {
      assert.equal(
        winnerFor(profile, method, "Claude Fable 5.1").winningEffort,
        "xhigh",
        `Claude Fable 5.1 should respect genuine xhigh > max inversion (${method}/${profile})`
      );
    }
    assert.equal(winnerFor("science", method, "Claude Fable 5.1").winningEffort, "max");
  }

  // Grok 4.7 adapts primary tier dynamically with active weights in both Z-Score and Min-Max.
  for (const method of ["zscore", "minmax"]) {
    assert.equal(winnerFor("recommended", method, "Grok 4.7").winningEffort, method === "minmax" ? "high" : "xhigh");
    assert.equal(winnerFor("balanced", method, "Grok 4.7").winningEffort, "xhigh");
    assert.equal(winnerFor("science", method, "Grok 4.7").winningEffort, "xhigh");
    assert.equal(winnerFor("coding", method, "Grok 4.7").winningEffort, "high");
    assert.equal(winnerFor("equal", method, "Grok 4.7").winningEffort, "high");

    // Zeroing modeldial_coding on equal preset excludes it from primary selection identically to disabling it.
    api.applyDefaultState();
    api.applyPreset("equal");
    state.method = method;
    assert.equal(api.computeRows(registry, stats).find((r) => r.displayName === "Grok 4.7").winningEffort, "high");
    state.weights.modeldial_coding = 0;
    const grokZero = api.computeRows(registry, stats).find((r) => r.displayName === "Grok 4.7");
    assert.equal(grokZero.winningEffort, "xhigh");
    state.weights.modeldial_coding = 10;
    state.enabled.modeldial_coding = false;
    const grokDisabled = api.computeRows(registry, stats).find((r) => r.displayName === "Grok 4.7");
    assert.equal(grokDisabled.winningEffort, "xhigh");
    assert.equal(grokZero.composite, grokDisabled.composite);
  }
});

test("Pairwise fallback when full intersection is empty, plus exact tie-breaking order", () => {
  const { api } = createAppHarness();
  const benchIds = ["b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7"];
  const benches = benchIds.map((id) => ({ id, name: id, default_weight: 10 }));
  const snapshot = { version: 1, channels: makeSyntheticLinearStats(benchIds) };

  // 1. 3-tier model with empty full intersection, all pairs overlapping:
  //    max observes {b3,b4,b5,b6,b7} (misses b0,b1,b2)
  //    xhigh observes {b0,b1,b2,b6,b7} (misses b3,b4,b5)
  //    high observes {b0,b1,b2,b3,b4,b5} (misses b6,b7)
  //    Full intersection = {} -> triggers pairwise fallback.
  //    Pairs: (max,xhigh) share {b6,b7}, (max,high) share {b3,b4,b5}, (xhigh,high) share {b0,b1,b2}.
  const makePairwiseData = (tierScores) => {
    const data = Object.fromEntries(benchIds.map((id) => [id, { status: "ok", models: [] }]));
    for (const [effort, scores] of Object.entries(tierScores)) {
      for (const [id, score] of Object.entries(scores)) {
        data[id].models.push({ model: `ModelA (${effort})`, vendor: "Test", score });
      }
    }
    return data;
  };

  // Design so xhigh genuinely wins pairwise net advantage over both max and high (testing non-hardcoded max).
  // (xhigh vs max on b6,b7): xhigh=30, max=20 => +10 (MM) / +1.0 (Z)
  // (xhigh vs high on b0,b1,b2): xhigh=25, high=15 => +10 (MM) / +1.0 (Z)
  // (max vs high on b3,b4,b5): max=22, high=20 => +2 (MM) / +0.2 (Z)
  // Net advantages (Z): xhigh = +2.0, max = -1.0 + 0.2 = -0.8, high = -1.0 - 0.2 = -1.2 => xhigh > max > high.
  const pairwiseData = makePairwiseData({
    max: { b3: 22, b4: 22, b5: 22, b6: 20, b7: 20 },
    xhigh: { b0: 25, b1: 25, b2: 25, b6: 30, b7: 30 },
    high: { b0: 15, b1: 15, b2: 15, b3: 20, b4: 20, b5: 20 },
  });
  for (const method of ["zscore", "minmax"]) {
    const { registry, stats } = api.loadFixture(benches, pairwiseData, {}, snapshot);
    api.getState().method = method;
    const [row] = api.computeRows(registry, stats);
    assert.equal(row.selectionMode, "pairwise");
    assert.equal(row.sharedChannelCount, 3);
    assert.equal(row.winningEffort, "xhigh");
    assert.deepEqual(
      row.qualifyingTiers.map((t) => t.effort),
      ["xhigh", "max", "high"]
    );
    const expectedXhighAdv = method === "minmax" ? 20 : 2.0;
    const expectedMaxAdv = method === "minmax" ? -8 : -0.8;
    const expectedHighAdv = method === "minmax" ? -12 : -1.2;
    assert.ok(Math.abs(row.qualifyingTiers[0].selectionScore - expectedXhighAdv) < 1e-10);
    assert.ok(Math.abs(row.qualifyingTiers[1].selectionScore - expectedMaxAdv) < 1e-10);
    assert.ok(Math.abs(row.qualifyingTiers[2].selectionScore - expectedHighAdv) < 1e-10);
    // Sum of net pairwise advantages is identically 0.
    const sumAdv = row.qualifyingTiers.reduce((s, t) => s + t.selectionScore, 0);
    assert.ok(Math.abs(sumAdv) < 1e-12);
  }

  // 2. Pairwise with one disjoint pair (10 benchmarks: A={0..4}, B={5..9}, C={2..6}) -> B > C > A.
  const tenIds = ["b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9"];
  const tenBenches = tenIds.map((id) => ({ id, name: id, default_weight: 10 }));
  const tenSnap = { version: 1, channels: makeSyntheticLinearStats(tenIds) };
  const disjointPairData = Object.fromEntries(tenIds.map((id) => [id, { status: "ok", models: [] }]));
  for (const [effort, scores] of Object.entries({
    max: { b0: 10, b1: 10, b2: 10, b3: 10, b4: 10 },
    xhigh: { b5: 30, b6: 30, b7: 30, b8: 30, b9: 30 },
    high: { b2: 20, b3: 20, b4: 20, b5: 20, b6: 20 },
  })) {
    for (const [id, score] of Object.entries(scores)) {
      disjointPairData[id].models.push({ model: `ModelB (${effort})`, vendor: "Test", score });
    }
  }
  {
    const { registry, stats } = api.loadFixture(tenBenches, disjointPairData, {}, tenSnap);
    const [row] = api.computeRows(registry, stats);
    assert.equal(row.selectionMode, "pairwise");
    assert.equal(row.sharedChannelCount, 2); // (max,high) and (xhigh,high); (max,xhigh) disjoint
    assert.deepEqual(
      row.qualifyingTiers.map((t) => t.effort),
      ["xhigh", "high", "max"]
    );
  }

  // 3. Completely disjoint 2-tier model (0 pairwise overlaps): falls back cleanly to observed-only
  //    coverage -> precision-weighted observed Z-mean (mle) -> deterministic effort id
  const disjointTwoData = Object.fromEntries(tenIds.map((id) => [id, { status: "ok", models: [] }]));
  for (const [effort, scores] of Object.entries({
    max: { b0: 15, b1: 15, b2: 15, b3: 15, b4: 15 },
    high: { b5: 35, b6: 35, b7: 35, b8: 35, b9: 35 },
  })) {
    for (const [id, score] of Object.entries(scores)) {
      disjointTwoData[id].models.push({ model: `ModelC (${effort})`, vendor: "Test", score });
    }
  }
  {
    const { registry, stats } = api.loadFixture(tenBenches, disjointTwoData, {}, tenSnap);
    const [row] = api.computeRows(registry, stats);
    assert.equal(row.selectionMode, "pairwise");
    assert.equal(row.sharedChannelCount, 0);
    assert.equal(row.winningEffort, "high", "With 0 pairwise overlap and equal coverage, higher observed mle wins");
  }

  // 4. Strictly observed-only tie-breaking order:
  //    (a) Equal shared score -> higher active coverage wins (even if lower effort rank)
  const tieCovData = makePairwiseData({
    max: { b0: 20, b1: 20, b2: 20, b3: 20, b4: 20 },
    high: { b0: 20, b1: 20, b2: 20, b3: 20, b4: 20, b5: 10 },
  });
  {
    const { registry, stats } = api.loadFixture(benches, tieCovData, {}, snapshot);
    const [row] = api.computeRows(registry, stats);
    assert.equal(row.selectionMode, "intersection");
    assert.equal(row.winningEffort, "high", "Higher active coverage must break shared-score tie");
  }

  //    (b) Equal shared score + equal coverage -> higher observed precision-weighted Z-mean (mle) wins
  const tieMleData = makePairwiseData({
    max: { b0: 20, b1: 20, b2: 20, b3: 20, b4: 10 },
    high: { b0: 20, b1: 20, b2: 20, b3: 20, b5: 40 },
  });
  {
    const { registry, stats } = api.loadFixture(benches, tieMleData, {}, snapshot);
    const [row] = api.computeRows(registry, stats);
    assert.equal(row.selectionMode, "intersection");
    assert.equal(row.winningEffort, "high", "Higher observed mle must break shared+coverage tie");
  }

  //    (c) Equal shared score + equal coverage + equal observed mle -> deterministic effort id
  //        (NOT effortRank and NOT estimated composite!)
  //        Add an effortPotential so max gets a strictly HIGHER estimated composite than high via donor lift,
  //        and confirm high still wins deterministically by tier id ("high" < "max") because tie-breaking is observed-only!
  const tieExactData = makePairwiseData({
    high: { b0: 20, b1: 20, b2: 20, b3: 20, b4: 20 },
    max: { b0: 20, b1: 20, b2: 20, b3: 20, b4: 20 },
    xhigh: { b0: 20, b1: 20, b5: 90 }, // non-qualifying donor (cov=3): lifts max MORE than high on b5!
  });
  {
    const snapWithLift = {
      version: 2,
      channels: makeSyntheticLinearStats(benchIds),
      effortPotential: { low: -0.8, medium: -0.5, high: -0.3, xhigh: -0.1, max: 0 },
    };
    const { registry, stats } = api.loadFixture(benches, tieExactData, {}, snapWithLift);
    const [row] = api.computeRows(registry, stats);
    const highTier = row.qualifyingTiers.find((t) => t.effort === "high");
    const maxTier = row.qualifyingTiers.find((t) => t.effort === "max");
    const activeCh = api.getScoringChannels(api.getActiveBenchmarks(api.getEnabledBenchmarks()));
    const sc = api.scoringWeights(activeCh);
    const highEst = api.scoreTier(highTier.source, sc).unbounded;
    const maxEst = api.scoreTier(maxTier.source, sc).unbounded;
    assert.ok(maxEst > highEst + 0.05, `Expected max estimated composite (${maxEst}) > high (${highEst}) via donor lift`);
    assert.equal(
      row.winningEffort,
      "high",
      "Exact observed tie must break deterministically by effort id ('high' < 'max'), ignoring estimated composite and effortRank"
    );
  }
});

test("Primary-tier MonoBlendPos_0.75 monotonicity and per-tier non-degradation under all +1 perturbations", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const profiles = [...Object.values(api.PRESETS).map(p => p.weights), screenshotWeights];
  for (const method of ["zscore", "minmax"]) {
    state.method = method;
    for (const weights of profiles) {
      Object.assign(state.weights, weights);
      const active = api.getActiveBenchmarks(api.getEnabledBenchmarks());
      const channels = api.getScoringChannels(active);
      const scoring = api.scoringWeights(channels);
      const before = api.computeRows(registry, stats);
      for (const row of before) {
        const entry = registry.get(row.key);
        const beforeSingle = new Map(
          row.qualifyingTiers.map((t) => [t.effort, api.scoreTier(t.source, scoring).unbounded])
        );
        // New registry identity rebuilds all estimates for the model including hidden donors.
        for (const [effort, scores] of entry.tiers) {
          for (const [id, raw] of Object.entries(scores)) {
            const tiers = new Map(entry.tiers);
            tiers.set(effort, { ...scores, [id]: raw + 1 });
            const changed = new Map([[row.key, { ...entry, tiers }]]);
            const [after] = api.computeRows(changed, stats);
            const context = `${method}: ${row.displayName} ${effort} ${id}`;
            if (effort === row.winningEffort) {
              assert.equal(after.winningEffort, effort, context);
              assert.ok(after.composite >= row.composite - 1e-10, context);
            } else if (after.winningEffort === row.winningEffort) {
              assert.ok(after.composite >= row.composite - 1e-10, context);
            }
            const beforeVirtualZ = new Map(
              row.qualifyingTiers.map((t) => [t.effort, t.source.virtualZ.slice()])
            );
            const chIdx = channels.findIndex((c) => c.id === id);
            const deltas = new Map(
              after.qualifyingTiers.map((t) => [
                t.effort,
                api.scoreTier(t.source, scoring).unbounded - beforeSingle.get(t.effort),
              ])
            );
            for (const tAfter of after.qualifyingTiers) {
              const delta = deltas.get(tAfter.effort);
              assert.ok(delta >= -1e-10, context);
              // On the perturbed channel itself in Z-Score mode, a donor cannot lift a neighbor's
              // virtualZ[j] by more than its own observed Δz[j] (since 0.75 + 0.25 * ∂μ/∂A_j < 1).
              // (Aggregate composite delta on a much lower-coverage neighbor can exceed selfDelta
              // when the neighbor's Layer-1 missing channels inherit the discounted 0.5/τ² μ shift.)
              if (method === "zscore" && chIdx >= 0 && beforeVirtualZ.has(effort)) {
                const selfTierAfter = after.qualifyingTiers.find((x) => x.effort === effort);
                if (selfTierAfter) {
                  const selfChDelta = selfTierAfter.source.virtualZ[chIdx] - beforeVirtualZ.get(effort)[chIdx];
                  const otherChDelta = tAfter.source.virtualZ[chIdx] - beforeVirtualZ.get(tAfter.effort)[chIdx];
                  assert.ok(otherChDelta <= selfChDelta + 1e-10, context);
                }
              }
            }
          }
        }
      }
    }
  }
});

test("Expanded effort sub-rows omit composite score (including 主榜) while main row displays model composite", () => {
  const { api, tbodyEl } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  api.applyDefaultState();
  Object.assign(state.weights, screenshotWeights);
  const rows = api.sortRows(api.computeRows(registry, stats), stats);
  const astra = rows.find((r) => r.displayName === "GPT-6.3 Astra");
  const sol = rows.find((r) => r.displayName === "GPT-6.2 Sol");
  assert.ok(astra && sol);

  state.expanded[astra.key] = true;
  state.expanded[sol.key] = true;
  api.renderTable();

  const html = tbodyEl.innerHTML;
  const trList = [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((m) => m[0]);

  for (const [modelRow, expectedEfforts, expectedCoverages] of [
    [astra, ["max", "xhigh", "medium"], ["7/10", "6/10", "5/10"]],
    [sol, ["max", "xhigh"], ["7/10", "6.4/10"]],
  ]) {
    // Main row displays the model's single composite score with tooltip hook
    const mainTr = trList.find((tr) => tr.includes(`data-key="${modelRow.key}"`) && tr.includes("model-main-row"));
    assert.ok(mainTr, `missing main row for ${modelRow.displayName}`);
    const mainCompMatch = mainTr.match(/<td class="composite-cell has-comp-tip"[^>]*>([^<]*)<\/td>/);
    assert.ok(mainCompMatch, `main row for ${modelRow.displayName} must render composite score cell`);
    assert.equal(mainCompMatch[1].trim(), (Math.round(modelRow.composite * 10) / 10).toFixed(1));

    // All expanded sub-rows (including the 主榜 sub-row) omit composite score completely
    const subTrs = trList.filter((tr) => tr.includes(`data-parent-key="${modelRow.key}"`) && tr.includes("effort-subrow"));
    assert.equal(subTrs.length, expectedEfforts.length);
    subTrs.forEach((tr, idx) => {
      assert.ok(tr.includes(`data-effort="${expectedEfforts[idx]}"`));
      if (idx === 0) {
        assert.ok(tr.includes("is-winner"), "first sub-row must carry is-winner class");
        assert.ok(tr.includes("subrow-winner-tag") && tr.includes("主榜"), "first sub-row must keep 主榜 badge");
      }
      // Composite column cell must be completely empty and have no composite tooltip hooks
      const subCompMatch = tr.match(/<td class="([^"]*composite-cell[^"]*)"([^>]*)>([\s\S]*?)<\/td>/);
      assert.ok(subCompMatch, `sub-row ${expectedEfforts[idx]} must preserve composite column td`);
      assert.equal(subCompMatch[3].trim(), "", `sub-row ${expectedEfforts[idx]} must display no composite score`);
      assert.equal(subCompMatch[1].includes("has-comp-tip"), false);
      assert.equal(subCompMatch[2].includes("data-comp-tip"), false);
      // All 10 individual benchmark cells + coverage column are intact
      const benchTds = tr.match(/<td class="cell-score\b/g) || [];
      assert.equal(benchTds.length, 10, `sub-row ${expectedEfforts[idx]} must keep all 10 benchmark cells`);
      assert.ok(
        tr.includes(`>${expectedCoverages[idx]}</td>`),
        `sub-row ${expectedEfforts[idx]} must keep coverage ${expectedCoverages[idx]}`
      );
    });
  }
});

test("Zero weights exactly match disabled benchmarks, including partial routes and the cache", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const channels = api.getScoringChannels(api.getBenchmarks());
  for (const method of ["zscore", "minmax"]) {
    state.method = method;
    for (const bench of api.getBenchmarks()) {
      const weight = state.weights[bench.id];
      state.weights[bench.id] = 0;
      const zero = api.computeRows(registry, stats);
      const model = api.getImputationModel(registry, stats, channels);
      assert.ok(model.channels.every(ch => ch.parentId !== bench.id));
      state.weights[bench.id] = weight;
      state.enabled[bench.id] = false;
      assert.equal(api.getImputationModel(registry, stats, channels), model);
      assert.deepEqual(api.computeRows(registry, stats), zero);
      state.enabled[bench.id] = true;
    }
  }
});

test("Science preset (科研推理) handles arenaofbias_curated=0 cleanly: excluded from coverage/scoring, displayed greyed-out, and switches back cleanly", () => {
  const { api, theadEl, tbodyEl } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  api.applyDefaultState();
  api.applyPreset("science");
  assert.equal(state.preset, "science");
  assert.equal(state.enabled.arenaofbias_curated, true);
  assert.equal(state.weights.arenaofbias_curated, 0);

  const enabled = api.getEnabledBenchmarks();
  const active = api.getActiveBenchmarks(enabled);
  assert.equal(enabled.length, 10, "all 10 columns remain visible in science preset");
  assert.equal(active.length, 9, "only 9 positive-weight benchmarks participate in scoring/coverage");
  assert.equal(active.some((b) => b.id === "arenaofbias_curated"), false);

  for (const method of ["zscore", "minmax"]) {
    state.method = method;
    const sciRows = api.sortRows(api.computeRows(registry, stats), stats);
    assert.ok(sciRows.length > 0);
    assert.ok(sciRows.every((r) => r.coverage <= 9 + 1e-9), `science coverage must never exceed 9 (${method})`);

    // Strict bit-for-bit parity with disabling arenaofbias_curated
    state.enabled.arenaofbias_curated = false;
    const disabledRows = api.sortRows(api.computeRows(registry, stats), stats);
    assert.deepEqual(sciRows, disabledRows);
    state.enabled.arenaofbias_curated = true;

    // Composite tooltip data excludes zero-weight arenaofbias_curated and sums shares to 1.0
    const tipData = api.buildCompositeTooltipData(sciRows[0].qualifyingTiers[0]);
    assert.equal(tipData.activeCount, 9);
    assert.equal(tipData.items.some((it) => it.label.includes("亿模亿样")), false);
    const shareSum = tipData.items.reduce((acc, it) => acc + it.share, 0);
    assert.ok(Math.abs(shareSum - 1) < 1e-12);
  }

  // Table header marks arenaofbias_curated as 未计权 + is-zero-weight and coverage denominator as /9
  state.method = "zscore";
  api.renderTable();
  assert.match(theadEl.innerHTML, /class="col-bench is-sortable is-zero-weight"[^>]*data-bench-id="arenaofbias_curated"/);
  assert.match(theadEl.innerHTML, /id="th-share-arenaofbias_curated">未计权</);
  assert.match(theadEl.innerHTML, /<span class="th-sub">\/9<\/span>/);
  assert.match(tbodyEl.innerHTML, /cell-score[^"]*is-zero-weight/);
  assert.match(tbodyEl.innerHTML, /\/9<\/td>/);

  // Switching out to coding (编程工作) restores all 10 active benchmarks and /10 coverage
  api.applyPreset("coding");
  assert.equal(api.getActiveBenchmarks(api.getEnabledBenchmarks()).length, 10);
  api.renderTable();
  assert.doesNotMatch(theadEl.innerHTML, /is-zero-weight/);
  assert.match(theadEl.innerHTML, /id="th-share-arenaofbias_curated">8\.0%</);
  assert.match(theadEl.innerHTML, /<span class="th-sub">\/10<\/span>/);
  assert.match(tbodyEl.innerHTML, /\/10<\/td>/);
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
          if (t.isPrimary) {
            // Verify bit-for-bit parity between computeRows and compositeFromScores on primary tier
            assert.equal(direct.composite, t.composite, `parity composite mismatch on ${r.displayName} (${t.effort})`);
            assert.equal(direct.composite, r.composite, `parity row composite mismatch on ${r.displayName}`);
          }
          assert.equal(direct.coverage, t.coverage, `parity coverage mismatch on ${r.displayName} (${t.effort})`);

          const baseScore = direct.composite;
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

test("resetToDefaults restores 综合推荐 default state in place with zero page reload and URL hash resolves legacy presets", () => {
  const { api, location, getReloadCalls, getReplaceStateCalls, storage } = createAppHarness();
  loadLiveFixture(api);
  const state = api.getState();
  const uiFilter = api.getUiFilter();

  // Verify legacy URL hash with removed preset ID preserves exact shared weights and resolves preset to "custom"
  const legacyPayload = {
    preset: "community",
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
    method: "minmax",
  };
  location.hash = `#${Buffer.from(encodeURIComponent(JSON.stringify(legacyPayload))).toString("base64")}`;
  api.initState();
  assert.equal(state.preset, "custom");
  assert.equal(state.weights.agent_arena, 18);
  assert.equal(state.method, "minmax");

  // Verify URL hash matching a finalized preset resolves to that preset ID (including science with 0-weight board)
  const codingPayload = { preset: "coding", weights: api.PRESETS.coding.weights, method: "zscore" };
  location.hash = `#${Buffer.from(encodeURIComponent(JSON.stringify(codingPayload))).toString("base64")}`;
  api.initState();
  assert.equal(state.preset, "coding");
  assert.equal(state.weights.terminal_bench_41, 20);
  assert.equal(state.weights.frontiercode_2_0, 15);

  const sciencePayload = { preset: "science", weights: api.PRESETS.science.weights, method: "zscore" };
  location.hash = `#${Buffer.from(encodeURIComponent(JSON.stringify(sciencePayload))).toString("base64")}`;
  api.initState();
  assert.equal(state.preset, "science");
  assert.equal(state.weights.arenaofbias_curated, 0);
  assert.equal(state.enabled.arenaofbias_curated, true);
  location.hash = "";

  storage.set(api.STORAGE_KEY, JSON.stringify({ method: "minmax", preset: "coding" }));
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
  assert.equal(storage.has(api.STORAGE_KEY), false);
  assert.equal(storage.has("benchmix_state_v3"), false);
  assert.equal(state.method, "zscore");
  assert.equal(state.minCoverage, api.DEFAULT_MIN_COVERAGE);
  assert.equal(state.preset, "recommended");
  assert.deepEqual(state.weights, api.PRESETS.recommended.weights);
  assert.equal(state.enabled.zhizhi, true);
  assert.equal(uiFilter.query, "");
  assert.equal(uiFilter.vendor, "all");
  assert.equal(uiFilter.heatmap, false);
});

test("Five real positive-weight benchmarks are mandatory, even for old URLs and stricter filters", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benches = api.getBenchmarks();
  assert.equal(api.parseMinCoverage(0), 5);
  assert.equal(api.parseMinCoverage(4), 5);
  assert.equal(api.parseMinCoverage(8), 8);
  for (const method of ["zscore", "minmax"]) {
    state.method = method;
    for (const [i, b] of benches.entries()) state.weights[b.id] = i < 4 ? 10 : 0;
    state.minCoverage = 1;
    assert.equal(api.computeEffectiveMinCoverage(), 5);
    assert.deepEqual(api.computeRows(registry, stats), []);
    assert.ok(api.singleBoardMeasurements(registry, stats, benches[0].id).length);

    // Four full observations plus either A or R cannot be rounded up to five.
    state.weights.zhizhi = 10;
    const active = api.getActiveBenchmarks(benches);
    const channels = api.getScoringChannels(active);
    const model = api.getImputationModel(registry, stats, channels);
    const rows = api.computeRows(registry, stats);
    assert.ok(rows.length && rows.every(row => row.qualifyingTiers.every(t => t.coverage === 5)));
    for (const coverage of [4.4, 4.6]) {
      const [key, tiers] = [...model.modelTiersByKey].find(([, ts]) => ts.some(t => t.coverage === coverage));
      const t = tiers.find(tier => tier.coverage === coverage);
      const direct = api.compositeFromScores(t.scoresByBench, active, stats, 50, channels, key, t.effort, model);
      assert.deepEqual(direct, { composite: null, coverage });
    }
    state.minCoverage = 8;
    assert.deepEqual(api.computeRows(registry, stats), []);
    assert.equal(state.minCoverage, 8);
    for (const b of benches) state.weights[b.id] = 10;
    const strict = api.computeRows(registry, stats);
    assert.ok(strict.length && strict.every(r => r.qualifyingTiers.every(t => t.coverage >= 8)));
  }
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
  assert.deepEqual(api.computeRows(registry, stats), []);
  const single = api.singleBoardMeasurements(registry, stats, "terminal_bench_41");
  assert.ok(single.length);
  assert.ok(single.every(r => Number.isFinite(r.info.raw) && !("composite" in r)));

  // 2. All weights zero => empty rows
  for (const b of benchmarks) state.weights[b.id] = 0;
  assert.deepEqual(api.computeRows(registry, stats), []);
  assert.deepEqual(api.singleBoardMeasurements(registry, stats, "terminal_bench_41"), single);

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
  assert.deepEqual(api.computeRows(sReg, sStats), []);
  const sRows = api.singleBoardMeasurements(sReg, sStats, "b_small");
  assert.deepEqual(sRows.map(r => r.info.raw), [80, 20]);
});

test("Zero-lift guard for none, minimal, and any effort absent from frozen effortPotential", () => {
  const { api } = createAppHarness();
  const frozenEP = { low: -0.8, medium: -0.45, high: -0.23, xhigh: -0.12, max: 0 };
  // Even if someone passes an adversarial map containing none/minimal, the guard forces lift = 0.
  const adversarialEP = { ...frozenEP, none: -1.5, minimal: -1.2 };

  for (const ep of [frozenEP, adversarialEP]) {
    assert.equal(api.effortLift("none", "low", ep), 0);
    assert.equal(api.effortLift("minimal", "low", ep), 0);
    assert.equal(api.effortLift("low", "none", ep), 0);
    assert.equal(api.effortLift("low", "minimal", ep), 0);
    assert.equal(api.effortLift("none", "minimal", ep), 0);
    assert.equal(api.effortLift("minimal", "none", ep), 0);
    assert.equal(api.effortLift("ultra", "max", ep), 0);
    assert.equal(api.effortLift("max", "ultra", ep), 0);
    assert.equal(api.effortLift("ultracode", "max", ep), 0);
    assert.equal(api.effortLift("persistent", "xhigh", ep), 0);
    assert.equal(api.effortLift("__unlabeled__", "max", ep), 0);
    assert.equal(api.effortLift("low", "max", ep), 0.8);
    assert.equal(api.effortLift("max", "low", ep), 0);
  }

  // End-to-end check inside buildImputationModel: donor = minimal -> target = low (distance 1) gets L = 0
  const ch = makeChannels(["x", "a", "b"]);
  const stats = makeSyntheticLinearStats(["x", "a", "b"]);
  const reg = makeSyntheticRegistry([
    {
      key: "m",
      tiers: {
        none: { x: 10, a: 10, b: 10 },
        minimal: { x: 15, a: 10, b: 10 },
        low: { a: 20, b: 20 }, // distance 2 from none, 1 from minimal; both must get lift = 0
        medium: { x: 30, a: 20, b: 20 },
        max: { a: 25, b: 25 },
        ultra: { x: 35, a: 25, b: 25 }, // absent from reliable frozenEP -> lift = 0
      },
    },
  ]);
  const model = api.buildImputationModel(reg, stats, ch, adversarialEP);
  const tLow = model.tierMap.get("m\0low");
  assert.ok(tLow.donors[0].length >= 2);
  for (const d of tLow.donors[0]) {
    if (d.effort === "none" || d.effort === "minimal") {
      assert.equal(d.lift, 0, `${d.effort} -> low must strictly have zero lift`);
      assert.equal(d.liftedZ, d.z);
    }
  }
  const tMax = model.tierMap.get("m\0max");
  const ultraDonor = tMax.donors[0].find((d) => d.effort === "ultra");
  assert.ok(ultraDonor);
  assert.equal(ultraDonor.lift, 0, "unlisted effort ultra must strictly have zero lift");
});

test("Offline Huber IRLS (δ = 0.5) effortPotential calibration downweights outliers and matches frozen config", () => {
  const { api } = createAppHarness();
  const benchIds = ["c0", "c1", "c2"];
  const benches = benchIds.map((id) => ({ id, name: id, default_weight: 10 }));
  const stats = makeSyntheticLinearStats(benchIds);

  // Clean true potentials: low = -0.6, medium = -0.3, high = -0.1, xhigh = -0.05, max = 0.
  // Inject one huge outlier on c2 for (xhigh -> max) with dz = +3.0 (far beyond δ = 0.5).
  // Also include none/minimal/ultra pairs and a d=3 pair (low -> xhigh) which must be ignored.
  const specs = [];
  for (let i = 0; i < 6; i += 1) {
    specs.push({
      key: `m${i}`,
      tiers: {
        none: scoresFromZ({ c0: -2.0 }),
        minimal: scoresFromZ({ c0: -1.8 }),
        low: scoresFromZ({ c0: 0.4, c1: 0.4 }),
        medium: scoresFromZ({ c0: 0.7, c1: 0.7 }),
        high: scoresFromZ({ c0: 0.9, c1: 0.9 }),
        xhigh: scoresFromZ({ c0: 0.95, c1: 0.95, ...(i === 0 ? { c2: -1.0 } : {}) }),
        max: scoresFromZ({ c0: 1.0, c1: 1.0, ...(i === 0 ? { c2: 2.0 } : {}) }),
        ultra: scoresFromZ({ c0: 1.8 }),
      },
    });
  }
  const reg = makeSyntheticRegistry(specs);
  const ep = api.calibrateEffortPotential(reg, stats, benches);
  assert.deepEqual(Object.keys(ep), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(ep.max, 0);
  assert.equal("none" in ep, false);
  assert.equal("minimal" in ep, false);
  assert.equal("ultra" in ep, false);
  // Huber IRLS should stay close to true -0.05 for xhigh despite the +3.0 outlier
  // (OLS would shift xhigh much further down than Huber δ = 0.5).
  assert.ok(Math.abs(ep.xhigh - (-0.05)) < 0.04, `Huber xhigh should stay near -0.05, got ${ep.xhigh}`);
  assert.ok(Math.abs(ep.high - (-0.10)) < 0.04, `Huber high should stay near -0.10, got ${ep.high}`);
  assert.ok(Math.abs(ep.medium - (-0.30)) < 0.05, `Huber medium should stay near -0.30, got ${ep.medium}`);
  assert.ok(Math.abs(ep.low - (-0.60)) < 0.06, `Huber low should stay near -0.60, got ${ep.low}`);

  // Verify live data Huber IRLS is deterministic, strictly monotonic, anchored at max=0,
  // and remains close to the frozen config/calibration.json snapshot across daily data refreshes.
  const { registry: liveReg, stats: liveStats, effortPotential: frozenEP } = loadLiveFixture(api);
  const recomputedEP = api.calibrateEffortPotential(liveReg, liveStats, api.getBenchmarks());
  const recomputedEP2 = api.calibrateEffortPotential(liveReg, liveStats, api.getBenchmarks());
  assert.deepEqual(Object.keys(recomputedEP), Object.keys(frozenEP));
  assert.equal(recomputedEP.max, 0);
  assert.ok(
    recomputedEP.low < recomputedEP.medium &&
      recomputedEP.medium < recomputedEP.high &&
      recomputedEP.high < recomputedEP.xhigh &&
      recomputedEP.xhigh < recomputedEP.max,
    "live recomputed effortPotential must remain strictly increasing from low to max"
  );
  for (const k of Object.keys(frozenEP)) {
    assert.ok(
      Math.abs(recomputedEP[k] - recomputedEP2[k]) < 1e-12,
      `effortPotential[${k}] must be deterministic: ${recomputedEP[k]} vs ${recomputedEP2[k]}`
    );
    assert.ok(
      Math.abs(recomputedEP[k] - frozenEP[k]) < 0.1,
      `Live effortPotential[${k}] drifted unexpectedly far from frozen snapshot: ${frozenEP[k]} vs ${recomputedEP[k]}`
    );
  }
});

test("Physical bounds clip PREDICTED missing cells only (Layer 1 & 2, Z-Score & Min-Max); real observed scores are SACRED", () => {
  const { api } = createAppHarness();
  const benchIds = ["bounded_hi", "bounded_lo", "unbounded", "obs1", "obs2", "obs3", "obs4", "obs5"];
  const benches = benchIds.map((id) => ({ id, name: id, default_weight: 10 }));
  const stats = makeSyntheticLinearStats(benchIds);
  // Make bounded_hi and bounded_lo strictly [0, 100], with scale so raw = 0 => z = -0.5, raw = 100 => z = +1.5
  // Using linear Box-Cox (bcLam = 1, bcLo = 25, bcScale = 50, factorA = 1, factorB = 0):
  // z(raw) = (raw - 25) / 50 => z(0) = -0.5, z(100) = +1.5; raw(z) = 25 + 50 * z.
  // Set min = 10, max = 90 (historical sample range narrower than physical [0, 100]!) to confirm physicalBounds != min/max.
  for (const id of ["bounded_hi", "bounded_lo"]) {
    stats[id] = {
      min: 10,
      max: 90,
      bcLo: 25,
      bcScale: 50,
      bcLam: 1,
      factorA: 1,
      factorB: 0,
      tau: 0.5,
      tauLOO: 0.5,
      overlapCount: 10,
      physicalBounds: [0, 100],
    };
  }
  // Unbounded channel with identical linear transform, physicalBounds: null
  stats.unbounded = {
    min: 10,
    max: 90,
    bcLo: 25,
    bcScale: 50,
    bcLam: 1,
    factorA: 1,
    factorB: 0,
    tau: 0.5,
    tauLOO: 0.5,
    overlapCount: 10,
    physicalBounds: null,
  };
  const ep = { low: -0.8, medium: -0.5, high: -0.3, xhigh: -0.2, max: 0 };

  const channels = makeChannels(benchIds);
  const reg = makeSyntheticRegistry([
    // Case 1: Strong model missing bounded_hi (Layer 2 donor near ceiling + positive lift -> raw > 100)
    // and missing unbounded (Layer 1 & 2 both > 100, must NOT be clipped!)
    {
      key: "strong",
      tiers: {
        max: { obs1: 25, obs2: 25, obs3: 25, obs4: 25, obs5: 25 }, // mle = 2.5 -> raw(2.5) = 150 > 100
        xhigh: { bounded_hi: 98, unbounded: 98, obs1: 20, obs2: 20 }, // z(98) = 1.46, lifted = 1.66 -> raw(1.66) = 108 > 100
      },
    },
    // Case 2: Weak model missing bounded_lo (Layer 1 mle = -1.5 -> raw = -50 < 0, must clip to z(0) = -0.5)
    {
      key: "weak",
      tiers: {
        max: { obs1: -15, obs2: -15, obs3: -15, obs4: -15, obs5: -15 }, // mle = -1.5
      },
    },
    // Case 3: SACRED REAL OBSERVED SCORES — ceiling (100), out-of-bounds (115, -10), and inverted (max < xhigh)
    {
      key: "sacred",
      tiers: {
        max: { bounded_hi: 115, bounded_lo: -10, unbounded: 115, obs1: 10, obs2: 10, obs3: 10, obs4: 10, obs5: 10 },
        xhigh: { bounded_hi: 120, bounded_lo: 50, unbounded: 120, obs1: 20, obs2: 20, obs3: 20, obs4: 20, obs5: 20 },
      },
    },
  ]);

  const mod = api.buildImputationModel(reg, stats, channels, ep);

  // 1) Strong model:
  //    bounded_hi (index 0): Layer 2 zHatRaw > z(100) = 1.5 -> clipped to 1.5!
  //    bounded_lo (index 1): Layer 1 mle > z(100) = 1.5 -> clipped to 1.5!
  //    unbounded (index 2): Layer 2 zHatRaw = 0.75 * 1.66 + 0.25 * tStrong.mle -> UNCLIPPED (> 1.5)!
  const tStrong = mod.tierMap.get("strong\0max");
  assert.ok(Math.abs(tStrong.virtualZ[0] - 1.5) < 1e-12, `bounded_hi Layer 2 must clip to z(100)=1.5, got ${tStrong.virtualZ[0]}`);
  assert.ok(Math.abs(tStrong.virtualZ[1] - 1.5) < 1e-12, `bounded_lo Layer 1 must clip to z(100)=1.5, got ${tStrong.virtualZ[1]}`);
  const expectedStrongUnboundedZ = 0.75 * 1.66 + 0.25 * tStrong.mle;
  assert.ok(expectedStrongUnboundedZ > 1.8 && expectedStrongUnboundedZ < 1.9);
  assert.ok(
    Math.abs(tStrong.virtualZ[2] - expectedStrongUnboundedZ) < 1e-12,
    `unbounded Layer 2 must NOT clip, got ${tStrong.virtualZ[2]} vs ${expectedStrongUnboundedZ}`
  );
  //    In Min-Max, raw clipped to 100 maps to clamp((100-10)/(90-10)*100, 0, 100) = 100.
  assert.equal(tStrong.virtualMM[0], 100);
  assert.equal(tStrong.virtualMM[1], 100);

  // 2) Weak model:
  //    bounded_lo (index 1): Layer 1 mle = -1.5 < z(0) = -0.5 -> clipped to -0.5!
  //    unbounded (index 2): Layer 1 mle = -1.5 -> UNCLIPPED!
  const tWeak = mod.tierMap.get("weak\0max");
  assert.ok(Math.abs(tWeak.virtualZ[1] - (-0.5)) < 1e-12, `bounded_lo Layer 1 lower bound must clip to z(0)=-0.5, got ${tWeak.virtualZ[1]}`);
  assert.ok(Math.abs(tWeak.virtualZ[2] - (-1.5)) < 1e-12, `unbounded Layer 1 must NOT clip, got ${tWeak.virtualZ[2]}`);
  //    In Min-Max, raw clipped to 0 maps to clamp((0-10)/(90-10)*100, 0, 100) = 0.
  assert.equal(tWeak.virtualMM[1], 0);

  // 3) SACRED OBSERVED SCORES: NEVER clipped, shrunk, or overwritten!
  //    bounded_hi observed = 115 => calibratedZScore(115) = (115 - 25)/50 = 1.8 > z(100) = 1.5!
  //    bounded_lo observed = -10 => calibratedZScore(-10) = (-10 - 25)/50 = -0.7 < z(0) = -0.5!
  const tSacred = mod.tierMap.get("sacred\0max");
  assert.ok(Math.abs(tSacred.virtualZ[0] - 1.8) < 1e-12, `Observed 115 must NOT be clipped to z(100)=1.5, got ${tSacred.virtualZ[0]}`);
  assert.ok(Math.abs(tSacred.virtualZ[1] - (-0.7)) < 1e-12, `Observed -10 must NOT be clipped to z(0)=-0.5, got ${tSacred.virtualZ[1]}`);
  assert.equal(tSacred.scoresByBench.bounded_hi, 115, "Raw observed score 115 preserved verbatim");
  assert.equal(tSacred.scoresByBench.bounded_lo, -10, "Raw observed score -10 preserved verbatim");
  //    Also verify Min-Max scale-consistent component clipping when one component hits physicalBounds and the other does not:
  //    Suppose donor A_j -> raw 120 (clipped to 100, mm=100) and mu -> raw 50 (mm = (50-10)/80*100 = 50):
  //    Scale-consistent Min-Max = 0.75 * 100 + 0.25 * 50 = 87.5 (NOT mapping Z_blend first!).
  const statsMix = makeSyntheticLinearStats(["x", "a", "b"]);
  statsMix.x = {
    min: 0,
    max: 100,
    bcLo: 0,
    bcScale: 50,
    bcLam: 1,
    factorA: 1,
    factorB: 0,
    tau: 0.5,
    tauLOO: 0.5,
    overlapCount: 10,
    physicalBounds: [0, 100],
  };
  // For statsMix.x: raw = 50 * z. Physical bounds [0, 100] => z in [0, 2].
  // Donor xhigh has x = 95 => z = 1.9, plus lift(xhigh->max) = 0.2 => A_j = 2.1 => raw(A_j) = 105 -> clipped to 100 (mm = 100).
  // Target max has a = 10, b = 10 (z = 1.0) plus discounted donor A_j = 2.1 in Pseudo-Huber μ => raw(mu) = 50 * mu (unclipped < 100).
  const regMix = makeSyntheticRegistry([
    {
      key: "mix",
      tiers: {
        max: { a: 10, b: 10 },
        xhigh: { x: 95, a: 10, b: 10 },
      },
    },
  ]);
  const tMix = api.buildImputationModel(regMix, statsMix, makeChannels(["x", "a", "b"]), ep).tierMap.get("mix\0max");
  const expectedMixZ = 0.75 * 2.1 + 0.25 * tMix.mle;
  const expectedMixMM = 0.75 * 100 + 0.25 * (50 * tMix.mle);
  const wrongZBlendFirstMM = 50 * expectedMixZ;
  assert.ok(Math.abs(expectedMixMM - wrongZBlendFirstMM) > 1.0, "component mapping vs Z-blend-first must differ");
  assert.ok(Math.abs(tMix.virtualZ[0] - expectedMixZ) < 1e-12);
  assert.ok(
    Math.abs(tMix.virtualMM[0] - expectedMixMM) < 1e-12,
    `Min-Max must clip/map A_j and mu BEFORE 75/25 blend (expected ${expectedMixMM}, got ${tMix.virtualMM[0]})`
  );
});

test("Min-Max scale-consistent blending respects physical bounds with 0 monotonicity violations across boundary sweeps", () => {
  const { api } = createAppHarness();
  const benchIds = ["bounded", "unbounded", "b1", "b2", "b3", "b4", "b5"];
  const benches = benchIds.map((id) => ({ id, name: id, default_weight: 10 }));
  const stats = makeSyntheticLinearStats(benchIds);
  // Nonlinear Box-Cox (λ = 0.25) with narrower sample min/max [5, 85] vs strict physicalBounds [0, 100]
  stats.bounded = {
    min: 5,
    max: 85,
    bcLo: 5,
    bcScale: 8,
    bcLam: 0.25,
    factorA: 1.5,
    factorB: 1.0,
    tau: 0.4,
    tauLOO: 0.4,
    overlapCount: 20,
    physicalBounds: [0, 100],
  };
  stats.unbounded = { ...stats.bounded, physicalBounds: null };
  const ep = { low: -0.8, medium: -0.45, high: -0.23, xhigh: -0.12, max: 0 };
  const snapshot = { version: 2, channels: stats, effortPotential: ep };

  const runScore = (ownScore, donorBounded) => {
    const data = Object.fromEntries(benchIds.map((id) => [id, { status: "ok", models: [] }]));
    for (const id of ["b1", "b2", "b3", "b4", "b5"]) {
      data[id].models.push({ model: "M (max)", vendor: "T", score: ownScore });
    }
    if (donorBounded !== null) {
      data.bounded.models.push({ model: "M (xhigh)", vendor: "T", score: donorBounded });
      data.unbounded.models.push({ model: "M (xhigh)", vendor: "T", score: donorBounded });
      data.b1.models.push({ model: "M (xhigh)", vendor: "T", score: 40 });
      data.b2.models.push({ model: "M (xhigh)", vendor: "T", score: 40 });
    }
    const { registry, stats: st } = api.loadFixture(benches, data, {}, snapshot);
    api.getState().method = "minmax";
    const [row] = api.computeRows(registry, st);
    return row;
  };

  // Sweep Layer 1 (no donor) from very low to very high ownScore across physical bounds [0, 100]
  let prevL1 = -Infinity;
  for (const own of [-20, 0, 10, 30, 60, 90, 120]) {
    const row = runScore(own, null);
    assert.ok(row.composite >= prevL1 - 1e-12, `Min-Max Layer 1 monotonicity violated at own=${own}`);
    const t = row.qualifyingTiers[0].source;
    assert.ok(t.virtualMM[0] >= 0 && t.virtualMM[0] <= 100);
    prevL1 = row.composite;
  }

  // Sweep Layer 2 donor score from 0 to 100 with fixed primary tier (max)
  let prevL2 = -Infinity;
  for (const donor of [0, 5, 25, 50, 75, 85, 95, 100]) {
    const row = runScore(50, donor);
    assert.equal(row.winningEffort, "max");
    assert.ok(row.composite >= prevL2 - 1e-12, `Min-Max Layer 2 donor monotonicity violated at donor=${donor}`);
    const t = row.qualifyingTiers[0].source;
    assert.ok(t.virtualMM[0] >= 0 && t.virtualMM[0] <= 100);
    prevL2 = row.composite;
  }
});

test("Offline buildCalibration produces valid schema with physicalBounds and effortPotential", () => {
  const { api } = createAppHarness();
  const benchmarks = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config/benchmarks.json"), "utf8"));
  const aliasesCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config/model_aliases.json"), "utf8"));
  const data = Object.fromEntries(
    benchmarks.map((b) => [b.id, JSON.parse(fs.readFileSync(path.join(REPO_ROOT, `data/${b.id}.json`), "utf8"))])
  );
  const built = api.buildCalibration(benchmarks, data, aliasesCfg.aliases || {}, 99);
  assert.equal(built.version, 99);
  assert.equal(Object.keys(built.channels).length, 11);
  assert.deepEqual(built.channels.terminal_bench_41.physicalBounds, [0, 100]);
  assert.deepEqual(built.channels.octathlon.physicalBounds, [0, 100]);
  assert.equal(built.channels.zhizhi_agentic.physicalBounds, null);
  assert.equal(built.channels.agent_arena.physicalBounds, null);
  assert.equal(built.channels.arenaofbias_curated.physicalBounds, null);
  assert.deepEqual(Object.keys(built.effortPotential), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(built.effortPotential.max, 0);
});

test("Layer 2 hover tooltip exposes exact active-mode equivalent raw value (GPT-6.3 Astra, zhizhi dual-subchannel, elo/index formatting, Z-Score & Min-Max)", () => {
  const { api, tooltipEl } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benchmarks = api.getBenchmarks();
  const benchById = new Map(benchmarks.map((b, idx) => [b.id, { bench: b, idx }]));

  const inspectCell = (row, tier, benchId) => {
    const { bench, idx } = benchById.get(benchId);
    const cellInfo = api.getBenchCellInfo(tier.scoresByBench, tier.tierMeta, benchId, stats);
    const tips = [];
    const html = api.renderBenchCell(
      bench,
      idx,
      cellInfo,
      {},
      {},
      tier.isPrimary,
      tips,
      tier,
      row.displayName,
      tier.displayLabel
    );
    assert.equal(tips.length, 1, `expected tooltip payload for ${row.displayName} (${tier.effort}) ${benchId}`);
    const data = api.buildCellTooltipData(tips[0]);
    api.showCellTooltip(tooltipEl, tips[0]);
    return { html, data, tipHtml: tooltipEl.innerHTML };
  };

  for (const method of ["zscore", "minmax"]) {
    api.applyDefaultState();
    // Preserve previous recommended weights so GPT-6.2 Astra keeps xhigh as primary tier in Min-Max.
    Object.assign(state.weights, { frontiercode_2_0: 10, octathlon: 15 });
    state.method = method;
    const rows = api.computeRows(registry, stats);
    const byName = new Map(rows.map((r) => [r.displayName, r]));
    const activeChannels = api.getScoringChannels(api.getActiveBenchmarks(api.getEnabledBenchmarks()));
    const chIdx = (id) => activeChannels.findIndex((c) => c.id === id);

    // 1. GPT-6.3 Astra (max) — 十项全能 (octathlon): Layer 2 with xhigh donor (92.1)
    const astra = byName.get("GPT-6.3 Astra");
    const astraPrimary = astra.qualifyingTiers[0];
    assert.equal(astraPrimary.effort, "max");
    const octRes = inspectCell(astra, astraPrimary, "octathlon");
    assert.match(octRes.html, />—<\/td>/, "missing octathlon cell must render strictly as —");
    assert.doesNotMatch(octRes.html, /~|94\.3|90\.0|92\.1/);
    assert.equal(octRes.data.items.length, 1);
    assert.equal(octRes.data.items[0].layer, "layer2");
    const octEq = octRes.data.items[0].equivalent;
    assert.ok(octEq, `expected Layer 2 equivalent for GPT-6.3 Astra octathlon (${method})`);
    const jOct = chIdx("octathlon");
    const expectedOctRaw =
      method === "minmax"
        ? api.invMinmaxScore(astraPrimary.source.virtualMM[jOct], stats.octathlon)
        : api.zToClippedRaw(astraPrimary.source.virtualZ[jOct], stats.octathlon);
    assert.ok(Math.abs(octEq.raw - expectedOctRaw) < 1e-12);
    // Roundtrip check: equivalent raw reproduces exact active-mode blended value participating in composite
    if (method === "zscore") {
      assert.ok(Math.abs(api.calibratedZScore(octEq.raw, stats.octathlon) - astraPrimary.source.virtualZ[jOct]) < 1e-10);
      assert.equal(octEq.formatted, "94.4");
    } else {
      assert.ok(Math.abs(api.minmaxScore(octEq.raw, stats.octathlon) - astraPrimary.source.virtualMM[jOct]) < 1e-10);
      assert.equal(octEq.formatted, "90.2");
    }
    assert.match(
      octRes.tipHtml,
      new RegExp(`后台计权等效约 <strong class="tt-equiv-val">${octEq.formatted.replace(".", "\\.")}<\\/strong><span class="tt-equiv-note">（仅参与综合分权重，非实测）<\\/span>`)
    );
    assert.match(octRes.tipHtml, /xhigh 实测 92\.1/);
    assert.match(octRes.tipHtml, /75\.0%/);
    assert.match(octRes.tipHtml, /非负档位提升 \+0\.11σ/);

    // 2. GPT-6.3 Astra (max) — 致知 (zhizhi): BOTH missing; Agentic = Layer 2 (high: 93.22), 推理 = Layer 1 (no donor)
    const astraZz = inspectCell(astra, astraPrimary, "zhizhi");
    assert.match(astraZz.html, />—<\/td>/, "full-missing zhizhi cell must render strictly as —");
    assert.doesNotMatch(astraZz.html, /~|101\.3|97\.9|93\.2/);
    assert.equal(astraZz.data.items.length, 2);
    const [zzA, zzR] = astraZz.data.items;
    assert.equal(zzA.layer, "layer2");
    assert.equal(zzR.layer, "layer1");
    assert.ok(zzA.equivalent);
    assert.equal(zzR.equivalent, null, "Layer 1 zhizhi_logic sub-channel must expose NO equivalent");
    const jZzA = chIdx("zhizhi_agentic");
    const expectedZzARaw =
      method === "minmax"
        ? api.invMinmaxScore(astraPrimary.source.virtualMM[jZzA], stats.zhizhi_agentic)
        : api.zToClippedRaw(astraPrimary.source.virtualZ[jZzA], stats.zhizhi_agentic);
    assert.ok(Math.abs(zzA.equivalent.raw - expectedZzARaw) < 1e-12);
    assert.equal(zzA.equivalent.formatted, method === "minmax" ? "97.9" : "101.3");
    assert.match(
      astraZz.tipHtml,
      new RegExp(`Agentic 后台计权等效约 <strong class="tt-equiv-val">${zzA.equivalent.formatted.replace(".", "\\.")}<\\/strong>`)
    );
    assert.doesNotMatch(astraZz.tipHtml, /推理 后台计权等效约/);
    assert.match(astraZz.tipHtml, /high 实测 93\.2/);
    assert.match(astraZz.tipHtml, /无合格邻档/);

    // 3. Partial zhizhi (Agentic observed, 推理 missing & Layer 2): Claude Opus 5.5 (max) & GPT-6 Astra (max)
    const opus = byName.get("Claude Opus 5.5");
    const opusZz = inspectCell(opus, opus.qualifyingTiers[0], "zhizhi");
    assert.match(opusZz.html, /97\.9/);
    assert.equal(opusZz.data.items[0].layer, "observed");
    assert.equal(opusZz.data.items[0].equivalent, null);
    assert.equal(opusZz.data.items[1].layer, "layer2");
    assert.equal(opusZz.data.items[1].equivalent.formatted, "66.2");
    assert.doesNotMatch(opusZz.tipHtml, /Agentic 后台计权等效约/);
    assert.match(opusZz.tipHtml, /推理 后台计权等效约 <strong class="tt-equiv-val">66\.2<\/strong>/);

    const astra6 = byName.get("GPT-6 Astra");
    const astra6Zz = inspectCell(astra6, astra6.qualifyingTiers[0], "zhizhi");
    assert.equal(astra6Zz.data.items[0].layer, "observed");
    assert.equal(astra6Zz.data.items[1].layer, "layer2");
    assert.equal(astra6Zz.data.items[1].equivalent.formatted, method === "minmax" ? "75.5" : "77.5");

    // 4. Full-missing zhizhi where BOTH sub-channels are Layer 2: Claude Haiku 5.5 (max)
    const haiku = byName.get("Claude Haiku 5.5");
    const haikuZz = inspectCell(haiku, haiku.qualifyingTiers[0], "zhizhi");
    assert.match(haikuZz.html, />—<\/td>/);
    assert.equal(haikuZz.data.items[0].layer, "layer2");
    assert.equal(haikuZz.data.items[1].layer, "layer2");
    assert.equal(haikuZz.data.items[0].equivalent.formatted, "37.3");
    assert.equal(haikuZz.data.items[1].equivalent.formatted, "30.5");
    assert.match(haikuZz.tipHtml, /Agentic 后台计权等效约 <strong class="tt-equiv-val">37\.3<\/strong>/);
    assert.match(haikuZz.tipHtml, /推理 后台计权等效约 <strong class="tt-equiv-val">30\.5<\/strong>/);

    // 5. Partial zhizhi where missing sub-channel is Layer 1 (no donor): Gemini 4 Neon (xhigh)
    const neon = byName.get("Gemini 4 Neon");
    const neonZz = inspectCell(neon, neon.qualifyingTiers[0], "zhizhi");
    assert.equal(neonZz.data.items[0].layer, "observed");
    assert.equal(neonZz.data.items[1].layer, "layer1");
    assert.equal(neonZz.data.items[1].equivalent, null);
    assert.doesNotMatch(neonZz.tipHtml, /后台计权等效约|tt-equiv-line/);

    // 6. Agent Arena (index 1-decimal) & multi-donor SWE-sweep on GPT-6.2 Astra (xhigh), plus Claude Opus 5.6 Octathlon
    const astra62 = byName.get("GPT-6.2 Astra");
    const astra62AA = inspectCell(astra62, astra62.qualifyingTiers[0], "agent_arena");
    assert.equal(astra62AA.data.items[0].layer, "layer2");
    assert.equal(astra62AA.data.items[0].equivalent.formatted, method === "minmax" ? "1269.6" : "1269.3");
    assert.match(
      astra62AA.tipHtml,
      new RegExp(`后台计权等效约 <strong class="tt-equiv-val">${astra62AA.data.items[0].equivalent.formatted.replace(".", "\\.")}<\\/strong>`)
    );

    const astra62Swe = inspectCell(astra62, astra62.qualifyingTiers[0], "swesweep");
    assert.equal(astra62Swe.data.items[0].layer, "layer2");
    assert.equal(astra62Swe.data.items[0].donors.length, 2);
    assert.equal(astra62Swe.data.items[0].equivalent.formatted, method === "minmax" ? "12.0" : "11.9");

    const opus56 = byName.get("Claude Opus 5.6");
    const opus56Oct = inspectCell(opus56, opus56.qualifyingTiers[0], "octathlon");
    assert.match(opus56Oct.html, />—<\/td>/);
    assert.equal(opus56Oct.data.items[0].layer, "layer2");
    const opus56OctEq = opus56Oct.data.items[0].equivalent;
    assert.equal(opus56OctEq.formatted, method === "minmax" ? "90.3" : "92.9");
    if (method === "zscore") {
      assert.ok(Math.abs(api.calibratedZScore(opus56OctEq.raw, stats.octathlon) - opus56.qualifyingTiers[0].source.virtualZ[jOct]) < 1e-10);
    } else {
      assert.ok(Math.abs(api.minmaxScore(opus56OctEq.raw, stats.octathlon) - opus56.qualifyingTiers[0].source.virtualMM[jOct]) < 1e-10);
    }
  }

  // 7. arenaofbias_curated (unit: "elo") formats Layer 2 equivalent raw score as an integer
  const eloReg = structuredClone(registry);
  const astraEntry = [...eloReg.values()].find((e) => e.displayName === "GPT-6.3 Astra");
  delete astraEntry.tiers.get("max").arenaofbias_curated;
  for (const method of ["zscore", "minmax"]) {
    api.applyDefaultState();
    state.method = method;
    const eloRows = api.computeRows(eloReg, stats);
    const astraElo = eloRows.find((r) => r.displayName === "GPT-6.3 Astra");
    const res = inspectCell(astraElo, astraElo.qualifyingTiers[0], "arenaofbias_curated");
    assert.match(res.html, />—<\/td>/);
    assert.equal(res.data.items[0].layer, "layer2");
    const eq = res.data.items[0].equivalent;
    assert.ok(eq);
    assert.match(eq.formatted, /^\d+$/, `elo equivalent must format as integer, got ${eq.formatted}`);
    assert.equal(eq.formatted, String(Math.round(eq.raw)));
    assert.match(res.tipHtml, new RegExp(`后台计权等效约 <strong class="tt-equiv-val">${eq.formatted}<\\/strong>`));
  }
});

test("Layer 1 missing cells, zero-weight cells, and non-primary sub-rows expose NO equivalent score; all missing table cells stay clean '—'", () => {
  const { api, tooltipEl, tbodyEl } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();
  const benchmarks = api.getBenchmarks();
  const benchById = new Map(benchmarks.map((b, idx) => [b.id, { bench: b, idx }]));

  for (const method of ["zscore", "minmax"]) {
    api.applyDefaultState();
    state.method = method;
    const rows = api.computeRows(registry, stats);
    const byName = new Map(rows.map((r) => [r.displayName, r]));
    const astra = byName.get("GPT-6.3 Astra");
    const [astraMax, astraXhigh, astraMedium] = astra.qualifyingTiers;

    // 1. Layer 1 missing cell on primary tier: GPT-6.3 Astra (max) SWE-sweep (no eligible donor)
    {
      const { bench, idx } = benchById.get("swesweep");
      const tips = [];
      const html = api.renderBenchCell(bench, idx, null, {}, {}, true, tips, astraMax, astra.displayName, astraMax.displayLabel);
      assert.match(html, />—<\/td>/);
      const data = api.buildCellTooltipData(tips[0]);
      assert.equal(data.items[0].layer, "layer1");
      assert.equal(data.items[0].equivalent, null);
      api.showCellTooltip(tooltipEl, tips[0]);
      assert.match(tooltipEl.innerHTML, /无合格邻档/);
      assert.doesNotMatch(tooltipEl.innerHTML, /后台计权等效约|tt-equiv-line|10\.7/);
    }

    // 2. Full-missing Layer 1 zhizhi (no eligible donors on either sub-channel)
    {
      const layer1ZzRow = rows.find((r) => {
        const t = r.qualifyingTiers[0].source;
        const active = api.getScoringChannels(api.getActiveBenchmarks(api.getEnabledBenchmarks()));
        const jA = active.findIndex((c) => c.id === "zhizhi_agentic");
        const jR = active.findIndex((c) => c.id === "zhizhi_logic");
        return !t.obs[jA] && !t.obs[jR] && t.donors[jA].length === 0 && t.donors[jR].length === 0;
      });
      assert.ok(layer1ZzRow, "expected at least one live model with Layer 1 full-missing zhizhi");
      const { bench, idx } = benchById.get("zhizhi");
      const primary = layer1ZzRow.qualifyingTiers[0];
      const tips = [];
      const html = api.renderBenchCell(bench, idx, null, {}, {}, true, tips, primary, layer1ZzRow.displayName, primary.displayLabel);
      assert.match(html, />—<\/td>/);
      const data = api.buildCellTooltipData(tips[0]);
      assert.equal(data.items[0].layer, "layer1");
      assert.equal(data.items[1].layer, "layer1");
      assert.equal(data.items[0].equivalent, null);
      assert.equal(data.items[1].equivalent, null);
      api.showCellTooltip(tooltipEl, tips[0]);
      assert.doesNotMatch(tooltipEl.innerHTML, /后台计权等效约|tt-equiv-line/);
    }

    // 3. Expanded non-primary effort sub-rows MUST NOT expose equivalent scores even when donors exist
    {
      const { bench: tbBench, idx: tbIdx } = benchById.get("terminal_bench_41");
      const active = api.getScoringChannels(api.getActiveBenchmarks(api.getEnabledBenchmarks()));
      const jTb = active.findIndex((c) => c.id === "terminal_bench_41");
      assert.ok(astraXhigh.source.donors[jTb].length > 0, "xhigh has max as eligible TB 4.1 donor internally");
      assert.equal(api.getLayer2ChannelEquivalent(astraXhigh, jTb, "terminal_bench_41", tbBench, stats, method), null);
      const tips = [];
      const html = api.renderBenchCell(tbBench, tbIdx, null, {}, {}, false, tips, astraXhigh, astra.displayName, astraXhigh.displayLabel);
      assert.match(html, />—<\/td>/);
      const data = api.buildCellTooltipData(tips[0]);
      assert.equal(data.items[0].layer, "non-primary");
      assert.equal(data.items[0].equivalent, null);
      api.showCellTooltip(tooltipEl, tips[0]);
      assert.match(tooltipEl.innerHTML, /不单独计综合分/);
      assert.doesNotMatch(tooltipEl.innerHTML, /后台计权等效约|tt-equiv-line/);

      const { bench: aobBench, idx: aobIdx } = benchById.get("arenaofbias_curated");
      const jAob = active.findIndex((c) => c.id === "arenaofbias_curated");
      assert.ok(astraMedium.source.donors[jAob].length > 0, "medium has xhigh as eligible elo donor internally");
      assert.equal(api.getLayer2ChannelEquivalent(astraMedium, jAob, "arenaofbias_curated", aobBench, stats, method), null);
      const medTips = [];
      api.renderBenchCell(aobBench, aobIdx, null, {}, {}, false, medTips, astraMedium, astra.displayName, astraMedium.displayLabel);
      api.showCellTooltip(tooltipEl, medTips[0]);
      assert.doesNotMatch(tooltipEl.innerHTML, /后台计权等效约|tt-equiv-line/);
    }

    // 4. Zero-weight benchmark (arenaofbias_curated in science preset) exposes NO equivalent score
    {
      api.applyPreset("science");
      state.method = method;
      const sciRows = api.computeRows(registry, stats);
      const missingAobRow = sciRows.find((r) => r.scoresByBench.arenaofbias_curated === undefined);
      assert.ok(missingAobRow);
      const { bench: aobBench, idx: aobIdx } = benchById.get("arenaofbias_curated");
      const primary = missingAobRow.qualifyingTiers[0];
      const tips = [];
      api.renderBenchCell(aobBench, aobIdx, null, {}, {}, true, tips, primary, missingAobRow.displayName, primary.displayLabel);
      const data = api.buildCellTooltipData(tips[0]);
      assert.equal(data.items[0].layer, "inactive");
      assert.equal(data.items[0].equivalent, null);
      api.showCellTooltip(tooltipEl, tips[0]);
      assert.doesNotMatch(tooltipEl.innerHTML, /后台计权等效约|tt-equiv-line/);
      assert.match(tooltipEl.innerHTML, /权重为 0/);
    }

    // 5. Full rendered table (with expanded multi-effort sub-rows): EVERY missing cell strictly renders "—"
    api.applyDefaultState();
    state.method = method;
    state.expanded[astra.key] = true;
    api.renderTable();
    const missingTds = [...tbodyEl.innerHTML.matchAll(/<td class="cell-score missing[^"]*"[^>]*>([\s\S]*?)<\/td>/g)];
    assert.ok(missingTds.length > 0, "expected missing cells in rendered table");
    for (const m of missingTds) {
      assert.equal(m[1], "—", `every missing table cell must strictly render "—", got ${m[1]}`);
    }
    assert.doesNotMatch(tbodyEl.innerHTML, /~[0-9]/, "table body must never display ~predicted scores");
  }
});

test("Provider normalization maps Kimi/Moonshot and other lab aliases cleanly, and Kimi K3.2 Flash resolves to Moonshot AI with brand dot", () => {
  const { api, tbodyEl } = createAppHarness();

  // 1. Direct alias normalization and brand color resolution
  for (const raw of ["Kimi", "kimi", " KIMI ", "Moonshot", "moonshot", "Moonshot AI", "MoonshotAI"]) {
    assert.equal(api.normalizeVendorGroup(raw), "Moonshot AI", `expected ${JSON.stringify(raw)} -> Moonshot AI`);
    assert.equal(api.vendorColor(raw), api.VENDOR_COLORS["Moonshot AI"]);
    assert.equal(api.vendorColor(raw), "#1e293b");
  }
  const aliasCases = [
    ["Mistral AI", "Mistral"],
    ["SpaceXAI", "xAI"],
    ["Zhipu", "Z.ai"],
    ["Zhipu AI", "Z.ai"],
    ["Thinking Machines", "Thinking Machines Lab"],
    ["Reflection AI", "Reflection"],
    ["Nvidia", "NVIDIA"],
    ["inclusionAI", "InclusionAI"],
    ["ByteDance Seed", "ByteDance"],
    ["LongCat", "Meituan"],
    ["rednote hilab", "Xiaohongshu"],
  ];
  for (const [raw, expected] of aliasCases) {
    assert.equal(api.normalizeVendorGroup(raw), expected, `expected ${raw} -> ${expected}`);
  }

  // 2. Frontend resilience: even if raw upstream JSON has "Kimi", "Moonshot", "Mistral AI", or "Zhipu AI",
  //    buildUnifiedTable() and renderTable() normalize displayed vendor tags, dot colors, and filter chips.
  const benchIds = ["b0", "b1", "b2", "b3", "b4"];
  const benches = benchIds.map((id) => ({ id, name: id, default_weight: 10 }));
  const snapshot = { version: 1, channels: makeSyntheticLinearStats(benchIds) };
  const rawData = {
    b0: {
      status: "ok",
      models: [
        { model: "Kimi K3.2 Flash (max)", vendor: "Kimi", score: 50 },
        { model: "Mistral Large 4 (max)", vendor: "Mistral AI", score: 45 },
        { model: "GLM 5.4 (max)", vendor: "Zhipu AI", score: 48 },
      ],
    },
    b1: {
      status: "ok",
      models: [
        { model: "Kimi K3.2 Flash (max)", vendor: "Moonshot", score: 52 },
        { model: "Mistral Large 4 (max)", vendor: "Mistral", score: 46 },
        { model: "GLM 5.4 (max)", vendor: "Zhipu", score: 49 },
      ],
    },
    b2: {
      status: "ok",
      models: [
        { model: "Kimi K3.2 Flash (max)", vendor: "kimi", score: 51 },
        { model: "Mistral Large 4 (max)", vendor: "Mistral", score: 44 },
        { model: "GLM 5.4 (max)", vendor: "Z.ai", score: 47 },
      ],
    },
    b3: {
      status: "ok",
      models: [
        { model: "Kimi K3.2 Flash (max)", vendor: "", score: 53 },
        { model: "Mistral Large 4 (max)", vendor: "Mistral", score: 45 },
        { model: "GLM 5.4 (max)", vendor: "Z.ai", score: 48 },
      ],
    },
    b4: {
      status: "ok",
      models: [
        { model: "Kimi K3.2 Flash (max)", vendor: "Kimi", score: 54 },
        { model: "Mistral Large 4 (max)", vendor: "Mistral", score: 47 },
        { model: "GLM 5.4 (max)", vendor: "Z.ai", score: 50 },
      ],
    },
  };
  const { registry: synReg, stats: synStats } = api.loadFixture(benches, rawData, {}, snapshot);
  const synRows = api.computeRows(synReg, synStats);
  const synKimi = synRows.find((r) => r.displayName === "Kimi K3.2 Flash");
  const synMistral = synRows.find((r) => r.displayName === "Mistral Large 4");
  const synGlm = synRows.find((r) => r.displayName === "GLM 5.4");
  assert.equal(synKimi.vendor, "Moonshot AI");
  assert.equal(synMistral.vendor, "Mistral");
  assert.equal(synGlm.vendor, "Z.ai");

  api.renderTable();
  assert.match(
    tbodyEl.innerHTML,
    /background:#1e293b[\s\S]*?Kimi K3\.2 Flash[\s\S]*?<span class="vendor-tag" title="Moonshot AI">Moonshot AI<\/span>/
  );
  assert.doesNotMatch(tbodyEl.innerHTML, /<span class="vendor-tag"[^>]*>(?:Kimi|Mistral AI|Zhipu AI)<\/span>/);

  // 3. Live data verification: Kimi K3.2 Flash matches Kimi K3.1 Pro / Kimi K3, and no qualifying model
  //    has an un-normalized provider string or fallback grey dot (#94a3b8).
  const { registry: liveReg, stats: liveStats } = loadLiveFixture(api);
  const liveRows = api.computeRows(liveReg, liveStats);
  const byName = new Map(liveRows.map((r) => [r.displayName, r]));

  for (const name of ["Kimi K3.2 Flash", "Kimi K3.1 Pro", "Kimi K3"]) {
    const row = byName.get(name);
    assert.ok(row, `expected qualifying live row for ${name}`);
    assert.equal(row.vendor, "Moonshot AI", `${name} must display Moonshot AI`);
    assert.equal(api.vendorColor(row.vendor), "#1e293b", `${name} must use Moonshot AI black dot`);
  }
  for (const name of ["Mistral Large 4", "Mistral 5 Flash", "Mistral 5 Nano"]) {
    const row = byName.get(name);
    assert.ok(row, `expected qualifying live row for ${name}`);
    assert.equal(row.vendor, "Mistral");
    assert.equal(api.vendorColor(row.vendor), "#ea580c");
  }
  for (const row of liveRows) {
    assert.ok(row.vendor, `qualifying model ${row.displayName} must have a non-empty vendor`);
    assert.equal(
      row.vendor,
      api.normalizeVendorGroup(row.vendor),
      `qualifying model ${row.displayName} vendor ${row.vendor} must be normalized`
    );
    assert.notEqual(
      api.vendorColor(row.vendor),
      "#94a3b8",
      `qualifying model ${row.displayName} (${row.vendor}) must have a dedicated provider dot color`
    );
  }
});

test("InvMonoSpline: C∞ monotonicity, linear tail asymptotes, basis partition, and machine-precision Newton round-trip", () => {
  const { api } = createAppHarness();
  const { stats } = loadLiveFixture(api);
  const channels = api.getScoringChannels(api.getBenchmarks());

  // 1. Basis partition of unity sum_m phi_m(t) === t across extreme tails without cancellation
  const knots = [0.0, 1.15];
  const smooth = 0.35;
  for (const t of [-1e6, -500, -10, -1.5, 0, 0.575, 1.15, 3.5, 500, 1e6]) {
    const phi = api.monoSplineBasis(t, knots, smooth);
    const sum = phi.reduce((a, b) => a + b, 0);
    assert.ok(
      Math.abs(sum - t) <= 1e-11 * Math.max(1, Math.abs(t)),
      `basis partition failed at t=${t}: sum=${sum}`
    );
  }

  // 2. Synthetic curved spline: strict monotonicity, bounded C∞ derivative, exact linear tails, and <1e-12 round-trip
  const synth = { knots: [0.0, 1.15], smooth: 0.35, b0: 1.75, slopes: [3.2, 1.4, 0.65] };
  const sMin = Math.min(...synth.slopes);
  const sMax = Math.max(...synth.slopes);
  let prevY = -Infinity;
  for (const t of [-500, -25, -3.5, -1, -0.2, 0, 0.4, 1.15, 2.0, 3.5, 25, 500]) {
    const y = api.evalMonoSpline(t, synth);
    const d = api.derivMonoSpline(t, synth);
    assert.ok(Number.isFinite(y) && y > prevY, `strictly increasing at t=${t}`);
    assert.ok(d >= sMin - 1e-12 && d <= sMax + 1e-12, `derivative in [sMin, sMax] at t=${t}: ${d}`);
    // Finite-difference derivative matches analytic derivative
    const eps = 1e-6;
    const fd = (api.evalMonoSpline(t + eps, synth) - api.evalMonoSpline(t - eps, synth)) / (2 * eps);
    assert.ok(Math.abs(fd - d) < 1e-6, `analytic vs numeric derivative mismatch at t=${t}: ${d} vs ${fd}`);
    const tBack = api.invertMonoSpline(y, synth);
    assert.ok(
      Math.abs(tBack - t) < 1e-12 * Math.max(1, Math.abs(t)),
      `Newton round-trip failed at t=${t}: got ${tBack}`
    );
    prevY = y;
  }
  // Linear tail asymptotes: derivative approaches slopes[0] as t -> -∞ and slopes[2] as t -> +∞
  assert.ok(Math.abs(api.derivMonoSpline(-50, synth) - synth.slopes[0]) < 1e-12);
  assert.ok(Math.abs(api.derivMonoSpline(50, synth) - synth.slopes[2]) < 1e-12);

  // 3. All 11 live v3 channels: g(g^-1(y)) === y AND raw -> calibratedZScore -> zToClippedRaw round-trip
  for (const ch of channels) {
    const s = stats[ch.id];
    assert.ok(s.spline, `v3 channel ${ch.id} must have spline`);
    assert.deepEqual(s.spline.knots, [0, 1.15]);
    assert.equal(s.spline.smooth, 0.35);
    assert.equal(s.spline.slopes.length, 3);
    assert.ok(s.spline.slopes.every((sl) => Number.isFinite(sl) && sl > 0));
    for (const z of [-3.0, -1.5, -0.5, 0.0, 0.7, 1.15, 1.8, 2.5, 3.0]) {
      const y = api.evalChannelLink(z, s);
      const zBack = api.invertChannelLink(y, s);
      assert.ok(Math.abs(zBack - z) < 1e-12, `${ch.id} spline round-trip failed at z=${z}: ${zBack}`);
      const yBack = api.evalChannelLink(zBack, s);
      assert.ok(Math.abs(yBack - y) < 1e-12 * Math.max(1, Math.abs(y)), `${ch.id} g(g^-1(y)) mismatch`);
    }
    // Raw interior round-trip across [min, max]
    for (const frac of [0.15, 0.35, 0.5, 0.7, 0.85, 0.95]) {
      const raw = s.min + frac * (s.max - s.min);
      const z = api.calibratedZScore(raw, s);
      if (Math.abs(z) < 3.49) {
        const rawBack = api.zToClippedRaw(z, s);
        assert.ok(
          Math.abs(rawBack - raw) < 1e-9 * Math.max(1, Math.abs(raw)),
          `${ch.id} raw->z->raw round-trip mismatch at raw=${raw}: got ${rawBack}`
        );
      }
    }
  }
});

test("Stage 2 ridge-prior fix eliminates downward range-restriction bias when sd(theta_obs) < 1", () => {
  const { api } = createAppHarness();
  // Range-restricted channel observed only on models with sd(theta) = 0.5 and exact true slope a = 4.0:
  // varT = n * 0.25, varY = n * 4.0, covTY = n * 1.0 => olsA = 4.0, sd(Y) = 2.0, sd(Y)/sd(theta) = 4.0.
  // Old buggy prior (marginalSd = 2.0) shrunk a toward 2.0 (giving 3.80 for n=27, 3.40 for n=7);
  // fixed prior (sd(Y)/sd(theta) = 4.0) stays identically unbiased at 4.0!
  for (const sw of [7, 15, 25]) {
    const varT = sw * 0.25;
    const varY = sw * 4.0;
    const covTY = sw * 1.0;
    const fixedSlope = api.computeRidgeShrunkSlope(covTY, varT, varY, sw, 3.0);
    assert.ok(Math.abs(fixedSlope - 4.0) < 1e-12, `fixed prior must stay at 4.0 for sw=${sw}, got ${fixedSlope}`);
    const oldBuggySlope = (sw / (sw + 3.0)) * 4.0 + (3.0 / (sw + 3.0)) * Math.sqrt(varY / sw);
    assert.ok(fixedSlope - oldBuggySlope > 0.2, `fixed prior should eliminate range-restriction bias vs old ${oldBuggySlope}`);
  }
  assert.equal(api.computeRidgeShrunkSlope(1, 0, 1, 10), null);
  assert.equal(api.computeRidgeShrunkSlope(1, 1, 1, 0), null);

  // End-to-end check inside computeStatsByBenchmark on a noiseless synthetic dataset where one channel
  // is range-restricted to the top half of models (sd(theta_obs) ≈ 0.5): recovered slope must stay close to truth.
  const bIds = ["b0", "b1", "b2", "restricted"];
  const benches = bIds.map((id) => ({ id, name: id, default_weight: 10 }));
  const data = Object.fromEntries(bIds.map((id) => [id, { status: "ok", models: [] }]));
  const n = 24;
  for (let i = 0; i < n; i += 1) {
    const th = -1.7 + (3.4 * i) / (n - 1);
    const name = `M${i}`;
    data.b0.models.push({ model: name, vendor: "T", score: 50 + 15 * th });
    data.b1.models.push({ model: name, vendor: "T", score: 50 + 15 * th });
    data.b2.models.push({ model: name, vendor: "T", score: 50 + 15 * th });
    if (i >= n / 2) {
      data.restricted.models.push({ model: name, vendor: "T", score: 50 + 15 * th });
    }
  }
  const { stats: synStats } = api.loadFixture(benches, data, {});
  // On the range-restricted channel, z(50 + 15*th) must align closely with b0's z at the same score
  for (const score of [55, 65, 75]) {
    const zFull = api.calibratedZScore(score, synStats.b0);
    const zRestr = api.calibratedZScore(score, synStats.restricted);
    assert.ok(
      Math.abs(zRestr - zFull) < 0.05,
      `range-restricted calibration drifted at score=${score}: full=${zFull}, restr=${zRestr}`
    );
  }
});

test("Pseudo-Huber μ + discounted L2-in-μ: outlier resistance, strict monotonicity, zero circularity, and observed-only tie-breaking", () => {
  const { api } = createAppHarness();
  const obs = new Uint8Array([1, 1, 1, 1, 1, 0]);
  const prec = [10, 10, 10, 10, 10, 10];
  const baseZ = new Float64Array([2.0, 2.0, 2.0, 2.0, 2.0, 0]);

  // 1. Outlier resistance: a single +1.5σ outlier lifts Pseudo-Huber μ far less than linear mean (+0.30σ)
  const outlierZ = new Float64Array([2.0, 2.0, 2.0, 2.0, 3.5, 0]);
  const linMu = api.computeMleFromArrays(obs, outlierZ, prec, -1).theta;
  const phMu = api.computePseudoHuberMu(obs, outlierZ, prec, -1).theta;
  assert.ok(Math.abs(linMu - 2.3) < 1e-12);
  assert.ok(phMu > 2.0 && phMu < 2.12, `Pseudo-Huber should suppress +1.5σ outlier leverage: got ${phMu}`);

  // 2. Strict monotonicity everywhere (even far into the outlier tail: ∂μ/∂z_k > 0)
  let prev = api.computePseudoHuberMu(obs, baseZ, prec, -1).theta;
  for (const zOut of [2.1, 2.5, 3.0, 3.5, 5.0, 10.0]) {
    const zArr = new Float64Array([2.0, 2.0, 2.0, 2.0, zOut, 0]);
    const next = api.computePseudoHuberMu(obs, zArr, prec, -1).theta;
    assert.ok(next > prev, `Pseudo-Huber μ must be strictly increasing at zOut=${zOut}: ${prev} -> ${next}`);
    prev = next;
  }

  // 3. Zero circularity & discounted L2-in-μ monotonicity:
  //    Target `max` observes {a,b,c,d,e}, misses {x, y}. Donor `xhigh` observes {x,a,b,c,d,e} (misses y).
  //    - Raising donor's SHARED channel (e.g. a, b) must NOT change max's donors, max.mle, or max.virtualZ!
  //    - Raising donor's REAL OBSERVED score on max's MISSING channel (x) strictly increases max.mle AND max.virtualZ[y] (Layer 1)!
  const chIds = ["x", "y", "a", "b", "c", "d", "e"];
  const channels = makeChannels(chIds);
  const stats = makeSyntheticLinearStats(chIds);
  const ep = { low: -0.8, medium: -0.45, high: -0.23, xhigh: -0.11, max: 0 };
  const makeTier = (xDonor, aDonor) => {
    const reg = makeSyntheticRegistry([
      {
        key: "m",
        tiers: {
          max: scoresFromZ({ a: 2.0, b: 2.0, c: 2.0, d: 2.0, e: 2.0 }),
          xhigh: scoresFromZ({ x: xDonor, a: aDonor, b: 1.8, c: 1.8, d: 1.8, e: 1.8 }),
        },
      },
    ]);
    return api.buildImputationModel(reg, stats, channels, ep).tierMap.get("m\0max");
  };

  const t0 = makeTier(2.5, 1.8);
  const tSharedChanged = makeTier(2.5, 3.4); // huge +1.6σ jump on donor's shared channel `a`
  assert.equal(tSharedChanged.mle, t0.mle, "donor shared channel must not change target μ (zero circularity)");
  assert.equal(tSharedChanged.virtualZ[0], t0.virtualZ[0]);
  assert.equal(tSharedChanged.virtualZ[1], t0.virtualZ[1]);
  assert.equal(t0.obsOnlyMu, 2.0);
  assert.ok(t0.mle > 2.0, "high L2 donor x=2.5 (+0.11 lift) must lift target μ above obsOnlyMu=2.0");

  const tDonorRaised = makeTier(2.9, 1.8);
  assert.ok(tDonorRaised.mle > t0.mle, "raising donor real observed score on missing channel must strictly raise μ");
  assert.ok(tDonorRaised.virtualZ[0] > t0.virtualZ[0], "Layer-2 cell must strictly increase");
  assert.ok(tDonorRaised.virtualZ[1] > t0.virtualZ[1], "Layer-1 cell (y) must strictly increase via L2-informed μ");
  // Discounted precision check: donor x contributes strictly LESS to μ than an own observed score at the same z
  const regOwnObs = makeSyntheticRegistry([
    { key: "m", tiers: { max: scoresFromZ({ x: 2.61, a: 2.0, b: 2.0, c: 2.0, d: 2.0, e: 2.0 }) } },
  ]);
  const tOwnObs = api.buildImputationModel(regOwnObs, stats, channels, ep).tierMap.get("m\0max");
  assert.ok(t0.mle < tOwnObs.mle, `discounted L2 donor μ (${t0.mle}) must weigh less than own observed (${tOwnObs.mle})`);
});

test("validateCalibration v3 schema requires valid strictly monotone spline and freezes nested arrays", () => {
  const { api } = createAppHarness();
  const { stats } = loadLiveFixture(api);
  const snapshot = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config/calibration.json"), "utf8"));
  assert.equal(snapshot.version, 3);

  const validated = api.validateCalibration(structuredClone(snapshot));
  for (const ch of api.getScoringChannels(api.getBenchmarks())) {
    const sp = validated[ch.id].spline;
    assert.ok(sp && Object.isFrozen(sp));
    assert.ok(Object.isFrozen(sp.knots) && Object.isFrozen(sp.slopes));
  }

  // Version >= 3 rejects missing or malformed spline
  const badSplines = [
    undefined,
    null,
    { knots: [], smooth: 0.35, b0: 0, slopes: [1] },
    { knots: [1.15, 0.0], smooth: 0.35, b0: 0, slopes: [1, 1, 1] }, // not strictly increasing
    { knots: [0.0, 0.0], smooth: 0.35, b0: 0, slopes: [1, 1, 1] },  // duplicate knot
    { knots: [0.0, 1.15], smooth: 0, b0: 0, slopes: [1, 1, 1] },   // smooth <= 0
    { knots: [0.0, 1.15], smooth: 0.35, b0: Number.NaN, slopes: [1, 1, 1] },
    { knots: [0.0, 1.15], smooth: 0.35, b0: 0, slopes: [1, 1] },   // wrong slope count
    { knots: [0.0, 1.15], smooth: 0.35, b0: 0, slopes: [1, 0, 1] },// non-positive slope
    { knots: [0.0, 1.15], smooth: 0.35, b0: 0, slopes: [1, -0.5, 1] },
  ];
  for (const badSp of badSplines) {
    const copy = structuredClone(snapshot);
    if (badSp === undefined) delete copy.channels.hle_diamond.spline;
    else copy.channels.hle_diamond.spline = badSp;
    assert.throws(() => api.validateCalibration(copy), /hle_diamond/, `should reject invalid spline ${JSON.stringify(badSp)}`);
  }

  // Version < 3 remains backward-compatible without spline
  const v2Copy = structuredClone(snapshot);
  v2Copy.version = 2;
  for (const ch of Object.values(v2Copy.channels)) delete ch.spline;
  assert.doesNotThrow(() => api.validateCalibration(v2Copy));
});

test("Composite tooltip baseline reflects true own-tier-only score and baseline + delta === unbounded", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  const state = api.getState();

  for (const method of ["zscore", "minmax"]) {
    api.applyDefaultState();
    state.method = method;
    const rows = api.computeRows(registry, stats);
    for (const row of rows) {
      const primary = row.qualifyingTiers[0];
      const account = api.buildCompositeTooltipData(primary);
      assert.ok(
        Math.abs(account.baseline + account.delta - primary.unbounded) < 1e-10,
        `${method} ${row.displayName}: baseline(${account.baseline}) + delta(${account.delta}) != unbounded(${primary.unbounded})`
      );
      if (account.neighbor === 0) {
        assert.ok(Math.abs(account.delta) < 1e-12, `${row.displayName} with no donors must have delta === 0`);
      }
    }
    // Claude Opus 5.6 (max) has high Octathlon xhigh donor (89.9) lifting both Octathlon and Layer-1 μ => positive delta
    const opus56 = rows.find((r) => r.displayName === "Claude Opus 5.6");
    const opusAcc = api.buildCompositeTooltipData(opus56.qualifyingTiers[0]);
    assert.ok(opusAcc.neighbor > 0.10, "Opus 5.6 must show Octathlon neighbor weight share");
    assert.ok(opusAcc.delta > 0.2, `Opus 5.6 Octathlon 89.9 donor should give positive neighbor delta (${method}), got ${opusAcc.delta}`);
  }
});

test("Live v3 calibration fixes Opus 5.6 vs Fable 5.2 inversion, compresses frontier residuals, and cuts Hide-Comp3 LSO bias > 65%", () => {
  const { api } = createAppHarness();
  const { registry, stats } = loadLiveFixture(api);
  api.applyDefaultState();
  const rows = api.sortRows(api.computeRows(registry, stats), stats);
  const byName = new Map(rows.map((r) => [r.displayName, r]));

  // 1. Live top-3 ordering under 综合推荐 (Z-Score)
  const astra63 = byName.get("GPT-6.3 Astra");
  const opus56 = byName.get("Claude Opus 5.6");
  const fable52 = byName.get("Claude Fable 5.2");
  assert.ok(astra63 && opus56 && fable52);
  assert.equal(rows[0].displayName, "GPT-6.3 Astra");
  assert.equal(rows[1].displayName, "Claude Opus 5.6");
  assert.equal(rows[2].displayName, "Claude Fable 5.2");
  assert.ok(opus56.composite - fable52.composite > 0.3, `Expected Opus 5.6 > Fable 5.2 by >0.3 pts, got ${opus56.composite - fable52.composite}`);

  // 2. Per-channel frontier residuals E[z - μ_LOO | μ_LOO > 1.5] on the 4 previously distorted core channels
  const active = api.getActiveBenchmarks(api.getEnabledBenchmarks());
  const channels = api.getScoringChannels(active);
  const prec = channels.map((c) => 1 / (stats[c.id].tauLOO ** 2));
  for (const chId of ["frontiercode_2_0", "hle_diamond", "terminal_bench_41", "terminal_bench_science_01"]) {
    const j = channels.findIndex((c) => c.id === chId);
    const res = [];
    for (const r of rows) {
      const t = r.qualifyingTiers[0].source;
      if (!t.obs[j]) continue;
      const muLoo = api.computePseudoHuberMu(t.obs, t.z, prec, j).theta;
      if (muLoo > 1.5) res.push(t.z[j] - muLoo);
    }
    const meanRes = res.reduce((a, b) => a + b, 0) / res.length;
    assert.ok(
      Math.abs(meanRes) < 0.08,
      `${chId} frontier residual E[z - μ_LOO | >1.5] should be < 0.08σ under v3, got ${meanRes.toFixed(4)}`
    );
  }

  // 3. Leave-subset-out bias reduction on Hide Comp3 = {terminal_bench_41, frontiercode_2_0, hle_diamond}
  //    (v2 baseline on Fr13: mean bias = +1.555 pts, RMSE = 2.021 pts; v3 must stay < +0.50 bias / < 0.70 RMSE)
  const fr13 = new Set([
    "GPT-6.3 Astra", "Claude Fable 5.2", "Claude Opus 5.6", "GPT-6.2 Astra",
    "Claude Sonnet 5.6", "Gemini 4 Neon", "Claude Opus 5.5", "GPT-6 Astra",
    "GPT-6.2 Sol", "Gemini 4 Carbon", "Gemini 4 Helium", "Claude Sonnet 5.5", "GPT-6.1 Sol",
  ]);
  const hideComp3 = new Set(["terminal_bench_41", "frontiercode_2_0", "hle_diamond"]);
  const scoring = api.scoringWeights(channels);
  const shifts = [];
  for (const r of rows) {
    if (!fr13.has(r.displayName)) continue;
    const t0 = r.qualifyingTiers[0].source;
    if (![...hideComp3].every((id) => id in t0.scoresByBench)) continue;
    const entry = registry.get(r.key);
    const maskedTiers = new Map();
    for (const [eff, sc] of entry.tiers) {
      const copy = {};
      for (const [k, v] of Object.entries(sc)) if (!hideComp3.has(k)) copy[k] = v;
      maskedTiers.set(eff, copy);
    }
    const maskedReg = new Map([[r.key, { ...entry, tiers: maskedTiers }]]);
    const maskedMod = api.buildImputationModel(maskedReg, stats, channels);
    const maskedTier = maskedMod.tierMap.get(`${r.key}\0${r.winningEffort}`);
    const maskedComp = api.scoreTier(maskedTier, scoring).composite;
    shifts.push(maskedComp - r.composite);
  }
  assert.ok(shifts.length >= 10, `expected >= 10 Fr13 models with Comp3 observed, got ${shifts.length}`);
  const meanBias = shifts.reduce((a, b) => a + b, 0) / shifts.length;
  const rmse = Math.sqrt(shifts.reduce((a, b) => a + b * b, 0) / shifts.length);
  assert.ok(Math.abs(meanBias) < 0.5, `Hide-Comp3 Fr13 mean bias must be < 0.50 pts (v2 was +1.555), got ${meanBias.toFixed(3)}`);
  assert.ok(rmse < 0.7, `Hide-Comp3 Fr13 RMSE must be < 0.70 pts (v2 was 2.021), got ${rmse.toFixed(3)}`);

  // 4. Exhaustive donor-cell monotonicity across all 61 primary tiers in both Z-Score and Min-Max
  let donorChecks = 0;
  for (const method of ["zscore", "minmax"]) {
    api.applyDefaultState();
    api.getState().method = method;
    const methodScoring = api.scoringWeights(channels);
    const mRows = api.computeRows(registry, stats);
    for (const r of mRows) {
      const entry = registry.get(r.key);
      const t0 = r.qualifyingTiers[0].source;
      for (let j = 0; j < channels.length; j += 1) {
        const ch = channels[j];
        for (const d of (t0.donors[j] || [])) {
          donorChecks += 1;
          const delta = Math.max(0.5, 0.01 * (stats[ch.id].max - stats[ch.id].min));
          const modTiers = new Map();
          for (const [eff, sc] of entry.tiers) {
            const copy = { ...sc };
            if (eff === d.effort) copy[ch.id] += delta;
            modTiers.set(eff, copy);
          }
          const mReg = new Map([[r.key, { ...entry, tiers: modTiers }]]);
          const mt = api.buildImputationModel(mReg, stats, channels).tierMap.get(`${r.key}\0${r.winningEffort}`);
          const mc = api.scoreTier(mt, methodScoring).composite;
          assert.ok(mt.mle >= t0.mle - 1e-12, `${method} ${r.displayName} donor ${d.effort}.${ch.id} decreased mu`);
          assert.ok(mt.virtualZ[j] >= t0.virtualZ[j] - 1e-12, `${method} ${r.displayName} donor ${d.effort}.${ch.id} decreased virtualZ`);
          assert.ok(mc >= r.composite - 1e-12, `${method} ${r.displayName} donor ${d.effort}.${ch.id} decreased composite`);
        }
      }
    }
  }
  assert.ok(donorChecks >= 80, `expected >= 80 live donor perturbations across Z-Score & Min-Max, got ${donorChecks}`);
});

test("Performance: fixed-scale cached slider drags stay < 0.05 ms", () => {
  const { api } = createAppHarness();
  const { registry, stats: calStats } = loadLiveFixture(api);

  // Warm cache & JIT
  for (let i = 0; i < 500; i += 1) {
    api.getState().weights.terminal_bench_41 = (i % 30) + 1;
    api.computeRows(registry, calStats);
  }
  const iterations = 2000;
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
