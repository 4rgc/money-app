const {test, expect, row, review} = require('./fixtures.cjs');

const mixedHistory = [
  {
    account: 'Checking',
    rows: [
      '2026-11-07,November bakery,-18.00',
      '2026-12-01,Payroll,2000.00',
      '2026-12-02,Card payment,-70.00',
      '2026-12-03,Savings deposit,-75.00',
      '2026-12-04,Train,-3.30',
    ],
    reviews: [
      {description: 'November bakery', kind: 'expense', category: 'Groceries'},
      {description: 'Payroll', kind: 'income', category: 'Salary'},
      {description: 'Card payment', kind: 'transfer', category: 'Payments'},
      {description: 'Savings deposit', kind: 'contribution', category: 'TFSA'},
      {description: 'Train', kind: 'expense', category: 'Transit'},
    ],
  },
  {
    account: 'Card',
    rows: [
      '2026-12-02,Card payment received,70.00',
      '2026-12-04,Market east,-12.34',
      '2026-12-05,Market west,-10.66',
      '2026-12-06,Trip restaurant,-40.00',
      '2026-12-07,Bookshop,-20.15',
    ],
    reviews: [
      {description: 'Card payment received', kind: 'transfer', category: 'Payments'},
      {description: 'Market east', kind: 'expense', category: 'Groceries'},
      {description: 'Market west', kind: 'expense', category: 'Groceries'},
      {description: 'Trip restaurant', kind: 'expense', category: 'Dining', irregular: true, group_name: 'Japan trip'},
      {description: 'Bookshop', kind: 'unreviewed'},
    ],
  },
  {
    account: 'Brokerage',
    rows: ['2026-12-05,ETF purchase,-100.00'],
    reviews: [{description: 'ETF purchase', kind: 'investment', category: 'Trades'}],
  },
];

const total = page => page.locator('#total');
const pending = page => page.locator('#pending');
const category = (page, name) => page.locator('#categories .category').filter({hasText: name});

