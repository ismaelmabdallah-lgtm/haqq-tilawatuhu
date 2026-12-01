"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useAdmin } from "@/components/admin/AdminShell";
import { PartInput } from "@/components/exam/PartInput";
import { QuranVerseClient } from "@/components/quran/QuranVerseClient";
import type { PartResponse } from "@/domain/exams/types";
import { can } from "@/lib/auth";
import { errorMessage } from "@/lib/errors";
import type { LessonRef } from "@/lib/questions/import-rows";
import {
  blankCount, emptyQuestion, MAX_CHOICES, MIN_CHOICES, TYPE_HINT, TYPE_LABEL, toStored, validateSimple, type SimpleQuestion, type SimpleType, type SurahInfo,
} from "@/lib/questions/simple";
import { arDigits } from "@/lib/quran/ref";
import { getBrowserClient } from "@/lib/supabase/client";

const TYPES: SimpleType[] = ["single", "truefalse", "blank", "multi"];
const input = "tap w-full rounded-xl border border-line bg-white px-3 text-base focus:border-brand-500";

let surahCache: Promise<SurahInfo> | null = null;
/** Ayah counts from the verified Tanzil index (to validate surah/ayah). */
export function loadSurahInfo(): Promise<SurahInfo> {
  surahCache ??= fetch("/quran/index.json").then((r) => r.json()).then((j: { surahs: { number: number; ayat: number }[] }) => {
    const m = new Map(j.surahs.map((s) => [s.number, s.ayat]));
    return { ayat: (n: number) => m.get(n) ?? null };
  }).catch(() => ({ ayat: () => null }));
  return surahCache;
}

export type SaveResult = { question_id: string; version_id: string; status: string; version_no: number };

function saveError(e: { code?: string; message: string }): string {
  if (e.code === "23505") return "هذا السؤال موجود مسبقًا في هذا الدرس.";
  if (/only the super admin/.test(e.message)) return "النشر المباشر متاح للمدير العام فقط.";
  return errorMessage(e);
}

/**
 * The visual question form: lesson → type → question → answers → save.
 * Generates the stored prompt/key automatically (src/lib/questions/simple.ts)
 * and saves atomically through save_simple_question().
 */
