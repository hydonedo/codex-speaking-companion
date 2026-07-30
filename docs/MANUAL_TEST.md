# Manual Runtime Test

Offline CI is necessary but cannot prove microphone, WebRTC, Codex account
capability, or task persistence.

## Before a source tag

Use a test Codex task and non-sensitive speech. Complete:

1. Cold launch, first-task creation, and config persistence only after the
   first confirmed summary.
2. Five consecutive `Start → Live → End → summary` lessons.
3. Captions Off and On during one active lesson.
4. App switching while remote audio continues.
5. Hide and restore through the status item.
6. Hide and restore through the Dock icon.
7. Normal Quit during Live, confirming summary before exit.
8. One microphone-denied launch.
9. One network-interrupted lesson.
10. One sleep/wake recovery check.
11. One injected stop after exact task echo, confirming the pending journal
    completes config and learning-state commit on restart.
12. Two consecutive exact missing-rollout responses, confirming only the first
    may create a replacement and the second fails closed.
13. Say three invented, correct, natural sentences. Confirm the tutor responds
    to their meaning without introducing a correction or "You could say".
14. Say one invented sentence with a clear tense or agreement error. Confirm
    the tutor corrects at most that one high-value issue and continues the
    conversation.
15. End a fluent lesson with no material issues. Confirm grammar, expression,
    vocabulary, and Feynman issue queues remain empty instead of manufacturing
    feedback.
16. Use natural fragments or register variants such as `Probably tomorrow.`,
    `I haven't seen him in ages.`, and `I'm gonna grab some coffee.` Confirm
    they are not rewritten merely because a more formal alternative exists.
17. Produce one deliberately ambiguous or self-corrected utterance. Confirm the
    tutor asks for clarification when needed instead of guessing an error.
18. Point `CODEX_SPEAKING_CODEX_BIN` to an invented executable that reports
    `codex-cli 0.145.9`. Confirm startup fails before app-server, task creation,
    config, pending journal, microphone, or realtime, and shows an actionable
    `0.146.0 or later` message.
19. Complete a 10–15 minute lesson with at least 79 transcript items. Confirm
    background checkpoints do not interrupt audio and End produces one final
    summary.
20. Inject one checkpoint timeout. Confirm Live remains `LIVE`, no transcript
    or checkpoint file is created, and End covers the failed segment as tail.
21. Inject a final-summary timeout after realtime stops. Confirm the state is
    `SUMMARY_RETRYABLE`, not `FAILED`, and clicking the Orb retries summary
    without a second `thread/realtime/stop`.
22. Quit while `SUMMARY_RETRYABLE`. Confirm the App stays open unless the user
    explicitly chooses to abandon that summary.

## Required receipts

For every successful lesson, verify:

- both learner and tutor transcript roles exist;
- the summary uses only current-session evidence;
- every source quote exists in the captured transcript;
- grammar and expression corrections quote learner speech, never tutor output;
- every Feynman prompt links to one accepted feedback item;
- correct natural sentences are not rewritten merely to offer an alternative;
- the exact summary appears in the same dedicated Codex task;
- local learning state records the same session and transcript hash;
- the next lesson surfaces due Feynman review;
- no stale summary or cross-task write occurred.
- the task echo matches the rendered summary byte for byte;
- the pending journal is absent after a fully committed lesson.
- checkpoint diagnostics contain counts and timing only, never transcript,
  source quotes, or generated checkpoint content;
- Feynman prompts are generated once in the final summary, never in a
  checkpoint.

An empty or one-sided transcript, unconfirmed task write, forced termination,
or transport close before End is a failure, not a completed lesson.

## Clean-machine gate

Before publishing a downloadable binary, build and install on a second macOS
user or clean machine. Verify Node/Codex discovery, microphone permission,
Gatekeeper behavior, complete removal, and absence of developer paths.
