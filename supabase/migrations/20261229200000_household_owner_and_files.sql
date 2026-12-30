-- Household members may edit a shared task. They must not take ownership,
-- insert a shared task as someone else, or lose queued files after the task row is gone.
-- allow-data-change: backfill copies each attachment's household from its task. Existing owners stay the same.

-- Keep the owner fixed. Inserts still set user_id; updates cannot move it.
create function private.keep_task_owner() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'A task''s owner cannot be changed';
  end if;
  return new;
end;
$$;

create trigger tasks_keep_owner before update on public.tasks
  for each row execute function private.keep_task_owner();

drop policy tasks_access on public.tasks;

create policy tasks_select on public.tasks for select to authenticated
  using (
    user_id = (select auth.uid())
    or private.is_household_member(household_id)
  );

create policy tasks_insert on public.tasks for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (household_id is null or private.is_household_member(household_id))
    and (
      assignee_id is null
      or exists (
        select 1 from public.household_members m
        where m.id = assignee_id and m.household_id = tasks.household_id
      )
    )
  );

create policy tasks_update on public.tasks for update to authenticated
  using (
    user_id = (select auth.uid())
    or private.is_household_member(household_id)
  )
  with check (
    (
      user_id = (select auth.uid())
      or private.is_household_member(household_id)
    )
    and (household_id is null or private.is_household_member(household_id))
    and (
      assignee_id is null
      or exists (
        select 1 from public.household_members m
        where m.id = assignee_id and m.household_id = tasks.household_id
      )
    )
  );

create policy tasks_delete on public.tasks for delete to authenticated
  using (
    user_id = (select auth.uid())
    or private.is_household_member(household_id)
  );

-- Files remember the household. A task delete cascades to attachments after the
-- task row is gone, so the queue trigger cannot look the household up then.
alter table public.attachments
  add column household_id uuid references public.households (id) on delete set null;

update public.attachments a
set household_id = t.household_id
from public.tasks t
where t.id = a.task_id;

create function private.set_attachment_household() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  select t.household_id into new.household_id from public.tasks t where t.id = new.task_id;
  return new;
end;
$$;

create trigger attachments_set_household before insert or update of task_id on public.attachments
  for each row execute function private.set_attachment_household();

create function private.sync_attachment_household() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.household_id is distinct from old.household_id then
    update public.attachments set household_id = new.household_id where task_id = new.id;
  end if;
  return new;
end;
$$;

create trigger tasks_sync_attachment_household after update of household_id on public.tasks
  for each row execute function private.sync_attachment_household();

-- Queue rows remember the household so a member can drain them after the task is gone.
alter table public.file_deletions
  add column household_id uuid references public.households (id) on delete set null;

create index file_deletions_household_idx on public.file_deletions (household_id)
  where household_id is not null;

create or replace function public.queue_file_deletion() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  hid uuid := old.household_id;
begin
  if hid is null then
    select t.household_id into hid from public.tasks t where t.id = old.task_id;
  end if;
  insert into public.file_deletions (storage_path, user_id, household_id)
  select old.storage_path, old.user_id, hid
  where exists (select 1 from auth.users u where u.id = old.user_id)
  on conflict (storage_path) do nothing;
  return old;
end;
$$;

drop policy file_deletions_select on public.file_deletions;
drop policy file_deletions_delete on public.file_deletions;

create policy file_deletions_select on public.file_deletions for select to authenticated
  using (
    user_id = (select auth.uid())
    or (household_id is not null and private.is_household_member(household_id))
    or exists (
      select 1 from public.tasks t
      where t.household_id is not null
        and private.is_household_member(t.household_id)
        and file_deletions.storage_path like (t.user_id::text || '/' || t.id::text || '/%')
    )
  );

create policy file_deletions_delete on public.file_deletions for delete to authenticated
  using (
    user_id = (select auth.uid())
    or (household_id is not null and private.is_household_member(household_id))
    or exists (
      select 1 from public.tasks t
      where t.household_id is not null
        and private.is_household_member(t.household_id)
        and file_deletions.storage_path like (t.user_id::text || '/' || t.id::text || '/%')
    )
  );

drop policy attachments_select_access on storage.objects;

create policy attachments_select_access on storage.objects
  for select to authenticated
  using (
    bucket_id = 'attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or private.can_access_task(((storage.foldername(name))[2])::uuid)
      or exists (
        select 1 from public.file_deletions d
        where d.storage_path = name
          and (
            d.user_id = (select auth.uid())
            or (d.household_id is not null and private.is_household_member(d.household_id))
          )
      )
    )
  );

drop policy attachments_delete_access on storage.objects;

create policy attachments_delete_access on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or private.can_access_task(((storage.foldername(name))[2])::uuid)
      or exists (
        select 1 from public.file_deletions d
        where d.storage_path = name
          and (
            d.user_id = (select auth.uid())
            or (d.household_id is not null and private.is_household_member(d.household_id))
          )
      )
    )
  );
