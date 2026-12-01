import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { buildTemplate, EXAMPLES, readCsv, readXlsx, TEMPLATE_ROWS } from "../../src/lib/questions/excel";
import { COLUMNS, LESSONS_SHEET, QUESTIONS_SHEET, parseRows, type LessonRef } from "../../src/lib/questions/import-rows";

const LESSONS: LessonRef[] = [
  { id: "L1", code: "l1-c2-01", title: "أحكام النون الساكنة والتنوين", chapterCode: "l1-c2", chapterTitle: "الباب الثاني: أحكام النون", levelTitle: "المستوى الأول", status: "published" },
  { id: "L2", code: "l1-c2-02", title: "الإظهار الحلقي", chapterCode: "l1-c2", chapterTitle: "الباب الثاني: أحكام النون", levelTitle: "المستوى الأول", status: "draft" },
  { id: "D1", code: "dup", title: "أ", chapterCode: "c1", chapterTitle: "ب1", levelTitle: "م", status: "draft" },
  { id: "D2", code: "dup", title: "ب", chapterCode: "c2", chapterTitle: "ب2", levelTitle: "م", status: "draft" },
];

async function templateBuffer() {
  return (await buildTemplate(ExcelJS, LESSONS, new Date("2026-11-28T00:00:00Z")).xlsx.writeBuffer()) as ArrayBuffer;
}

test("template: three RTL sheets in the right order with Arabic headings", async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await templateBuffer());
  assert.deepEqual(wb.worksheets.map((s) => s.name), [QUESTIONS_SHEET, LESSONS_SHEET, "تعليمات"]);
  for (const s of wb.worksheets) assert.equal(s.views[0]?.rightToLeft, true, `${s.name} is right-to-left`);
  const qs = wb.getWorksheet(QUESTIONS_SHEET)!;
  assert.deepEqual(COLUMNS.map((_, i) => qs.getRow(1).getCell(i + 1).text), COLUMNS.map((c) => c.header));
});

test("template: Lessons_Reference lists every lesson from the data, disambiguating duplicate codes", async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await templateBuffer());
  const ls = wb.getWorksheet(LESSONS_SHEET)!;
  const rows = Array.from({ length: LESSONS.length }, (_, i) => ls.getRow(i + 2));
  assert.equal(ls.rowCount, LESSONS.length + 1);
  assert.deepEqual(rows.map((r) => r.getCell(1).text), ["l1-c2-01", "l1-c2-02", "c1/dup", "c2/dup"]);
  assert.equal(rows[1]!.getCell(2).text, "الإظهار الحلقي");
  assert.equal(rows[0]!.getCell(5).text, "منشور");
  assert.equal(rows[1]!.getCell(6).text, "l1-c2-02 — الإظهار الحلقي");
  assert.equal(rows[2]!.getCell(6).text, "c1/dup — أ");
});

test("template XML: dropdowns reference Lessons_Reference and the type list; answers are text-formatted", async () => {
  const zip = await JSZip.loadAsync(await templateBuffer());
  const sheet1 = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
  const workbook = await zip.file("xl/workbook.xml")!.async("string");
  assert.ok(workbook.includes(`name="${LESSONS_SHEET}"`) && workbook.includes(`name="${QUESTIONS_SHEET}"`));
  assert.ok(sheet1.includes('rightToLeft="1"'), "RTL view");
  assert.match(sheet1, new RegExp(`<dataValidation[^>]*type="list"[^>]*sqref="A2:A${TEMPLATE_ROWS + 1}"[\\s\\S]*?<formula1>Lessons_Reference!\\$F\\$2:\\$F\\$${LESSONS.length + 1}</formula1>`));
  assert.match(sheet1, /<formula1>&quot;اختيار من متعدد,صح أو خطأ,أكمل الفراغ,اختيار متعدد&quot;<\/formula1>/);   // quotes are XML-escaped
  assert.match(sheet1, /type="whole"[^>]*sqref="J2:J1001"[\s\S]*?<formula1>1<\/formula1><formula2>114<\/formula2>/);
  const styles = await zip.file("xl/styles.xml")!.async("string");
  // built-in format 49 = "@" (text), so answers like 1/3 are not turned into dates; RTL reading order
  assert.match(styles, /<xf numFmtId="49"[^>]*applyNumberFormat="1"[^>]*><alignment[^>]*readingOrder="2"/);
  assert.match(sheet1, /<col min="9" max="9"[^>]*style="1"/, "answer column uses the text style");
});

