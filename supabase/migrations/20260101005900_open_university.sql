-- Founder decision 2026-12-02 (supersedes the approval gating of 20260101005600): choosing a university unlocks Campus
-- at once. Staff can still reject abuse via admin_review_university; a rejected user stays rejected until staff change it.
-- Also: users can add their own university / faculty+specialty (flagged custom, visible only to their adders until staff
-- verify them), and profiles are campus-visible by default (name, university, specialty, photo; never email/DOB).
-- Forward-only. ROLLBACK: re-create guard_profile_role / campus_profile / search_campus / admin_verify_university /
-- admin_list_university_requests from their previous migrations, restore the three *_read policies (using (true)), drop the two
-- add_custom_* functions, is_custom_entry helpers, public.custom_academic_entries and the is_custom columns,
-- alter campus_discoverable set default false.

-- ---------------------------------------------------------------- custom institutions
alter table public.universities add column is_custom boolean not null default false;
alter table public.faculties add column is_custom boolean not null default false;
alter table public.majors add column is_custom boolean not null default false;

-- Who added / adopted which custom row. Private: RLS on, no API grants (created_by must not leak through the anon-readable
-- reference tables). Drives the per-user rate limit and the "my custom entries" visibility below.
create table public.custom_academic_entries (
  entity text not null check (entity in ('university', 'faculty', 'major')),
  entity_id uuid not null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (entity, entity_id, created_by)
);
create index custom_academic_entries_user_idx on public.custom_academic_entries(created_by, created_at);
alter table public.custom_academic_entries enable row level security;
revoke all on table public.custom_academic_entries from public, anon, authenticated;
create policy custom_academic_entries_no_api on public.custom_academic_entries for select to authenticated using (false); -- RLS needs a policy; the table has no API grants either

create function public.is_my_custom_entry(p_entity text, p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.custom_academic_entries e
                 where e.entity = p_entity and e.entity_id = p_id and e.created_by = auth.uid())
