# Security Policy

## Supported versions

This project is an Experimental Alpha. Security fixes are applied only to the
latest `main` branch and the newest source release.

## Reporting a vulnerability

Use GitHub Private Vulnerability Reporting when the repository is public.
Please do not open a public issue for a security vulnerability.
If Private Vulnerability Reporting is unavailable, do not disclose the issue
publicly; no fallback security email is currently published.

Do not include real speech, transcripts, task IDs, account information,
credentials, or private screenshots. A minimal synthetic reproduction is
preferred.

## Security invariants

Changes must preserve:

- loopback-only HTTP binding;
- one-time bootstrap authentication and same-origin CSRF checks;
- exact-origin microphone permission;
- denial of camera and foreign top-level navigation;
- non-persistent WebView storage;
- the single-writer lease;
- read-only, no-tool summary and record turns;
- transcript-as-untrusted-data handling;
- no raw-audio retention;
- at-most-once End and summary dispatch;
- fail-closed behavior for ambiguous task writes;
- an allowlisted child-process environment.

A pull request that weakens one of these boundaries must include a threat
model, focused tests, and explicit maintainer review.

## Out of scope

This source Alpha does not install a daemon, login item, global shortcut,
updater, browser extension, Codex plugin, or system network configuration.
Please do not report their absence as a vulnerability.

The experimental upstream realtime protocol may change. Compatibility failure
should produce a clear error and must never silently select a different task
or mark an incomplete lesson as complete.
