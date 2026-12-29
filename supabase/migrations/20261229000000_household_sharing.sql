-- Household planner phase 1: one household, membership, the Household tag as sharing,
-- and an assignee. Existing tasks stay personal. Sign-up stays off; creating a user
-- links them to the one household.
-- allow-data-change: backfill links existing auth users to the one household. Existing tasks stay personal (household_id stays null). Constraint changes only widen keys so two people can keep their own order and tags on a shared task.

-- households ------------------------------------------------------------------

create table public.households (
  id         uuid primary key default gen_random_uuid(),
  name       text not null default 'Household' check (length(btrim(name)) > 0),
  created_at timestamptz not null default now()
);

create table public.household_members (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  -- Empty for a kid who can be named as an assignee and has no login.
  user_id      uuid unique references auth.users (id) on delete cascade,
  -- Used for kids. Adults take the account name.
  display_name text,
  created_at   timestamptz not null default now(),
  constraint household_members_kid_name check (
    user_id is not null or (display_name is not null and length(btrim(display_name)) > 0)
  )
);

create index household_members_household_idx on public.household_members (household_id);

insert into public.households (id, name)
values ('00000000-0000-4000-8000-0000000000aa', 'Household');

-- Sharing and assignment on the task ------------------------------------------

alter table public.tasks
  add column household_id uuid references public.households (id),
  add column assignee_id uuid references public.household_members (id) on delete set null;

alter table public.tasks
  add constraint tasks_assignee_needs_household check (assignee_id is null or household_id is not null);

create index tasks_household_idx on public.tasks (household_id) where household_id is not null;
create index tasks_assignee_idx on public.tasks (assignee_id) where assignee_id is not null;

-- Related rows follow the task, not a composite (task_id, user_id) key.
-- Each person keeps their own board order and their own tags.

alter table public.task_positions drop constraint task_positions_pkey;
alter table public.task_positions drop constraint task_positions_task_id_user_id_fkey;
alter table public.task_positions add primary key (user_id, view_id, task_id);
alter table public.task_positions add constraint task_positions_task_id_fkey
  foreign key (task_id) references public.tasks (id) on delete cascade;

alter table public.subtasks drop constraint subtasks_task_id_user_id_fkey;
alter table public.subtasks add constraint subtasks_task_id_fkey
  foreign key (task_id) references public.tasks (id) on delete cascade;

alter table public.task_tags drop constraint task_tags_pkey;
alter table public.task_tags drop constraint task_tags_task_id_user_id_fkey;
alter table public.task_tags add primary key (user_id, task_id, tag_id);
alter table public.task_tags add constraint task_tags_task_id_fkey
  foreign key (task_id) references public.tasks (id) on delete cascade;

alter table public.task_completions drop constraint task_completions_task_id_user_id_fkey;
alter table public.task_completions add constraint task_completions_task_id_fkey
  foreign key (task_id) references public.tasks (id) on delete cascade;

alter table public.task_activities drop constraint task_activities_task_id_user_id_fkey;
alter table public.task_activities add constraint task_activities_task_id_fkey
  foreign key (task_id) references public.tasks (id) on delete cascade;

alter table public.attachments drop constraint attachments_task_id_user_id_fkey;
alter table public.attachments add constraint attachments_task_id_fkey
  foreign key (task_id) references public.tasks (id) on delete cascade;

-- Access helpers --------------------------------------------------------------

create function private.my_household_id() returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select household_id from public.household_members where user_id = (select auth.uid()) limit 1;
$$;

create function private.is_household_member(p_household uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_household is not null
    and exists (
      select 1 from public.household_members
      where household_id = p_household and user_id = (select auth.uid())
    );
$$;

create function private.can_access_task(p_task uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.tasks t
    where t.id = p_task
      and (
        t.user_id = (select auth.uid())
        or private.is_household_member(t.household_id)
      )
  );
$$;

create function private.account_display_name(p_user uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(u.raw_user_meta_data->>'name'), ''),
    nullif(split_part(u.email, '@', 1), ''),
    'You'
  )
  from auth.users u
  where u.id = p_user;
