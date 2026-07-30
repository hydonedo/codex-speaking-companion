import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  buildRealtimePrompt,
  buildSummaryPrompt,
  buildTaskRecordPrompt,
  canonicalTranscript,
  commitLocalLessonState,
  diagnosticReasonMetadata,
  emptyLearningState,
  isExactSummaryEcho,
  loadLearningState,
  mergeSummaryIntoLearningState,
  normalizeTranscript,
  parseSummaryJSON,
  renderSummaryMarkdown,
  saveLearningState,
  selectDuePrompts,
  sha256,
  validateLearningState,
  validateSummary,
  validateTranscriptForSummary,
  writePrivateJSONAtomic,
} from "./core.mjs";

const entries = [
  { role: "user", text: "I go there yesterday." },
  { role: "user", text: "I go there yesterday." },
  { role: "assistant", text: "Try: I went there yesterday." },
];
const transcript = canonicalTranscript(entries);
const transcriptSha256 = sha256(transcript);
const sessionId = "session-test";

function validSummary() {
  return {
    schemaVersion: 1,
    sessionId,
    transcriptSha256,
    topic: "过去发生的事情",
    progress: "能够接受过去式纠正",
    grammar: [
      {
        sourceQuote: "I go there yesterday.",
        correction: "I went there yesterday.",
        explanationZh: "完成的过去动作使用一般过去时。",
      },
    ],
    expressions: [],
    vocabulary: [],
    reviewPrompts: [
      {
        kind: "grammar",
        question: "Explain why went is used here, then make two new examples.",
        answerCue: "The action happened at a finished past time.",
        sourceQuote: "I go there yesterday.",
      },
    ],
    nextFocus: "一般过去时",
  };
}

const fluentEntries = [
  { role: "user", text: "It's working, and I can see the city waking up." },
  { role: "assistant", text: "That sounds vivid. What do you notice first?" },
];
const fluentTranscript = canonicalTranscript(fluentEntries);
const fluentTranscriptSha256 = sha256(fluentTranscript);

function fluentSummary() {
  return {
    schemaVersion: 1,
    sessionId,
    transcriptSha256: fluentTranscriptSha256,
    topic: "描述清晨的城市",
    progress: "表达自然、清晰，并能加入具体画面。",
    grammar: [],
    expressions: [],
    vocabulary: [],
    reviewPrompts: [],
    nextFocus: "继续用一两个感官细节扩展回答",
  };
}

test("transcript normalization removes consecutive duplicates", () => {
  assert.equal(normalizeTranscript(entries).length, 2);
  assert.match(transcript, /^USER:/);
});

test("diagnostic close reasons store only an allowlisted code or fingerprint", () => {
  assert.deepEqual(diagnosticReasonMetadata("requested"), {
    code: "requested",
    sha256: null,
  });
  const unknown = diagnosticReasonMetadata("private upstream detail");
  assert.equal(unknown.code, "other");
  assert.match(unknown.sha256, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(unknown), /private upstream detail/);
  assert.deepEqual(diagnosticReasonMetadata(null), {
    code: null,
    sha256: null,
  });
});

test("summary transcript gate rejects empty and one-sided lessons", () => {
  assert.throws(() => validateTranscriptForSummary([]), /no learner speech/);
  assert.throws(
    () => validateTranscriptForSummary([{ role: "user", text: "I practiced today." }]),
    /no tutor speech/,
  );
  assert.throws(
    () => validateTranscriptForSummary([{ role: "assistant", text: "What did you practice?" }]),
    /no learner speech/,
  );

  const validated = validateTranscriptForSummary(entries);
  assert.equal(validated.transcript, transcript);
  assert.equal(validated.transcriptSha256, transcriptSha256);
});

test("summary prompt binds session and transcript hash", () => {
  const prompt = buildSummaryPrompt({ sessionId, transcript, transcriptSha256 });
  assert.match(prompt, new RegExp(sessionId));
  assert.match(prompt, new RegExp(transcriptSha256));
});

test("realtime feedback is optional and uses a precision-first correction gate", () => {
  const prompt = buildRealtimePrompt();
  assert.match(prompt, /Correction is optional, not a required part of every reply/);
  assert.match(prompt, /Prefer no correction over a doubtful one/);
  assert.match(prompt, /already correct, natural, and understandable/);
  assert.match(prompt, /different natural wording is an alternative, not a correction/);
  assert.match(prompt, /Do not introduce it with 'You could say'/);
  assert.match(prompt, /Accept valid dialect, register, colloquial fragments/);
  assert.match(prompt, /ask the learner to repeat instead of guessing a correction/);
});

