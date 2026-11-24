const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');

const script = readFileSync('web/app.js', 'utf8');

class Element {
  children = [];
  dataset = {};
  classList = {toggle() {}};
  attributes = {};
  value = '';
  checked = false;
  disabled = false;
  textContent = '';
  hidden = false;
  open = false;
  addEventListener(name, listener) { this['on' + name] = listener; }
  querySelector() { return new Element(); }
  querySelectorAll() { return []; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
}

function startApp() {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  get('import-form').querySelector = () => get('preview-button');
  const requests = [];
  runInNewContext(script, {
    document: {getElementById: get, createElement: () => new Element()},
    fetch(url, options) {
      if (url === '/api/categorization/info') {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({
            model: 'fictional-local-model',
            sources: {ledger: {rows: 0, proposed: 0}, samples: {rows: 0, proposed: 0}},
          }),
        });
      }
      return new Promise((resolve, reject) => requests.push({
        url, options, reject, resolve: (data, status = 200) => resolve({ok: status < 400, status, json: async () => data}),
      }));
    },
    TextDecoder, URLSearchParams,
  });
  return {get, requests};
}

function transaction(id, category, date = '2026-01-01') {
  return {id, category, date, account: 'Amex', description: 'Shop', amount_cents: -1500,
    kind: 'expense', irregular: false, group_name: ''};
}

