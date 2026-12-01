"use client";
/**
 * Every lesson (any status) with its chapter and level, read live with the
 * admin's session (RLS: content staff see drafts too). Used by the question
 * form, the Excel template's Lessons_Reference sheet and the importer.
 */
import type { LessonRef } from "@/lib/questions/import-rows";
import { table } from "./db";

type L = { id: string; code: string; title: string; chapter_id: string; status: string; sort_order: number };
type C = { id: string; code: string; title: string; label: string | null; level_id: string; sort_order: number };
type V = { id: string; title: string; sort_order: number };

export async function loadLessonRefs(): Promise<LessonRef[]> {
  const [ls, cs, vs] = await Promise.all([
    table<L>("lessons").select("id,code,title,chapter_id,status,sort_order").limit(5000),
    table<C>("chapters").select("id,code,title,label,level_id,sort_order").limit(1000),
    table<V>("levels").select("id,title,sort_order").limit(100),
  ]);
  if (ls.error || cs.error || vs.error) throw new Error((ls.error ?? cs.error ?? vs.error)!.message);
  const chapters = new Map((cs.data ?? []).map((c) => [c.id, c]));
  const levels = new Map((vs.data ?? []).map((v) => [v.id, v]));
  return (ls.data ?? []).flatMap((l) => {
    const c = chapters.get(l.chapter_id);
    const v = c ? levels.get(c.level_id) : undefined;
    if (!c || !v) return [];
    return [[{
      id: l.id, code: l.code, title: l.title, chapterCode: c.code, status: l.status,
      chapterTitle: `${c.label ? `${c.label}: ` : ""}${c.title}`, levelTitle: v.title,
    }, [v.sort_order, c.sort_order, l.sort_order] as const] as const];
  }).sort(([, a], [, b]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).map(([ref]) => ref);
}

export const LESSON_STATUS: Record<string, string> = { published: "منشور", draft: "قيد الإعداد", submitted: "قيد الإعداد", under_review: "قيد الإعداد", changes_requested: "قيد الإعداد", approved: "قيد الإعداد", archived: "مؤرشف" };
