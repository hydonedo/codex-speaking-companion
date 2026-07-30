"use strict";

const MAX_SESSION_SECONDS = 15 * 60;
const MAX_VISIBLE_TRANSCRIPT_ITEMS = 24;
const MAX_EVENT_STREAM_RETRIES = 3;
const CONNECT_TIMEOUT_MS = 20_000;
const ICE_TIMEOUT_MS = 12_000;
const IS_OVERLAY = new URLSearchParams(location.search).get("surface") === "overlay";

if (IS_OVERLAY) {
  document.documentElement.dataset.surface = "overlay";
}

const ui = {
  status: document.querySelector("#status"),
  statusDot: document.querySelector("#status-dot"),
  liveOrb: document.querySelector("#live-orb"),
  start: document.querySelector("#start"),
  mute: document.querySelector("#mute"),
  end: document.querySelector("#end"),
  voice: document.querySelector("#voice"),
  timer: document.querySelector("#timer"),
  transcriptPanel: document.querySelector("#transcript-panel"),
  transcript: document.querySelector("#transcript"),
  captionsToggle: document.querySelector("#captions-toggle"),
  captionsState: document.querySelector("#captions-state"),
  captionsOff: document.querySelector("#captions-off"),
  captionStatus: document.querySelector("#caption-status"),
  summary: document.querySelector("#summary"),
  error: document.querySelector("#error"),
  audio: document.querySelector("#remote-audio"),
  overlaySurface: document.querySelector("#overlay-surface"),
  overlayOrb: document.querySelector("#overlay-orb"),
  overlayCaptionShell: document.querySelector("#overlay-caption-shell"),
  overlayCaption: document.querySelector("#overlay-caption"),
};

const state = {
  csrf: "",
  phase: "BOOTSTRAPPING",
  pc: null,
  stream: null,
  dataChannel: null,
  eventsAbort: null,
  eventsRetryId: null,
  eventsRetryCount: 0,
  timerId: null,
  startedAt: 0,
  muted: false,
  captionsEnabled: true,
  endPromise: null,
  backendActive: false,
  abortPromise: null,
  summaryWritten: null,
  transcriptEntries: [],
  activeTranscript: null,
  renderFrameId: null,
};

function postLiveShellMessage(message) {
  if (!IS_OVERLAY) return;
  const handler = window.webkit?.messageHandlers?.liveShell;
  if (!handler || typeof handler.postMessage !== "function") return;
  try {
    handler.postMessage(message);
  } catch {
    // Chrome and older WebKit surfaces run without a native message bridge.
  }
}

function getVoiceOptions() {
  return Array.from(ui.voice.options, (option) => option.value);
}

function notifyVoices() {
  postLiveShellMessage({
    type: "voices",
    selected: ui.voice.value,
    options: getVoiceOptions(),
  });
}

function setVoice(name) {
  const requested = String(name ?? "").trim().toLowerCase();
  const option = Array.from(ui.voice.options).find(
    (candidate) => candidate.value.toLowerCase() === requested,
  );
  if (!option) return false;
  ui.voice.value = option.value;
  notifyVoices();
  return true;
}

function setCaptionPlacement(value) {
  const placement = value === "left" ? "left" : "right";
  document.documentElement.dataset.captionPlacement = placement;
  return placement;
}

function overlayFallbackCaption() {
  switch (state.phase) {
    case "READY":
      return "Click the orb to start speaking.";
    case "COMPLETE":
      return state.summaryWritten
        ? "Summary saved to Codex. Click for another lesson."
        : "Summary created; Codex save is unconfirmed.";
    case "STARTING":
      return "Starting GPT Live…";
    case "LIVE":
      return "Listening…";
    case "ENDING":
    case "SUMMARIZING":
      return "Creating your lesson summary…";
    case "SUMMARY_RETRYABLE":
      return "Summary paused. Click the orb to retry.";
    case "FAILED":
      return "Speaking Companion is unavailable.";
    default:
      return "Connecting to Speaking Companion…";
  }
}

function renderOverlayCaption() {
  if (!IS_OVERLAY) return;
  const latest = state.activeTranscript || state.transcriptEntries.at(-1);
  const liveCaption = state.phase === "LIVE" ? latest?.text?.trim() : "";
  ui.overlayCaption.textContent = liveCaption || overlayFallbackCaption();
}

