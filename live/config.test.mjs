import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  assertSupportedCodexVersion,
  configuredThreadID,
  createAppServerRequestError,
  defaultConfig,
  hasMatchingRecordedSummaryCommit,
  isUnmaterializedThreadResumeError,
  loadConfig,
  loadPendingBinding,
  nextPendingReplacementCount,
  planMissingRolloutRecovery,
  parseCodexVersion,
  removePendingBinding,
  resolveCodexBinary,
  resolveStoragePaths,
  safeChildEnvironment,
  saveConfig,
  savePendingBinding,
  validateBoundThreadResponse,
  validateConfig,
  validatePendingBinding,
} from "./config.mjs";

test("Codex version gate accepts 0.146 or newer and rejects old or malformed output", () => {
  assert.deepEqual(parseCodexVersion("codex-cli 0.146.0"), [0, 146, 0]);
  assert.deepEqual(
    parseCodexVersion("codex-cli 0.146.0-alpha.3.1"),
    [0, 146, 0],
  );
  assert.deepEqual(assertSupportedCodexVersion("codex-cli 0.147.1"), [
    0,
    147,
    1,
  ]);
  assert.deepEqual(assertSupportedCodexVersion("codex-cli 1.0.0"), [1, 0, 0]);
  assert.throws(
    () => assertSupportedCodexVersion("codex-cli 0.145.9"),
    /0\.146\.0 or newer is required \(found 0\.145\.9\)/,
  );
  assert.throws(
    () => assertSupportedCodexVersion("unexpected output"),
    /found unknown/,
  );
});

test("storage defaults are user-local and contain no developer path", () => {
  const paths = resolveStoragePaths({
    environment: {},
    homeDirectory: "/Users/example",
  });
  assert.equal(
    paths.dataDirectory,
    "/Users/example/Library/Application Support/Codex Speaking Companion",
  );
  assert.equal(
    paths.workspaceDirectory,
    `${paths.dataDirectory}/Workspace`,
  );
  assert.equal(
    paths.pendingBindingPath,
    `${paths.dataDirectory}/pending-task-binding.json`,
  );
  assert.doesNotMatch(JSON.stringify(paths), /agent_workspace|agent_os/);
});

test("environment paths override defaults and must be absolute", () => {
  const paths = resolveStoragePaths({
    environment: {
      CODEX_SPEAKING_DATA_DIR: "/tmp/companion-data",
      CODEX_SPEAKING_WORKSPACE: "/tmp/companion-workspace",
      CODEX_SPEAKING_CONFIG: "/tmp/companion-config.json",
    },
    homeDirectory: "/Users/example",
  });
  assert.equal(paths.dataDirectory, "/tmp/companion-data");
  assert.equal(paths.workspaceDirectory, "/tmp/companion-workspace");
  assert.equal(paths.configPath, "/tmp/companion-config.json");
  assert.throws(
    () =>
      resolveStoragePaths({
        environment: { CODEX_SPEAKING_DATA_DIR: "relative" },
        homeDirectory: "/Users/example",
      }),
    /absolute path/,
  );
});

test("thread environment override wins over persisted config", () => {
  assert.equal(
    configuredThreadID(
      { CODEX_SPEAKING_THREAD_ID: "thread-from-environment" },
      { schemaVersion: 1, threadId: "thread-from-config" },
    ),
    "thread-from-environment",
  );
  assert.equal(
    configuredThreadID({}, defaultConfig()),
    null,
  );
});

test("bound thread accepts omitted direct-input capability but rejects explicit false", () => {
  const legacyPublicResponse = {
    id: "thread-test-123",
    status: { type: "idle" },
  };
  assert.equal(
    validateBoundThreadResponse(
      legacyPublicResponse,
      "thread-test-123",
    ),
    legacyPublicResponse,
  );
  assert.equal(
    validateBoundThreadResponse(
      {
        ...legacyPublicResponse,
        canAcceptDirectInput: true,
      },
      "thread-test-123",
    ).canAcceptDirectInput,
    true,
  );
  assert.throws(
    () =>
      validateBoundThreadResponse(
        {
          ...legacyPublicResponse,
          canAcceptDirectInput: false,
        },
        "thread-test-123",
      ),
    /cannot accept direct input/,
  );
  assert.throws(
    () =>
      validateBoundThreadResponse(
        {
          ...legacyPublicResponse,
          status: { type: "active" },
        },
        "thread-test-123",
      ),
    /not idle/,
  );
});