test.describe('mixed accounts and months', () => {
  test.use({seed: {batches: mixedHistory}});

  test('monthly totals combine accounts and exclude non-expense transaction types', async ({page}) => {
    await page.goto('/');
    const transactions = await page.request.get('/api/transactions').then(response => response.json());
    const outgoing = transactions.find(transaction =>
      transaction.account === 'Checking' && transaction.description === 'Card payment');
    const incoming = transactions.find(transaction =>
      transaction.account === 'Card' && transaction.description === 'Card payment received');
    expect(outgoing).toMatchObject({amount_cents: -7000, transaction_type: 'transfer',
      transfer_status: 'paired', paired_transaction_id: incoming.id});
    expect(incoming).toMatchObject({amount_cents: 7000, transaction_type: 'transfer',
      transfer_status: 'paired', paired_transaction_id: outgoing.id});
    await expect(total(page)).toHaveText('$44.30');

    await page.getByLabel('Month', {exact: true}).fill('2026-12');
    await expect(page.locator('#report-status')).toContainText('Showing 2026-12');
    await expect(total(page)).toHaveText('$26.30');
    await expect(category(page, 'Groceries')).toContainText('$23.00');
    await expect(category(page, 'Transit')).toContainText('$3.30');
    await expect(page.locator('#categories .category')).toHaveCount(2);
    await expect(row(page, 'November bakery')).toHaveCount(0);

    await page.getByLabel('Include irregular').check();
    await expect(total(page)).toHaveText('$66.30');
    await expect(category(page, 'Dining')).toContainText('$40.00');

    await page.getByLabel('Month', {exact: true}).fill('2026-11');
    await expect(total(page)).toHaveText('$18.00');
    await expect(pending(page)).toHaveText('0');
    await expect(row(page, 'Trip restaurant')).toHaveCount(0);
  });

  test('reviewing the last pending charge clears the queue and updates totals', async ({page}) => {
    await page.goto('/');
    await page.getByLabel('Month', {exact: true}).fill('2026-12');
    await page.getByRole('link', {name: 'Review unreviewed transactions'}).click();
    await expect(page.locator('#transactions tr')).toHaveCount(1);
    const bookshop = row(page, 'Bookshop');
    await expect(bookshop).toBeVisible();
    await expect(total(page)).toHaveText('$26.30');

    await review(bookshop, 'Books');
    await expect(bookshop).toHaveCount(0);
    await expect(pending(page)).toHaveText('0');
    await expect(total(page)).toHaveText('$46.45');
    await expect(category(page, 'Books')).toContainText('$20.15');
    await expect(page.locator('#total-label')).not.toContainText('INCOMPLETE');
  });

  test('an unsaved review survives month changes', async ({page}) => {
    await page.goto('/');
    const bookshop = row(page, 'Bookshop');
    await bookshop.getByLabel('Transaction type').selectOption('expense');
    await bookshop.getByLabel('Category', {exact: true}).fill('Books');
    await page.getByLabel('Month', {exact: true}).fill('2026-11');
    await expect(bookshop).toHaveCount(0);
    await expect(total(page)).toHaveText('$18.00');
    await page.getByLabel('Month', {exact: true}).fill('2026-12');
    await expect(bookshop.getByLabel('Category', {exact: true})).toHaveValue('Books');
    await expect(bookshop.getByLabel('Transaction type')).toHaveValue('expense');
    await expect(total(page)).toHaveText('$26.30');
    await bookshop.getByRole('button', {name: 'Save', exact: true}).click();
    await expect(total(page)).toHaveText('$46.45');
  });

  test('a failed report refresh keeps the old period visible and a later refresh recovers', async ({page}) => {
    await page.goto('/');
    await page.getByLabel('Month', {exact: true}).fill('2026-11');
    await expect(total(page)).toHaveText('$18.00');
    const reportRequest = '**/api/report?*';
    await page.route(reportRequest, route => route.abort());
    await page.getByLabel('Month', {exact: true}).fill('2026-12');
    await expect(page.locator('#report-status')).toContainText('Refresh failed. Showing last loaded results for 2026-11');
    await expect(row(page, 'November bakery')).toBeVisible();
    await expect(total(page)).toHaveText('$18.00');

    await page.unroute(reportRequest);
    await page.getByLabel('Include irregular').check();
    await expect(page.locator('#report-status')).toContainText('Showing 2026-12');
    await expect(total(page)).toHaveText('$66.30');
    await expect(row(page, 'November bakery')).toHaveCount(0);
  });
});

test.describe('partial import history', () => {
  test.use({seed: {batches: [{
    account: 'Card',
    rows: ['2026-09-10,Reviewed cafe,-11.00', '2026-10-11,Skipped cafe,-17.00'],
    selected: [0],
    reviews: [{description: 'Reviewed cafe', kind: 'expense', category: 'Dining'}],
  }]}});

  test('an empty month with skipped source rows is distinct from an empty month with no omissions', async ({page}) => {
    await page.goto('/');
    await page.getByLabel('Month', {exact: true}).fill('2026-10');
    await expect(page.locator('#report-status')).toContainText('Showing 2026-10');
    await expect(total(page)).toHaveText('$0.00');
    await expect(pending(page)).toHaveText('0');
    await expect(page.locator('#transactions tr')).toHaveCount(0);
    await expect(page.locator('#total-label')).toContainText('INCOMPLETE');
    await expect(page.locator('#import-coverage')).toContainText('1 statement row');

    await page.getByLabel('Month', {exact: true}).fill('2026-11');
    await expect(page.locator('#report-status')).toContainText('Showing 2026-11');
    await expect(total(page)).toHaveText('$0.00');
    await expect(page.locator('#total-label')).not.toContainText('INCOMPLETE');
    await expect(page.locator('#import-coverage')).toBeHidden();
  });
});
