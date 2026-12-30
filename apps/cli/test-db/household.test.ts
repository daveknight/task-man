/**
 * Household sharing against local Supabase: the Household tag, assignees, and row-level security
 * as real signed-in members.
 */
import { writeAssignee } from '@app/data';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportAll } from '../src/backup.ts';
import { loadBoard, reset, seed } from '../src/commands.ts';
import { connection, DEFAULT_SEED_FILE, DEV_USER } from '../src/config.ts';
import { adminClient, devUserId } from '../src/db.ts';

const SPOUSE = { email: 'spouse@example.com', password: 'spouse-password' };
const STRANGER = { email: 'stranger-household@example.com', password: 'stranger-password' };

const conn = connection();
const admin = adminClient();
const created: string[] = [];

let dev: SupabaseClient;
let spouse: SupabaseClient;
let stranger: SupabaseClient;
let householdId: string;
let kidId: string;
let spouseMemberId: string;
let devId: string;
let devMemberId: string;

async function signedIn(email: string, password: string): Promise<SupabaseClient> {
  const client = createClient(conn.url, conn.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

async function ensureUser(email: string, password: string, name: string): Promise<string> {
  const { data } = await admin.auth.admin.listUsers({ perPage: 200 });
  const existing = data.users.find((u) => u.email === email);
  if (existing) return existing.id;
  const res = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } });
  if (res.error) throw res.error;
  return res.data.user.id;
}

beforeAll(async () => {
  devId = await devUserId(admin);
  await ensureUser(SPOUSE.email, SPOUSE.password, 'Spouse');
  const strangerId = await ensureUser(STRANGER.email, STRANGER.password, 'Stranger');
  await admin.from('household_members').delete().eq('user_id', strangerId);
  dev = await signedIn(DEV_USER.email, DEV_USER.password);
  spouse = await signedIn(SPOUSE.email, SPOUSE.password);
  stranger = await signedIn(STRANGER.email, STRANGER.password);
  const people = await dev.rpc('household_people');
  householdId = people.data![0].household_id;
  kidId = people.data!.find((row: { display_name: string; user_id: string | null }) => row.user_id == null)?.id;
  spouseMemberId = people.data!.find((row: { display_name: string }) => row.display_name === 'Spouse')!.id;
  devMemberId = people.data!.find((row: { user_id: string | null }) => row.user_id === devId)!.id;
});

afterAll(async () => {
  if (created.length > 0) await admin.from('tasks').delete().in('id', created);
});

describe('household membership', () => {
  it('links a newly created login to the one household', async () => {
    const people = await spouse.rpc('household_people');
    expect(people.error).toBeNull();
    expect(people.data!.some((row: { display_name: string }) => row.display_name === 'Spouse')).toBe(true);
    expect(people.data!.some((row: { display_name: string; user_id: string | null }) => row.display_name === 'Kid' && row.user_id == null)).toBe(true);
  });
});

describe('sharing by the Household tag', () => {
  it('hides an unshared task from the other member', async () => {
    const inserted = await dev.from('tasks').insert({ title: 'Private errand' }).select().single();
    created.push(inserted.data!.id);
    const seen = await spouse.from('tasks').select('id').eq('id', inserted.data!.id);
    expect(seen.data).toEqual([]);
  });

  it('lets any member read, edit, complete and delete a shared task', async () => {
    const inserted = await dev.from('tasks').insert({ title: 'Shared dishes', household_id: householdId }).select().single();
    created.push(inserted.data!.id);
    const seen = await spouse.from('tasks').select('title').eq('id', inserted.data!.id).single();
    expect(seen.data!.title).toBe('Shared dishes');
    const edited = await spouse.from('tasks').update({ title: 'Shared dishes tonight' }).eq('id', inserted.data!.id).select().single();
    expect(edited.data!.title).toBe('Shared dishes tonight');
    const assigned = await spouse.from('tasks').update({ assignee_id: spouseMemberId }).eq('id', inserted.data!.id).select().single();
    expect(assigned.data!.assignee_id).toBe(spouseMemberId);
    const strangerSees = await stranger.from('tasks').select('id').eq('id', inserted.data!.id);
    expect(strangerSees.data).toEqual([]);
    const deleted = await spouse.from('tasks').update({ deleted_at: new Date().toISOString(), deleted_on: '2026-11-18' }).eq('id', inserted.data!.id).select().single();
    expect(deleted.data!.deleted_at).toBeTruthy();
  });

  it('lets a member keep their own tags and board order on a shared task', async () => {
    const inserted = await dev.from('tasks').insert({ title: 'Shared laundry', household_id: householdId, assignee_id: spouseMemberId }).select().single();
    created.push(inserted.data!.id);
    const tag = await spouse.from('tags').insert({ name: 'Weekend' }).select().single();
    const link = await spouse.from('task_tags').insert({ task_id: inserted.data!.id, tag_id: tag.data!.id });
    expect(link.error).toBeNull();
    const position = await spouse.from('task_positions').insert({ view_id: 'main', task_id: inserted.data!.id, sort_key: 'a1' });
    expect(position.error).toBeNull();
    if (kidId) {
      const kid = await spouse.from('tasks').update({ assignee_id: kidId }).eq('id', inserted.data!.id).select().single();
      expect(kid.data!.assignee_id).toBe(kidId);
    }
    await spouse.from('tags').delete().eq('id', tag.data!.id);
  });

  it('does not let a member take ownership or insert a shared task as someone else', async () => {
    const inserted = await dev.from('tasks').insert({ title: 'Owned by Dev', household_id: householdId }).select().single();
    created.push(inserted.data!.id);
    const stolen = await spouse.from('tasks').update({ user_id: (await spouse.auth.getUser()).data.user!.id }).eq('id', inserted.data!.id).select();
    expect(stolen.error).toBeTruthy();
    const still = await dev.from('tasks').select('user_id,household_id,title').eq('id', inserted.data!.id).single();
    expect(still.data!.title).toBe('Owned by Dev');
    expect(still.data!.household_id).toBe(householdId);
    expect(still.data!.user_id).toBe(inserted.data!.user_id);

    const forged = await spouse.from('tasks').insert({ title: 'Forged owner', household_id: householdId, user_id: inserted.data!.user_id }).select();
    expect(forged.error).toBeTruthy();
    expect(forged.data).toBeNull();
  });
});

