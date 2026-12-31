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

const week = (page: Page) => page.locator('[data-slot=home-week]');
const chore = (page: Page, title: string) => page.locator('[data-slot=chore-row]', { hasText: title }).first();

test('Home todos shows this week grouped by day, with real tasks and mock chores', async ({ page }) => {
  cli('add', 'Call plumber', '--tags', 'Household', '--due', TODAY);
  cli('add', 'Pay the sitter', '--tags', 'Household', '--due', '2026-11-20');
  await page.reload();
  await openHome(page);

  await expect(week(page)).toBeVisible();
  await expect(page.locator('[data-slot=home-week-title]')).toHaveText('This week');
  await expect(page.getByRole('button', { name: 'Previous week' })).toHaveCount(0);
  await expect(page.locator('[data-home-day="2026-11-18"]')).toContainText('Call plumber');
  await expect(page.locator('[data-home-day="2026-11-20"]')).toContainText('Pay the sitter');
  await expect(chore(page, 'Sweep the kitchen')).toBeVisible();
  await expect(page.locator('[data-slot=board]')).toHaveCount(0);
});

test('next week advances one week at a time and stops at 8 weeks ahead', async ({ page }) => {
  await openHome(page);
  await expect(page.locator('[data-slot=home-week-title]')).toHaveText('This week');

  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(page.locator('[data-slot=home-week-title]')).toHaveText('Next week');
  await expect(page.getByRole('button', { name: 'Previous week' })).toBeVisible();
  await expect(week(page)).toHaveAttribute('data-week-offset', '1');

  for (let i = 0; i < 7; i++) await page.getByRole('button', { name: 'Next week' }).click();
  await expect(week(page)).toHaveAttribute('data-week-offset', '8');
  await expect(page.getByRole('button', { name: 'Next week' })).toBeDisabled();
  await page.getByRole('button', { name: 'Next week' }).click({ force: true });
  await expect(week(page)).toHaveAttribute('data-week-offset', '8');
});

test('tapping a real Home todo opens the task sheet, and tapping a mock chore does nothing', async ({ page }) => {
  cli('add', 'Call plumber', '--tags', 'Household', '--due', TODAY);
  await page.reload();
  await openHome(page);

  await chore(page, 'Sweep the kitchen').click();
  await expect(page.locator('[data-slot=task-editor]')).toHaveCount(0);
  await expect(page.locator('[data-slot=chore-row] [data-slot=take]')).toHaveCount(0);
  await expect(chore(page, 'Sweep the kitchen').getByRole('checkbox')).toHaveCount(0);

  await row(page, 'Call plumber').getByRole('button', { name: 'Call plumber', exact: true }).click();
  await expect(page.locator('[data-slot=task-editor]')).toBeVisible();
  await expect(page.locator('[data-slot=task-editor]')).toContainText('Call plumber');
});
