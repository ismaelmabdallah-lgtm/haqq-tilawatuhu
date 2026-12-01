"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AdvancedQuestionEditor } from "@/components/admin/AdvancedQuestionEditor";
import { useAdmin } from "@/components/admin/AdminShell";
import { SimpleQuestionForm } from "@/components/admin/SimpleQuestionForm";
import { StatusBadge, WorkflowPanel } from "@/components/admin/WorkflowPanel";
import type { Prompt } from "@/domain/questions/schema";
import { can } from "@/lib/auth";
import type { ContentStatus } from "@/lib/admin/entities";
import { table } from "@/lib/admin/db";
import { loadLessonRefs } from "@/lib/admin/lessons";
import { errorMessage } from "@/lib/errors";
import type { LessonRef } from "@/lib/questions/import-rows";
import { fromStored, type SimpleQuestion } from "@/lib/questions/simple";
import { arDigits } from "@/lib/quran/ref";
import { isUuid } from "@/lib/shell-route";

type Q = { id: string; lesson_id: string | null; difficulty: number; is_archived: boolean; current_version_id: string | null };
type V = { id: string; version_no: number; status: ContentStatus; prompt: Prompt; created_by: string | null };
type Loaded = { q: Q; latest: V | null; simple: SimpleQuestion | null };

export default function QuestionEditPage() {
  const sp = useSearchParams();
  const id = sp.get("id");
  if (id && !isUuid(id)) return <p>معرّف غير صالح.</p>;
  if (sp.get("advanced") === "1") return <AdvancedQuestionEditor key={id ?? "new"} questionId={id} />;
  return <QuestionPage key={id ?? "new"} questionId={id} />;
}

function QuestionPage({ questionId }: { questionId: string | null }) {
  const { roles } = useAdmin();
  const [lessons, setLessons] = useState<LessonRef[] | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null | undefined>(questionId ? undefined : null);
  const [formKey, setFormKey] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => { void loadLessonRefs().then(setLessons).catch((e: Error) => setMsg(errorMessage(e))); }, []);

  const load = useCallback(async () => {
    if (!questionId) return;
    const [q, vs] = await Promise.all([
      table<Q>("questions").select("id,lesson_id,difficulty,is_archived,current_version_id").eq("id", questionId).maybeSingle(),
      table<V>("question_versions").select("id,version_no,status,prompt,created_by").eq("question_id", questionId).order("version_no", { ascending: false }).limit(1),
    ]);
    if (!q.data) { setLoaded(null); return; }
    const latest = vs.data?.[0] ?? null;
    let simple: SimpleQuestion | null = null;
    if (latest) {
      const k = await table<{ key: Record<string, unknown>; explanation: string | null }>("question_keys").select("key,explanation").eq("question_version_id", latest.id).maybeSingle();
      simple = fromStored(latest.prompt, k.data?.key ?? {}, k.data?.explanation ?? null, q.data.difficulty);
    }
    setLoaded({ q: q.data, latest, simple });
    setFormKey((n) => n + 1);
  }, [questionId]);
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => { if (alive) void load(); });
    return () => { alive = false; };
  }, [load]);

  async function setArchived(v: boolean) {
    const { error } = await table("questions").update({ is_archived: v }).eq("id", questionId!);
    if (error) setMsg(errorMessage(error)); else void load();
  }

  if (!lessons || (questionId && loaded === undefined)) return <div className="space-y-3"><div className="skeleton h-10 w-1/2" /><div className="skeleton h-64" /></div>;
  if (questionId && !loaded) return <p className="text-danger">السؤال غير موجود.</p>;

  if (loaded && !loaded.simple) {
    return (
      <div className="space-y-3">
        <p className="rounded-xl bg-gold-100 p-3 text-sm text-gold-700" data-advanced-notice>
          هذا السؤال من نوع متقدم (مثل التوصيل أو الجدول أو أكثر من جزء)، لذلك يُعدَّل بالمحرر المتقدم.
        </p>
        <AdvancedQuestionEditor questionId={questionId} />
      </div>
    );
  }

  const latest = loaded?.latest ?? null;
  return (
    <div className="space-y-4" data-question-page>
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/admin/questions/" className="tap inline-flex items-center text-sm text-brand-700">→ بنك الأسئلة</Link>
        <h1 className="text-2xl font-bold text-brand-900">{questionId ? "تعديل سؤال" : "سؤال جديد"}</h1>
        {latest && <StatusBadge status={latest.status} />}
        {latest && latest.version_no > 1 && <span className="text-xs text-muted">النسخة {arDigits(latest.version_no)}</span>}
        {loaded?.q.is_archived && <span className="rounded-full bg-line/60 px-2.5 py-0.5 text-xs" data-archived>مؤرشف</span>}
        <span className="ms-auto flex gap-2 text-sm">
          {questionId && (loaded?.q.is_archived
            ? <button type="button" onClick={() => void setArchived(false)} className="tap rounded-lg border border-line px-3" data-restore>استعادة</button>
            : <button type="button" onClick={() => void setArchived(true)} className="tap rounded-lg border border-danger px-3 text-danger" data-archive>أرشفة (إخفاء من البنك)</button>)}
          {!questionId && <Link href="/admin/questions/edit/?advanced=1" className="tap inline-flex items-center px-2 text-muted underline">محرر متقدم</Link>}
        </span>
      </div>
      {msg && <p role="alert" className="text-sm text-danger">{msg}</p>}
      {latest?.status === "published" && (
        <p className="rounded-xl bg-paper p-3 text-sm text-muted">التعديل على سؤال منشور يُنشئ نسخة جديدة؛ الاختبارات التي استخدمت النسخة السابقة تبقى كما هي حفاظًا على نتائج الطلاب.</p>
      )}
      <SimpleQuestionForm key={formKey} questionId={questionId} lessons={lessons} initialLessonId={loaded?.q.lesson_id ?? null} initial={loaded?.simple ?? null}
        published={latest?.status === "published"} onSaved={() => { if (questionId) void load(); }} />
      {latest && !can.superAdmin(roles) && (
        <WorkflowPanel entity="question_versions" id={latest.id} status={latest.status} authorId={latest.created_by} onChanged={() => void load()} />
      )}
    </div>
  );
}
