const {test, expect, statement, upload, preview, row, commitButton, previewCheckbox, review} = require('./fixtures.cjs');

test('selected statement rows are saved and feed the spending report', async ({page}) => {
  const source = statement(
    '2026-11-01,Grocer,-24.75',
    '2026-11-02,Japan cafe,-10.25',
    '2026-11-03,Excluded charge,-8.00',
  );
  await page.goto('/');
  await preview(page, source);
  await expect(previewCheckbox(page, 2)).toBeChecked();
  await previewCheckbox(page, 4).uncheck();
  await commitButton(page).click();

  await expect(row(page, 'Grocer')).toBeVisible();
  await expect(row(page, 'Japan cafe')).toBeVisible();
  await expect(row(page, 'Excluded charge')).toHaveCount(0);
  await expect(page.locator('#pending')).toHaveText('2');
  await expect(page.locator('#total-label')).toContainText('INCOMPLETE');
  await expect(row(page, 'Grocer').getByLabel('Transaction type')).toHaveValue('expense');
  await expect(row(page, 'Japan cafe').getByLabel('Transaction type')).toHaveValue('expense');
  await expect(page.locator('#total')).toHaveText('$35.00');

  await review(row(page, 'Grocer'), 'Groceries');
  await expect(page.locator('#pending')).toHaveText('1');
  await expect(page.locator('#total')).toHaveText('$35.00');
  await review(row(page, 'Japan cafe'), 'Dining', {irregular: true});
  await expect(page.locator('#pending')).toHaveText('0');
  await expect(page.locator('#total')).toHaveText('$24.75');
  await expect(page.locator('#total-label')).toContainText('INCOMPLETE');
  await expect(page.locator('#import-coverage')).toContainText('1 statement row');

  await page.getByLabel('Include irregular').check();
  await expect(page.locator('#total')).toHaveText('$35.00');
  await page.reload();
  await expect(row(page, 'Japan cafe').getByLabel('Group', {exact: true})).toHaveValue('Japan trip');
  await expect(page.locator('#total')).toHaveText('$24.75');
  await preview(page, source);
  await expect(commitButton(page)).toBeDisabled();
  await expect(page.locator('#notice')).toContainText('already imported');
});

test('overlapping imports leave possible duplicates unchecked', async ({page}) => {
  const repeated = '2026-11-01,Grocer,-24.75';
  await page.goto('/');
  await preview(page, statement(repeated));
  await commitButton(page).click();
  await expect(row(page, 'Grocer')).toBeVisible();

  await preview(page, statement(repeated, '2026-11-02,Transit,-3.30'));
  await expect(page.locator('#preview-rows').getByText('Possible duplicate')).toBeVisible();
  await expect(previewCheckbox(page, 2)).not.toBeChecked();
  await expect(previewCheckbox(page, 3)).toBeChecked();
  await commitButton(page).click();

  await expect(row(page, 'Transit')).toBeVisible();
  await expect(row(page, 'Grocer')).toHaveCount(1);
  await expect(page.locator('#pending')).toHaveText('2');
});

test('a second tab cannot overwrite a saved review with a stale draft', async ({page, context}) => {
  await page.goto('/');
  await preview(page, statement('2026-11-01,Grocer,-24.75'));
  await commitButton(page).click();
  await expect(row(page, 'Grocer')).toBeVisible();

  const staleTab = await context.newPage();
  await staleTab.goto('/');
  const staleRow = row(staleTab, 'Grocer');
  await staleRow.getByLabel('Group', {exact: true}).fill('Weekend');
  await review(row(page, 'Grocer'), 'Groceries');
  await expect(page.locator('#total')).toHaveText('$24.75');

  await staleRow.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(staleTab.locator('#notice')).toContainText('changed in another tab');
  await expect(staleRow.getByLabel('Group', {exact: true})).toHaveValue('Weekend');
  await staleRow.getByRole('button', {name: 'Discard draft and load saved values'}).click();
  await expect(staleRow.getByLabel('Category', {exact: true})).toHaveValue('Groceries');
  await expect(staleTab.locator('#total')).toHaveText('$24.75');
});