test("only an exact missing-rollout resume error is replaceable", () => {
  const exact = createAppServerRequestError(
    "thread/resume",
    {
      code: -32600,
      message: "no rollout found for thread id thread-test-123",
    },
  );
  assert.equal(exact.name, "AppServerRequestError");
  assert.equal(
    isUnmaterializedThreadResumeError(
      exact,
      "thread-test-123",
    ),
    true,
  );
  assert.equal(
    isUnmaterializedThreadResumeError(
      exact,
      "thread-test-456",
    ),
    false,
  );
  assert.equal(
    isUnmaterializedThreadResumeError(
      {
        ...exact,
        method: "thread/start",
      },
      "thread-test-123",
    ),
    false,
  );
  assert.equal(
    isUnmaterializedThreadResumeError(
      {
        ...exact,
        rpcError: { ...exact.rpcError, code: -32603 },
      },
      "thread-test-123",
    ),
    false,
  );
  assert.equal(
    isUnmaterializedThreadResumeError(
      {
        ...exact,
        rpcError: {
          ...exact.rpcError,
          message: "permission denied",
        },
      },
      "thread-test-123",
    ),
    false,
  );
  assert.equal(
    isUnmaterializedThreadResumeError(
      new Error(exact.message),
      "thread-test-123",
    ),
    false,
  );
  assert.equal(
    isUnmaterializedThreadResumeError(
      {
        ...exact,
        rpcError: {
          ...exact.rpcError,
          code: "-32600",
        },
      },
      "thread-test-123",
    ),
    false,
  );
});

test("missing-rollout recovery is normal-mode, source-gated, and one-shot", () => {
  const expectedThreadID = "thread-test-123";
  const error = {
    method: "thread/resume",
    rpcError: {
      code: -32600,
      message: `no rollout found for thread id ${expectedThreadID}`,
    },
  };
  const pending = {
    schemaVersion: 1,
    threadId: "thread-pending-456",
    replacementCount: 0,
    phase: "pending",
    learningState: null,
  };

  assert.deepEqual(
    planMissingRolloutRecovery({
      allowCreate: true,
      source: "config",
      error,
      expectedThreadID,
    }),
    { action: "replace", replacementCount: 1 },
  );
  assert.deepEqual(
    planMissingRolloutRecovery({
      allowCreate: true,
      source: "config",
      error,
      expectedThreadID,
      pendingBinding: pending,
    }),
    { action: "resume_pending", threadId: pending.threadId },
  );
  assert.deepEqual(
    planMissingRolloutRecovery({
      allowCreate: true,
      source: "pending_binding",
      error: {
        ...error,
        rpcError: {
          ...error.rpcError,
          message: `no rollout found for thread id ${pending.threadId}`,
        },
      },
      expectedThreadID: pending.threadId,
      pendingBinding: pending,
    }),
    { action: "replace", replacementCount: 1 },
  );
  for (const blocked of [
    { allowCreate: false, source: "config", error },
    { allowCreate: true, source: "environment", error },
    {
      allowCreate: true,
      source: "config",
      error: {
        ...error,
        rpcError: { code: -32603, message: error.rpcError.message },
      },
    },
  ]) {
    assert.equal(
      planMissingRolloutRecovery({
        ...blocked,
        expectedThreadID,
      }),
      null,
    );
  }
  assert.throws(
    () =>
      planMissingRolloutRecovery({
        allowCreate: true,
        source: "pending_binding",
        error: {
          ...error,
          rpcError: {
            ...error.rpcError,
            message: `no rollout found for thread id ${pending.threadId}`,
          },
        },
        expectedThreadID: pending.threadId,
        pendingBinding: {
          ...pending,
          replacementCount: 1,
        },
      }),
    /replacement limit reached/,
  );
});

test("a simulated restart cannot create a second replacement task", () => {
  const configured = "thread-configured-123";
  const replacement = "thread-replacement-456";
  let threadStartCount = 0;
  const missing = (threadId) =>
    createAppServerRequestError("thread/resume", {
      code: -32600,
      message: `no rollout found for thread id ${threadId}`,
    });

  const first = planMissingRolloutRecovery({
    allowCreate: true,
    source: "config",
    error: missing(configured),
    expectedThreadID: configured,
  });
  if (first?.action === "replace") threadStartCount += 1;
  const persistedPending = {
    schemaVersion: 1,
    threadId: replacement,
    replacementCount: first.replacementCount,
    phase: "pending",
    learningState: null,
  };

  assert.throws(
    () =>
      planMissingRolloutRecovery({
        allowCreate: true,
        source: "pending_binding",
        error: missing(replacement),
        expectedThreadID: replacement,
        pendingBinding: persistedPending,
      }),
    /replacement limit reached/,
  );
  assert.equal(threadStartCount, 1);
  assert.equal(persistedPending.replacementCount, 1);
});

