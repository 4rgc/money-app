const {test, expect} = require('./fixtures.cjs');

test.describe('live categorization with fictional ledger data', () => {
test.use({
  categoryModel: true,
  seed: {batches: [{
    account: 'Fictional card',
    rows: ['2026-01-01,PRESTO PAYMENT,-12.00',
      ...Array.from({length: 100}, (_, index) =>
        `2026-02-${String(index % 28 + 1).padStart(2, '0')},Fictional merchant ${String(index + 1).padStart(3, '0')},-4.00`),
      '2026-05-01,PRESTO AUTOLOAD,-5.00'],
  }]},
});

test('persists learning, applies it across paginated groups, and protects unlearned corrections', async ({page}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', {name: 'Automatic categorization'})).toBeVisible();
  await page.getByRole('button', {name: 'Run categorization'}).click();
  await expect(page.locator('#categorization-status')).toContainText('complete', {timeout: 15_000});
  const firstPage = await (await page.request.get('/api/categorization/groups?source=ledger&status=pending&offset=0&limit=100')).json();
  const laterPageOffset = firstPage.groups.length;
  const laterPage = await (await page.request.get(
    `/api/categorization/groups?source=ledger&status=pending&offset=${laterPageOffset}&limit=100`,
  )).json();
  expect(firstPage.total).toBe(102);
  expect(firstPage.groups.map(group => group.description)).toContain('PRESTO PAYMENT');
  expect(firstPage.groups.map(group => group.description)).not.toContain('PRESTO AUTOLOAD');
  expect(laterPage.groups.map(group => group.description)).toContain('PRESTO AUTOLOAD');
  await expect(page.locator('#categorization-page')).toHaveText('1–100 of 102', {timeout: 15_000});

  const presto = page.locator('article.category-group').filter({
    has: page.getByRole('heading', {name: 'PRESTO PAYMENT', exact: true}),
  });
  await expect(presto).toBeVisible();
  await presto.getByRole('button', {name: 'Confirm PRESTO PAYMENT'}).click();
  await expect(page.locator('#categorization-status')).toContainText(
    'Confirmed 1; applied saved rules to 1 more; 100 waiting.',
  );
  await expect(page.locator('#categorization-page')).toHaveText('1–100 of 100');
  const remainingGroups = await (await page.request.get(
    '/api/categorization/groups?source=ledger&status=pending&offset=0&limit=100',
  )).json();
  expect(remainingGroups.total).toBe(100);
  expect(remainingGroups.groups.map(group => group.description)).not.toContain('PRESTO AUTOLOAD');

  const rulesResponse = await page.request.get('/api/categorization/rules?source=ledger');
  expect(rulesResponse.status()).toBe(200);
  const {rules} = await rulesResponse.json();
  expect(rules).toHaveLength(1);
  expect(rules[0].category).toBe('Groceries');
  const sampleRules = await page.request.get('/api/categorization/rules?source=samples');
  expect(sampleRules.status()).toBe(200);
  expect((await sampleRules.json()).rules).toEqual([]);

  const merchant = page.locator('article.category-group').filter({
    has: page.getByRole('heading', {name: 'Fictional merchant 001', exact: true}),
  });
  await merchant.getByLabel('Category for Fictional merchant 001').selectOption('Health');
  await page.getByLabel('Reuse confirmed categories for matching descriptions').uncheck();
  await merchant.getByRole('button', {name: 'Confirm Fictional merchant 001'}).click();
  const transactionsResponse = await page.request.get('/api/transactions');
  const transactions = await transactionsResponse.json();
  expect(transactions.find(row => row.description === 'Fictional merchant 001').category).toBe('Health');
  const report = await (await page.request.get('/api/report?month=&all=1&pending=0')).json();
  expect(report.summary.categories.Health).toBe(400);
  expect((await (await page.request.get('/api/categorization/rules?source=ledger')).json()).rules).toHaveLength(1);

  const rule = rules[0];
  const requestHeaders = {Origin: new URL(page.url()).origin};
  const previewResponse = await page.request.post('/api/categorization/rules/preview', {
    headers: requestHeaders,
    data: {source: 'ledger', rule_id: rule.id, revision: rule.revision,
      action: 'update_category', category: 'Health'},
  });
  expect(previewResponse.status()).toBe(200);
  const preview = await previewResponse.json();
  expect(preview.preview_token).toBeTruthy();
  const updateResponse = await page.request.post('/api/categorization/rules/update', {
    headers: requestHeaders,
    data: {source: 'ledger', rule_id: rule.id, revision: rule.revision,
      action: 'update_category', category: 'Health', preview_token: preview.preview_token},
  });
  expect(updateResponse.status()).toBe(200);
  expect((await (await page.request.get('/api/categorization/rules?source=ledger')).json()).rules[0].category)
    .toBe('Health');

  const invalidSource = await page.request.get('/api/categorization/rules?source=fictional-invalid');
  expect(invalidSource.status()).toBe(400);
  const invalidPreview = await page.request.post('/api/categorization/rules/preview', {
    headers: requestHeaders,
    data: {source: 'ledger', rule_id: rule.id, revision: rule.revision, action: 'invented_action'},
  });
  expect(invalidPreview.status()).toBe(400);
});
});

