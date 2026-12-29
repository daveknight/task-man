import { expect, test } from '@playwright/test';
import { cli, cliJsonOn, cliOn, openBoard, reseed, row, TODAY } from './helpers';

test.beforeEach(async ({ page }) => {
  reseed();
  await openBoard(page);
});

test('the checkbox appears only with a due date, defaults off, and a pass shows as Expired', async ({ page }) => {
  await row(page, 'Schedule next drum lesson').click();
  const editor = page.locator('[data-slot=task-editor]');
  await expect(editor.getByRole('checkbox', { name: 'Expires after due date' })).toHaveCount(0);

  cli('add', 'Pass the parcel', '--due', TODAY, '--expires');
  await page.reload();
  await row(page, 'Pass the parcel').click();
  const box = editor.getByRole('checkbox', { name: 'Expires after due date' });
  await expect(box).toBeVisible();
  await expect(box).toBeChecked();

  await page.goto(`/?today=2026-11-19`);
  await expect(page.locator('[data-section=ready] [data-slot=task-row]').first()).toBeVisible();
  await expect(row(page, 'Pass the parcel')).toHaveCount(0);
  expect(cliJsonOn<{ placement: string }>('2026-11-19', 'show', 'Pass the parcel').placement).toBe('completed');

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Completed log', exact: true }).click();
  const passed = page.locator('[data-slot=log-row]', { hasText: 'Pass the parcel' });
  await expect(passed).toBeVisible();
  await expect(passed).toHaveAttribute('data-finish', 'passed');
  await expect(passed.getByText('Expired', { exact: true })).toBeVisible();

  const log = cliJsonOn<{ weeks: { days: { entries: { title: string; finish: string }[] }[] }[] }>('2026-11-19', 'log');
  expect(log.weeks.flatMap((week) => week.days.flatMap((day) => day.entries)).find((entry) => entry.title === 'Pass the parcel')?.finish).toBe('passed');
});

test('undo of a pass restores the task and turns the checkbox off', async ({ page }) => {
  cli('add', 'Keep the receipt', '--due', TODAY, '--expires');
  await page.goto(`/?today=2026-11-19`);
  await expect(page.locator('[data-section=ready] [data-slot=task-row]').first()).toBeVisible();
  await expect(row(page, 'Keep the receipt')).toHaveCount(0);

  cliOn('2026-11-19', 'undone', 'Keep the receipt');
  await page.goto(`/?today=2026-11-19`);
  await expect(row(page, 'Keep the receipt')).toBeVisible();
  await row(page, 'Keep the receipt').click();
  const box = page.locator('[data-slot=task-editor]').getByRole('checkbox', { name: 'Expires after due date' });
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  expect(cliJsonOn<{ task: { dueDate: string | null } }>('2026-11-19', 'show', 'Keep the receipt').task.dueDate).toBe(TODAY);
});

test('a repeating task without the checkbox stays overdue', async ({ page }) => {
  await page.goto(`/?today=2026-11-19`);
  await expect(page.locator('[data-section=ready] [data-slot=task-row]').first()).toBeVisible();
  const plants = cliJsonOn<{ task: { dueDate: string | null; completedAt: string | null } }>('2026-11-19', 'show', 'Water the plants');
  expect(plants.task.dueDate! < '2026-11-19').toBe(true);
  expect(plants.task.completedAt).toBeNull();
  await expect(row(page, 'Water the plants')).toBeVisible();
});

test('the sheet checkbox defaults off and can be turned on', async ({ page }) => {
  await row(page, 'Call the dentist to move cleaning').click();
  const box = page.locator('[data-slot=task-editor]').getByRole('checkbox', { name: 'Expires after due date' });
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
});
