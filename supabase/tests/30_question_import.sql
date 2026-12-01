-- =============================================================================
-- Tests for migration 0007 (runs after 10_* and 20_*, reusing their helpers and
-- fixture accounts): simple question saving, Excel import (dry run, partial
-- import, duplicate protection), versioning and automatic grading of every
-- simple type through real guest attempts.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
\set S  '00000000-0000-0000-0000-0000000000a1'
\set E  '00000000-0000-0000-0000-0000000000a4'
\set U  '00000000-0000-0000-0000-0000000000b1'
\set TF '{"stem":"يكون الإقلاب عند حرف الباء.","parts":[{"id":"p1","type":"true_false","marks":1}]}'
\set TFK '{"p1":{"correct":true}}'
\set SC '{"stem":"كم عدد أحكام النون الساكنة والتنوين؟","parts":[{"id":"p1","type":"single_choice","marks":1,"options":[{"id":"a","text":"ثلاثة"},{"id":"b","text":"أربعة"},{"id":"c","text":"خمسة"}]}]}'
\set SCK '{"p1":{"correct":"b"}}'
\set FB '{"stem":"أكمل الفراغ:","parts":[{"id":"p1","type":"fill_blank","marks":1,"text":"حروف الإظهار تخرج من {b1}"}]}'
\set FBK '{"p1":{"slots":{"b1":["الحلق","حروف الحلق"]},"scoring":"partial"}}'
\set ST '{"stem":"ما اسم الحكم إذا جاء بعد النون الساكنة حرف حلقي؟","parts":[{"id":"p1","type":"short_text","marks":1}]}'
\set STK '{"p1":{"accepted":["الإظهار","الإظهار الحلقي"]}}'
\set MC '{"stem":"اختر حروف الإظهار الحلقي:","parts":[{"id":"p1","type":"multiple_choice","marks":1,"options":[{"id":"a","text":"الهمزة"},{"id":"b","text":"الهاء"},{"id":"c","text":"الباء"},{"id":"d","text":"الميم"}]}]}'
\set MCK '{"p1":{"correct":["a","b"],"scoring":"partial"}}'

create function tests.guest_score(p_exam uuid, p_answers jsonb) returns numeric language plpgsql as $$
declare s jsonb; r jsonb;
begin
  s := public.start_attempt(p_exam);
  perform public.submit_attempt((s ->> 'attempt_id')::uuid, p_answers, s ->> 'guest_token');
  r := public.get_attempt_result((s ->> 'attempt_id')::uuid, s ->> 'guest_token');
  return (r ->> 'total_score')::numeric;
end $$;
grant execute on function tests.guest_score(uuid, jsonb) to anon;

select md5('haqq:lesson:minhaj-al-darisin-ed2-2026:l1-c2-02')::uuid as izhar,
       md5('haqq:lesson:minhaj-al-darisin-ed2-2026:l1-c2-04')::uuid as iqlab \gset

-- ---------------------------------------------------------------- permissions
select tests.guest('192.0.2.30'); set role anon;
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'iqlab', :'TF', :'TFK'), 'guests cannot save questions', 'not allowed');
select tests.throws(format('select public.import_questions(%L)', '[]'), 'guests cannot import questions', 'not allowed');
reset role;
select tests.login(:'U'); set role authenticated;
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'iqlab', :'TF', :'TFK'), 'learners cannot save questions', 'not allowed');
reset role;

-- ---------------------------------------------------------------- editor: drafts only
select tests.login(:'E'); set role authenticated;
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L, null, true)', :'iqlab', :'TF', :'TFK'),
                    'editors cannot publish directly', 'super admin');
select public.save_simple_question(null, :'iqlab', 3, :'TF', :'TFK', 'الباء وحدها حرف الإقلاب.') as ed1 \gset
reset role;
select (:'ed1')::jsonb ->> 'question_id' as ed_q, (:'ed1')::jsonb ->> 'version_id' as ed_v \gset
select tests.ok((select status = 'draft' and not scientifically_verified from public.question_versions where id = :'ed_v'), 'an editor''s question is saved as a draft');
select tests.ok((select lesson_id = :'iqlab' and chapter_id = md5('haqq:chapter:minhaj-al-darisin-ed2-2026:l1-c2')::uuid
                 and level_id = md5('haqq:level:minhaj-al-darisin-ed2-2026:l1')::uuid and difficulty = 3
                 and exists (select 1 from unnest(tags) t where t like 'import:%') from public.questions where id = :'ed_q'),
                'lesson, chapter, level, difficulty and fingerprint are filled automatically');
