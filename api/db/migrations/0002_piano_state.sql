-- The piano version is made after a song is done, in the background, so a yes
-- or no is no longer enough: a done song's piano can still be coming.
--
-- `piano_state` holds one of the contract's `PIANO_STATES`, null until the
-- song is done. A song already done kept its piano or never had one: nothing
-- is making one for it now.
--
-- The old `piano` boolean stays, and the server keeps writing it (true exactly
-- when the state is `ready`), so the previous image still reads every row the
-- way it did and a rollback needs no migration. A later migration removes it,
-- once no image that reads it can be rolled back to. Rows that image writes
-- meanwhile carry no state; the server reads those from `piano`.
--
-- Written to be run again safely: the backfill only touches rows with no state.

alter table songs add column if not exists piano_state text check (piano_state in ('coming', 'ready', 'none'));

update songs
   set piano_state = case when piano then 'ready' when status = 'done' then 'none' end
 where piano_state is null;
