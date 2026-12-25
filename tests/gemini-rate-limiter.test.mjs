import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadRateLimiterModule() {
  const fullPath = path.resolve("lib/gemini-rate-limiter.ts");
  const source = fs.readFileSync(fullPath, "utf-8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const wrapper = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`,
    { filename: fullPath }
  );
  wrapper(mod.exports, require, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

function createFakeStore(rl, initialMonoMs = 1_000_000, initialWallMs = Date.UTC(2026, 0, 15, 20, 0, 0)) {
  let monoMs = initialMonoMs;
  let wallMs = initialWallMs;
  const store = rl.createInitialRateLimiterStore();
  store.getNowMs = () => monoMs;
  store.getWallClockMs = () => wallMs;
  return {
    store,
    advanceMono(deltaMs) {
      monoMs += deltaMs;
      wallMs += deltaMs;
    },
    setWall(nextWallMs) {
      wallMs = nextWallMs;
    },
    getMono: () => monoMs,
    getWall: () => wallMs,
  };
}

function makeConfig(overrides = {}) {
  return {
    maxRpm: null,
    maxTpm: null,
    maxRpd: null,
    maxRetries: 2,
    projectPartitionId: null,
    ocrFallbackInputTokens: null,
    ...overrides,
  };
}

test("RPM sliding window enforces maxRpm, computes exact waitMs, expires after 60s, and rolls back on cancel", () => {
  const rl = loadRateLimiterModule();
  const { store, advanceMono } = createFakeStore(rl);
  const partitionKey = rl.resolveQuotaPartition("fp-rpm", "gemini-flash-lite-latest").key;
  const config = makeConfig({ maxRpm: 2 });

  const r1 = rl.tryReserveRateBudget(store, partitionKey, config, 100);
  assert.equal(r1.allowed, true);
  r1.reservation.markDispatched();

  advanceMono(10_000);
  const r2 = rl.tryReserveRateBudget(store, partitionKey, config, 100);
  assert.equal(r2.allowed, true);

  // 3rd request within 60s window is blocked by RPM with waitMs = 60_000 - 10_000 = 50_000ms
  const r3 = rl.tryReserveRateBudget(store, partitionKey, config, 100);
  assert.equal(r3.allowed, false);
  assert.equal(r3.reason, "RPM");
  assert.equal(r3.waitMs, 50_000);

  // Cancelling r2 before dispatch frees a slot immediately and updates rollback counters
  r2.reservation.cancelBeforeDispatch();
  assert.equal(store.counters.tokenReservationRollbackCount, 1);

  const r3AfterCancel = rl.tryReserveRateBudget(store, partitionKey, config, 100);
  assert.equal(r3AfterCancel.allowed, true);
  r3AfterCancel.reservation.markDispatched();

  // Advancing 50_001ms expires r1 (at t=0), freeing 1 RPM slot while r3AfterCancel (at t=10s) remains active
  advanceMono(50_001);
  const avail = rl.inspectRateLimitAvailability(store, partitionKey, config, 100);
  assert.equal(avail.allowed, true);
});

test("TPM sliding window enforces rolling token budget, detects oversize single requests, and frees space chronologically", () => {
  const rl = loadRateLimiterModule();
  const { store, advanceMono } = createFakeStore(rl);
  const partitionKey = rl.resolveQuotaPartition("fp-tpm", "gemini-flash-lite-latest").key;
  const config = makeConfig({ maxTpm: 1000 });

  // Single request larger than maxTpm fails fast with exceedsWindowCapacity
  const oversize = rl.inspectRateLimitAvailability(store, partitionKey, config, 1001);
  assert.equal(oversize.allowed, false);
  assert.equal(oversize.reason, "TPM");
  assert.equal(oversize.exceedsWindowCapacity, true);

  // Reserve 400 tokens at t=0, then 500 tokens at t=15_000 -> total 900/1000
  const r1 = rl.tryReserveRateBudget(store, partitionKey, config, 400);
  assert.equal(r1.allowed, true);
  advanceMono(15_000);
  const r2 = rl.tryReserveRateBudget(store, partitionKey, config, 500);
  assert.equal(r2.allowed, true);

  // Requesting 300 tokens needs 900 + 300 = 1200 > 1000.
  // Expiring r1 (400 tokens at t=0) reduces total to 500 + 300 = 800 <= 1000 -> wait = 60_000 - 15_000 = 45_000ms.
  const blocked300 = rl.inspectRateLimitAvailability(store, partitionKey, config, 300);
  assert.equal(blocked300.allowed, false);
  assert.equal(blocked300.reason, "TPM");
  assert.equal(blocked300.waitMs, 45_000);

  // Requesting 600 tokens requires BOTH r1 and r2 to expire -> wait until r2 expires = 60_000ms.
  const blocked600 = rl.inspectRateLimitAvailability(store, partitionKey, config, 600);
  assert.equal(blocked600.allowed, false);
  assert.equal(blocked600.reason, "TPM");
  assert.equal(blocked600.waitMs, 60_000);

  // Advance past r1 expiry (+45_001ms -> t=60_001ms): 300 tokens now succeeds!
  advanceMono(45_001);
  const r3 = rl.tryReserveRateBudget(store, partitionKey, config, 300);
  assert.equal(r3.allowed, true);
});

test("RPD guard aligns with America/Los_Angeles calendar day and resets cleanly across Pacific midnight & DST", () => {
  const rl = loadRateLimiterModule();

  // Winter PST (UTC-8): 07:59:59Z is 23:59:59 PT (previous day); 08:00:00Z is 00:00:00 PT (new day)
  const beforePstMidnight = Date.UTC(2026, 0, 15, 7, 59, 59);
  const atPstMidnight = Date.UTC(2026, 0, 15, 8, 0, 0);
  assert.equal(rl.getPacificDayKey(beforePstMidnight), "2026-01-14");
  assert.equal(rl.getPacificDayKey(atPstMidnight), "2026-01-15");
  assert.equal(rl.msUntilNextPacificMidnight(beforePstMidnight), 1000);

  // Summer PDT (UTC-7): 06:59:59Z is 23:59:59 PT; 07:00:00Z is 00:00:00 PT
  const beforePdtMidnight = Date.UTC(2026, 6, 15, 6, 59, 59);
  const atPdtMidnight = Date.UTC(2026, 6, 15, 7, 0, 0);
  assert.equal(rl.getPacificDayKey(beforePdtMidnight), "2026-07-14");
  assert.equal(rl.getPacificDayKey(atPdtMidnight), "2026-07-15");
  assert.equal(rl.msUntilNextPacificMidnight(beforePdtMidnight), 1000);

  // DST transitions in 2026:
  // Spring Forward (2026-03-08): 23-hour day in America/Los_Angeles
  const springStart = Date.UTC(2026, 2, 8, 8, 0, 0); // 2026-03-08 00:00:00 PST
  assert.equal(rl.msUntilNextPacificMidnight(springStart), 23 * 60 * 60 * 1000);

  // Fall Back (2026-11-01): 25-hour day in America/Los_Angeles
  const fallStart = Date.UTC(2026, 10, 1, 7, 0, 0); // 2026-11-01 00:00:00 PDT
  assert.equal(rl.msUntilNextPacificMidnight(fallStart), 25 * 60 * 60 * 1000);

  // RPD enforcement and automatic reset at midnight PT
  const { store, setWall, advanceMono } = createFakeStore(rl, 500_000, Date.UTC(2026, 0, 15, 7, 59, 30));
  const partitionKey = rl.resolveQuotaPartition("fp-rpd", "gemini-flash-lite-latest").key;
  const config = makeConfig({ maxRpd: 2 });

  assert.equal(rl.tryReserveRateBudget(store, partitionKey, config, 50).allowed, true);
  assert.equal(rl.tryReserveRateBudget(store, partitionKey, config, 50).allowed, true);

  const blocked = rl.tryReserveRateBudget(store, partitionKey, config, 50);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "RPD");
  assert.equal(blocked.waitMs, 30_000);

  // Cross Pacific midnight (only 31 seconds later — NOT 24 hours later!)
  advanceMono(31_000);
  setWall(Date.UTC(2026, 0, 15, 8, 0, 1));

  const afterMidnight = rl.tryReserveRateBudget(store, partitionKey, config, 50);
  assert.equal(afterMidnight.allowed, true);
  const diag = rl.peekRateLimiterDiagnostics(store, "fp-rpd", "gemini-flash-lite-latest");
  assert.equal(diag.currentRpdDayKey, "2026-01-15");
  assert.equal(diag.dailyRequests, 1);
});

test("Adaptive cooldown backs off exponentially, respects provider Retry-After, and resets after outbound success", () => {
  const rl = loadRateLimiterModule();
  const { store, advanceMono } = createFakeStore(rl);
  const partitionKey = rl.resolveQuotaPartition("fp-cd", "gemini-flash-lite-latest").key;
  const config = makeConfig({ maxRpm: 100 });

  // 1st transient 429 -> 2000ms activation
  const c1 = rl.recordTransientRateLimitCooldownWithMeta(store, partitionKey);
  assert.equal(c1.action, "activated");
  assert.equal(c1.durationMs, rl.ADAPTIVE_COOLDOWN_BASE_MS);

  const blocked1 = rl.inspectRateLimitAvailability(store, partitionKey, config, 50);
  assert.equal(blocked1.allowed, false);
  assert.equal(blocked1.reason, "COOLDOWN");
  assert.equal(blocked1.waitMs, 2000);

  // 2nd consecutive 429 -> extends to 4000ms
  const c2 = rl.recordTransientRateLimitCooldownWithMeta(store, partitionKey);
  assert.equal(c2.action, "extended");
  assert.equal(c2.durationMs, 4000);

  // Explicit longer Retry-After (15_000ms) overrides exponential backoff
  const c3 = rl.recordTransientRateLimitCooldownWithMeta(store, partitionKey, 15_000);
  assert.equal(c3.action, "extended");
  assert.equal(c3.durationMs, 15_000);

  // Shorter Retry-After (3_000ms) while 15_000ms cooldown is active leaves cooldown unchanged
  const c4 = rl.recordTransientRateLimitCooldownWithMeta(store, partitionKey, 3_000);
  assert.equal(c4.action, "unchanged");
  assert.equal(c4.durationMs, 15_000);

  // Advance past cooldown & record outbound success -> resets consecutiveTransient429s to 0
  advanceMono(15_001);
  assert.equal(rl.inspectRateLimitAvailability(store, partitionKey, config, 50).allowed, true);
  rl.recordPartitionOutboundSuccess(store, partitionKey);

  // Next transient 429 starts fresh at base 2000ms again
  const cFresh = rl.recordTransientRateLimitCooldownWithMeta(store, partitionKey);
  assert.equal(cFresh.action, "activated");
  assert.equal(cFresh.durationMs, rl.ADAPTIVE_COOLDOWN_BASE_MS);

  // Repeated 429s never exceed MAX_ADAPTIVE_COOLDOWN_MS (60s)
  let last = cFresh;
  for (let i = 0; i < 10; i += 1) {
    last = rl.recordTransientRateLimitCooldownWithMeta(store, partitionKey);
  }
  assert.equal(last.durationMs, rl.MAX_ADAPTIVE_COOLDOWN_MS);
  assert.equal(store.counters.cooldownActivations, 2);
  assert.ok(store.counters.cooldownExtensions >= 5);
});

test("Token reconciliation updates TPM budget with actual promptTokenCount, handles missing metadata & failures, and stays read-only on peek", () => {
  const rl = loadRateLimiterModule();
  const { store } = createFakeStore(rl);
  const partitionKey = rl.resolveQuotaPartition("fp-rec", "gemini-flash-lite-latest").key;
  const config = makeConfig({ maxTpm: 1000 });

  // Reserve 800 estimated tokens -> leaves only 200 TPM
  const r1 = rl.tryReserveRateBudget(store, partitionKey, config, 800);
  assert.equal(r1.allowed, true);
  assert.equal(rl.inspectRateLimitAvailability(store, partitionKey, config, 500).allowed, false);

  // Before reconciliation, activeTokenReservations is 800
  const diagBefore = rl.peekRateLimiterDiagnostics(store, "fp-rec", "gemini-flash-lite-latest");
  assert.equal(diagBefore.activeTokenReservations, 800);
  assert.equal(diagBefore.outstandingReservationCount, 1);

  // Reconcile with lower actual promptTokenCount (200) -> frees 600 TPM immediately!
  r1.reservation.reconcileActual({ promptTokenCount: 200 });
  assert.equal(rl.inspectRateLimitAvailability(store, partitionKey, config, 500).allowed, true);

  // Second reservation reconciles with higher actual tokens (positive delta)
  const r2 = rl.tryReserveRateBudget(store, partitionKey, config, 100);
  assert.equal(r2.allowed, true);
  r2.reservation.reconcileActual({ promptTokenCount: 150 });

  // Third reservation reconciles with exact tokens
  const r3 = rl.tryReserveRateBudget(store, partitionKey, config, 50);
  assert.equal(r3.allowed, true);
  r3.reservation.reconcileActual({ promptTokenCount: 50 });

  // Fourth reservation fails after dispatch with missing usage metadata -> keeps conservative estimate
  const r4 = rl.tryReserveRateBudget(store, partitionKey, config, 120);
  assert.equal(r4.allowed, true);
  r4.reservation.markDispatched();
  r4.reservation.reconcileFailure(null);

  // Fifth reservation fails BEFORE dispatch -> rolls back cleanly
  const r5 = rl.tryReserveRateBudget(store, partitionKey, config, 90);
  assert.equal(r5.allowed, true);
  r5.reservation.reconcileFailure(null);

  const diag = rl.peekRateLimiterDiagnostics(store, "fp-rec", "gemini-flash-lite-latest");
  assert.equal(diag.currentTpm, 200 + 150 + 50 + 120); // r5 rolled back
  assert.equal(diag.activeTokenReservations, 0);
  assert.equal(diag.outstandingReservationCount, 0);
  assert.equal(diag.tokenReconciliation.reconciliationCount, 3);
  assert.equal(diag.tokenReconciliation.negativeReconciliationCount, 1);
  assert.equal(diag.tokenReconciliation.positiveReconciliationCount, 1);
  assert.equal(diag.tokenReconciliation.exactReconciliationCount, 1);
  assert.equal(diag.tokenReconciliation.missingUsageMetadataCount, 1);
  assert.equal(diag.tokenReconciliation.tokenReservationRollbackCount, 1);
  assert.equal(diag.tokenReconciliation.actualPromptTokensTotal, 400);
  assert.equal(diag.tokenReconciliation.estimatedInputTokensTotal, 950);
  assert.equal(diag.tokenReconciliation.reconciledTokenDelta, -550);

  // Safe partition labels never expose raw fingerprint
  assert.equal(diag.partitions.length, 1);
  assert.ok(!diag.partitions[0].safeLabel.includes("fp-rec"));
});

test("readQuotaConfig validates env vars strictly and resolveQuotaPartition separates project vs api-key scopes", () => {
  const rl = loadRateLimiterModule();
  const keys = [
    "GEMINI_MAX_RPM",
    "GEMINI_MAX_TPM",
    "GEMINI_MAX_RPD",
    "GEMINI_MAX_RETRIES",
    "GEMINI_QUOTA_PARTITION_ID",
    "GEMINI_OCR_ESTIMATED_INPUT_TOKENS",
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  try {
    for (const k of keys) delete process.env[k];
    process.env.GEMINI_MAX_RPM = "15";
    process.env.GEMINI_MAX_TPM = "250000";
    process.env.GEMINI_MAX_RPD = "1000";
    process.env.GEMINI_MAX_RETRIES = "3";
    process.env.GEMINI_QUOTA_PARTITION_ID = "prod-project-1";

    const cfg = rl.readQuotaConfig();
    assert.equal(cfg.maxRpm, 15);
    assert.equal(cfg.maxTpm, 250000);
    assert.equal(cfg.maxRpd, 1000);
    assert.equal(cfg.maxRetries, 3);
    assert.equal(cfg.projectPartitionId, "prod-project-1");

    // Invalid RPM (0 or non-numeric) throws InvalidQuotaConfigError
    process.env.GEMINI_MAX_RPM = "0";
    assert.throws(() => rl.readQuotaConfig(), rl.InvalidQuotaConfigError);
    assert.equal(rl.readQuotaConfigSafe(), null);

    process.env.GEMINI_MAX_RPM = "15";
    process.env.GEMINI_MAX_RETRIES = "99";
    assert.throws(() => rl.readQuotaConfig(), rl.InvalidQuotaConfigError);

    // Partition resolution normalizes models/ prefix and hashes project ID
    const p1 = rl.resolveQuotaPartition("keyfp1", "models/Gemini-Flash-Lite-Latest", "prod-project-1");
    const p2 = rl.resolveQuotaPartition("keyfp2", "gemini-flash-lite-latest", "prod-project-1");
    assert.equal(p1.scope, "project");
    assert.equal(p1.key, p2.key);
    assert.ok(!p1.key.includes("prod-project-1"));

    const pKey = rl.resolveQuotaPartition("keyfp1", "gemini-flash-lite-latest", null);
    assert.equal(pKey.scope, "api_key_fallback");
    assert.notEqual(pKey.key, p1.key);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
