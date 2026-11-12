const $ = id => document.getElementById(id);
const currency = new Intl.NumberFormat('en-CA', {style: 'currency', currency: 'CAD'});
const cad = cents => currency.format(cents / 100);
const drafts = new Map();
const saving = new Set();
const conflicts = new Set();
const reviewActions = new Map();
let reportGeneration = 0;
let loadedReport;
let importGeneration = 0;
let preview;
let importing = false;

function message(text, error = false) {
  $('notice').textContent = text;
  $('notice').classList.toggle('error', error);
}

async function api(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data),
  };
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

function el(tag, text, attrs = {}) {
  const element = document.createElement(tag);
  if (text !== null) element.textContent = text;
  Object.assign(element, attrs);
  return element;
}

function cell(row, child) {
  const td = el('td', null);
  td.append(child);
  row.append(td);
}

async function refresh({discardDraftId} = {}) {
  const generation = ++reportGeneration;
  const draftToDiscard = drafts.get(discardDraftId);
  const month = $('month').value;
  const includeIrregular = $('include').checked;
  const onlyPending = $('only-pending').checked;
  const filters = new URLSearchParams({
    month, all: includeIrregular ? '1' : '0', pending: onlyPending ? '1' : '0',
  });
  $('report-status').textContent = loadedReport
    ? 'Loading selected filters. Showing last loaded results for ' + loadedReport + '.'
    : 'Loading report…';
  try {
    const {summary, transactions} = await api('/api/report?' + filters);
    if (generation !== reportGeneration) return;
    if (discardDraftId !== undefined && drafts.get(discardDraftId) === draftToDiscard) {
      drafts.delete(discardDraftId);
      conflicts.delete(discardDraftId);
    }
    renderSummary(summary, includeIrregular);
    reviewActions.clear();
    $('transactions').replaceChildren(...transactions.map(transactionRow));
    loadedReport = (month || 'all dates') + ', ' + (includeIrregular ? 'all spending' : 'regular spending')
      + ', ' + (onlyPending ? 'unreviewed transactions only' : 'all transactions');
    $('report-data').hidden = false;
    $('report-status').textContent = 'Showing ' + loadedReport + '.';
  } catch (error) {
    if (generation !== reportGeneration) return;
    $('report-status').textContent = loadedReport
      ? 'Refresh failed. Showing last loaded results for ' + loadedReport + '.'
      : 'Report unavailable.';
    message('Could not refresh reports. ' + error.message, true);
  }
}

function renderSummary(summary, includeIrregular) {
  $('total').textContent = cad(summary.total_cents);
  $('pending').textContent = summary.unreviewed_count;
  const omitted = summary.omitted_count ?? 0;
  const unknown = summary.unknown_import_count ?? 0;
  const incomplete = summary.unreviewed_count > 0 || omitted > 0 || unknown > 0;
  const coverage = [];
  if (omitted) coverage.push(`${omitted} statement row(s) were omitted from imports for this period.`);
  if (unknown) coverage.push(`Coverage could not be checked for ${unknown} older import(s).`);
  $('import-coverage').textContent = coverage.join(' ');
  $('import-coverage').hidden = !coverage.length;
  $('total-label').textContent = (includeIrregular ? 'ALL' : 'REGULAR') + ' SPENDING · ACTUAL'
    + (incomplete ? ' · INCOMPLETE' : '');
  $('review-pending').hidden = summary.unreviewed_count === 0;
  const categories = Object.entries(summary.categories).sort((a, b) => b[1] - a[1]);
  $('categories').replaceChildren();
  for (const [category, amount] of categories) {
    const line = el('div', null, {className: 'category'});
    line.append(el('span', category), el('b', cad(amount)));
    $('categories').append(line);
  }
  if (!categories.length) $('categories').append(el('p', 'No reviewed expenses in this period.'));
}

function updateReviewActions(id) {
  const actions = reviewActions.get(id);
  if (!actions) return;
  actions.save.disabled = saving.has(id) || conflicts.has(id);
  actions.reload.hidden = !conflicts.has(id);
}