function updateOverlayAction() {
  if (!IS_OVERLAY) return;
  const ready = state.phase === "READY" || state.phase === "COMPLETE";
  const live = state.phase === "LIVE";
  const retryable = state.phase === "SUMMARY_RETRYABLE";
  let label = "Speaking Companion is busy";
  if (ready) label = "Start English lesson";
  if (live) label = "End lesson and summarize";
  if (retryable) label = "Retry lesson summary";
  if (state.phase === "FAILED") label = "Speaking Companion is unavailable";
  ui.overlayOrb.setAttribute("aria-label", label);
  ui.overlayOrb.setAttribute(
    "aria-disabled",
    String(!ready && !live && !retryable),
  );
  ui.overlayOrb.setAttribute(
    "aria-busy",
    String(["STARTING", "ENDING", "SUMMARIZING"].includes(state.phase)),
  );
  ui.overlayOrb.title = label;
}

function setPhase(phase, message = "") {
  state.phase = phase;
  ui.status.textContent = message || phase;
  ui.statusDot.dataset.phase = phase.toLowerCase();
  ui.liveOrb.dataset.phase = phase.toLowerCase();
  document.documentElement.dataset.phase = phase.toLowerCase();

  const ready = phase === "READY" || phase === "COMPLETE";
  const live = phase === "LIVE";
  const retryable = phase === "SUMMARY_RETRYABLE";
  const ending = phase === "ENDING" || phase === "SUMMARIZING";

  ui.start.disabled = !ready;
  ui.voice.disabled = !ready;
  ui.mute.disabled = !live;
  ui.end.disabled = !live && !retryable;
  ui.end.textContent = retryable
    ? "Retry Summary"
    : ending
      ? "Summarizing…"
      : "End & Summarize";
  ui.overlayOrb.dataset.phase = phase.toLowerCase();
  updateOverlayAction();
  renderOverlayCaption();
  postLiveShellMessage({
    type: "phase",
    phase,
    summaryWritten: state.summaryWritten,
  });
}

function showError(error) {
  const message = error instanceof Error ? error.message : String(error);
  ui.error.textContent = message;
  ui.error.hidden = false;
}

function clearError() {
  ui.error.textContent = "";
  ui.error.hidden = true;
}

function setCaptionStatus(message = "") {
  ui.captionStatus.textContent = message;
  ui.captionStatus.hidden = !message;
}

function setCaptionsEnabled(enabled) {
  state.captionsEnabled = Boolean(enabled);
  ui.captionsToggle.setAttribute(
    "aria-checked",
    String(state.captionsEnabled),
  );
  ui.captionsState.textContent = state.captionsEnabled ? "On" : "Off";
  ui.transcript.hidden = !state.captionsEnabled;
  ui.captionsOff.hidden = state.captionsEnabled;
  ui.transcript.setAttribute(
    "aria-live",
    state.captionsEnabled ? "polite" : "off",
  );
  ui.overlayCaptionShell.hidden = !state.captionsEnabled;
  document.documentElement.dataset.captions = state.captionsEnabled
    ? "visible"
    : "hidden";
  postLiveShellMessage({
    type: "layout",
    captionsVisible: state.captionsEnabled,
  });
  renderOverlayCaption();
  if (state.captionsEnabled) renderTranscript();
  return state.captionsEnabled;
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.csrf) headers.set("X-Companion-CSRF", state.csrf);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, {
    ...options,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const message = typeof body === "object" && body?.error
      ? body.error
      : `Request failed (${response.status})`;
    const error = new Error(message);
    if (typeof body === "object" && typeof body?.code === "string") {
      error.code = body.code;
    }
    throw error;
  }
  return body;
}

