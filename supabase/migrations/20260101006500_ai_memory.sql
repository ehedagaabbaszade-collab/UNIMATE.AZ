-- OPT-IN AI MEMORY. Postgres 15 syntax only.
--  * Off by default. Turning it off keeps the rows (ai_memory_clear deletes); the assistant reads/writes memory only while enabled.
--  * ai_memory is owner-select-only; every write goes through SECURITY DEFINER RPCs. The edge function (service_role)
--    uses ai_memory_service_* which re-check the flag, so an assistant-proposed memory can never land while disabled.
--  * Grant/revoke is appended to the user_consents ledger (consent_type 'ai_memory').

alter table public.profiles add column ai_memory_enabled boolean not null default false;
alter table public.profiles add column ai_memory_consented_at timestamptz;
-- profiles has a table-level UPDATE grant, so a column revoke would not work: guard with a trigger. The SECURITY DEFINER
-- RPCs below run as the function owner, so only direct client writes (authenticated/anon) are refused.
create function public.profiles_guard_ai_memory() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated') and (
       (tg_op = 'INSERT' and (new.ai_memory_enabled or new.ai_memory_consented_at is not null))
    or (tg_op = 'UPDATE' and (new.ai_memory_enabled is distinct from old.ai_memory_enabled
        or new.ai_memory_consented_at is distinct from old.ai_memory_consented_at))) then
    raise exception 'ai memory consent is set through ai_memory_set_enabled' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.profiles_guard_ai_memory() from public, anon, authenticated, service_role;
create trigger profiles_guard_ai_memory before insert or update on public.profiles
  for each row execute function public.profiles_guard_ai_memory();

alter table public.user_consents drop constraint user_consents_consent_type_check;
alter table public.user_consents add constraint user_consents_consent_type_check
  check (consent_type in ('terms', 'privacy_notice', 'ai_disclaimer', 'marketing', 'ai_memory'));

create table public.ai_memory (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  category text not null default 'other' check (category in ('courses', 'schedule', 'goals', 'learning_style', 'other')),
  content text not null check (length(btrim(content)) between 1 and 500),
  source text not null default 'user' check (source in ('user', 'assistant')),
  created_at timestamptz not null default public.now_utc(),
  updated_at timestamptz not null default public.now_utc()
);
create index ai_memory_user_idx on public.ai_memory(user_id, created_at desc);
alter table public.ai_memory enable row level security;
create policy ai_memory_select_own on public.ai_memory for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.ai_memory from public, anon, authenticated, service_role;
grant select on public.ai_memory to authenticated;

-- Cap of 100 rows per user on every insert path (advisory lock serialises concurrent inserts).
create function public.ai_memory_cap() returns trigger language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 7));
  if (select count(*) from public.ai_memory where user_id = new.user_id) >= 100 then
    raise exception 'memory limit reached' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger ai_memory_cap before insert on public.ai_memory for each row execute function public.ai_memory_cap();

-- ---------------------------------------------------------------- client RPCs
create function public.ai_memory_status() returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  return coalesce((select ai_memory_enabled from public.profiles where id = auth.uid()), false);
end $$;

create function public.ai_memory_set_enabled(p_enabled boolean, p_platform text default 'unknown') returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_old boolean;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_enabled is null then raise exception 'enabled required' using errcode = '22023'; end if;
  select ai_memory_enabled into v_old from public.profiles where id = v_uid for update;
  if not found then raise exception 'not available' using errcode = 'P0002'; end if;
  if v_old is distinct from p_enabled then
    update public.profiles set ai_memory_enabled = p_enabled,
      ai_memory_consented_at = case when p_enabled then public.now_utc() else ai_memory_consented_at end
    where id = v_uid;
    insert into public.user_consents (user_id, consent_type, action, platform, context)
    values (v_uid, 'ai_memory', case when p_enabled then 'granted' else 'withdrawn' end,
            case when p_platform in ('web', 'ios', 'android') then p_platform else 'unknown' end, 'settings');
  end if;
end $$;

create function public.ai_memory_list() returns table (id uuid, category text, content text, source text, created_at timestamptz, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  return query select m.id, m.category, m.content, m.source, m.created_at, m.updated_at
    from public.ai_memory m where m.user_id = auth.uid() order by m.created_at desc, m.id;
end $$;

create function public.ai_memory_add(p_category text, p_content text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  -- consent first: manual notes also require the opt-in (and its ledger row)
  if not coalesce((select ai_memory_enabled from public.profiles where id = auth.uid() for share), false) then
    raise exception 'memory disabled' using errcode = 'P0001';
  end if;
  insert into public.ai_memory (user_id, category, content, source)
  values (auth.uid(), coalesce(p_category, 'other'), btrim(p_content), 'user') returning id into v_id;
  return v_id;
end $$;

create function public.ai_memory_update(p_id uuid, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  update public.ai_memory set content = btrim(p_content), updated_at = public.now_utc() where id = p_id and user_id = auth.uid();
  if not found then raise exception 'not available' using errcode = 'P0002'; end if;
end $$;

create function public.ai_memory_delete(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  delete from public.ai_memory where id = p_id and user_id = auth.uid();
  if not found then raise exception 'not available' using errcode = 'P0002'; end if;
end $$;

-- p_category null = everything. Returns the number of deleted rows.
create function public.ai_memory_clear(p_category text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  delete from public.ai_memory where user_id = auth.uid() and (p_category is null or category = p_category);
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------- service_role RPCs (edge function)
-- Return nothing / refuse when the user has not opted in.
create function public.ai_memory_service_list(p_user uuid, p_limit integer default 30)
returns table (category text, content text)
language sql stable security definer set search_path = '' as $$
  select m.category, m.content from public.ai_memory m
  join public.profiles p on p.id = m.user_id and p.ai_memory_enabled
  where m.user_id = p_user order by m.updated_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100)
$$;

create function public.ai_memory_service_add(p_user uuid, p_category text, p_content text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_on boolean;
begin
  select ai_memory_enabled into v_on from public.profiles where id = p_user for share;
  if not coalesce(v_on, false) then
    raise exception 'memory disabled' using errcode = 'P0001';
  end if;
  insert into public.ai_memory (user_id, category, content, source)
  values (p_user, coalesce(p_category, 'other'), btrim(p_content), 'assistant') returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------- privileges
revoke all on function public.ai_memory_cap() from public, anon, authenticated, service_role;
revoke all on function public.ai_memory_status(), public.ai_memory_set_enabled(boolean, text), public.ai_memory_list(),
  public.ai_memory_add(text, text), public.ai_memory_update(uuid, text), public.ai_memory_delete(uuid), public.ai_memory_clear(text),
  public.ai_memory_service_list(uuid, integer), public.ai_memory_service_add(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ai_memory_status(), public.ai_memory_set_enabled(boolean, text), public.ai_memory_list(),
  public.ai_memory_add(text, text), public.ai_memory_update(uuid, text), public.ai_memory_delete(uuid), public.ai_memory_clear(text)
  to authenticated, service_role;
grant execute on function public.ai_memory_service_list(uuid, integer), public.ai_memory_service_add(uuid, text, text) to service_role;
