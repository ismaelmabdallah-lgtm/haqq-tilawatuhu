/**
 * Spreadsheet rows → simple questions, with row-level Arabic errors.
 * Pure (no I/O) so it is unit-tested and shared by XLSX and CSV uploads.
 */
import { normalizeArabic } from "@/lib/arabic/normalize";
import { duplicateKey, emptyQuestion, MAX_CHOICES, blankCount, validateSimple, type SimpleQuestion, type SimpleType, type SurahInfo } from "./simple";

export const QUESTIONS_SHEET = "الأسئلة";
export const LESSONS_SHEET = "Lessons_Reference";
export const INSTRUCTIONS_SHEET = "تعليمات";
export const CHOICE_COLUMNS = 5;

export const COLUMNS = [
  { key: "lesson", header: "الدرس", width: 38 },
  { key: "type", header: "نوع السؤال", width: 18 },
  { key: "text", header: "نص السؤال", width: 50 },
  ...Array.from({ length: CHOICE_COLUMNS }, (_, i) => ({ key: `choice${i + 1}`, header: `الخيار ${i + 1}`, width: 18 })),
  { key: "answer", header: "الإجابة الصحيحة", width: 22 },
  { key: "surah", header: "رقم السورة", width: 11 },
  { key: "ayah", header: "رقم الآية", width: 10 },
  { key: "difficulty", header: "الصعوبة", width: 9 },
  { key: "explanation", header: "الشرح", width: 40 },
] as const;
export type ColumnKey = (typeof COLUMNS)[number]["key"];
export type RawRow = { row: number; cells: Partial<Record<ColumnKey, string>> };

export const TYPE_NAMES: Record<SimpleType, string> = {
  single: "اختيار من متعدد", truefalse: "صح أو خطأ", blank: "أكمل الفراغ", multi: "اختيار متعدد",
};

// ---------------------------------------------------------------------------
const squash = (s: string) => normalizeArabic(s).replace(/\s+/g, "").toLowerCase();
const TYPE_ALIASES: [string, SimpleType][] = [
  ["اختيارمنمتعدد", "single"], ["اختياراجابهواحده", "single"], ["اختياراجابهصحيحهواحده", "single"], ["mcq", "single"], ["single", "single"],
  ["صحاوخطا", "truefalse"], ["صحاوخطأ", "truefalse"], ["صوابوخطا", "truefalse"], ["صحيحاوخطا", "truefalse"], ["truefalse", "truefalse"],
  ["اكملالفراغ", "blank"], ["املاالفراغ", "blank"], ["فراغ", "blank"], ["blank", "blank"],
  ["اختيارمتعدد", "multi"], ["اختياراتمتعدده", "multi"], ["متعددالاجابات", "multi"], ["اكثرمناجابه", "multi"], ["multi", "multi"],
];
export function parseType(v: string | undefined): SimpleType | null {
  const s = squash(v ?? "");
  return TYPE_ALIASES.find(([alias]) => squash(alias) === s)?.[1] ?? null;
}

/** Arabic-Indic / Persian digits → ASCII. */
export const asciiDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

const TRUE_WORDS = ["صح", "صحيح", "صواب", "نعم", "true", "1"].map(squash);
const FALSE_WORDS = ["خطأ", "خطا", "خاطئ", "خاطيء", "لا", "false", "0"].map(squash);

function intOrNull(v: string | undefined, label: string, errors: string[]): number | null {
  const s = asciiDigits((v ?? "").trim());
  if (!s) return null;
  if (!/^\d+$/.test(s)) { errors.push(`${label}: يجب أن يكون رقمًا صحيحًا.`); return null; }
  return Number(s);
}

// ---------------------------------------------------------------------------
// Lessons
// ---------------------------------------------------------------------------
export type LessonRef = { id: string; code: string; title: string; chapterCode: string; chapterTitle: string; levelTitle: string; status: string };

/** Value shown in the template's dropdown; the importer reads the code before " — ". */
export const lessonChoice = (l: LessonRef, ambiguous: boolean) => `${ambiguous ? `${l.chapterCode}/` : ""}${l.code} — ${l.title}`;
export const ambiguousCodes = (lessons: LessonRef[]) => {
  const seen = new Map<string, number>();
  for (const l of lessons) seen.set(l.code, (seen.get(l.code) ?? 0) + 1);
  return new Set([...seen].filter(([, n]) => n > 1).map(([c]) => c));
};

