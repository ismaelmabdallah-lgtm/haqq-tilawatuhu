"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useAdmin } from "@/components/admin/AdminShell";
import { loadSurahInfo } from "@/components/admin/SimpleQuestionForm";
import { QUESTION_TABS, SubTabs } from "@/components/admin/SubTabs";
import { can } from "@/lib/auth";
import { loadLessonRefs } from "@/lib/admin/lessons";
import { errorMessage } from "@/lib/errors";
import { buildTemplate, readCsv, readXlsx } from "@/lib/questions/excel";
import { parseRows, TYPE_NAMES, type LessonRef, type ParsedRow } from "@/lib/questions/import-rows";
import { toStored, type SimpleQuestion } from "@/lib/questions/simple";
import { arDigits } from "@/lib/quran/ref";
import { getBrowserClient } from "@/lib/supabase/client";

const BATCH = 100;
type Status = "ready" | "duplicate" | "error" | "created";
type Line = ParsedRow & { status: Status; server?: string };

/** ExcelJS is loaded only on this page (browser bundle). */
async function excel() {
  const mod = await import("exceljs");
  return (mod as unknown as { default?: typeof import("exceljs") }).default ?? (mod as unknown as typeof import("exceljs"));
}

const SERVER_MESSAGES: [RegExp, string][] = [
  [/lesson not found/, "الدرس غير موجود."],
  [/does not exist/, "الإجابة الصحيحة تشير إلى خيار غير موجود."],
  [/is repeated/, "إحدى الإجابات الصحيحة مكررة."],
  [/not every choice/, "لا يمكن أن تكون كل الخيارات صحيحة."],
  [/same id|needs an id|choice is empty/, "أحد الخيارات فارغ أو مكرر."],
  [/whole row number/, "رقم الصف غير صالح."],
  [/manual grading/, "التصحيح اليدوي غير متاح في هذا الإصدار."],
  [/answer data/, "لا يجوز وضع الإجابة داخل نص السؤال."],
  [/at least one/, "حدّد إجابة صحيحة واحدة على الأقل."],
  [/answer .*missing|is missing/, "الإجابة الصحيحة ناقصة."],
  [/no blank/, "لا يوجد فراغ في الجملة."],
  [/difficulty/, "الصعوبة من 1 إلى 5."],
  [/not supported/, "نوع السؤال غير مدعوم."],
];
const serverText = (m?: string) => (m ? SERVER_MESSAGES.find(([re]) => re.test(m))?.[1] ?? m : "");

function answerSummary(q: SimpleQuestion | null): string {
  if (!q) return "";
  if (q.type === "truefalse") return q.truth === null ? "" : q.truth ? "صح" : "خطأ";
  if (q.type === "blank") return q.blanks.map((b) => b.join(" / ")).join(" ؛ ");
  return q.correct.map((i) => `${arDigits(i + 1)}. ${q.choices[i] ?? ""}`).join("، ");
}

const STATUS: Record<Status, { label: string; cls: string }> = {
  ready: { label: "جاهز", cls: "bg-brand-50 text-brand-700" },
  created: { label: "تم الاستيراد", cls: "bg-brand-700 text-white" },
  duplicate: { label: "موجود مسبقًا", cls: "bg-gold-100 text-gold-700" },
  error: { label: "خطأ", cls: "bg-red-50 text-danger" },
};

