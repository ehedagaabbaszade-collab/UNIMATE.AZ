-- Admin review of user-added (custom) universities and majors (open_university, 2026-12-02).
-- Staff can approve a custom row as canonical (visible to everyone), merge it into an existing canonical row (all references are
-- re-pointed, the custom row is kept as 'merged'), or reject it (users keep their own profile value; others no longer see the
-- name on campus). Forward-only. ROLLBACK: drop the two admin_*_custom_academic functions, drop columns review_status /
-- merged_into from universities and majors, re-create campus_profile / search_campus from 20260101005900.

alter table public.universities add column review_status text check (review_status in ('merged', 'rejected')),
  add column merged_into uuid references public.universities(id) on delete set null;
alter table public.majors add column review_status text check (review_status in ('merged', 'rejected')),
  add column merged_into uuid references public.majors(id) on delete set null;
create index universities_merged_into_fk_idx on public.universities (merged_into);
create index majors_merged_into_fk_idx on public.majors (merged_into);

create function public.admin_list_custom_academic(p_entity text default null, p_state text default 'pending',
  p_limit integer default 25, p_offset integer default 0)
returns table (entity text, id uuid, name text, parent_name text, creator_count bigint, first_creator text,
               created_at timestamptz, profile_count bigint, review_status text, merged_into uuid, total bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_admin() then
    raise exception 'admin privileges required' using errcode = '42501';
  end if;
  if p_entity is not null and p_entity not in ('university', 'major') then
    raise exception 'entity must be university|major' using errcode = '22023';
  end if;
  if p_state is null or p_state not in ('pending', 'merged', 'rejected') then
    raise exception 'state must be pending|merged|rejected' using errcode = '22023';
  end if;
  return query
  with c as (
    select 'university'::text as entity, u.id, u.name, null::text as parent_name, u.review_status, u.merged_into,
           (select count(*) from public.profiles p where p.university_id = u.id) as profile_count
    from public.universities u where u.is_custom and (u.review_status is not distinct from nullif(p_state, 'pending'))
    union all
    select 'major', m.id, m.name, f.name || ' / ' || un.name, m.review_status, m.merged_into,
           (select count(*) from public.profiles p where p.major_id = m.id)
    from public.majors m join public.faculties f on f.id = m.faculty_id join public.universities un on un.id = f.university_id
    where m.is_custom and (m.review_status is not distinct from nullif(p_state, 'pending'))
  )
  select c.entity, c.id, c.name, c.parent_name,
         (select count(*) from public.custom_academic_entries e where e.entity = c.entity and e.entity_id = c.id),
         (select p.display_name from public.custom_academic_entries e join public.profiles p on p.id = e.created_by
           where e.entity = c.entity and e.entity_id = c.id order by e.created_at, e.created_by limit 1),
         (select min(e.created_at) from public.custom_academic_entries e where e.entity = c.entity and e.entity_id = c.id),
         c.profile_count, c.review_status, c.merged_into, count(*) over ()
  from c
  where p_entity is null or c.entity = p_entity
  order by 7 desc nulls last, c.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- Internal: re-point every single-column FK that references p_tbl(p_from) to p_to (profiles, courses, resources, ...).
-- A referencing row that would violate a unique key under p_to duplicates one the target already has: it is dropped.
create function public.merge_repoint_fks(p_tbl regclass, p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  fk record;
  r tid;
begin
  for fk in
    select c.conrelid::regclass as t, a.attname as col from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = p_tbl and cardinality(c.conkey) = 1 and c.conrelid <> p_tbl
  loop
    for r in execute format('select ctid from %s where %I = $1', fk.t, fk.col) using p_from loop
      begin
        execute format('update %s set %I = $1 where ctid = $2', fk.t, fk.col) using p_to, r;
      exception when unique_violation then
        execute format('delete from %s where ctid = $1', fk.t) using r;
      end;
    end loop;
  end loop;
end $$;
revoke all on function public.merge_repoint_fks(regclass, uuid, uuid) from public, anon, authenticated, service_role;

-- p_action approve | reject | merge (merge needs p_target: an existing NON-custom row of the same kind).
create function public.admin_review_custom_academic(p_entity text, p_id uuid, p_action text, p_target uuid, p_reason text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_custom boolean;
  v_status text;
  v_tbl regclass;
  dup record;
  dupm record;
begin
  if not public.is_admin() then
    raise exception 'admin privileges required' using errcode = '42501';
  end if;
  perform public.admin_reason_ok(p_reason);
  if p_entity is null or p_entity not in ('university', 'major') or p_action is null or p_action not in ('approve', 'reject', 'merge') then
    raise exception 'invalid entity or action' using errcode = '22023';
  end if;
  v_tbl := case p_entity when 'university' then 'public.universities'::regclass else 'public.majors'::regclass end;
  execute format('select is_custom, review_status from %s where id = $1 for update', v_tbl) into v_custom, v_status using p_id;
  if v_custom is null then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  if not v_custom or v_status = 'merged' then
    raise exception 'entry is not awaiting review' using errcode = '55000';
  end if;

  if p_action = 'approve' then
    if p_entity = 'university' then
      update public.universities set is_custom = false, review_status = null, source = 'admin_verified', updated_at = now() where id = p_id;
    else
      if exists (select 1 from public.majors m join public.faculties f on f.id = m.faculty_id join public.universities u on u.id = f.university_id
                 where m.id = p_id and u.is_custom) then
        raise exception 'approve the university first' using errcode = '55000';
      end if;
      update public.faculties set is_custom = false, updated_at = now()
        where is_custom and id = (select faculty_id from public.majors where id = p_id);
      update public.majors set is_custom = false, review_status = null, updated_at = now() where id = p_id;
    end if;
  elsif p_action = 'reject' then
    execute format('update %s set review_status = ''rejected'' where id = $1', v_tbl) using p_id;
  else
    if p_target is null or p_target = p_id then
      raise exception 'merge target required' using errcode = '22023';
    end if;
    execute format('select is_custom from %s where id = $1', v_tbl) into v_custom using p_target;
    if v_custom is null then
      raise exception 'merge target not found' using errcode = 'P0002';
    end if;
    if v_custom then
      raise exception 'merge target must be a canonical entry' using errcode = '22023';
    end if;
    if p_entity = 'major' and (select f.university_id from public.majors m join public.faculties f on f.id = m.faculty_id where m.id = p_id)
       is distinct from (select f.university_id from public.majors m join public.faculties f on f.id = m.faculty_id where m.id = p_target) then
      raise exception 'merge target must belong to the same university' using errcode = '22023';
    end if;
    if p_entity = 'university' then
      -- Children that would violate a unique key under the target: fold them into the target's row, then drop the duplicate.
      for dup in select f.id as d, t.id as t from public.faculties f join public.faculties t on t.university_id = p_target and t.name = f.name
                 where f.university_id = p_id loop
        for dupm in select m.id as d, t.id as t from public.majors m join public.majors t on t.faculty_id = dup.t and t.name = m.name and t.degree_level = m.degree_level
                    where m.faculty_id = dup.d loop
          perform public.merge_repoint_fks('public.majors'::regclass, dupm.d, dupm.t);
          delete from public.majors where id = dupm.d;
        end loop;
        perform public.merge_repoint_fks('public.faculties'::regclass, dup.d, dup.t);
        delete from public.faculties where id = dup.d;
      end loop;
      for dup in select c.id as d, t.id as t from public.courses c join public.courses t on t.university_id = p_target and t.code = c.code
                 where c.university_id = p_id loop
        perform public.merge_repoint_fks('public.courses'::regclass, dup.d, dup.t);
        delete from public.courses where id = dup.d;
      end loop;
      -- One university community per university: members/posts of the custom one move to the target's, then it is dropped.
      for dup in select c.id as d, t.id as t from public.communities c join public.communities t on t.university_id = p_target and t.kind = 'university'
                 where c.university_id = p_id and c.kind = 'university' loop
        perform public.merge_repoint_fks('public.communities'::regclass, dup.d, dup.t);
        delete from public.communities where id = dup.d;
      end loop;
    end if;
    perform public.merge_repoint_fks(v_tbl, p_id, p_target);
    execute format('update %s set review_status = ''merged'', merged_into = $1 where id = $2', v_tbl) using p_target, p_id;
  end if;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (auth.uid(), 'academic.custom.' || p_action, p_entity, p_id::text,
          jsonb_build_object('reason', btrim(p_reason), 'target', p_target));
  return true;
end $$;

revoke all on function public.admin_list_custom_academic(text, text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_list_custom_academic(text, text, integer, integer) to authenticated, service_role;
revoke all on function public.admin_review_custom_academic(text, uuid, text, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_review_custom_academic(text, uuid, text, uuid, text) to authenticated, service_role;

-- Rejected custom names are hidden from other users on campus (owners still see their own). Bodies as in
-- 20260101005900 plus the review_status = 'rejected' filters.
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
  v_uni := case when p_user = v_uid or (pr.university_status = 'approved' and not exists (
    select 1 from public.universities x where x.id = pr.university_id and x.review_status = 'rejected')) then pr.university_id end;
  return jsonb_build_object('id', pr.id, 'display_name', pr.display_name, 'username', pr.username,
    'university_id', v_uni, 'university_name', (select u.name from public.universities u where u.id = v_uni),
    'is_self', p_user = v_uid, 'discoverable', pr.campus_discoverable,
    'bio', case when v_full then pr.bio end,
    'avatar_url', case when v_full then pr.avatar_url end,
    'major_name', case when v_full then (select m.name from public.majors m where m.id = pr.major_id and (p_user = v_uid or m.review_status is distinct from 'rejected')) end,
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
          and not exists (select 1 from public.universities ru where ru.id = c.university_id and ru.review_status = 'rejected')
          and (c.visibility = 'public' or c.kind <> 'group' or mm.status = 'active')
        order by c.name limit v_lim) x), '[]'::jsonb),
    'posts', coalesce((select jsonb_agg(to_jsonb(x)) from (
        select p.id, p.title, p.kind::text as kind, p.community_id, c.name as community_name, p.created_at, left(p.body, 140) as snippet
        from public.posts p join public.communities c on c.id = p.community_id
        where (p.title ilike v_pat or p.body ilike v_pat) and public.campus_post_visible(p.id)
        order by p.created_at desc, p.id limit v_lim) x), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(to_jsonb(x)) from (
        select pr.id, pr.display_name, pr.username, pr.avatar_url,
               (select u.name from public.universities u where u.id = pr.university_id and pr.university_status = 'approved' and u.review_status is distinct from 'rejected') as university_name,
               (select m.name from public.majors m where m.id = pr.major_id and m.review_status is distinct from 'rejected') as major_name
        from public.profiles pr
        where pr.campus_discoverable and pr.id <> v_uid and (pr.display_name ilike v_pat or pr.username ilike v_pat)
          and not public.campus_blocked(v_uid, pr.id)
        order by pr.display_name, pr.id limit v_lim) x), '[]'::jsonb));
end $$;