test("summary prompt defaults to empty feedback instead of manufacturing coverage", () => {
  const prompt = buildSummaryPrompt({
    sessionId,
    transcript: fluentTranscript,
    transcriptSha256: fluentTranscriptSha256,
  });
  assert.match(prompt, /Precision is more important than coverage/);
  assert.match(prompt, /merely different wording as an error/);
  assert.match(prompt, /grammar, expressions, vocabulary, and reviewPrompts must all be empty arrays/);
  assert.match(prompt, /"grammar": \[\]/);
  assert.match(prompt, /"reviewPrompts": \[\]/);
  assert.doesNotMatch(prompt, /"corrected English"/);
});

test("valid grounded summary passes and renders completion marker", () => {
  const summary = validateSummary(validSummary(), { sessionId, transcriptSha256, transcript });
  assert.match(renderSummaryMarkdown(summary), /LESSON SUMMARY COMPLETE$/);
});

test("a fluent lesson passes with no corrections or long-term issue prompts", () => {
  const summary = validateSummary(fluentSummary(), {
    sessionId,
    transcriptSha256: fluentTranscriptSha256,
    transcript: fluentTranscript,
  });
  const markdown = renderSummaryMarkdown(summary);
  assert.match(markdown, /本次没有发现需要纠正的明确语法问题/);
  assert.match(markdown, /没有为了换一种说法而添加纠正/);
  assert.match(markdown, /没有需要加入长期费曼复习队列的明确问题/);

  const state = mergeSummaryIntoLearningState(
    emptyLearningState(),
    summary,
    new Date("2026-07-30T12:00:00Z"),
  );
  assert.equal(state.reviewPrompts.length, 0);
  assert.equal(state.nextFocus, summary.nextFocus);

  const priorState = mergeSummaryIntoLearningState(
    emptyLearningState(),
    validSummary(),
    new Date("2026-07-29T12:00:00Z"),
  );
  const nextState = mergeSummaryIntoLearningState(
    priorState,
    { ...summary, sessionId: "session-fluent-followup" },
    new Date("2026-07-30T12:00:00Z"),
  );
  assert.equal(nextState.reviewPrompts.length, 1);
  assert.equal(
    nextState.reviewPrompts[0].id,
    priorState.reviewPrompts[0].id,
  );
});

test("ungrounded source quote is rejected", () => {
  const summary = validSummary();
  summary.grammar[0].sourceQuote = "This was never said.";
  assert.throws(
    () => validateSummary(summary, { sessionId, transcriptSha256, transcript }),
    /ungrounded/,
  );
});

test("grammar and expression feedback must quote learner speech", () => {
  const summary = validSummary();
  summary.grammar[0] = {
    sourceQuote: "Try: I went there yesterday.",
    correction: "I went there yesterday.",
    explanationZh: "导师示例不能被重新包装为学习者错误。",
  };
  assert.throws(
    () => validateSummary(summary, { sessionId, transcriptSha256, transcript }),
    /not learner speech/,
  );
});

test("cosmetic-only rewrites are rejected as corrections", () => {
  const summary = fluentSummary();
  summary.grammar = [
    {
      sourceQuote: "It's working, and I can see the city waking up.",
      correction: "It's working, and I can see the city waking up!",
      explanationZh: "仅标点不同。",
    },
  ];
  assert.throws(
    () =>
      validateSummary(summary, {
        sessionId,
        transcriptSha256: fluentTranscriptSha256,
        transcript: fluentTranscript,
      }),
    /cosmetic-only rewrite/,
  );
});

test("Feynman review prompts must link to an accepted feedback item", () => {
  const summary = validSummary();
  summary.grammar = [];
  assert.throws(
    () => validateSummary(summary, { sessionId, transcriptSha256, transcript }),
    /not linked to an accepted feedback item/,
  );
});

test("Feynman review evidence must come from learner speech", () => {
  const summary = validSummary();
  summary.grammar = [];
  summary.vocabulary = [
    {
      term: "went",
      meaningZh: "go 的过去式",
      example: "I went home.",
      sourceQuote: "Try: I went there yesterday.",
    },
  ];
  summary.reviewPrompts = [
    {
      kind: "vocabulary",
      question: "Use went in a new sentence.",
      answerCue: "Describe a finished past action.",
      sourceQuote: "Try: I went there yesterday.",
    },
  ];
  assert.throws(
    () => validateSummary(summary, { sessionId, transcriptSha256, transcript }),
    /not learner speech/,
  );
});

