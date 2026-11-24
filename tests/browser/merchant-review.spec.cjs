const {test, expect} = require('./fixtures.cjs');

const rows = [
  {country: 'CA', description: 'Fictional billing text 42', location: 'Fictional Town'},
  {country: 'CA', description: 'Fictional billing text 42', location: 'Fictional Town'},
  {country: 'CA', description: 'Fictional unlinked billing 8', location: 'Fictional Town'},
  {country: 'CA', description: 'Fictional mixed-label transaction', location: 'Fictional Town',
    merchant_id: 'overture:fictional-10', merchant_group_id: 'overture:fictional-10',
    label_status: 'confirmed'},
  {country: 'CA', description: 'Fictional mixed-label transaction', location: 'Fictional Town'},
];
const index = Array.from({length: 11}, (_, i) => ({
  name: i === 10 ? 'Zephyr Grocer' : `Fictional Merchant ${i + 1}`,
  country: 'CA', locality: `Fictional locality ${i + 1}`,
})).concat([
  {name: 'Mistral Pharmacy', country: 'CA', locality: 'Fictional locality 12'},
  {name: 'Fictional Sapporo Store', country: 'JP', locality: 'Fictional Sapporo'},
]);

test.describe('confirmed merchant label review', () => {
  test.use({merchantReview: {rows, index}});

  test('search finds a correct merchant outside the initial ten, confirms explicitly, persists and exports gold', async ({page}) => {
    await page.goto('/');
    await expect(page.locator('#merchant-counts')).toContainText('5 evidence rows');
    const card = page.locator('.merchant-group').filter({hasText: 'Fictional billing text 42'});
    await expect(card).toBeVisible();
    await expect(card.getByText(/Initial local index suggestions/)).toBeVisible();
    await expect(card.getByText('Zephyr Grocer', {exact: false})).toHaveCount(0);
    await card.getByLabel('Search local merchant names').fill('Zephyr Grocer');
    await card.getByRole('button', {name: 'Search local index'}).click();
    await expect(card.getByText(/Zephyr Grocer/)).toBeVisible();
    await page.screenshot({path: 'test-results/merchant-review-light.png', fullPage: true});
    await page.emulateMedia({colorScheme: 'dark'});
    await page.screenshot({path: 'test-results/merchant-review-dark.png', fullPage: true});
    await page.emulateMedia({colorScheme: 'light'});
    const confirm = card.getByRole('button', {name: 'Confirm selected merchant/location'});
    await expect(confirm).toBeDisabled();
    await card.getByRole('radio').check();
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.locator('.merchant-group')).toHaveCount(2);
    await page.reload();
    await page.getByLabel('Status').selectOption('confirmed');
    const confirmed = page.locator('.merchant-group').filter({hasText: 'Fictional billing text 42'});
    await expect(confirmed).toContainText('Status: confirmed');
    await expect(confirmed).toContainText('2 occurrence(s)');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', {name: 'Download confirmed labels CSV'}).click();
    await expect(page.locator('#merchant-export-status')).toHaveText(
      'Downloaded 5 label row(s). Only explicitly confirmed identities are gold; pending and uncertain remain pending.');
    const download = await downloadPromise;
    const file = await download.path();
    const csv = require('node:fs').readFileSync(file, 'utf8');
    expect(csv).toContain('overture:fictional-10');
    expect(csv).toContain(',confirmed,');
  });

  test('known merchant name stays out of retrieval gold until linked to an exact local-index candidate', async ({page}) => {
    await page.goto('/');
    const card = page.locator('.merchant-group').filter({hasText: 'Fictional unlinked billing 8'});
    await expect(card).toBeVisible();
    await expect(card.locator('.merchant-candidate').getByText(/Mistral Pharmacy/)).toHaveCount(0);
    await card.getByLabel('Known merchant name').fill('Mistral Pharmacy');
    await card.getByRole('button', {name: 'Save known merchant name (not retrieval gold)'}).click();
    await expect(card.getByText(/Merchant name saved; exact location still needs linking/)).toBeVisible();
    await expect(card).toContainText('Status: uncertain');
    let exported = await page.evaluate(async () => await (await fetch('/api/merchant-review/export')).text());
    expect(exported).not.toContain('overture:fictional-11');
    expect(exported).toContain('pending');

    await page.reload();
    await page.getByLabel('Status').selectOption('uncertain');
    const persisted = page.locator('.merchant-group').filter({hasText: 'Fictional unlinked billing 8'});
    await expect(persisted).toContainText('Status: uncertain');
    await persisted.getByLabel('Search local merchant names').fill('Mistral Pharmacy');
    await persisted.getByRole('button', {name: 'Search local index'}).click();
    await expect(persisted.locator('.merchant-candidate').getByText(/Mistral Pharmacy/)).toBeVisible();
    await persisted.getByRole('radio').check();
    await persisted.getByRole('button', {name: 'Confirm selected merchant/location'}).click();
    await expect(page.locator('.merchant-group').filter({hasText: 'Fictional unlinked billing 8'})).toHaveCount(0);
    exported = await page.evaluate(async () => await (await fetch('/api/merchant-review/export')).text());
    expect(exported).toContain('overture:fictional-11');
  });

  test('a stale decision clears the candidate but retains typed name and search text', async ({page}) => {
    await page.route('**/api/merchant-review/decide', route => route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({error: 'Candidate options are stale; reload options.'}),
    }));
    await page.goto('/');
    let card = page.locator('.merchant-group').filter({hasText: 'Fictional billing text 42'});
    await expect(card).toBeVisible();
    await card.getByLabel('Known merchant name').fill('Typed fictional merchant');
    await card.getByLabel('Search local merchant names').fill('Zephyr Grocer');
    await card.getByRole('button', {name: 'Search local index'}).click();
    await expect(card.locator('.merchant-candidate')).toContainText('Zephyr Grocer');
    await card.locator('.merchant-candidate input').check();
    await card.getByRole('button', {name: 'Confirm selected merchant/location'}).click();

    card = page.locator('.merchant-group').filter({hasText: 'Fictional billing text 42'});
    await expect(card.getByLabel('Known merchant name')).toHaveValue('Typed fictional merchant');
    await expect(card.getByLabel('Search local merchant names')).toHaveValue('Zephyr Grocer');
    await expect(card).toContainText('Your entered merchant name is retained');
    if (await card.locator('.merchant-candidate input').count()) {
      await expect(card.locator('.merchant-candidate input:checked')).toHaveCount(0);
    }
    await expect(card.getByRole('button', {name: 'Confirm selected merchant/location'})).toBeDisabled();
  });
});

