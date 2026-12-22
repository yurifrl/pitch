-- Per-video check attempts: only the YouTube video id, the count and when it
-- last changed. No lyrics, no user identifier.
create table if not exists lyrics_attempts (
  video_id text primary key,
  attempts integer not null default 0,
  updated_at timestamptz not null default now()
);
create index if not exists lyrics_attempts_updated_at on lyrics_attempts (updated_at);

-- The remaining attempts shown with a mismatch or limit failure survive the
-- process the same way every other job error does.
alter table songs add column if not exists remaining_checks integer;