export function resolveLesson(value: string | undefined, lessons: LessonRef[]): { lesson: LessonRef | null; error: string | null } {
  const raw = (value ?? "").split(/\s[—–]\s|\|/)[0]!.trim().toLowerCase();
  if (!raw) return { lesson: null, error: "الدرس مطلوب." };
  const [a, b] = raw.includes("/") ? raw.split("/") : [null, raw];
  const matches = lessons.filter((l) => l.code === b && (!a || l.chapterCode === a));
  if (matches.length === 1) return { lesson: matches[0]!, error: null };
  if (matches.length > 1) return { lesson: null, error: `رمز الدرس «${raw}» مكرر في أكثر من باب؛ استخدم الصيغة الكاملة من ورقة Lessons_Reference.` };
  return { lesson: null, error: `الدرس «${raw}» غير موجود. انسخ رمز الدرس من ورقة Lessons_Reference.` };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------
export type ParsedRow = {
  row: number;
  lesson: LessonRef | null;
  question: SimpleQuestion | null;
  errors: string[];
  warnings: string[];
};

export function isEmptyRow(r: RawRow) {
  return COLUMNS.every((c) => !(r.cells[c.key] ?? "").trim());
}

export function parseRow(r: RawRow, lessons: LessonRef[], surahs?: SurahInfo): ParsedRow {
  const c = r.cells;
  const errors: string[] = [];
  const warnings: string[] = [];
  const { lesson, error } = resolveLesson(c.lesson, lessons);
  if (error) errors.push(error);
  const type = parseType(c.type);
  if (!type) errors.push(c.type?.trim() ? `نوع السؤال «${c.type.trim()}» غير معروف. اختر من القائمة.` : "نوع السؤال مطلوب.");

  const q = emptyQuestion(type ?? "single");
  q.text = (c.text ?? "").trim();
  q.explanation = (c.explanation ?? "").trim();
  q.surah = intOrNull(c.surah, "رقم السورة", errors);
  q.ayah = intOrNull(c.ayah, "رقم الآية", errors);
  q.difficulty = intOrNull(c.difficulty, "الصعوبة", errors) ?? 2;
  const choices = Array.from({ length: CHOICE_COLUMNS }, (_, i) => (c[`choice${i + 1}` as ColumnKey] ?? "").trim());
  const answer = asciiDigits((c.answer ?? "").trim());

  if (type === "single" || type === "multi") {
    const last = choices.reduce((n, v, i) => (v ? i + 1 : n), 0);
    q.choices = choices.slice(0, last);
    if (choices.slice(0, last).some((v) => !v)) errors.push("لا تترك عمود خيار فارغًا بين الخيارات.");
    if (!answer) errors.push("الإجابة الصحيحة مطلوبة.");
    else {
      const parts = type === "single" ? [answer] : answer.split(/[،,؛;\s]+/).filter(Boolean);
      const indexes: number[] = [];
      for (const p of parts) {
        if (/^\d+$/.test(p)) {
          const n = Number(p);
          if (n < 1 || n > q.choices.length) errors.push(`الإجابة «${p}» تشير إلى خيار غير موجود (الخيارات من 1 إلى ${q.choices.length}).`);
          else indexes.push(n - 1);
        } else {
          const at = q.choices.findIndex((ch) => squash(ch) === squash(type === "single" ? answer : p));
          if (at < 0) errors.push(type === "single" ? `الإجابة «${answer}» لا تطابق أي خيار. اكتب رقم الخيار الصحيح.` : `«${p}» لا يطابق رقم خيار. اكتب أرقام الخيارات الصحيحة مثل 1،3.`);
          else indexes.push(at);
        }
      }
      q.correct = [...new Set(indexes)];
    }
  } else if (type === "truefalse") {
    if (choices.some(Boolean)) warnings.push("أعمدة الخيارات تُتجاهل في سؤال صح أو خطأ.");
    const s = squash(answer);
    q.truth = TRUE_WORDS.includes(s) ? true : FALSE_WORDS.includes(s) ? false : null;
    if (!answer) errors.push("الإجابة الصحيحة مطلوبة (صح أو خطأ).");
    else if (q.truth === null) errors.push(`الإجابة «${answer}» غير مفهومة؛ اكتب «صح» أو «خطأ».`);
  } else if (type === "blank") {
    if (choices.some(Boolean)) warnings.push("أعمدة الخيارات تُتجاهل في سؤال أكمل الفراغ.");
    if (!answer) errors.push("الإجابة الصحيحة مطلوبة.");
    q.blanks = answer.split(/[؛;]/).map((b) => b.split(/[/|]/).map((a) => a.trim()).filter(Boolean));
    if (q.text && blankCount(q.text) === 0) warnings.push("لا يوجد «....» في النص؛ سيظهر مربع الإجابة تحت السؤال.");
  }
  if (q.choices.length > MAX_CHOICES) errors.push(`الحد الأقصى ${MAX_CHOICES} خيارات.`);

  if (type) for (const e of validateSimple(q, surahs)) if (!errors.includes(e)) errors.push(e);
  return { row: r.row, lesson, question: type ? q : null, errors, warnings };
}

/** Parses every non-empty row and flags duplicates inside the file. */
export function parseRows(rows: RawRow[], lessons: LessonRef[], surahs?: SurahInfo): ParsedRow[] {
  const out = rows.filter((r) => !isEmptyRow(r)).map((r) => parseRow(r, lessons, surahs));
  const seen = new Map<string, number>();
  for (const p of out) {
    if (p.errors.length || !p.lesson || !p.question) continue;
    const k = duplicateKey(p.lesson.id, p.question);
    const first = seen.get(k);
    if (first !== undefined) p.errors.push(`مكرر: نفس السؤال موجود في الصف ${first}.`);
    else seen.set(k, p.row);
  }
  return out;
}

/** Maps a header row (Arabic headings, any order) to column keys; null when a required heading is missing. */
export function mapHeaders(headers: string[]): Partial<Record<ColumnKey, number>> | null {
  const idx: Partial<Record<ColumnKey, number>> = {};
  headers.forEach((h, i) => {
    const col = COLUMNS.find((c) => squash(c.header) === squash(h ?? ""));
    if (col && idx[col.key] === undefined) idx[col.key] = i;
  });
  return idx.lesson !== undefined && idx.type !== undefined && idx.text !== undefined && idx.answer !== undefined ? idx : null;
}