describe('Take and export', () => {
  it('puts a taken task at the top of Ready on the taker\'s board', async () => {
    const mine = await dev.from('tasks').insert({ title: 'Already ready' }).select().single();
    created.push(mine.data!.id);
    await dev.from('task_positions').insert({ view_id: 'main', task_id: mine.data!.id, sort_key: 'a1' });
    const shared = await spouse.from('tasks').insert({ title: 'Take this', household_id: householdId }).select().single();
    created.push(shared.data!.id);
    await writeAssignee({ db: dev, userId: devId }, shared.data!.id, devMemberId, '2026-11-18');
    const position = await dev.from('task_positions').select('sort_key').eq('task_id', shared.data!.id).eq('view_id', 'main').maybeSingle();
    expect(position.data?.sort_key).toBeTruthy();
    const board = await loadBoard(dev, devId, { today: '2026-11-18', completed: false, trash: false });
    const ready = board.sections.find((section) => section.id === 'ready')?.tasks.map((task) => task.title) ?? [];
    expect(ready[0]).toBe('Take this');
  });

  it('keeps an existing main-board position when the owner takes their own task', async () => {
    const shared = await dev.from('tasks').insert({ title: 'Mine already placed', household_id: householdId }).select().single();
    created.push(shared.data!.id);
    await dev.from('task_positions').insert({ view_id: 'main', task_id: shared.data!.id, sort_key: 'keep-me' });
    await writeAssignee({ db: dev, userId: devId }, shared.data!.id, devMemberId, '2026-11-18');
    const position = await dev.from('task_positions').select('sort_key').eq('task_id', shared.data!.id).eq('view_id', 'main').single();
    expect(position.data!.sort_key).toBe('keep-me');
  });

  it('exports household tasks owned by the other member and their completions', async () => {
    const shared = await spouse.from('tasks').insert({ title: 'Spouse dishes', household_id: householdId }).select().single();
    created.push(shared.data!.id);
    const completion = await spouse.from('task_completions').insert({
      task_id: shared.data!.id,
      occurrence_due: '2026-11-18',
      kind: 'done',
      completed_on: '2026-11-18',
      completed_at: '2026-11-18T18:00:00.000Z',
      snapshot: { title: 'Spouse dishes', dueDate: '2026-11-18', sortKey: null },
    });
    expect(completion.error).toBeNull();
    const backup = await exportAll({ db: admin, userId: devId });
    expect(backup.tasks.some((task) => task.id === shared.data!.id && task.title === 'Spouse dishes')).toBe(true);
    expect((backup.completions ?? []).some((row) => row.task_id === shared.data!.id)).toBe(true);
    const personal = await spouse.from('tasks').insert({ title: 'Spouse secret' }).select().single();
    created.push(personal.data!.id);
    const again = await exportAll({ db: admin, userId: devId });
    expect(again.tasks.some((task) => task.id === personal.data!.id)).toBe(false);
  });
});

describe('CLI reset', () => {
  it('removes household tasks owned by the other member and leaves their personal tasks', async () => {
    const shared = await spouse.from('tasks').insert({ title: 'Spouse shared', household_id: householdId }).select().single();
    const personal = await spouse.from('tasks').insert({ title: 'Spouse private' }).select().single();
    created.push(shared.data!.id, personal.data!.id);
    try {
      await reset(admin, devId);
      expect((await admin.from('tasks').select('id').eq('id', shared.data!.id)).data).toEqual([]);
      expect((await admin.from('tasks').select('title').eq('id', personal.data!.id).single()).data!.title).toBe('Spouse private');
    } finally {
      await seed(admin, devId, { file: DEFAULT_SEED_FILE, today: '2026-11-18', reset: false });
    }
  });
});