select tests.eq((select explanation from public.question_keys where question_version_id = :'ed_v'), 'الباء وحدها حرف الإقلاب.', 'the optional explanation is stored with the key');

-- ---------------------------------------------------------------- server-side validation
select tests.login(:'S'); set role authenticated;
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'izhar', :'SC', '{"p1":{"correct":"z"}}'), 'a key pointing at a missing choice is rejected', 'does not exist');
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'izhar', :'MC', '{"p1":{"correct":[]}}'), 'multi-select needs a correct choice', 'at least one');
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'izhar', '{"stem":"أكمل الفراغ:","parts":[{"id":"p1","type":"fill_blank","marks":1,"text":"بلا فراغ"}]}', '{"p1":{"slots":{}}}'), 'a fill-in sentence needs a blank', 'no blank');
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'izhar', '{"stem":"اشرح","parts":[{"id":"p1","type":"long_text","marks":2}]}', '{"p1":{}}'), 'essay questions are not part of the simple workflow', 'not supported');
select tests.throws(format('select public.save_simple_question(null, %L, 9, %L, %L)', :'izhar', :'TF', :'TFK'), 'difficulty is limited to 1–5', 'difficulty');
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', md5('nope')::uuid, :'TF', :'TFK'), 'an unknown lesson is rejected', 'lesson not found');

-- ---------------------------------------------------------------- super admin: create + publish each type
select public.save_simple_question(null, :'izhar', 2, :'SC', :'SCK', null, true) ->> 'version_id' as v_sc \gset
select public.save_simple_question(null, :'izhar', 2, :'TF', :'TFK', null, true) ->> 'version_id' as v_tf \gset
select public.save_simple_question(null, :'izhar', 2, :'FB', :'FBK', 'الحلق مخرج حروف الإظهار.', true) ->> 'version_id' as v_fb \gset
select public.save_simple_question(null, :'izhar', 2, :'ST', :'STK', null, true) ->> 'version_id' as v_st \gset
select public.save_simple_question(null, :'izhar', 2, :'MC', :'MCK', null, true) ->> 'version_id' as v_mc \gset
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'izhar', :'SC', :'SCK'), 'saving the same question twice is refused', 'duplicate');
reset role;
select tests.eq((select count(*)::int from public.question_versions where id in (:'v_sc', :'v_tf', :'v_fb', :'v_st', :'v_mc') and status = 'published' and scientifically_verified), 5,
                'the super admin publishes every simple type in one step');
select tests.eq((select count(*)::int from public.questions q join public.question_versions v on v.id = q.current_version_id where v.id in (:'v_sc', :'v_tf', :'v_fb', :'v_st', :'v_mc')), 5,
                'published versions become the current version');

-- ---------------------------------------------------------------- exams + grading of every type
select tests.login(:'S'); set role authenticated;
insert into public.exams (title, kind, created_by) values ('اختبار الأنواع البسيطة', 'practice', :'S') returning id as ex_all \gset
insert into public.exam_questions (exam_id, question_version_id, sort_order)
values (:'ex_all', :'v_sc', 1), (:'ex_all', :'v_tf', 2), (:'ex_all', :'v_fb', 3), (:'ex_all', :'v_st', 4), (:'ex_all', :'v_mc', 5);
select public.publish_exam(:'ex_all');
insert into public.exams (title, kind, created_by) values ('اختيار متعدد', 'practice', :'S') returning id as ex_mc \gset
insert into public.exam_questions (exam_id, question_version_id) values (:'ex_mc', :'v_mc');
select public.publish_exam(:'ex_mc');
reset role;
select id as eq_sc from public.exam_questions where exam_id = :'ex_all' and question_version_id = :'v_sc' \gset
select id as eq_tf from public.exam_questions where exam_id = :'ex_all' and question_version_id = :'v_tf' \gset
select id as eq_fb from public.exam_questions where exam_id = :'ex_all' and question_version_id = :'v_fb' \gset
select id as eq_st from public.exam_questions where exam_id = :'ex_all' and question_version_id = :'v_st' \gset
select id as eq_mc from public.exam_questions where exam_id = :'ex_all' and question_version_id = :'v_mc' \gset
select id as eq_m from public.exam_questions where exam_id = :'ex_mc' \gset

