-- STUDY PARTNER MATCHING (opt-in) + COMMUNITY ANNOUNCEMENTS. Postgres 15 syntax only.
--  * study_partner_profiles is reachable ONLY through SECURITY DEFINER RPCs (no client grants, deny-all RLS).
--  * sp_matches needs the caller's own ACTIVE profile; it hides blocked pairs (both ways), non-discoverable and suspended users.
--  * "Connect" is a DM: the client calls dm_open_thread + dm_send (no connect RPC here).
--  * Announcements: posts.is_announcement/pinned_until are set only by post_set_announcement (community owner/moderator or staff);
--    a trigger stops authors from setting them through direct post inserts/updates. No member notification (spam risk).
--  * community_feed (via campus_feed) lists active pinned announcements first, on the first page only.

-- ---------------------------------------------------------------- study partner table
create table public.study_partner_profiles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default true,
  subjects text[] not null check (cardinality(subjects) between 1 and 8),
  goals text not null default '' check (length(goals) <= 500),
  availability text[] not null default '{}' check (availability <@ array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']::text[]),
  mode text not null default 'both' check (mode in ('online', 'in_person', 'both')),
  level text check (level in ('beginner', 'intermediate', 'advanced')),
  updated_at timestamptz not null default public.now_utc()
);
create index study_partner_active_idx on public.study_partner_profiles(active) where active;
alter table public.study_partner_profiles enable row level security;
revoke all on public.study_partner_profiles from anon, authenticated;
create policy study_partner_profiles_none on public.study_partner_profiles for select to authenticated using (false);

