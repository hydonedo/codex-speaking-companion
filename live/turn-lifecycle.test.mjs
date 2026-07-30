import assert from "node:assert/strict";
import { test } from "node:test";

import {
  requestInterruptAndAwaitTerminal,
} from "./turn-lifecycle.mjs";

test("interrupt acknowledgement cannot release final or retry work before turn/completed", async () => {
  let acknowledgeInterrupt;
  const interruptAcknowledged = new Promise((resolve) => {
    acknowledgeInterrupt = resolve;
  });
  let completeTurn;
  const terminalPromise = new Promise((resolve) => {
    completeTurn = resolve;
  });
  let terminal = false;
  let downstreamStarted = false;

  const termination = requestInterruptAndAwaitTerminal({
    requestInterrupt: async () => {
      acknowledgeInterrupt();
      return true;
    },
    terminalPromise,
    isTerminal: () => terminal,
    timeoutMs: 1_000,
  });
  const finalOrRetry = termination.then((result) => {
    downstreamStarted = true;
    return result;
  });

  await interruptAcknowledged;
  await Promise.resolve();
  assert.equal(downstreamStarted, false);

  terminal = true;
  completeTurn({ status: "interrupted" });
  const result = await finalOrRetry;

  assert.equal(result.turnInterruptRequested, true);
  assert.equal(result.turnTerminationConfirmed, true);
  assert.equal(downstreamStarted, true);
});

test("missing turn/completed fails closed even after interrupt acknowledgement", async () => {
  const result = await requestInterruptAndAwaitTerminal({
    requestInterrupt: async () => true,
    terminalPromise: new Promise(() => {}),
    isTerminal: () => false,
    timeoutMs: 1,
    timeoutFactory: () => ({
      promise: Promise.resolve(),
      cancel() {},
    }),
  });

  assert.equal(result.turnInterruptRequested, true);
  assert.equal(result.turnTerminationConfirmed, false);
});
