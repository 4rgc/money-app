const {spawn} = require('node:child_process');
const {mkdtemp, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {test: base, expect} = require('@playwright/test');

const test = base.extend({
  baseURL: async ({}, use) => {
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

async function preview(page, content) {
  await page.getByLabel('Account', {exact: true}).fill('Fictional card');
  await page.getByLabel('CSV / TSV file').setInputFiles({
    name: 'statement.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(content),
  });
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

  await review(row(page, 'Grocer'), 'Groceries');
  await expect(page.locator('#total')).toHaveText('$24.75');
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