export default function ImportQuestionsPage() {
  const { roles } = useAdmin();
  const superAdmin = can.superAdmin(roles);
  const [busy, setBusy] = useState<null | "template" | "reading" | "importing">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [fileName, setFileName] = useState("");
  const [lines, setLines] = useState<Line[] | null>(null);
  const [filter, setFilter] = useState<"all" | "ready" | "problems">("all");
  const [publish, setPublish] = useState(superAdmin);
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(false);

  async function downloadTemplate() {
    setBusy("template"); setMsg(null);
    try {
      const [Excel, lessons] = await Promise.all([excel(), loadLessonRefs()]);
      const buf = await buildTemplate(Excel, lessons).xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const a = document.createElement("a");
      a.href = url; a.download = `قالب-أسئلة-حق-تلاوته-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setMsg({ ok: true, text: `تم تنزيل القالب مع ${arDigits(lessons.length)} درسًا في ورقة Lessons_Reference.` });
    } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); }
    setBusy(null);
  }

  const rowsPayload = (ls: Line[]) => ls.map((l) => {
    const s = toStored(l.question!);
    return { row: l.row, lesson_id: l.lesson!.id, difficulty: l.question!.difficulty, prompt: s.prompt, key: s.key, explanation: s.explanation };
  });

  async function callImport(ls: Line[], dryRun: boolean): Promise<Map<number, { status: string; message?: string }>> {
    const out = new Map<number, { status: string; message?: string }>();
    for (let i = 0; i < ls.length; i += BATCH) {
      const chunk = ls.slice(i, i + BATCH);
      const { data, error } = await getBrowserClient().rpc("import_questions", { p_rows: rowsPayload(chunk) as never, p_publish: !dryRun && superAdmin && publish, p_dry_run: dryRun });
      if (error) throw error;
      for (const r of data as unknown as { row: number; status: string; message?: string }[]) out.set(r.row, r);
      if (!dryRun) setProgress(Math.min(ls.length, i + chunk.length));
    }
    return out;
  }

  async function onFile(file: File) {
    setBusy("reading"); setMsg(null); setLines(null); setDone(false); setProgress(0); setFileName(file.name);
    try {
      const isCsv = /\.csv$/i.test(file.name) || file.type === "text/csv";
      const read = isCsv ? readCsv(await file.text()) : await readXlsx(await excel(), await file.arrayBuffer());
      if (read.error) { setMsg({ ok: false, text: read.error }); setBusy(null); return; }
      const [lessons, surahs] = await Promise.all([loadLessonRefs(), loadSurahInfo()]);
      const parsed = parseRows(read.rows, lessons as LessonRef[], surahs);
      if (!parsed.length) { setMsg({ ok: false, text: "الملف لا يحتوي على أسئلة. اكتب الأسئلة في ورقة «الأسئلة» ابتداءً من الصف الثاني." }); setBusy(null); return; }
      let next: Line[] = parsed.map((p) => ({ ...p, status: p.errors.length ? "error" : "ready" }));
      // ask the database which rows already exist (nothing is written)
      const check = await callImport(next.filter((l) => l.status === "ready"), true);
      next = next.map((l) => {
        const r = check.get(l.row);
        if (!r || l.status !== "ready") return l;
        if (r.status === "duplicate") return { ...l, status: "duplicate" };
        if (r.status === "error") return { ...l, status: "error", server: serverText(r.message) };
        return l;
      });
      setLines(next);
    } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); }
    setBusy(null);
  }

  async function runImport() {
    if (!lines) return;
    const ready = lines.filter((l) => l.status === "ready");
    if (!ready.length) return;
    setBusy("importing"); setMsg(null); setProgress(0);
    try {
      const res = await callImport(ready, false);
      const next = lines.map((l) => {
        const r = res.get(l.row);
        if (!r) return l;
        return { ...l, status: (r.status === "created" ? "created" : r.status === "duplicate" ? "duplicate" : "error") as Status, server: r.status === "error" ? serverText(r.message) : undefined };
      });
      setLines(next);
      const created = next.filter((l) => l.status === "created").length;
      setDone(true);
      setMsg({ ok: true, text: `تم استيراد ${arDigits(created)} سؤالًا${superAdmin && publish ? " ونشرها" : " كمسودات"}.` });
    } catch (e) {
      // a failed batch can simply be retried: rows already imported are recognized and skipped
      setMsg({ ok: false, text: `${errorMessage(e)} — يمكنك إعادة المحاولة بأمان؛ الأسئلة التي استُوردت لن تتكرر.` });
    }
    setBusy(null);
  }

  const counts = useMemo(() => {
    const c = { ready: 0, duplicate: 0, error: 0, created: 0 };
    for (const l of lines ?? []) c[l.status]++;
    return c;
  }, [lines]);
  const shown = (lines ?? []).filter((l) => filter === "all" || (filter === "ready" ? l.status === "ready" || l.status === "created" : l.status === "error" || l.status === "duplicate"));

  return (
    <div data-import-page>
      <SubTabs tabs={QUESTION_TABS} active="questions" />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Link href="/admin/questions/" className="tap inline-flex items-center text-sm text-brand-700">→ بنك الأسئلة</Link>
        <h1 className="text-2xl font-bold text-brand-900">استيراد الأسئلة من Excel</h1>
      </div>

      <ol className="mb-5 grid gap-3 sm:grid-cols-3">
        <li className="rounded-2xl border border-line bg-white p-4">
          <p className="font-bold">١. نزّل القالب</p>
          <p className="mb-3 text-sm text-muted">يحتوي على قائمة الدروس الحالية من المنصة، وقوائم منسدلة، وأمثلة.</p>
          <button type="button" onClick={() => void downloadTemplate()} disabled={busy !== null} className="tap w-full rounded-xl bg-brand-700 px-4 font-bold text-white disabled:opacity-60" data-download-template>
            {busy === "template" ? "جارٍ التحضير…" : "⬇ تنزيل قالب Excel"}
          </button>
        </li>
        <li className="rounded-2xl border border-line bg-white p-4">
          <p className="font-bold">٢. اكتب الأسئلة</p>
          <p className="text-sm text-muted">سؤال في كل صف من ورقة «الأسئلة». اختر الدرس والنوع من القوائم، واكتب رقم الإجابة الصحيحة.</p>
        </li>
        <li className="rounded-2xl border border-line bg-white p-4">
          <p className="font-bold">٣. ارفع الملف</p>
          <label className="mt-2 block">
            <span className="sr-only">ملف الأسئلة</span>
            <input type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" disabled={busy !== null}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ""; }} className="block w-full text-sm" data-import-file />
          </label>
          <p className="mt-1 text-xs text-muted">ملف ‎.xlsx (مفضّل) أو ‎.csv بترميز UTF-8.</p>
        </li>
      </ol>

      {busy === "reading" && <div className="space-y-2" aria-busy="true"><div className="skeleton h-10" /><div className="skeleton h-40" /></div>}
      {msg && <p role="status" className={`mb-4 rounded-xl p-3 ${msg.ok ? "bg-brand-50 text-ok" : "bg-red-50 text-danger"}`} data-import-msg>{msg.text}</p>}

      {lines && (
        <section data-import-preview>
          <h2 className="mb-2 text-lg font-bold">معاينة «{fileName}»</h2>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4 text-center" data-import-counts>
            <Count n={counts.ready} label="جاهز للاستيراد" cls="text-brand-700" testid="ready" />
            <Count n={counts.created} label="تم استيراده" cls="text-brand-900" testid="created" />
            <Count n={counts.duplicate} label="موجود مسبقًا (يُتخطى)" cls="text-gold-700" testid="duplicate" />
            <Count n={counts.error} label="فيه أخطاء" cls="text-danger" testid="error" />
          </div>

          {!done && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-white p-4">
              <button type="button" onClick={() => void runImport()} disabled={busy !== null || counts.ready === 0} className="tap rounded-xl bg-brand-700 px-6 text-lg font-bold text-white disabled:opacity-50" data-confirm-import>
                {busy === "importing" ? `جارٍ الاستيراد… ${arDigits(progress)} / ${arDigits(counts.ready)}` : `استيراد ${arDigits(counts.ready)} سؤالًا صحيحًا`}
              </button>
              {superAdmin ? (
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} className="h-5 w-5 accent-brand-700" data-import-publish /> نشرها مباشرة</label>
              ) : <span className="text-sm text-muted">تُحفظ كمسودات للمراجعة.</span>}
              {counts.error > 0 && <span className="text-sm text-muted">الصفوف التي فيها أخطاء لن تُستورد — صحّحها في الملف وارفعه مرة أخرى (الصفوف المستوردة لن تتكرر).</span>}
            </div>
          )}
          {done && <Link href="/admin/questions/" className="tap mb-4 inline-flex items-center rounded-xl border border-brand-700 px-4 font-bold text-brand-700">عرض بنك الأسئلة</Link>}

          <div className="mb-2 flex gap-2" role="tablist" aria-label="تصفية الصفوف">
            {([["all", "الكل"], ["ready", "الصحيحة"], ["problems", "الأخطاء والمكررة"]] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}
                className={`tap rounded-full px-4 text-sm ${filter === k ? "bg-brand-700 text-white" : "border border-line bg-white"}`}>{label}</button>
            ))}
          </div>
          <div className="overflow-x-auto rounded-2xl border border-line bg-white">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-brand-50 text-start">
                <tr><th className="p-2 text-start">الصف</th><th className="p-2 text-start">الحالة</th><th className="p-2 text-start">الدرس</th><th className="p-2 text-start">النوع</th><th className="p-2 text-start">السؤال والإجابة</th></tr>
              </thead>
              <tbody>
                {shown.map((l) => (
                  <tr key={l.row} className="border-t border-line align-top" data-import-row={l.row} data-status={l.status}>
                    <td className="p-2 font-mono">{arDigits(l.row)}</td>
                    <td className="p-2"><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[l.status].cls}`}>{STATUS[l.status].label}</span></td>
                    <td className="p-2">{l.lesson ? <>{l.lesson.title}<span className="block text-xs text-muted">{l.lesson.code}</span></> : "—"}</td>
                    <td className="p-2 whitespace-nowrap">{l.question ? TYPE_NAMES[l.question.type] : "—"}</td>
                    <td className="p-2">
                      <p className="leading-relaxed">{l.question?.text || "—"}</p>
                      {answerSummary(l.question) && <p className="text-xs text-brand-700">الإجابة: {answerSummary(l.question)}</p>}
                      {[...l.errors, ...(l.server ? [l.server] : [])].map((e) => <p key={e} className="text-xs text-danger" data-row-error>• {e}</p>)}
                      {l.status === "duplicate" && <p className="text-xs text-gold-700">هذا السؤال موجود مسبقًا في البنك لنفس الدرس، ولن يُكرر.</p>}
                      {l.warnings.map((w) => <p key={w} className="text-xs text-warn">• {w}</p>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function Count({ n, label, cls, testid }: { n: number; label: string; cls: string; testid: string }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-3" data-count={testid}>
      <b className={`block text-2xl ${cls}`}>{arDigits(n)}</b><span className="text-xs text-muted">{label}</span>
    </div>
  );
}