function transactionRow(transaction) {
  const {id, date, account, description, amount_cents: amount} = transaction;
  const baseline = {
    kind: transaction.kind, category: transaction.category,
    irregular: !!transaction.irregular, group_name: transaction.group_name,
  };
  const values = drafts.get(id)?.values ?? baseline;
  const row = el('tr', null);
  cell(row, el('span', date + ' / ' + account));
  cell(row, el('span', description));
  cell(row, el('span', cad(amount)));

  const type = el('select', null, {ariaLabel: 'Transaction type'});
  for (const kind of ['unreviewed', 'expense', 'income', 'transfer', 'investment', 'contribution']) {
    type.append(el('option', kind, {value: kind, selected: kind === values.kind}));
  }
  const category = el('input', null, {value: values.category, maxLength: 100, ariaLabel: 'Category'});
  const irregular = el('input', null, {type: 'checkbox', checked: !!values.irregular, ariaLabel: 'Irregular expense'});
  const group = el('input', null, {value: values.group_name, maxLength: 100, placeholder: 'e.g. Japan trip', ariaLabel: 'Group'});
  const save = el('button', 'Save');
  const reload = el('button', 'Discard draft and load saved values');
  const read = () => ({
    kind: type.value, category: category.value, irregular: irregular.checked, group_name: group.value,
  });
  const actions = {
    save, reload, baseline,
    show(values) {
      type.value = values.kind;
      category.value = values.category;
      irregular.checked = values.irregular;
      group.value = values.group_name;
    },
  };
  const captureDraft = () => {
    const draft = {values: read(), expected: drafts.get(id)?.expected ?? actions.baseline};
    drafts.set(id, draft);
    return draft;
  };
  for (const control of [type, category, irregular, group]) {
    control.oninput = captureDraft;
    cell(row, control);
  }
  const buttons = el('div', null);
  buttons.append(save, reload);
  cell(row, buttons);
  reviewActions.set(id, actions);
  updateReviewActions(id);

  reload.onclick = () => refresh({discardDraftId: id});
  save.onclick = async () => {
    if (saving.has(id) || conflicts.has(id)) return;
    const submitted = captureDraft();
    saving.add(id);
    updateReviewActions(id);
    try {
      const result = await api('/api/update', {id, changes: submitted.values, expected: submitted.expected});
      const current = drafts.get(id);
      if (current === submitted) {
        drafts.delete(id);
      } else {
        current.expected = result.review;
      }
      const visibleActions = reviewActions.get(id);
      if (visibleActions) {
        visibleActions.baseline = result.review;
        visibleActions.show(drafts.get(id)?.values ?? result.review);
      }
      message('Transaction saved.');
      refresh();
    } catch (error) {
      if (error.status === 409) conflicts.add(id);
      message(error.message, true);
    } finally {
      saving.delete(id);
      updateReviewActions(id);
    }
  };
  return row;
}

const form = $('import-form');
const previewButton = form.querySelector('button[type="submit"]');

function clearPreview() {
  preview = undefined;
  $('preview').hidden = true;
  $('preview-rows').replaceChildren();
}

form.oninput = () => {
  ++importGeneration;
  clearPreview();
};

form.onsubmit = async event => {
  event.preventDefault();
  if (importing || previewButton.disabled) return;
  const generation = ++importGeneration;
  previewButton.disabled = true;
  clearPreview();
  try {
    const file = $('file').files[0];
    if (!file || file.size > 2_000_000) throw new Error('Choose a CSV/TSV file at most 2 MB.');
    const account = $('account').value;
    const mapping = {
      date: $('date-col').value, description: $('desc-col').value, amount: $('amount-col').value,
      date_format: $('date-format').value, expense_positive: $('sign').value === 'positive',
    };
    const bytes = await file.arrayBuffer();
    let source;
    try {
      source = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    } catch {
      throw new Error('The file is not valid UTF-8. Re-export it as UTF-8 CSV or TSV.');
    }
    if (generation !== importGeneration) return;
    const result = await api('/api/preview', {source, account, mapping});
    if (generation !== importGeneration) return;
    preview = result;
    const rows = result.rows.map((transaction, index) => {
      const row = el('tr', null);
      const check = el('input', null, {
        type: 'checkbox', checked: !transaction.possible_duplicate, ariaLabel: 'Import row ' + transaction.source_row,
      });
      check.dataset.index = index;
      cell(row, check);
      for (const value of [transaction.date, transaction.description, cad(transaction.amount_cents),
        transaction.possible_duplicate ? 'Possible duplicate' : 'New']) {
        cell(row, el('span', value));
      }
      return row;
    });
    $('preview-rows').replaceChildren(...rows);
    $('preview').hidden = false;
    $('commit').disabled = result.already_imported;
    message(result.already_imported ? 'This file is already imported for this account.' :
      `${result.rows.length} rows previewed. Check dates and signs before importing.`, result.already_imported);
  } catch (error) {
    if (generation === importGeneration) message(error.message, true);
  } finally {
    previewButton.disabled = false;
  }
};

$('commit').onclick = async () => {
  if (importing || !preview || preview.already_imported) return;
  const current = preview;
  importing = true;
  previewButton.disabled = true;
  $('commit').disabled = true;
  try {
    const selected = [...$('preview-rows').querySelectorAll('input:checked')].map(input => Number(input.dataset.index));
    const result = await api('/api/commit', {token: current.token, selected});
    clearPreview();
    message(`${result.imported} transactions imported. Review their types and categories below.`);
    refresh();
  } catch (error) {
    message(error.message, true);
  } finally {
    importing = false;
    previewButton.disabled = false;
    if (preview === current) $('commit').disabled = false;
  }
};

$('review-pending').onclick = () => {
  $('only-pending').checked = true;
  refresh();
};
for (const id of ['month', 'include', 'only-pending']) $(id).onchange = refresh;
refresh();
