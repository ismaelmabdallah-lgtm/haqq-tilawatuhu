/**
 * Simple question model for administrators (no JSON). Maps 1:1 onto the
 * EXISTING stored formats (question_versions.prompt + question_keys.key) that
 * the exam engine already renders and grades — no new format, no engine change.
 *
 *   type      stored part        key                                    graded by grade_part()
 *   single    single_choice      { correct: "b" }                        exact choice
 *   truefalse true_false         { correct: true }                       exact value
 *   blank     fill_blank         { slots: { b1: [...] }, scoring }       normalized text, alternatives
 *             short_text (*)     { accepted: [...] }                     normalized text, alternatives
 *   multi     multiple_choice    { correct: [...], scoring: "partial" }  (right − wrong) / total, ≥ 0
 *
 * (*) a blank question whose text has no "...." marker gets an answer box under
 * the text (short_text) — graded the same way.
 */
import type { Part, Prompt } from "@/domain/questions/schema";
import { normAnswer } from "@/lib/arabic/normalize";

export type SimpleType = "single" | "truefalse" | "blank" | "multi";

export const TYPE_LABEL: Record<SimpleType, string> = {
  single: "اختيار من متعدد",
  truefalse: "صح أو خطأ",
  blank: "أكمل الفراغ",
  multi: "اختيار متعدد",
};
export const TYPE_HINT: Record<SimpleType, string> = {
  single: "إجابة صحيحة واحدة",
  truefalse: "عبارة يُحكم عليها",
  blank: "كلمة أو عبارة ناقصة",
  multi: "أكثر من إجابة صحيحة",
};

export const MIN_CHOICES = 2;
export const MAX_CHOICES = 6;
export const OPTION_IDS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] as const;
/** Instruction shown above a fill-in sentence (the sentence itself holds the inline blanks). */
export const BLANK_STEM = "أكمل الفراغ:";
/** "...." / "…" / "____" mark a blank in the question text. */
export const BLANK_MARKER = /\.{3,}|…+|_{3,}/g;

export type SimpleQuestion = {
  type: SimpleType;
  text: string;
  /** single / multi: choice texts */
  choices: string[];
  /** single / multi: indexes (0-based) of the correct choices */
  correct: number[];
  /** truefalse */
  truth: boolean | null;
  /** blank: accepted answers per blank (in order of the markers) */
  blanks: string[][];
  surah: number | null;
  ayah: number | null;
  difficulty: number;
  explanation: string;
  /** kept when editing an existing question; new questions are worth 1 */
  marks: number;
};

export const emptyQuestion = (type: SimpleType = "single"): SimpleQuestion => ({
  type, text: "", choices: type === "single" || type === "multi" ? ["", "", ""] : [], correct: [], truth: null,
  blanks: [[""]], surah: null, ayah: null, difficulty: 2, explanation: "", marks: 1,
});

export const blankCount = (text: string) => (text.match(BLANK_MARKER) ?? []).length;

// ---------------------------------------------------------------------------
// Validation (Arabic messages, shown in the form and in the import preview)
// ---------------------------------------------------------------------------
export type SurahInfo = { ayat: (surah: number) => number | null };

