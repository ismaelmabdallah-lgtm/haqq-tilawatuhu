import { test } from "node:test";
import assert from "node:assert/strict";
import { promptSchema, validateKey } from "../../src/domain/questions/schema";
import { splitSlots } from "../../src/domain/exams/types";
import { BLANK_STEM, emptyQuestion, fromStored, toStored, validateSimple, type SimpleQuestion } from "../../src/lib/questions/simple";
import { parseRow, parseRows, parseType, resolveLesson, mapHeaders, COLUMNS, type LessonRef, type RawRow } from "../../src/lib/questions/import-rows";

const q = (over: Partial<SimpleQuestion>): SimpleQuestion => ({ ...emptyQuestion(over.type ?? "single"), ...over });

/** Generated data must satisfy the project's own prompt/key validators. */
function assertValidStored(s: ReturnType<typeof toStored>) {
  const p = promptSchema.safeParse(s.prompt);
  assert.ok(p.success, p.success ? "" : JSON.stringify(p.error.issues));
  assert.deepEqual(validateKey(p.data, s.key), []);
}

test("single choice → single_choice part + {correct}", () => {
  const s = toStored(q({ type: "single", text: "كم عدد أحكام النون الساكنة؟", choices: ["ثلاثة", "أربعة", "خمسة"], correct: [1] }));
  assert.deepEqual(s.prompt, { stem: "كم عدد أحكام النون الساكنة؟", parts: [{ id: "p1", type: "single_choice", marks: 1, options: [{ id: "a", text: "ثلاثة" }, { id: "b", text: "أربعة" }, { id: "c", text: "خمسة" }] }] });
  assert.deepEqual(s.key, { p1: { correct: "b" } });
  assertValidStored(s);
});

test("multi select → multiple_choice with partial scoring by default", () => {
  const s = toStored(q({ type: "multi", text: "اختر حروف الإظهار", choices: ["الهمزة", "الهاء", "الباء", "العين"], correct: [3, 0, 1] }));
  assert.deepEqual(s.key, { p1: { correct: ["a", "b", "d"], scoring: "partial" } });
  assertValidStored(s);
});

test("true/false → true_false + boolean key", () => {
  const s = toStored(q({ type: "truefalse", text: "الإقلاب عند الباء.", truth: true }));
  assert.equal(s.prompt.parts[0]!.type, "true_false");
  assert.deepEqual(s.key, { p1: { correct: true } });
  assertValidStored(s);
  assert.deepEqual(toStored(q({ type: "truefalse", text: "x", truth: false })).key, { p1: { correct: false } });
});

test("fill in the blank → fill_blank with one slot per marker and alternatives", () => {
  const s = toStored(q({ type: "blank", text: "حروف الإظهار تخرج من .... وعددها ....", blanks: [["الحلق", "حروف الحلق", "الحلق"], ["ستة"]] }));
  assert.equal(s.prompt.stem, BLANK_STEM);
  assert.deepEqual(s.prompt.parts[0], { id: "p1", type: "fill_blank", marks: 1, text: "حروف الإظهار تخرج من {b1} وعددها {b2}" });
  assert.deepEqual(s.key, { p1: { slots: { b1: ["الحلق", "حروف الحلق"], b2: ["ستة"] }, scoring: "partial" } });
  assertValidStored(s);
});

test("blank without a marker → short_text answer box", () => {
  const s = toStored(q({ type: "blank", text: "ما اسم الحكم عند حروف الحلق؟", blanks: [["الإظهار", "الإظهار الحلقي"]] }));
  assert.deepEqual(s.prompt.parts[0], { id: "p1", type: "short_text", marks: 1 });
  assert.deepEqual(s.key, { p1: { accepted: ["الإظهار", "الإظهار الحلقي"] } });
  assertValidStored(s);
});

test("Quran reference and explanation are stored; text is never generated", () => {
  const s = toStored(q({ type: "truefalse", text: "عبارة", truth: true, surah: 1, ayah: 2, explanation: "  شرح  " }));
  assert.deepEqual(s.prompt.quran_ref, { surah: 1, ayah: 2 });
  assert.equal(s.explanation, "شرح");
  assert.equal(toStored(q({ type: "truefalse", text: "x", truth: true })).explanation, null);
});

test("round trip: stored → simple → stored is identical for every type", () => {
  const samples: SimpleQuestion[] = [
    q({ type: "single", text: "س", choices: ["أ", "ب"], correct: [0], surah: 2, ayah: 121, difficulty: 4, explanation: "ش" }),
    q({ type: "multi", text: "س", choices: ["أ", "ب", "ج"], correct: [0, 2] }),
    q({ type: "truefalse", text: "س", truth: false }),
    q({ type: "blank", text: "أ .... ب ....", blanks: [["x", "y"], ["z"]] }),
    q({ type: "blank", text: "سؤال؟", blanks: [["جواب"]] }),
  ];
  for (const s of samples) {
    const stored = toStored(s);
    const back = fromStored(stored.prompt, stored.key, stored.explanation, s.difficulty);
    assert.ok(back, `${s.type} is representable`);
    assert.deepEqual(toStored(back!), stored);
  }
});

