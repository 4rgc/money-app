const {test, expect, statement, preview, commitButton, row} = require('./fixtures.cjs');

test('a correction is transaction-local until the user explicitly saves an exact rule', async ({page}) => {
  await page.goto('/');
  await preview(page, statement('2026-11-01,Fictional shop #8,-12.00'));
  await commitButton(page).click();
  const purchase = row(page, 'Fictional shop #8');
  await purchase.getByLabel('Category', {exact: true}).fill('Shopping');
  await purchase.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(page.locator('#notice')).toHaveText('Transaction saved.');
  // Save re-renders the rows; a rule click before that lands on a detached row and its status never shows.
  await expect(page.locator('#report-status')).toHaveText(/^Showing /);
  await expect(purchase.getByLabel('Category', {exact: true})).toHaveValue('Shopping');
  await purchase.getByRole('button', {name: 'Save exact-description rule'}).click();
  await expect(purchase.getByRole('status', {name: 'Rule save status'})).toHaveText('Saved exact-description rule.');
});

test('saved exact rule applies after reload and always-review is visible', async ({page}) => {
  await page.goto('/');
  await preview(page, statement('2026-11-01,Fictional pharmacy #9,-12.00'));
  await commitButton(page).click();
  const first = row(page, 'Fictional pharmacy #9');
  await first.getByLabel('Category', {exact: true}).fill('Home');
  await first.getByRole('button', {name: 'Save exact-description rule'}).click();
  await expect(first.getByRole('status', {name: 'Rule save status'})).toHaveText('Saved exact-description rule.');

  await preview(page, statement('2026-11-02,Fictional pharmacy #9,-4.00'));
  await commitButton(page).click();
  await page.reload();
  const second = row(page, 'Fictional pharmacy #9').filter({hasText: '2026-11-02'});
  await expect(second.getByLabel('Category', {exact: true})).toHaveValue('Home');
  await expect(second).toContainText('Saved rule applied');
});

test('always-review rule marks a later matching import for review', async ({page}) => {
  await page.goto('/');
  await preview(page, statement('2026-11-01,Fictional toll booth,-2.00'));
  await commitButton(page).click();
  const first = row(page, 'Fictional toll booth');
  await first.getByLabel('Always review').check();
  await first.getByRole('button', {name: 'Save exact-description rule'}).click();
  await expect(first.getByRole('status', {name: 'Rule save status'})).toHaveText('Saved exact-description rule.');

  await preview(page, statement('2026-11-02,Fictional toll booth,-3.00'));
  await commitButton(page).click();
  const next = row(page, 'Fictional toll booth').filter({hasText: '2026-11-02'});
  await expect(next).toContainText('Rule needs review (always_review)');
});

test('remember-for-merchant requires an explicit merchant and reuses its category', async ({page}) => {
  await page.goto('/');
  await preview(page, statement('2026-11-01,Fictional merchant #2,-9.00'));
  await commitButton(page).click();
  const first = row(page, 'Fictional merchant #2');
  await first.getByLabel('Category', {exact: true}).fill('Dining');
  await first.getByLabel('Merchant identity').selectOption('__create__');
  await first.getByLabel('New merchant name').fill('Fictional Cafe');
  await first.getByLabel('Remember for merchant').check();
  await first.getByRole('button', {name: 'Save exact-description rule'}).click();
  await expect(first.getByRole('status', {name: 'Rule save status'})).toHaveText('Saved merchant rule.');

  await preview(page, statement('2026-11-02,Fictional merchant #2,-3.00'));
  await commitButton(page).click();
  const later = row(page, 'Fictional merchant #2').filter({hasText: '2026-11-02'});
  await expect(later.getByLabel('Category', {exact: true})).toHaveValue('Dining');
  await expect(later).toContainText('Fictional Cafe');
});

test('merchant identity can be saved without assigning an unsupported category', async ({page}) => {
  await page.goto('/');
  await preview(page, statement('2026-11-01,Fictional marketplace order,-19.00'));
  await commitButton(page).click();
  const first = row(page, 'Fictional marketplace order');
  await first.getByLabel('Category', {exact: true}).fill('');
  await first.getByLabel('Merchant identity').selectOption('__create__');
  await first.getByLabel('New merchant name').fill('Fictional Marketplace');
  await first.getByRole('button', {name: 'Save exact-description rule'}).click();
  await expect(first.getByRole('status', {name: 'Rule save status'})).toHaveText('Saved exact-description rule.');

  await preview(page, statement('2026-11-02,Fictional marketplace order,-7.00'));
  await commitButton(page).click();
  const later = row(page, 'Fictional marketplace order').filter({hasText: '2026-11-02'});
  await expect(later.getByLabel('Category', {exact: true})).toHaveValue('Uncategorized');
  await expect(later).toContainText('Fictional Marketplace');
});

test('saved merchants can be reused and their rule updated without creating duplicate identities', async ({page}) => {
  await page.goto('/');
  await preview(page, statement('2026-11-01,Fictional A transaction,-9.00'));
  await commitButton(page).click();
  const a = row(page, 'Fictional A transaction');
  await a.getByLabel('Category', {exact: true}).fill('Dining');
  await a.getByLabel('All accounts').check();
  await a.getByLabel('Merchant identity').selectOption('__create__');
  await a.getByLabel('New merchant name').fill('Fictional Durable Cafe');
  await a.getByLabel('Remember for merchant').check();
  await a.getByRole('button', {name: 'Save exact-description rule'}).click();
  await expect(a.locator('small')).toHaveText('Saved merchant rule.');

  await preview(page, statement('2026-11-02,Fictional B transaction,-4.00'));
  await commitButton(page).click();
  const b = row(page, 'Fictional B transaction');
  await b.getByLabel('Merchant identity').click();
  await b.getByLabel('Merchant identity').selectOption({label: 'Fictional Durable Cafe'});
  await b.getByLabel('Category', {exact: true}).fill('Uncategorized');
  await b.getByRole('button', {name: 'Save exact-description rule'}).click();
  await expect(b.getByRole('status', {name: 'Rule save status'})).toHaveText('Saved exact-description rule.');

  await preview(page, statement('2026-11-03,Fictional B transaction,-5.00'));
  await commitButton(page).click();
  const laterB = row(page, 'Fictional B transaction').filter({hasText: '2026-11-03'});
  await expect(laterB.getByLabel('Category', {exact: true})).toHaveValue('Dining');
  await expect(laterB).toContainText('Fictional Durable Cafe');

  await laterB.getByLabel('Category', {exact: true}).fill('Shopping');
  await laterB.getByLabel('Merchant identity').click();
  await laterB.getByLabel('Merchant identity').selectOption({label: 'Fictional Durable Cafe'});
  await laterB.getByLabel('Remember for merchant').check();
  await laterB.getByRole('button', {name: 'Save exact-description rule'}).click();
   await expect(laterB.getByRole('status', {name: 'Rule save status'})).toHaveText('Saved merchant rule.');
  const merchants = await page.evaluate(async () => (await (await fetch('/api/user-merchants')).json()));
  expect(merchants).toHaveLength(1);

  await preview(page, statement('2026-11-04,Fictional B transaction,-6.00'));
  await commitButton(page).click();
  const updatedB = row(page, 'Fictional B transaction').filter({hasText: '2026-11-04'});
  await expect(updatedB.getByLabel('Category', {exact: true})).toHaveValue('Shopping');
  await expect(updatedB).toContainText('Fictional Durable Cafe');
});
