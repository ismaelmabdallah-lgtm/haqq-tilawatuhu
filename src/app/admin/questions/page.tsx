"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { QUESTION_TABS, SubTabs } from "@/components/admin/SubTabs";
import { StatusBadge } from "@/components/admin/WorkflowPanel";
import type { Prompt } from "@/domain/questions/schema";
import type { ContentStatus } from "@/lib/admin/entities";
import { table } from "@/lib/admin/db";
import { loadLessonRefs } from "@/lib/admin/lessons";
import type { LessonRef } from "@/lib/questions/import-rows";
import { previewText, simpleTypeOf, TYPE_LABEL, type SimpleType } from "@/lib/questions/simple";
import { arDigits } from "@/lib/quran/ref";

type Q = { id: string; lesson_id: string | null; is_archived: boolean; current_version_id: string | null; created_at: string };
type V = { id: string; question_id: string; version_no: number; status: ContentStatus; prompt: Prompt };
type Row = { q: Q; shown: V | undefined; type: SimpleType | null };

export default function QuestionsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [lessons, setLessons] = useState<LessonRef[]>([]);
  const [lessonFilter, setLessonFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<"" | SimpleType | "other">("");
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [qs, vs, ls] = await Promise.all([
        table<Q>("questions").select("id,lesson_id,is_archived,current_version_id,created_at").order("created_at", { ascending: false }).limit(5000),
        table<V>("question_versions").select("id,question_id,version_no,status,prompt").order("version_no", { ascending: false }).limit(10000),
        loadLessonRefs().catch(() => [] as LessonRef[]),
      ]);
      // show the current (published) version, or the newest draft when nothing is published
      const latest = new Map<string, V>();
      const byId = new Map<string, V>();
      for (const v of vs.data ?? []) { byId.set(v.id, v); if (!latest.has(v.question_id)) latest.set(v.question_id, v); }
      if (!alive) return;
      setLessons(ls);
      setRows((qs.data ?? []).map((q) => {
        const newest = latest.get(q.id);
        const shown = newest && newest.status !== "published" && newest.status !== "archived" ? newest : (q.current_version_id ? byId.get(q.current_version_id) : newest);
        return { q, shown, type: shown ? simpleTypeOf(shown.prompt) : null };
      }));
    })();
    return () => { alive = false; };
  }, []);

  const lessonName = useMemo(() => new Map(lessons.map((l) => [l.id, `${l.title} (${l.code})`])), [lessons]);
  const shown = (rows ?? []).filter(({ q, shown: v, type }) =>
    q.is_archived === archived
    && (!lessonFilter || q.lesson_id === lessonFilter)
    && (!typeFilter || (typeFilter === "other" ? type === null : type === typeFilter))
    && (!search.trim() || (v ? previewText(v.prompt) : "").includes(search.trim())));

  return (
    <div data-question-bank>
      <SubTabs tabs={QUESTION_TABS} active="questions" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-brand-900">بنك الأسئلة</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/questions/import/" className="tap inline-flex items-center rounded-xl border-2 border-brand-700 px-4 font-bold text-brand-700" data-import-link>⬆ استيراد من Excel</Link>
          <Link href="/admin/questions/edit/" className="tap inline-flex items-center rounded-xl bg-brand-700 px-4 font-bold text-white" data-new-question>+ سؤال جديد</Link>
        </div>
      </div>
      <div className="mb-3 grid gap-2 sm:grid-cols-4">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ابحث في نص السؤال" className="tap rounded-xl border border-line px-3 sm:col-span-2" aria-label="البحث في الأسئلة" />
        <select value={lessonFilter} onChange={(e) => setLessonFilter(e.target.value)} className="tap rounded-xl border border-line px-2" aria-label="تصفية حسب الدرس">
          <option value="">كل الدروس</option>
          {lessons.map((l) => <option key={l.id} value={l.id}>{l.title} ({l.code})</option>)}
        </select>
        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)} className="tap rounded-xl border border-line px-2" aria-label="تصفية حسب النوع">
          <option value="">كل الأنواع</option>
          {(Object.keys(TYPE_LABEL) as SimpleType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          <option value="other">أنواع متقدمة</option>
        </select>
      </div>
      <label className="mb-3 flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="h-4 w-4" data-show-archived /> عرض الأسئلة المؤرشفة فقط
      </label>
      {!rows ? <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-16" />)}</div> : (
        <>
          <p className="mb-2 text-sm text-muted" aria-live="polite">{arDigits(shown.length)} سؤالًا</p>
          <ul className="space-y-2" data-question-list>
            {shown.map(({ q, shown: v, type }) => (
              <li key={q.id}>
                <Link href={`/admin/questions/edit/?id=${q.id}`} className="block rounded-2xl border border-line bg-white p-3 hover:border-brand-500" data-question-row={q.id}>
                  <span className="flex flex-wrap items-center gap-2 text-xs">
                    {v && <StatusBadge status={v.status} />}
                    <span className="rounded-full bg-gold-100 px-2 py-0.5 text-gold-700">{type ? TYPE_LABEL[type] : "متقدم"}</span>
                    {v && v.version_no > 1 && <span className="text-muted">النسخة {arDigits(v.version_no)}</span>}
                  </span>
                  <span className="mt-1 block leading-relaxed">{v ? previewText(v.prompt) : "(بلا نص)"}</span>
                  <span className="text-xs text-muted">{q.lesson_id ? lessonName.get(q.lesson_id) ?? "" : "غير مرتبط بدرس"}</span>
                </Link>
              </li>
            ))}
            {shown.length === 0 && <li className="rounded-2xl border border-dashed border-line p-6 text-center text-muted">لا توجد أسئلة. ابدأ بـ«سؤال جديد» أو «استيراد من Excel».</li>}
          </ul>
        </>
      )}
    </div>
  );
}
