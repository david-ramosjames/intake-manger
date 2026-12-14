-- Saturday and Sunday callback reminders start at 9:00 AM when the saved start is earlier.
update public.sequence_hours
set saturday_start = 540
where saturday_start is not null
  and saturday_start < 540
  and saturday_end > 540;

update public.sequence_hours
set sunday_start = 540
where sunday_start is not null
  and sunday_start < 540
  and sunday_end > 540;
