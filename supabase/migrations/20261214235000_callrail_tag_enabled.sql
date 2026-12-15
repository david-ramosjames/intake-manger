-- Evening CallRail tag writes stay off until someone turns them on.
alter table public.callrail_tag_state
  add column if not exists enabled boolean not null default false;

update public.callrail_tag_state
set enabled = false
where id = 'nightly';

comment on column public.callrail_tag_state.enabled is
  'When false, the evening CallRail tag and qualification sync does not write.';
