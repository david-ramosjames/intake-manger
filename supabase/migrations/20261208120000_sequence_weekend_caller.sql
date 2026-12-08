-- Who Slack tags for call reminders that fall on an open Saturday or Sunday.
alter table public.sequence_hours
  add column if not exists weekend_caller text;

comment on column public.sequence_hours.weekend_caller is
  'Staff name tagged on weekend call reminders when Sat/Sun hours are open. Null keeps the weekday sticky owner.';