test("vocabulary feedback must quote learner speech even without a review prompt", () => {
  const summary = validSummary();
  summary.grammar = [];
  summary.reviewPrompts = [];
  summary.vocabulary = [
    {
      term: "went",
      meaningZh: "go 的过去式",
      example: "I went home.",
      sourceQuote: "Try: I went there yesterday.",
    },
  ];
  assert.throws(
    () => validateSummary(summary, { sessionId, transcriptSha256, transcript }),
    /not learner speech/,
  );
});

test("feedback categories are capped at three high-value items", () => {
  const summary = validSummary();
  summary.grammar = Array.from({ length: 4 }, (_, index) => ({
    sourceQuote: "I go there yesterday.",
    correction: `I went there yesterday ${index + 1}.`,
    explanationZh: "测试反馈数量上限。",
  }));
  assert.throws(
    () => validateSummary(summary, { sessionId, transcriptSha256, transcript }),
    /field grammar is invalid/,
  );
});

test("mismatched transcript hash is rejected", () => {
  const summary = validSummary();
  summary.transcriptSha256 = "bad";
  assert.throws(
    () => validateSummary(summary, { sessionId, transcriptSha256, transcript }),
    /does not match/,
  );
});

test("JSON parser accepts a fenced object but rejects missing JSON", () => {
  assert.equal(parseSummaryJSON(`\`\`\`json\n${JSON.stringify(validSummary())}\n\`\`\``).sessionId, sessionId);
  assert.throws(() => parseSummaryJSON("no object"), /did not contain/);
});

test("learning-state merge is idempotent and schedules prompts", () => {
  const now = new Date("2026-07-29T12:00:00Z");
  const first = mergeSummaryIntoLearningState(emptyLearningState(), validSummary(), now);
  const second = mergeSummaryIntoLearningState(first, validSummary(), now);
  assert.equal(first.reviewPrompts.length, 1);
  assert.strictEqual(second, first);
  assert.deepEqual(second, first);
  assert.equal(selectDuePrompts(first, new Date("2026-07-30T12:00:01Z")).length, 1);
});

