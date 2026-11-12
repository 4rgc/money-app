const {spawn} = require('node:child_process');
const {mkdtemp, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {test: base, expect} = require('@playwright/test');

const test = base.extend({
  page: async ({page}, use) => {
    await page.coverage.startJSCoverage({resetOnNavigation: false});
    await use(page);
    if (page.isClosed()) return;
    const entries = await page.coverage.stopJSCoverage();
    const result = entries.filter(entry => entry.url.endsWith('/app.js')).map(entry => ({
      scriptId: '1',
      url: require('node:url').pathToFileURL(require('node:path').resolve('web/app.js')).href,
      functions: entry.functions,
    }));
    await require('node:fs/promises').writeFile(
      require('node:path').join(process.env.MONEY_BROWSER_COVERAGE, 'coverage-' + require('node:crypto').randomUUID() + '.json'),
      JSON.stringify({result}),
    );
  },
  seed: [{batches: []}, {option: true}],
  baseURL: async ({seed}, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'money-browser-'));
    const server = spawn('python3', ['-m', 'money.server', '--port', '0', '--db', join(directory, 'test.db')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stopped = new Promise(resolve => server.once('close', resolve));
    const lines = createInterface({input: server.stdout});
    let stderr = '';
    server.stderr.setEncoding('utf8');
    server.stderr.on('data', chunk => { stderr += chunk; });

    let startupTimeout;
    try {
      const origin = await new Promise((resolve, reject) => {
        startupTimeout = setTimeout(() => reject(new Error('Money app did not start within 10 seconds.')), 10_000);
        server.once('error', reject);
        server.once('close', code => reject(new Error(`Money app exited with code ${code}. ${stderr}`)));
        lines.on('line', line => {
          const match = /^Money app: (http:\/\/127\.0\.0\.1:\d+)/.exec(line);
          if (match) resolve(match[1]);
        });
      });
      clearTimeout(startupTimeout);
      await seedLedger(origin, seed.batches);
      await use(origin);
    } finally {
      clearTimeout(startupTimeout);
      lines.close();
      server.kill();
      await stopped;
      await rm(directory, {recursive: true, force: true});
    }
  },
});

function statement(...rows) {
  return ['Date,Description,Amount', ...rows].join('\n') + '\n';
}

async function upload(page, content, {account = 'Fictional card', name = 'statement.csv'} = {}) {
  await page.getByLabel('Account', {exact: true}).fill(account);
  await page.getByLabel('CSV / TSV file').setInputFiles({
    name,
    mimeType: name.endsWith('.tsv') ? 'text/tab-separated-values' : 'text/csv',
    buffer: Buffer.from(content),
  });
}

async function preview(page, content, options) {
  await upload(page, content, options);
  await page.getByRole('button', {name: 'Preview import'}).click();
  await expect(page.getByRole('heading', {name: 'Review before saving'})).toBeVisible();
}

const row = (page, merchant) => page.locator('#transactions').getByRole('row').filter({hasText: merchant});
const commitButton = page => page.getByRole('button', {name: 'Import selected rows'});
const previewCheckbox = (page, line) => page.getByRole('checkbox', {name: `Import row ${line}`, exact: true});

async function review(transaction, category, {irregular = false} = {}) {
  await transaction.getByLabel('Transaction type').selectOption('expense');
  await transaction.getByLabel('Category', {exact: true}).fill(category);
  if (irregular) {
    await transaction.getByLabel('Irregular expense').check();
    await transaction.getByLabel('Group', {exact: true}).fill('Japan trip');
  }
  await transaction.getByRole('button', {name: 'Save', exact: true}).click();
}

// Seed through the production API so source files, account revisions and review state agree.
async function seedLedger(origin, batches) {
  async function request(path, data) {
    const response = await fetch(origin + path, data === undefined ? undefined : {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: origin},
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error(`Cannot seed ${path}: HTTP ${response.status} ${await response.text()}`);
    return response.json();
  }

  for (const {account, rows, selected, reviews = []} of batches) {
    const {token, rows: previewRows} = await request('/api/preview', {
      account, source: statement(...rows), mapping: {},
    });
    await request('/api/commit', {token, selected: selected ?? previewRows.map((_, index) => index)});
    if (!reviews.length) continue;
    const transactions = await request('/api/transactions');
    for (const {description, ...fields} of reviews) {
      const matching = transactions.filter(row => row.account === account && row.description === description);
      if (matching.length !== 1) throw new Error(`Expected one seeded transaction for ${account} / ${description}`);
      const {id, kind, category, irregular, group_name} = matching[0];
      const expected = {kind, category, irregular: Boolean(irregular), group_name};
      await request('/api/update', {id, expected, changes: {...expected, ...fields}});
    }
  }
}

module.exports = {test, expect, statement, upload, preview, row, commitButton, previewCheckbox, review};
