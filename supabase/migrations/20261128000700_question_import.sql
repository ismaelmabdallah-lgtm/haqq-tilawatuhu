-- =============================================================================
-- Migration 0007: simple question saving + Excel/CSV bulk import.
-- ADDITIVE ONLY — functions; no table, column, policy or existing function is
-- changed. Questions are stored in the EXISTING format (questions →
-- question_versions → question_keys) and published with publish_content(),
-- so imported and manually created questions behave identically in exams.
--
--   simple_question_problem(prompt, key)      → why a simple question is invalid (null = ok)
--   question_fingerprint(lesson, prompt, key) → 'import:<sha256>' (also kept in questions.tags)
--   question_duplicate_of(lesson, fp, except) → INTERNAL live duplicate check
--   save_simple_question(...)                 → create / edit (new version when published)
--   import_questions(rows, publish, dry_run)  → per-row results, partial import, no duplicates
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Strict validation of the simple types. It also repeats the checks of
-- tg_question_version_prepare (part id, marks, no answer data in the prompt),
-- so a dry run predicts the real import exactly. NULL means "valid".
-- Every comparison is written so that a missing value can never pass.
-- ---------------------------------------------------------------------------
create or replace function public.simple_question_problem(p_prompt jsonb, p_key jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare part jsonb; k jsonb; o jsonb; v jsonb; slot text; t text; n int; ids text[] := '{}'; correct text[];
begin
  if jsonb_typeof(p_prompt) is distinct from 'object' then return 'the question is malformed'; end if;
  if jsonb_typeof(p_prompt -> 'parts') is distinct from 'array' then return 'a simple question has exactly one part'; end if;
  if jsonb_array_length(p_prompt -> 'parts') <> 1 then return 'a simple question has exactly one part'; end if;
  if jsonb_typeof(p_prompt -> 'stem') is distinct from 'string' or btrim(p_prompt ->> 'stem') = '' then return 'question text is required'; end if;
  part := p_prompt -> 'parts' -> 0;
  if jsonb_typeof(part) is distinct from 'object' then return 'the question part is malformed'; end if;

  -- same rules as tg_question_version_prepare (migration 0003)
  if jsonb_typeof(part -> 'id') is distinct from 'string' or btrim(part ->> 'id') = '' then return 'the question part needs an id'; end if;
  if jsonb_typeof(part -> 'marks') is distinct from 'number' then return 'marks must be a non-negative number'; end if;
  if (part ->> 'marks')::numeric < 0 then return 'marks must be a non-negative number'; end if;
  if part ?| array['correct', 'accepted', 'answer', 'answers', 'order_key', 'pairs_key'] then
    return 'answer data must not be stored in the question';
  end if;

  if jsonb_typeof(p_key) is distinct from 'object' then return 'answer key is missing'; end if;
  k := p_key -> (part ->> 'id');
  if jsonb_typeof(k) is distinct from 'object' then return 'answer key is missing'; end if;
  if k ? 'scoring' and (jsonb_typeof(k -> 'scoring') is distinct from 'string' or (k ->> 'scoring') not in ('partial', 'all_or_nothing')) then
    return 'scoring must be partial or all_or_nothing';
  end if;

  t := part ->> 'type';
  case t
  when 'single_choice', 'multiple_choice' then
    if jsonb_typeof(part -> 'options') is distinct from 'array' then return 'choices are missing'; end if;
    n := jsonb_array_length(part -> 'options');
    if n < 2 then return 'at least two choices are required'; end if;
    if n > (case t when 'single_choice' then 10 else 12 end) then return 'too many choices'; end if;
    for o in select * from jsonb_array_elements(part -> 'options') loop
      if jsonb_typeof(o) is distinct from 'object' or jsonb_typeof(o -> 'id') is distinct from 'string' or btrim(o ->> 'id') = '' then
        return 'every choice needs an id';
      end if;
      if jsonb_typeof(o -> 'text') is distinct from 'string' or btrim(o ->> 'text') = '' then return 'a choice is empty'; end if;
      if (o ->> 'id') = any (ids) then return 'two choices share the same id'; end if;
      ids := ids || (o ->> 'id');
    end loop;
    if t = 'single_choice' then
      if jsonb_typeof(k -> 'correct') is distinct from 'string' then return 'the correct choice does not exist'; end if;
      if not ((k ->> 'correct') = any (ids)) then return 'the correct choice does not exist'; end if;
    else
      if jsonb_typeof(k -> 'correct') is distinct from 'array' then return 'choose at least one correct choice'; end if;
      if jsonb_array_length(k -> 'correct') = 0 then return 'choose at least one correct choice'; end if;
      if exists (select 1 from jsonb_array_elements(k -> 'correct') c where jsonb_typeof(c) <> 'string') then
        return 'a correct choice does not exist';
      end if;
      select array_agg(c) into correct from jsonb_array_elements_text(k -> 'correct') c;
      if exists (select 1 from unnest(correct) c where not (c = any (ids))) then return 'a correct choice does not exist'; end if;
      -- grade_part counts repeated entries in the key, which would make full marks impossible
      if (select count(distinct c) from unnest(correct) c) <> cardinality(correct) then return 'a correct choice is repeated'; end if;
      if cardinality(correct) >= n then return 'not every choice can be correct'; end if;
    end if;
  when 'true_false' then
    if jsonb_typeof(k -> 'correct') is distinct from 'boolean' then return 'true/false answer is missing'; end if;
  when 'short_text' then
    if jsonb_typeof(k -> 'accepted') is distinct from 'array' then return 'the correct answer is missing'; end if;
    if exists (select 1 from jsonb_array_elements(k -> 'accepted') a where jsonb_typeof(a) <> 'string') then return 'accepted answers must be text'; end if;
    if not exists (select 1 from jsonb_array_elements_text(k -> 'accepted') a where btrim(a) <> '') then return 'the correct answer is missing'; end if;
    -- manual grading is not part of v1: an unmatched answer would stay "pending" forever
    if k ? 'manual_if_unmatched' and (k -> 'manual_if_unmatched') <> 'false'::jsonb then
      return 'manual grading is not available in the simple workflow';
    end if;
  when 'fill_blank' then
    if jsonb_typeof(part -> 'text') is distinct from 'string' then return 'the sentence has no blank'; end if;
    if (part ->> 'text') !~ '\{[A-Za-z0-9_-]+\}' then return 'the sentence has no blank'; end if;
    for slot in select m[1] from regexp_matches(part ->> 'text', '\{([A-Za-z0-9_-]+)\}', 'g') m loop
      v := k -> 'slots' -> slot;
      if jsonb_typeof(v) = 'string' then
        if btrim(v #>> '{}') = '' then return 'an answer is missing for blank ' || slot; end if;
      elsif jsonb_typeof(v) = 'array' then
        if exists (select 1 from jsonb_array_elements(v) a where jsonb_typeof(a) <> 'string') then return 'answers for blank ' || slot || ' must be text'; end if;
        if not exists (select 1 from jsonb_array_elements_text(v) a where btrim(a) <> '') then return 'an answer is missing for blank ' || slot; end if;
      else
        return 'an answer is missing for blank ' || slot;
      end if;
    end loop;
  else
    return 'question type not supported by the simple workflow';
  end case;
  return null;
end $$;

-- Same lesson + same normalized question + same answer key ⇒ same fingerprint.
create or replace function public.question_fingerprint(p_lesson uuid, p_prompt jsonb, p_key jsonb)
returns text language sql immutable set search_path = public, extensions as $$
  select 'import:' || encode(digest(
    coalesce(p_lesson::text, '') || '|' || public.normalize_arabic(lower((p_prompt - 'media')::text)) || '|' || public.normalize_arabic(lower(coalesce(p_key, '{}')::text)),
    'sha256'), 'hex');
$$;

-- INTERNAL: is there already an active question with exactly this content?
-- Compared LIVE (not via stored tags, which may be missing on older questions
-- or stale after edits in the advanced editor): same lesson, and the current
-- or latest non-archived version has the same normalized prompt AND answer key.
-- Archived questions and archived (superseded) versions never count.
create or replace function public.question_duplicate_of(p_lesson uuid, p_fingerprint text, p_except uuid default null)
returns uuid language sql stable security definer set search_path = public, extensions as $$
  select q.id
  from public.questions q
  where q.lesson_id = p_lesson
    and not q.is_archived
    and (p_except is null or q.id <> p_except)
    and exists (
      select 1
      from public.question_versions v
      left join public.question_keys k on k.question_version_id = v.id
      where v.question_id = q.id
        and v.status <> 'archived'
        and (v.id = q.current_version_id
             or v.version_no = (select max(x.version_no) from public.question_versions x where x.question_id = q.id))
        and public.question_fingerprint(q.lesson_id, v.prompt, k.key) = p_fingerprint)
  limit 1;
$$;
revoke execute on function public.question_duplicate_of(uuid, text, uuid) from public, anon, authenticated;

-- INTERNAL: creates question + version 1 + key; publishes through publish_content().
create or replace function public.create_simple_question_internal(p_lesson uuid, p_difficulty int, p_prompt jsonb, p_key jsonb,
                                                                 p_explanation text, p_fingerprint text, p_publish boolean,
                                                                 out question_id uuid, out version_id uuid)
language plpgsql security definer set search_path = public as $$
declare l record;
begin
  select ls.id, ch.id as chapter_id, lv.id as level_id, lv.edition_id into l
  from public.lessons ls join public.chapters ch on ch.id = ls.chapter_id join public.levels lv on lv.id = ch.level_id
  where ls.id = p_lesson;
  if l.id is null then raise exception 'lesson not found' using errcode = 'P0002'; end if;
  insert into public.questions (edition_id, level_id, chapter_id, lesson_id, difficulty, tags, created_by)
  values (l.edition_id, l.level_id, l.chapter_id, l.id, coalesce(p_difficulty, 2), array[p_fingerprint], auth.uid())
  returning id into question_id;
  insert into public.question_versions (question_id, version_no, prompt, created_by)
  values (question_id, 1, p_prompt, auth.uid()) returning id into version_id;
  insert into public.question_keys (question_version_id, key, model_answer, explanation)
  values (version_id, p_key, '{}'::jsonb, nullif(btrim(coalesce(p_explanation, '')), ''));
  if p_publish then perform public.publish_content('question_versions', version_id, 'published'); end if;
end $$;
revoke execute on function public.create_simple_question_internal(uuid, int, jsonb, jsonb, text, text, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Create or edit one simple question (the visual form).
-- Editing a published question creates and (optionally) publishes a NEW version;
-- the superseded version is archived. Exams keep the version they were built with.
-- ---------------------------------------------------------------------------
create or replace function public.save_simple_question(p_question uuid, p_lesson uuid, p_difficulty int, p_prompt jsonb, p_key jsonb,
                                                       p_explanation text default null, p_publish boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare problem text; fp text; q public.questions; v public.question_versions; target uuid; l record; old uuid; created record;
begin
  if not public.is_content_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_publish and not public.is_super_admin() then raise exception 'only the super admin can publish directly' using errcode = '42501'; end if;
  problem := public.simple_question_problem(p_prompt, p_key);
  if problem is not null then raise exception '%', problem using errcode = '23514'; end if;
  if p_difficulty is not null and p_difficulty not between 1 and 5 then raise exception 'difficulty must be 1–5' using errcode = '23514'; end if;
  fp := public.question_fingerprint(p_lesson, p_prompt, p_key);
  -- same lock as import_questions: a manual save and an import (or two saves)
  -- of the same question cannot both pass the duplicate check
  perform pg_advisory_xact_lock(hashtextextended(fp, 0));

  if p_question is null then
    if public.question_duplicate_of(p_lesson, fp, null) is not null then
      raise exception 'duplicate question: the same question already exists in this lesson' using errcode = '23505';
    end if;
    select * into created from public.create_simple_question_internal(p_lesson, p_difficulty, p_prompt, p_key, p_explanation, fp, p_publish);
    select * into v from public.question_versions where id = created.version_id;
    return jsonb_build_object('question_id', created.question_id, 'version_id', v.id, 'status', v.status, 'version_no', v.version_no);
  end if;

  select * into q from public.questions where id = p_question for update;
  if q.id is null then raise exception 'question not found' using errcode = 'P0002'; end if;
  if public.question_duplicate_of(p_lesson, fp, q.id) is not null then
    raise exception 'duplicate question: the same question already exists in this lesson' using errcode = '23505';
  end if;
  select ls.id, ch.id as chapter_id, lv.id as level_id, lv.edition_id into l
  from public.lessons ls join public.chapters ch on ch.id = ls.chapter_id join public.levels lv on lv.id = ch.level_id where ls.id = p_lesson;
  if l.id is null then raise exception 'lesson not found' using errcode = 'P0002'; end if;
  update public.questions
     set lesson_id = l.id, chapter_id = l.chapter_id, level_id = l.level_id, edition_id = l.edition_id,
         difficulty = coalesce(p_difficulty, difficulty),
         tags = array(select t from unnest(tags) t where t not like 'import:%') || fp
   where id = q.id;

  select * into v from public.question_versions where question_id = q.id order by version_no desc limit 1;
  if v.id is not null and v.status in ('draft', 'changes_requested') then
    update public.question_versions set prompt = p_prompt where id = v.id;
    target := v.id;
    if exists (select 1 from public.question_keys where question_version_id = target) then
      update public.question_keys set key = p_key, explanation = nullif(btrim(coalesce(p_explanation, '')), '') where question_version_id = target;
    else
      insert into public.question_keys (question_version_id, key, explanation) values (target, p_key, nullif(btrim(coalesce(p_explanation, '')), ''));
    end if;
  else
    insert into public.question_versions (question_id, version_no, prompt, created_by)
    values (q.id, coalesce(v.version_no, 0) + 1, p_prompt, auth.uid()) returning id into target;
    insert into public.question_keys (question_version_id, key, explanation) values (target, p_key, nullif(btrim(coalesce(p_explanation, '')), ''));
  end if;

  if p_publish then
    perform public.publish_content('question_versions', target, 'published', 'نشر نسخة معدّلة');
    -- obsolete published versions are archived (exams that use them keep working)
    for old in select id from public.question_versions where question_id = q.id and id <> target and status = 'published' loop
      perform public.publish_content('question_versions', old, 'archived', 'استُبدلت بنسخة أحدث');
    end loop;
  end if;
  select * into v from public.question_versions where id = target;
  return jsonb_build_object('question_id', q.id, 'version_id', v.id, 'status', v.status, 'version_no', v.version_no);
end $$;

-- ---------------------------------------------------------------------------
-- Bulk import. Each row runs in its own savepoint: invalid rows (including a
-- malformed row number) are reported, valid rows are created. A row whose
-- content already exists in the same lesson is reported as a duplicate — so
-- re-submitting a file, or retrying after a partial failure, never creates a
-- question twice. A dry run applies exactly the same checks without writing.
--   p_rows: [{ row, lesson_id, difficulty?, prompt, key, explanation? }]   (1–200 rows)
--   returns: [{ row, status: created|duplicate|ready|error, question_id?, message? }]
-- ---------------------------------------------------------------------------
create or replace function public.import_questions(p_rows jsonb, p_publish boolean default false, p_dry_run boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb; v_out jsonb := '[]'::jsonb; problem text; fp text; existing uuid; created record; v_row int; v_lesson uuid; v_difficulty int;
begin
  if not public.is_content_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_publish and not p_dry_run and not public.is_super_admin() then raise exception 'only the super admin can publish directly' using errcode = '42501'; end if;
  -- parenthesized: PL/pgSQL reads an IF condition up to the first THEN
  if (case when jsonb_typeof(p_rows) = 'array' then jsonb_array_length(p_rows) not between 1 and 200 else true end) then
    raise exception 'send between 1 and 200 rows per call' using errcode = '22023';
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_row := null; v_lesson := null; v_difficulty := null;
    begin
      -- row numbers are parsed inside the savepoint: a bad one is a per-row error
      if jsonb_typeof(r -> 'row') = 'number' and (r ->> 'row') ~ '^[0-9]{1,9}$' then v_row := (r ->> 'row')::int; end if;
      if v_row is null then raise exception 'each row needs a whole row number' using errcode = '22023'; end if;
      problem := public.simple_question_problem(r -> 'prompt', r -> 'key');
      if problem is not null then raise exception '%', problem using errcode = '23514'; end if;
      if r ? 'difficulty' and jsonb_typeof(r -> 'difficulty') <> 'null' then
        if jsonb_typeof(r -> 'difficulty') <> 'number' or (r ->> 'difficulty') !~ '^[1-5]$' then
          raise exception 'difficulty must be 1–5' using errcode = '23514';
        end if;
        v_difficulty := (r ->> 'difficulty')::int;
      end if;
      if jsonb_typeof(r -> 'lesson_id') is distinct from 'string'
         or (r ->> 'lesson_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'lesson not found' using errcode = 'P0002';
      end if;
      v_lesson := (r ->> 'lesson_id')::uuid;
      if not exists (select 1 from public.lessons where id = v_lesson) then raise exception 'lesson not found' using errcode = 'P0002'; end if;
      fp := public.question_fingerprint(v_lesson, r -> 'prompt', r -> 'key');
      perform pg_advisory_xact_lock(hashtextextended(fp, 0));   -- same lock as save_simple_question
      existing := public.question_duplicate_of(v_lesson, fp, null);
      if existing is not null then
        v_out := v_out || jsonb_build_object('row', v_row, 'status', 'duplicate', 'question_id', existing);
      elsif p_dry_run then
        v_out := v_out || jsonb_build_object('row', v_row, 'status', 'ready');
      else
        select * into created from public.create_simple_question_internal(v_lesson, v_difficulty,
          r -> 'prompt', r -> 'key', case when jsonb_typeof(r -> 'explanation') = 'string' then r ->> 'explanation' end, fp, p_publish);
        v_out := v_out || jsonb_build_object('row', v_row, 'status', 'created', 'question_id', created.question_id);
      end if;
    exception when others then
      v_out := v_out || jsonb_build_object('row', v_row, 'status', 'error', 'message', sqlerrm);
    end;
  end loop;
  if not p_dry_run then
    perform public.audit('import_questions', 'questions', null,
      jsonb_build_object('rows', jsonb_array_length(p_rows), 'created', (select count(*) from jsonb_array_elements(v_out) x where x ->> 'status' = 'created')));
  end if;
  return v_out;
end $$;
