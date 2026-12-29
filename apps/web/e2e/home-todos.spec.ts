import { expect, test, type Page } from '@playwright/test';
import { cli, cliJson, openBoard, reseed, row, showTask, TODAY } from './helpers';

test.beforeEach(async ({ page }) => {
  reseed();
  await openBoard(page);
});

async function openHome(page: Page) {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Home todos', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home todos' })).toBeVisible();
}

const take = (page: Page, title: string) => row(page, title).getByRole('button', { name: 'Take', exact: true });

test('Home todos lists household tasks, hides tags, and Take puts one on this board', async ({ page }) => {
  cli('add', 'Take out recycling', '--tags', 'Household,errands');
  cli('add', 'Feed the cat', '--assign', 'Dev User');
  await page.reload();
  await expect(row(page, 'Take out recycling')).toHaveCount(0);
  await expect(row(page, 'Feed the cat')).toBeVisible();

  await openHome(page);
  await expect(page).toHaveURL(new RegExp(`/home\\?today=${TODAY}$`));
  await expect(row(page, 'Take out recycling')).toBeVisible();
  await expect(row(page, 'Feed the cat')).toBeVisible();
  await expect(row(page, 'Take out recycling').locator('[data-slot=tag-chip]')).toHaveCount(0);
  await expect(row(page, 'Feed the cat').locator('[data-slot=assignee-name]')).toHaveText('Dev User');
  await expect(take(page, 'Take out recycling')).toBeVisible();

  await take(page, 'Take out recycling').click();
  await expect(row(page, 'Take out recycling').locator('[data-slot=assignee-name]')).toHaveText('Dev User');
  await expect(take(page, 'Take out recycling')).toHaveCount(0);
  expect(showTask('Take out recycling').task.assigneeId).toBeTruthy();

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: 'TaskMan' })).toBeVisible();
  await expect(row(page, 'Take out recycling')).toBeVisible();
});

test('assigning another member keeps the todo on Home todos and off this board', async ({ page }) => {
  cli('add', 'Pay the sitter', '--tags', 'Household');
  await page.reload();
  await openHome(page);
  await row(page, 'Pay the sitter').getByRole('button', { name: 'Pay the sitter', exact: true }).click();
  await page.locator('[data-slot=task-editor] [data-field=Assignee]').click();
  await page.getByRole('menuitem', { name: 'Spouse' }).click();
  await expect(row(page, 'Pay the sitter')).toBeVisible();
  await expect(row(page, 'Pay the sitter').locator('[data-slot=assignee-name]')).toHaveText('Spouse');
  await expect(page.locator('[data-slot=task-editor] [data-field=Tags]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: 'TaskMan' })).toBeVisible();
  await expect(row(page, 'Pay the sitter')).toHaveCount(0);
});

test('a kid can be named on Home todos without a login', async ({ page }) => {
  cli('add', 'Unload dishwasher', '--assign', 'Kid');
  await page.reload();
  await openHome(page);
  await expect(row(page, 'Unload dishwasher')).toBeVisible();
  await expect(row(page, 'Unload dishwasher').locator('[data-slot=assignee-name]')).toHaveText('Kid');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(row(page, 'Unload dishwasher')).toHaveCount(0);
});

test('the Home todos address survives a refresh, and Back returns to the board', async ({ page }) => {
  cli('add', 'Water plants', '--tags', 'Household');
  await page.goto(`/home?today=${TODAY}`);
  await expect(page.getByRole('heading', { name: 'Home todos' })).toBeVisible();
  await expect(row(page, 'Water plants')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: 'TaskMan' })).toBeVisible();
});

test('an unclaimed repeating household task expires and the log says Expired', async ({ page }) => {
  cli('add', 'Bins out', '--tags', 'Household', '--due', TODAY, '--repeat', 'weekly');
  expect(showTask('Bins out').task.assigneeId).toBeNull();
  await page.goto(`/?today=2026-11-19`);
  await expect(page.locator('[data-section=ready] [data-slot=task-row]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Completed log', exact: true }).click();
  const passed = page.locator('[data-slot=log-row]', { hasText: 'Bins out' });
  await expect(passed).toBeVisible();
  await expect(passed.getByText('Expired', { exact: true })).toBeVisible();
});

test('cli home lists the same household tasks', async () => {
  cli('add', 'Take out recycling', '--tags', 'Household');
  const home = cliJson<{ sections: { tasks: { title: string }[] }[] }>('home');
  expect(home.sections.some((section) => section.tasks.some((task) => task.title === 'Take out recycling'))).toBe(true);
  const board = cliJson<{ sections: { tasks: { title: string }[] }[] }>('board');
  expect(board.sections.some((section) => section.tasks.some((task) => task.title === 'Take out recycling'))).toBe(false);
});