select tests.guest('192.0.2.30'); set role anon;
select tests.eq(tests.guest_score(:'ex_all', jsonb_build_object(
  :'eq_sc', '{"parts":{"p1":{"choice":"b"}}}'::jsonb,
  :'eq_tf', '{"parts":{"p1":{"value":true}}}'::jsonb,
  :'eq_fb', '{"parts":{"p1":{"slots":{"b1":"الحَلْق"}}}}'::jsonb,
  :'eq_st', '{"parts":{"p1":{"text":"الاظهار الحلقي"}}}'::jsonb,
  :'eq_mc', '{"parts":{"p1":{"choices":["a","b"]}}}'::jsonb)), 5.00::numeric,
  'all five simple questions are graded automatically (diacritics/hamza forms ignored, alternatives accepted)');
select tests.eq(tests.guest_score(:'ex_all', jsonb_build_object(
  :'eq_sc', '{"parts":{"p1":{"choice":"a"}}}'::jsonb,
  :'eq_tf', '{"parts":{"p1":{"value":false}}}'::jsonb,
  :'eq_fb', '{"parts":{"p1":{"slots":{"b1":"الشفتان"}}}}'::jsonb,
  :'eq_st', '{"parts":{"p1":{"text":"الإدغام"}}}'::jsonb,
  :'eq_mc', '{"parts":{"p1":{"choices":["c"]}}}'::jsonb)), 0.00::numeric, 'wrong answers score zero for every type');
-- multiple select: (correct chosen − wrong chosen) / correct total, never below zero
select tests.eq(tests.guest_score(:'ex_mc', jsonb_build_object(:'eq_m', '{"parts":{"p1":{"choices":["a"]}}}'::jsonb)), 0.50::numeric, 'multi-select: half the correct choices = half credit');
select tests.eq(tests.guest_score(:'ex_mc', jsonb_build_object(:'eq_m', '{"parts":{"p1":{"choices":["a","b"]}}}'::jsonb)), 1.00::numeric, 'multi-select: all correct choices = full credit');
select tests.eq(tests.guest_score(:'ex_mc', jsonb_build_object(:'eq_m', '{"parts":{"p1":{"choices":["a","b","c"]}}}'::jsonb)), 0.50::numeric, 'multi-select: a wrong choice reduces the credit');
select tests.eq(tests.guest_score(:'ex_mc', jsonb_build_object(:'eq_m', '{"parts":{"p1":{"choices":["a","c"]}}}'::jsonb)), 0.00::numeric, 'multi-select: one right + one wrong = zero');
select tests.eq(tests.guest_score(:'ex_mc', jsonb_build_object(:'eq_m', '{"parts":{"p1":{"choices":["c","d"]}}}'::jsonb)), 0.00::numeric, 'multi-select: only wrong choices never go below zero');
select tests.eq(tests.guest_score(:'ex_mc', jsonb_build_object(:'eq_m', '{"parts":{"p1":{"choices":["a","b","c","d"]}}}'::jsonb)), 0.00::numeric, 'multi-select: ticking everything earns nothing');
reset role;

-- ---------------------------------------------------------------- editing a published question
select tests.login(:'S'); set role authenticated;
select (select question_id from public.question_versions where id = :'v_sc') as q_sc \gset
select public.save_simple_question(:'q_sc', :'izhar', 2,
  '{"stem":"كم عدد أحكام النون الساكنة والتنوين؟","parts":[{"id":"p1","type":"single_choice","marks":1,"options":[{"id":"a","text":"ثلاثة أحكام"},{"id":"b","text":"أربعة أحكام"}]}]}',
  :'SCK', null, true) as edited \gset
reset role;
select (:'edited')::jsonb ->> 'version_id' as v_sc2 \gset
select tests.eq(((:'edited')::jsonb ->> 'version_no')::int, 2, 'editing a published question creates version 2');
select tests.ok((select current_version_id = :'v_sc2' from public.questions where id = :'q_sc'), 'the new version becomes current');
select tests.eq((select status::text from public.question_versions where id = :'v_sc'), 'archived', 'the superseded version is archived');
select tests.eq((select question_version_id from public.exam_questions where id = :'eq_sc'), :'v_sc'::uuid, 'existing exams keep the version they were built with');
select tests.eq((select count(*)::int from public.question_versions where question_id = :'q_sc' and status = 'published'), 1, 'only one published version per question');
select tests.guest('192.0.2.31'); set role anon;
select tests.eq(tests.guest_score(:'ex_mc', jsonb_build_object(:'eq_m', '{"parts":{"p1":{"choices":["a","b"]}}}'::jsonb)), 1.00::numeric, 'published exams still work after questions are edited');
select (public.start_attempt(:'ex_all')) as s_all \gset
select public.get_attempt_paper(((:'s_all')::jsonb ->> 'attempt_id')::uuid, (:'s_all')::jsonb ->> 'guest_token')::text as paper_all \gset
select tests.ok(position('ثلاثة أحكام' in :'paper_all') = 0 and position('خمسة' in :'paper_all') > 0, 'an existing exam shows the original version of an edited question');
select tests.ok(position('"correct"' in :'paper_all') = 0 and position('"accepted"' in :'paper_all') = 0 and position('"slots"' in :'paper_all') = 0, 'exam papers contain no answer keys');
reset role;