$$;

create function private.member_display_name(p_member uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when m.user_id is null then m.display_name
    else private.account_display_name(m.user_id)
  end
  from public.household_members m
  where m.id = p_member;
$$;

-- Link every login to the one household. Kids are added by hand, with no user_id.
create function private.link_household_user() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  hid uuid;
begin
  select id into hid from public.households order by created_at, id limit 1;
  if hid is null then
    return new;
  end if;
  insert into public.household_members (household_id, user_id)
  values (hid, new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.link_household_user();

insert into public.household_members (household_id, user_id)
select '00000000-0000-4000-8000-0000000000aa', u.id
from auth.users u
on conflict (user_id) do nothing;

-- People the assignee picker can name. Adults use the account name.
create function public.household_people(p_user uuid default null)
returns table (id uuid, household_id uuid, user_id uuid, display_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := coalesce((select auth.uid()), p_user);
  hid uuid;
begin
  if (select auth.uid()) is not null and p_user is not null and p_user is distinct from (select auth.uid()) then
    raise exception 'cannot read another user''s household';
  end if;
  select m.household_id into hid from public.household_members m where m.user_id = actor limit 1;
  return query
    select m.id, m.household_id, m.user_id,
      case when m.user_id is null then m.display_name else private.account_display_name(m.user_id) end
    from public.household_members m
    where m.household_id = hid
    order by 4, m.id;
end;
$$;

revoke all on function public.household_people(uuid) from public, anon;
grant execute on function public.household_people(uuid) to authenticated, service_role;

-- Row-level security ----------------------------------------------------------

alter table public.households enable row level security;
alter table public.household_members enable row level security;

create policy households_member on public.households for select to authenticated
  using (private.is_household_member(id));

create policy household_members_select on public.household_members for select to authenticated
  using (private.is_household_member(household_id));

-- A login member may add a kid (no user_id). Linking a login stays with the trigger.
create policy household_members_insert_kid on public.household_members for insert to authenticated
  with check (
    user_id is null
    and private.is_household_member(household_id)
    and display_name is not null
    and length(btrim(display_name)) > 0
  );

drop policy tasks_own on public.tasks;
create policy tasks_access on public.tasks for all to authenticated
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

drop policy task_positions_own on public.task_positions;
create policy task_positions_own on public.task_positions for all to authenticated
  using (user_id = (select auth.uid()) and private.can_access_task(task_id))
  with check (user_id = (select auth.uid()) and private.can_access_task(task_id));

drop policy subtasks_own on public.subtasks;
create policy subtasks_access on public.subtasks for all to authenticated
  using (private.can_access_task(task_id))
  with check (private.can_access_task(task_id));

drop policy task_tags_own on public.task_tags;
create policy task_tags_own on public.task_tags for all to authenticated
  using (user_id = (select auth.uid()) and private.can_access_task(task_id))
  with check (user_id = (select auth.uid()) and private.can_access_task(task_id));

drop policy task_completions_own on public.task_completions;
create policy task_completions_access on public.task_completions for all to authenticated
  using (private.can_access_task(task_id))
  with check (private.can_access_task(task_id));

drop policy task_activities_select_own on public.task_activities;
create policy task_activities_select on public.task_activities for select to authenticated
  using (private.can_access_task(task_id));

drop policy attachments_own on public.attachments;
create policy attachments_access on public.attachments for all to authenticated
  using (private.can_access_task(task_id))
  with check (private.can_access_task(task_id));

drop policy file_deletions_select_own on public.file_deletions;
drop policy file_deletions_delete_own on public.file_deletions;
create policy file_deletions_select on public.file_deletions for select to authenticated
  using (
    user_id = (select auth.uid())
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
    or exists (
      select 1 from public.tasks t
      where t.household_id is not null
        and private.is_household_member(t.household_id)
        and file_deletions.storage_path like (t.user_id::text || '/' || t.id::text || '/%')
    )
  );

drop policy attachments_select_own on storage.objects;
drop policy attachments_insert_own on storage.objects;
drop policy attachments_delete_own on storage.objects;

create policy attachments_select_access on storage.objects
  for select to authenticated
  using (
    bucket_id = 'attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or private.can_access_task(((storage.foldername(name))[2])::uuid)
    )
  );

create policy attachments_insert_access on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'attachments'
    and private.can_access_task(((storage.foldername(name))[2])::uuid)
  );

create policy attachments_delete_access on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or private.can_access_task(((storage.foldername(name))[2])::uuid)
    )
  );

