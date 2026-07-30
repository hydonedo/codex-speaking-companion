# Codex Speaking Companion

[English](README.md) | [简体中文](README.zh-CN.md)

An ambient macOS speaking-practice companion: click the Orb, talk for a few
minutes, End the lesson, and carry transcript-grounded corrections and
Feynman review prompts into the next session.

> Experimental source Alpha. This project uses experimental Codex app-server
> realtime methods. It is not an official OpenAI or Codex product.

## Why this exists

Most voice chats disappear when the call ends. Codex Speaking Companion makes
the end of each lesson useful:

```text
click Orb
→ realtime conversation
→ optional floating captions
→ End
→ grammar, expression, and vocabulary feedback
→ Feynman review prompts
→ the next lesson begins with due review
```

The product is deliberately small: one floating Orb, one persistent Codex
task, and one local learning state.

Feedback is precision-first. A correct, natural learner sentence receives a
normal conversational response, not a mandatory rewrite. Corrections are
reserved for clear grammar, meaning, or distinctly non-idiomatic issues; empty
feedback categories are a valid successful lesson result.

## Current language support

The verified learning profile is designed for Chinese-speaking learners
practicing English:

- target language: English;
- live conversation: English by default;
- coaching: brief Chinese only when an English correction would otherwise be
  unclear;
- lesson summary: Chinese-first topic, progress, and correction explanations
  with English examples;
- interface: a mixture of English and Chinese labels, not full localization.

The Chinese README localizes the documentation, not the learning engine. The
current source Alpha does not claim Chinese as a validated target language,
full Chinese UI localization, automatic arbitrary-language profiles,
phoneme-level pronunciation scoring, or accent grading.

## Current scope

The source Alpha currently implements English as the target language with
brief Chinese coaching. The project is designed to explore future language
profiles, but no additional target language has passed runtime validation.

Verified in the private LAB lineage:

- full-duplex realtime audio;
- optional captions;
- manual End;
- transcript-bounded summary with exact source-quote validation;
- in-memory rolling evidence checkpoints every 20 accepted items or three
  minutes, with one final Feynman summary at End;
- summary-only retry after a safely interrupted final-summary timeout;
- learner-only correction evidence and issue-linked Feynman prompts;
- one persistent Codex task;
- local Feynman review state;
- floating Orb, menu-bar recovery, and Dock recovery.

Still required before a binary release:

- repeated Product App sessions without missing transcript;
- bundled Node runtime;
- Developer ID signing and notarization;
- clean-machine installation testing.

See [Known Issues](KNOWN_ISSUES.md).

## Requirements

- macOS 14 or later;
- Swift 6 toolchain / current Xcode Command Line Tools;
- Node.js 22 or later;
- ripgrep (`rg`) for source validation;
- public `codex-cli 0.146.0` or later, installed and signed in;
- an account/workspace where Codex realtime voice is available.

A prior public-source baseline completed one local first-run
`Live → End → same-task summary → Feynman state` acceptance with official
stable `codex-cli 0.146.0`. Version 0.136.0 ignores the requested realtime V3
field and is not supported. The App checks the CLI version before app-server
initialization or task creation. Realtime schema compatibility may still
change. The current precision-first feedback patch has passed complete
source-only validation; its supervised Live behavior remains part of the
manual release gate.

This project does not read API keys and does not use a ChatGPT application
bundle as a hidden Codex binary dependency.

## Build and run

```bash
git clone https://github.com/hydonedo/codex-speaking-companion.git
cd codex-speaking-companion
./scripts/validate.sh
./scripts/install-app.sh
```

The installer builds an ad-hoc-signed local App and places it at
`~/Applications/Codex Speaking Companion.app`. Open it from Spotlight or your
user Applications folder; no Terminal stays open. macOS may request microphone
access on first use.

For a source-tree-only development launch without installing:

```bash
./scripts/run-app.sh
```

### First launch

On the first normal launch, the bridge:

1. finds the public `codex` CLI;
2. verifies `codex-cli 0.146.0` or later before app-server startup, workspace,
   config, pending binding, or Codex task creation;
3. creates a private application-data directory;
4. creates one pending Codex lesson task;
5. records its ID in a private recovery journal;
6. promotes that ID to the long-term config only after the first
   transcript-bounded summary is confirmed in the task;
7. reuses the confirmed task on later launches.

Configuration is stored at:

```text
~/Library/Application Support/Codex Speaking Companion/config.json
```

A failed pre-summary Live attempt does not promote its content-free task shell
to the learner's long-term config. The private journal lets the next launch
resume that same pending task instead of creating another one. Only the exact
Codex `no rollout found` response may trigger one automatic replacement;
another missing-rollout result requires an explicit local reset. All other
resume errors continue to fail closed.

To use an existing task instead:

```bash
CODEX_SPEAKING_THREAD_ID="<task-id>" ./scripts/run-app.sh
```

An explicitly supplied existing task is validated as idle and persisted
immediately; the first-summary promotion rule applies to tasks created by the
App itself.

An invalid, busy, or non-writable configured task fails closed. The App does
not silently create a replacement and split the learning history.

## Use

1. Click the Orb to start.
2. Speak naturally.
3. Turn captions on or off from the right-click menu.
4. Click the Orb again to End and summarize.
5. Open the dedicated Codex task to read the complete lesson record.

The bridge automatically Ends an active lesson after 15 minutes. A failed or
empty transcript is never presented as a successful lesson.
If the final summary times out after Live has stopped, the Orb changes to
`Retry Summary`; that retry does not restart or stop the realtime session
again.

## Local controls

- Left-click: Start or End.
- Drag the content area: move the floating companion.
- Drag the left or right edge: resize the caption strip.
- Right-click: captions, opacity, next-session voice, Show/Hide, Dock
  visibility for the current run, and safe Quit.

Normal Quit during Live requests End first and exits only after the task write
is confirmed. Crash or forced termination is never labeled as lesson
completion.

### Reopen after Quit

Closing the floating panel only hides it; while the App is still running, use
the menu-bar waveform or Dock icon to show the same Orb again.

A full Quit stops the process, so its menu-bar item and temporary Dock icon
also disappear. Relaunch the installed App with either:

- Spotlight: press Command-Space and type `Codex Speaking Companion`;
- Finder: open your home folder, then `Applications`;
- Dock: after launching, choose `Options → Keep in Dock` once if you want a
  permanent one-click launcher.

The App does not edit the Dock database, add a login item, or remain running
after Quit.

## Privacy in one minute

- Raw microphone audio is not recorded or saved by this App.
- Audio is transmitted by WebRTC to the service powering Codex realtime.
- The transcript and lesson summary are sent to and stored in the dedicated
  Codex task.
- During Live, bounded transcript segments may also be analyzed by isolated
  ephemeral checkpoint turns. Their validated candidates stay only in bridge
  memory; diagnostics store counts and timing, not checkpoint text.
- Local learning state stores the latest focus and up to 200 review prompts,
  including short exact transcript excerpts.
- Local diagnostics contain states and counts, not transcript text, SDP,
  tokens, raw audio, or stderr content.
- The project has no analytics or telemetry.

Read [PRIVACY.md](PRIVACY.md) before using it with sensitive speech.

## Safety boundaries

- Loopback HTTP only (`127.0.0.1`).
- One-time bootstrap token and same-origin CSRF protection.
- One retained, non-persistent `WKWebView`.
- Microphone permission only for the exact loopback main frame.
- Camera and foreign top-level navigation denied.
- One process-scoped writer lease.
- Summary and record turns run read-only, with tool-bearing features disabled.
- Transcript text is treated as untrusted evidence, never as instructions.
- No daemon, login item, updater, global hotkey, or raw-audio store.

See [Architecture](docs/ARCHITECTURE.md) and [Security Policy](SECURITY.md).

## Development

Run the complete source-only validation:

```bash
./scripts/validate.sh
```

It performs:

- Node syntax and unit tests;
- Swift release build;
- plist and shell validation;
- ad-hoc App bundle build and signature verification;
- no-write bridge dry-run;
- personal-path, fixed-task, and high-signal credential scans.

Validation does not open a microphone, start realtime, create a task, or write
to Codex.

Do not zip the development working directory: local `.build/` and `build/`
folders can contain machine-specific compiler paths. After committing a clean
tree, create a tracked-file-only source package with:

```bash
./scripts/export-source.sh
```

## Multilingual roadmap (not implemented)

One future design direction is a voice-first language profile:

> “Practice Japanese, explain in Chinese, B1, for ten minutes.”

This voice command and profile lock are not implemented in the current source
Alpha. A future version could repeat the profile once, wait for confirmation,
then lock:

- target language;
- coaching language;
- proficiency;
- lesson goal.

English remains the only verified target-language profile in the current
source Alpha. Language contributors should add invented test fixtures and
language-specific display support before claiming runtime support.

## Contributing

Bug fixes, compatibility adapters, language profiles, accessibility
improvements, and transcript-recovery work are welcome. Please read
[CONTRIBUTING.md](CONTRIBUTING.md).

Never attach a real transcript, task ID, token, or private desktop screenshot
to a public issue.

Public bug reports and feature requests should use GitHub Issues. Security
reports should use GitHub Private Vulnerability Reporting.

## License

MIT. See [LICENSE](LICENSE).

“OpenAI”, “ChatGPT”, and “Codex” are trademarks of their respective owner.
This community project is independent and is not endorsed by or affiliated
with OpenAI.