-- editing a draft updates it in place (no new version)
select tests.login(:'E'); set role authenticated;
select public.save_simple_question(:'ed_q', :'iqlab', 2, :'TF', '{"p1":{"correct":false}}', null, false) as ed2 \gset
reset role;
select tests.ok(((:'ed2')::jsonb ->> 'version_id') = :'ed_v' and (select key = '{"p1":{"correct":false}}' from public.question_keys where question_version_id = :'ed_v'), 'editing a draft updates it in place');

-- ---------------------------------------------------------------- bulk import
select format('[%s,%s,%s,%s,%s]',
  jsonb_build_object('row', 2, 'lesson_id', :'iqlab', 'difficulty', 1, 'prompt', '{"stem":"الإقلاب قلب النون الساكنة ميمًا.","parts":[{"id":"p1","type":"true_false","marks":1}]}'::jsonb, 'key', :'TFK'::jsonb, 'explanation', 'شرح'),
  jsonb_build_object('row', 3, 'lesson_id', :'izhar', 'prompt', :'MC'::jsonb, 'key', :'MCK'::jsonb),
  jsonb_build_object('row', 4, 'lesson_id', :'izhar', 'prompt', :'SC'::jsonb, 'key', '{"p1":{"correct":"z"}}'::jsonb),
  jsonb_build_object('row', 5, 'lesson_id', md5('nope')::uuid, 'prompt', :'TF'::jsonb, 'key', :'TFK'::jsonb),
  jsonb_build_object('row', 6, 'lesson_id', :'iqlab', 'prompt', '{"stem":"أكمل الفراغ:","parts":[{"id":"p1","type":"fill_blank","marks":1,"text":"يُقلب التنوين {b1} عند الباء"}]}'::jsonb, 'key', '{"p1":{"slots":{"b1":["ميمًا","ميما"]},"scoring":"partial"}}'::jsonb)
) as batch \gset
select count(*)::int as before_count from public.questions \gset

select tests.login(:'S'); set role authenticated;
select public.import_questions(:'batch', true, true)::text as dry \gset
reset role;
select tests.eq((select string_agg(x ->> 'status', ',' order by (x ->> 'row')::int) from jsonb_array_elements((:'dry')::jsonb) x), 'ready,duplicate,error,error,ready', 'dry run reports ready / duplicate / error per row');
select tests.eq((select count(*)::int from public.questions), :'before_count'::int, 'a dry run creates nothing');

select tests.login(:'S'); set role authenticated;
select public.import_questions(:'batch', true)::text as imp \gset
reset role;
select tests.eq((select string_agg(x ->> 'status', ',' order by (x ->> 'row')::int) from jsonb_array_elements((:'imp')::jsonb) x), 'created,duplicate,error,error,created', 'valid rows are imported even when other rows are invalid');
select tests.ok((select (x ->> 'message') like '%does not exist%' from jsonb_array_elements((:'imp')::jsonb) x where (x ->> 'row') = '4'), 'each failed row carries its reason');
select tests.eq((select count(*)::int from public.questions), :'before_count'::int + 2, 'exactly the valid new rows were created');
select tests.ok((select bool_and(v.status = 'published' and v.scientifically_verified and k.explanation is not distinct from (case when (x ->> 'row') = '2' then 'شرح' end))
                 from jsonb_array_elements((:'imp')::jsonb) x
                 join public.questions q on q.id = (x ->> 'question_id')::uuid
                 join public.question_versions v on v.id = q.current_version_id
                 join public.question_keys k on k.question_version_id = v.id
                 where x ->> 'status' = 'created'), 'imported questions are published like manual ones, with their explanation');

select tests.login(:'S'); set role authenticated;
select public.import_questions(:'batch', true)::text as again \gset
reset role;
select tests.eq((select string_agg(x ->> 'status', ',' order by (x ->> 'row')::int) from jsonb_array_elements((:'again')::jsonb) x), 'duplicate,duplicate,error,error,duplicate', 're-submitting the same file creates nothing twice');
select tests.eq((select count(*)::int from public.questions), :'before_count'::int + 2, 'no duplicates after a repeated import');