-- History: record the actor, and sharing / assignee as fields -----------------

alter table public.task_activities drop constraint task_activities_field_check;
alter table public.task_activities
  add constraint task_activities_field_check check (field in (
    'title', 'description', 'status', 'flagged', 'startDate', 'hideUntil', 'dueDate',
    'expiresAfterDue', 'repeat', 'completed', 'deleted', 'subtask', 'tag', 'file',
    'household', 'assignee'
  ));

alter table private.activity_suppress drop constraint activity_suppress_pkey;
alter table private.activity_suppress add primary key (task_id);

create or replace function private.consume_activity_suppress(p_user uuid, p_task uuid) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  fresh boolean;
begin
  -- Signature stays (p_user, p_task); suppress is keyed by task so any member's follow-up counts.
  perform p_user;
  with gone as (
    delete from private.activity_suppress
    where task_id = p_task
    returning expires_at
  )
  select coalesce(bool_or(expires_at > now()), false) into fresh from gone;
  return coalesce(fresh, false);
end;
$$;

create or replace function public.note_occurrence_followup(p_task_id uuid, p_user_id uuid default null) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.actor_id(p_user_id);
begin
  insert into private.activity_suppress (user_id, task_id, expires_at)
  values (v_user, p_task_id, now() + interval '30 seconds')
  on conflict (task_id) do update set expires_at = excluded.expires_at, user_id = excluded.user_id;
end;
$$;

create or replace function public.clear_occurrence_followup(p_task_id uuid, p_user_id uuid default null) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.actor_id(p_user_id);
  delete from private.activity_suppress where task_id = p_task_id;
end;
$$;

create or replace function private.record_task_activity() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  batch uuid := extensions.gen_random_uuid();
  seq int := 0;
  at_time timestamptz := now();
  actor uuid := coalesce(auth.uid(), new.user_id);