$$;
revoke all on function public.is_my_custom_entry(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.is_my_custom_entry(text, uuid) to anon, authenticated, service_role;

-- Reference tables: everyone reads the official rows; custom rows only their adders (and admins). Writes stay admin-only.
drop policy universities_read on public.universities;
create policy universities_read on public.universities for select to anon, authenticated
  using (not is_custom or public.is_my_custom_entry('university', id) or public.is_admin());
drop policy faculties_read on public.faculties;
create policy faculties_read on public.faculties for select to anon, authenticated
  using (not is_custom or public.is_my_custom_entry('faculty', id) or public.is_admin());
drop policy majors_read on public.majors;
create policy majors_read on public.majors for select to anon, authenticated
  using (not is_custom or public.is_my_custom_entry('major', id) or public.is_admin());

-- Locale-safe comparison key: C-locale lower() does not fold non-ASCII, so fold az/tr/ru letters explicitly
-- (I/İ/ı -> i, Ə/ə -> e, Ş/Ç/Ö/Ü/Ğ -> base letter, Cyrillic -> lower case), then lower() for ASCII.
create function public.norm_academic_name(p text) returns text
language sql immutable set search_path = '' as $$
  select lower(translate(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')),
    'İIıŞşÇçÖöÜüĞğƏəАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
    'iiissccoouuggeeабвгдеёжзийклмнопрстуфхцчшщъыьэюя'))
$$;
revoke all on function public.norm_academic_name(text) from public, anon, authenticated, service_role;
grant execute on function public.norm_academic_name(text) to anon, authenticated, service_role;

-- Create or return a custom university. Dedupe against ALL universities (official or custom); a returned existing custom row
-- is adopted by the caller so they can see it. Max 3 new/adopted per user per day. Ownership is unknown for user-added rows;
-- the column only allows state|private, 'private' is the least wrong (staff set the real value when verifying).
create function public.add_custom_university(p_name text) returns uuid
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
  select u.id into v_id from public.universities u where public.norm_academic_name(u.name) = public.norm_academic_name(v_name) limit 1;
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

-- Create or return a major (and its faculty) under a university. The university must be official or one of the caller's own
-- custom ones. Same validation; max 10 new/adopted rows per user per day.
create function public.add_custom_major(p_university uuid, p_faculty text, p_major text) returns uuid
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
    select m.id into v_id from public.majors m
     where m.faculty_id = v_fid and public.norm_academic_name(m.name) = public.norm_academic_name(v_maj) and m.degree_level = 'bachelor' limit 1;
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

-- Staff verification also clears the custom flag (the row becomes official for everyone).
create or replace function public.admin_verify_university(p_id uuid, p_reason text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'admin privileges required' using errcode = '42501';
  end if;
  perform public.admin_reason_ok(p_reason);
  update public.universities set source = 'admin_verified', is_custom = false, updated_at = now() where id = p_id and source = 'user_supplied_unverified';
  if not found then
    if not exists (select 1 from public.universities where id = p_id) then
      raise exception 'institution not found' using errcode = 'P0002';
    end if;
    return false;
  end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (auth.uid(), 'academic.university.verify', 'university', p_id::text, jsonb_build_object('reason', btrim(p_reason)));
  return true;
end $$;

-- Nobody is 'pending' any more: default to all statuses (the admin UI passes its filter explicitly).
create or replace function public.admin_list_university_requests(p_status text default null, p_limit integer default 25,
  p_offset integer default 0)
returns table (id uuid, display_name text, username text, university_id uuid, university_name text,
               university_status text, university_reviewed_at timestamptz, university_reviewed_by uuid,
               university_review_note text, created_at timestamptz, total bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_moderator() then
    raise exception 'moderator privileges required' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('none', 'pending', 'approved', 'rejected') then
    raise exception 'status must be none|pending|approved|rejected' using errcode = '22023';
  end if;
  return query
  select p.id, p.display_name, p.username, p.university_id, u.name, p.university_status, p.university_reviewed_at,
         p.university_reviewed_by, p.university_review_note, p.created_at, count(*) over ()
  from public.profiles p
  left join public.universities u on u.id = p.university_id
  where p_status is null or p.university_status = p_status
  order by p.created_at, p.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- ---------------------------------------------------------------- no approval: choosing a university approves it
-- Same body as 20260101005600 except: a new/changed university becomes 'approved' (was 'pending'), and a user staff
-- rejected stays 'rejected' whatever they pick or clear (only the review RPC changes it).
create or replace function public.guard_profile_role() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_api boolean := current_user in ('anon', 'authenticated');
begin
  if v_api then
    if tg_op = 'INSERT' then
      if new.role <> 'student' then
        raise exception 'new profiles must have role student' using errcode = '42501';
      end if;
    else
      if new.id is distinct from old.id then
        raise exception 'profile id is immutable' using errcode = '42501';
      end if;
      if new.role is distinct from old.role then
        if new.role in ('admin', 'super_admin') or old.role in ('admin', 'super_admin') then
          if not public.is_super_admin() then
            raise exception 'only super_admin may grant or revoke admin roles' using errcode = '42501';
          end if;
        elsif not public.is_admin() then
          raise exception 'only admins may change roles' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;

  if tg_op = 'INSERT' then
    if v_api then
      new.university_status := case when new.university_id is null then 'none' else 'approved' end;
      new.university_reviewed_at := null;
      new.university_reviewed_by := null;
      new.university_review_note := null;
    elsif new.university_id is not null and new.university_status = 'none' then
      new.university_status := 'approved';
    end if;
  else
    if v_api and (new.university_status, new.university_reviewed_at, new.university_reviewed_by, new.university_review_note)
        is distinct from (old.university_status, old.university_reviewed_at, old.university_reviewed_by, old.university_review_note) then
      raise exception 'university verification is set by staff review only' using errcode = '42501';
    end if;
    if new.university_id is distinct from old.university_id and new.university_status is not distinct from old.university_status
       and old.university_status <> 'rejected' then
      new.university_status := case when new.university_id is null then 'none' else 'approved' end;
      new.university_reviewed_at := null;
      new.university_reviewed_by := null;
      new.university_review_note := null;
    end if;
  end if;
  return new;
end $$;

-- Existing claims waiting for review are approved; 'rejected' rows are untouched.
update public.profiles set university_status = 'approved' where university_status = 'pending';

-- ---------------------------------------------------------------- campus visible by default
-- Only the default changes: existing false values predate or follow explicit user choice (set_campus_discoverable) and are kept.
alter table public.profiles alter column campus_discoverable set default true;

-- campus_profile / search_campus now also return the photo and specialty, but only for self or discoverable users.
-- Bodies as in 20260101005600 otherwise.
create or replace function public.campus_profile(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  pr record;
  v_full boolean;
  v_uni uuid;
begin
  select p.id, p.display_name, p.username, p.bio, p.avatar_url, p.major_id, p.university_id, p.university_status, p.campus_discoverable into pr
  from public.profiles p where p.id = p_user;
  if not found or public.campus_blocked(v_uid, p_user) then
    return null;
  end if;
  v_full := p_user = v_uid or pr.campus_discoverable;
  v_uni := case when p_user = v_uid or pr.university_status = 'approved' then pr.university_id end;
  return jsonb_build_object('id', pr.id, 'display_name', pr.display_name, 'username', pr.username,
    'university_id', v_uni, 'university_name', (select u.name from public.universities u where u.id = v_uni),
    'is_self', p_user = v_uid, 'discoverable', pr.campus_discoverable,
    'bio', case when v_full then pr.bio end,
    'avatar_url', case when v_full then pr.avatar_url end,
    'major_name', case when v_full then (select m.name from public.majors m where m.id = pr.major_id) end,
    'follower_count', case when v_full then (select count(*) from public.follows f where f.followee_id = p_user) end,
    'following_count', case when v_full then (select count(*) from public.follows f where f.follower_id = p_user) end,
    'post_count', case when v_full then (select count(*) from public.posts x
        where x.author_id = p_user and not x.is_anonymous and x.deleted_at is null and public.community_is_public(x.community_id)) end,
    'is_following', exists (select 1 from public.follows f where f.follower_id = v_uid and f.followee_id = p_user));
end $$;

create or replace function public.search_campus(p_q text, p_limit integer default 10) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_q text := btrim(coalesce(p_q, ''));
  v_pat text;
  v_lim integer := least(greatest(coalesce(p_limit, 10), 1), 25);
begin
  if length(v_q) < 2 or length(v_q) > 100 then
    return jsonb_build_object('communities', '[]'::jsonb, 'posts', '[]'::jsonb, 'people', '[]'::jsonb);
  end if;
  v_pat := '%' || public.campus_like_escape(v_q) || '%';
  return jsonb_build_object(
    'communities', coalesce((select jsonb_agg(to_jsonb(x)) from (
        select c.id, c.name, c.kind, c.visibility::text as visibility, c.description
        from public.communities c
        left join public.memberships mm on mm.community_id = c.id and mm.user_id = v_uid
        where c.name ilike v_pat and coalesce(mm.status::text, '') <> 'banned'
          and (c.visibility = 'public' or c.kind <> 'group' or mm.status = 'active')
        order by c.name limit v_lim) x), '[]'::jsonb),
    'posts', coalesce((select jsonb_agg(to_jsonb(x)) from (
        select p.id, p.title, p.kind::text as kind, p.community_id, c.name as community_name, p.created_at, left(p.body, 140) as snippet
        from public.posts p join public.communities c on c.id = p.community_id
        where (p.title ilike v_pat or p.body ilike v_pat) and public.campus_post_visible(p.id)
        order by p.created_at desc, p.id limit v_lim) x), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(to_jsonb(x)) from (
        select pr.id, pr.display_name, pr.username, pr.avatar_url,
               (select u.name from public.universities u where u.id = pr.university_id and pr.university_status = 'approved') as university_name,
               (select m.name from public.majors m where m.id = pr.major_id) as major_name
        from public.profiles pr
        where pr.campus_discoverable and pr.id <> v_uid and (pr.display_name ilike v_pat or pr.username ilike v_pat)
          and not public.campus_blocked(v_uid, pr.id)
        order by pr.display_name, pr.id limit v_lim) x), '[]'::jsonb));
end $$;
