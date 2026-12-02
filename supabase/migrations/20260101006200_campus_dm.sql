-- CAMPUS DIRECT MESSAGES (student-to-student): message requests, block, mute, report. Postgres 15 syntax only.
--  * Separate from public.conversations / public.messages (those are the AI chat).
--  * Tables are reachable ONLY through SECURITY DEFINER RPCs (no client grants, deny-all RLS). Staff get no read access;
--    a reported message is copied into reports.snapshot so moderation never needs the DM tables.
--  * Blocked / missing / suspended targets all raise the same generic 'not available' (P0002) so blocks are not revealed.
--  * Mute, read state and hide are per participant and never exposed to the other side.
--  * listing_id has no FK yet: a later marketplace migration adds it.
--  * Notification copy (az/tr/en/ru) is hand-written by a non-native author: NATIVE-SPEAKER REVIEW REQUIRED before launch.

-- ---------------------------------------------------------------- tables
create table public.dm_threads (
  id uuid primary key default gen_random_uuid(),
  user_lo uuid not null references public.profiles(id) on delete cascade,
  user_hi uuid not null references public.profiles(id) on delete cascade,
  listing_id uuid,
  initiator_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'request' check (status in ('request', 'accepted', 'declined')),
  last_message_at timestamptz not null default public.now_utc(),
  created_at timestamptz not null default public.now_utc(),
  check (user_lo < user_hi)
);
create unique index dm_threads_pair_key on public.dm_threads(user_lo, user_hi) where listing_id is null;
create unique index dm_threads_pair_listing_key on public.dm_threads(user_lo, user_hi, listing_id) where listing_id is not null;
create index dm_threads_hi_idx on public.dm_threads(user_hi);

