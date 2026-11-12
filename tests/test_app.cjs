const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');

const script = readFileSync('web/app.js', 'utf8');

class Element {
  children = [];
  dataset = {};
  classList = {toggle() {}};
  value = '';
  checked = false;
  disabled = false;
  textContent = '';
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
      return new Promise(resolve => requests.push({
        url, options, resolve: data => resolve({ok: true, json: async () => data}),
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
  const saved = control(get, 0, 7).onclick();
  assert.equal(JSON.parse(requests[1].options.body).changes.category, 'Groceries');
  edit(0, 'Restaurants');
  requests[1].resolve({updated: 1});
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
