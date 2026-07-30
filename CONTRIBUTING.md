# Contributing

Thank you for helping make short, frequent speaking practice more useful.

## Before opening a pull request

```bash
./scripts/validate.sh
```

This must pass without microphone, realtime, a Codex task write, or real
credentials.

## Pull-request scope

Prefer one focused change. Preserve the existing flow:

```text
Orb → realtime → transcript → End → grounded summary
→ exact task record → local Feynman state
```

Avoid adding a framework, daemon, account system, analytics SDK, updater,
global permission, or second learning-state pipeline unless a concrete bug
cannot be solved inside the current architecture.

## Test data

- Use invented transcripts only.
- Do not commit task, thread, session, account, or machine identifiers.
- Do not commit `.env`, diagnostics, Application Support data, screenshots of
  private work, or generated App bundles.
- New language profiles need synthetic fixtures for corrections, summary
  grounding, and review prompts.

## Compatibility changes

Codex realtime methods are experimental. A compatibility patch should include:

- the observed Codex CLI version;
- the generated experimental schema or official documentation used;
- a focused offline test;
- clear fail-closed behavior on older or incompatible versions.

Do not make the App depend on a private ChatGPT application-bundle path.

## Privacy and security

Read [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md). Do not weaken
loopback binding, bootstrap/CSRF checks, task-write validation, environment
isolation, or transcript grounding.

## License

By contributing, you agree that your contribution is licensed under the MIT
License used by this repository.