test("malformed learning state is rejected without changing the file", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "companion-core-test-"));
  const filePath = path.join(directory, "learning-state.json");
  const malformed = '{"schemaVersion":1,"reviewPrompts":"not-an-array"}\n';

  try {
    await writeFile(filePath, malformed);
    await assert.rejects(() => loadLearningState(filePath), /schema is incompatible/);
    assert.equal(await readFile(filePath, "utf8"), malformed);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("atomic learning-state rewrite replaces a permissive target with mode 0600", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "companion-private-state-"),
  );
  const filePath = path.join(directory, "learning-state.json");
  try {
    await writeFile(filePath, '{"old":"content"}\n', { mode: 0o644 });
    await chmod(filePath, 0o644);
    await saveLearningState(filePath, emptyLearningState());
    assert.equal((await stat(filePath)).mode & 0o777, 0o600);
    assert.deepEqual(
      JSON.parse(await readFile(filePath, "utf8")),
      emptyLearningState(),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed private JSON serialization preserves the old file and cleans its temp", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "companion-private-failure-"),
  );
  const filePath = path.join(directory, "state.json");
  const original = '{"status":"old"}\n';
  const circular = {};
  circular.self = circular;
  try {
    await writeFile(filePath, original, { mode: 0o600 });
    await assert.rejects(
      () => writePrivateJSONAtomic(filePath, circular),
      /circular/i,
    );
    assert.equal(await readFile(filePath, "utf8"), original);
    assert.deepEqual(await readdir(directory), ["state.json"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("due review prompts are bounded to three in selection and realtime prompt", () => {
  const now = new Date("2026-07-30T12:00:01Z");
  const duePrompts = Array.from({ length: 5 }, (_, index) => ({
    id: `review-${index + 1}`,
    question: `Review question ${index + 1}`,
    dueAt: "2026-07-30T12:00:00Z",
  }));
  const state = { ...emptyLearningState(), reviewPrompts: duePrompts };

  assert.equal(selectDuePrompts(state, now).length, 3);
  const prompt = buildRealtimePrompt({
    duePrompts,
    nextFocus: "past tense",
  });
  assert.match(prompt, /Review question 1/);
  assert.match(prompt, /Review question 3/);
  assert.doesNotMatch(prompt, /Review question 4/);
  assert.match(prompt, /past tense/);
});

test("task record prompt fixes an exact-echo validated summary envelope", () => {
  const summaryMarkdown = "# Lesson Summary\n\nValidated body.\n\nLESSON SUMMARY COMPLETE";
  const prompt = buildTaskRecordPrompt({ transcript, summaryMarkdown });
  const openingTag = "<validated_summary>";
  const closingTag = "</validated_summary>";
  const enclosed = prompt.slice(
    prompt.lastIndexOf(openingTag) + openingTag.length,
    prompt.lastIndexOf(closingTag),
  );

  assert.match(
    prompt,
    /Return exactly the Markdown between <validated_summary> tags, without adding, deleting, or rewriting anything\./,
  );
  assert.equal(prompt.match(/<validated_summary>/g)?.length, 2);
  assert.equal(prompt.match(/<\/validated_summary>/g)?.length, 1);
  assert.equal(enclosed, `\n${summaryMarkdown}\n`);
  assert.equal(isExactSummaryEcho(summaryMarkdown, summaryMarkdown), true);
  assert.equal(
    isExactSummaryEcho(`${summaryMarkdown}\n`, summaryMarkdown),
    false,
  );
  assert.equal(
    isExactSummaryEcho(` ${summaryMarkdown}`, summaryMarkdown),
    false,
  );
  for (const changed of [
    summaryMarkdown.replaceAll("\n", "\r\n"),
    `\uFEFF${summaryMarkdown}`,
    summaryMarkdown.replace("Summary", "Summa\u0072y\u0000"),
    `${summaryMarkdown}🙂`,
    "Cafe\u0301",
  ]) {
    assert.equal(isExactSummaryEcho(changed, summaryMarkdown), false);
  }
  assert.equal(isExactSummaryEcho("Café", "Cafe\u0301"), false);
});

test("learning-state validator strips unknown fields and rejects malformed prompts", () => {
  const state = mergeSummaryIntoLearningState(
    emptyLearningState(),
    validSummary(),
    new Date("2026-07-29T12:00:00Z"),
  );
  const validated = validateLearningState({
    ...state,
    ignored: "not persisted",
  });
  assert.equal(Object.hasOwn(validated, "ignored"), false);
  assert.throws(
    () =>
      validateLearningState({
        ...state,
        reviewPrompts: [
          {
            ...state.reviewPrompts[0],
            step: -1,
          },
        ],
      }),
    /incompatible/,
  );
});

test("local lesson commit is ordered and stops before learning on binding failure", async () => {
  const completed = [];
  await commitLocalLessonState({
    persistBinding: async () => completed.push("config"),
    persistLearning: async () => completed.push("learning"),
    clearJournal: async () => completed.push("clear"),
  });
  assert.deepEqual(completed, ["config", "learning", "clear"]);

  const failed = [];
  await assert.rejects(
    () =>
      commitLocalLessonState({
        persistBinding: async () => {
          failed.push("config");
          throw new Error("injected config failure");
        },
        persistLearning: async () => failed.push("learning"),
        clearJournal: async () => failed.push("clear"),
      }),
    /injected config failure/,
  );
  assert.deepEqual(failed, ["config"]);

  const learningFailed = [];
  await assert.rejects(
    () =>
      commitLocalLessonState({
        persistBinding: async () => learningFailed.push("config"),
        persistLearning: async () => {
          learningFailed.push("learning");
          throw new Error("injected learning failure");
        },
        clearJournal: async () => learningFailed.push("clear"),
      }),
    /injected learning failure/,
  );
  assert.deepEqual(learningFailed, ["config", "learning"]);

  const replayed = [];
  let clearAttempts = 0;
  const commit = () =>
    commitLocalLessonState({
      persistBinding: async () => replayed.push("config"),
      persistLearning: async () => replayed.push("learning"),
      clearJournal: async () => {
        replayed.push("clear");
        clearAttempts += 1;
        if (clearAttempts === 1) {
          throw new Error("injected clear failure");
        }
      },
    });
  await assert.rejects(commit, /injected clear failure/);
  await commit();
  assert.deepEqual(replayed, [
    "config",
    "learning",
    "clear",
    "config",
    "learning",
    "clear",
  ]);
});