async function bootstrap() {
  const token = decodeURIComponent(location.hash.slice(1));
  const response = await fetch("/api/bootstrap", {
    method: "POST",
    headers: { "X-Companion-Bootstrap": token },
    credentials: "same-origin",
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.csrf !== "string" || !body.csrf) {
    throw new Error(body.error || "无法验证本地桥接器，请从启动脚本重新打开页面。");
  }

  state.csrf = body.csrf;
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  populateVoices(body.voices, body.defaultVoice);
  const initialPhase = String(body.state?.state || "READY").toUpperCase();
  const allowedInitialPhases = new Set([
    "READY",
    "STARTING",
    "LIVE",
    "ENDING",
    "SUMMARIZING",
    "SUMMARY_RETRYABLE",
    "COMPLETE",
    "FAILED",
  ]);
  state.backendActive = body.state?.active === true;
  setPhase(
    allowedInitialPhases.has(initialPhase) ? initialPhase : "READY",
    allowedInitialPhases.has(initialPhase) ? initialPhase : "Ready",
  );
  void connectEventStream();
}

function populateVoices(voices, preferredVoice) {
  if (!Array.isArray(voices) || voices.length === 0) return;
  const values = voices
    .map((voice) => typeof voice === "string" ? voice : voice?.id || voice?.name)
    .filter((voice) => typeof voice === "string" && voice.length < 64);
  if (!values.length) return;

  ui.voice.replaceChildren();
  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value.charAt(0).toUpperCase() + value.slice(1);
    ui.voice.append(option);
  }
  if (values.includes(preferredVoice)) {
    ui.voice.value = preferredVoice;
  } else if (values.includes("marin")) {
    ui.voice.value = "marin";
  }
  notifyVoices();
}

async function connectEventStream() {
  clearTimeout(state.eventsRetryId);
  state.eventsRetryId = null;
  state.eventsAbort?.abort();
  const controller = new AbortController();
  state.eventsAbort = controller;

  try {
    const response = await fetch("/api/events", {
      headers: {
        Accept: "text/event-stream",
        "X-Companion-CSRF": state.csrf,
      },
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`Transcript stream unavailable (${response.status})`);
    }
    if (state.eventsRetryCount > 0) {
      state.transcriptEntries = [];
      state.activeTranscript = null;
      renderTranscript();
      setCaptionStatus("字幕已重新连接。");
    }
    await readEventStream(response.body, controller.signal);
    if (!controller.signal.aborted) {
      throw new Error("Transcript stream ended.");
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    if (state.eventsRetryCount < MAX_EVENT_STREAM_RETRIES) {
      state.eventsRetryCount += 1;
      const delayMs = 600 * 2 ** (state.eventsRetryCount - 1);
      setCaptionStatus(
        `字幕连接中断，正在重连 ${state.eventsRetryCount}/${MAX_EVENT_STREAM_RETRIES}…`,
      );
      state.eventsRetryId = setTimeout(() => {
        void connectEventStream();
      }, delayMs);
      return;
    }
    setCaptionStatus("字幕暂时不可用；Live 语音仍可继续。");
  }
}

async function readEventStream(stream, signal) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        dispatchSSEBlock(block);
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function dispatchSSEBlock(block) {
  let eventName = "message";
  const dataLines = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return;
  const raw = dataLines.join("\n");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = { message: raw };
  }
  handleServerEvent(eventName, data);
}

function handleServerEvent(eventName, data) {
  const payload = data?.params || data?.payload || data || {};
  const marker = String(
    data?.type || data?.kind || data?.method || eventName || "",
  ).toLowerCase();

  if (marker.includes("transcript") && marker.includes("delta")) {
    setCaptionStatus("");
    appendTranscriptDelta(payload.role, payload.delta || "");
    return;
  }
  if (marker.includes("transcript") && marker.includes("done")) {
    setCaptionStatus("");
    finishTranscript(payload.role, payload.text || "");
    return;
  }
  if (marker.includes("summary") && typeof payload.summary === "string") {
    ui.summary.textContent = payload.summary;
    state.summaryWritten = payload.summaryWritten === true;
    if (state.phase === "COMPLETE") {
      setPhase("COMPLETE", "Lesson complete");
    }
    return;
  }
  if (marker.includes("error")) {
    showError(payload.message || data.message || "Live session error");
    return;
  }
  if (marker.includes("status") || marker.includes("state")) {
    const next = String(payload.state || data.state || "").toUpperCase();
    const message = payload.message || data.message || next;
    if (
      next &&
      [
        "READY",
        "STARTING",
        "LIVE",
        "ENDING",
        "SUMMARIZING",
        "SUMMARY_RETRYABLE",
        "COMPLETE",
        "FAILED",
      ].includes(next)
    ) {
      setPhase(next, message);
      if (next === "ENDING" || next === "SUMMARIZING") {
        stopTimer();
        disableMicrophone();
      }
      if (next === "COMPLETE") {
        state.backendActive = false;
        flushActiveTranscript();
        renderTranscript();
        cleanupWebRTC();
      }
      if (next === "SUMMARY_RETRYABLE") {
        state.backendActive = false;
        flushActiveTranscript();
        renderTranscript();
        cleanupWebRTC();
      }
      if (next === "FAILED") {
        cleanupWebRTC();
      }
    } else if (message) {
      ui.status.textContent = message;
    }
  }
}