-- imported questions behave exactly like manual ones in an exam
select tests.login(:'S'); set role authenticated;
select (select q.current_version_id from jsonb_array_elements((:'imp')::jsonb) x join public.questions q on q.id = (x ->> 'question_id')::uuid where (x ->> 'row') = '6') as v_imp \gset
insert into public.exams (title, kind, created_by) values ('أسئلة مستوردة', 'practice', :'S') returning id as ex_imp \gset
insert into public.exam_questions (exam_id, question_version_id) values (:'ex_imp', :'v_imp');
select public.publish_exam(:'ex_imp');
reset role;
select id as eq_imp from public.exam_questions where exam_id = :'ex_imp' \gset
select tests.guest('192.0.2.31'); set role anon;
select tests.eq(tests.guest_score(:'ex_imp', jsonb_build_object(:'eq_imp', '{"parts":{"p1":{"slots":{"b1":"ميما"}}}}'::jsonb)), 1.00::numeric, 'an imported question is graded automatically in an exam');
reset role;

-- editors import drafts and cannot publish through import
select tests.login(:'E'); set role authenticated;
select tests.throws(format('select public.import_questions(%L, true)', :'batch'), 'editors cannot publish through import', 'super admin');
select public.import_questions(format('[%s]', jsonb_build_object('row', 9, 'lesson_id', :'iqlab', 'prompt', '{"stem":"سؤال محرر جديد","parts":[{"id":"p1","type":"true_false","marks":1}]}'::jsonb, 'key', :'TFK'::jsonb))::jsonb)::text as edimp \gset
reset role;
select tests.ok((select v.status = 'draft' from jsonb_array_elements((:'edimp')::jsonb) x join public.question_versions v on v.question_id = (x ->> 'question_id')::uuid), 'an editor''s import is saved as drafts');

select tests.login(:'S'); set role authenticated;
select tests.throws(format('select public.import_questions(%L)', (select jsonb_agg(jsonb_build_object('row', g)) from generate_series(1, 201) g)), 'imports are limited to 200 rows per call', 'between 1 and 200');
reset role;
select tests.ok(not has_function_privilege('anon', 'public.create_simple_question_internal(uuid,int,jsonb,jsonb,text,text,boolean)', 'execute')
            and not has_function_privilege('authenticated', 'public.create_simple_question_internal(uuid,int,jsonb,jsonb,text,text,boolean)', 'execute'),
                'the internal creation function is not callable through the API');

-- =============================================================================
-- Regression tests for the security/correctness review of 0007
-- =============================================================================
create function tests.problem(p jsonb, k jsonb) returns text language sql as $$ select public.simple_question_problem(p, k) $$;

