-- MFA enforcement in the database (2026-12-03). Until now MFA was only a UI redirect: an aal1 token of a user with a verified
-- factor could still use PostgREST and RPCs. mfa_ok() is true for aal2 tokens, service_role, and users without a verified
-- factor. It gates (a) a RESTRICTIVE policy "mfa_required" on every RLS-enabled public table, (b) campus_uid() and (c) every
-- plpgsql SECURITY DEFINER function executable by API roles (they bypass RLS). Edge functions check it in _shared/runtime.ts.
-- NOT covered: storage.objects policies, SQL-language definer functions (listed by the test guard), functions added after this
-- migration (the mfa_enforcement test fails until they call public.mfa_ok()). Also re-creates add_custom_university/major from
-- 20260101005900 so a merged custom row resolves to its merge target. ROLLBACK: drop the mfa_required policies, restore the
-- function bodies from earlier migrations, drop public.mfa_ok().

create function public.mfa_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or auth.role() = 'service_role'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
$$;
revoke all on function public.mfa_ok() from public, anon, authenticated, service_role;
grant execute on function public.mfa_ok() to authenticated, service_role;

create or replace function public.campus_uid() returns uuid
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v uuid := auth.uid();
begin
  if v is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.mfa_ok() then
    raise exception 'mfa required' using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function public.add_custom_university(p_name text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('custom_uni_user:' || v_uid::text, 0));
  if length(v_name) < 3 or length(v_name) > 120 or v_name ~ '[[:cntrl:]​-‏‪-‮⁠﻿]' then
    raise exception 'university name must be 3-120 characters' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('custom_uni:' || public.norm_academic_name(v_name), 0));
  -- A merged custom row resolves to its canonical target.
  select coalesce(u.merged_into, u.id) into v_id from public.universities u where public.norm_academic_name(u.name) = public.norm_academic_name(v_name)
   order by (u.review_status is not distinct from 'merged') limit 1;
  if v_id is not null then
    if exists (select 1 from public.universities u where u.id = v_id and u.is_custom)
       and not public.is_my_custom_entry('university', v_id) then
      insert into public.custom_academic_entries (entity, entity_id, created_by) values ('university', v_id, v_uid) on conflict do nothing;
    end if;
    return v_id;
  end if;
  if (select count(*) from public.custom_academic_entries e where e.created_by = v_uid and e.created_at > now() - interval '1 day') >= 3 then
    raise exception 'too many entries added, try again tomorrow' using errcode = '54000';
  end if;
  insert into public.universities (name, institution_type, ownership, source, is_custom)
  values (v_name, 'university', 'private', 'user_supplied_unverified', true) returning id into v_id;
  insert into public.custom_academic_entries (entity, entity_id, created_by) values ('university', v_id, v_uid);
  return v_id;
end $$;

create or replace function public.add_custom_major(p_university uuid, p_faculty text, p_major text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_fac text := btrim(regexp_replace(coalesce(p_faculty, ''), '\s+', ' ', 'g'));
  v_maj text := btrim(regexp_replace(coalesce(p_major, ''), '\s+', ' ', 'g'));
  v_custom boolean;
  v_fid uuid;
  v_id uuid;
  v_new integer := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('custom_major_user:' || v_uid::text, 0));
  select coalesce(u.merged_into, u.id) into p_university from public.universities u where u.id = p_university; -- merged custom row -> target
  select u.is_custom into v_custom from public.universities u where u.id = p_university;
  if not found or (v_custom and not public.is_my_custom_entry('university', p_university)) then
    raise exception 'university not found' using errcode = 'P0002';
  end if;
  if length(v_fac) < 2 or length(v_fac) > 120 or length(v_maj) < 2 or length(v_maj) > 120
     or v_fac ~ '[[:cntrl:]​-‏‪-‮⁠﻿]' or v_maj ~ '[[:cntrl:]​-‏‪-‮⁠﻿]' then
    raise exception 'faculty and specialty must be 2-120 characters' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('custom_major:' || p_university::text || '/' || public.norm_academic_name(v_fac), 0));
  select f.id into v_fid from public.faculties f
   where f.university_id = p_university and public.norm_academic_name(f.name) = public.norm_academic_name(v_fac) limit 1;
  if v_fid is not null then
    select coalesce(m.merged_into, m.id) into v_id from public.majors m
     where m.faculty_id = v_fid and public.norm_academic_name(m.name) = public.norm_academic_name(v_maj) and m.degree_level = 'bachelor'
     order by (m.review_status is not distinct from 'merged') limit 1;
  end if;
  if v_id is not null and not exists (select 1 from public.majors m where m.id = v_id and m.is_custom) then
    return v_id; -- official row
  end if;
  if (select count(*) from public.custom_academic_entries e
      where e.created_by = v_uid and e.entity in ('faculty', 'major') and e.created_at > now() - interval '1 day') >= 10 then
    raise exception 'too many entries added, try again tomorrow' using errcode = '54000';
  end if;
  if v_fid is null then
    insert into public.faculties (university_id, name, is_custom) values (p_university, v_fac, true) returning id into v_fid;
    v_new := 1;
  end if;
  if v_new = 1 or (select f.is_custom from public.faculties f where f.id = v_fid) then
    insert into public.custom_academic_entries (entity, entity_id, created_by) values ('faculty', v_fid, v_uid) on conflict do nothing;
  end if;
  if v_id is null then
    insert into public.majors (faculty_id, name, is_custom) values (v_fid, v_maj, true) returning id into v_id;
  end if;
  insert into public.custom_academic_entries (entity, entity_id, created_by) values ('major', v_id, v_uid) on conflict do nothing;
  return v_id;
end $$;

revoke all on function public.add_custom_university(text) from public, anon, authenticated, service_role;
grant execute on function public.add_custom_university(text) to authenticated, service_role;
revoke all on function public.add_custom_major(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.add_custom_major(uuid, text, text) to authenticated, service_role;

-- (a) restrictive policy on every RLS-enabled public table (idempotent).
do $$
declare t record;
begin
  for t in select c.oid::regclass as tbl from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity loop
    execute format('drop policy if exists mfa_required on %s', t.tbl);
    execute format('create policy mfa_required on %s as restrictive for all to authenticated using ((select public.mfa_ok())) with check ((select public.mfa_ok()))', t.tbl);
  end loop;
end $$;

-- (c) plpgsql SECURITY DEFINER functions reachable by API roles: prepend the check to the body.
do $$
declare f record; def text; patched text;
begin
  for f in select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           join pg_language l on l.oid = p.prolang
           where n.nspname = 'public' and p.prosecdef and l.lanname = 'plpgsql' and p.prorettype <> 'trigger'::regtype
             and p.proname not in ('mfa_ok', 'merge_repoint_fks')
             and p.prosrc like '%auth.uid()%' and p.prosrc not like '%mfa_ok()%'
             and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')) loop
    def := pg_get_functiondef(f.oid);
    patched := regexp_replace(def, '\mbegin\M', 'begin if not public.mfa_ok() then raise exception ''mfa required'' using errcode = ''42501''; end if;', 'i');
    if patched = def then raise exception 'cannot patch %', f.proname; end if;
    execute patched;
  end loop;
end $$;
