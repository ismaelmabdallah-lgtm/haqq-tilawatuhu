/**
 * Excel template + upload reading. Works with the ExcelJS module passed in
 * (browser bundle in the app, Node build in tests), so the library is only
 * loaded on the import page.
 *
 * Template (RTL): «الأسئلة» (data entry, dropdowns) · «Lessons_Reference»
 * (live lesson list from the database) · «تعليمات» (how-to + examples).
 */
import type ExcelJSType from "exceljs";
import { COLUMNS, INSTRUCTIONS_SHEET, LESSONS_SHEET, QUESTIONS_SHEET, TYPE_NAMES, ambiguousCodes, lessonChoice, mapHeaders, type LessonRef, type RawRow } from "./import-rows";

type ExcelJS = typeof ExcelJSType;
export const TEMPLATE_ROWS = 1000;
const GREEN = "FF14532D";
const IVORY = "FFFDFBF7";
const GOLD = "FFD97706";
const colLetter = (i: number) => String.fromCharCode(65 + i);   // ≤ 26 columns
const col = (key: string) => colLetter(COLUMNS.findIndex((c) => c.key === key));

export const EXAMPLES: string[][] = [
  ["l1-c2-01", TYPE_NAMES.single, "كم عدد أحكام النون الساكنة والتنوين؟", "ثلاثة", "أربعة", "خمسة", "ستة", "", "2", "", "", "1", "الإظهار والإدغام والإقلاب والإخفاء."],
  ["l1-c2-04", TYPE_NAMES.truefalse, "يكون الإقلاب عند حرف الباء.", "", "", "", "", "", "صح", "", "", "1", ""],
  ["l1-c2-02", TYPE_NAMES.blank, "حروف الإظهار ستة، وتخرج من ....", "", "", "", "", "", "الحلق / حروف الحلق", "", "", "2", ""],
  ["l1-c2-02", TYPE_NAMES.multi, "اختر حروف الإظهار الحلقي:", "الهمزة", "الهاء", "الباء", "العين", "الميم", "1،2،4", "", "", "2", ""],
  ["l1-c1-02", TYPE_NAMES.single, "ما حكم لام لفظ الجلالة في الآية المعروضة؟", "التفخيم", "الترقيق", "", "", "", "2", "1", "2", "3", "سُبقت بكسر فتُرقق."],
];