-- A / B / C / G: strict validation (each malformed key or prompt gets a clear reason)
select tests.eq(tests.problem(:'SC', :'SCK'), null::text, 'a valid single-choice question passes');
select tests.eq(tests.problem(:'SC', '{"p1":{}}'), 'the correct choice does not exist', 'single choice without a correct answer is rejected');
select tests.eq(tests.problem(:'SC', '{"p1":{"correct":null}}'), 'the correct choice does not exist', 'single choice with a null correct answer is rejected');
select tests.eq(tests.problem('{"stem":"s","parts":[{"id":"p1","type":"single_choice","marks":1,"options":[{"id":"a","text":"أ"},{"id":"a","text":"ب"}]}]}', '{"p1":{"correct":"a"}}'), 'two choices share the same id', 'duplicate choice ids are rejected');
select tests.eq(tests.problem('{"stem":"s","parts":[{"id":"p1","type":"single_choice","marks":1,"options":[{"text":"أ"},{"id":"b","text":"ب"}]}]}', '{"p1":{"correct":"b"}}'), 'every choice needs an id', 'a choice without an id is rejected');
select tests.eq(tests.problem('{"stem":"s","parts":[{"id":"p1","type":"single_choice","marks":1,"options":[{"id":"a","text":" "},{"id":"b","text":"ب"}]}]}', '{"p1":{"correct":"b"}}'), 'a choice is empty', 'an empty choice is rejected');
select tests.eq(tests.problem('{"stem":"s","parts":[{"id":"p1","type":"single_choice","marks":1,"options":{"a":1}}]}', '{"p1":{"correct":"a"}}'), 'choices are missing', 'choices given as an object get a controlled error');
select tests.eq(tests.problem(:'MC', '{"p1":{"correct":["a","a"],"scoring":"partial"}}'), 'a correct choice is repeated', 'a repeated correct choice is rejected (it would make full marks impossible)');
select tests.eq(tests.problem(:'MC', '{"p1":{"correct":["a","b","c","d"],"scoring":"partial"}}'), 'not every choice can be correct', 'every choice marked correct is rejected (matches the form)');
select tests.eq(tests.problem(:'MC', '{"p1":{"correct":["a",1]}}'), 'a correct choice does not exist', 'non-text correct choices are rejected');
select tests.eq(tests.problem(:'MC', '{"p1":{"correct":["a"],"scoring":"most"}}'), 'scoring must be partial or all_or_nothing', 'an unknown scoring mode is rejected');
select tests.eq(tests.problem(:'ST', '{"p1":{"accepted":["الإظهار"],"manual_if_unmatched":true}}'), 'manual grading is not available in the simple workflow', 'manual grading of unmatched answers is rejected (would stay pending)');
select tests.eq(tests.problem(:'ST', '{"p1":{"accepted":["الإظهار"],"manual_if_unmatched":false}}'), null::text, 'manual_if_unmatched=false is harmless');
select tests.eq(tests.problem(:'ST', '{"p1":{"accepted":[5]}}'), 'accepted answers must be text', 'non-text accepted answers are rejected');
select tests.eq(tests.problem('{"stem":"أكمل الفراغ:","parts":[{"id":"p1","type":"fill_blank","marks":1}]}', '{"p1":{"slots":{}}}'), 'the sentence has no blank', 'a fill-in question without a sentence is rejected');
select tests.eq(tests.problem('{"stem":"أكمل الفراغ:","parts":[{"id":"p1","type":"fill_blank","marks":1,"text":null}]}', '{"p1":{"slots":{}}}'), 'the sentence has no blank', 'a fill-in question with a null sentence is rejected');
select tests.eq(tests.problem('{"stem":"x","parts":[{"id":"p1","type":"fill_blank","marks":1,"text":"أ {b1}"}]}', '{"p1":{"slots":{"b1":{"x":1}}}}'), 'an answer is missing for blank b1', 'a blank answer given as an object is rejected');
select tests.eq(tests.problem('{"stem":"x","parts":[{"id":"p1","type":"fill_blank","marks":1,"text":"أ {b1}"}]}', '{"p1":{"slots":{"b1":["ب",2]}}}'), 'answers for blank b1 must be text', 'non-text blank answers are rejected');
select tests.eq(tests.problem('{"stem":"x","parts":[{"id":"p1","type":"true_false","marks":1,"correct":true}]}', :'TFK'), 'answer data must not be stored in the question', 'answer data inside the question is rejected (same rule as the insert trigger)');
select tests.eq(tests.problem('{"stem":"x","parts":[{"id":"p1","type":"true_false","marks":-1}]}', :'TFK'), 'marks must be a non-negative number', 'negative marks are rejected');
select tests.eq(tests.problem('{"stem":"x","parts":[{"id":"p1","type":"true_false"}]}', :'TFK'), 'marks must be a non-negative number', 'missing marks are rejected');
select tests.eq(tests.problem('"text"', :'TFK'), 'the question is malformed', 'a non-object question gets a controlled error');
select tests.eq(tests.problem('{"stem":"x","parts":{"a":1}}', :'TFK'), 'a simple question has exactly one part', 'parts given as an object get a controlled error');
select tests.login(:'S'); set role authenticated;
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'izhar', '{"stem":"أكمل الفراغ:","parts":[{"id":"p1","type":"fill_blank","marks":1}]}', '{"p1":{"slots":{}}}'),
                    'the form RPC refuses a fill-in question without a sentence', 'no blank');
reset role;

-- D / H: malformed row numbers are per-row errors; batch size is enforced
select count(*)::int as qcount0 from public.questions \gset
select count(*)::int as audit0 from public.audit_log where action = 'import_questions' \gset
select tests.login(:'S'); set role authenticated;
select public.import_questions(format('[%s,%s,%s,%s,5]',
  jsonb_build_object('row', 20, 'lesson_id', :'iqlab', 'prompt', '{"stem":"سؤال صحيح وسط صفوف تالفة","parts":[{"id":"p1","type":"true_false","marks":1}]}'::jsonb, 'key', :'TFK'::jsonb),
  jsonb_build_object('row', 'abc', 'lesson_id', :'iqlab', 'prompt', :'TF'::jsonb, 'key', :'TFK'::jsonb),
  jsonb_build_object('row', 1000000000000, 'lesson_id', :'iqlab', 'prompt', :'TF'::jsonb, 'key', :'TFK'::jsonb),
  jsonb_build_object('lesson_id', :'iqlab', 'prompt', :'TF'::jsonb, 'key', :'TFK'::jsonb))::jsonb)::text as badrows \gset
