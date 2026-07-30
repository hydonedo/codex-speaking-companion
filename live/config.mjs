import { constants as fsConstants } from "node:fs";
import {
  access,
  readFile,
  rm,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  validateLearningState,
  writePrivateJSONAtomic,
} from "./core.mjs";

export const CONFIG_SCHEMA_VERSION = 1;
export const PENDING_BINDING_SCHEMA_VERSION = 1;
export const APP_SUPPORT_DIRECTORY_NAME = "Codex Speaking Companion";
export const MINIMUM_CODEX_VERSION = Object.freeze([0, 146, 0]);

const SAFE_ENVIRONMENT_NAMES = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SHELL",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

function nonEmptyString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function requireAbsolutePath(value, label) {
  const normalized = nonEmptyString(value);
  if (!normalized || !path.isAbsolute(normalized)) {
    throw new Error(`${label} must be an absolute path.`);
  }
  return path.normalize(normalized);
}

export function parseCodexVersion(value) {
  const match = String(value ?? "").trim().match(
    /^codex-cli\s+(\d+)\.(\d+)\.(\d+)(?:[-+][^\s]+)?$/,
  );
  if (!match) return null;
  return match.slice(1).map((part) => Number.parseInt(part, 10));
}

export function assertSupportedCodexVersion(value) {
  const version = parseCodexVersion(value);
  const supported =
    version !== null &&
    version.reduce(
      (comparison, part, index) =>
        comparison || Math.sign(part - MINIMUM_CODEX_VERSION[index]),
      0,
    ) >= 0;
  if (!supported) {
    const found = version === null ? "unknown" : version.join(".");
    throw new Error(
      `Codex CLI 0.146.0 or newer is required (found ${found}). ` +
        "Update Codex or set CODEX_SPEAKING_CODEX_BIN to a supported executable.",
    );
  }
  return version;
}

export function validateThreadID(value) {
  const normalized = nonEmptyString(value);
  if (!normalized) return null;
  if (
    normalized.length > 200 ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(normalized)
  ) {
    throw new Error("Configured Codex task ID is invalid.");
  }
  return normalized;
}

export function validateBoundThreadResponse(thread, expectedThreadID) {
  const expected = validateThreadID(expectedThreadID);
  if (!expected || thread?.id !== expected) {
    throw new Error("Codex returned a different task.");
  }
  if (
    Object.hasOwn(thread, "canAcceptDirectInput") &&
    thread.canAcceptDirectInput !== true
  ) {
    throw new Error("Configured Codex task cannot accept direct input.");
  }
  if (thread.status?.type !== "idle") {
    throw new Error(
      `Configured Codex task is not idle (${thread.status?.type ?? "unknown"}).`,
    );
  }
  return thread;
}

export function createAppServerRequestError(method, rpcError) {
  const error = new Error(
    `${method} failed: ${JSON.stringify(rpcError)}`,
  );
  error.name = "AppServerRequestError";
  error.method = method;
  error.rpcError = rpcError;
  return error;
}

export function isUnmaterializedThreadResumeError(
  error,
  expectedThreadID,
) {
  const expected = validateThreadID(expectedThreadID);
  return (
    Boolean(expected) &&
    error?.method === "thread/resume" &&
    error?.rpcError?.code === -32600 &&
    error.rpcError.message ===
      `no rollout found for thread id ${expected}`
  );
}

export function resolveStoragePaths({
  environment = process.env,
  homeDirectory = os.homedir(),
} = {}) {
  const home = requireAbsolutePath(homeDirectory, "Home directory");
  const configuredDataDirectory = nonEmptyString(
    environment.CODEX_SPEAKING_DATA_DIR,
  );
  const dataDirectory = configuredDataDirectory
    ? requireAbsolutePath(
        configuredDataDirectory,
        "CODEX_SPEAKING_DATA_DIR",
      )
    : path.join(
        home,
        "Library",
        "Application Support",
        APP_SUPPORT_DIRECTORY_NAME,
      );
  const configuredWorkspace = nonEmptyString(
    environment.CODEX_SPEAKING_WORKSPACE,
  );
  const workspaceDirectory = configuredWorkspace
    ? requireAbsolutePath(
        configuredWorkspace,
        "CODEX_SPEAKING_WORKSPACE",
      )
    : path.join(dataDirectory, "Workspace");
  const configuredConfigPath = nonEmptyString(
    environment.CODEX_SPEAKING_CONFIG,
  );
  const configPath = configuredConfigPath
    ? requireAbsolutePath(
        configuredConfigPath,
        "CODEX_SPEAKING_CONFIG",
      )
    : path.join(dataDirectory, "config.json");

  return {
    dataDirectory,
    workspaceDirectory,
    configPath,
    pendingBindingPath: path.join(
      dataDirectory,
      "pending-task-binding.json",
    ),
    learningStatePath: path.join(
      dataDirectory,
      "live-learning-state.json",
    ),
    diagnosticsDirectory: path.join(dataDirectory, "diagnostics"),
  };
}

export function defaultConfig() {
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    threadId: null,
  };
}