test("questions the simple form cannot represent stay in the advanced editor", () => {
  assert.equal(fromStored({ stem: "s", parts: [{ id: "a", type: "true_false", marks: 1 }, { id: "b", type: "true_false", marks: 1 }] }, {}, null), null);
  assert.equal(fromStored({ stem: "s", parts: [{ id: "p1", type: "long_text", marks: 3 }] }, {}, null), null);
  assert.equal(fromStored({ stem: "s", parts: [{ id: "p1", type: "matching", marks: 2, left: [{ id: "l", text: "x" }, { id: "m", text: "y" }], right: [{ id: "r", text: "x" }, { id: "s", text: "y" }] }] }, {}, null), null);
  assert.equal(fromStored({ stem: "s", quran_ref: { surah: 2, ayah: 121, word_start: 1 }, parts: [{ id: "p1", type: "true_false", marks: 1 }] }, {}, null), null);
  // an existing all-or-nothing multiple choice keeps its scoring (not silently converted)
  assert.equal(fromStored({ stem: "s", parts: [{ id: "p1", type: "multiple_choice", marks: 1, options: [{ id: "a", text: "x" }, { id: "b", text: "y" }] }] }, { p1: { correct: ["a"], scoring: "all_or_nothing" } }, null), null);
});

test("validation messages (Arabic)", () => {
  assert.ok(validateSimple(q({ type: "single", text: "", choices: ["أ", "ب"], correct: [0] })).includes("نص السؤال مطلوب."));
  assert.ok(validateSimple(q({ type: "single", text: "س", choices: ["أ", "ب"], correct: [] })).includes("حدّد الإجابة الصحيحة."));
  assert.ok(validateSimple(q({ type: "single", text: "س", choices: ["أ"], correct: [0] })).some((e) => e.includes("خياران")));
  assert.ok(validateSimple(q({ type: "single", text: "س", choices: ["الإظهار", "الاظهار"], correct: [0] })).includes("يوجد خياران متطابقان."));
  assert.ok(validateSimple(q({ type: "multi", text: "س", choices: ["أ", "ب"], correct: [0, 1] })).includes("لا يمكن أن تكون كل الخيارات صحيحة."));
  assert.ok(validateSimple(q({ type: "truefalse", text: "س", truth: null })).length === 1);
  assert.ok(validateSimple(q({ type: "blank", text: "أ .... ب ....", blanks: [["x"]] }))[0]!.includes("فراغات"));
  assert.ok(validateSimple(q({ type: "truefalse", text: "س", truth: true, surah: 1, ayah: 8 }), { ayat: (s) => (s === 1 ? 7 : null) })[0]!.includes("1 و7"));
  assert.deepEqual(validateSimple(q({ type: "truefalse", text: "س", truth: true, surah: 1, ayah: 7 }), { ayat: () => 7 }), []);
});

// ---------------------------------------------------------------------------
const LESSONS: LessonRef[] = [
  { id: "L1", code: "l1-c2-01", title: "أحكام النون الساكنة والتنوين", chapterCode: "l1-c2", chapterTitle: "ب2", levelTitle: "م1", status: "draft" },
  { id: "L2", code: "l1-c2-02", title: "الإظهار الحلقي", chapterCode: "l1-c2", chapterTitle: "ب2", levelTitle: "م1", status: "draft" },
  { id: "X1", code: "dup", title: "أ", chapterCode: "c1", chapterTitle: "", levelTitle: "", status: "draft" },
  { id: "X2", code: "dup", title: "ب", chapterCode: "c2", chapterTitle: "", levelTitle: "", status: "draft" },
];
const row = (n: number, cells: RawRow["cells"]): RawRow => ({ row: n, cells });

test("types and lessons are recognized leniently", () => {
  assert.equal(parseType("اختيار من متعدد"), "single");
  assert.equal(parseType(" اختيار  متعدد "), "multi");
  assert.equal(parseType("صح او خطا"), "truefalse");
  assert.equal(parseType("اكمل الفراغ"), "blank");
  assert.equal(parseType("مقالي"), null);
  assert.equal(resolveLesson("l1-c2-02 — الإظهار الحلقي", LESSONS).lesson?.id, "L2");
  assert.equal(resolveLesson("L1-C2-01", LESSONS).lesson?.id, "L1");
  assert.match(resolveLesson("dup", LESSONS).error!, /مكرر/);
  assert.equal(resolveLesson("c2/dup — ب", LESSONS).lesson?.id, "X2");
  assert.match(resolveLesson("nope", LESSONS).error!, /غير موجود/);
});