select tests.throws('select public.import_questions(''[]''::jsonb)', 'an empty import is rejected', 'between 1 and 200');
select tests.throws('select public.import_questions(''{"a":1}''::jsonb)', 'an object instead of rows is rejected', 'between 1 and 200');
select tests.throws('select public.import_questions(''5''::jsonb)', 'a scalar instead of rows is rejected', 'between 1 and 200');
select tests.throws('select public.import_questions(null)', 'null rows are rejected', 'between 1 and 200');
select public.import_questions(format('[%s]', jsonb_build_object('row', 21, 'lesson_id', :'iqlab', 'difficulty', '3', 'prompt', '{"stem":"صعوبة نصية","parts":[{"id":"p1","type":"true_false","marks":1}]}'::jsonb, 'key', :'TFK'::jsonb))::jsonb)::text as strdiff \gset
select public.import_questions(format('[%s]', jsonb_build_object('row', 22, 'lesson_id', 'not-a-uuid', 'prompt', :'TF'::jsonb, 'key', :'TFK'::jsonb))::jsonb)::text as badlesson \gset
reset role;
select tests.eq((select string_agg(x ->> 'status', ',') from jsonb_array_elements((:'badrows')::jsonb) x), 'created,error,error,error,error',
                'a malformed row number fails only its own row; the valid row is still imported');
select tests.eq((select count(*)::int from jsonb_array_elements((:'badrows')::jsonb) x where x ->> 'message' = 'each row needs a whole row number'), 4,
                'each bad row explains that it needs a whole row number');
select tests.eq((select count(*)::int from public.questions), :'qcount0'::int + 1, 'exactly the valid row was created');
select tests.eq((select x ->> 'message' from jsonb_array_elements((:'strdiff')::jsonb) x), 'difficulty must be 1–5', 'difficulty must be a whole number 1–5');
select tests.eq((select x ->> 'message' from jsonb_array_elements((:'badlesson')::jsonb) x), 'lesson not found', 'a malformed lesson id is a per-row error');
select tests.eq((select count(*)::int from public.audit_log where action = 'import_questions'), :'audit0'::int + 3,
                'only real (non-empty, non-dry-run) imports are audited');

-- G: dry run and real import agree on rules the insert trigger enforces
\set BADROW '{"row":30,"prompt":{"stem":"x","parts":[{"id":"p1","type":"true_false","marks":1,"correct":true}]},"key":{"p1":{"correct":true}}}'
select tests.login(:'S'); set role authenticated;
select public.import_questions(format('[%s]', (:'BADROW'::jsonb || jsonb_build_object('lesson_id', :'iqlab')))::jsonb, false, true)::text as g_dry \gset
select public.import_questions(format('[%s]', (:'BADROW'::jsonb || jsonb_build_object('lesson_id', :'iqlab')))::jsonb, false, false)::text as g_real \gset
reset role;
select tests.eq((select (x ->> 'status') || ':' || (x ->> 'message') from jsonb_array_elements((:'g_dry')::jsonb) x),
                (select (x ->> 'status') || ':' || (x ->> 'message') from jsonb_array_elements((:'g_real')::jsonb) x),
                'dry run and real import report the same result');
select tests.eq((select x ->> 'status' from jsonb_array_elements((:'g_dry')::jsonb) x), 'error', 'answer data in the question is an error already in the dry run');

-- F: live duplicate detection
-- (1) an older question created without the simple workflow (no fingerprint tag)
select md5('haqq:lesson:minhaj-al-darisin-ed2-2026:l1-c2-03')::uuid as idgham \gset
\set LEG '{"stem":"سؤال قديم بلا بصمة","parts":[{"id":"p1","type":"true_false","marks":1}]}'
select set_config('app.content_transition', 'on', false);
insert into public.questions (lesson_id, created_by) values (:'idgham', :'S') returning id as leg_q \gset
insert into public.question_versions (question_id, version_no, prompt, status, scientifically_verified, created_by)
values (:'leg_q', 1, :'LEG', 'published', true, :'S') returning id as leg_v \gset
insert into public.question_keys (question_version_id, key) values (:'leg_v', :'TFK');
select set_config('app.content_transition', 'off', false);
select tests.eq((select cardinality(tags) from public.questions where id = :'leg_q'), 0, 'the older question has no fingerprint tag');
select tests.login(:'S'); set role authenticated;
select public.import_questions(format('[%s]', jsonb_build_object('row', 40, 'lesson_id', :'idgham', 'prompt', :'LEG'::jsonb, 'key', :'TFK'::jsonb))::jsonb, false, true)::text as f1 \gset
select tests.throws(format('select public.save_simple_question(null, %L, 2, %L, %L)', :'idgham', :'LEG', :'TFK'), 'the form also detects the older question', 'duplicate');
reset role;
select tests.eq((select x ->> 'status' from jsonb_array_elements((:'f1')::jsonb) x), 'duplicate', 'import detects a duplicate of a question without a fingerprint');