begin
  if tg_op = 'INSERT' then
    perform private.add_activity(actor, new.id, batch, 0, 'created', 'title', null, to_jsonb(new.title), coalesce(new.created_at, now()));
    return new;
  end if;

  if private.consume_activity_suppress(new.user_id, new.id) then
    if new.expires_after_due is distinct from old.expires_after_due then
      perform private.add_activity(actor, new.id, batch, 0, 'changed', 'expiresAfterDue', to_jsonb(old.expires_after_due), to_jsonb(new.expires_after_due), at_time);
    end if;
    if new.assignee_id is distinct from old.assignee_id then
      perform private.add_activity(actor, new.id, batch, 1, 'changed', 'assignee', to_jsonb(private.member_display_name(old.assignee_id)), to_jsonb(private.member_display_name(new.assignee_id)), at_time);
    end if;
    return new;
  end if;

  if new.title is distinct from old.title then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'title', to_jsonb(old.title), to_jsonb(new.title), at_time);
  end if;
  if new.description is distinct from old.description then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'description', to_jsonb(old.description), to_jsonb(new.description), at_time);
  end if;
  if new.flagged is distinct from old.flagged then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'flagged', to_jsonb(old.flagged), to_jsonb(new.flagged), at_time);
  end if;
  if new.start_date is distinct from old.start_date then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'startDate', to_jsonb(old.start_date), to_jsonb(new.start_date), at_time);
  end if;
  if new.hide_until is distinct from old.hide_until then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'hideUntil', to_jsonb(old.hide_until), to_jsonb(new.hide_until), at_time);
  end if;
  if new.due_date is distinct from old.due_date then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'dueDate', to_jsonb(old.due_date), to_jsonb(new.due_date), at_time);
  end if;
  if new.expires_after_due is distinct from old.expires_after_due then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'expiresAfterDue', to_jsonb(old.expires_after_due), to_jsonb(new.expires_after_due), at_time);
  end if;
  if new.repeat is distinct from old.repeat then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'repeat', old.repeat, new.repeat, at_time);
  end if;
  if new.household_id is distinct from old.household_id then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'household', to_jsonb(old.household_id is not null), to_jsonb(new.household_id is not null), at_time);
  end if;
  if new.assignee_id is distinct from old.assignee_id then
    seq := seq + 1;
    perform private.add_activity(actor, new.id, batch, seq, 'changed', 'assignee', to_jsonb(private.member_display_name(old.assignee_id)), to_jsonb(private.member_display_name(new.assignee_id)), at_time);
  end if;
  if new.status is distinct from old.status then
    seq := seq + 1;
    perform private.add_activity(
      actor, new.id, batch, seq, 'changed', 'status',
      private.section_context(old.status, old.start_date, old.completed_at, old.completed_on, old.deleted_at, old.deleted_on),
      private.section_context(new.status, new.start_date, new.completed_at, new.completed_on, new.deleted_at, new.deleted_on),
      at_time
    );
  end if;
  if new.completed_at is distinct from old.completed_at or new.completed_on is distinct from old.completed_on then
    seq := seq + 1;
    perform private.add_activity(
      actor, new.id, batch, seq, 'changed', 'completed',
      private.section_context(old.status, old.start_date, old.completed_at, old.completed_on, old.deleted_at, old.deleted_on),
      private.section_context(new.status, new.start_date, new.completed_at, new.completed_on, new.deleted_at, new.deleted_on),
      at_time
    );
  end if;
  if new.deleted_at is distinct from old.deleted_at or new.deleted_on is distinct from old.deleted_on then
    seq := seq + 1;
    perform private.add_activity(
      actor, new.id, batch, seq, 'changed', 'deleted',
      private.section_context(old.status, old.start_date, old.completed_at, old.completed_on, old.deleted_at, old.deleted_on),
      private.section_context(new.status, new.start_date, new.completed_at, new.completed_on, new.deleted_at, new.deleted_on),
      at_time
    );
  end if;
  return new;
end;
$$;

create or replace function private.record_subtask_activity() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_task uuid;
  batch uuid := extensions.gen_random_uuid();
  seq int := 0;
  at_time timestamptz := now();
  actor uuid;
begin
  if tg_op = 'DELETE' then
    v_user := old.user_id;
    v_task := old.task_id;
  else
    v_user := new.user_id;
    v_task := new.task_id;
  end if;
  actor := coalesce(auth.uid(), v_user);

  if private.consume_activity_suppress(v_user, v_task) then
    return coalesce(new, old);
  end if;

  if not exists (select 1 from public.tasks t where t.id = v_task) then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    perform private.add_activity(actor, v_task, batch, 1, 'changed', 'subtask', null,
      jsonb_build_object('id', new.id, 'title', new.title, 'done', new.done), at_time);
    return new;
  end if;

  if tg_op = 'DELETE' then
    perform private.add_activity(actor, v_task, batch, 1, 'changed', 'subtask',
      jsonb_build_object('id', old.id, 'title', old.title, 'done', old.done), null, at_time);
    return old;
  end if;

  if new.title is distinct from old.title then
    seq := seq + 1;
    perform private.add_activity(actor, v_task, batch, seq, 'changed', 'subtask',
      jsonb_build_object('id', old.id, 'title', old.title, 'done', old.done),
      jsonb_build_object('id', new.id, 'title', new.title, 'done', old.done),
      at_time);
  end if;
  if new.done is distinct from old.done then
    seq := seq + 1;
    perform private.add_activity(actor, v_task, batch, seq, 'changed', 'subtask',
      jsonb_build_object('id', new.id, 'title', new.title, 'done', old.done),
      jsonb_build_object('id', new.id, 'title', new.title, 'done', new.done),
      at_time);
  end if;
  return new;
end;
$$;

create or replace function private.record_tag_activity() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_task uuid;
  v_tag uuid;
  v_name text;
  actor uuid;
