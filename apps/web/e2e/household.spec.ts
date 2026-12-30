import { expect, test, type Page } from '@playwright/test';
import { cli, cliJson, openBoard, reseed, row, showTask } from './helpers';

test.beforeEach(async ({ page }) => {
  reseed();
  await openBoard(page);
});

const editor = (page: Page) => page.locator('[data-slot=task-editor]');
const picker = (page: Page) => page.locator('[data-slot=tag-picker]');

async function openTask(page: Page, title: string) {
  await row(page, title).getByText(title).click();
  await expect(editor(page)).toBeVisible();
}

test('the Household tag shares a task, and an unclaimed one leaves the personal board', async ({ page }) => {
  cli('add', 'Take out recycling', '--tags', 'Household');
  await page.reload();
  await expect(row(page, 'Take out recycling')).toHaveCount(0);
  const found = cliJson<{ task: { title: string; householdId: string | null } }[]>('search', 'recycling');
  expect(found.some((item) => item.task.title === 'Take out recycling' && item.task.householdId)).toBe(true);
});

test('assigning a household member puts the task on that board', async ({ page }) => {
  cli('add', 'Feed the cat', '--assign', 'Dev User');
  await page.reload();
  await expect(row(page, 'Feed the cat')).toBeVisible();
  await openTask(page, 'Feed the cat');
  await expect(editor(page).locator('[data-field=Assignee]')).toContainText('Dev User');
  await expect(editor(page).locator('[data-field=Tags]')).toContainText('Household');
});

test('assigning the other login takes the task off this board', async ({ page }) => {
  cli('add', 'Pay the sitter', '--assign', 'Spouse');
  await page.reload();
  await expect(row(page, 'Pay the sitter')).toHaveCount(0);
});

test('the sheet can assign, unclaim, and name a kid', async ({ page }) => {
  cli('add', 'Water plants');
  await page.reload();
  await openTask(page, 'Water plants');
  await expect(editor(page).locator('[data-field=Assignee]')).toContainText('No assignee');
  await editor(page).locator('[data-field=Assignee]').click();
  await page.getByRole('menuitem', { name: 'Dev User' }).click();
  await expect(editor(page).locator('[data-field=Assignee]')).toContainText('Dev User');
  await expect(editor(page).locator('[data-field=Tags]')).toContainText('Household');
  await expect.poll(() => showTask('Water plants').task.tags.map((tag) => tag.name)).toContain('Household');

  await editor(page).locator('[data-field=Assignee]').click();
  await page.getByRole('menuitem', { name: 'No assignee' }).click();
  await expect(page.locator('[data-slot=task-row]', { hasText: 'Water plants' })).toHaveCount(0);
  expect(showTask('Water plants').task.householdId).toBeTruthy();
  expect(showTask('Water plants').task.assigneeId).toBeNull();

  cli('edit', 'Water plants', '--assign', 'Dev User');
  await page.reload();
  await openTask(page, 'Water plants');
  await editor(page).locator('[data-field=Assignee]').click();
  await page.getByRole('menuitem', { name: 'Add a name' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Sam');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await editor(page).locator('[data-field=Assignee]').click();
  await page.getByRole('menuitem', { name: 'Sam', exact: true }).click();
  await expect(page.locator('[data-slot=task-row]', { hasText: 'Water plants' })).toHaveCount(0);
  expect(cli('household')).toContain('Sam (no login)');
});

test('a shared task on this board can take this owner\'s tags', async ({ page }) => {
  cli('add', 'Buy milk', '--assign', 'Dev User');
  await page.reload();
  await openTask(page, 'Buy milk');
  await editor(page).locator('[data-field=Tags]').click();
  await expect(picker(page)).toBeVisible();
  await picker(page).getByRole('option', { name: 'work', exact: true }).click();
  await expect(editor(page).locator('[data-field=Tags]')).toContainText('Household');
  await expect(editor(page).locator('[data-field=Tags]')).toContainText('work');
  await picker(page).getByRole('option', { name: 'Household', exact: true }).click();
  await expect(editor(page).locator('[data-field=Tags]')).not.toContainText('Household');
  await expect(row(page, 'Buy milk')).toBeVisible();
});

test('search finds an unclaimed household task the board hides', async ({ page }) => {
  cli('add', 'Take out recycling', '--tags', 'Household');
  await page.reload();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByPlaceholder('Search tasks').fill('recycling');
  await expect(page.getByRole('option', { name: /Take out recycling/ })).toBeVisible();
});

test('a repeating household task comes back unclaimed', async ({ page }) => {
  cli('add', 'Bins out', '--assign', 'Dev User', '--due', 'today', '--repeat', 'weekly');
  await page.reload();
  await expect(row(page, 'Bins out')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Complete Bins out' }).click();
  await expect.poll(() => showTask('Bins out').task.assigneeId).toBeNull();
  expect(showTask('Bins out').task.householdId).toBeTruthy();
  expect(cliJson<{ task: { expiresAfterDue?: boolean } }>('show', 'Bins out').task.expiresAfterDue).toBe(true);
  await page.reload();
  await expect(row(page, 'Bins out')).toHaveCount(0);
});