-- (2) a deleted tag does not hide a duplicate
update public.questions set tags = '{}' where id = (select question_id from public.question_versions where id = :'v_mc');
select tests.login(:'S'); set role authenticated;
select public.import_questions(format('[%s]', jsonb_build_object('row', 41, 'lesson_id', :'izhar', 'prompt', :'MC'::jsonb, 'key', :'MCK'::jsonb))::jsonb, false, true)::text as f2 \gset
reset role;
select tests.eq((select x ->> 'status' from jsonb_array_elements((:'f2')::jsonb) x), 'duplicate', 'a duplicate is found even after its tag was removed');

-- (3) a stale tag (content edited outside the simple form) causes no false positive
\set EDITED '{"stem":"نص عُدّل في المحرر المتقدم","parts":[{"id":"p1","type":"true_false","marks":1}]}'
update public.question_versions set prompt = :'EDITED' where id = :'ed_v';    -- ed_v is a draft: edits are allowed
select tests.login(:'S'); set role authenticated;
select public.import_questions(format('[%s,%s]',
  jsonb_build_object('row', 42, 'lesson_id', :'iqlab', 'prompt', :'TF'::jsonb, 'key', '{"p1":{"correct":false}}'::jsonb),
  jsonb_build_object('row', 43, 'lesson_id', :'iqlab', 'prompt', :'EDITED'::jsonb, 'key', '{"p1":{"correct":false}}'::jsonb))::jsonb, false, true)::text as f3 \gset
reset role;
select tests.eq((select string_agg(x ->> 'status', ',' order by (x ->> 'row')::int) from jsonb_array_elements((:'f3')::jsonb) x), 'ready,duplicate',
                'the old content of an edited question is not a duplicate; its current content is');

-- (4) archived versions, archived questions, other lessons and other answers are not duplicates
select (select question_id from public.question_versions where id = :'v_tf') as q_tf \gset
update public.questions set is_archived = true where id = :'q_tf';
select tests.login(:'S'); set role authenticated;
select public.import_questions(format('[%s,%s,%s,%s]',
  jsonb_build_object('row', 50, 'lesson_id', :'izhar', 'prompt', :'SC'::jsonb, 'key', :'SCK'::jsonb),
  jsonb_build_object('row', 51, 'lesson_id', :'izhar', 'prompt', :'TF'::jsonb, 'key', :'TFK'::jsonb),
  jsonb_build_object('row', 52, 'lesson_id', :'idgham', 'prompt', :'MC'::jsonb, 'key', :'MCK'::jsonb),
  jsonb_build_object('row', 53, 'lesson_id', :'izhar', 'prompt', :'MC'::jsonb, 'key', '{"p1":{"correct":["a","c"],"scoring":"partial"}}'::jsonb))::jsonb, false, true)::text as f4 \gset
reset role;
update public.questions set is_archived = false where id = :'q_tf';
select tests.eq((select string_agg(x ->> 'status', ',' order by (x ->> 'row')::int) from jsonb_array_elements((:'f4')::jsonb) x), 'ready,ready,ready,ready',
                'superseded (archived) versions, archived questions, another lesson or another answer key are not duplicates');

-- E: manual saves and imports take the same advisory lock (a true race needs two connections)
select tests.ok(position('pg_advisory_xact_lock(hashtextextended(fp, 0))' in pg_get_functiondef('public.save_simple_question'::regproc)) > 0
            and position('pg_advisory_xact_lock(hashtextextended(fp, 0))' in pg_get_functiondef('public.import_questions'::regproc)) > 0,
                'manual save and import serialize on the same fingerprint lock');
select tests.ok(not has_function_privilege('anon', 'public.question_duplicate_of(uuid,text,uuid)', 'execute')
            and not has_function_privilege('authenticated', 'public.question_duplicate_of(uuid,text,uuid)', 'execute'),
                'the internal duplicate check is not callable through the API');

\echo 'ALL TESTS PASSED (0007)'