export function buildTemplate(Excel: ExcelJS, lessons: LessonRef[], generatedAt = new Date()): ExcelJSType.Workbook {
  const wb = new Excel.Workbook();
  wb.creator = "حق تلاوته";
  wb.created = generatedAt;
  const ambiguous = ambiguousCodes(lessons);

  // ---------------------------------------------------------------- questions
  const qs = wb.addWorksheet(QUESTIONS_SHEET, { views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }], properties: { defaultRowHeight: 20 } });
  qs.columns = COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width, style: { numFmt: "@", alignment: { vertical: "top", wrapText: true, readingOrder: "rtl" } } }));
  const head = qs.getRow(1);
  head.height = 28;
  head.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: IVORY } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    cell.alignment = { vertical: "middle", horizontal: "center", readingOrder: "rtl" };
  });
  const range = (key: string) => `${col(key)}2:${col(key)}${TEMPLATE_ROWS + 1}`;
  const lessonList = `${LESSONS_SHEET}!$F$2:$F$${Math.max(lessons.length + 1, 2)}`;
  // range validations exist at runtime but are missing from ExcelJS's type definitions
  const dv = (qs as unknown as { dataValidations: { add: (range: string, v: ExcelJSType.DataValidation) => void } }).dataValidations;
  dv.add(range("lesson"), {
    type: "list", allowBlank: true, formulae: [lessonList], showErrorMessage: true, errorStyle: "warning",
    errorTitle: "الدرس", error: "اختر الدرس من القائمة (انظر ورقة Lessons_Reference).",
  });
  dv.add(range("type"), {
    type: "list", allowBlank: true, formulae: [`"${Object.values(TYPE_NAMES).join(",")}"`], showErrorMessage: true,
    errorTitle: "نوع السؤال", error: "اختر نوع السؤال من القائمة.",
  });
  const whole = (key: string, min: number, max: number, title: string) => dv.add(range(key), {
    type: "whole", operator: "between", allowBlank: true, formulae: [min, max], showErrorMessage: true, errorTitle: title, error: `${title}: رقم من ${min} إلى ${max}.`,
  });
  whole("surah", 1, 114, "رقم السورة");
  whole("ayah", 1, 286, "رقم الآية");
  whole("difficulty", 1, 5, "الصعوبة");
  const tip = (key: string, text: string) => { qs.getCell(`${col(key)}1`).note = { texts: [{ text }] } as ExcelJSType.Comment; };
  tip("lesson", "اختر الدرس من القائمة المنسدلة، أو اكتب رمزه من ورقة Lessons_Reference.");
  tip("text", "في «أكمل الفراغ» ضع .... مكان الكلمة الناقصة.");
  tip("answer", "اختيار من متعدد: رقم الخيار (مثل 2) · صح أو خطأ: صح/خطأ · أكمل الفراغ: الإجابة، والبدائل مفصولة بـ / · اختيار متعدد: أرقام الخيارات مثل 1،3");

  // ---------------------------------------------------------------- lessons reference (live)
  const ls = wb.addWorksheet(LESSONS_SHEET, { views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }] });
  ls.columns = [
    { header: "رمز الدرس", key: "code", width: 18 },
    { header: "اسم الدرس", key: "title", width: 42 },
    { header: "الباب", key: "chapter", width: 42 },
    { header: "المستوى", key: "level", width: 18 },
    { header: "الحالة", key: "status", width: 12 },
    { header: "القيمة في القائمة", key: "choice", width: 48 },
  ];
  for (const l of lessons) {
    ls.addRow({
      code: ambiguous.has(l.code) ? `${l.chapterCode}/${l.code}` : l.code, title: l.title, chapter: l.chapterTitle, level: l.levelTitle,
      status: l.status === "published" ? "منشور" : l.status === "archived" ? "مؤرشف" : "قيد الإعداد", choice: lessonChoice(l, ambiguous.has(l.code)),
    });
  }
  ls.getRow(1).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: IVORY } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GOLD } };
  });
  ls.autoFilter = { from: "A1", to: `F${lessons.length + 1}` };
  void ls.protect("", { selectLockedCells: true, selectUnlockedCells: true, autoFilter: true, sort: true });

  // ---------------------------------------------------------------- instructions
  const ins = wb.addWorksheet(INSTRUCTIONS_SHEET, { views: [{ rightToLeft: true }] });
  ins.columns = COLUMNS.map((c) => ({ width: c.width }));
  const lines = [
    "طريقة إضافة الأسئلة",
    "١. اكتب سؤالًا واحدًا في كل صف من ورقة «الأسئلة» (ابتداءً من الصف الثاني). لا تغيّر عناوين الأعمدة.",
    "٢. الدرس: اختره من القائمة المنسدلة، أو انسخ رمزه من ورقة Lessons_Reference (مثل l1-c2-03).",
    "٣. نوع السؤال: اختيار من متعدد · صح أو خطأ · أكمل الفراغ · اختيار متعدد.",
    "٤. الخيارات: لأسئلة الاختيار فقط، خياران على الأقل وحتى خمسة، دون ترك عمود فارغ بينها.",
    "٥. الإجابة الصحيحة: رقم الخيار (2) · «صح» أو «خطأ» · نص الإجابة مع البدائل مفصولة بـ / · أرقام الخيارات الصحيحة مفصولة بفاصلة (1،3).",
    "٦. أكمل الفراغ: ضع .... (أربع نقاط) مكان الكلمة الناقصة. لعدة فراغات افصل إجابة كل فراغ بـ ؛",
    "٧. اختيار متعدد: يحصل الطالب على درجة جزئية، وتنقص كل إجابة خاطئة من درجته، ولا تقل الدرجة عن صفر.",
    "٨. رقم السورة ورقم الآية (اختياريان): تُعرض الآية للطالب من النص القرآني الموثق — لا تكتب نص الآية.",
    "٩. الصعوبة (اختيارية): من 1 (سهل جدًا) إلى 5 (صعب جدًا)، والافتراضي 2. الشرح (اختياري): يظهر للطالب بعد التصحيح.",
    "١٠. احفظ الملف ثم ارفعه في صفحة «استيراد الأسئلة». ستظهر معاينة بالأخطاء قبل الحفظ، ويُستورد الصحيح فقط. رفع الملف نفسه مرة أخرى لا يكرر الأسئلة.",
    `أُنشئ هذا الملف في ${generatedAt.toISOString().slice(0, 10)} ويحتوي على ${lessons.length} درسًا من قاعدة البيانات.`,
    "",
    "أمثلة (للتوضيح فقط — اكتب أسئلتك في ورقة «الأسئلة»):",
  ];
  lines.forEach((t, i) => {
    const row = ins.getRow(i + 1);
    row.getCell(1).value = t;
    ins.mergeCells(i + 1, 1, i + 1, COLUMNS.length);
    row.getCell(1).alignment = { wrapText: true, vertical: "middle", readingOrder: "rtl" };
    if (i === 0) { row.getCell(1).font = { bold: true, size: 14, color: { argb: GREEN } }; row.height = 26; }
  });
  const exHead = ins.getRow(lines.length + 1);
  COLUMNS.forEach((c, i) => {
    const cell = exHead.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: IVORY } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
  });
  EXAMPLES.forEach((ex, r) => ex.forEach((v, i) => { ins.getRow(lines.length + 2 + r).getCell(i + 1).value = v; }));

  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 0, visibility: "visible" }];
  return wb;
}