test('local suggestions can be reviewed and bulk approved without merchant index diagnostics', async ({page}) => {
  const approved = [];
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model',
    sources: {ledger: {rows: 3}, samples: {rows: 0}},
  }}));
  await page.route('**/api/categorization/groups**', route => route.fulfill({json: {
    groups: [{
      id: 'fictional-group', revision: 1, description: 'Netflix online',
      location: '', country: 'CA', occurrences: 3, proposed_kind: 'expense',
       proposed_category: 'Entertainment', reason: 'local_category_proposal',
       status: 'proposed', provenance: {},
        merchant_match: {status: 'proposed', name: 'fictional netflix core', method: 'variant', reason: 'location consistent'},
       variants: [{description: 'Netflix CA (fictional)', occurrences: 2}],
    }, {
      id: 'fictional-exception', revision: 1, description: 'Fictional online shop',
      location: '', country: 'CA', occurrences: 2, proposed_kind: 'unreviewed',
      proposed_category: null, reason: 'uncertain', status: 'exception', provenance: {},
    }],
    total: 2,
  }}));
  await page.route('**/api/categorization/start', route => route.fulfill({status: 202, json: {
    id: 'fictional-job', status: 'queued', total: 3,
  }}));
  await page.route('**/api/categorization/job**', route => route.fulfill({json: {
    id: 'fictional-job', status: 'complete', total: 3, completed: 3,
    proposed: 1, exceptions: 0, skipped: 0,
  }}));
  await page.route('**/api/categorization/approve', async route => {
    approved.push(route.request().postDataJSON());
    await route.fulfill({json: {approved: 1}});
  });
  await page.goto('/');
  await expect(page.getByRole('heading', {name: 'Automatic categorization'})).toBeVisible();
  await page.getByRole('button', {name: 'Run categorization'}).click();
  await expect(page.getByText('Netflix online', {exact: true})).toBeVisible();
  await page.getByText('Related descriptions (1)').click();
  await expect(page.getByText('Netflix CA (fictional) (2)')).toBeVisible();
  await expect(page.getByText('Proposed merchant match (unconfirmed) for fictional netflix core: location consistent. Not category-rule proof.')).toBeVisible();
  await expect(page.locator('#merchant-review')).not.toHaveAttribute('open', '');
  await expect(page.getByRole('heading', {name: 'Needs a decision'})).toBeVisible();
  await expect(page.getByText('Fictional online shop', {exact: true})).toBeVisible();
  const unresolved = page.locator('article.category-group').filter({
    has: page.getByRole('heading', {name: 'Fictional online shop', exact: true}),
  });
  await expect(unresolved.getByLabel('Type for Fictional online shop')).toHaveValue('');
  await expect(unresolved.getByRole('button', {name: 'Confirm Fictional online shop'})).toBeDisabled();
  await page.getByRole('button', {name: 'Select ready suggestions on this page'}).click();
  await page.locator('#categorization .categorization-actions details summary').click();
  await page.getByRole('checkbox', {name: 'Also save exact-description rules (ledger only)'}).check();
  await page.getByRole('button', {name: 'Confirm selected'}).click();
  await expect.poll(() => approved.length).toBe(1);
  expect(approved[0].remember_exact).toBe(true);
  expect(approved[0].learn).toBe(true);
  expect(approved[0].selections[0]).toMatchObject({
    group_id: 'fictional-group', revision: 1, kind: 'expense', category: 'Entertainment',
  });
});

