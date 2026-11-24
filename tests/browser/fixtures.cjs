const {spawn} = require('node:child_process');
const {mkdtemp, rm, writeFile} = require('node:fs/promises');
const {execFileSync} = require('node:child_process');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const http = require('node:http');
const {test: base, expect} = require('@playwright/test');

const test = base.extend({
  seed: [{batches: []}, {option: true}],
  merchantReview: [null, {option: true}],
  categoryModel: [false, {option: true}],
  categorizationSamples: [null, {option: true}],
  page: async ({page, merchantReview}, use) => {
    if (merchantReview) {
      await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
        const diagnostics = document.querySelector('#merchant-review');
        if (diagnostics) diagnostics.open = true;
      }));
    }
    await use(page);
  },
  baseURL: async ({seed, merchantReview, categoryModel, categorizationSamples}, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'money-browser-'));
    const args = ['-m', 'money.server', '--port', '0', '--db', join(directory, 'test.db')];
    let modelServer;
    if (categoryModel) {
      modelServer = http.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const isType = Buffer.concat(chunks).includes(Buffer.from('Decision: type.'));
        const payload = isType
          ? {choices: [{text: 'A'}]}
          : {choices: [{text: 'D', logprobs: {content: [{top_logprobs:
              ['Dining', 'Home', 'Health', 'Entertainment', 'Groceries', 'Transportation', 'Shopping', 'Utilities', 'Other', 'insufficient']
                .map((_, index) => ({token: String.fromCharCode(65 + index), logprob: index === 4 ? 4 : 0}))}]}}]};
        response.writeHead(200, {'Content-Type': 'application/json'});
        response.end(JSON.stringify(payload));
      });
      await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve));
      args.push('--category-endpoint', `http://127.0.0.1:${modelServer.address().port}/v1/completions`,
        '--category-model', 'fictional-browser-model');
    }
    if (categorizationSamples) {
      const samplePath = join(directory, 'fictional-categorization-samples.csv');
      const fields = ['evidence_id','description','location','country','amount_direction'];
      const escape = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
      const rows = [fields.join(',')];
      for (const sample of categorizationSamples.rows) {
        rows.push(fields.map(field => escape(sample[field] ?? '')).join(','));
      }
      await writeFile(samplePath, rows.join('\n') + '\n');
      args.push('--categorization-samples', samplePath);
    }
    if (merchantReview) {
      const labels = join(directory, 'review.csv');
      const fields = ['evidence_id', 'country', 'description', 'location', 'source_file',
        'source_row', 'merchant_id', 'merchant_group_id', 'label_status', 'category', 'category_status'];
      const escape = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
      const lines = [fields.join(',')];
      for (const [index, item] of merchantReview.rows.entries()) {
        lines.push(fields.map(field => escape(field === 'evidence_id' ? `fictional-${index + 1}` :
          field === 'source_file' ? 'fictional-browser.csv' : field === 'source_row' ? index + 2 :
          field === 'label_status' || field === 'category_status' ? item[field] || 'pending' :
          item[field])).join(','));
      }
      await writeFile(labels, lines.join('\n') + '\n');
      args.push('--review-labels', labels, '--review-db', join(directory, 'review.sqlite'));
      if (merchantReview.index) {
        const indexPath = join(directory, 'fictional-index.sqlite');
        execFileSync('python3', ['-c', `
import json, sys
from money.merchant_index import create_index
items = json.loads(sys.argv[2])
rows = []
for i, item in enumerate(items):
 rows.append({'source_id': 'fictional-' + str(i), 'feature_version': 1,
  'canonical_name': item['name'], 'names_json': json.dumps(item.get('names', {'primary': item['name']})),
  'brand_json': '{}', 'brand_wikidata': '', 'country': item['country'],
  'address_freeform': item.get('address', ''), 'locality': item.get('locality', ''),
  'region': '', 'postcode': '', 'basic_category': '', 'taxonomy_json': '{}',
  'confidence': None, 'operating_status': '', 'sources_json': '[]'})
create_index(sys.argv[1], rows, {'overture_release': 'fictional-browser-fixture'})
`, indexPath, JSON.stringify(merchantReview.index)]);
        args.push('--merchant-index', indexPath);
      }
    }
    const server = spawn('python3', args, {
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
      if (modelServer) await new Promise(resolve => modelServer.close(resolve));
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
