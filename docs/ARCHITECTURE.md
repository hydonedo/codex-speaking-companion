# Architecture

Codex Speaking Companion intentionally keeps one learning pipeline.

```mermaid
flowchart LR
    U["Learner"] -->|microphone| W["Non-persistent WKWebView"]
    W -->|WebRTC| R["Codex realtime"]
    R -->|audio + transcript events| W
    W -->|End| B["Loopback Node bridge"]
    B -->|isolated summary turn| S["Grounded summary validator"]
    S -->|exact record turn| T["Dedicated Codex task"]
    S -->|review prompts + next focus| L["Local learning state"]
    L -->|due Feynman prompts| R
```

## Native shell

The AppKit process owns:

- the floating panel;
- menu-bar and Dock recovery;
- window movement and caption sizing;
- microphone permission policy;
- one Node child process;
- safe Quit.

It does not parse audio, own the transcript, create summaries, or keep a second
learning database.

## Web surface

One retained, non-persistent `WKWebView` owns:

- browser microphone capture;
- WebRTC peer connection;
- remote audio playback;
- optional captions;
- Start and End intents.

The page can resize between an Orb and a caption strip without reloading the
WebView or replacing the active session.

## Local bridge

The zero-dependency Node bridge:

- binds HTTP only to `127.0.0.1`;
- uses a one-time bootstrap token, private cookie, and CSRF token;
- launches one process-scoped `codex app-server`;
- owns the 15-minute automatic End;
- validates the current transcript and summary source quotes;
- writes one exact summary record to the dedicated task;
- updates local Feynman review state atomically.

The bridge never handles PCM and does not store raw audio.

## Task binding

Configuration priority:

1. `CODEX_SPEAKING_THREAD_ID`;
2. a recorded-summary commit awaiting local recovery;
3. Application Support `config.json`;
4. a pending task-binding journal;
5. create one pending task on the first normal launch.

An environment-selected existing task is validated and persisted immediately.
The pending promotion path applies to tasks the App creates.

Validation and dry-run modes never create a task. A configured task that is
invalid, busy, or unable to accept direct input fails closed; the bridge does
not silently create another task. A newly created task ID is written to
`config.json` only after the first exact summary record is confirmed, so a
pre-summary transport failure cannot become the long-term binding. Before that
point, a private `0600` journal preserves the pending ID across App restarts.
The sole replacement exception is a normal launch where the structured
`thread/resume` response exactly reports that the expected ID has no rollout.
The journal permits at most one automatic replacement; another such response
fails closed and requires an explicit reset.

After an exact byte-for-byte summary echo, the bridge atomically stages the
intended learning state in the journal, then commits `config.json`, then
`live-learning-state.json`, and finally removes the journal. A restart can
finish an interrupted local commit without creating or writing another task.

## Runtime files

```text
~/Library/Application Support/Codex Speaking Companion/
├── config.json
├── pending-task-binding.json
├── live-learning-state.json
├── diagnostics/
└── Workspace/
```

Private JSON files use randomized exclusive temporary files, file sync, atomic
rename, and mode `0600`. The pending journal is transient during the normal
success path. Dry-run, preflight, and validation modes do not finish a pending
local summary commit.

## Upstream boundary

The App uses public Codex CLI discovery and `codex app-server --listen
stdio://`. Realtime endpoints remain experimental. The App does not modify
Codex, attach to an existing Codex Desktop call, inspect authentication tokens,
or depend on a signed ChatGPT application resource.