create table public.dm_participants (
  thread_id uuid not null references public.dm_threads(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  muted boolean not null default false,
  last_read_at timestamptz,
  hidden_at timestamptz,
  primary key (thread_id, user_id)
);
create index dm_participants_user_idx on public.dm_participants(user_id);

create table public.dm_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.dm_threads(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default public.now_utc(),
  deleted_at timestamptz
);
create index dm_messages_thread_idx on public.dm_messages(thread_id, created_at desc);

alter table public.dm_threads enable row level security;
alter table public.dm_participants enable row level security;
alter table public.dm_messages enable row level security;
revoke all on public.dm_threads, public.dm_participants, public.dm_messages from anon, authenticated;
create policy dm_threads_none on public.dm_threads for select to authenticated using (false);
create policy dm_participants_none on public.dm_participants for select to authenticated using (false);
create policy dm_messages_none on public.dm_messages for select to authenticated using (false);

-- ---------------------------------------------------------------- reports: DM message target
alter table public.reports add column dm_message_id uuid references public.dm_messages(id) on delete set null;
alter table public.reports add column snapshot text check (snapshot is null or length(snapshot) <= 4000);
alter table public.reports drop constraint reports_one_target;
-- A dm report whose message row is later hard-deleted (account purge) keeps its snapshot, so the target may become null.
alter table public.reports add constraint reports_one_target
  check (num_nonnulls(post_id, comment_id, resource_id, reported_user_id, community_id, dm_message_id) = 1
         or (dm_message_id is null and snapshot is not null and num_nonnulls(post_id, comment_id, resource_id, reported_user_id, community_id) = 0));
create unique index reports_open_dm_unique on public.reports(reporter_id, dm_message_id)
  where status = 'open' and dm_message_id is not null;

-- Direct inserts must not forge DM targets or snapshots: those rows come only from report_content (SECURITY DEFINER).
drop policy reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (reporter_id = (select auth.uid()) and status = 'open' and handled_by is null
              and (post_id is null or public.can_view_post(post_id))
              and (comment_id is null or public.can_view_comment(comment_id))
              and (resource_id is null or public.can_view_resource(resource_id))
              and dm_message_id is null and snapshot is null);

-- ---------------------------------------------------------------- notification templates (NEEDS NATIVE REVIEW)
insert into public.notification_templates (key, locale, title, body) values
  ('dm_request', 'az', 'Yeni mesaj sorğusu', '{name} sizə mesaj göndərmək istəyir.'),
  ('dm_request', 'tr', 'Yeni mesaj isteği', '{name} size mesaj göndermek istiyor.'),
  ('dm_request', 'en', 'New message request', '{name} wants to message you.'),
  ('dm_request', 'ru', 'Новый запрос на переписку', '{name} хочет написать вам.'),
  ('dm_message', 'az', 'Yeni mesaj', '{name} sizə mesaj yazdı.'),
  ('dm_message', 'tr', 'Yeni mesaj', '{name} size mesaj yazdı.'),
  ('dm_message', 'en', 'New message', '{name} sent you a message.'),
  ('dm_message', 'ru', 'Новое сообщение', '{name} отправил(а) вам сообщение.')
on conflict (key, locale) do nothing;

-- ---------------------------------------------------------------- helpers
-- Thread row for a participant caller; raises the generic error for non-participants and blocked pairs.
create function public.dm_thread_for(p_thread uuid, p_uid uuid, p_lock boolean default false) returns public.dm_threads
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.dm_threads;
begin
  if p_lock then
    select * into t from public.dm_threads where id = p_thread for update;
  else
    select * into t from public.dm_threads where id = p_thread;
  end if;
  if not found or p_uid not in (t.user_lo, t.user_hi)
     or public.campus_blocked(t.user_lo, t.user_hi) then
    raise exception 'not available' using errcode = 'P0002';
  end if;
  return t;
end $$;

-- ---------------------------------------------------------------- RPCs
create function public.dm_open_thread(p_user uuid, p_listing uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_lo uuid := least(v_uid, p_user);
  v_hi uuid := greatest(v_uid, p_user);
  v_id uuid;
begin
  if p_user is null or p_user = v_uid then
    raise exception 'invalid user' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_user)
     or exists (select 1 from public.account_suspensions where user_id = p_user)
     or public.campus_blocked(v_uid, p_user) then
    raise exception 'not available' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dm:' || v_lo::text || v_hi::text, 0));
  select id into v_id from public.dm_threads
  where user_lo = v_lo and user_hi = v_hi and listing_id is not distinct from p_listing;
  if found then
    update public.dm_participants set hidden_at = null where thread_id = v_id and user_id = v_uid;
    return v_id; -- a declined thread stays declined
  end if;
  -- anti-spam: 3 distinct reporters of this sender's messages within 7 days block new threads
  if (select count(distinct r.reporter_id) from public.reports r join public.dm_messages m on m.id = r.dm_message_id
      where m.sender_id = v_uid and r.status::text <> 'dismissed' and r.created_at > public.now_utc() - interval '7 days') >= 3 then
    raise exception 'temporarily restricted' using errcode = '42501';
  end if;
  perform public.campus_rate_check('dm_thread', interval '1 day', 30);
  insert into public.dm_threads (user_lo, user_hi, listing_id, initiator_id) values (v_lo, v_hi, p_listing, v_uid) returning id into v_id;
  insert into public.dm_participants (thread_id, user_id) values (v_id, v_lo), (v_id, v_hi);
  return v_id;
end $$;

create function public.dm_send(p_thread uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  t public.dm_threads;
  v_other uuid;
  v_id uuid;
  v_key text := 'dm_message';
begin
  t := public.dm_thread_for(p_thread, v_uid, true);
  v_other := case when v_uid = t.user_lo then t.user_hi else t.user_lo end;
  if t.status = 'declined' then
    raise exception 'request declined' using errcode = '42501';
  end if;
  if p_body is null or length(btrim(p_body)) not between 1 and 4000 then
    raise exception 'invalid body' using errcode = '22023';
  end if;
  perform public.campus_assert_text(p_body, 'body');
  if t.status = 'request' then
    if v_uid = t.initiator_id then
      if (select count(*) from public.dm_messages where thread_id = t.id and sender_id = v_uid) >= 3 then
        raise exception 'request pending' using errcode = '55000';
      end if;
      v_key := 'dm_request';
    else
      update public.dm_threads set status = 'accepted' where id = t.id; -- replying accepts
    end if;
  end if;
  perform public.campus_rate_check('dm_send', interval '1 minute', 20, md5(p_thread::text || p_body));
  insert into public.dm_messages (thread_id, sender_id, body) values (t.id, v_uid, btrim(p_body)) returning id into v_id;
  update public.dm_threads set last_message_at = public.now_utc() where id = t.id;
  update public.dm_participants set hidden_at = null where thread_id = t.id and hidden_at is not null;
  if not exists (select 1 from public.dm_participants where thread_id = t.id and user_id = v_other and muted)
     and not exists (select 1 from public.notifications n where n.user_id = v_other and n.template_key in ('dm_request', 'dm_message')
       and n.read_at is null and n.params ->> 'thread_id' = t.id::text) then
    perform public.campus_notify(v_other, v_key,
      jsonb_build_object('name', public.campus_display_name(v_uid), 'user_id', v_uid, 'thread_id', t.id));
  end if;
  return v_id;
end $$;

create function public.dm_respond(p_thread uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  t public.dm_threads;
begin
  t := public.dm_thread_for(p_thread, v_uid, true);
  if p_accept is null or t.initiator_id = v_uid or t.status <> 'request' then
    raise exception 'cannot respond' using errcode = '55000';
  end if;
  update public.dm_threads set status = case when p_accept then 'accepted' else 'declined' end where id = t.id;
end $$;

create function public.dm_set_muted(p_thread uuid, p_muted boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
begin
  perform public.dm_thread_for(p_thread, v_uid);
  update public.dm_participants set muted = coalesce(p_muted, false) where thread_id = p_thread and user_id = v_uid;
end $$;

create function public.dm_mark_read(p_thread uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
begin
  perform public.dm_thread_for(p_thread, v_uid);
  update public.dm_participants set last_read_at = public.now_utc() where thread_id = p_thread and user_id = v_uid;
  delete from public.notifications where user_id = v_uid and template_key in ('dm_request', 'dm_message')
    and read_at is null and params ->> 'thread_id' = p_thread::text;
end $$;

create function public.dm_hide_thread(p_thread uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
begin
  perform public.dm_thread_for(p_thread, v_uid);
  update public.dm_participants set hidden_at = public.now_utc() where thread_id = p_thread and user_id = v_uid;
end $$;

create function public.dm_delete_message(p_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
begin
  update public.dm_messages set deleted_at = public.now_utc() where id = p_id and sender_id = v_uid and deleted_at is null;
  if not found then
    raise exception 'not available' using errcode = 'P0002';
  end if;
  return true;
end $$;

create function public.dm_list_threads(p_limit integer default 30, p_before timestamptz default null)
returns table (thread_id uuid, other_id uuid, other_name text, other_username text, other_avatar_url text, status text,
               is_initiator boolean, muted boolean, listing_id uuid, last_message text, last_message_at timestamptz, unread_count bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_uid uuid := public.campus_uid();
begin
  return query
  select t.id, o.id, o.display_name, o.username, case when o.campus_discoverable then o.avatar_url end,
    t.status, t.initiator_id = v_uid, me.muted, t.listing_id, lm.body, t.last_message_at,
    (select count(*) from public.dm_messages x where x.thread_id = t.id and x.sender_id <> v_uid and x.deleted_at is null
       and (me.last_read_at is null or x.created_at > me.last_read_at))
  from public.dm_participants me
  join public.dm_threads t on t.id = me.thread_id
  join public.profiles o on o.id = case when v_uid = t.user_lo then t.user_hi else t.user_lo end
  left join lateral (select case when m.deleted_at is null then left(m.body, 120) end as body
                     from public.dm_messages m where m.thread_id = t.id order by m.created_at desc, m.id desc limit 1) lm on true
  where me.user_id = v_uid and me.hidden_at is null
    and not public.campus_blocked(t.user_lo, t.user_hi)
    and (t.initiator_id = v_uid or exists (select 1 from public.dm_messages y where y.thread_id = t.id)) -- no empty requests for the recipient
    and (p_before is null or t.last_message_at < p_before)
  order by t.last_message_at desc, t.id
  limit least(greatest(coalesce(p_limit, 30), 1), 100);
end $$;

create function public.dm_list_messages(p_thread uuid, p_limit integer default 50, p_before timestamptz default null)
returns table (id uuid, sender_id uuid, is_mine boolean, body text, created_at timestamptz, deleted_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_uid uuid := public.campus_uid();
begin
  perform public.dm_thread_for(p_thread, v_uid);
  return query
  select m.id, m.sender_id, m.sender_id = v_uid, case when m.deleted_at is null then m.body end, m.created_at, m.deleted_at
  from public.dm_messages m
  where m.thread_id = p_thread and (p_before is null or m.created_at < p_before)
  order by m.created_at desc, m.id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
end $$;

create function public.dm_unread_total() returns integer
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
begin
  return (select count(*)::integer from public.dm_participants me
    join public.dm_threads t on t.id = me.thread_id
    join public.dm_messages x on x.thread_id = t.id
    where me.user_id = v_uid and me.hidden_at is null and not public.campus_blocked(t.user_lo, t.user_hi)
      and x.sender_id <> v_uid and x.deleted_at is null and (me.last_read_at is null or x.created_at > me.last_read_at));
end $$;

-- ---------------------------------------------------------------- report_content: adds kind 'dm_message' (otherwise as 20260101004400)
create or replace function public.report_content(p_kind text, p_id uuid, p_category text, p_details text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_reason text := coalesce(nullif(btrim(p_details), ''), p_category);
  v_id uuid;
  m record;
begin
  if p_kind not in ('post', 'comment', 'user', 'community', 'dm_message')
     or p_category is null or p_category not in ('spam', 'harassment', 'hate', 'misinformation', 'inappropriate', 'other')
     or length(v_reason) not between 3 and 2000 then
    raise exception 'invalid report' using errcode = '22023';
  end if;
  perform public.campus_assert_text(p_details, 'details');
  perform public.campus_rate_check('report', interval '1 day', 20);
  if p_kind = 'post' then
    if not public.campus_post_visible(p_id) then
      raise exception 'not found' using errcode = 'P0002';
    end if;
    if public.owns_anon_post(p_id) or exists (select 1 from public.posts where id = p_id and author_id = v_uid) then
      raise exception 'you cannot report your own content' using errcode = '22023';
    end if;
    insert into public.reports (reporter_id, post_id, category, reason) values (v_uid, p_id, p_category, v_reason) returning id into v_id;
  elsif p_kind = 'comment' then
    if not public.can_view_comment(p_id) or not exists (select 1 from public.comments where id = p_id and deleted_at is null) then
      raise exception 'not found' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.comments where id = p_id and author_id = v_uid) then
      raise exception 'you cannot report your own content' using errcode = '22023';
    end if;
    insert into public.reports (reporter_id, comment_id, category, reason) values (v_uid, p_id, p_category, v_reason) returning id into v_id;
  elsif p_kind = 'user' then
    if p_id = v_uid or not exists (select 1 from public.profiles where id = p_id) then
      raise exception 'invalid user' using errcode = '22023';
    end if;
    insert into public.reports (reporter_id, reported_user_id, category, reason) values (v_uid, p_id, p_category, v_reason) returning id into v_id;
  elsif p_kind = 'dm_message' then
    select dm.id, dm.sender_id, dm.body into m from public.dm_messages dm
    join public.dm_threads t on t.id = dm.thread_id
    where dm.id = p_id and v_uid in (t.user_lo, t.user_hi);
    if not found then
      raise exception 'not found' using errcode = 'P0002';
    end if;
    if m.sender_id = v_uid then
      raise exception 'you cannot report your own content' using errcode = '22023';
    end if;
    insert into public.reports (reporter_id, dm_message_id, snapshot, category, reason)
    values (v_uid, p_id, m.body, p_category, v_reason) returning id into v_id;
  else
    if not public.campus_community_visible(p_id) and not exists (select 1 from public.communities where id = p_id and kind <> 'group') then
      raise exception 'not found' using errcode = 'P0002';
    end if;
    insert into public.reports (reporter_id, community_id, category, reason) values (v_uid, p_id, p_category, v_reason) returning id into v_id;
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'you already have an open report for this item' using errcode = '23505';
end $$;

-- ---------------------------------------------------------------- admin_reports_queue: adds dm_message target + snapshot
-- Staff see only the report-time snapshot; the DM tables stay unreadable. community_resolve_report already rejects
-- reports without a post/comment community ('report not found'); admin_moderate_content only takes post/comment/resource/event.
drop function public.admin_reports_queue(text, integer, integer);
create function public.admin_reports_queue(p_status text default 'open', p_limit integer default 25, p_offset integer default 0)
returns table (report_id uuid, target_kind text, target_id uuid, category text, reason text, status text,
               created_at timestamptz, excerpt text, total bigint, snapshot text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  if not public.is_moderator() then
    raise exception 'moderator privileges required' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('open', 'reviewing', 'actioned', 'dismissed') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  return query
  select r.id,
    case when r.post_id is not null then 'post' when r.comment_id is not null then 'comment'
         when r.resource_id is not null then 'resource' when r.reported_user_id is not null then 'user'
         when r.community_id is not null then 'community' else 'dm_message' end,
    coalesce(r.post_id, r.comment_id, r.resource_id, r.reported_user_id, r.community_id, r.dm_message_id),
    r.category, r.reason, r.status::text, r.created_at,
    left(coalesce(p.title || ': ' || p.body, c.body, res.title, pu.display_name, com.name, r.snapshot, ''), 300),
    count(*) over (), r.snapshot
  from public.reports r
  left join public.posts p on p.id = r.post_id
  left join public.comments c on c.id = r.comment_id
  left join public.resources res on res.id = r.resource_id
  left join public.profiles pu on pu.id = r.reported_user_id
  left join public.communities com on com.id = r.community_id
  where r.status::text = p_status
  order by r.created_at, r.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- ---------------------------------------------------------------- privileges
revoke all on function public.dm_thread_for(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.dm_open_thread(uuid, uuid), public.dm_send(uuid, text), public.dm_respond(uuid, boolean),
  public.dm_set_muted(uuid, boolean), public.dm_mark_read(uuid), public.dm_hide_thread(uuid), public.dm_delete_message(uuid),
  public.dm_list_threads(integer, timestamptz), public.dm_list_messages(uuid, integer, timestamptz), public.dm_unread_total(),
  public.admin_reports_queue(text, integer, integer) from public, anon, authenticated;
grant execute on function public.dm_open_thread(uuid, uuid), public.dm_send(uuid, text), public.dm_respond(uuid, boolean),
  public.dm_set_muted(uuid, boolean), public.dm_mark_read(uuid), public.dm_hide_thread(uuid), public.dm_delete_message(uuid),
  public.dm_list_threads(integer, timestamptz), public.dm_list_messages(uuid, integer, timestamptz), public.dm_unread_total(),
  public.admin_reports_queue(text, integer, integer) to authenticated, service_role;