export function validateSimple(q: SimpleQuestion, surahs?: SurahInfo): string[] {
  const errors: string[] = [];
  const text = q.text.trim();
  if (!text) errors.push("نص السؤال مطلوب.");
  if (text.length > 2000) errors.push("نص السؤال طويل جدًا (الحد 2000 حرف).");

  if (q.type === "single" || q.type === "multi") {
    const filled = q.choices.map((c) => c.trim());
    if (filled.some((c) => !c)) errors.push("يوجد خيار فارغ.");
    if (filled.length < MIN_CHOICES) errors.push(`يلزم خياران على الأقل.`);
    if (filled.length > MAX_CHOICES) errors.push(`الحد الأقصى ${MAX_CHOICES} خيارات.`);
    if (filled.some((c) => c.length > 500)) errors.push("نص أحد الخيارات طويل جدًا.");
    const norm = filled.filter(Boolean).map(normAnswer);
    if (new Set(norm).size !== norm.length) errors.push("يوجد خياران متطابقان.");
    const valid = q.correct.filter((i) => i >= 0 && i < filled.length);
    if (valid.length !== q.correct.length) errors.push("الإجابة الصحيحة تشير إلى خيار غير موجود.");
    if (q.type === "single" && valid.length !== 1) errors.push(valid.length ? "اختر إجابة صحيحة واحدة فقط." : "حدّد الإجابة الصحيحة.");
    if (q.type === "multi" && valid.length === 0) errors.push("حدّد إجابة صحيحة واحدة على الأقل.");
    if (q.type === "multi" && valid.length === filled.length && filled.length > 0) errors.push("لا يمكن أن تكون كل الخيارات صحيحة.");
  }
  if (q.type === "truefalse" && q.truth === null) errors.push("حدّد هل العبارة صحيحة أم خاطئة.");
  if (q.type === "blank") {
    const n = Math.max(blankCount(q.text), 1);
    if (q.blanks.length < n || q.blanks.slice(0, n).some((alts) => !alts.some((a) => a.trim()))) {
      errors.push(n > 1 ? `اكتب إجابة لكل فراغ (${n} فراغات).` : "اكتب الإجابة الصحيحة.");
    }
    if (q.blanks.length > n && q.blanks.slice(n).some((alts) => alts.some((a) => a.trim()))) {
      errors.push(`عدد الإجابات أكبر من عدد الفراغات في النص (${n}).`);
    }
  }
  if ((q.surah === null) !== (q.ayah === null)) errors.push("اكتب رقم السورة ورقم الآية معًا.");
  if (q.surah !== null) {
    if (!Number.isInteger(q.surah) || q.surah < 1 || q.surah > 114) errors.push("رقم السورة بين 1 و114.");
    else if (q.ayah !== null) {
      const max = surahs?.ayat(q.surah) ?? 286;
      if (!Number.isInteger(q.ayah) || q.ayah < 1 || q.ayah > max) errors.push(`رقم الآية بين 1 و${max} في هذه السورة.`);
    }
  }
  if (!Number.isInteger(q.difficulty) || q.difficulty < 1 || q.difficulty > 5) errors.push("الصعوبة من 1 إلى 5.");
  if (q.explanation.length > 2000) errors.push("الشرح طويل جدًا.");
  return errors;
}

// ---------------------------------------------------------------------------
// Simple ⇄ stored formats
// ---------------------------------------------------------------------------
export type Stored = { prompt: Prompt; key: Record<string, unknown>; explanation: string | null };

export function toStored(q: SimpleQuestion): Stored {
  const marks = q.marks > 0 ? q.marks : 1;
  const quran_ref = q.surah && q.ayah ? { surah: q.surah, ayah: q.ayah } : undefined;
  const text = q.text.trim();
  const explanation = q.explanation.trim() || null;
  const withRef = (p: Prompt): Prompt => (quran_ref ? { ...p, quran_ref } : p);

  if (q.type === "single" || q.type === "multi") {
    const options = q.choices.map((c, i) => ({ id: OPTION_IDS[i]!, text: c.trim() }));
    const ids = q.correct.slice().sort((a, b) => a - b).map((i) => OPTION_IDS[i]!);
    const part: Part = q.type === "single"
      ? { id: "p1", type: "single_choice", marks, options }
      : { id: "p1", type: "multiple_choice", marks, options };
    const key = q.type === "single" ? { p1: { correct: ids[0] } } : { p1: { correct: ids, scoring: "partial" } };
    return { prompt: withRef({ stem: text, parts: [part] }), key, explanation };
  }
  if (q.type === "truefalse") {
    return { prompt: withRef({ stem: text, parts: [{ id: "p1", type: "true_false", marks }] }), key: { p1: { correct: q.truth === true } }, explanation };
  }
  // blank
  const clean = (alts: string[]) => [...new Set(alts.map((a) => a.trim()).filter(Boolean))];
  const n = blankCount(text);
  if (n === 0) {
    return { prompt: withRef({ stem: text, parts: [{ id: "p1", type: "short_text", marks }] }), key: { p1: { accepted: clean(q.blanks[0] ?? []) } }, explanation };
  }
  let i = 0;
  const slotted = text.replace(BLANK_MARKER, () => `{b${++i}}`);
  const slots = Object.fromEntries(Array.from({ length: n }, (_, k) => [`b${k + 1}`, clean(q.blanks[k] ?? [])]));
  return {
    prompt: withRef({ stem: BLANK_STEM, parts: [{ id: "p1", type: "fill_blank", marks, text: slotted }] }),
    key: { p1: { slots, scoring: "partial" } },
    explanation,
  };
}

