-- One row per song the server was ever asked to make.
--
-- The row is the truth. The queue inside the process is only what is running
-- now; everything a restart has to find again — the state a song reached, its
-- chart, why it failed — is here. The video and its piano version stay on the
-- volume, one folder per id, because a chart is small and an mp4 is not.
--
-- The lyrics are deliberately not a column: they live in the queue's work
-- while the song is being made and are never written down.

create table songs (
  -- The id the phone proposed or the server minted: eleven URL-safe
  -- characters, the shape `isJobId` accepts, so a row can never name a folder
  -- the file store would refuse.
  id text primary key check (id ~ '^[A-Za-z0-9_-]{11}$'),

  -- Where the song is now, and the furthest step it ever reached. Not the same
  -- thing: a failure keeps the progress it had when it stopped.
  status text not null check (status in ('queued', 'fetching', 'timing', 'pitch', 'building', 'done', 'failed')),
  reached text not null check (reached in ('queued', 'fetching', 'timing', 'pitch', 'building', 'done')),

  -- The watch link, or null for an upload. The title and the length are only
  -- known once the song has been fetched. The length is the fetcher's own
  -- number of seconds, fractions and all, because that is what the app was
  -- answered before the database existed.
  youtube_url text,
  title text,
  duration double precision check (duration is null or duration >= 0),
  language text,

  -- Who timed the lyrics.
  timing text,

  -- Whether the piano step left a piano.mp4 beside the video.
  piano boolean not null default false,

  -- One of the contract's closed set of codes, and the line the phone shows:
  -- both null until something goes wrong, both set when it does.
  error_code text,
  error_message text,
  constraint songs_error_together check ((error_code is null) = (error_message is null)),

  -- The chart as the pipeline built it, stored as `json` and not `jsonb`:
  -- `GET /songs/:id/chart` answers the same bytes it answered before the
  -- database existed, and nothing ever queries inside it.
  chart json,

  -- Written by the server from its own clock, never by the database: the tests
  -- drive that clock to make a song old enough to expire.
  created_at timestamptz not null,
  finished_at timestamptz
);

-- The ttl sweep: among the songs that have stopped, the ones asked for long
-- enough ago. Age counts from `created_at`, so a song cannot outlive its ttl
-- by taking a long time to fail.
create index songs_expiry_idx on songs (created_at) where finished_at is not null;