test.describe('explicit branch reuse', () => {
  test.use({categoryModel: true, seed: {batches: [{
    account: 'Fictional card',
    rows: ['2026-01-01,marugameseimen,-12.00',
      '2026-01-02,marugameseimen meijiyasud,-13.00'],
  }]}});

  test('requires explicit consent and applies a fixed whole-token anchor', async ({page}) => {
    await page.goto('/');
    await page.getByRole('button', {name: 'Run categorization'}).click();
    await expect(page.locator('#categorization-status')).toContainText('complete', {timeout: 15_000});
    const anchor = page.locator('article.category-group').filter({
      has: page.getByRole('heading', {name: 'marugameseimen', exact: true}),
    });
    await expect(anchor).toBeVisible();
    await expect(page.getByRole('checkbox', {
      name: 'Also reuse for explicit whole-token merchant branches',
    })).not.toBeChecked();
    await page.getByRole('checkbox', {
      name: 'Also reuse for explicit whole-token merchant branches',
    }).check();
    await anchor.getByLabel('Category for marugameseimen').selectOption('Dining');
    await anchor.getByRole('button', {name: 'Confirm marugameseimen'}).click();
    await expect(page.locator('#categorization-status')).toContainText('applied saved rules to 1 more');
    const transactions = await (await page.request.get('/api/transactions')).json();
    expect(transactions.map(row => row.category)).toEqual(['Dining', 'Dining']);
    const rules = await (await page.request.get('/api/categorization/rules?source=ledger')).json();
    expect(rules.rules).toHaveLength(1);
    expect(rules.rules[0].match_scope).toBe('branches');
    await page.locator('#categorization-rule-corrections').locator('summary').click();
    await page.getByLabel('Correction action').selectOption('update_scope');
    await page.getByLabel('Corrected match scope').selectOption('exact');
    await page.getByRole('button', {name: 'Preview correction'}).click();
    await expect(page.getByRole('status').filter({hasText: 'Affected pending'}))
      .toContainText('automatic: 1');
    await page.getByRole('button', {name: 'Apply correction'}).click();
    await expect.poll(async () => (await (await page.request.get(
      '/api/categorization/rules?source=ledger',
    )).json()).rules[0].match_scope).toBe('exact');
    const narrowedRules = await (await page.request.get('/api/categorization/rules?source=ledger')).json();
    expect(narrowedRules.rules[0].match_scope).toBe('exact');
    const reopened = await (await page.request.get(
      '/api/categorization/groups?source=ledger&status=pending&offset=0&limit=100',
    )).json();
    expect(reopened.groups.map(group => group.description)).toContain('marugameseimen meijiyasud');
  });
});

