# Changelog

## 0.1.0-experimental - Unreleased

- Curated the proven Orb/lyrics Product App into a source-only public tree.
- Removed personal paths, fixed task IDs, private ChatGPT bundle dependencies,
  runtime data, screenshots, backups, and retired prototypes.
- Added public Codex CLI discovery.
- Added first-launch creation and persistent reuse of one dedicated lesson
  task.
- Moved configuration, learning state, and diagnostics to Application Support.
- Replaced broad child-environment inheritance with an allowlist.
- Added offline configuration tests, source validation, and macOS CI.
- Made the macOS CI install its explicit ripgrep validation dependency.
- Added English and Simplified Chinese README entry points, with an explicit
  boundary between the verified English-target/Chinese-coaching profile and
  unimplemented multilingual roadmap items.
- Added privacy, security, contributing, known-issues, architecture, asset,
  and manual-test documentation.
- Recorded the maintainer's 2026-07-30 confirmation that the Orb was generated
  specifically for this project and approved for MIT redistribution.
- Removed three obsolete Codex feature-disable arguments that caused public
  `codex-cli 0.136.0` to exit before app-server initialization, and added a
  regression guard for those retired flags.
- Accepted the public CLI's omitted `canAcceptDirectInput` response field while
  still rejecting an explicit `false`, a mismatched task, or a non-idle task.
- Delayed first-task config persistence until the first exact summary record is
  confirmed, preventing a pre-summary backend failure from becoming the
  learner's long-term task binding.
- Added a private atomic pending-task journal, interrupted local summary-commit
  recovery, and a one-replacement limit for an exact structured
  `no rollout found` response; every other resume error still fails closed.
- Made task-summary confirmation byte-exact before config or learning state can
  advance.
- Hardened private JSON writes with randomized exclusive `0600` temporary
  files, file sync, and atomic replacement; ignored and rejected runtime
  journals from public source trees.
- Replaced raw realtime close-reason diagnostics with an allowlisted code or a
  SHA-256 fingerprint.
- Added content-free realtime start error codes and message fingerprints to
  private diagnostics without storing backend error text.
- Made realtime correction explicitly optional and precision-first: correct,
  natural learner English now receives a conversational response instead of a
  mandatory rewrite.
- Changed summary guidance to prefer empty feedback arrays over speculative
  grammar, expression, vocabulary, or Feynman items.
- Required correction evidence to come from learner speech, rejected
  cosmetic-only rewrites, capped each feedback category at three items, and
  required every Feynman prompt to link to an accepted feedback item.
- Added a fail-fast `codex-cli 0.146.0` minimum-version check before app-server
  initialization, workspace creation, or Codex task creation.
- Updated compatibility documentation to record the successful official
  stable 0.146.0 core-flow acceptance and reject the incompatible 0.136 path.
- Added a guarded user-level installer that places a Launch Services-preferred
  App in `~/Applications`, serializes concurrent installs, and validates both
  first install and replacement, plus bilingual Spotlight, Finder, and
  optional user-controlled Dock instructions after a full Quit.
- Removed the provisional public contact email; GitHub Issues and Private
  Vulnerability Reporting remain the published project channels.
- Added serialized, best-effort rolling evidence checkpoints every 20 accepted
  transcript items or three minutes. Checkpoints are ephemeral, memory-only,
  learner-evidence validated, and never generate Feynman prompts.
- Changed End to merge validated checkpoints with the uncovered transcript
  tail before one final summary, while falling back to the complete bounded
  transcript when no checkpoint succeeds.
- Added per-turn timeouts with official `turn/interrupt`, terminal
  confirmation before final-summary retry, fail-closed checkpoint cleanup, a
  `SUMMARY_RETRYABLE` state, and summary-only retry without a second realtime
  stop.
- Added retry-aware Orb, browser, menu-bar, and safe-Quit behavior, plus
  79-item, 120-item, 60,000-character, privacy, and integration regression
  coverage.

No release tag, binary distribution, Developer ID signing, or notarization has
occurred.