// ---------------------------------------------------------------------------
// Reading uploads
// ---------------------------------------------------------------------------
export type ReadResult = { rows: RawRow[]; error: string | null };

function cellText(cell: ExcelJSType.Cell): string {
  const v = cell.value as unknown;
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && v !== null && "result" in v) return String((v as { result: unknown }).result ?? "");
  return (cell.text ?? String(v)).trim();
}

export async function readXlsx(Excel: ExcelJS, data: ArrayBuffer): Promise<ReadResult> {
  const wb = new Excel.Workbook();
  try { await wb.xlsx.load(data); } catch { return { rows: [], error: "تعذر قراءة الملف. تأكد أنه ملف Excel بصيغة ‎.xlsx." }; }
  const sheets = [wb.getWorksheet(QUESTIONS_SHEET), ...wb.worksheets].filter((s): s is ExcelJSType.Worksheet => Boolean(s) && s!.name !== LESSONS_SHEET && s!.name !== INSTRUCTIONS_SHEET);
  for (const ws of sheets) {
    for (let h = 1; h <= 5; h++) {
      const headers: string[] = [];
      ws.getRow(h).eachCell({ includeEmpty: true }, (cell, n) => { headers[n - 1] = cellText(cell); });
      const map = mapHeaders(headers);
      if (!map) continue;
      const rows: RawRow[] = [];
      for (let r = h + 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const cells: RawRow["cells"] = {};
        for (const [key, idx] of Object.entries(map)) cells[key as keyof RawRow["cells"]] = cellText(row.getCell((idx as number) + 1));
        rows.push({ row: r, cells });
      }
      return { rows, error: null };
    }
  }
  return { rows: [], error: `لم نجد ورقة «${QUESTIONS_SHEET}» بعناوين الأعمدة الصحيحة. استخدم القالب الذي تنزّله من المنصة.` };
}

/** Minimal RFC 4180 CSV reader (UTF-8, with or without BOM; comma or semicolon). */
export function readCsv(text: string): ReadResult {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const delim = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const records: string[][] = [];
  let field = "", rec: string[] = [], quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { rec.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      rec.push(field); records.push(rec); rec = []; field = "";
    } else field += ch;
  }
  if (field || rec.length) { rec.push(field); records.push(rec); }
  const map = mapHeaders(records[0] ?? []);
  if (!map) return { rows: [], error: "عناوين أعمدة ملف CSV غير صحيحة. استخدم عناوين القالب نفسها." };
  return {
    rows: records.slice(1).map((r, i) => ({
      row: i + 2,
      cells: Object.fromEntries(Object.entries(map).map(([k, idx]) => [k, (r[idx as number] ?? "").trim()])) as RawRow["cells"],
    })),
    error: null,
  };
}
