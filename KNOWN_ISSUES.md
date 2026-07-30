# Known Issues

## Experimental Codex realtime protocol

`thread/realtime/*` is an experimental app-server surface. One local
public-source baseline `Live → End → same-task summary → Feynman state`
acceptance passed with official stable `codex-cli 0.146.0`. Version 0.136.0 is
incompatible with the requested realtime V3/Cove path and is rejected before
app-server initialization or task creation. The current precision-first
feedback patch has passed source-only validation but not a new supervised Live
lesson. Later Codex versions may still change methods, fields, capabilities,
feature names, or notifications.

The rolling-summary checkpoint and summary-retry patch has passed offline
source, unit, Swift build, packaging, privacy, and temporary-install
validation, but has not yet passed a supervised 10–15 minute lesson. In
particular, the upstream app-server's ability to accept an isolated ephemeral
checkpoint turn while realtime remains active still requires runtime
confirmation. A rejected checkpoint is disabled for that lesson and falls
back to final transcript processing without failing Live.

The App fails closed on an incompatible response. It does not attempt broad
automatic retries; a final-summary timeout with confirmed safe turn
termination requires an explicit Orb click to retry.

Earlier supervised attempts exposed three retired feature flags, an omitted
`canAcceptDirectInput` response field, and the old-CLI protocol mismatch before
the stable 0.146.0 run completed the full core flow. Repeated-session,
sleep/wake, network-interruption, and clean-machine gates remain pending.

## Missing learner transcript

A prior Product Preview session established realtime but received no usable
learner transcript. It correctly returned `NO_LEARNER_TRANSCRIPT`, wrote no
summary, and left learning state unchanged.

This failure still needs repeated testing across permission state, audio
routes, sleep/wake, and network changes. An empty or one-sided transcript is
never accepted for a lesson summary.

## Source-only dependencies

The Alpha does not bundle Node.js or Codex CLI. Opening the App without a
discoverable Node.js 22 runtime or public Codex CLI shows a startup error.

## Pre-summary task materialization

Codex does not expose a readable rollout for a task until it has a turn. The App
therefore stores a new ID in a private pending journal and promotes it to
`config.json` only after the first exact summary record is confirmed. A crash
or backend failure before that point can still leave a content-free upstream
shell, but the next launch resumes the same pending ID rather than creating an
unbounded series of shells. Existing pre-Alpha configurations created before
this fix may still point to an unreadable shell. On a normal launch, the App
replaces only the structured, exact `no rollout found` case and records that
replacement in the journal. One replacement is the automatic limit; a second
missing-rollout result fails closed. Busy, mismatched, permission, timeout,
authentication, and other resume failures also fail closed.

The journal recovers an interruption after a summary has been staged locally.
A process termination in the very small interval after the remote exact echo
but before that staging write can leave the summary in the Codex task without
the corresponding local learning-state update. The pending task binding is
still retained, but that session may require manual reconciliation.

## Local development signature

`scripts/build-app.sh` creates an ad-hoc-signed local App. There is no
Developer ID signature, notarization, DMG, Homebrew formula, update channel, or
clean-machine binary guarantee yet.

## English-only verified profile

The current realtime and summary prompts are optimized for English practice
with brief Chinese explanations. Multilingual profile confirmation and
language-specific aids are roadmap items, not current claims.

## Transcript limitations

Realtime transcripts can be incomplete or non-verbatim. Feedback is grounded
to captured transcript text, but it is not phoneme-level pronunciation or
accent scoring.

## No one-click data deletion

Local learning state must currently be removed manually from Application
Support. The dedicated Codex task must be removed separately.

## Process-scoped operation

The App has no login item, daemon, or background helper. Quit stops the bridge.
The status item and Dock recovery entry exist only while the App is running.
The source installer provides a stable user-level Applications entry for
relaunch, but it does not start the App at login or pin it to the Dock.
