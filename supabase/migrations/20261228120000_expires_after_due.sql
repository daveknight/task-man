-- Expires after due date. Off by default. A pass is a task_completions row with kind pass,
-- keyed by (task_id, occurrence_due) among rows that have not been undone. Undo of a pass
-- keeps the row (undone_at set) so history still shows the pass and the undo.

alter table public.tasks
  add column expires_after_due boolean not null default false;

alter table public.tasks
  add constraint tasks_expires_needs_due check (expires_after_due = false or due_date is not null);

alter table public.task_completions
  add column undone_at timestamptz;

alter table public.task_completions drop constraint task_completions_kind_check;
alter table public.task_completions
  add constraint task_completions_kind_check check (kind in ('done', 'skip', 'pass'));

alter table public.task_completions drop constraint task_completions_occurrence_unique;
create unique index task_completions_occurrence_active_unique
  on public.task_completions (task_id, occurrence_due)
  where undone_at is null;

alter table public.task_activities drop constraint task_activities_field_check;
alter table public.task_activities
  add constraint task_activities_field_check check (field in (
    'title', 'description', 'status', 'flagged', 'startDate', 'hideUntil', 'dueDate',
    'expiresAfterDue', 'repeat', 'completed', 'deleted', 'subtask', 'tag', 'file'
  ));

create or replace function private.record_task_activity() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  batch uuid := extensions.gen_random_uuid();
  seq int := 0;
  at_time timestamptz := now();
begin
  if tg_op = 'INSERT' then
    perform private.add_activity(new.user_id, new.id, batch, 0, 'created', 'title', null, to_jsonb(new.title), coalesce(new.created_at, now()));
    return new;
  end if;

  if private.consume_activity_suppress(new.user_id, new.id) then
    -- Undo of a pass turns the checkbox off so the occurrence stays. That lasting change is history;
    -- the rest of the restore is the occurrence itself and stays out of the field trail.
    if new.expires_after_due is distinct from old.expires_after_due then
      perform private.add_activity(new.user_id, new.id, batch, 0, 'changed', 'expiresAfterDue', to_jsonb(old.expires_after_due), to_jsonb(new.expires_after_due), at_time);
    end if;
    return new;
  end if;

  if new.title is distinct from old.title then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'title', to_jsonb(old.title), to_jsonb(new.title), at_time);
  end if;
  if new.description is distinct from old.description then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'description', to_jsonb(old.description), to_jsonb(new.description), at_time);
  end if;
  if new.flagged is distinct from old.flagged then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'flagged', to_jsonb(old.flagged), to_jsonb(new.flagged), at_time);
  end if;
  if new.start_date is distinct from old.start_date then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'startDate', to_jsonb(old.start_date), to_jsonb(new.start_date), at_time);
  end if;
  if new.hide_until is distinct from old.hide_until then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'hideUntil', to_jsonb(old.hide_until), to_jsonb(new.hide_until), at_time);
  end if;
  if new.due_date is distinct from old.due_date then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'dueDate', to_jsonb(old.due_date), to_jsonb(new.due_date), at_time);
  end if;
  if new.expires_after_due is distinct from old.expires_after_due then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'expiresAfterDue', to_jsonb(old.expires_after_due), to_jsonb(new.expires_after_due), at_time);
  end if;
  if new.repeat is distinct from old.repeat then
    seq := seq + 1;
    perform private.add_activity(new.user_id, new.id, batch, seq, 'changed', 'repeat', old.repeat, new.repeat, at_time);
  end if;
  if new.status is distinct from old.status then
    seq := seq + 1;
    perform private.add_activity(
      new.user_id, new.id, batch, seq, 'changed', 'status',
      private.section_context(old.status, old.start_date, old.completed_at, old.completed_on, old.deleted_at, old.deleted_on),
      private.section_context(new.status, new.start_date, new.completed_at, new.completed_on, new.deleted_at, new.deleted_on),
      at_time
    );
  end if;
  if new.completed_at is distinct from old.completed_at or new.completed_on is distinct from old.completed_on then
    seq := seq + 1;
    perform private.add_activity(
      new.user_id, new.id, batch, seq, 'changed', 'completed',
      private.section_context(old.status, old.start_date, old.completed_at, old.completed_on, old.deleted_at, old.deleted_on),
      private.section_context(new.status, new.start_date, new.completed_at, new.completed_on, new.deleted_at, new.deleted_on),
      at_time
    );
  end if;
  if new.deleted_at is distinct from old.deleted_at or new.deleted_on is distinct from old.deleted_on then
    seq := seq + 1;
    perform private.add_activity(
      new.user_id, new.id, batch, seq, 'changed', 'deleted',
      private.section_context(old.status, old.start_date, old.completed_at, old.completed_on, old.deleted_at, old.deleted_on),
      private.section_context(new.status, new.start_date, new.completed_at, new.completed_on, new.deleted_at, new.deleted_on),
      at_time
    );
  end if;
  return new;
end;
$$;