begin
  if tg_op = 'DELETE' then
    v_user := old.user_id;
    v_task := old.task_id;
    v_tag := old.tag_id;
  else
    v_user := new.user_id;
    v_task := new.task_id;
    v_tag := new.tag_id;
  end if;
  actor := coalesce(auth.uid(), v_user);

  if not exists (select 1 from public.tasks t where t.id = v_task) then
    return coalesce(new, old);
  end if;

  select name into v_name from public.tags where id = v_tag and user_id = v_user;

  if tg_op = 'INSERT' then
    perform private.add_activity(actor, v_task, extensions.gen_random_uuid(), 1, 'changed', 'tag', null,
      jsonb_build_object('id', v_tag, 'name', coalesce(v_name, '')), now());
    return new;
  end if;

  perform private.add_activity(actor, v_task, extensions.gen_random_uuid(), 1, 'changed', 'tag',
    jsonb_build_object('id', v_tag, 'name', coalesce(v_name, '')), null, now());
  return old;
end;
$$;

create or replace function private.record_file_activity() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_task uuid;
  actor uuid;
begin
  if tg_op = 'DELETE' then
    v_user := old.user_id;
    v_task := old.task_id;
  else
    v_user := new.user_id;
    v_task := new.task_id;
  end if;
  actor := coalesce(auth.uid(), v_user);

  if not exists (select 1 from public.tasks t where t.id = v_task) then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    perform private.add_activity(actor, v_task, extensions.gen_random_uuid(), 1, 'changed', 'file', null,
      jsonb_build_object('id', new.id, 'filename', new.filename), now());
    return new;
  end if;

  perform private.add_activity(actor, v_task, extensions.gen_random_uuid(), 1, 'changed', 'file',
    jsonb_build_object('id', old.id, 'filename', old.filename), null, now());
  return old;
end;
$$;

-- Search finds the Household tag by name, and a tag filter can name it.

drop function public.search_tasks(text, boolean, boolean, uuid[]);

create function public.search_tasks(
  query text,
  include_completed boolean default false,
  flagged_only boolean default false,
  tag_ids uuid[] default '{}'
) returns setof public.tasks
language sql
stable
set search_path = ''
as $$
  with q as (
    select
      btrim(query) as text,
      websearch_to_tsquery('english', query) as ts,
      '%' || replace(replace(replace(btrim(query), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern
  )
  select t.*
  from public.tasks t, q
  where t.deleted_at is null
    and (include_completed or t.completed_at is null)
    and (not flagged_only or t.flagged)
    and (
      coalesce(cardinality(tag_ids), 0) = 0
      or not exists (
        select 1
        from unnest(tag_ids) as want (id)
        where not (
          (t.household_id is not null and t.household_id = want.id)
          or exists (
            select 1 from public.task_tags tt where tt.task_id = t.id and tt.tag_id = want.id
          )
        )
      )
    )
    and (
      q.text = ''
      or t.search @@ q.ts
      or t.title ilike q.pattern
      or t.description ilike q.pattern
      or (t.household_id is not null and 'household' ilike q.pattern)
      or exists (
        select 1
        from public.task_tags tt
        join public.tags g on g.id = tt.tag_id
        where tt.task_id = t.id and g.name ilike q.pattern
      )
    )
  order by
    (t.title ilike q.pattern) desc,
    ts_rank(t.search, q.ts) desc,
    t.created_at desc,
    t.id
  limit 200;
$$;

revoke all on function private.my_household_id() from public, anon, authenticated;
revoke all on function private.is_household_member(uuid) from public, anon, authenticated;
revoke all on function private.can_access_task(uuid) from public, anon, authenticated;
revoke all on function private.account_display_name(uuid) from public, anon, authenticated;
revoke all on function private.member_display_name(uuid) from public, anon, authenticated;
revoke all on function private.link_household_user() from public, anon, authenticated;

-- RLS policies run as the signed-in user, so those two helpers must be callable.
-- The private schema stays closed otherwise.
grant usage on schema private to authenticated;
grant execute on function private.is_household_member(uuid) to authenticated;
grant execute on function private.can_access_task(uuid) to authenticated;