export function validateConfig(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.schemaVersion !== CONFIG_SCHEMA_VERSION
  ) {
    throw new Error("Speaking Companion config schema is incompatible.");
  }
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    threadId: validateThreadID(value.threadId),
  };
}

export async function loadConfig(configPath) {
  try {
    return validateConfig(JSON.parse(await readFile(configPath, "utf8")));
  } catch (error) {
    if (error?.code === "ENOENT") return defaultConfig();
    throw error;
  }
}

export async function saveConfig(configPath, config) {
  const validated = validateConfig(config);
  await writePrivateJSONAtomic(configPath, validated);
}

export function validatePendingBinding(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.schemaVersion !== PENDING_BINDING_SCHEMA_VERSION ||
    !["pending", "summary_recorded"].includes(value.phase) ||
    !Number.isInteger(value.replacementCount) ||
    value.replacementCount < 0 ||
    value.replacementCount > 1
  ) {
    throw new Error("Pending task binding schema is incompatible.");
  }
  const threadId = validateThreadID(value.threadId);
  if (!threadId) {
    throw new Error("Pending task binding schema is incompatible.");
  }

  if (value.phase === "pending" && value.learningState !== null) {
    throw new Error("Pending task binding schema is incompatible.");
  }
  if (
    value.phase === "summary_recorded" &&
    value.learningState === null
  ) {
    throw new Error("Pending task binding schema is incompatible.");
  }

  return {
    schemaVersion: PENDING_BINDING_SCHEMA_VERSION,
    threadId,
    replacementCount: value.replacementCount,
    phase: value.phase,
    learningState:
      value.phase === "summary_recorded"
        ? validateLearningState(value.learningState)
        : null,
  };
}

export async function loadPendingBinding(filePath) {
  try {
    return validatePendingBinding(
      JSON.parse(await readFile(filePath, "utf8")),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export async function savePendingBinding(filePath, binding) {
  const validated = validatePendingBinding(binding);
  await writePrivateJSONAtomic(filePath, validated);
}

export async function removePendingBinding(filePath) {
  await rm(filePath, { force: true });
}

export function nextPendingReplacementCount(binding) {
  const validated = validatePendingBinding(binding);
  if (validated.replacementCount >= 1) {
    throw new Error(
      "Pending lesson task replacement limit reached; explicit reset is required.",
    );
  }
  return validated.replacementCount + 1;
}

export function hasMatchingRecordedSummaryCommit(
  binding,
  expectedThreadID,
) {
  if (binding === null) return false;
  const validated = validatePendingBinding(binding);
  return (
    validated.phase === "summary_recorded" &&
    validated.threadId === validateThreadID(expectedThreadID)
  );
}

export function planMissingRolloutRecovery({
  allowCreate,
  source,
  error,
  expectedThreadID,
  pendingBinding = null,
}) {
  if (
    allowCreate !== true ||
    !["config", "pending_binding"].includes(source) ||
    !isUnmaterializedThreadResumeError(error, expectedThreadID)
  ) {
    return null;
  }
  if (source === "config" && pendingBinding?.phase === "pending") {
    const validated = validatePendingBinding(pendingBinding);
    return {
      action: "resume_pending",
      threadId: validated.threadId,
    };
  }
  if (source === "pending_binding") {
    return {
      action: "replace",
      replacementCount: nextPendingReplacementCount(pendingBinding),
    };
  }
  if (source === "config" && pendingBinding === null) {
    return {
      action: "replace",
      replacementCount: 1,
    };
  }
  return null;
}

function executableCandidates(environment, homeDirectory) {
  const explicit = nonEmptyString(
    environment.CODEX_SPEAKING_CODEX_BIN,
  );
  if (explicit) {
    return [
      requireAbsolutePath(
        explicit,
        "CODEX_SPEAKING_CODEX_BIN",
      ),
    ];
  }

  const fromPath = String(environment.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((directory) => path.join(directory, "codex"));
  return [
    ...fromPath,
    path.join(homeDirectory, ".local", "bin", "codex"),
    path.join(homeDirectory, ".npm-global", "bin", "codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
  ];
}

export async function resolveCodexBinary({
  environment = process.env,
  homeDirectory = os.homedir(),
} = {}) {
  const home = requireAbsolutePath(homeDirectory, "Home directory");
  const seen = new Set();
  for (const candidate of executableCandidates(environment, home)) {
    const normalized = path.normalize(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    try {
      await access(normalized, fsConstants.X_OK);
      return normalized;
    } catch {
      // Continue through the deterministic public CLI search order.
    }
  }
  throw new Error(
    "Codex CLI was not found. Install it or set CODEX_SPEAKING_CODEX_BIN.",
  );
}

export function configuredThreadID(environment, config) {
  const environmentValue = validateThreadID(
    environment.CODEX_SPEAKING_THREAD_ID,
  );
  return environmentValue ?? validateThreadID(config?.threadId);
}

export function safeChildEnvironment(environment = process.env) {
  const result = {};
  for (const name of SAFE_ENVIRONMENT_NAMES) {
    const value = nonEmptyString(environment[name]);
    if (value) result[name] = value;
  }
  return result;
}