test("rows: answers by number (incl. Arabic digits) or text; multi with Arabic comma", () => {
  const single = parseRow(row(2, { lesson: "l1-c2-01", type: "اختيار من متعدد", text: "كم عددها؟", choice1: "ثلاثة", choice2: "أربعة", answer: "٢" }), LESSONS);
  assert.deepEqual(single.errors, []); assert.deepEqual(single.question!.correct, [1]);
  const byText = parseRow(row(3, { lesson: "l1-c2-01", type: "اختيار من متعدد", text: "س", choice1: "ثلاثة", choice2: "أربعة", answer: "اربعة" }), LESSONS);
  assert.deepEqual(byText.question!.correct, [1]);
  const multi = parseRow(row(4, { lesson: "l1-c2-02", type: "اختيار متعدد", text: "س", choice1: "الهمزة", choice2: "الهاء", choice3: "الباء", choice4: "العين", answer: "1،2، 4" }), LESSONS);
  assert.deepEqual(multi.errors, []); assert.deepEqual(multi.question!.correct, [0, 1, 3]);
  const tf = parseRow(row(5, { lesson: "l1-c2-01", type: "صح أو خطأ", text: "س", answer: "خطأ" }), LESSONS);
  assert.equal(tf.question!.truth, false);
  const blank = parseRow(row(6, { lesson: "l1-c2-02", type: "أكمل الفراغ", text: "تخرج من ....", answer: "الحلق / حروف الحلق", difficulty: "٣", surah: "1", ayah: "2", explanation: "شرح" }), LESSONS);
  assert.deepEqual(blank.errors, []); assert.deepEqual(blank.question!.blanks, [["الحلق", "حروف الحلق"]]);
  assert.equal(blank.question!.difficulty, 3); assert.equal(blank.question!.surah, 1);
});

test("rows: every error carries a clear message; warnings do not block", () => {
  const bad = parseRow(row(7, { lesson: "zz", type: "مقالي", text: "" }), LESSONS);
  assert.ok(bad.errors.some((e) => e.includes("غير موجود")) && bad.errors.some((e) => e.includes("غير معروف")));
  const outOfRange = parseRow(row(8, { lesson: "l1-c2-01", type: "اختيار من متعدد", text: "س", choice1: "أ", choice2: "ب", answer: "3" }), LESSONS);
  assert.ok(outOfRange.errors[0]!.includes("خيار غير موجود"));
  const gap = parseRow(row(9, { lesson: "l1-c2-01", type: "اختيار من متعدد", text: "س", choice1: "أ", choice3: "ج", answer: "1" }), LESSONS);
  assert.ok(gap.errors.some((e) => e.includes("فارغًا")));
  const tfBad = parseRow(row(10, { lesson: "l1-c2-01", type: "صح أو خطأ", text: "س", answer: "ربما" }), LESSONS);
  assert.ok(tfBad.errors[0]!.includes("غير مفهومة"));
  const noMarker = parseRow(row(11, { lesson: "l1-c2-01", type: "أكمل الفراغ", text: "ما اسمه؟", answer: "الإظهار" }), LESSONS);
  assert.deepEqual(noMarker.errors, []); assert.ok(noMarker.warnings[0]!.includes("مربع الإجابة"));
  const missing = parseRow(row(12, { lesson: "l1-c2-01", type: "اختيار متعدد", text: "س", choice1: "أ", choice2: "ب" }), LESSONS);
  assert.ok(missing.errors.includes("الإجابة الصحيحة مطلوبة."));
});

test("parseRows skips blank rows, keeps row numbers and flags in-file duplicates", () => {
  const rows = parseRows([
    row(2, { lesson: "l1-c2-01", type: "صح أو خطأ", text: "الإقلاب عند الباء", answer: "صح" }),
    row(3, {}),
    row(4, { lesson: "l1-c2-01", type: "صح او خطا", text: "الإقلاب  عند الباء", answer: "صحيح" }),
  ], LESSONS);
  assert.deepEqual(rows.map((r) => r.row), [2, 4]);
  assert.ok(rows[1]!.errors[0]!.includes("الصف 2"));
});

test("headers are mapped by their Arabic names in any order", () => {
  const headers = COLUMNS.map((c) => c.header).reverse();
  const map = mapHeaders(headers)!;
  assert.equal(map.lesson, headers.length - 1);
  assert.equal(mapHeaders(["الدرس", "نص السؤال"]), null);
});

test("splitSlots never throws on a missing fill-in sentence (exam page safety net)", () => {
  assert.deepEqual(splitSlots(undefined), []);
  assert.deepEqual(splitSlots(null), []);
  assert.deepEqual(splitSlots(""), []);
  assert.deepEqual(splitSlots("أ {b1} ب"), [{ kind: "text", value: "أ " }, { kind: "slot", id: "b1" }, { kind: "text", value: " ب" }]);
});