test.describe('sample-only branch reuse', () => {
  const samples = [
    {evidence_id: 'fictional-anchor', description: 'marugameseimen',
      location: 'Sapporo', country: 'JP', amount_direction: 'outflow'},
    ...Array.from({length: 100}, (_, index) => ({
      evidence_id: `fictional-filler-${index}`,
      description: `fictional sample merchant ${String(index).padStart(3, '0')}`,
      location: '', country: 'JP', amount_direction: 'outflow',
    })),
    {evidence_id: 'fictional-branch', description: 'marugameseimen meijiyasud',
      location: 'Sapporo', country: 'JP', amount_direction: 'outflow'},
    {evidence_id: 'fictional-sibling', description: 'marugameseimen otherbranch',
      location: 'Sapporo', country: 'JP', amount_direction: 'outflow'},
  ];
  test.use({categoryModel: true, categorizationSamples: {rows: samples}});

  test('previews hash-bound scope changes across pages and preserves explicit sample judgment', async ({page}) => {
    await page.goto('/');
    await page.locator('#categorization-source').selectOption('samples');
    await page.getByRole('button', {name: 'Run categorization'}).click();
    await expect(page.locator('#categorization-status')).toContainText('complete', {timeout: 15_000});
    const anchor = page.locator('article.category-group').filter({
      has: page.getByRole('heading', {name: 'marugameseimen', exact: true}),
    });
    await expect(anchor).toBeVisible();
    await anchor.getByLabel('Category for marugameseimen').selectOption('Dining');
    await anchor.getByRole('button', {name: 'Confirm marugameseimen'}).click();
    await expect(page.locator('#categorization-status')).toContainText('Confirmed 1');
    let rules = await (await page.request.get('/api/categorization/rules?source=samples')).json();
    expect(rules.rules).toHaveLength(1);
    expect(rules.rules[0].match_scope).toBe('exact');

    await page.locator('#categorization-rule-corrections').locator('summary').click();
    await page.getByLabel('Correction action').selectOption('update_scope');
    await page.getByLabel('Corrected match scope').selectOption('branches');
    await page.getByRole('button', {name: 'Preview correction'}).click();
    await expect(page.getByRole('status').filter({hasText: 'Affected pending'}))
      .toContainText('Affected pending: 2');
    await page.getByRole('button', {name: 'Apply correction'}).click();
    await expect.poll(async () => (await (await page.request.get(
      '/api/categorization/rules?source=samples',
    )).json()).rules[0].match_scope).toBe('branches');
    rules = await (await page.request.get('/api/categorization/rules?source=samples')).json();
    expect(rules.rules[0].match_scope).toBe('branches');
    const decisions = await (await page.request.get('/api/categorization/groups?source=samples&status=all&limit=100')).json();
    expect(decisions.total).toBe(103);
    expect((await page.request.get('/api/transactions')).status()).toBe(200);
    expect(await (await page.request.get('/api/transactions')).json()).toEqual([]);

    const previewResponse = await page.request.post('/api/categorization/rules/preview', {
      headers: {Origin: new URL(page.url()).origin},
      data: {source: 'samples', rule_id: rules.rules[0].id,
        revision: rules.rules[0].revision, action: 'update_scope', match_scope: 'exact'},
    });
    expect(previewResponse.status()).toBe(200);
    const narrowing = await previewResponse.json();
    expect(narrowing.affected_automatic).toBe(2);
    expect(narrowing.protected_manual).toBeGreaterThanOrEqual(1);
    const updateResponse = await page.request.post('/api/categorization/rules/update', {
      headers: {Origin: new URL(page.url()).origin},
      data: {source: 'samples', rule_id: rules.rules[0].id,
        revision: rules.rules[0].revision, action: 'update_scope', match_scope: 'exact',
        preview_token: narrowing.preview_token},
    });
    expect(updateResponse.status()).toBe(200);
    const pending = await (await page.request.get(
      '/api/categorization/groups?source=samples&status=pending&offset=100&limit=10',
    )).json();
    expect(pending.groups.map(group => group.description)).toContain('marugameseimen meijiyasud');
    expect(pending.groups.map(group => group.description)).toContain('marugameseimen otherbranch');
  });
});

