# Privacy

Codex Speaking Companion is a local macOS client, but the conversation is not
an offline workflow. Read this document before speaking about sensitive
subjects.

## Data sent to the Codex service

During a lesson:

- microphone audio is sent through WebRTC to the service powering Codex
  realtime;
- realtime transcript events are collected in memory for the current lesson;
- bounded transcript segments may be sent to isolated ephemeral checkpoint
  turns every 20 accepted items or three minutes;
- checkpoint candidates remain in bridge memory; End sends those candidates
  plus the uncovered transcript tail to one final summary turn, or sends the
  complete bounded transcript when no checkpoint was accepted;
- the complete transcript and validated summary are sent to the dedicated
  Codex task as a lesson-record turn.

Data handled by Codex is governed by the terms and privacy controls that apply
to the user's Codex account or workspace.

## Data stored locally

Default directory:

```text
~/Library/Application Support/Codex Speaking Companion/
```

The App stores:

- `config.json`: schema version and the dedicated Codex task ID after an
  App-created task's first confirmed summary record, or immediately after an
  explicitly supplied existing task is validated;
- `pending-task-binding.json`: a transient recovery journal containing a
  pending task ID, a one-replacement counter, and—only after an exact remote
  summary record—the intended local learning-state update;
- `live-learning-state.json`: latest completed session metadata, next focus,
  and up to 200 Feynman review prompts;
- `diagnostics/*.json`: content-free lifecycle states, timestamps, event/source
  and checkpoint counts, summary duration, completion status, a random session
  ID, backend version, safe failure codes, SHA-256
  error/unknown-close-reason fingerprints, and a SHA-256 digest of the bound
  task ID;
- `Workspace/`: the local read-only working directory supplied to app-server.

Learning state, including a transient copy in the recovery journal, can contain
short exact transcript excerpts. Private JSON writes use randomized exclusive
temporary files and atomic replacement with mode `0600`; containing
directories are created with mode `0700`. The journal is removed after config
and learning state are both committed.

## Data not stored locally

The App does not intentionally store:

- raw microphone audio;
- SDP offers or answers;
- bootstrap tokens;
- authentication tokens or API keys;
- complete transcript text in diagnostics;
- checkpoint prompts, evidence, or source quotes in local files;
- app-server stderr content;
- browser cookies after the App exits;
- analytics or telemetry.

The task digest, backend-error fingerprint, and random session ID are
pseudonymous metadata, not anonymous data. They can still help correlate local
diagnostics or failures across one installation. Backend error text itself is
not saved.

The non-persistent WebView keeps no reusable browser session.

## Retention and deletion

To remove local learning data:

1. Quit Codex Speaking Companion.
2. Delete:

   ```text
   ~/Library/Application Support/Codex Speaking Companion/
   ```

This does not delete the dedicated Codex task. Delete or archive that task
separately in Codex if you also want to remove the remote lesson record.

There is no one-click data-clearing control in the source Alpha.

## Environment isolation

The App passes a small allowlist of environment variables to its child
processes. Unrelated shell credentials such as GitHub or cloud-provider tokens
are not forwarded.

The project uses the user's existing Codex login. It does not read, export, or
persist Codex credentials.

## Reports and public issues

Never post any of the following in a public issue:

- real transcripts or transcript excerpts;
- Codex task, thread, or session IDs;
- local configuration or diagnostics files;
- account names;
- desktop screenshots containing private work;
- tokens, cookies, SDP, or network captures.

Use a synthetic transcript and redact all identifiers.