export function SimpleQuestionForm({ questionId, lessons, initialLessonId, initial, onSaved, published }: {
  questionId: string | null; lessons: LessonRef[]; initialLessonId: string | null; initial: SimpleQuestion | null;
  onSaved: (r: SaveResult) => void; published?: boolean;
}) {
  const { roles } = useAdmin();
  const superAdmin = can.superAdmin(roles);
  const [lessonId, setLessonId] = useState(initialLessonId ?? "");
  const [lessonFilter, setLessonFilter] = useState("");
  const [q, setQ] = useState<SimpleQuestion>(() => initial ?? emptyQuestion("single"));
  const [publish, setPublish] = useState(superAdmin);
  const [showExtras, setShowExtras] = useState(Boolean(initial && (initial.surah || initial.explanation || initial.difficulty !== 2)));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; link?: string } | null>(null);
  const [surahs, setSurahs] = useState<SurahInfo | undefined>(undefined);
  const [preview, setPreview] = useState<Record<string, PartResponse | undefined>>({});
  useEffect(() => { void loadSurahInfo().then(setSurahs); }, []);

  const errors = useMemo(() => [...(lessonId ? [] : ["اختر الدرس."]), ...validateSimple(q, surahs)], [q, lessonId, surahs]);
  const stored = useMemo(() => toStored(q), [q]);
  const set = (patch: Partial<SimpleQuestion>) => setQ((s) => ({ ...s, ...patch }));
  const groups = useMemo(() => {
    const f = lessonFilter.trim().toLowerCase();
    const list = lessons.filter((l) => !f || l.code.includes(f) || l.title.includes(lessonFilter.trim()) || l.chapterTitle.includes(lessonFilter.trim()));
    const map = new Map<string, LessonRef[]>();
    for (const l of list) map.set(`${l.levelTitle} › ${l.chapterTitle}`, [...(map.get(`${l.levelTitle} › ${l.chapterTitle}`) ?? []), l]);
    return [...map];
  }, [lessons, lessonFilter]);

  function changeType(type: SimpleType) {
    setQ((s) => ({
      ...s, type, correct: [],
      choices: type === "single" || type === "multi" ? (s.choices.length >= MIN_CHOICES ? s.choices : ["", "", ""]) : s.choices,
      truth: null, blanks: [[""]],
    }));
  }

  async function save() {
    setTouched(true);
    if (errors.length) { setMsg({ ok: false, text: "أكمل الحقول المطلوبة أولًا." }); return; }
    setSaving(true); setMsg(null);
    const { data, error } = await getBrowserClient().rpc("save_simple_question", {
      p_question: questionId, p_lesson: lessonId, p_difficulty: q.difficulty,   // p_question null = create
      p_prompt: stored.prompt as never, p_key: stored.key as never, p_explanation: stored.explanation, p_publish: superAdmin && publish,
    } as never);
    setSaving(false);
    if (error) { setMsg({ ok: false, text: saveError(error) }); return; }
    const r = data as unknown as SaveResult;
    if (!questionId) {
      // ready for the next question: same lesson and type, empty text and answers
      setQ((s) => ({ ...emptyQuestion(s.type), difficulty: s.difficulty, surah: null, ayah: null }));
      setTouched(false); setPreview({});
      setMsg({ ok: true, text: r.status === "published" ? "تم حفظ السؤال ونشره ✓ — يمكنك كتابة السؤال التالي." : "تم حفظ السؤال كمسودة ✓", link: `/admin/questions/edit/?id=${r.question_id}` });
    } else {
      setMsg({ ok: true, text: r.version_no > 1 && published ? `تم الحفظ ✓ (نسخة ${arDigits(r.version_no)}؛ الاختبارات السابقة تحتفظ بالنسخة القديمة)` : "تم الحفظ ✓" });
    }
    onSaved(r);
  }

  const showErr = touched && errors.length > 0;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]" data-simple-form>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {/* 1. lesson */}
        <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="mb-2 font-bold">١. الدرس</h2>
          <input value={lessonFilter} onChange={(e) => setLessonFilter(e.target.value)} placeholder="ابحث باسم الدرس أو رمزه" className={`${input} mb-2`} aria-label="البحث عن درس" />
          <select value={lessonId} onChange={(e) => setLessonId(e.target.value)} className={input} aria-label="الدرس" data-lesson-select>
            <option value="">— اختر الدرس —</option>
            {groups.map(([g, ls]) => (
              <optgroup key={g} label={g}>
                {ls.map((l) => <option key={l.id} value={l.id}>{l.title} ({l.code})</option>)}
              </optgroup>
            ))}
            {lessonId && !lessons.some((l) => l.id === lessonId) && <option value={lessonId}>{lessonId}</option>}
          </select>
        </section>

        {/* 2. type */}
        <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="mb-2 font-bold">٢. نوع السؤال</h2>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="نوع السؤال">
            {TYPES.map((t) => (
              <button key={t} type="button" role="radio" aria-checked={q.type === t} onClick={() => changeType(t)} data-type={t}
                className={`tap rounded-xl border-2 p-3 text-start ${q.type === t ? "border-brand-700 bg-brand-50" : "border-line bg-white hover:border-brand-500"}`}>
                <span className="block font-bold">{TYPE_LABEL[t]}</span>
                <span className="text-xs text-muted">{TYPE_HINT[t]}</span>
              </button>
            ))}
          </div>
        </section>

        {/* 3. question */}
        <section className="rounded-2xl border border-line bg-white p-4">
          <label className="block">
            <span className="mb-2 block font-bold">٣. نص السؤال</span>
            <textarea value={q.text} onChange={(e) => set({ text: e.target.value })} rows={3} className={`${input} py-2`} data-question-text
              placeholder={q.type === "blank" ? "مثال: حروف الإظهار ستة، وتخرج من ...." : q.type === "truefalse" ? "مثال: يكون الإقلاب عند حرف الباء." : "مثال: كم عدد أحكام النون الساكنة والتنوين؟"} />
          </label>
          {q.type === "blank" && (
            <p className="mt-1 text-xs text-muted">ضع <b>....</b> (أربع نقاط) مكان الكلمة الناقصة. يمكن وضع أكثر من فراغ. إن لم تضع نقاطًا يظهر مربع الإجابة تحت السؤال.</p>
          )}
        </section>

        {/* 4. answers */}
        <section className="rounded-2xl border border-line bg-white p-4" data-answers>
          <h2 className="mb-2 font-bold">٤. {q.type === "truefalse" ? "الإجابة الصحيحة" : q.type === "blank" ? "الإجابة الصحيحة" : "الخيارات (حدّد الصحيح)"}</h2>
          {(q.type === "single" || q.type === "multi") && (
            <div className="space-y-2">
              <p className="text-xs text-muted">{q.type === "single" ? "اضغط الدائرة بجانب الإجابة الصحيحة." : "ضع علامة بجانب كل إجابة صحيحة. يحصل الطالب على درجة جزئية، وتنقص الإجابة الخاطئة من درجته (ولا تقل عن صفر)."}</p>
              {q.choices.map((c, i) => {
                const checked = q.correct.includes(i);
                return (
                  <div key={i} className={`flex items-center gap-2 rounded-xl border p-2 ${checked ? "border-brand-500 bg-brand-50" : "border-line"}`} data-choice={i}>
                    <input type={q.type === "single" ? "radio" : "checkbox"} name="correct" checked={checked} aria-label={`الخيار ${i + 1} صحيح`}
                      className="h-6 w-6 shrink-0 accent-brand-700"
                      onChange={() => set({ correct: q.type === "single" ? [i] : checked ? q.correct.filter((x) => x !== i) : [...q.correct, i] })} />
                    <input value={c} onChange={(e) => set({ choices: q.choices.map((x, j) => (j === i ? e.target.value : x)) })}
                      placeholder={`الخيار ${arDigits(i + 1)}`} className="tap min-w-0 flex-1 rounded-lg border border-line bg-white px-3" aria-label={`نص الخيار ${i + 1}`} />
                    {q.choices.length > MIN_CHOICES && (
                      <button type="button" aria-label={`حذف الخيار ${i + 1}`} className="tap grid place-items-center rounded-lg text-danger hover:bg-red-50"
                        onClick={() => set({ choices: q.choices.filter((_, j) => j !== i), correct: q.correct.filter((x) => x !== i).map((x) => (x > i ? x - 1 : x)) })}>✕</button>
                    )}
                  </div>
                );
              })}
              {q.choices.length < MAX_CHOICES && (
                <button type="button" onClick={() => set({ choices: [...q.choices, ""] })} className="tap rounded-xl border border-dashed border-brand-500 px-4 text-sm text-brand-700" data-add-choice>+ إضافة خيار</button>
              )}
            </div>
          )}
          {q.type === "truefalse" && (
            <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="الإجابة الصحيحة">
              {([true, false] as const).map((v) => (
                <button key={String(v)} type="button" role="radio" aria-checked={q.truth === v} onClick={() => set({ truth: v })} data-truth={String(v)}
                  className={`tap rounded-xl border-2 py-4 text-lg font-bold ${q.truth === v ? (v ? "border-brand-700 bg-brand-50 text-brand-700" : "border-danger bg-red-50 text-danger") : "border-line"}`}>
                  {v ? "✓ صح" : "✗ خطأ"}
                </button>
              ))}
            </div>
          )}
          {q.type === "blank" && (
            <div className="space-y-3">
              {Array.from({ length: Math.max(blankCount(q.text), 1) }, (_, b) => (
                <div key={b} className="rounded-xl bg-paper p-3" data-blank={b}>
                  {blankCount(q.text) > 1 && <p className="mb-1 text-sm font-medium">الفراغ {arDigits(b + 1)}</p>}
                  {(q.blanks[b] ?? [""]).map((a, i) => (
                    <div key={i} className="mb-2 flex gap-2">
                      <input value={a} placeholder={i === 0 ? "الإجابة الصحيحة" : "إجابة مقبولة أخرى"} aria-label={i === 0 ? `إجابة الفراغ ${b + 1}` : `إجابة مقبولة أخرى ${i + 1}`}
                        className="tap min-w-0 flex-1 rounded-lg border border-line bg-white px-3"
                        onChange={(e) => set({ blanks: Array.from({ length: Math.max(blankCount(q.text), 1, q.blanks.length) }, (_, k) => (k === b ? (q.blanks[k] ?? [""]).map((x, j) => (j === i ? e.target.value : x)) : q.blanks[k] ?? [""])) })} />
                      {i > 0 && <button type="button" aria-label="حذف" className="tap text-danger" onClick={() => set({ blanks: q.blanks.map((alts, k) => (k === b ? alts.filter((_, j) => j !== i) : alts)) })}>✕</button>}
                    </div>
                  ))}
                  <button type="button" className="text-sm text-brand-700 underline" data-add-alt
                    onClick={() => set({ blanks: Array.from({ length: Math.max(blankCount(q.text), 1, q.blanks.length) }, (_, k) => (k === b ? [...(q.blanks[k] ?? [""]), ""] : q.blanks[k] ?? [""])) })}>
                    + إجابة مقبولة أخرى
                  </button>
                </div>
              ))}
              <p className="text-xs text-muted">يتجاهل التصحيح التشكيل واختلاف أشكال الهمزة والتاء المربوطة.</p>
            </div>
          )}
        </section>

        {/* 5. extras */}
        <section className="rounded-2xl border border-line bg-white p-4">
          <button type="button" onClick={() => setShowExtras((v) => !v)} aria-expanded={showExtras} className="flex w-full items-center justify-between font-bold" data-extras>
            ٥. إضافات اختيارية <span className="text-sm font-normal text-muted">{showExtras ? "إخفاء" : "آية، صعوبة، شرح"}</span>
          </button>
          {showExtras && (
            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="text-sm">رقم السورة<input inputMode="numeric" value={q.surah ?? ""} onChange={(e) => set({ surah: e.target.value ? Number(e.target.value.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))) : null })} className={`${input} mt-1`} data-surah /></label>
                <label className="text-sm">رقم الآية<input inputMode="numeric" value={q.ayah ?? ""} onChange={(e) => set({ ayah: e.target.value ? Number(e.target.value.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))) : null })} className={`${input} mt-1`} data-ayah /></label>
              </div>
              <label className="block text-sm">الصعوبة
                <select value={q.difficulty} onChange={(e) => set({ difficulty: Number(e.target.value) })} className={`${input} mt-1`} data-difficulty>
                  {[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{arDigits(d)} — {["سهل جدًا", "سهل", "متوسط", "صعب", "صعب جدًا"][d - 1]}</option>)}
                </select>
              </label>
              <label className="block text-sm">الشرح (يظهر للطالب بعد التصحيح)
                <textarea value={q.explanation} onChange={(e) => set({ explanation: e.target.value })} rows={2} className={`${input} mt-1 py-2`} data-explanation />
              </label>
            </div>
          )}
        </section>

        {showErr && <ul className="rounded-xl bg-red-50 p-3 text-sm text-danger" role="alert" data-form-errors>{errors.map((e) => <li key={e}>• {e}</li>)}</ul>}
        {msg && (
          <p role="status" className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-brand-50 text-ok" : "bg-red-50 text-danger"}`} data-save-msg>
            {msg.text} {msg.link && <Link href={msg.link} className="underline">عرض السؤال</Link>}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={saving} className="tap rounded-xl bg-brand-700 px-8 text-lg font-bold text-white disabled:opacity-60" data-save-question>
            {saving ? "جارٍ الحفظ…" : questionId ? "حفظ التعديلات" : "حفظ السؤال"}
          </button>
          {superAdmin ? (
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} className="h-5 w-5 accent-brand-700" data-publish /> نشره مباشرة (يصبح متاحًا للاختبارات)</label>
          ) : <span className="text-sm text-muted">يُحفظ كمسودة للمراجعة.</span>}
        </div>
      </form>

      {/* student preview */}
      <aside className="lg:sticky lg:top-20 lg:self-start">
        <p className="mb-2 text-sm font-bold text-muted">معاينة كما يراها الطالب</p>
        <article className="rounded-2xl border border-line bg-white p-4" data-student-preview>
          <h3 className="mb-2 font-bold leading-relaxed">{stored.prompt.stem || <span className="text-muted">نص السؤال…</span>}</h3>
          {q.surah && q.ayah && surahs?.ayat(q.surah) && q.ayah <= (surahs.ayat(q.surah) ?? 0) ? <QuranVerseClient quranRef={{ surah: q.surah, ayah: q.ayah }} /> : null}
          {stored.prompt.parts.map((p) => <PartInput key={`${p.type}-${q.choices.length}-${blankCount(q.text)}`} part={p} name="preview" value={preview[p.id]} onChange={(v) => setPreview((s) => ({ ...s, [p.id]: v }))} />)}
        </article>
      </aside>
    </div>
  );
}