test.describe('existing statement history', () => {
  test.use({seed: {batches: [{
    account: 'Fictional card',
    rows: ['2026-11-01,Existing cafe,-5.00'],
    reviews: [{description: 'Existing cafe', kind: 'expense', category: 'Dining'}],
  }]}});

  test('a corrected upload can be imported after malformed CSV and invalid UTF-8 are rejected', async ({page}) => {
    await page.goto('/');
    await expect(page.locator('#total')).toHaveText('$5.00');

    for (const [source, error] of [
      [statement('2026-11-02,Coffee"Shop,-9.00'), 'Row 2: malformed CSV/TSV'],
      [Buffer.from([0xff]), 'not valid UTF-8'],
    ]) {
      await upload(page, source);
      await page.getByRole('button', {name: 'Preview import'}).click();
      await expect(page.locator('#notice')).toContainText(error);
      await expect(commitButton(page)).toBeHidden();
      await expect(page.locator('#transactions tr')).toHaveCount(1);
      await expect(page.locator('#total')).toHaveText('$5.00');
    }

    await preview(page, statement('2026-11-02,Coffee Shop,-9.00'));
    await commitButton(page).click();
    await expect(row(page, 'Coffee Shop')).toBeVisible();
    await expect(row(page, 'Coffee Shop').getByLabel('Transaction type')).toHaveValue('expense');
    await expect(page.locator('#pending')).toHaveText('1');
  });

  test('the same statement can be imported into a different account', async ({page}) => {
    await page.goto('/');
    await preview(page, statement('2026-11-01,Existing cafe,-5.00'), {account: 'Second card'});
    await expect(previewCheckbox(page, 2)).toBeChecked();
    await expect(page.locator('#preview-rows').getByText('Possible duplicate')).toHaveCount(0);
    await commitButton(page).click();

    await expect(row(page, 'Existing cafe')).toHaveCount(2);
    await expect(row(page, 'Existing cafe').filter({hasText: 'Second card'})).toBeVisible();
    await expect(page.locator('#pending')).toHaveText('1');
    await expect(page.locator('#total')).toHaveText('$10.00');
  });

  test('a competing import invalidates duplicate decisions in an older preview', async ({page, context}) => {
    const shared = '2026-11-02,Transit,-3.30';
    const first = statement(shared, '2026-11-03,First new charge,-8.00');
    const second = statement(shared, '2026-11-04,Second new charge,-9.00');
    const otherTab = await context.newPage();
    await Promise.all([page.goto('/'), otherTab.goto('/')]);

    await preview(otherTab, second);
    await expect(previewCheckbox(otherTab, 2)).toBeChecked();
    await preview(page, first);
    await commitButton(page).click();
    await expect(row(page, 'First new charge')).toBeVisible();

    await commitButton(otherTab).click();
    await expect(otherTab.locator('#notice')).toContainText('This account changed since preview');
    await otherTab.getByRole('button', {name: 'Preview import'}).click();
    await expect(previewCheckbox(otherTab, 2)).not.toBeChecked();
    await expect(previewCheckbox(otherTab, 3)).toBeChecked();
    await commitButton(otherTab).click();

    await expect(row(otherTab, 'Second new charge')).toBeVisible();
    await expect(row(otherTab, 'Transit')).toHaveCount(1);
    await expect(otherTab.locator('#transactions tr')).toHaveCount(4);
    await expect(otherTab.locator('#pending')).toHaveText('3');
  });
});

test('a mapped TSV upload handles a BOM, quoted multiline text, and reversed expense signs', async ({page}) => {
  await page.goto('/');
  await page.getByLabel('Date column').fill('Posted');
  await page.getByLabel('Description column').fill('Details');
  await page.getByLabel('Amount column').fill('Value');
  await page.getByLabel('Date format').selectOption('%d/%m/%Y');
  await page.getByLabel('Expense amounts').selectOption('positive');
  await preview(page, '\ufeffPosted\tDetails\tValue\r\n04/12/2026\t"Café\r\nToronto"\t12.34\r\n', {
    name: 'statement.tsv',
  });
  await expect(page.locator('#preview-rows')).toContainText('2026-12-04');
  await expect(page.locator('#preview-rows')).toContainText('-$12.34');
  await commitButton(page).click();
  const cafe = row(page, 'Café');
  await expect(cafe).toContainText('Toronto');
  await expect(cafe.getByLabel('Transaction type')).toHaveValue('expense');
  await review(cafe, 'Dining');
  await expect(page.locator('#total')).toHaveText('$12.34');
});
