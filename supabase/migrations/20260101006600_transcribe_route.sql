-- Lecture transcription: the client stages the recording in the transient 'documents' bucket (<uid>/<name>) and
-- transcribe-lecture deletes it after every attempt. Allow the audio types the function accepts (25 MiB, the ASR upload limit,
-- is enforced by the function; the bucket ceiling stays 50 MiB). No ai_task enum / route rows: transcription is plan-gated
-- (same feature as OCR), has its own per-plan daily 'transcribe' usage counter, and counts against the daily AI message quota; there is no token ledger for ASR.
alter table public.usage_counters drop constraint usage_counters_kind_check;
alter table public.usage_counters add constraint usage_counters_kind_check
  check (kind in ('ai_message', 'upload_doc', 'transcribe'));

update storage.buckets set allowed_mime_types = array[
  'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'image/png', 'image/jpeg',
  'audio/m4a', 'audio/mp4', 'audio/mpeg', 'audio/webm', 'audio/wav']
where id = 'documents';
