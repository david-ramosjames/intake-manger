-- Last CallRail tag set written for a call, so the evening pass can replace tags that changed.
create table if not exists public.callrail_tag_sync (
  call_id text primary key,
  lead_id uuid references public.leads (id) on delete set null,
  tags text[] not null default '{}',
  fingerprint text not null,
  kind text not null default 'lead',
  synced_at timestamptz not null default now()
);

create index if not exists callrail_tag_sync_lead_idx
  on public.callrail_tag_sync (lead_id);

alter table public.callrail_tag_sync enable row level security;

revoke all on public.callrail_tag_sync from anon, authenticated;

create table if not exists public.callrail_tag_state (
  id text primary key,
  locked_until timestamptz
);

alter table public.callrail_tag_state enable row level security;

revoke all on public.callrail_tag_state from anon, authenticated;

insert into public.callrail_tag_state (id, locked_until)
values ('nightly', null)
on conflict (id) do nothing;

comment on table public.callrail_tag_sync is
  'CallRail tags last written for a call. The evening sync replaces managed tags when the lead changes.';