test.describe('merchant options loading', () => {
  test.use({merchantReview: {rows, index}});

  test('mounts group descriptions while the first candidate request is delayed', async ({page}) => {
    let releaseOptions;
    const gate = new Promise(resolve => { releaseOptions = resolve; });
    await page.route('**/api/merchant-review/options*', async route => {
      const responsePromise = route.fetch();
      await gate;
      await route.fulfill({response: await responsePromise});
    });
    await page.goto('/');
    await expect(page.locator('.merchant-group')).toHaveCount(3);
    await expect(page.locator('.merchant-group').first()).toContainText('Fictional billing text 42');
    await expect(page.locator('.merchant-group').first()).toContainText('Loading local merchant suggestions…');
    releaseOptions();
    await expect(page.locator('.merchant-group').first()).toContainText('Initial local index suggestions');
  });
});

test.describe('merchant decision writes', () => {
  test.use({merchantReview: {rows, index}});

  test('freezes editable controls during a delayed save without losing the submitted name', async ({page}) => {
    let releaseSave;
    const gate = new Promise(resolve => { releaseSave = resolve; });
    await page.route('**/api/merchant-review/decide', async route => {
      const response = route.fetch();
      await gate;
      await route.fulfill({response: await response});
    });
    await page.goto('/');
    const card = page.locator('.merchant-group').filter({hasText: 'Fictional unlinked billing 8'});
    const name = card.getByLabel('Known merchant name');
    await name.fill('Fictional name during save');
    await card.getByRole('button', {name: 'Save known merchant name (not retrieval gold)'}).click();
    await expect(name).toBeDisabled();
    await expect(name).toHaveValue('Fictional name during save');
    releaseSave();
    await expect(card).toContainText('Status: uncertain');
  });
});

test.describe('matched alias display', () => {
  test.use({merchantReview: {
    rows: [{country: 'JP', description: 'Sapporo Mart', location: 'Fictional Sapporo'}],
    index: [
      {name: '架空食品店', names: {primary: '架空食品店', common: 'Sapporo Mart'},
        country: 'JP', locality: 'Fictional Sapporo'},
      {name: 'Fictional Canadian Shop', country: 'CA', locality: 'Fictional Town'},
    ],
  }});

  test('shows a differing English alias beside the Japanese canonical merchant name', async ({page}) => {
    await page.goto('/');
    const card = page.locator('.merchant-group').filter({hasText: 'Sapporo Mart'});
    const candidate = card.locator('.merchant-candidate');
    await expect(candidate).toContainText('架空食品店');
    await expect(candidate).toContainText('Matched alias: Sapporo Mart');
  });
});

test.describe('groups with imported partial gold', () => {
  test.use({merchantReview: {rows, index}});

  test('requires acknowledgment before replacing prior row labels for a mixed group', async ({page}) => {
    await page.goto('/');
    const card = page.locator('.merchant-group').filter({hasText: 'Fictional mixed-label transaction'});
    await expect(card).toContainText('1 of 2 evidence rows already have confirmed labels');
    const search = card.getByLabel('Search local merchant names');
    await search.fill('Zephyr Grocer');
    await card.getByRole('button', {name: 'Search local index'}).click();
    await card.locator('.merchant-candidate input').check();
    const acknowledge = card.getByLabel('Acknowledge changing or removing prior labels for 1 evidence rows');
    await acknowledge.check();
    const confirm = card.getByRole('button', {name: 'Confirm selected merchant/location'});
    const saveName = card.getByRole('button', {name: 'Save known merchant name (not retrieval gold)'});
    const skip = card.getByRole('button', {name: 'I’m not sure — skip this group'});
    await expect(confirm).toBeEnabled();
    await search.fill('Mistral Pharmacy');
    await expect(acknowledge).not.toBeChecked();
    await expect(card.locator('.merchant-candidate input:checked')).toHaveCount(0);
    await expect(confirm).toBeDisabled();
    await card.getByRole('button', {name: 'Search local index'}).click();
    await expect(card.locator('.merchant-candidate').getByText(/Mistral Pharmacy/)).toBeVisible();
    await card.locator('.merchant-candidate input').check();
    await card.getByLabel('Known merchant name').fill('Fictional place');
    await expect(saveName).toBeDisabled();
    await expect(skip).toBeDisabled();
    await acknowledge.check();
    await expect(confirm).toBeEnabled();
    await expect(saveName).toBeEnabled();
    await expect(skip).toBeEnabled();
    await skip.click();
    const info = await page.evaluate(async () => await (await fetch('/api/merchant-review/info')).json());
    expect(info.country_counts.CA.evidence.confirmed).toBe(0);
  });
});
