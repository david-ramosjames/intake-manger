-- Qualification last written for a call, so the evening sync can set thumbs again when it changes.
alter table public.callrail_tag_sync
  add column if not exists qualification text;

comment on column public.callrail_tag_sync.qualification is
  'CallRail lead_status last written for this call: good_lead, not_a_lead, or null when the lead is not qualified yet.';
