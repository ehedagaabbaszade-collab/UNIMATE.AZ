-- New client upload flows keep the user's original on their own device; for those rows (local_original = true) the
-- 'documents' bucket object is transient staging that the pipeline deletes once processing is terminal, and
-- cloud_deleted_at records that. Legacy rows and rows from old app builds / import-resource keep local_original = false:
-- their cloud object is the ONLY copy and is never dropped or swept. Forward-only; existing rows are untouched.
alter table public.documents add column if not exists cloud_deleted_at timestamptz;
alter table public.documents add column if not exists local_original boolean not null default false;

-- A client may not insert a row that already claims its staging copy is gone.
drop policy if exists documents_owner_insert on public.documents;
create policy documents_owner_insert on public.documents for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending_upload' and page_count is null and error is null and cloud_deleted_at is null);

-- Same guard as 20260101001200 plus: only the pipeline (service role) may set cloud_deleted_at; local_original is fixed at insert.
create or replace function public.guard_document_update() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.user_id is distinct from old.user_id
       or new.storage_path is distinct from old.storage_path
       or new.page_count is distinct from old.page_count
       or new.idempotency_key is distinct from old.idempotency_key
       or new.error is distinct from old.error
       or new.cloud_deleted_at is distinct from old.cloud_deleted_at
       or new.local_original is distinct from old.local_original then
      raise exception 'protected document columns are immutable' using errcode = '42501';
    end if;
    if old.status <> 'pending_upload'
       and (new.size_bytes is distinct from old.size_bytes or new.mime_type is distinct from old.mime_type) then
      raise exception 'document upload metadata is immutable after upload' using errcode = '42501';
    end if;
    if new.status is distinct from old.status
       and not (old.status = 'pending_upload' and new.status = 'uploaded') then
      raise exception 'status is managed by the processing pipeline' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
