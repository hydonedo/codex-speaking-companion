import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSummaryPrompt } from "./core.mjs";
import {
  CHECKPOINT_ITEM_INTERVAL,
  CHECKPOINT_TIME_INTERVAL_MS,
  MAX_MERGED_EVIDENCE_BYTES,
  MAX_MERGED_EVIDENCE_ITEMS,
  MAX_MERGED_ITEMS_PER_CATEGORY,
  advanceCheckpointCursor,
  buildCheckpointPrompt,
  buildFinalMergePrompt,
  createCheckpointCursor,
  createFinalMergePlan,
  mergeValidatedCheckpoints,
  planNextCheckpoint,
  selectCompactFinalPrompt,
  snapshotTranscript,
  validateCheckpoint,
} from "./rolling-summary.mjs";

const sessionId = "rolling-session-test";

function fixedLengthText(prefix, length) {
  assert.ok(prefix.length <= length);
  return `${prefix}${"x".repeat(length - prefix.length)}`;
}

function alternatingEntries(count, totalChars = null) {
  const baseLength =
    totalChars === null ? 40 : Math.floor(totalChars / count);
  const remainder = totalChars === null ? 0 : totalChars % count;
  return Array.from({ length: count }, (_, index) => {
    const prefix = `utterance-${String(index).padStart(3, "0")}-`;
    const length = baseLength + (index < remainder ? 1 : 0);
    return {
      role: index % 2 === 0 ? "user" : "assistant",
      text: fixedLengthText(prefix, Math.max(prefix.length, length)),
    };
  });
}

function emptyCheckpointValue(plan, overrides = {}) {
  return {
    schemaVersion: 1,
    sessionId: plan.sessionId,
    startIndex: plan.startIndex,
    endIndexExclusive: plan.endIndexExclusive,
    segmentSha256: plan.segmentSha256,
    topicHint: "",
    progressHint: "",
    grammar: [],
    expressions: [],
    vocabulary: [],
    ...overrides,
  };
}

function collectItemCheckpoints(entries, startedAtMs = 0) {
  let cursor = createCheckpointCursor(startedAtMs);
  const checkpoints = [];
  let nowMs = startedAtMs;
  while (true) {
    const plan = planNextCheckpoint({
      sessionId,
      entries,
      cursor,
      nowMs,
    });
    if (!plan) break;
    const checkpoint = validateCheckpoint(
      emptyCheckpointValue(plan),
      plan,
    );
    checkpoints.push(checkpoint);
    nowMs += 1;
    cursor = advanceCheckpointCursor(cursor, checkpoint, nowMs);
  }
  return { cursor, checkpoints };
}

test("79 items and 6000 transcript characters produce three 20-item checkpoints and a 19-item tail", () => {
  const entries = alternatingEntries(79, 6_000);
  const snapshot = snapshotTranscript(entries);
  assert.equal(snapshot.itemCount, 79);
  assert.equal(snapshot.textCharCount, 6_000);

  const { cursor, checkpoints } = collectItemCheckpoints(entries);
  assert.deepEqual(
    checkpoints.map((checkpoint) => [
      checkpoint.startIndex,
      checkpoint.endIndexExclusive,
    ]),
    [
      [0, 20],
      [20, 40],
      [40, 60],
    ],
  );
  assert.equal(cursor.nextIndex, 60);

  const finalPlan = createFinalMergePlan({
    sessionId,
    entries,
    cursor,
    checkpoints,
  });
  assert.equal(finalPlan.coveredItemCount, 60);
  assert.equal(finalPlan.tailEntries.length, 19);
  assert.equal(finalPlan.acceptedItemCount, 79);
  assert.equal(
    finalPlan.fullTranscriptSha256,
    snapshot.transcriptSha256,
  );
  assert.deepEqual(
    finalPlan.fullEntries,
    snapshot.entries,
  );
});

test("120-item boundary creates six contiguous checkpoints and excludes item 121", () => {
  const entries = alternatingEntries(121);
  entries[120] = {
    role: "user",
    text: "ITEM-121-MUST-NOT-APPEAR",
  };
  const snapshot = snapshotTranscript(entries);
  assert.equal(snapshot.itemCount, 120);
  assert.doesNotMatch(
    snapshot.transcript,
    /ITEM-121-MUST-NOT-APPEAR/,
  );

  const { cursor, checkpoints } = collectItemCheckpoints(entries);
  assert.equal(checkpoints.length, 6);
  assert.equal(cursor.nextIndex, 120);
  assert.deepEqual(
    checkpoints.map((checkpoint) => checkpoint.endIndexExclusive),
    [20, 40, 60, 80, 100, 120],
  );

  const finalPlan = createFinalMergePlan({
    sessionId,
    entries,
    cursor,
    checkpoints,
  });
  assert.equal(finalPlan.tailEntries.length, 0);
  assert.doesNotMatch(
    buildFinalMergePrompt(finalPlan),
    /ITEM-121-MUST-NOT-APPEAR/,
  );
});