test('sample preview is distinct and never enables remembered rules', async ({page}) => {
  const approved = [];
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model', sources: {ledger: {rows: 0}, samples: {rows: 556}},
  }}));
  await page.route('**/api/categorization/groups**', route => route.fulfill({json: {
    groups: [{
      id: 'fictional-sample-group', revision: 2, description: 'Fictional sample text',
      location: 'Fictional city', country: 'CA', occurrences: 1,
      proposed_category: 'Dining', reason: 'local_category_proposal', status: 'proposed',
      provenance: {},
    }, {
      id: 'fictional-sample-investment', revision: 3, description: 'Fictional sample brokerage',
      location: '', country: 'CA', occurrences: 1, proposed_kind: 'investment',
      proposed_category: null, reason: 'proposed_non_spending_type', status: 'exception',
      provenance: {},
    }], total: 2,
  }}));
  await page.route('**/api/categorization/approve', async route => {
    approved.push(route.request().postDataJSON());
    await route.fulfill({json: {approved: 1}});
  });
  await page.goto('/');
  await expect(page.locator('#categorization-source')).toHaveValue('samples');
  await expect(page.getByText(/556 prepared sample descriptions/)).toBeVisible();
  await expect(page.getByLabel('Also save exact-description rules (ledger only)')).toBeDisabled();
  await page.locator('#categorization-source').selectOption('ledger');
  await page.locator('#categorization-source').selectOption('samples');
  await expect(page.getByText('Fictional sample text', {exact: true})).toBeVisible();
  const investmentCard = page.locator('article.category-group').filter({hasText: 'Fictional sample brokerage'});
  await expect(investmentCard.getByText(
    'Type proposal: Investment (preview only; not saved as a transaction type).',
  )).toBeVisible();
  await expect(investmentCard.getByText(
    'This non-spending type proposal does not establish an expense category.',
  )).toBeVisible();
  await expect(investmentCard.getByLabel('Type for Fictional sample brokerage')).toHaveCount(0);
  await page.getByRole('button', {name: 'Select ready suggestions on this page'}).click();
  await expect(investmentCard.getByRole('checkbox')).not.toBeChecked();
  await page.getByRole('button', {name: 'Confirm selected'}).click();
  await expect.poll(() => approved.length).toBe(1);
  expect(approved[0]).toMatchObject({
    source: 'samples', remember_exact: false, learn: true,
    selections: [{group_id: 'fictional-sample-group', revision: 2, category: 'Dining'}],
  });
  expect(approved[0].selections[0]).not.toHaveProperty('kind');
});

test('pending-only exceptions remain visible and are excluded from ready batch selection', async ({page}) => {
  let groupRequest;
  let approvalRequests = 0;
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model',
    sources: {ledger: {rows: 1, proposed: 0, pending: 1}, samples: {rows: 0}},
  }}));
  await page.route('**/api/categorization/groups**', async route => {
    groupRequest = new URL(route.request().url());
    await route.fulfill({json: {
      groups: [{
        id: 'fictional-unresolved-expense', revision: 4, description: 'Fictional online retailer',
        location: '', country: 'CA', occurrences: 1, proposed_kind: 'expense',
        proposed_category: null, reason: 'missing_category', status: 'exception', provenance: {},
      }], total: 1,
    }});
  });
  await page.route('**/api/categorization/approve', async route => {
    approvalRequests++;
    await route.fulfill({json: {approved: 1}});
  });
  await page.goto('/');

  await expect(page.getByText('Fictional online retailer', {exact: true})).toBeVisible();
  expect(groupRequest.searchParams.get('status')).toBe('pending');
  await page.getByRole('button', {name: 'Select ready suggestions on this page'}).click();
  await expect(page.getByLabel('Choose for bulk confirmation: Fictional online retailer')).not.toBeChecked();
  const exception = page.locator('article.category-group').filter({
    has: page.getByRole('heading', {name: 'Fictional online retailer', exact: true}),
  });
  await expect(exception.getByLabel('Type for Fictional online retailer')).toHaveValue('expense');
  await expect(exception.getByRole('button', {name: 'Confirm Fictional online retailer'})).toBeDisabled();
  await page.getByRole('button', {name: 'Confirm selected'}).click();
  await expect(page.getByText('Select at least one group to approve.')).toBeVisible();
  expect(approvalRequests).toBe(0);
});