/**
 * Reads a stored question back into the simple model. Returns null when the
 * question uses anything the simple form cannot represent (several parts,
 * matching, tables, essays…) — those stay in the advanced editor.
 */
export function fromStored(prompt: Prompt, key: Record<string, unknown> | null, explanation: string | null, difficulty = 2): SimpleQuestion | null {
  if (!prompt?.parts || prompt.parts.length !== 1) return null;
  const part = prompt.parts[0]!;
  const k = (key?.[part.id] ?? {}) as Record<string, unknown>;
  const base = {
    surah: prompt.quran_ref && !prompt.quran_ref.ayah_end && !prompt.quran_ref.word_start ? prompt.quran_ref.surah : null,
    ayah: prompt.quran_ref && !prompt.quran_ref.ayah_end && !prompt.quran_ref.word_start ? prompt.quran_ref.ayah : null,
    difficulty, explanation: explanation ?? "", marks: part.marks, truth: null, blanks: [[""]], choices: [] as string[], correct: [] as number[],
  };
  if (prompt.quran_ref && base.surah === null) return null;   // word/range references need the advanced editor
  if (prompt.media?.length) return null;

  switch (part.type) {
    case "single_choice":
    case "multiple_choice": {
      if (part.options.length > MAX_CHOICES) return null;
      const ids = part.options.map((o) => o.id);
      const correct = (part.type === "single_choice" ? [k.correct] : Array.isArray(k.correct) ? k.correct : [])
        .map((c) => ids.indexOf(String(c))).filter((i) => i >= 0);
      if (part.type === "multiple_choice" && k.scoring !== undefined && k.scoring !== "partial") return null;   // keep all-or-nothing questions as they are
      return { ...base, type: part.type === "single_choice" ? "single" : "multi", text: prompt.stem, choices: part.options.map((o) => o.text), correct };
    }
    case "true_false":
      return { ...base, type: "truefalse", text: prompt.stem, truth: typeof k.correct === "boolean" ? k.correct : null };
    case "short_text": {
      if (k.manual_if_unmatched) return null;
      const accepted = Array.isArray(k.accepted) ? k.accepted.map(String) : [];
      return { ...base, type: "blank", text: prompt.stem, blanks: [accepted.length ? accepted : [""]] };
    }
    case "fill_blank": {
      if (prompt.stem !== BLANK_STEM) return null;
      const slotIds = [...part.text.matchAll(/\{([A-Za-z0-9_-]+)\}/g)].map((m) => m[1]!);
      const slots = (k.slots ?? {}) as Record<string, string | string[]>;
      if (k.scoring !== undefined && k.scoring !== "partial") return null;
      const text = part.text.replace(/\{[A-Za-z0-9_-]+\}/g, "....");
      return { ...base, type: "blank", text, blanks: slotIds.map((id) => { const v = slots[id]; return Array.isArray(v) ? v.map(String) : v ? [String(v)] : [""]; }) };
    }
    default:
      return null;
  }
}

/** Text used to spot duplicates (same lesson + same normalized question + same answers). */
export function duplicateKey(lessonId: string, q: SimpleQuestion): string {
  const s = toStored(q);
  return [lessonId, q.type, normAnswer(q.text), JSON.stringify(s.key), s.prompt.parts.map((p) => ("options" in p ? p.options.map((o) => normAnswer(o.text)).join("|") : "")).join("")].join("§");
}

/** Short label for lists. */
export function previewText(prompt: Prompt): string {
  const part = prompt.parts[0];
  if (prompt.stem === BLANK_STEM && part?.type === "fill_blank") return part.text.replace(/\{[A-Za-z0-9_-]+\}/g, "....");
  return prompt.stem;
}
export function simpleTypeOf(prompt: Prompt): SimpleType | null {
  const t = prompt.parts.length === 1 ? prompt.parts[0]!.type : null;
  return t === "single_choice" ? "single" : t === "true_false" ? "truefalse" : t === "multiple_choice" ? "multi" : t === "fill_blank" || t === "short_text" ? "blank" : null;
}