-- ---------------------------------------------------------------- study partner RPCs
create function public.sp_upsert_profile(p_subjects text[], p_goals text, p_availability text[], p_mode text, p_level text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_subjects text[];
  v_avail text[] := coalesce(p_availability, '{}');
  s text;
begin
  select coalesce(array_agg(distinct lower(btrim(x))), '{}') into v_subjects from unnest(coalesce(p_subjects, '{}')) x where x is not null;
  if cardinality(v_subjects) not between 1 and 8 or cardinality(coalesce(p_subjects, '{}')) > 16
     or length(coalesce(p_goals, '')) > 500 or p_mode is null then
    raise exception 'invalid study partner profile' using errcode = '22023';
  end if;
  foreach s in array v_subjects loop
    if length(s) not between 2 and 60 then
      raise exception 'invalid subject' using errcode = '22023';
    end if;
    perform public.campus_assert_text(s, 'subject');
  end loop;
  perform public.campus_assert_text(p_goals, 'goals');
  perform public.campus_rate_check('sp_profile', interval '1 day', 20);
  -- mode / level / availability are validated by the table's check constraints
  insert into public.study_partner_profiles (user_id, active, subjects, goals, availability, mode, level)
  values (v_uid, true, v_subjects, btrim(coalesce(p_goals, '')), v_avail, p_mode, p_level)
  on conflict (user_id) do update set active = true, subjects = excluded.subjects, goals = excluded.goals,
    availability = excluded.availability, mode = excluded.mode, level = excluded.level, updated_at = public.now_utc();
end $$;

create function public.sp_set_active(p_active boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_active is null then
    raise exception 'invalid value' using errcode = '22023';
  end if;
  update public.study_partner_profiles set active = p_active, updated_at = public.now_utc() where user_id = public.campus_uid();
  if not found then
    raise exception 'not available' using errcode = 'P0002';
  end if;
end $$;

create function public.sp_get_mine() returns setof public.study_partner_profiles
language sql stable security definer set search_path = public, pg_temp as $$
  select * from public.study_partner_profiles where user_id = public.campus_uid()
$$;

create function public.sp_matches(p_limit integer default 20)
returns table (user_id uuid, display_name text, avatar_url text, university_name text, major_name text,
               shared_subjects text[], score integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_uid uuid := public.campus_uid();
  me public.study_partner_profiles;
  v_uni uuid;
  v_major uuid;
begin
  select * into me from public.study_partner_profiles spp where spp.user_id = v_uid and spp.active;
  if not found then
    return; -- opt-in required
  end if;
  select p.university_id, p.major_id into v_uni, v_major from public.profiles p where p.id = v_uid;
  return query
  select o.user_id, pr.display_name, pr.avatar_url,
    case when pr.university_status::text = 'approved' then u.name end, m.name, sh.arr, sc.score
  from public.study_partner_profiles o
  join public.profiles pr on pr.id = o.user_id
  left join public.universities u on u.id = pr.university_id
  left join public.majors m on m.id = pr.major_id
  cross join lateral (select coalesce(array_agg(z.s order by z.s), '{}'::text[]) as arr
                      from (select distinct x as s from unnest(me.subjects) x where x = any(o.subjects)) z) sh
  cross join lateral (select (3 * cardinality(sh.arr)
      + case when v_uni is not null and v_uni = pr.university_id and pr.university_status::text = 'approved' then 2 else 0 end
      + case when v_major is not null and v_major = pr.major_id then 1 else 0 end
      + case when me.availability && o.availability then 1 else 0 end
      + case when me.mode = 'both' or o.mode = 'both' or me.mode = o.mode then 1 else 0 end)::integer as score) sc
  where o.active and o.user_id <> v_uid and pr.campus_discoverable
    and not public.campus_blocked(v_uid, o.user_id)
    and not exists (select 1 from public.account_suspensions x where x.user_id = o.user_id)
    and (cardinality(sh.arr) > 0 or (v_major is not null and v_major = pr.major_id))
  order by sc.score desc, o.updated_at desc, o.user_id
  limit least(greatest(coalesce(p_limit, 20), 1), 50);
end $$;

-- ---------------------------------------------------------------- announcements
alter table public.posts add column is_announcement boolean not null default false;
alter table public.posts add column pinned_until timestamptz;

-- API roles cannot set announcement fields directly; post_set_announcement runs as the function owner.
create function public.campus_posts_announce_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.is_announcement := false;
      new.pinned_until := null;
    else
      new.is_announcement := old.is_announcement;
      new.pinned_until := old.pinned_until;
    end if;
  end if;
  return new;
end $$;
create trigger posts_b_announce before insert or update on public.posts
  for each row execute function public.campus_posts_announce_guard();

create function public.post_set_announcement(p_post uuid, p_on boolean, p_pin_days integer default 7) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_community uuid;
  v_staff boolean;
begin
  perform public.campus_uid();
  if p_on is null or p_pin_days is null or p_pin_days not between 0 and 30 then
    raise exception 'invalid announcement' using errcode = '22023';
  end if;
  select community_id into v_community from public.posts where id = p_post and deleted_at is null;
  if not found then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  v_staff := not public.is_community_mod(v_community);
  if v_staff and not public.is_moderator() then
    raise exception 'moderator privileges required' using errcode = '42501';
  end if;
  if v_staff then -- staff acting outside a community role are audited
    insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (auth.uid(), case when p_on then 'post.announce' else 'post.unannounce' end, 'post', p_post::text,
            jsonb_build_object('community_id', v_community, 'pin_days', p_pin_days));
  end if;
  update public.posts set is_announcement = p_on,
    pinned_until = case when p_on then public.now_utc() + make_interval(days => p_pin_days) end
  where id = p_post;
end $$;

-- ---------------------------------------------------------------- feed: row type + card + campus_feed (otherwise as 20260101004400)
-- create or replace keeps the existing grants of campus_post_card / campus_feed (service_role only, see 20260101004900).
alter type public.campus_post_row add attribute is_announcement boolean;
alter type public.campus_post_row add attribute pinned_until timestamptz;

create or replace function public.campus_post_card(p_post uuid) returns setof public.campus_post_row
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, p.community_id, c.name, p.kind::text, p.title, p.body, p.language, p.is_anonymous,
    p.author_id, pr.display_name, pr.username,
    (coalesce(p.author_id = auth.uid(), false) or public.owns_anon_post(p.id)),
    p.created_at, p.edited_at,
    (select count(*)::integer from public.comments x where x.post_id = p.id and x.deleted_at is null),
    (select count(*)::integer from public.reactions r where r.post_id = p.id and r.kind = 'like'),
    (select count(*)::integer from public.reactions r where r.post_id = p.id and r.kind = 'helpful'),
    exists (select 1 from public.reactions r where r.post_id = p.id and r.kind = 'like' and r.user_id = auth.uid()),
    p.accepted_comment_id,
    (public.is_community_mod(p.community_id) or public.is_moderator()),
    p.is_announcement, p.pinned_until
  from public.posts p
  join public.communities c on c.id = p.community_id
  left join public.profiles pr on pr.id = p.author_id
  where p.id = p_post
$$;

-- Community scope, first page only: active pinned announcements come first (later pages skip them: cursor stays created_at + id).
create or replace function public.campus_feed(p_scope text, p_community uuid, p_author uuid, p_limit integer,
  p_before_ts timestamptz, p_before_id uuid, p_language text, p_kind text) returns setof public.campus_post_row
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  if p_language is not null and p_language not in ('az', 'tr', 'en', 'ru') then
    raise exception 'invalid language' using errcode = '22023';
  end if;
  if p_kind is not null and p_kind not in ('post', 'question') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;
  return query
  select c.* from (
    select p.id, p.created_at, pn.pin
    from public.posts p
    -- at most 3 pinned announcements (newest first) are pinned; the rest sort normally, so the cursor never skips them
    cross join lateral (select coalesce(p_scope = 'community' and p.is_announcement and p.pinned_until > public.now_utc()
      and (select count(*) from public.posts q where q.community_id = p.community_id and q.deleted_at is null
             and q.is_announcement and q.pinned_until > public.now_utc()
             and (q.created_at, q.id) > (p.created_at, p.id)) < 3, false) as pin) pn
    where p.deleted_at is null
      and (p_language is null or p.language = p_language)
      and (p_kind is null or p.kind::text = p_kind)
      and (p_before_ts is null or p.created_at < p_before_ts
           or (p_before_id is not null and p.created_at = p_before_ts and p.id < p_before_id))
      and (p_before_ts is null or not pn.pin)
      and not exists (select 1 from public.blocks b
                      where (b.blocker_id = v_uid and b.blocked_id = p.author_id) or (b.blocker_id = p.author_id and b.blocked_id = v_uid))
      and case p_scope
        when 'home' then
          p.community_id in (select m.community_id from public.memberships m where m.user_id = v_uid and m.status = 'active')
          or (p.author_id in (select f.followee_id from public.follows f where f.follower_id = v_uid)
              and public.community_is_public(p.community_id))
        when 'community' then
          p.community_id = p_community and (public.community_is_public(p.community_id) or public.is_member(p.community_id))
        else
          p.author_id = p_author and not p.is_anonymous and public.community_is_public(p.community_id)
      end
    order by pn.pin desc, p.created_at desc, p.id desc
    limit v_lim
  ) b
  cross join lateral public.campus_post_card(b.id) c
  order by b.pin desc, b.created_at desc, b.id desc;
end $$;

-- ---------------------------------------------------------------- privileges
revoke all on function public.campus_posts_announce_guard() from public, anon, authenticated;
revoke all on function public.sp_upsert_profile(text[], text, text[], text, text), public.sp_set_active(boolean),
  public.sp_get_mine(), public.sp_matches(integer), public.post_set_announcement(uuid, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.sp_upsert_profile(text[], text, text[], text, text), public.sp_set_active(boolean),
  public.sp_get_mine(), public.sp_matches(integer), public.post_set_announcement(uuid, boolean, integer)
  to authenticated, service_role;