function normalizeRole(role) {
  return String(role || "assistant").toLowerCase() === "user" ? "user" : "assistant";
}

function appendTranscriptDelta(role, delta) {
  if (!delta) return;
  const normalizedRole = normalizeRole(role);
  if (!state.activeTranscript || state.activeTranscript.role !== normalizedRole) {
    flushActiveTranscript();
    state.activeTranscript = { role: normalizedRole, text: "" };
  }
  state.activeTranscript.text += delta;
  scheduleTranscriptRender();
}

function finishTranscript(role, text) {
  const normalizedRole = normalizeRole(role);
  if (state.activeTranscript?.role === normalizedRole) {
    const finalText = text || state.activeTranscript.text;
    addCompletedTranscript(normalizedRole, finalText);
    state.activeTranscript = null;
  } else if (text.trim()) {
    addCompletedTranscript(normalizedRole, text);
  }
  scheduleTranscriptRender();
}

function flushActiveTranscript() {
  if (state.activeTranscript?.text.trim()) {
    addCompletedTranscript(
      state.activeTranscript.role,
      state.activeTranscript.text,
    );
  }
  state.activeTranscript = null;
}

function addCompletedTranscript(role, text) {
  const normalizedText = String(text ?? "").trim();
  if (!normalizedText) return;
  const previous = state.transcriptEntries.at(-1);
  const duplicate = previous?.role === role && previous.text === normalizedText;
  if (!duplicate) {
    state.transcriptEntries.push({ role, text: normalizedText });
  }
}

function scheduleTranscriptRender() {
  if (state.renderFrameId !== null) return;
  state.renderFrameId = requestAnimationFrame(() => {
    state.renderFrameId = null;
    renderTranscript();
  });
}

function renderTranscript() {
  renderOverlayCaption();
  if (!state.captionsEnabled) return;
  const entries = state.activeTranscript
    ? [...state.transcriptEntries, state.activeTranscript]
    : state.transcriptEntries;
  if (!entries.length) {
    ui.transcript.innerHTML = '<p class="empty">等待第一句话…</p>';
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const entry of entries.slice(-MAX_VISIBLE_TRANSCRIPT_ITEMS)) {
    const row = document.createElement("div");
    row.className = `utterance ${entry.role}`;
    const label = document.createElement("span");
    label.className = "speaker";
    label.textContent = entry.role === "user" ? "You" : "Tutor";
    const text = document.createElement("p");
    text.textContent = entry.text;
    row.append(label, text);
    fragment.append(row);
  }
  ui.transcript.replaceChildren(fragment);
  ui.transcript.scrollTop = ui.transcript.scrollHeight;
}

async function waitForIceGathering(pc) {
  if (pc.iceGatheringState === "complete") return;
  await waitForEvent(
    pc,
    "icegatheringstatechange",
    () => pc.iceGatheringState === "complete",
    ICE_TIMEOUT_MS,
    "ICE gathering timed out",
  );
}

async function waitForConnected(pc) {
  if (pc.connectionState === "connected") return;
  await waitForEvent(
    pc,
    "connectionstatechange",
    () => pc.connectionState === "connected",
    CONNECT_TIMEOUT_MS,
    "Live audio connection timed out",
    () => ["failed", "closed", "disconnected"].includes(pc.connectionState),
  );
}

function waitForEvent(target, eventName, success, timeoutMs, timeoutMessage, failed = () => false) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error(timeoutMessage)), timeoutMs);
    const listener = () => {
      if (success()) finish();
      else if (failed()) finish(new Error(`Connection ${target.connectionState}`));
    };
    const finish = (error) => {
      clearTimeout(timeout);
      target.removeEventListener(eventName, listener);
      error ? reject(error) : resolve();
    };
    target.addEventListener(eventName, listener);
    listener();
  });
}