test("60000-character boundary is stable and excludes the first overflowing entry", () => {
  const entries = Array.from({ length: 16 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    text: fixedLengthText(`block-${index}-`, 4_000),
  }));
  entries[15] = {
    role: "assistant",
    text: fixedLengthText("OVERFLOW-MUST-NOT-APPEAR-", 4_000),
  };

  const snapshot = snapshotTranscript(entries);
  assert.equal(snapshot.itemCount, 15);
  assert.equal(snapshot.textCharCount, 60_000);
  assert.doesNotMatch(
    snapshot.transcript,
    /OVERFLOW-MUST-NOT-APPEAR/,
  );
});

test("checkpoint planning triggers at 20 items or 180 seconds and not before", () => {
  const cursor = createCheckpointCursor(1_000);
  assert.equal(CHECKPOINT_ITEM_INTERVAL, 20);
  assert.equal(CHECKPOINT_TIME_INTERVAL_MS, 180_000);

  assert.equal(
    planNextCheckpoint({
      sessionId,
      entries: alternatingEntries(19),
      cursor,
      nowMs: 180_999,
    }),
    null,
  );

  const timePlan = planNextCheckpoint({
    sessionId,
    entries: alternatingEntries(19),
    cursor,
    nowMs: 181_000,
  });
  assert.equal(timePlan.triggeredBy, "time");
  assert.equal(timePlan.endIndexExclusive, 19);

  const itemPlan = planNextCheckpoint({
    sessionId,
    entries: alternatingEntries(20),
    cursor,
    nowMs: 1_001,
  });
  assert.equal(itemPlan.triggeredBy, "items");
  assert.equal(itemPlan.endIndexExclusive, 20);
});

test("cursor advances only through the validated checkpoint range", () => {
  const cursor = createCheckpointCursor(0);
  const plan = planNextCheckpoint({
    sessionId,
    entries: alternatingEntries(40),
    cursor,
    nowMs: 1,
  });
  const checkpoint = validateCheckpoint(
    emptyCheckpointValue(plan),
    plan,
  );
  const advanced = advanceCheckpointCursor(cursor, checkpoint, 2);
  assert.deepEqual(advanced, {
    nextIndex: 20,
    lastCheckpointAtMs: 2,
    checkpointCount: 1,
  });
  assert.throws(
    () => advanceCheckpointCursor(advanced, checkpoint, 3),
    /does not start at the current cursor/,
  );
});

test("checkpoint prompt fixes the range and hash and forbids review generation", () => {
  const plan = planNextCheckpoint({
    sessionId,
    entries: alternatingEntries(20),
    cursor: createCheckpointCursor(0),
    nowMs: 1,
  });
  const prompt = buildCheckpointPrompt(plan);
  assert.match(prompt, new RegExp(plan.segmentSha256));
  assert.match(prompt, /range must be exactly \[0, 20\)/);
  assert.match(
    prompt,
    /Do not return reviewPrompts, Feynman exercises, nextFocus/,
  );
  const shape = prompt.slice(
    prompt.indexOf("Required JSON shape:"),
    prompt.indexOf("<checkpoint_transcript"),
  );
  assert.doesNotMatch(shape, /"reviewPrompts"/);
  assert.doesNotMatch(shape, /"nextFocus"/);
});

test("checkpoint validation binds session, range, and segment hash", () => {
  const plan = planNextCheckpoint({
    sessionId,
    entries: alternatingEntries(20),
    cursor: createCheckpointCursor(0),
    nowMs: 1,
  });
  for (const [overrides, pattern] of [
    [{ sessionId: "wrong-session" }, /sessionId does not match/],
    [{ startIndex: 1 }, /range does not match/],
    [{ endIndexExclusive: 19 }, /range does not match/],
    [{ segmentSha256: "0".repeat(64) }, /segmentSha256 does not match/],
  ]) {
    assert.throws(
      () =>
        validateCheckpoint(
          emptyCheckpointValue(plan, overrides),
          plan,
        ),
      pattern,
    );
  }
  assert.throws(
    () =>
      validateCheckpoint(
        {
          ...emptyCheckpointValue(plan),
          reviewPrompts: [],
        },
        plan,
      ),
    /unexpected or missing fields/,
  );
});

