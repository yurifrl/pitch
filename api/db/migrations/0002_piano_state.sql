-- The piano version is made after a song is done, in the background, so a yes
-- or no is no longer enough: a done song's piano can still be coming.
--
-- `piano` becomes one of the contract's `PIANO_STATES`, null until the song is
-- done. A song already done kept its piano or never had one: nothing is
-- making one for it now.

alter table songs add column piano_state text check (piano_state in ('coming', 'ready', 'none'));

update songs
   set piano_state = case when piano then 'ready' when status = 'done' then 'none' end;

alter table songs drop column piano;
