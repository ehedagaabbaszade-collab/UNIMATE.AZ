-- STUDENT MARKETPLACE (buy/sell between students). Postgres 15 syntax only.
--  * listings is reachable ONLY through SECURITY DEFINER RPCs (no client grants, deny-all RLS); every read excludes blocked pairs.
--  * Photos live in the private 'listing-photos' bucket under "<seller uid>/..."; any signed-in student may read them
--    (listings are visible to all signed-in students), only the owner may write. RPCs re-check each stored path.
--  * "Chat with seller" = dm_open_thread(seller, listing): dm_threads.listing_id now has its FK.
--  * 3 distinct reporters hide a listing automatically (status 'hidden') and notify the seller; staff can set any status.
--  * Notification copy (az/tr/en/ru) is hand-written by a non-native author: NATIVE-SPEAKER REVIEW REQUIRED before launch.

-- ---------------------------------------------------------------- table
create table public.listings (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.profiles(id) on delete cascade,
  university_id uuid references public.universities(id) on delete set null,
  title text not null check (length(btrim(title)) between 3 and 120),
  description text not null default '' check (length(description) <= 4000),
  price numeric(10, 2) not null check (price between 0 and 100000),
  currency text not null default 'AZN' check (currency in ('AZN')),
  category text not null check (category in ('books', 'electronics', 'notes', 'furniture', 'clothing', 'tickets', 'services', 'other')),
  condition text check (condition in ('new', 'like_new', 'good', 'fair')),
  photos text[] not null default '{}' check (cardinality(photos) <= 6),
  status text not null default 'active' check (status in ('active', 'sold', 'removed', 'hidden')),
  created_at timestamptz not null default public.now_utc(),
  updated_at timestamptz not null default public.now_utc(),
  sold_at timestamptz
);
create index listings_feed_idx on public.listings(status, created_at desc);
create index listings_seller_idx on public.listings(seller_id);
alter table public.listings enable row level security;
revoke all on public.listings from anon, authenticated;
create policy listings_none on public.listings for select to authenticated using (false);

-- ---------------------------------------------------------------- storage bucket (pattern of 20260101005200_avatars.sql)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('listing-photos', 'listing-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy listing_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'listing-photos');
create policy listing_photos_owner_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = (select auth.uid())::text
              and array_length(storage.foldername(name), 1) = 1);
create policy listing_photos_owner_update on storage.objects for update to authenticated
  using (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = (select auth.uid())::text
              and array_length(storage.foldername(name), 1) = 1);