async function startLesson() {
  if (!["READY", "COMPLETE"].includes(state.phase)) return;
  clearError();
  cleanupWebRTC();
  resetLessonView();
  setPhase("STARTING", "Requesting microphone…");

  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    const pc = new RTCPeerConnection();
    state.pc = pc;
    state.dataChannel = pc.createDataChannel("oai-events");
    state.dataChannel.addEventListener("message", handleDataChannelMessage);
    pc.addEventListener("track", (event) => {
      const [remoteStream] = event.streams;
      ui.audio.srcObject = remoteStream || new MediaStream([event.track]);
      void ui.audio.play().catch(() => {
        ui.status.textContent = "点击页面以允许播放导师语音";
      });
    });
    pc.addEventListener("connectionstatechange", () => {
      if (["failed", "closed"].includes(pc.connectionState) && state.phase === "LIVE") {
        showError(`Live audio connection ${pc.connectionState}`);
        setPhase("FAILED", "Audio connection lost");
        void abortBridge();
        cleanupWebRTC();
      }
    });
    for (const track of state.stream.getAudioTracks()) {
      pc.addTrack(track, state.stream);
    }

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    setPhase("STARTING", "Connecting to GPT Live…");
    await waitForIceGathering(pc);

    const result = await api("/api/start", {
      method: "POST",
      body: JSON.stringify({
        sdp: pc.localDescription.sdp,
        voice: ui.voice.value || "marin",
      }),
    });
    state.backendActive = true;
    if (!result?.sdp) throw new Error("Bridge returned no WebRTC answer");
    await pc.setRemoteDescription({ type: "answer", sdp: result.sdp });
    await waitForConnected(pc);

    state.muted = false;
    ui.mute.textContent = "Mute";
    setPhase("LIVE", "Live");
    startTimer();
  } catch (error) {
    await abortBridge();
    cleanupWebRTC();
    setPhase("FAILED", "Could not start");
    showError(error);
  }
}

function abortBridge() {
  if (!state.backendActive) return Promise.resolve();
  if (state.abortPromise) return state.abortPromise;
  state.abortPromise = api("/api/abort", {
    method: "POST",
    body: JSON.stringify({}),
  })
    .catch(() => {})
    .finally(() => {
      state.backendActive = false;
      state.abortPromise = null;
    });
  return state.abortPromise;
}

function handleDataChannelMessage(event) {
  let message;
  try {
    message = JSON.parse(event.data);
  } catch {
    return;
  }
  if (message.type === "session.started" || message.type === "session.updated") {
    ui.status.textContent = state.phase === "LIVE" ? "Live" : "GPT Live ready";
  }
}

function toggleMute() {
  if (state.phase !== "LIVE" || !state.stream) return;
  state.muted = !state.muted;
  for (const track of state.stream.getAudioTracks()) {
    track.enabled = !state.muted;
  }
  ui.mute.textContent = state.muted ? "Unmute" : "Mute";
  ui.status.textContent = state.muted ? "Muted" : "Live";
  ui.liveOrb.dataset.muted = String(state.muted);
}

function endLesson() {
  if (state.endPromise) return state.endPromise;
  if (!["LIVE", "SUMMARY_RETRYABLE"].includes(state.phase)) {
    return Promise.resolve();
  }

  state.endPromise = (async () => {
    const retrying = state.phase === "SUMMARY_RETRYABLE";
    clearError();
    stopTimer();
    disableMicrophone();
    setPhase(
      retrying ? "SUMMARIZING" : "ENDING",
      retrying ? "Retrying lesson summary…" : "Ending Live session…",
    );
    try {
      setPhase("SUMMARIZING", "Creating lesson summary…");
      const result = await api("/api/end", {
        method: "POST",
        body: JSON.stringify({}),
      });
      state.backendActive = false;
      flushActiveTranscript();
      renderTranscript();
      if (result?.retryable === true) {
        setPhase(
          "SUMMARY_RETRYABLE",
          result.message || "Summary timed out. Click to retry.",
        );
        showError(result.message || "总结超时；可以点击 Orb 重试。");
        return result;
      }
      if (typeof result?.summary === "string" && result.summary.trim()) {
        ui.summary.textContent = result.summary;
      } else {
        ui.summary.textContent = "本次对话已结束，但没有可用的总结。";
      }
      state.summaryWritten = result?.summaryWritten === true;
      setPhase("COMPLETE", "Lesson complete");
      return result;
    } catch (error) {
      if (error?.code === "SUMMARY_TIMEOUT") {
        state.backendActive = false;
        setPhase("SUMMARY_RETRYABLE", "Summary timed out. Click to retry.");
        showError(error);
        return {
          retryable: true,
          code: "SUMMARY_TIMEOUT",
          summaryWritten: false,
        };
      }
      await abortBridge();
      setPhase("FAILED", "Summary failed");
      showError(error);
    } finally {
      cleanupWebRTC();
      state.endPromise = null;
    }
  })();
  return state.endPromise;
}