test('approval normalizes to the last populated page after removing its final group', async ({page}) => {
  const groupRequests = [];
  let approved = false;
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model',
    sources: {ledger: {rows: 101, pending: 101}, samples: {rows: 0}},
  }}));
  await page.route('**/api/categorization/groups**', async route => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset'));
    groupRequests.push(offset);
    if (approved && offset === 100) {
      await route.fulfill({json: {groups: [], total: 100}});
      return;
    }
    const count = offset === 0 ? 100 : approved ? 100 : 1;
    const groups = Array.from({length: count}, (_, index) => {
      const number = offset + index + 1;
      return {
        id: `fictional-group-${number}`, revision: 1, description: `Fictional merchant ${number}`,
        location: '', country: 'CA', occurrences: 1, proposed_kind: 'expense',
        proposed_category: 'Shopping', reason: 'local_category_proposal', status: 'proposed', provenance: {},
      };
    });
    await route.fulfill({json: {groups, total: approved ? 100 : 101}});
  });
  await page.route('**/api/categorization/approve', async route => {
    approved = true;
    await route.fulfill({json: {approved: 1}});
  });
  await page.goto('/');
  await page.getByRole('button', {name: 'Next groups'}).click();
  await expect(page.getByText('Fictional merchant 101', {exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Select ready suggestions on this page'}).click();
  await page.getByRole('button', {name: 'Confirm selected'}).click();
  await expect(page.getByText('Fictional merchant 1', {exact: true})).toBeVisible();
  await expect(page.locator('#categorization-page')).toHaveText('1–100 of 100');
  expect(groupRequests.slice(-2)).toEqual([100, 0]);
});

test('large-choice checkbox only selects; individual confirmation uses edited category and reports automatic matches', async ({page}) => {
  let approved;
  let finished = false;
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model', sources: {ledger: {rows: 2, pending: 2}, samples: {rows: 0}},
  }}));
  await page.route('**/api/categorization/groups**', route => route.fulfill({json: {
    groups: finished ? [] : [{
      id: 'fictional-confirmed', revision: 5, description: 'Fictional grocery shop', occurrences: 1,
      proposed_kind: 'expense', proposed_category: 'Shopping', reason: 'local_category_proposal',
    }, {
      id: 'fictional-auto', revision: 6, description: 'Fictional grocery shop branch', occurrences: 1,
      proposed_kind: 'expense', proposed_category: 'Shopping', reason: 'local_category_proposal',
    }], total: finished ? 0 : 2,
  }}));
  await page.route('**/api/categorization/approve', async route => {
    approved = route.request().postDataJSON();
    finished = true;
    await route.fulfill({json: {
      approved: 1, confirmed_group_ids: ['fictional-confirmed'],
      auto_applied: 1, auto_applied_group_ids: ['fictional-auto'], remaining_pending: 0,
    }});
  });
  await page.goto('/');
  const card = page.locator('article.category-group').filter({has: page.getByRole('heading', {name: 'Fictional grocery shop', exact: true})});
  await card.getByLabel('Category for Fictional grocery shop').selectOption('Groceries');
  const protectedCard = page.locator('article.category-group').filter({has: page.getByRole('heading', {name: 'Fictional grocery shop branch', exact: true})});
  await protectedCard.getByLabel('Category for Fictional grocery shop branch').selectOption('Home');
  await card.getByRole('checkbox', {name: 'Choose for bulk confirmation: Fictional grocery shop'}).check();
  await expect(card.getByLabel('Category for Fictional grocery shop')).toHaveValue('Groceries');
  await card.getByRole('button', {name: 'Confirm Fictional grocery shop'}).click();
  await expect.poll(() => approved).toBeTruthy();
  expect(approved.selections).toEqual([{
    group_id: 'fictional-confirmed', revision: 5, kind: 'expense', category: 'Groceries',
  }]);
  expect(approved.learn).toBe(true);
  expect(approved.exclude_groups).toContainEqual({group_id: 'fictional-auto', revision: 6});
  await expect(page.locator('#categorization-status')).toContainText('Confirmed 1; applied saved rules to 1 more; 0 waiting.');
});