test("config is validated, saved atomically, and private", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "speaking-companion-config-"),
  );
  const configPath = path.join(directory, "config.json");
  try {
    await writeFile(
      configPath,
      '{"schemaVersion":1,"threadId":"old-thread"}\n',
      { mode: 0o644 },
    );
    await chmod(configPath, 0o644);
    await saveConfig(configPath, {
      schemaVersion: 1,
      threadId: "thread-test-123",
    });
    assert.deepEqual(await loadConfig(configPath), {
      schemaVersion: 1,
      threadId: "thread-test-123",
    });
    assert.equal((await stat(configPath)).mode & 0o777, 0o600);
    assert.throws(
      () => validateConfig({ schemaVersion: 1, threadId: "../bad" }),
      /invalid/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("malformed config fails closed without changing its contents", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "speaking-companion-malformed-"),
  );
  const configPath = path.join(directory, "config.json");
  const malformed = '{"schemaVersion":999,"threadId":"unexpected"}\n';
  try {
    await writeFile(configPath, malformed);
    await assert.rejects(() => loadConfig(configPath), /incompatible/);
    assert.equal(await readFile(configPath, "utf8"), malformed);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pending binding journal is private, recoverable, and removable", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "speaking-companion-pending-"),
  );
  const pendingPath = path.join(directory, "pending-task-binding.json");
  const pending = {
    schemaVersion: 1,
    threadId: "thread-test-123",
    replacementCount: 0,
    phase: "pending",
    learningState: null,
  };
  try {
    const predictableLegacyTemporary =
      `${pendingPath}.tmp-${process.pid}`;
    await writeFile(
      predictableLegacyTemporary,
      '{"private":"must-not-be-promoted"}\n',
      { mode: 0o644 },
    );
    await chmod(predictableLegacyTemporary, 0o644);
    await savePendingBinding(pendingPath, pending);
    assert.deepEqual(await loadPendingBinding(pendingPath), pending);
    assert.equal((await stat(pendingPath)).mode & 0o777, 0o600);
    assert.notEqual(
      await readFile(pendingPath, "utf8"),
      await readFile(predictableLegacyTemporary, "utf8"),
    );
    assert.equal(nextPendingReplacementCount(pending), 1);
    assert.throws(
      () =>
        nextPendingReplacementCount({
          ...pending,
          replacementCount: 1,
        }),
      /replacement limit reached/,
    );
    const recorded = {
      ...pending,
      phase: "summary_recorded",
      learningState: {
        schemaVersion: 1,
        lastCompletedSession: null,
        nextFocus: "",
        reviewPrompts: [],
      },
    };
    await savePendingBinding(pendingPath, recorded);
    assert.deepEqual(await loadPendingBinding(pendingPath), recorded);
    await removePendingBinding(pendingPath);
    assert.equal(await loadPendingBinding(pendingPath), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pending binding journal rejects malformed or unbounded recovery state", () => {
  assert.throws(
    () =>
      validatePendingBinding({
        schemaVersion: 1,
        threadId: "thread-test-123",
        replacementCount: 2,
        phase: "pending",
        learningState: null,
      }),
    /incompatible/,
  );
  assert.throws(
    () =>
      validatePendingBinding({
        schemaVersion: 1,
        threadId: "thread-test-123",
        replacementCount: 0,
        phase: "summary_recorded",
        learningState: null,
      }),
    /incompatible/,
  );
});

test("malformed pending journal fails closed without changing its contents", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "speaking-companion-bad-pending-"),
  );
  const pendingPath = path.join(directory, "pending-task-binding.json");
  const malformed =
    '{"schemaVersion":1,"threadId":"thread-test-123","replacementCount":9}\n';
  try {
    await writeFile(pendingPath, malformed);
    await assert.rejects(
      () => loadPendingBinding(pendingPath),
      /incompatible/,
    );
    assert.equal(await readFile(pendingPath, "utf8"), malformed);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recorded summary commit matches by phase and exact task ID regardless of source", () => {
  const recorded = {
    schemaVersion: 1,
    threadId: "thread-test-123",
    replacementCount: 0,
    phase: "summary_recorded",
    learningState: {
      schemaVersion: 1,
      lastCompletedSession: null,
      nextFocus: "",
      reviewPrompts: [],
    },
  };
  assert.equal(
    hasMatchingRecordedSummaryCommit(recorded, "thread-test-123"),
    true,
  );
  assert.equal(
    hasMatchingRecordedSummaryCommit(recorded, "thread-test-456"),
    false,
  );
  assert.equal(
    hasMatchingRecordedSummaryCommit(
      { ...recorded, phase: "pending", learningState: null },
      "thread-test-123",
    ),
    false,
  );
});

test("codex discovery prefers an explicit executable then PATH", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "speaking-companion-bin-"),
  );
  const explicit = path.join(directory, "explicit-codex");
  const fromPath = path.join(directory, "codex");
  try {
    await writeFile(explicit, "#!/bin/sh\n");
    await writeFile(fromPath, "#!/bin/sh\n");
    await chmod(explicit, 0o700);
    await chmod(fromPath, 0o700);

    assert.equal(
      await resolveCodexBinary({
        environment: {
          CODEX_SPEAKING_CODEX_BIN: explicit,
          PATH: directory,
        },
        homeDirectory: directory,
      }),
      explicit,
    );
    assert.equal(
      await resolveCodexBinary({
        environment: { PATH: directory },
        homeDirectory: directory,
      }),
      fromPath,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("child environment is allowlisted and drops unrelated credentials", () => {
  const child = safeChildEnvironment({
    HOME: "/Users/example",
    PATH: "/usr/bin",
    HTTPS_PROXY: "http://127.0.0.1:7897",
    GITHUB_TOKEN: "must-not-pass",
    AWS_SECRET_ACCESS_KEY: "must-not-pass",
    OPENAI_API_KEY: "must-not-pass",
  });
  assert.deepEqual(child, {
    HOME: "/Users/example",
    PATH: "/usr/bin",
    HTTPS_PROXY: "http://127.0.0.1:7897",
  });
});
