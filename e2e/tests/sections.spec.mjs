// Books with sections (Hello Interview) show their chapters in dropdowns that remember being open.
import { expect, screenshot, test } from '../helpers/fixtures.mjs';
import { expectView, loadBank, openApp, showBook } from '../helpers/app.mjs';

test('section dropdowns open, close, hold the chapters in course order and survive a reload', async ({ page }, testInfo) => {
  await openApp(page);
  const bank = await loadBank(page);
  const book = bank.books.find((entry) => Array.isArray(entry.sections) && entry.sections.length > 1);
  test.skip(!book, 'no book with sections in the data');
  await showBook(page, bank, book.key);

  const groups = page.locator('details.section-group');
  await expect(groups).toHaveCount(book.sections.length);
  await expect(groups.locator('.section-title')).toHaveText(book.sections.map((section) => section.title));
  // Every chapter of the book sits in exactly one dropdown.
  await expect(page.locator('.chapter-row')).toHaveCount(book.chapters.length);

  // Exactly one section starts open: the one with the next chapter to learn.
  await expect(page.locator('details.section-group[open]')).toHaveCount(1);

  // Open the last section: its first chapter is numbered by its place in the course.
  const last = groups.last();
  await last.locator('summary').click();
  await expect(last).toHaveAttribute('open', '');
  const lastRows = last.locator('.chapter-row');
  await expect(lastRows.first()).toBeVisible();
  const before = book.sections.slice(0, -1).reduce((sum, section) => sum + section.groups.reduce((n, group) => n + group.chapters.length, 0), 0);
  await expect(lastRows.first().locator('.num')).toHaveText(String(before + 1));
  if (process.env.SHOT_DIR) await screenshot(page, { path: process.env.SHOT_DIR + '/sections-' + testInfo.project.name + '.png' });

  // Close the first one; after a reload the same dropdowns are open.
  await groups.first().locator('summary').click();
  await expect(groups.first()).not.toHaveAttribute('open', '');
  await page.reload();
  await expectView(page, 'home');
  await expect(page.locator('details.section-group').last()).toHaveAttribute('open', '');
  await expect(page.locator('details.section-group').first()).not.toHaveAttribute('open', '');

  // A chapter row inside a dropdown opens the chapter.
  await page.locator('details.section-group').last().locator('.chapter-row').first().click();
  await expectView(page, 'chapter');
  await expect(page.locator('.chapter-head .num')).toHaveText(String(before + 1));
});
