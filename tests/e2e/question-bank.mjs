/**
 * E2E: the simplified question bank — visual form for the 4 simple types,
 * Excel template download (Lessons_Reference + dropdowns), upload → preview →
 * partial import → duplicate protection → recovery, exam builder showing only
 * current versions, and automatic grading of imported questions.
 * Runs via `npm run test:e2e` against the PGlite stand-in (never the live DB).
 */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { waitForSite } from "./warmup.mjs";
import { sql } from "./sql.mjs";
import { sessionFor, TEST_USERS } from "./session.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:8799";
await waitForSite(BASE, ["/", "/admin/", "/admin/questions/", "/admin/questions/edit/", "/admin/questions/import/"]);
const IZHAR = (await sql("select md5('haqq:lesson:minhaj-al-darisin-ed2-2026:l1-c2-02')::uuid as id"))[0].id;
const browser = await chromium.launch();
const errors = [];

async function pageAs(user, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, locale: "ar", acceptDownloads: true });
  if (user) await ctx.addInitScript((s) => { if (!localStorage.getItem("haqq-auth")) localStorage.setItem("haqq-auth", s); }, JSON.stringify(sessionFor(user)));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`));
  return page;
}
let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`✔ ${name}`); } catch (e) { failed++; console.log(`✖ ${name}\n   ${process.env.DEBUG ? e.stack : e.message.split("\n")[0]}`); }
}
const go = (page, path) => page.goto(BASE + path, { waitUntil: "domcontentloaded" });   // each step then waits for its own elements
const latestVersion = async (stem) => (await sql(`select v.status::text as status, v.version_no, v.scientifically_verified as verified, v.prompt, k.key, k.explanation, q.lesson_id, q.difficulty
  from public.question_versions v join public.questions q on q.id = v.question_id left join public.question_keys k on k.question_version_id = v.id
  where v.prompt::text like $1 order by v.created_at desc limit 1`, [`%${stem}%`]))[0];

const admin = await pageAs(TEST_USERS.super);

async function openForm() {
  await go(admin, "/admin/questions/edit/");
  await admin.locator(`[data-lesson-select] option[value="${IZHAR}"]`).waitFor({ state: "attached" });
  await admin.selectOption("[data-lesson-select]", IZHAR);
}
async function saveAndExpectPublished() {
  await admin.locator("[data-save-question]").click();
  await admin.locator("[data-save-msg]").filter({ hasText: "تم حفظ السؤال ونشره" }).waitFor();
}

// ------------------------------------------------------------------ manual creation
await check("form is Arabic RTL and shows no JSON", async () => {
  await openForm();
  assert.equal(await admin.getAttribute("html", "dir"), "rtl");
  assert.equal(await admin.locator("textarea[dir=ltr], [data-prompt-json], [data-key-json]").count(), 0, "no JSON editors");
  for (const t of ["اختيار من متعدد", "صح أو خطأ", "أكمل الفراغ", "اختيار متعدد"]) assert.ok(await admin.locator("[data-type]").filter({ hasText: t }).count());
});

await check("validation: missing answers are explained in Arabic before saving", async () => {
  await admin.fill("[data-question-text]", "سؤال بلا إجابة صحيحة");
  await admin.locator("[data-save-question]").click();
  const t = await admin.locator("[data-form-errors]").innerText();
  assert.ok(t.includes("يوجد خيار فارغ") && t.includes("حدّد الإجابة الصحيحة"), t);
});

await check("multiple choice: choices, radio for the correct one, saved and published", async () => {
  await admin.locator('[data-type="single"]').click();
  await admin.fill("[data-question-text]", "كم عدد أحكام الميم الساكنة؟");
  await admin.fill('[aria-label="نص الخيار 1"]', "حكمان");
  await admin.fill('[aria-label="نص الخيار 2"]', "ثلاثة أحكام");
  await admin.fill('[aria-label="نص الخيار 3"]', "أربعة أحكام");
  await admin.locator('[aria-label="الخيار 2 صحيح"]').check();
  await admin.locator("[data-student-preview]").getByText("ثلاثة أحكام").waitFor();
  await saveAndExpectPublished();
  const v = await latestVersion("كم عدد أحكام الميم الساكنة؟");
  assert.equal(v.status, "published"); assert.equal(v.verified, true); assert.equal(v.lesson_id, IZHAR);
  assert.deepEqual(v.key, { p1: { correct: "b" } });
  assert.equal(await admin.inputValue("[data-question-text]"), "", "ready for the next question");
  assert.equal(await admin.inputValue("[data-lesson-select]"), IZHAR, "lesson kept for fast entry");
});

await check("add/remove choices; multiple select saves partial-credit key; explanation + verse", async () => {
  await admin.locator('[data-type="multi"]').click();
  await admin.fill("[data-question-text]", "اختر حروف الإظهار الحلقي:");
  await admin.locator("[data-add-choice]").click();
  await admin.locator("[data-add-choice]").click();
  for (const [i, t] of ["الهمزة", "الهاء", "الباء", "العين", "خيار زائد"].entries()) await admin.fill(`[aria-label="نص الخيار ${i + 1}"]`, t);
  await admin.locator('[aria-label="حذف الخيار 5"]').click();   // remove the extra choice
  await admin.locator('[aria-label="الخيار 1 صحيح"]').check();
  await admin.locator('[aria-label="الخيار 2 صحيح"]').check();
  await admin.locator('[aria-label="الخيار 4 صحيح"]').check();  // «الباء» (3) stays wrong — not every choice may be correct
  await admin.locator("[data-extras]").click();
  await admin.fill("[data-surah]", "1");
  await admin.fill("[data-ayah]", "٢");
  await admin.fill("[data-explanation]", "حروف الحلق ستة: ء هـ ع ح غ خ.");
  await admin.locator("[data-student-preview] [data-quran-ref]").waitFor();
  await saveAndExpectPublished();
  const v = await latestVersion("اختر حروف الإظهار الحلقي:");
  assert.deepEqual(v.key, { p1: { correct: ["a", "b", "d"], scoring: "partial" } });
  assert.deepEqual(v.prompt.parts[0].options.map((o) => o.text), ["الهمزة", "الهاء", "الباء", "العين"]);
  assert.deepEqual(v.prompt.quran_ref, { surah: 1, ayah: 2 });
  assert.equal(v.explanation, "حروف الحلق ستة: ء هـ ع ح غ خ.");
});

await check("true / false: one click marks the correct answer", async () => {
  await admin.locator('[data-type="truefalse"]').click();
  await admin.fill("[data-question-text]", "الإخفاء الشفوي يكون عند حرف الباء.");
  await admin.locator('[data-truth="true"]').click();
  await saveAndExpectPublished();
  assert.deepEqual((await latestVersion("الإخفاء الشفوي يكون عند حرف الباء.")).key, { p1: { correct: true } });
});

await check("fill in the blank: inline blank with additional accepted answers", async () => {
  await admin.locator('[data-type="blank"]').click();
  await admin.fill("[data-question-text]", "يُسمى إخفاء الميم عند الباء الإخفاء ....");
  await admin.fill('[aria-label="إجابة الفراغ 1"]', "الشفوي");
  await admin.locator("[data-add-alt]").click();
  await admin.fill('[aria-label="إجابة مقبولة أخرى 2"]', "الشفوى");
  await admin.locator("[data-student-preview] input").first().waitFor();
  await saveAndExpectPublished();
  const v = await latestVersion("الإخفاء {b1}");
  assert.equal(v.prompt.parts[0].type, "fill_blank");
  assert.deepEqual(v.key, { p1: { slots: { b1: ["الشفوي", "الشفوى"] }, scoring: "partial" } });
});

await check("saving the same question twice is refused with a clear message", async () => {
  await admin.locator('[data-type="truefalse"]').click();
  await admin.fill("[data-question-text]", "الإخفاء الشفوي يكون عند حرف الباء.");
  await admin.locator('[data-truth="true"]').click();
  await admin.locator("[data-save-question]").click();
  await admin.locator("[data-save-msg]").filter({ hasText: "موجود مسبقًا" }).waitFor();
});

let editedId = "";
await check("editing a published question creates a new version; the old one is archived", async () => {
  editedId = (await sql("select question_id from public.question_versions where prompt::text like '%كم عدد أحكام الميم الساكنة؟%'"))[0].question_id;
  await go(admin, `/admin/questions/edit/?id=${editedId}`);
  await admin.locator("[data-simple-form]").waitFor();
  assert.equal(await admin.inputValue('[aria-label="نص الخيار 2"]'), "ثلاثة أحكام", "form filled from the stored question");
  await admin.fill('[aria-label="نص الخيار 1"]', "حكمان فقط");
  await admin.locator("[data-save-question]").click();
  await admin.locator("[data-save-msg]").filter({ hasText: "نسخة ٢" }).waitFor();
  const rows = await sql("select version_no, status::text as status from public.question_versions where question_id = $1 order by version_no", [editedId]);
  assert.deepEqual(rows, [{ version_no: 1, status: "archived" }, { version_no: 2, status: "published" }]);
});

await check("question bank list: type, lesson, version; archive hides a question", async () => {
  await go(admin, "/admin/questions/");
  const row = admin.locator(`[data-question-row="${editedId}"]`);
  await row.waitFor();
  const t = await row.innerText();
  assert.ok(t.includes("اختيار من متعدد") && t.includes("النسخة ٢") && t.includes("الإظهار الحلقي"), t);
  const archivedId = (await sql("select question_id from public.question_versions where prompt::text like '%الإخفاء {b1}%'"))[0].question_id;
  await go(admin, `/admin/questions/edit/?id=${archivedId}`);
  await admin.locator("[data-archive]").click();
  await admin.locator("[data-archived]").waitFor();
  await go(admin, "/admin/questions/");
  await admin.locator(`[data-question-row="${editedId}"]`).waitFor();
  assert.equal(await admin.locator(`[data-question-row="${archivedId}"]`).count(), 0);
  await admin.locator("[data-show-archived]").check();
  await admin.locator(`[data-question-row="${archivedId}"]`).waitFor();
});

// ------------------------------------------------------------------ Excel template
let template = null;
await check("template download: 3 RTL sheets, live Lessons_Reference, dropdowns", async () => {
  await go(admin, "/admin/questions/import/");
  const [dl] = await Promise.all([admin.waitForEvent("download"), admin.locator("[data-download-template]").click()]);
  assert.match(dl.suggestedFilename(), /\.xlsx$/);
  const chunks = [];
  for await (const c of await dl.createReadStream()) chunks.push(c);
  template = Buffer.concat(chunks);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template);
  assert.deepEqual(wb.worksheets.map((s) => s.name), ["الأسئلة", "Lessons_Reference", "تعليمات"]);
  assert.ok(wb.worksheets.every((s) => s.views[0]?.rightToLeft));
  const lessons = (await sql("select count(*)::int as n from public.lessons"))[0].n;
  const ref = wb.getWorksheet("Lessons_Reference");
  assert.equal(ref.rowCount - 1, lessons, "every lesson from the database (drafts included)");
  const codes = Array.from({ length: lessons }, (_, i) => ref.getRow(i + 2).getCell(1).text);
  assert.ok(codes.includes("l1-c2-02") && codes.includes("zz-test-lesson"));
  const sheet1 = await (await JSZip.loadAsync(template)).file("xl/worksheets/sheet1.xml").async("string");
  assert.ok(sheet1.includes(`<formula1>Lessons_Reference!$F$2:$F$${lessons + 1}</formula1>`), "lesson dropdown bound to the reference sheet");
  assert.ok(sheet1.includes("&quot;اختيار من متعدد,صح أو خطأ,أكمل الفراغ,اختيار متعدد&quot;"), "type dropdown");
  await admin.locator("[data-import-msg]").filter({ hasText: "Lessons_Reference" }).waitFor();
});

async function filledFile(rows) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template);
  const qs = wb.getWorksheet("الأسئلة");
  rows.forEach((values, r) => values.forEach((v, i) => { qs.getRow(r + 2).getCell(i + 1).value = v; }));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const ROWS = [
  /* 2 */ ["l1-c2-02 — الإظهار الحلقي", "اختيار من متعدد", "كم عدد حروف الإظهار الحلقي؟", "أربعة", "خمسة", "ستة", "", "", "3", "", "", "1", "ء هـ ع ح غ خ"],
  /* 3 */ ["l1-c2-02", "صح أو خطأ", "الغين من حروف الإظهار الحلقي.", "", "", "", "", "", "صح"],
  /* 4 */ ["l1-c2-02", "أكمل الفراغ", "الإظهار لغةً هو ....", "", "", "", "", "", "البيان / الإيضاح"],
  /* 5 */ ["l1-c2-02", "اختيار متعدد", "اختر حروفًا ليست من حروف الحلق:", "الباء", "الميم", "الهمزة", "", "", "1،2"],
  /* 6 */ ["l1-c2-99", "صح أو خطأ", "درس غير موجود", "", "", "", "", "", "صح"],
  /* 7 */ ["l1-c2-02", "اختيار من متعدد", "إجابة خارج الخيارات", "أ", "ب", "", "", "", "5"],
  /* 8 */ ["l1-c2-02", "صح أو خطأ", "الإخفاء الشفوي يكون عند حرف الباء.", "", "", "", "", "", "صح"],   // already in the bank (made manually above)
  /* 9 */ ["l1-c2-02", "مقالي", "اشرح الإظهار", "", "", "", "", "", "—"],
];

await check("upload → preview: valid rows, row-numbered errors, existing duplicates", async () => {
  await admin.setInputFiles("[data-import-file]", { name: "أسئلة.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await filledFile(ROWS) });
  await admin.locator("[data-import-preview]").waitFor();
  const status = async (row) => admin.getAttribute(`[data-import-row="${row}"]`, "data-status");
  assert.deepEqual(await Promise.all([2, 3, 4, 5, 6, 7, 8, 9].map(status)), ["ready", "ready", "ready", "ready", "error", "error", "duplicate", "error"]);
  assert.ok((await admin.locator('[data-import-row="6"]').innerText()).includes("غير موجود"));
  assert.ok((await admin.locator('[data-import-row="7"]').innerText()).includes("خيار غير موجود"));
  assert.ok((await admin.locator('[data-import-row="9"]').innerText()).includes("غير معروف"));
  assert.ok((await admin.locator('[data-count="ready"]').innerText()).startsWith("٤"));
  assert.equal((await sql("select count(*)::int as n from public.questions where tags::text like '%import:%' and created_at > now() - interval '1 minute' and lesson_id = $1 and exists (select 1 from public.question_versions v where v.question_id = questions.id and v.prompt::text like '%حروف الإظهار الحلقي؟%')", [IZHAR]))[0].n, 0, "preview writes nothing");
});

await check("confirm imports only the valid rows, published like manual questions", async () => {
  await admin.locator("[data-confirm-import]").click();
  await admin.locator("[data-import-msg]").filter({ hasText: "تم استيراد ٤" }).waitFor();
  assert.equal(await admin.getAttribute('[data-import-row="2"]', "data-status"), "created");
  assert.equal(await admin.getAttribute('[data-import-row="6"]', "data-status"), "error");
  const v = await latestVersion("كم عدد حروف الإظهار الحلقي؟");
  assert.equal(v.status, "published"); assert.equal(v.explanation, "ء هـ ع ح غ خ"); assert.equal(v.difficulty, 1);
  assert.deepEqual(v.key, { p1: { correct: "c" } });
  assert.deepEqual((await latestVersion("ليست من حروف الحلق")).key, { p1: { correct: ["a", "b"], scoring: "partial" } });
  assert.deepEqual((await latestVersion("الإظهار لغةً هو {b1}")).key, { p1: { slots: { b1: ["البيان", "الإيضاح"] }, scoring: "partial" } });
});

await check("uploading the same file again creates nothing (all duplicates)", async () => {
  const before = (await sql("select count(*)::int as n from public.questions"))[0].n;
  await go(admin, "/admin/questions/import/");
  await admin.setInputFiles("[data-import-file]", { name: "أسئلة.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await filledFile(ROWS) });
  await admin.locator("[data-import-preview]").waitFor();
  assert.ok((await admin.locator('[data-count="ready"]').innerText()).startsWith("٠"));
  assert.ok((await admin.locator('[data-count="duplicate"]').innerText()).startsWith("٥"));
  assert.ok(await admin.locator("[data-confirm-import]").isDisabled());
  assert.equal((await sql("select count(*)::int as n from public.questions"))[0].n, before);
});

await check("recovery: fix one bad row and re-upload — only that row is imported", async () => {
  const fixed = ROWS.map((r) => [...r]);
  fixed[4][0] = "l1-c2-02";   // row 6: valid lesson now
  const before = (await sql("select count(*)::int as n from public.questions"))[0].n;
  await go(admin, "/admin/questions/import/");
  await admin.setInputFiles("[data-import-file]", { name: "أسئلة-مصححة.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await filledFile(fixed) });
  await admin.locator("[data-import-preview]").waitFor();
  assert.equal(await admin.getAttribute('[data-import-row="6"]', "data-status"), "ready");
  await admin.locator("[data-confirm-import]").click();
  await admin.locator("[data-import-msg]").filter({ hasText: "تم استيراد ١" }).waitFor();
  assert.equal((await sql("select count(*)::int as n from public.questions"))[0].n, before + 1);
});

await check("CSV upload works too", async () => {
  await go(admin, "/admin/questions/import/");
  const csv = "﻿الدرس,نوع السؤال,نص السؤال,الإجابة الصحيحة\r\nl1-c2-02,صح أو خطأ,\"الخاء من حروف الإظهار، الحلقي.\",صح\r\n";
  await admin.setInputFiles("[data-import-file]", { name: "أسئلة.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
  await admin.locator('[data-import-row="2"][data-status="ready"]').waitFor();
});

// ------------------------------------------------------------------ exam builder + grading
let examId = "";
await check("exam builder lists only current versions of active questions", async () => {
  await go(admin, "/admin/exams/edit/");
  await admin.fill("#f-title", "اختبار من بنك الأسئلة المبسط");
  await admin.locator("[data-save-exam]").click();
  await admin.waitForURL(/exams\/edit\/\?id=/);
  examId = new URL(admin.url()).searchParams.get("id");
  const picker = admin.locator('[aria-label="إضافة سؤال منشور"]');
  await picker.locator("option").nth(1).waitFor({ state: "attached" });
  const options = await picker.locator("option").allInnerTexts();
  const v1 = (await sql("select id from public.question_versions where question_id = $1 and version_no = 1", [editedId]))[0].id;
  const v2 = (await sql("select id from public.question_versions where question_id = $1 and version_no = 2", [editedId]))[0].id;
  assert.equal(await picker.locator(`option[value="${v1}"]`).count(), 0, "obsolete version hidden");
  assert.equal(await picker.locator(`option[value="${v2}"]`).count(), 1, "current version offered");
  assert.ok(!options.some((o) => o.includes("يُسمى إخفاء الميم")), "archived question hidden");
  for (const stem of ["كم عدد حروف الإظهار الحلقي؟", "ليست من حروف الحلق"]) {
    const id = (await sql("select q.current_version_id as id from public.questions q join public.question_versions v on v.id = q.current_version_id where v.prompt::text like $1", [`%${stem}%`]))[0].id;
    await picker.selectOption(id);
    await admin.locator("[data-add-question]").click();
    await admin.locator("[data-exam-paper] li").filter({ hasText: stem.slice(0, 10) }).waitFor();
  }
  await admin.locator("[data-publish-exam]").click();
  await admin.locator('[data-exam-status="published"]').waitFor();
});

await check("a guest takes the exam: imported questions are graded, multi-select gets partial credit", async () => {
  const guest = await pageAs(null, { width: 390, height: 844 });
  await go(guest, `/exams/${examId}/`);
  await guest.locator("[data-start]").click();
  await guest.waitForURL(/\/attempts\//);
  const q = (stem) => guest.locator("li[data-question]").filter({ hasText: stem });
  await q("كم عدد حروف الإظهار الحلقي؟").getByLabel("ستة").check();
  await q("ليست من حروف الحلق").getByLabel("الباء").check();      // right
  await q("ليست من حروف الحلق").getByLabel("الهمزة").check();     // wrong → (1 − 1) / 2 = 0
  await guest.getByRole("button", { name: "تسليم الاختبار" }).click();
  await guest.getByRole("button", { name: "تأكيد التسليم" }).click();
  await guest.locator("[data-result=graded]").waitFor({ timeout: 15_000 });
  const score = await guest.locator("[data-score]").innerText();
  assert.ok(score.includes("١") && score.includes("٢"), score);   // 1 of 2
  assert.ok((await guest.locator("[data-explanation]").first().innerText()).includes("ء هـ ع ح غ خ"), "explanation shown after submission");
  await guest.context().close();
});

await check("no uncaught page errors", async () => assert.deepEqual(errors, []));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