function report(transactions, cents = 1500) {
  return {transactions, summary: {total_cents: cents, unreviewed_count: 0, categories: {Food: cents}}};
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const control = (get, row, column) => get('transactions').children[row].children[column].children[0];
const saveButton = (get, row) => control(get, row, 7).children[0];
const reloadButton = (get, row) => control(get, row, 7).children[1];

test('late responses cannot replace the newer report or its rows', async () => {
  const {get, requests} = startApp();
  get('month').value = '2026-02';
  get('include').checked = true;
  const latest = get('include').onchange();
  assert.match(requests[1].url, /month=2026-02&all=1/);
  requests[1].resolve(report([transaction(2, 'Food', '2026-02-01')]));
  await latest;
  requests[0].resolve(report([transaction(1, 'Transit')], 900));
  await settle();
  assert.equal(get('total').textContent, '$15.00');
  assert.match(get('total-label').textContent, /^ALL/);
  assert.match(control(get, 0, 0).textContent, /^2026-02/);
});

test('other drafts and edits made during a save survive the refresh', async () => {
  const {get, requests} = startApp();
  const original = [transaction(1, 'Food'), transaction(2, 'Transit')];
  requests[0].resolve(report(original));
  await settle();

  const edit = (row, value) => {
    const input = control(get, row, 4);
    input.value = value;
    input.oninput();
  };
  edit(0, 'Groceries');
  edit(1, 'Commuting');
  const saved = saveButton(get, 0).onclick();
  assert.equal(JSON.parse(requests[1].options.body).changes.category, 'Groceries');
  edit(0, 'Restaurants');
  requests[1].resolve({updated: 1, review: {
    kind: 'expense', category: 'Groceries', irregular: false, group_name: '',
  }});
  await saved;
  requests[2].resolve(report([transaction(1, 'Groceries'), original[1]]));
  await settle();
  assert.equal(control(get, 0, 4).value, 'Restaurants');
  assert.equal(control(get, 1, 4).value, 'Commuting');
});

test('invalid UTF-8 is rejected before sending a preview', async () => {
  const {get, requests} = startApp();
  get('file').files = [{size: 1, arrayBuffer: async () => Uint8Array.of(0xff).buffer}];
  await get('import-form').onsubmit({preventDefault() {}});
  assert.match(get('notice').textContent, /not valid UTF-8/);
  assert.equal(requests.length, 1);
});

test('changing import settings discards an in-flight preview', async () => {
  const {get, requests} = startApp();
  get('file').files = [{size: 1, arrayBuffer: async () => Uint8Array.of(65).buffer}];
  const pending = get('import-form').onsubmit({preventDefault() {}});
  await settle();
  get('account').value = 'Different account';
  get('import-form').oninput();
  requests[1].resolve({token: 'old-preview', rows: []});
  await pending;
  assert.equal(get('preview').hidden, true);
});

test('a failed save can be retried even when a report refresh also fails', async () => {
  const {get, requests} = startApp();
  requests[0].resolve(report([transaction(1, 'Food')]));
  await settle();
  const category = control(get, 0, 4);
  category.value = 'Groceries';
  category.oninput();
  const save = saveButton(get, 0);
  const pending = save.onclick();
  const refresh = get('include').onchange();
  requests[1].reject(new Error('Save disconnected'));
  requests[2].reject(new Error('Refresh disconnected'));
  await Promise.all([pending, refresh]);
  assert.equal(save.disabled, false);
  assert.equal(category.value, 'Groceries');
  const retry = save.onclick();
  const body = JSON.parse(requests[3].options.body);
  assert.equal(body.changes.category, 'Groceries');
  assert.equal(body.expected.category, 'Food');
  requests[3].resolve({updated: 1, review: body.changes});
  await retry;
});

test('a conflict preserves the draft until saved values are loaded successfully', async () => {
  const {get, requests} = startApp();
  requests[0].resolve(report([transaction(1, 'Food')]));
  await settle();
  const category = control(get, 0, 4);
  category.value = 'Groceries';
  category.oninput();
  const refresh = get('include').onchange();
  requests[1].resolve(report([transaction(1, 'Restaurant')]));
  await refresh;
  const saving = saveButton(get, 0).onclick();
  assert.equal(JSON.parse(requests[2].options.body).expected.category, 'Food');
  requests[2].resolve({error: 'Transaction changed'}, 409);
  await saving;
  assert.equal(saveButton(get, 0).disabled, true);
  assert.equal(control(get, 0, 4).value, 'Groceries');
  assert.equal(reloadButton(get, 0).hidden, false);
  const failedLoad = reloadButton(get, 0).onclick();
  requests[3].reject(new Error('Disconnected'));
  await failedLoad;
  assert.equal(control(get, 0, 4).value, 'Groceries');
  const reload = reloadButton(get, 0).onclick();
  requests[4].resolve(report([transaction(1, 'Restaurant')]));
  await reload;
  assert.equal(control(get, 0, 4).value, 'Restaurant');
  assert.equal(saveButton(get, 0).disabled, false);
});

test('an incomplete total links to the unreviewed transactions', async () => {
  const {get, requests} = startApp();
  const pendingReport = report([]);
  pendingReport.summary.unreviewed_count = 1;
  requests[0].resolve(pendingReport);
  await settle();
  assert.match(get('total-label').textContent, /INCOMPLETE/);
  assert.equal(get('review-pending').hidden, false);
  get('review-pending').onclick();
  assert.equal(get('only-pending').checked, true);
  assert.match(requests[1].url, /pending=1/);
  requests[1].resolve(report([]));
  await settle();
  assert.doesNotMatch(get('total-label').textContent, /INCOMPLETE/);
  assert.equal(get('review-pending').hidden, true);
});

test('failed filter refresh identifies the scope of the still-visible report', async () => {
  const {get, requests} = startApp();
  get('month').value = '2026-01';
  const january = get('month').onchange();
  requests[1].resolve(report([transaction(1, 'Food')]));
  await january;
  get('month').value = '2026-02';
  get('include').checked = true;
  const february = get('month').onchange();
  requests[2].reject(new Error('Offline'));
  await february;
  assert.match(get('report-status').textContent, /Refresh failed.*2026-01, regular spending/);
  assert.match(control(get, 0, 0).textContent, /2026-01/);
  assert.equal(get('total').textContent, '$15.00');
});

test('skipped rows make a report incomplete even after every accepted row is reviewed', async () => {
  const {get, requests} = startApp();
  const partial = report([transaction(1, 'Food')]);
  partial.summary.omitted_count = 2;
  requests[0].resolve(partial);
  await settle();
  assert.match(get('total-label').textContent, /INCOMPLETE/);
  assert.match(get('import-coverage').textContent, /2 statement row/);
  assert.equal(get('import-coverage').hidden, false);
  assert.equal(get('review-pending').hidden, true);
});
