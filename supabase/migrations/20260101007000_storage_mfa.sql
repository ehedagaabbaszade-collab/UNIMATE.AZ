-- MFA gaps left by 20260101006900 (2026-12-03): (1) storage.objects had no mfa_required policy, so an aal1 token of a user with a
-- verified factor could still read/write files; (2) SQL-language SECURITY DEFINER functions that return the caller's own data
-- via auth.uid() were not guarded. Pure predicates (is_member, is_moderator, can_view_*, owns_anon_post, ...) are left as is:
-- they return a boolean about the caller and are the building blocks of RLS policies that are already gated.
-- The hosted postgres role may create policies on storage.objects but cannot alter the table; ownership is untouched.
-- ROLLBACK: drop policy mfa_required on storage.objects; restore the function bodies from the earlier migrations.

drop policy if exists mfa_required on storage.objects;
create policy mfa_required on storage.objects as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

create or replace function public.current_app_role() returns app_role
language sql stable security definer set search_path = public, pg_temp as $$
  select role from public.profiles where id = auth.uid() and public.mfa_ok()
$$;

create or replace function public.export_my_profile() returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(p) - 'university_reviewed_by' from public.profiles p where p.id = auth.uid() and public.mfa_ok()
$$;

create or replace function public.my_plan() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when public.mfa_ok() then public.effective_plan(auth.uid()) end
$$;

create or replace function public.export_my_data_classes() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'class_exam_attempts', coalesce((select jsonb_agg(jsonb_build_object('exam_id', a.exam_id, 'started_at', a.started_at,
        'submitted_at', a.submitted_at, 'answers', a.answers, 'auto_score', a.auto_score, 'open_scores', a.open_scores) order by a.started_at)
      from public.class_exam_attempts a where a.user_id = auth.uid()), '[]'),
    'assignment_submissions', coalesce((select jsonb_agg(jsonb_build_object('assignment_id', s.assignment_id, 'body', s.body,
        'file_name', s.file_name, 'submitted_at', s.submitted_at, 'grade', s.grade, 'feedback', s.feedback) order by s.submitted_at)
      from public.assignment_submissions s where s.user_id = auth.uid()), '[]'),
    'class_exams_created', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'questions', e.questions,
        'created_at', e.created_at) order by e.created_at) from public.class_exams e where e.created_by = auth.uid()), '[]'),
    'class_assignments_created', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'body', x.body,
        'due_at', x.due_at, 'created_at', x.created_at) order by x.created_at) from public.class_assignments x where x.created_by = auth.uid()), '[]'))
  where auth.uid() is not null and public.mfa_ok()
$$;

create or replace function public.my_opportunity_tracking()
returns table(id uuid, opportunity_id uuid, status text, notes text, applied_at timestamptz, updated_at timestamptz, title text,
              organization text, kind text, deadline date, apply_url text, skills text[], listing_state text)
language sql stable security definer set search_path = public, pg_temp as $$
  select t.id, t.opportunity_id, t.status, t.notes, t.applied_at, t.updated_at,
         case when o.status = 'published' then o.title else t.snapshot_title end,
         case when o.status = 'published' then g.name else t.snapshot_organization end,
         case when o.status = 'published' then o.kind else t.snapshot_kind end,
         case when o.status = 'published' then o.deadline else t.snapshot_deadline end,
         case when o.status = 'published' then o.apply_url else t.snapshot_apply_url end,
         case when o.status = 'published' then o.skills else '{}'::text[] end,
         case when o.id is null then 'removed' when o.status = 'published' then 'published' else 'unavailable' end
  from public.opportunity_tracking t
  left join public.opportunities o on o.id = t.opportunity_id
  left join public.organizations g on g.id = o.organization_id
  where t.user_id = auth.uid() and public.mfa_ok()
  order by t.updated_at desc, t.id
$$;

create or replace function public.list_blocked_users()
returns table(user_id uuid, display_name text, username text, blocked_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select b.blocked_id, pr.display_name, pr.username, b.created_at
  from public.blocks b join public.profiles pr on pr.id = b.blocked_id
  where b.blocker_id = auth.uid() and public.mfa_ok() order by b.created_at desc
$$;

create or replace function public.list_resource_reviews(p_resource_id uuid, p_limit integer default 20, p_offset integer default 0)
returns table(user_id uuid, display_name text, rating smallint, comment text, created_at timestamptz, is_mine boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.user_id, p.display_name, r.rating, r.comment, r.updated_at, r.user_id = auth.uid()
  from public.resource_ratings r join public.profiles p on p.id = r.user_id
  where r.resource_id = p_resource_id and auth.uid() is not null and public.mfa_ok() and public.can_view_resource(p_resource_id)
    and (r.user_id = auth.uid() or not public.has_block_between(r.user_id))
  order by (r.user_id = auth.uid()) desc, r.updated_at desc
  limit least(greatest(coalesce(p_limit, 20), 1), 50) offset greatest(coalesce(p_offset, 0), 0)
$$;

create or replace function public.user_posts(p_user uuid, p_limit integer default 20, p_before_ts timestamptz default null, p_before_id uuid default null)
returns setof campus_post_row
language sql stable security definer set search_path = public, pg_temp as $$
  select f.* from public.campus_feed('user', null, p_user, p_limit, p_before_ts, p_before_id, null, null) f
  where public.mfa_ok() and (p_user = auth.uid() or exists (select 1 from public.profiles pr where pr.id = p_user and pr.campus_discoverable))
$$;

revoke all on function public.current_app_role() from public, anon, authenticated, service_role;
grant execute on function public.current_app_role() to anon, authenticated, service_role;
revoke all on function public.export_my_profile() from public, anon, authenticated, service_role;
grant execute on function public.export_my_profile() to authenticated, service_role;
revoke all on function public.my_plan() from public, anon, authenticated, service_role;
grant execute on function public.my_plan() to authenticated, service_role;
revoke all on function public.export_my_data_classes() from public, anon, authenticated, service_role;
grant execute on function public.export_my_data_classes() to authenticated, service_role;
revoke all on function public.my_opportunity_tracking() from public, anon, authenticated, service_role;
grant execute on function public.my_opportunity_tracking() to authenticated, service_role;
revoke all on function public.list_blocked_users() from public, anon, authenticated, service_role;
grant execute on function public.list_blocked_users() to authenticated, service_role;
revoke all on function public.list_resource_reviews(uuid, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.list_resource_reviews(uuid, integer, integer) to authenticated, service_role;
revoke all on function public.user_posts(uuid, integer, timestamptz, uuid) from public, anon, authenticated, service_role;
grant execute on function public.user_posts(uuid, integer, timestamptz, uuid) to authenticated, service_role;
