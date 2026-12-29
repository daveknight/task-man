/**
 * Household sharing against local Supabase: the Household tag, assignees, and row-level security
 * as real signed-in members.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connection, DEV_USER } from '../src/config.ts';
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
  await devUserId(admin);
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
});