test("checkpoint evidence must quote learner speech, not assistant or fabricated text", () => {
  const entries = alternatingEntries(20);
  entries[0] = {
    role: "user",
    text: "I go there yesterday.",
  };
  entries[1] = {
    role: "assistant",
    text: "Try: I went there yesterday.",
  };
  const plan = planNextCheckpoint({
    sessionId,
    entries,
    cursor: createCheckpointCursor(0),
    nowMs: 1,
  });

  const accepted = validateCheckpoint(
    emptyCheckpointValue(plan, {
      grammar: [
        {
          sourceQuote: "I go there yesterday.",
          correction: "I went there yesterday.",
          explanationZh: "完成的过去动作使用一般过去时。",
        },
      ],
    }),
    plan,
  );
  assert.equal(accepted.grammar.length, 1);

  for (const sourceQuote of [
    "Try: I went there yesterday.",
    "This sentence was never spoken.",
  ]) {
    assert.throws(
      () =>
        validateCheckpoint(
          emptyCheckpointValue(plan, {
            grammar: [
              {
                sourceQuote,
                correction: "I went there yesterday.",
                explanationZh: "测试证据边界。",
              },
            ],
          }),
          plan,
        ),
      /not found in learner speech/,
    );
  }
});

test("checkpoint evidence rejects cosmetic rewrites and more than four total issues", () => {
  const entries = alternatingEntries(20);
  entries[0] = {
    role: "user",
    text: "I go there yesterday and I need some help.",
  };
  const plan = planNextCheckpoint({
    sessionId,
    entries,
    cursor: createCheckpointCursor(0),
    nowMs: 1,
  });
  assert.throws(
    () =>
      validateCheckpoint(
        emptyCheckpointValue(plan, {
          grammar: [
            {
              sourceQuote: "I go there yesterday",
              correction: "I go there yesterday!",
              explanationZh: "仅标点变化不构成纠正。",
            },
          ],
        }),
        plan,
      ),
    /cosmetic-only rewrite/,
  );

  const quote = "I need some help";
  assert.throws(
    () =>
      validateCheckpoint(
        emptyCheckpointValue(plan, {
          grammar: [
            {
              sourceQuote: quote,
              correction: "I needed some help",
              explanationZh: "测试。",
            },
            {
              sourceQuote: quote,
              correction: "I require some help",
              explanationZh: "测试。",
            },
          ],
          expressions: [
            {
              sourceQuote: quote,
              naturalVersion: "I could use some help",
              usageZh: "测试。",
            },
            {
              sourceQuote: quote,
              naturalVersion: "I would appreciate some help",
              usageZh: "测试。",
            },
          ],
          vocabulary: [
            {
              term: "help",
              meaningZh: "帮助",
              example: "I need help.",
              sourceQuote: quote,
            },
          ],
        }),
        plan,
      ),
    /too many feedback items/,
  );
});

test("checkpoint merge is range-ordered and deduplicates repeated evidence independently of completion order", () => {
  const repeated = "I go there yesterday.";
  const entries = alternatingEntries(40);
  entries[0] = { role: "user", text: repeated };
  entries[20] = { role: "user", text: repeated };

  let cursor = createCheckpointCursor(0);
  const firstPlan = planNextCheckpoint({
    sessionId,
    entries,
    cursor,
    nowMs: 1,
  });
  const first = validateCheckpoint(
    emptyCheckpointValue(firstPlan, {
      topicHint: "过去经历",
      grammar: [
        {
          sourceQuote: repeated,
          correction: "I went there yesterday.",
          explanationZh: "使用一般过去时。",
        },
      ],
    }),
    firstPlan,
  );
  cursor = advanceCheckpointCursor(cursor, first, 2);

  const secondPlan = planNextCheckpoint({
    sessionId,
    entries,
    cursor,
    nowMs: 3,
  });
  const second = validateCheckpoint(
    emptyCheckpointValue(secondPlan, {
      topicHint: "继续谈过去经历",
      grammar: [
        {
          sourceQuote: repeated,
          correction: "I went there yesterday.",
          explanationZh: "重复证据应在合并时去重。",
        },
      ],
    }),
    secondPlan,
  );
  cursor = advanceCheckpointCursor(cursor, second, 4);

  const forward = mergeValidatedCheckpoints([first, second]);
  const reverse = mergeValidatedCheckpoints([second, first]);
  assert.deepEqual(reverse, forward);
  assert.equal(forward.grammar.length, 1);
  assert.deepEqual(
    forward.coveredRanges.map((range) => range.startIndex),
    [0, 20],
  );

  const finalPlan = createFinalMergePlan({
    sessionId,
    entries,
    cursor,
    checkpoints: [second, first],
  });
  assert.equal(finalPlan.coveredItemCount, 40);
  assert.equal(finalPlan.tailEntries.length, 0);
  assert.deepEqual(finalPlan.checkpointEvidence, forward);
});