test('saved-rule corrections show preview counts before applying', async ({page}) => {
  const calls = [];
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model', sources: {ledger: {rows: 1, pending: 1}, samples: {rows: 0}},
  }}));
  await page.route('**/api/categorization/groups**', route => route.fulfill({json: {groups: [], total: 0}}));
  await page.route('**/api/categorization/rules?**', route => route.fulfill({json: {rules: [{
    id: 12, revision: 3, merchant_name: 'Fictional merchant', category: 'Shopping',
    aliases: [{id: 34, description: 'Fictional alternate'}],
  }]}}));
  await page.route('**/api/categorization/rules/preview', async route => {
    calls.push(route.request().postDataJSON());
    await route.fulfill({json: {
      preview_token: 'fictional-preview', affected_pending: 2,
      affected_automatic: 4, protected_manual: 1,
    }});
  });
  await page.route('**/api/categorization/rules/update', async route => {
    calls.push(route.request().postDataJSON());
    await route.fulfill({json: {updated: true}});
  });
  await page.goto('/');
  await page.locator('#categorization-rule-corrections summary').click();
  await page.getByLabel('Correction action').selectOption('exclude_alias');
  await page.getByLabel('Alias to exclude').selectOption('34');
  const apply = page.getByRole('button', {name: 'Apply correction'});
  await expect(apply).toBeDisabled();
  await page.getByRole('button', {name: 'Preview correction'}).click();
  await expect(page.getByRole('status').filter({hasText: 'Affected pending: 2; automatic: 4; protected manual: 1.'})).toBeVisible();
  await expect(apply).toBeEnabled();
  await apply.click();
  expect(calls[0]).toMatchObject({rule_id: 12, revision: 3, action: 'exclude_alias', alias_id: 34});
  expect(calls[1]).toMatchObject({preview_token: 'fictional-preview', revision: 3, action: 'exclude_alias'});
});

test('double confirmation during a delayed approval sends one request and keeps controls disabled', async ({page}) => {
  let approvalCount = 0;
  let releaseApproval;
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model', sources: {ledger: {rows: 1, pending: 1}, samples: {rows: 0}},
  }}));
  await page.route('**/api/categorization/groups**', route => route.fulfill({json: {
    groups: [{
      id: 'fictional-delayed-confirm', revision: 1, description: 'Fictional delayed merchant',
      occurrences: 1, proposed_kind: 'expense', proposed_category: 'Groceries',
    }], total: 1,
  }}));
  await page.route('**/api/categorization/approve', async route => {
    approvalCount++;
    await new Promise(resolve => { releaseApproval = resolve; });
    await route.fulfill({json: {
      approved: 1, confirmed_group_ids: ['fictional-delayed-confirm'],
      auto_applied: 0, remaining_pending: 0,
    }});
  });
  await page.goto('/');
  const confirm = page.getByRole('button', {name: 'Confirm Fictional delayed merchant'});
  await confirm.dblclick();
  await expect(confirm).toBeDisabled();
  await expect.poll(() => approvalCount).toBe(1);
  await expect(page.getByRole('button', {name: 'Confirm selected'})).toBeDisabled();
  expect(approvalCount).toBe(1);
  releaseApproval();
  await expect(page.locator('#categorization-status')).toContainText('Confirmed 1;');
});

test('old-source approval response preserves new-source draft, status, and usable controls', async ({page}) => {
  const approvals = [];
  let releaseFirstApproval;
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model',
    sources: {ledger: {rows: 1, pending: 1}, samples: {rows: 1, pending: 1}},
  }}));
  await page.route('**/api/categorization/groups**', async route => {
    const source = new URL(route.request().url()).searchParams.get('source');
    const group = source === 'samples'
      ? {id: 'fictional-sample-draft', revision: 2, description: 'Fictional sample draft',
        occurrences: 1, proposed_kind: 'expense', proposed_category: 'Dining'}
      : {id: 'fictional-ledger-confirm', revision: 1, description: 'Fictional ledger pending',
        occurrences: 1, proposed_kind: 'expense', proposed_category: 'Groceries'};
    await route.fulfill({json: {groups: [group], total: 1}});
  });
  await page.route('**/api/categorization/approve', async route => {
    const body = route.request().postDataJSON();
    approvals.push(body);
    if (approvals.length === 1) {
      await new Promise(resolve => { releaseFirstApproval = resolve; });
      await route.fulfill({json: {
        approved: 1, confirmed_group_ids: ['fictional-ledger-confirm'],
        auto_applied: 0, remaining_pending: 0,
      }});
      return;
    }
    await route.fulfill({json: {
      approved: 1, confirmed_group_ids: ['fictional-sample-draft'],
      auto_applied: 0, remaining_pending: 0,
    }});
  });
  await page.goto('/');
  await page.getByRole('button', {name: 'Confirm Fictional ledger pending'}).click();
  await expect.poll(() => approvals.length).toBe(1);

  await page.locator('#categorization-source').selectOption('samples');
  const sampleCard = page.locator('article.category-group').filter({
    has: page.getByRole('heading', {name: 'Fictional sample draft', exact: true}),
  });
  await expect(sampleCard).toBeVisible();
  await sampleCard.getByLabel('Category for Fictional sample draft').selectOption('Entertainment');
  await sampleCard.getByRole('checkbox', {name: 'Choose for bulk confirmation: Fictional sample draft'}).check();
  const statusBeforeOldResponse = await page.locator('#categorization-status').textContent();

  releaseFirstApproval();
  await expect(sampleCard.getByLabel('Category for Fictional sample draft')).toHaveValue('Entertainment');
  await expect(sampleCard.getByRole('checkbox', {
    name: 'Choose for bulk confirmation: Fictional sample draft',
  })).toBeChecked();
  await expect(page.locator('#categorization-status')).toHaveText(statusBeforeOldResponse);
  const sampleConfirm = sampleCard.getByRole('button', {name: 'Confirm Fictional sample draft'});
  await expect(sampleConfirm).toBeEnabled();
  await sampleConfirm.click();
  await expect.poll(() => approvals.length).toBe(2);
  expect(approvals[1]).toMatchObject({
    source: 'samples', selections: [{group_id: 'fictional-sample-draft', category: 'Entertainment'}],
  });
});