function disableMicrophone() {
  for (const track of state.stream?.getAudioTracks() || []) {
    track.enabled = false;
  }
}

function cleanupWebRTC() {
  stopTimer();
  if (state.dataChannel) {
    state.dataChannel.removeEventListener("message", handleDataChannelMessage);
    try { state.dataChannel.close(); } catch {}
  }
  for (const track of state.stream?.getTracks() || []) track.stop();
  try { state.pc?.close(); } catch {}
  if (ui.audio.srcObject) {
    for (const track of ui.audio.srcObject.getTracks?.() || []) track.stop();
  }
  ui.audio.srcObject = null;
  state.pc = null;
  state.stream = null;
  state.dataChannel = null;
  state.muted = false;
  ui.mute.textContent = "Mute";
  ui.liveOrb.dataset.muted = "false";
}

function resetLessonView() {
  state.summaryWritten = null;
  state.transcriptEntries = [];
  state.activeTranscript = null;
  ui.summary.textContent = "对话结束后正在这里生成总结。";
  ui.timer.textContent = "00:00";
  renderTranscript();
}

function activateOverlayLesson() {
  if (state.phase === "READY" || state.phase === "COMPLETE") {
    void startLesson();
  } else if (
    state.phase === "LIVE" ||
    state.phase === "SUMMARY_RETRYABLE"
  ) {
    void endLesson();
  }
}

async function requestEndAndSummarize() {
  const result = await endLesson();
  return state.phase === "COMPLETE" && result?.summaryWritten === true;
}

function startTimer() {
  stopTimer();
  state.startedAt = Date.now();
  updateTimer();
  state.timerId = setInterval(updateTimer, 250);
}

function stopTimer() {
  if (state.timerId) clearInterval(state.timerId);
  state.timerId = null;
}

function updateTimer() {
  const seconds = Math.min(
    MAX_SESSION_SECONDS,
    Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000)),
  );
  const minutesPart = String(Math.floor(seconds / 60)).padStart(2, "0");
  const secondsPart = String(seconds % 60).padStart(2, "0");
  ui.timer.textContent = `${minutesPart}:${secondsPart}`;
  if (seconds >= MAX_SESSION_SECONDS && state.phase === "LIVE") {
    void endLesson();
  }
}

ui.start.addEventListener("click", startLesson);
ui.mute.addEventListener("click", toggleMute);
ui.end.addEventListener("click", () => void endLesson());
ui.captionsToggle.addEventListener("click", () => {
  setCaptionsEnabled(!state.captionsEnabled);
});
ui.voice.addEventListener("change", notifyVoices);
ui.overlayOrb.addEventListener("click", activateOverlayLesson);
document.addEventListener("click", () => {
  if (ui.audio.srcObject && ui.audio.paused) void ui.audio.play().catch(() => {});
});
window.addEventListener("pagehide", () => {
  state.eventsAbort?.abort();
  clearTimeout(state.eventsRetryId);
  if (state.renderFrameId !== null) cancelAnimationFrame(state.renderFrameId);
  disableMicrophone();
  cleanupWebRTC();
});

if (IS_OVERLAY) {
  ui.overlaySurface.hidden = false;
  window.companionOverlay = Object.freeze({
    requestEndAndSummarize,
    setCaptionPlacement,
    setCaptionsEnabled,
    setVoice,
  });
  setCaptionPlacement("right");
  setCaptionsEnabled(state.captionsEnabled);
  updateOverlayAction();
  renderOverlayCaption();
  postLiveShellMessage({
    type: "phase",
    phase: state.phase,
    summaryWritten: state.summaryWritten,
  });
  notifyVoices();
}

bootstrap().catch((error) => {
  setPhase("FAILED", "Bridge authentication failed");
  showError(error);
});