test("worst-case checkpoint evidence stays bounded and the selected prompt never exceeds the full fallback", () => {
  const entries = alternatingEntries(120);
  let cursor = createCheckpointCursor(0);
  const checkpoints = [];
  let nowMs = 1;
  while (cursor.nextIndex < 120) {
    const plan = planNextCheckpoint({
      sessionId,
      entries,
      cursor,
      nowMs,
    });
    const learnerQuotes = plan.segmentEntries
      .filter((entry) => entry.role === "user")
      .slice(0, 2)
      .map((entry) => entry.text);
    const checkpoint = validateCheckpoint(
      emptyCheckpointValue(plan, {
        topicHint: "t".repeat(500),
        progressHint: "p".repeat(500),
        grammar: learnerQuotes.map((sourceQuote, index) => ({
          sourceQuote,
          correction: `${sourceQuote} corrected ${index}`,
          explanationZh: "语".repeat(600),
        })),
        expressions: learnerQuotes.map((sourceQuote, index) => ({
          sourceQuote,
          naturalVersion: `${sourceQuote} natural ${index}`,
          usageZh: "用".repeat(600),
        })),
      }),
      plan,
    );
    checkpoints.push(checkpoint);
    nowMs += 1;
    cursor = advanceCheckpointCursor(cursor, checkpoint, nowMs);
  }

  const finalPlan = createFinalMergePlan({
    sessionId,
    entries,
    cursor,
    checkpoints,
  });
  const evidence = finalPlan.checkpointEvidence;
  assert.ok(evidence.evidenceBytes <= MAX_MERGED_EVIDENCE_BYTES);
  assert.ok(
    evidence.evidenceItemCount <= MAX_MERGED_EVIDENCE_ITEMS,
  );
  for (const key of ["grammar", "expressions", "vocabulary"]) {
    assert.ok(
      evidence[key].length <= MAX_MERGED_ITEMS_PER_CATEGORY,
    );
  }

  const full = snapshotTranscript(entries);
  const fullTranscriptPrompt = buildSummaryPrompt({
    sessionId,
    transcript: full.transcript,
    transcriptSha256: full.transcriptSha256,
  });
  const selected = selectCompactFinalPrompt({
    rollingPrompt: buildFinalMergePrompt(finalPlan),
    fullTranscriptPrompt,
  });
  assert.ok(
    Buffer.byteLength(selected.prompt, "utf8") <=
      Buffer.byteLength(fullTranscriptPrompt, "utf8"),
  );
});

test("final merge prompt contains compact checkpoint JSON and only the uncovered raw tail", () => {
  const entries = alternatingEntries(25);
  entries[0] = {
    role: "user",
    text: "COVERED-RAW-TEXT-SHOULD-NOT-BE-COPIED",
  };
  entries[20] = {
    role: "user",
    text: "TAIL-USER-EVIDENCE",
  };
  let cursor = createCheckpointCursor(0);
  const checkpointPlan = planNextCheckpoint({
    sessionId,
    entries,
    cursor,
    nowMs: 1,
  });
  const checkpoint = validateCheckpoint(
    emptyCheckpointValue(checkpointPlan),
    checkpointPlan,
  );
  cursor = advanceCheckpointCursor(cursor, checkpoint, 2);

  const finalPlan = createFinalMergePlan({
    sessionId,
    entries,
    cursor,
    checkpoints: [checkpoint],
  });
  const prompt = buildFinalMergePrompt(finalPlan);
  assert.match(prompt, /<validated_checkpoints>/);
  assert.match(prompt, /<uncovered_transcript_tail/);
  assert.match(prompt, /TAIL-USER-EVIDENCE/);
  assert.doesNotMatch(
    prompt,
    /COVERED-RAW-TEXT-SHOULD-NOT-BE-COPIED/,
  );
  assert.match(prompt, new RegExp(finalPlan.fullTranscriptSha256));
  assert.match(prompt, /Generate Feynman reviewPrompts only now/);
});

test("final merge rejects checkpoint gaps, overlap, and wrong-session evidence", () => {
  const entries = alternatingEntries(40);
  const { cursor, checkpoints } = collectItemCheckpoints(entries);
  assert.equal(cursor.nextIndex, 40);

  assert.throws(
    () =>
      createFinalMergePlan({
        sessionId,
        entries,
        cursor,
        checkpoints: [checkpoints[1]],
      }),
    /coverage is not contiguous/,
  );
  assert.throws(
    () =>
      mergeValidatedCheckpoints([
        checkpoints[0],
        {
          ...checkpoints[1],
          startIndex: 10,
        },
      ]),
    /ranges overlap/,
  );
  assert.throws(
    () =>
      createFinalMergePlan({
        sessionId,
        entries,
        cursor,
        checkpoints: [
          checkpoints[0],
          {
            ...checkpoints[1],
            sessionId: "another-session",
          },
        ],
      }),
    /sessionId does not match final session/,
  );
});