test('stale rule previews cannot enable apply or submit a token for changed inputs', async ({page}) => {
  const updates = [];
  const releasePreviews = [];
  let previewCount = 0;
  await page.route('**/api/categorization/info', route => route.fulfill({json: {
    model: 'fictional-local-model', sources: {ledger: {rows: 0}, samples: {rows: 0}},
  }}));
  await page.route('**/api/categorization/groups**', route => route.fulfill({json: {groups: [], total: 0}}));
  await page.route('**/api/categorization/rules?**', route => route.fulfill({json: {rules: [
    {id: 21, revision: 4, merchant_name: 'Fictional merchant one', category: 'Shopping',
      aliases: [{id: 41, description: 'Fictional alias one'}]},
    {id: 22, revision: 7, merchant_name: 'Fictional merchant two', category: 'Dining',
      aliases: [{id: 42, description: 'Fictional alias two'}]},
  ]}}));
  await page.route('**/api/categorization/rules/preview', async route => {
    previewCount++;
    await new Promise(resolve => { releasePreviews.push(resolve); });
    await route.fulfill({json: {
      preview_token: 'stale-fictional-preview', affected_pending: 2,
      affected_automatic: 1, protected_manual: 0,
    }});
  });
  await page.route('**/api/categorization/rules/update', async route => {
    updates.push(route.request().postDataJSON());
    await route.fulfill({json: {updated: true}});
  });
  await page.goto('/');
  await page.locator('#categorization-rule-corrections summary').click();
  await page.getByLabel('Correction action').selectOption('exclude_alias');
  await page.getByLabel('Alias to exclude').selectOption('41');
  const preview = page.getByRole('button', {name: 'Preview correction'});
  const apply = page.getByRole('button', {name: 'Apply correction'});
  await preview.click();
  await expect.poll(() => releasePreviews.length).toBe(1);
  await page.getByLabel('Saved rule').selectOption('22');
  await page.getByLabel('Alias to exclude').selectOption('42');
  await expect(apply).toBeDisabled();
  releasePreviews[0]();
  await expect(apply).toBeDisabled();
  expect(updates).toHaveLength(0);

  await page.getByLabel('Correction action').selectOption('update_category');
  await page.getByLabel('Corrected category').selectOption('Home');
  await preview.click();
  await expect.poll(() => releasePreviews.length).toBe(2);
  await page.getByLabel('Corrected category').selectOption('Entertainment');
  await expect(apply).toBeDisabled();
  releasePreviews[1]();
  await expect(apply).toBeDisabled();
  expect(previewCount).toBe(2);
  expect(updates).toHaveLength(0);
});