create policy listing_photos_owner_delete on storage.objects for delete to authenticated
  using (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------------------------------------------------------------- dm_threads.listing_id FK, reports.listing_id
alter table public.dm_threads add constraint dm_threads_listing_fk foreign key (listing_id) references public.listings(id) on delete cascade;

alter table public.reports add column listing_id uuid references public.listings(id) on delete cascade;
alter table public.reports drop constraint reports_one_target;
alter table public.reports add constraint reports_one_target
  check (num_nonnulls(post_id, comment_id, resource_id, reported_user_id, community_id, dm_message_id, listing_id) = 1
         or (dm_message_id is null and listing_id is null and snapshot is not null
             and num_nonnulls(post_id, comment_id, resource_id, reported_user_id, community_id) = 0));
create unique index reports_open_listing_unique on public.reports(reporter_id, listing_id)
  where status = 'open' and listing_id is not null;
create index reports_listing_idx on public.reports(listing_id) where listing_id is not null;

-- ---------------------------------------------------------------- notification templates (NEEDS NATIVE REVIEW)
insert into public.notification_templates (key, locale, title, body) values
  ('listing_hidden', 'az', 'Elanınız gizlədildi', '"{title}" elanı şikayətlər səbəbindən yoxlama üçün gizlədildi.'),
  ('listing_hidden', 'tr', 'İlanınız gizlendi', '"{title}" ilanı şikayetler nedeniyle inceleme için gizlendi.'),
  ('listing_hidden', 'en', 'Your listing was hidden', 'Your listing "{title}" was hidden for review after several reports.'),
  ('listing_hidden', 'ru', 'Ваше объявление скрыто', 'Объявление "{title}" скрыто для проверки из-за жалоб.')
on conflict (key, locale) do nothing;

-- ---------------------------------------------------------------- helpers
-- Every photo path must be exactly "<seller uid>/<file>" (one slash); no traversal.
create function public.listing_check_photos(p_photos text[], p_uid uuid) returns text[]
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  p text;
  v text[] := coalesce(p_photos, '{}');
begin
  if cardinality(v) > 6 then
    raise exception 'too many photos' using errcode = '22023';
  end if;
  foreach p in array v loop
    if p is null or length(p) > 300 or position('..' in p) > 0 or left(p, length(p_uid::text) + 1) <> p_uid::text || '/'
       or length(p) <= length(p_uid::text) + 1 or position('/' in substr(p, length(p_uid::text) + 2)) > 0 then
      raise exception 'invalid photo path' using errcode = '22023';
    end if;
  end loop;
  return v;
end $$;

-- ---------------------------------------------------------------- RPCs
create function public.listing_create(p_title text, p_description text, p_price numeric, p_category text, p_condition text, p_photos text[])
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_id uuid;
  v_photos text[];
begin
  if p_title is null or length(btrim(p_title)) not between 3 and 120 or length(coalesce(p_description, '')) > 4000
     or p_price is null or p_price not between 0 and 100000 then
    raise exception 'invalid listing' using errcode = '22023';
  end if;
  perform public.campus_assert_text(p_title, 'title');
  perform public.campus_assert_text(p_description, 'description');
  v_photos := public.listing_check_photos(p_photos, v_uid);
  -- anti-spam: 3 distinct reporters of this seller's listings within 7 days block new listings
  if (select count(distinct r.reporter_id) from public.reports r join public.listings l on l.id = r.listing_id
      join public.profiles rp on rp.id = r.reporter_id and rp.created_at < public.now_utc() - interval '3 days'
      where l.seller_id = v_uid and r.status::text <> 'dismissed' and r.created_at > public.now_utc() - interval '7 days') >= 3 then
    raise exception 'temporarily restricted' using errcode = '42501';
  end if;
  perform public.campus_rate_check('listing', interval '1 day', 10, md5(lower(p_title) || coalesce(p_description, '')));
  insert into public.listings (seller_id, university_id, title, description, price, category, condition, photos)
  values (v_uid, (select university_id from public.profiles where id = v_uid), btrim(p_title), coalesce(p_description, ''),
          p_price, p_category, p_condition, v_photos)
  returning id into v_id;
  return v_id;
end $$;

create function public.listing_update(p_id uuid, p_title text, p_description text, p_price numeric, p_category text, p_condition text, p_photos text[])
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_photos text[];
begin
  if p_title is null or length(btrim(p_title)) not between 3 and 120 or length(coalesce(p_description, '')) > 4000
     or p_price is null or p_price not between 0 and 100000 then
    raise exception 'invalid listing' using errcode = '22023';
  end if;
  perform public.campus_assert_text(p_title, 'title');
  perform public.campus_assert_text(p_description, 'description');
  v_photos := public.listing_check_photos(p_photos, v_uid);
  update public.listings set title = btrim(p_title), description = coalesce(p_description, ''), price = p_price,
    category = p_category, condition = p_condition, photos = v_photos, updated_at = public.now_utc()
  where id = p_id and seller_id = v_uid and status in ('active', 'sold');
  if not found then
    raise exception 'not available' using errcode = 'P0002';
  end if;
end $$;

create function public.listing_mark_sold(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.listings set status = 'sold', sold_at = public.now_utc(), updated_at = public.now_utc()
  where id = p_id and seller_id = public.campus_uid() and status = 'active';
  if not found then
    raise exception 'not available' using errcode = 'P0002';
  end if;
end $$;

create function public.listing_reactivate(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.listings set status = 'active', sold_at = null, updated_at = public.now_utc()
  where id = p_id and seller_id = public.campus_uid() and status = 'sold';
  if not found then
    raise exception 'not available' using errcode = 'P0002';
  end if;
end $$;

create function public.listing_delete(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.listings set status = 'removed', updated_at = public.now_utc()
  where id = p_id and seller_id = public.campus_uid() and status <> 'removed';
  if not found then
    raise exception 'not available' using errcode = 'P0002';
  end if;
end $$;

create function public.listing_list(p_query text default null, p_category text default null, p_university uuid default null,
  p_min numeric default null, p_max numeric default null, p_limit integer default 30, p_before timestamptz default null)
returns table (id uuid, seller_id uuid, seller_name text, seller_avatar_url text, university_id uuid, university_name text,
               title text, description text, price numeric, currency text, category text, condition text, photos text[],
               status text, created_at timestamptz, sold_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_uid uuid := public.campus_uid();
  v_like text := case when nullif(btrim(p_query), '') is null then null else '%' || public.campus_like_escape(btrim(p_query)) || '%' end;
begin
  return query
  select l.id, l.seller_id, s.display_name, case when s.campus_discoverable then s.avatar_url end, l.university_id, u.name,
    l.title, l.description, l.price, l.currency, l.category, l.condition, l.photos, l.status, l.created_at, l.sold_at
  from public.listings l
  join public.profiles s on s.id = l.seller_id
  left join public.universities u on u.id = l.university_id
  where l.status = 'active'
    and not public.campus_blocked(v_uid, l.seller_id)
    and not exists (select 1 from public.account_suspensions x where x.user_id = l.seller_id)
    and (v_like is null or l.title ilike v_like escape '\' or l.description ilike v_like escape '\')
    and (p_category is null or l.category = p_category)
    and (p_university is null or l.university_id = p_university)
    and (p_min is null or l.price >= p_min)
    and (p_max is null or l.price <= p_max)
    and (p_before is null or l.created_at < p_before)
  order by l.created_at desc, l.id desc
  limit least(greatest(coalesce(p_limit, 30), 1), 100);
end $$;

create function public.listing_get(p_id uuid)
returns table (id uuid, seller_id uuid, seller_name text, seller_avatar_url text, university_id uuid, university_name text,
               title text, description text, price numeric, currency text, category text, condition text, photos text[],
               status text, created_at timestamptz, sold_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_uid uuid := public.campus_uid();
begin
  return query
  select l.id, l.seller_id, s.display_name, case when s.campus_discoverable then s.avatar_url end, l.university_id, u.name,
    l.title, l.description, l.price, l.currency, l.category, l.condition, l.photos, l.status, l.created_at, l.sold_at
  from public.listings l
  join public.profiles s on s.id = l.seller_id
  left join public.universities u on u.id = l.university_id
  where l.id = p_id
    and (l.seller_id = v_uid
         or (l.status in ('active', 'sold') and not public.campus_blocked(v_uid, l.seller_id)
             and not exists (select 1 from public.account_suspensions x where x.user_id = l.seller_id)));
  if not found then
    raise exception 'not available' using errcode = 'P0002';
  end if;
end $$;

create function public.listing_my()
returns table (id uuid, seller_id uuid, seller_name text, seller_avatar_url text, university_id uuid, university_name text,
               title text, description text, price numeric, currency text, category text, condition text, photos text[],
               status text, created_at timestamptz, sold_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_uid uuid := public.campus_uid();
begin
  return query
  select l.id, l.seller_id, s.display_name, s.avatar_url, l.university_id, u.name,
    l.title, l.description, l.price, l.currency, l.category, l.condition, l.photos, l.status, l.created_at, l.sold_at
  from public.listings l
  join public.profiles s on s.id = l.seller_id
  left join public.universities u on u.id = l.university_id
  where l.seller_id = v_uid
  order by l.created_at desc, l.id desc;
end $$;

-- ---------------------------------------------------------------- dm_open_thread: listing context (otherwise as 20260101006200)
create or replace function public.dm_open_thread(p_user uuid, p_listing uuid default null) returns uuid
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
  -- chat about a listing: it must be visible (active/sold) and owned by p_user (the caller is never p_user, checked above)
  if p_listing is not null and not exists (select 1 from public.listings
      where id = p_listing and status in ('active', 'sold') and seller_id = p_user and seller_id <> v_uid) then
    raise exception 'not available' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dm:' || v_lo::text || v_hi::text, 0));
  select id into v_id from public.dm_threads
  where user_lo = v_lo and user_hi = v_hi and listing_id is not distinct from p_listing;
  if found then
    update public.dm_participants set hidden_at = null where thread_id = v_id and user_id = v_uid;
    return v_id; -- a declined thread stays declined
  end if;
  -- a request declined by the other side blocks new request threads from this initiator (e.g. via another listing)
  if exists (select 1 from public.dm_threads where user_lo = v_lo and user_hi = v_hi and status = 'declined' and initiator_id = v_uid) then
    raise exception 'not available' using errcode = 'P0002';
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

-- ---------------------------------------------------------------- reports_insert: also no forged listing targets
drop policy reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (reporter_id = (select auth.uid()) and status = 'open' and handled_by is null
              and (post_id is null or public.can_view_post(post_id))
              and (comment_id is null or public.can_view_comment(comment_id))
              and (resource_id is null or public.can_view_resource(resource_id))
              and dm_message_id is null and snapshot is null
              and listing_id is null);

-- ---------------------------------------------------------------- report_content: adds kind 'listing' (otherwise as 20260101006200)
create or replace function public.report_content(p_kind text, p_id uuid, p_category text, p_details text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.campus_uid();
  v_reason text := coalesce(nullif(btrim(p_details), ''), p_category);
  v_id uuid;
  m record;
  v_listing public.listings;
begin
  if p_kind not in ('post', 'comment', 'user', 'community', 'dm_message', 'listing')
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
  elsif p_kind = 'listing' then
    select * into v_listing from public.listings where id = p_id for update;
    if not found or v_listing.status not in ('active', 'sold') or public.campus_blocked(v_uid, v_listing.seller_id) then
      raise exception 'not found' using errcode = 'P0002';
    end if;
    if v_listing.seller_id = v_uid then
      raise exception 'you cannot report your own content' using errcode = '22023';
    end if;
    insert into public.reports (reporter_id, listing_id, category, reason) values (v_uid, p_id, p_category, v_reason) returning id into v_id;
    -- auto-hide at 3 distinct reporters (dismissed reports do not count)
    if v_listing.status = 'active' and (select count(distinct r.reporter_id) from public.reports r
        join public.profiles rp on rp.id = r.reporter_id and rp.created_at < public.now_utc() - interval '3 days'
        where r.listing_id = p_id and r.status::text <> 'dismissed') >= 3 then
      update public.listings set status = 'hidden', updated_at = public.now_utc() where id = p_id;
      perform public.campus_notify(v_listing.seller_id, 'listing_hidden',
        jsonb_build_object('title', left(v_listing.title, 120), 'listing_id', p_id), 'listing_hidden:' || p_id::text);
    end if;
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

-- ---------------------------------------------------------------- admin_reports_queue: adds listing target (otherwise as 20260101006200)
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
         when r.community_id is not null then 'community' when r.listing_id is not null then 'listing' else 'dm_message' end,
    coalesce(r.post_id, r.comment_id, r.resource_id, r.reported_user_id, r.community_id, r.listing_id, r.dm_message_id),
    r.category, r.reason, r.status::text, r.created_at,
    left(coalesce(p.title || ': ' || p.body, c.body, res.title, pu.display_name, com.name, lst.title || ': ' || lst.description, r.snapshot, ''), 300),
    count(*) over (), coalesce(r.snapshot, lst.title)
  from public.reports r
  left join public.posts p on p.id = r.post_id
  left join public.comments c on c.id = r.comment_id
  left join public.resources res on res.id = r.resource_id
  left join public.profiles pu on pu.id = r.reported_user_id
  left join public.communities com on com.id = r.community_id
  left join public.listings lst on lst.id = r.listing_id
  where r.status::text = p_status
  order by r.created_at, r.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- ---------------------------------------------------------------- staff: set listing status (audited)
create function public.admin_set_listing_status(p_id uuid, p_status text, p_reason text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old text;
begin
  if not public.is_moderator() then
    raise exception 'moderator privileges required' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('active', 'hidden', 'removed') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  perform public.admin_reason_ok(p_reason);
  select status into v_old from public.listings where id = p_id for update;
  if not found then
    raise exception 'content not found' using errcode = 'P0002';
  end if;
  if v_old = p_status then
    return false;
  end if;
  update public.listings set status = p_status, updated_at = public.now_utc(),
    sold_at = case when p_status = 'active' then null else sold_at end where id = p_id;
  if p_status = 'active' then -- restored by staff: its open reports no longer count toward auto-hide / lockout
    update public.reports set status = 'dismissed' where listing_id = p_id and status = 'open';
  end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (auth.uid(), 'listing.' || p_status, 'listing', p_id::text, jsonb_build_object('reason', btrim(p_reason), 'from', v_old));
  return true;
end $$;

-- ---------------------------------------------------------------- privileges
revoke all on function public.listing_check_photos(text[], uuid) from public, anon, authenticated;
revoke all on function public.listing_create(text, text, numeric, text, text, text[]),
  public.listing_update(uuid, text, text, numeric, text, text, text[]), public.listing_mark_sold(uuid),
  public.listing_reactivate(uuid), public.listing_delete(uuid),
  public.listing_list(text, text, uuid, numeric, numeric, integer, timestamptz), public.listing_get(uuid), public.listing_my(),
  public.dm_open_thread(uuid, uuid), public.report_content(text, uuid, text, text),
  public.admin_reports_queue(text, integer, integer), public.admin_set_listing_status(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.listing_create(text, text, numeric, text, text, text[]),
  public.listing_update(uuid, text, text, numeric, text, text, text[]), public.listing_mark_sold(uuid),
  public.listing_reactivate(uuid), public.listing_delete(uuid),
  public.listing_list(text, text, uuid, numeric, numeric, integer, timestamptz), public.listing_get(uuid), public.listing_my(),
  public.dm_open_thread(uuid, uuid), public.report_content(text, uuid, text, text),
  public.admin_reports_queue(text, integer, integer), public.admin_set_listing_status(uuid, text, text)
  to authenticated, service_role;