test("filled template → read → parse: valid rows, row-numbered errors, duplicates", async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await templateBuffer());
  const qs = wb.getWorksheet(QUESTIONS_SHEET)!;
  const put = (r: number, values: string[]) => values.forEach((v, i) => { qs.getRow(r).getCell(i + 1).value = v; });
  put(2, ["l1-c2-01 — أحكام النون الساكنة والتنوين", "اختيار من متعدد", "كم عدد أحكام النون الساكنة والتنوين؟", "ثلاثة", "أربعة", "خمسة", "", "", "2", "", "", "1", "شرح"]);
  put(3, ["l1-c2-02", "اختيار متعدد", "اختر حروف الإظهار:", "الهمزة", "الهاء", "الباء", "العين", "", "1،2،4"]);
  put(5, ["l1-c2-02", "أكمل الفراغ", "تخرج من ....", "", "", "", "", "", "الحلق / حروف الحلق", "1", "8"]);
  put(6, ["غير موجود", "مقالي", "سؤال"]);
  put(7, ["l1-c2-02", "اختيار متعدد", "اختر حروف الإظهار:", "الهمزة", "الهاء", "الباء", "العين", "", "1,2,4"]);
  qs.getRow(8).getCell(1).value = 7;   // a number typed into the lesson column
  const buf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;

  const read = await readXlsx(ExcelJS, buf);
  assert.equal(read.error, null);
  const parsed = parseRows(read.rows, LESSONS, { ayat: (s) => (s === 1 ? 7 : null) });
  const byRow = new Map(parsed.map((p) => [p.row, p]));
  assert.deepEqual([...byRow.keys()], [2, 3, 5, 6, 7, 8], "empty row 4 skipped; real Excel row numbers kept");
  assert.deepEqual(byRow.get(2)!.errors, []);
  assert.equal(byRow.get(2)!.question!.explanation, "شرح");
  assert.deepEqual(byRow.get(3)!.question!.correct, [0, 1, 3]);
  assert.ok(byRow.get(5)!.errors.some((e) => e.includes("1 و7")), "ayah checked against the surah length");
  assert.ok(byRow.get(6)!.errors.length >= 2);
  assert.ok(byRow.get(7)!.errors.some((e) => e.includes("الصف 3")), "duplicate of row 3 detected");
  assert.ok(byRow.get(8)!.errors.length > 0);
});

test("examples in the instructions sheet are themselves valid", () => {
  const lessons: LessonRef[] = ["l1-c2-01", "l1-c2-04", "l1-c2-02", "l1-c1-02"].map((code, i) => ({ id: `E${i}`, code, title: code, chapterCode: "c", chapterTitle: "", levelTitle: "", status: "draft" }));
  const rows = EXAMPLES.map((ex, i) => ({ row: i + 2, cells: Object.fromEntries(COLUMNS.map((c, j) => [c.key, ex[j] ?? ""])) }));
  for (const p of parseRows(rows, lessons, { ayat: () => 7 })) assert.deepEqual(p.errors, [], `example row ${p.row}`);
});

test("CSV upload: UTF-8 with BOM, quoted commas, Arabic headings in any order", () => {
  const csv = "﻿نوع السؤال,الدرس,نص السؤال,الإجابة الصحيحة,الخيار 1,الخيار 2\r\n"
    + "صح أو خطأ,l1-c2-01,\"الإقلاب، عند الباء\",صح,,\r\n"
    + "اختيار من متعدد,l1-c2-02,س,1,\"أ \"\"مقتبس\"\"\",ب\r\n";
  const r = readCsv(csv);
  assert.equal(r.error, null);
  assert.equal(r.rows[0]!.cells.text, "الإقلاب، عند الباء");
  assert.equal(r.rows[1]!.cells.choice1, 'أ "مقتبس"');
  const parsed = parseRows(r.rows, LESSONS);
  assert.deepEqual(parsed.map((p) => p.errors), [[], []]);
  assert.match(readCsv("a,b\n1,2").error!, /عناوين/);
});
