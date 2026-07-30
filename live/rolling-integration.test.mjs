import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const sourceRoot = new URL("../", import.meta.url);

async function source(relativePath) {
  return readFile(new URL(relativePath, sourceRoot), "utf8");
}

test("rolling checkpoints are wired as bounded in-memory best-effort work", async () => {
  const bridge = await source("live/bridge.mjs");
  assert.match(
    bridge,
    /const CHECKPOINT_TURN_TIMEOUT_MS = 90_000;/,
  );
  assert.match(bridge, /maybeStartSummaryCheckpoint\(startedSession\)/);
  assert.match(bridge, /persistence: "memory_only"/);
  assert.match(bridge, /failureMode: "full_transcript_fallback"/);
  assert.match(bridge, /feynmanGeneration: "final_summary_only"/);
  assert.match(bridge, /selectCompactFinalPrompt/);
  assert.match(bridge, /thread\/realtime\/stop/);
  assert.match(bridge, /turn\/interrupt/);
  assert.match(bridge, /turnTerminationConfirmed/);
  assert.match(bridge, /CHECKPOINT_TERMINATION_UNCONFIRMED/);
});

test("checkpoint abort waits for turn identity or terminal confirmation before collector cleanup", async () => {
  const bridge = await source("live/bridge.mjs");
  const runTurn = bridge.slice(
    bridge.indexOf("async function runTurn("),
    bridge.indexOf("function checkpointSegmentHasBothRoles"),
  );
  const abortPreflight = runTurn.indexOf("if (signal?.aborted)");
  const startRequest = runTurn.indexOf(
    'appServer.request(\n      "turn/start"',
  );
  const collectorCleanup = runTurn.indexOf(
    "turnCollectors.delete(threadId)",
  );
  assert.ok(abortPreflight >= 0);
  assert.ok(startRequest > abortPreflight);
  assert.ok(
    runTurn.indexOf("requestInterruptAndAwaitTerminal") > startRequest,
  );
  assert.ok(
    runTurn.indexOf("terminalPromise: collector.terminalPromise") >
      startRequest,
  );
  assert.ok(
    runTurn.indexOf("turnTerminationConfirmed") > startRequest,
  );
  assert.ok(
    collectorCleanup > runTurn.indexOf("turnTerminationConfirmed"),
  );

  const settle = bridge.slice(
    bridge.indexOf("async function settleCheckpointForEnd"),
    bridge.indexOf("async function stopAndFreezeSession"),
  );
  assert.match(settle, /checkpoint\.controller\?\.abort\(\)/);
  assert.match(settle, /await active;/);
  assert.match(settle, /checkpoint\.terminationUnconfirmed/);
});

test("summary timeout is retryable across bridge and browser without aborting the stopped Live session", async () => {
  const [bridge, browser] = await Promise.all([
    source("live/bridge.mjs"),
    source("live/public/app.js"),
  ]);
  assert.match(bridge, /setPhase\("SUMMARY_RETRYABLE", safe\.message\)/);
  assert.match(bridge, /retryable: true/);
  assert.match(
    bridge,
    /const retryingSummary = phase === "SUMMARY_RETRYABLE"/,
  );
  assert.match(
    browser,
    /\["LIVE", "SUMMARY_RETRYABLE"\]\.includes\(state\.phase\)/,
  );
  assert.match(browser, /result\?\.retryable === true/);
  assert.match(browser, /"Retry lesson summary"/);
});

test("End and retry keep stop, summary, and task-record side effects single-flight", async () => {
  const bridge = await source("live/bridge.mjs");
  const stop = bridge.slice(
    bridge.indexOf("async function stopAndFreezeSession"),
    bridge.indexOf("function buildSessionSummaryPrompt"),
  );
  assert.ok(
    stop.indexOf("if (session.stopPromise)") <
      stop.indexOf('"thread/realtime/stop"'),
  );

  const end = bridge.slice(
    bridge.indexOf("async function endRealtime"),
    bridge.indexOf("async function abortRealtime"),
  );
  assert.ok(
    end.indexOf("if (currentSession.endPromise)") <
      end.indexOf("const operation = retryingSummary"),
  );
  assert.match(
    end,
    /retryingSummary\s+\?\s+summarizeStoppedSession\(session\)\s+:\s+finalizeSession\(session\)/,
  );
  assert.equal(
    [...bridge.matchAll(/recordValidatedSummary\(/g)].length,
    2,
  );
});

test("native shell recognizes retryable summary state and keeps a bounded quit guard", async () => {
  const swift = await source(
    "Sources/CodexSpeakingLiveShell/LiveShellMain.swift",
  );
  assert.match(swift, /case "SUMMARY_RETRYABLE":/);
  assert.match(swift, /"SUMMARY_RETRYABLE",/);
  assert.match(swift, /600_000_000_000/);
  assert.match(swift, /Live 已结束，但总结等待超时/);
});
