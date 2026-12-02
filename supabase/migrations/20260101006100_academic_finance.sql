-- Server-side "My courses", GPA history and budget (were device-local JSON). Owner-only RLS, no anon access, cascade from
-- profiles so the account purge removes everything. Money: numeric(12,2) AZN (clients convert to/from integer qəpik).
-- Since 005600 nothing is auto-granted: every grant below is explicit.

create table public.student_courses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  total_hours int not null check (total_hours between 1 and 600),
  missed_hours int not null default 0 check (missed_hours between 0 and 600),
  check (missed_hours <= total_hours),
  semester_score numeric(5,2) check (semester_score between 0 and 100),
  created_at timestamptz not null default now()
);
create index student_courses_user_idx on public.student_courses(user_id, created_at);

-- Per-user rules for the courses screen (grading rules jsonb, same shape as core GradingRules) and the monthly spending limit.
create table public.academic_finance_settings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  course_rules jsonb check (jsonb_typeof(course_rules) = 'object' and octet_length(course_rules::text) <= 2000),
  monthly_limit numeric(12,2) check (monthly_limit > 0 and monthly_limit <= 10000000),
  updated_at timestamptz not null default now()
);

-- One row per saved term: its GPA snapshot plus the course rows that produced it. Cumulative GPA is derived (core cumulativeGpa).
create table public.gpa_terms (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  term_label text not null check (length(btrim(term_label)) between 1 and 60),
  scale_id text not null check (length(scale_id) between 1 and 60),
  gpa numeric(6,3) check (gpa >= 0 and gpa <= 1000),
  total_credits numeric(7,2) not null check (total_credits >= 0 and total_credits <= 1000),
  courses jsonb not null default '[]'::jsonb check (jsonb_typeof(courses) = 'array' and jsonb_array_length(courses) <= 40 and octet_length(courses::text) <= 20000),
  created_at timestamptz not null default now(),
  unique (user_id, term_label)
);

create table public.budget_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null check (type in ('income', 'expense')),
  amount numeric(12,2) not null check (amount > 0 and amount <= 10000000),
  currency text not null default 'AZN' check (currency ~ '^[A-Z]{3}$'),
  category text not null check (length(category) between 1 and 30),
  occurred_on date not null,
  note text check (length(note) <= 80),
  created_at timestamptz not null default now()
);
create index budget_transactions_user_idx on public.budget_transactions(user_id, occurred_on desc);

-- Row caps (same as the old local schemas): 40 courses, 5000 transactions, 60 terms. AFTER INSERT so an INSERT .. ON CONFLICT DO
-- UPDATE that only edits an existing row (no new row) is not blocked at the cap; the advisory lock serialises concurrent inserts.
create function public.academic_finance_cap() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare n bigint; cap int;
begin
  cap := tg_argv[0]::int;
  perform pg_advisory_xact_lock(hashtext(tg_table_name), hashtext(new.user_id::text));
  execute format('select count(*) from public.%I where user_id = $1', tg_table_name) into n using new.user_id;
  if n > cap then raise exception 'too many rows in %', tg_table_name using errcode = '54000'; end if;
  return new;
end $$;
revoke all on function public.academic_finance_cap() from public, anon, authenticated, service_role;
create trigger student_courses_cap after insert on public.student_courses for each row execute function public.academic_finance_cap(40);
create trigger gpa_terms_cap after insert on public.gpa_terms for each row execute function public.academic_finance_cap(60);
create trigger budget_transactions_cap after insert on public.budget_transactions for each row execute function public.academic_finance_cap(5000);

alter table public.student_courses enable row level security;
alter table public.academic_finance_settings enable row level security;
alter table public.gpa_terms enable row level security;
alter table public.budget_transactions enable row level security;

grant select, insert, update, delete on public.student_courses, public.academic_finance_settings, public.gpa_terms, public.budget_transactions to authenticated;

create policy student_courses_owner_select on public.student_courses for select to authenticated using (user_id = (select auth.uid()));
create policy student_courses_owner_insert on public.student_courses for insert to authenticated with check (user_id = (select auth.uid()));
create policy student_courses_owner_update on public.student_courses for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy student_courses_owner_delete on public.student_courses for delete to authenticated using (user_id = (select auth.uid()));

create policy afs_owner_select on public.academic_finance_settings for select to authenticated using (user_id = (select auth.uid()));
create policy afs_owner_insert on public.academic_finance_settings for insert to authenticated with check (user_id = (select auth.uid()));
create policy afs_owner_update on public.academic_finance_settings for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy afs_owner_delete on public.academic_finance_settings for delete to authenticated using (user_id = (select auth.uid()));

create policy gpa_terms_owner_select on public.gpa_terms for select to authenticated using (user_id = (select auth.uid()));
create policy gpa_terms_owner_insert on public.gpa_terms for insert to authenticated with check (user_id = (select auth.uid()));
create policy gpa_terms_owner_update on public.gpa_terms for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy gpa_terms_owner_delete on public.gpa_terms for delete to authenticated using (user_id = (select auth.uid()));

create policy budget_tx_owner_select on public.budget_transactions for select to authenticated using (user_id = (select auth.uid()));
create policy budget_tx_owner_insert on public.budget_transactions for insert to authenticated with check (user_id = (select auth.uid()));
create policy budget_tx_owner_update on public.budget_transactions for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy budget_tx_owner_delete on public.budget_transactions for delete to authenticated using (user_id = (select auth.uid()));
