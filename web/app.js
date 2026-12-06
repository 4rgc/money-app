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
  const descriptionCell = el('div', null);
  descriptionCell.append(el('span', description));
  if (transaction.classification_status) {
    const outcome = transaction.category_provenance ? JSON.parse(transaction.category_provenance) : null;
    const identity = transaction.merchant_name ? ` · ${transaction.merchant_name}` : '';
    descriptionCell.append(el('small', `${transaction.classification_status === 'review'
      ? `Rule needs review (${transaction.classification_reason ?? outcome?.reason ?? 'classification review'})`
      : `Saved rule applied${identity}`}`));
  }
  cell(row, descriptionCell);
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
  const merchantChoice = el('select', null, {ariaLabel: 'Merchant identity'});
  merchantChoice.append(el('option', 'No merchant identity', {value: ''}));
  if (transaction.merchant_source === 'user' && transaction.merchant_id) {
    merchantChoice.append(el('option', transaction.merchant_name || 'Saved user merchant', {
      value: transaction.merchant_id, selected: true,
    }));
  }
  merchantChoice.append(el('option', 'Create new merchant…', {value: '__create__'}));
  const merchantName = el('input', null, {
    placeholder: 'New merchant name', maxLength: 200, ariaLabel: 'New merchant name', hidden: true,
  });
  let merchantsLoaded = false;
  merchantChoice.onfocus = async () => {
    if (merchantsLoaded) return;
    merchantsLoaded = true;
    try {
      const saved = await api('/api/user-merchants');
      for (const item of saved) {
        if (transaction.merchant_source === 'user' && item.id === transaction.merchant_id) continue;
        merchantChoice.insertBefore(el('option', item.name, {value: item.id}), merchantChoice.lastChild);
      }
    } catch (error) {
      merchantsLoaded = false;
      ruleStatus.textContent = error.message;
    }
  };
  merchantChoice.onchange = () => {
    merchantName.hidden = merchantChoice.value !== '__create__';
  };
  const remember = el('input', null, {type: 'checkbox', ariaLabel: 'Remember for merchant'});
  const allAccounts = el('input', null, {type: 'checkbox', ariaLabel: 'All accounts'});
  const institution = el('input', null, {placeholder: 'Explicit institution (optional)', maxLength: 100, ariaLabel: 'Institution scope'});
  const alwaysReview = el('input', null, {type: 'checkbox', ariaLabel: 'Always review'});
  const ruleButton = el('button', 'Save exact-description rule');
  const ruleStatus = el('small', '', {role: 'status', ariaLabel: 'Rule save status'});
  const ruleControls = el('div', null, {className: 'merchant-rule-controls'});
  ruleControls.append(merchantChoice, merchantName, remember, el('span', 'Remember for merchant'),
    allAccounts, el('span', 'All accounts'), institution, alwaysReview,
    el('span', 'Always review'), ruleButton, ruleStatus);
  buttons.append(ruleControls);
  ruleButton.onclick = async () => {
    if (ruleButton.disabled) return;
    ruleButton.disabled = true;
    try {
      let merchant;
      if (merchantChoice.value === '__create__') {
        if (!merchantName.value.trim()) throw new Error('Enter a name for the new merchant.');
        merchant = await api('/api/merchants', {name: merchantName.value.trim()});
        merchantChoice.insertBefore(el('option', merchant.name, {
          value: merchant.id, selected: true,
        }), merchantChoice.lastChild);
        merchantChoice.value = merchant.id;
        merchantName.hidden = true;
      } else if (merchantChoice.value) {
        merchant = {source: 'user', id: merchantChoice.value};
      }
      const scope = remember.checked ? 'merchant' : 'exact_description';
      const chosenCategory = category.value.trim();
      await api('/api/merchant-rules', {
        scope, value: description,
        category: alwaysReview.checked || chosenCategory === 'Uncategorized' ? '' : chosenCategory,
        merchant, account: allAccounts.checked ? '' : account,
        institution: institution.value, always_review: alwaysReview.checked,
        remember_for_merchant: remember.checked,
      });
      ruleStatus.textContent = remember.checked ? 'Saved merchant rule.' : 'Saved exact-description rule.';
    } catch (error) {
      ruleStatus.textContent = error.message;
    } finally {
      ruleButton.disabled = false;
    }
  };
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
      institution: $('institution').value,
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

const categoryNames = ['Dining', 'Home', 'Health', 'Entertainment', 'Groceries', 'Transportation', 'Shopping', 'Utilities', 'Other'];
let categoryJob;
let categoryPoll;
let categoryJobSource;
let categoryGroups = [];
let categoryOffset = 0;
let categoryTotal = 0;
const categorySelections = new Map();
const categoryDrafts = new Map();
const categoryPageSize = 100;
const categoryApprovalLimit = 100;
let categoryGeneration = 0;
let categoryConfirmationInFlight = false;
const currentCategorySelectionCount = () => [...categorySelections.keys()]
  .filter(key => key.startsWith(`${$('categorization-source').value}:`)).length;
async function loadCategoryGroups() {
  const source = $('categorization-source').value;
  const generation = ++categoryGeneration;
  const result = await api(`/api/categorization/groups?source=${encodeURIComponent(source)}&status=pending&offset=${categoryOffset}&limit=${categoryPageSize}`);
  if (generation !== categoryGeneration || source !== $('categorization-source').value) return;
  categoryGroups = result.groups || [];
  categoryTotal = result.total || 0;
  let changedDrafts = false;
  let changedSelections = false;
  for (const group of categoryGroups) {
    const key = `${source}:${group.id}`;
    const draft = categoryDrafts.get(key);
    const selection = categorySelections.get(key);
    if (selection && Number(selection.revision) !== Number(group.revision)) {
      categorySelections.delete(key);
      changedSelections = true;
    }
    if (draft && Number(draft.revision) !== Number(group.revision)) {
      draft.revision = Number(group.revision);
      categorySelections.delete(key);
      changedDrafts = true;
    }
  }
  if (changedDrafts) $('categorization-status').textContent =
    'Some groups changed. Your category edits are retained; review and reselect them before confirming.';
  else if (changedSelections) $('categorization-status').textContent =
    'Some selected groups changed. Reselect them to confirm the latest versions.';
  const suggested = $('categorization-groups');
  const exceptions = $('categorization-exceptions');
  suggested.replaceChildren();
  exceptions.replaceChildren();
  for (const group of categoryGroups) {
    const card = el('article', null, {className: 'category-group'});
    const selectionKey = `${source}:${group.id}`;
    const savedSelection = categorySelections.get(selectionKey);
    const draft = categoryDrafts.get(selectionKey);
    const pick = el('input', null, {type: 'checkbox', checked: !!savedSelection, ariaLabel: `Choose for bulk confirmation: ${group.description}`});
    const kind = el('select', null, {ariaLabel: `Type for ${group.description}`});
    const kindValues = ['expense', 'income', 'transfer', 'investment', 'contribution'];
    if (!kindValues.includes(savedSelection?.kind ?? draft?.kind ?? group.proposed_kind)) {
      kind.append(el('option', 'Choose type…', {value: '', selected: true}));
    }
    for (const value of kindValues) {
      kind.append(el('option', value[0].toUpperCase() + value.slice(1), {
        value, selected: value === (savedSelection?.kind ?? draft?.kind ?? group.proposed_kind),
      }));
    }
    if (source === 'samples') kind.hidden = true;
    const category = el('select', null, {ariaLabel: `Category for ${group.description}`});
    category.append(el('option', 'Uncategorized', {value: ''}));
    for (const value of categoryNames) category.append(el('option', value, {value, selected: value === (savedSelection?.category ?? draft?.category ?? group.proposed_category)}));
    const details = `${group.occurrences} transaction(s)${group.location ? ` · ${group.location}` : ''}${group.country ? ` · ${group.country}` : ''}`;
    card.append(el('h3', group.description), el('p', details), el('p', `Suggestion: ${group.proposed_category || 'Needs review'} · ${group.provenance?.rule_version ? 'saved rule' : group.proposed_category ? 'local model proposal (unconfirmed)' : 'uncertain'}`));
    if (group.variants?.length) {
      const variants = el('details', null, {className: 'category-variants'});
      variants.append(el('summary', `Related descriptions (${group.variants.length})`));
      for (const item of group.variants) {
        const context = [item.location, item.country].filter(Boolean).join(' · ');
        variants.append(el('p', `${item.description} (${item.occurrences})${context ? ` · ${context}` : ''}`));
      }
      card.append(variants);
    }
    const match = group.merchant_match;
    if (match?.status === 'confirmed' && match.rule_id !== undefined) {
      const method = (match.method || 'confirmed').replaceAll('_', ' ');
      card.append(el('small', `Confirmed category rule for ${match.name || 'this description'} · ${method}. This is category evidence, not a merchant identity label.`));
    } else if (match) {
      const state = match.status === 'ambiguous' ? 'Ambiguous merchant match' : 'Proposed merchant match (unconfirmed)';
      const evidence = (match.reason || match.method || 'review evidence').replaceAll('_', ' ');
      card.append(el('small', `${state}${match.name ? ` for ${match.name}` : ''}: ${evidence}. Not category-rule proof.`));
    } else card.append(el('small', 'No merchant identity match'));
    if (source === 'samples' && ['expense', 'income', 'transfer', 'investment', 'contribution'].includes(group.proposed_kind)) {
      const proposedType = group.proposed_kind[0].toUpperCase() + group.proposed_kind.slice(1);
      card.append(el('p', `Type proposal: ${proposedType} (preview only; not saved as a transaction type).`));
      if (group.proposed_kind !== 'expense') {
        card.append(el('small', 'This non-spending type proposal does not establish an expense category.'));
      }
    }
    if (group.reason) card.append(el('small', group.reason.replaceAll('_', ' ')));
    const choiceLabel = el('label', null, {className: 'category-bulk-choice'});
    choiceLabel.append(pick, el('span', 'Choose for bulk confirmation'));
    card.append(choiceLabel);
    if (source !== 'samples') card.append(el('label', 'Transaction type'), kind);
    card.append(el('label', 'Category'), category);
    card.dataset.groupId = group.id;
    card.dataset.revision = group.revision;
    card._selection = {pick, kind, category};
    const currentDraft = () => ({group_id: group.id, revision: Number(group.revision), kind: kind.value, category: category.value});
    const captureDraft = () => {
      const values = currentDraft();
      if (values.kind === (group.proposed_kind || '') &&
          values.category === (group.proposed_category || '')) categoryDrafts.delete(selectionKey);
      else categoryDrafts.set(selectionKey, values);
      if (pick.checked) categorySelections.set(selectionKey, {
        group_id: group.id, revision: Number(group.revision),
        kind: kind.value, category: category.value || null,
      });
      updateConfirm();
    };
    const saveSelection = () => {
      if (pick.checked) categorySelections.set(selectionKey, {
        group_id: group.id, revision: Number(group.revision),
        kind: kind.value, category: category.value || null,
      });
      else categorySelections.delete(selectionKey);
      $('categorization-selection-count').textContent = `${currentCategorySelectionCount()} of ${categoryApprovalLimit} group(s) selected across pages.`;
    };
    card._saveSelection = saveSelection;
    const confirm = el('button', '✓ Confirm this card');
    confirm.type = 'button';
    confirm.setAttribute?.('aria-label', `Confirm ${group.description}`);
    const updateConfirm = () => {
      confirm.disabled = categoryConfirmationInFlight || (source !== 'samples' &&
        (!kind.value || kind.value === 'unreviewed' || kind.value === 'expense' && !category.value)) ||
        source === 'samples' && !category.value;
    };
    card._updateConfirm = updateConfirm;
    confirm.onclick = () => {
      captureDraft();
      return confirmCategoryGroups(source, [{
        group_id: group.id, revision: Number(group.revision),
        ...(source !== 'samples' ? {kind: kind.value} : {}),
        category: (source === 'samples' || kind.value === 'expense') ? category.value : null,
      }], [group.id]);
    };
    kind.oninput = kind.onchange = captureDraft;
    category.oninput = category.onchange = captureDraft;
    card.append(confirm);
    updateConfirm();
    pick.onchange = saveSelection;
    const ready = source === 'samples'
      ? !!group.proposed_category
      : group.proposed_kind && group.proposed_kind !== 'unreviewed' &&
        (group.proposed_kind !== 'expense' || !!group.proposed_category);
    card._approvalReady = ready;
    (ready ? suggested : exceptions).append(card);
  }
  $('categorization-results').hidden = false;
  if (!categoryGroups.length) suggested.append(el('p', 'No pending categorization groups.'));
  const first = categoryTotal ? categoryOffset + 1 : 0;
  const last = Math.min(categoryOffset + categoryGroups.length, categoryTotal);
  $('categorization-page').textContent = `${first}–${last} of ${categoryTotal}`;
  $('categorization-prev').disabled = categoryOffset === 0;
  $('categorization-next').disabled = categoryOffset + categoryGroups.length >= categoryTotal;
  $('categorization-selection-count').textContent = `${currentCategorySelectionCount()} of ${categoryApprovalLimit} group(s) selected across pages.`;
}
async function refreshCategoryInfo() {
  try {
    const info = await api('/api/categorization/info');
    const samples = info.sources?.samples;
    const sampleOption = $('categorization-source').querySelector('[value="samples"]');
    sampleOption.disabled = !samples?.rows;
    if (!info.sources?.ledger?.rows && samples?.rows) $('categorization-source').value = 'samples';
    $('categorization-remember').disabled = $('categorization-source').value !== 'ledger';
    $('categorization-status').textContent = info.model
      ? `Local model: ${info.model}. ${samples?.rows ? `${samples.rows} prepared sample descriptions available for preview (not imported).` : ''}`
      : 'Local model categorization is not configured; manual transaction review remains available.';
    if (info.active_job) {
      categoryJob = info.active_job;
      categoryJobSource = info.active_job.source;
      pollCategoryJob();
    } else if (info.sources?.ledger?.pending || info.sources?.ledger?.proposed || samples?.pending || samples?.proposed) await loadCategoryGroups();
  } catch (error) {
    $('categorization-status').textContent = `Categorization unavailable: ${error.message}. You can continue manual review.`;
  }
}
const ruleCorrectionState = {rule: null, action: 'update_category', preview: null, generation: 0};
async function loadCategorizationRules() {
  const generation = ++ruleCorrectionState.generation;
  const source = $('categorization-source').value;
  ruleCorrectionState.preview = null;
  const panel = $('categorization-rule-panel');
  panel.replaceChildren(el('p', 'Loading saved rules…'));
  try {
    const result = await api(`/api/categorization/rules?source=${encodeURIComponent(source)}`);
    if (generation !== ruleCorrectionState.generation || source !== $('categorization-source').value) return;
    const rules = result.rules || [];
    if (!rules.length) { panel.replaceChildren(el('p', 'No saved rules to correct.')); return; }
    const selector = el('select', null, {ariaLabel: 'Saved rule'});
    for (const rule of rules) {
      const name = rule.merchant_name || rule.core || 'Saved category rule';
      selector.append(el('option', `${name} · ${rule.category}`, {value: rule.id}));
    }
    const action = el('select', null, {ariaLabel: 'Correction action'});
    for (const [value, label] of [['update_category', 'Change category'], ['update_scope', 'Change exact/branch reuse scope'], ['disable', 'Disable rule'], ['exclude_alias', 'Exclude matching alias']]) action.append(el('option', label, {value}));
    const category = el('select', null, {ariaLabel: 'Corrected category'});
    for (const value of categoryNames) category.append(el('option', value, {value}));
    const scope = el('select', null, {ariaLabel: 'Corrected match scope'});
    scope.append(el('option', 'Exact merchant core only', {value: 'exact'}),
      el('option', 'Explicit whole-token branches', {value: 'branches'}));
    const alias = el('select', null, {ariaLabel: 'Alias to exclude'});
    const previewButton = el('button', 'Preview correction');
    const applyButton = el('button', 'Apply correction');
    let previewGeneration = 0;
    applyButton.disabled = true;
    const status = el('p', '', {role: 'status'});
    const chosenRule = () => rules.find(rule => String(rule.id) === selector.value);
    let previewRequest;
    const requestData = () => ({
      source, rule_id: Number(chosenRule().id), revision: chosenRule().revision,
      action: action.value, ...(action.value === 'update_category' ? {category: category.value} : {}),
      ...(action.value === 'update_scope' ? {match_scope: scope.value} : {}),
      ...(action.value === 'exclude_alias' ? {alias_id: Number(alias.value)} : {}),
    });
    const updateFields = () => {
      previewGeneration++;
      const invalidatePreview = !!previewRequest;
      category.hidden = action.value !== 'update_category';
      scope.hidden = action.value !== 'update_scope';
      alias.hidden = action.value !== 'exclude_alias';
      applyButton.disabled = true;
      previewButton.disabled = action.value === 'exclude_alias' && !alias.value;
      previewRequest = null;
      ruleCorrectionState.preview = null;
      if (invalidatePreview) status.textContent = 'Correction changed; preview again before applying.';
    };
    const populateAliases = () => {
      const selectedRule = chosenRule();
      alias.replaceChildren();
      for (const item of (selectedRule?.aliases || [])) {
        const id = typeof item === 'string' ? item : item.id ?? item.alias_id;
        const text = typeof item === 'string' ? item : item.description || item.value || item.alias || 'Saved alias';
        if (id !== undefined) alias.append(el('option', text, {value: id}));
      }
      category.value = categoryNames.includes(selectedRule?.category) ? selectedRule.category : '';
      updateFields();
    };
    selector.onchange = populateAliases;
    action.onchange = updateFields;
    category.onchange = updateFields;
    scope.onchange = updateFields;
    alias.onchange = updateFields;
    previewButton.onclick = async () => {
      const generation = ++previewGeneration;
      const submitted = requestData();
      previewButton.disabled = true;
      try {
        const preview = await api('/api/categorization/rules/preview', submitted);
        if (generation !== previewGeneration || JSON.stringify(requestData()) !== JSON.stringify(submitted)) return;
        const counts = ['affected_pending', 'affected_automatic', 'protected_manual'].map(key => preview[key]);
        if (typeof preview.preview_token !== 'string' || !preview.preview_token ||
            counts.some(count => !Number.isSafeInteger(count) || count < 0)) {
          status.textContent = 'Correction preview was incomplete. No change was applied; try again.';
          return;
        }
        previewRequest = submitted;
        ruleCorrectionState.preview = preview;
        applyButton.disabled = false;
        status.textContent = `Affected pending: ${preview.affected_pending}; automatic: ${preview.affected_automatic}; protected manual: ${preview.protected_manual}.`;
      } catch (error) {
        if (generation === previewGeneration) status.textContent = error.message;
      }
      finally {
        if (generation === previewGeneration) {
          previewButton.disabled = action.value === 'exclude_alias' && !alias.value;
        }
      }
    };
    applyButton.onclick = async () => {
      if (!ruleCorrectionState.preview || applyButton.disabled) return;
      applyButton.disabled = true;
      try {
        await api('/api/categorization/rules/update', {...previewRequest, preview_token: ruleCorrectionState.preview.preview_token});
        status.textContent = 'Rule correction saved. Pending suggestions refreshed.';
        previewRequest = null;
        ruleCorrectionState.preview = null;
        await loadCategoryGroups();
        await loadCategorizationRules();
      } catch (error) {
        status.textContent = error.status === 409 ? 'Rule changed. Your correction is retained; preview again before applying.' : error.message;
        applyButton.disabled = true;
      }
    };
    panel.replaceChildren(selector, action, category, scope, alias, previewButton, applyButton, status);
    populateAliases();
  } catch (error) {
    if (generation === ruleCorrectionState.generation && source === $('categorization-source').value) {
      panel.replaceChildren(el('p', `Saved rules unavailable: ${error.message}`));
    }
  }
}
$('categorization-rule-corrections').addEventListener('toggle', event => {
  if (event.target.open) loadCategorizationRules();
});
async function pollCategoryJob() {
  if (!categoryJob) return;
  try {
    const job = await api('/api/categorization/job?id=' + encodeURIComponent(categoryJob.id));
    $('categorization-status').textContent = `Categorization ${job.status}: ${job.completed} of ${job.total} processed; ${job.proposed} suggestions, ${job.exceptions} need review.`;
    if (['queued', 'running'].includes(job.status)) {
      categoryPoll = setTimeout(pollCategoryJob, 700);
      return;
    }
    categoryJob = null;
    if ($('categorization-source').value === categoryJobSource) await loadCategoryGroups();
    categoryJobSource = undefined;
  } catch (error) {
    categoryJob = null;
    if ($('categorization-source').value === categoryJobSource) {
      $('categorization-status').textContent = `Categorization status unavailable: ${error.message}. Manual review remains available.`;
    }
  }
}
$('categorization-run').onclick = async () => {
  $('categorization-run').disabled = true;
  try {
    categoryJob = await api('/api/categorization/start', {
      source: $('categorization-source').value, limit: 1000,
    });
    categoryJobSource = $('categorization-source').value;
    $('categorization-status').textContent = `Categorization ${categoryJob.status}: starting…`;
    pollCategoryJob();
  } catch (error) {
    $('categorization-status').textContent = `Could not start categorization: ${error.message}`;
  } finally {
    $('categorization-run').disabled = false;
  }
};
async function confirmCategoryGroups(source, selections, confirmedIds) {
  if (categoryConfirmationInFlight) return;
  categoryConfirmationInFlight = true;
  $('categorization-approve').disabled = true;
  document.querySelectorAll('#categorization-results article button').forEach(button => { button.disabled = true; });
  const exclude_groups = [...categoryDrafts.entries()]
    .filter(([key]) => key.startsWith(`${source}:`) && !confirmedIds.includes(key.slice(source.length + 1)))
    .map(([, draft]) => ({group_id: draft.group_id, revision: draft.revision}));
  try {
    const result = await api('/api/categorization/approve', {
      source, selections, exclude_groups,
      learn: $('categorization-learn').checked,
      match_scope: $('categorization-branches').checked ? 'branches' : 'exact',
      remember_exact: source === 'ledger' && $('categorization-remember').checked,
    });
    const actuallyRemoved = new Set([
      ...(result.confirmed_group_ids || []),
      ...(result.auto_applied_group_ids || []),
    ]);
    for (const id of actuallyRemoved) {
      categorySelections.delete(`${source}:${id}`);
      categoryDrafts.delete(`${source}:${id}`);
    }
    if (source === 'ledger') refresh();
    if (source !== $('categorization-source').value) return;
    $('categorization-status').textContent = `Confirmed ${result.approved ?? selections.length}; applied saved rules to ${result.auto_applied ?? 0} more; ${result.remaining_pending ?? categoryTotal} waiting.`;
    categoryOffset = Math.min(categoryOffset, Math.max(0, Math.ceil(Math.max(0, (result.remaining_pending ?? categoryTotal) - 1) / categoryPageSize)) * categoryPageSize);
    await loadCategoryGroups();
    if (!categoryGroups.length && categoryOffset > 0) {
      categoryOffset = Math.max(0, Math.ceil(categoryTotal / categoryPageSize) - 1) * categoryPageSize;
      await loadCategoryGroups();
    }
  } catch (error) {
    if (source === $('categorization-source').value) {
      $('categorization-status').textContent = error.status === 409
        ? 'These groups changed after loading. Your edits remain; reload suggestions and review before confirming again.'
        : `Could not confirm selected groups: ${error.message}`;
    }
  } finally {
    categoryConfirmationInFlight = false;
    $('categorization-approve').disabled = false;
    document.querySelectorAll('#categorization-results article button').forEach(button => { button.disabled = false; });
    for (const card of document.querySelectorAll('#categorization-results article')) card._updateConfirm?.();
  }
}
$('categorization-source').onchange = () => {
  ++categoryGeneration;
  categoryOffset = 0;
  $('categorization-remember').disabled = $('categorization-source').value !== 'ledger';
  $('categorization-selection-count').textContent = `${currentCategorySelectionCount()} of ${categoryApprovalLimit} group(s) selected across pages.`;
  if ($('categorization-rule-corrections').open) loadCategorizationRules();
  const source = $('categorization-source').value;
  loadCategoryGroups().catch(error => {
    if (source === $('categorization-source').value) $('categorization-status').textContent = error.message;
  });
};
$('categorization-reload').onclick = () => {
  const source = $('categorization-source').value;
  $('categorization-status').textContent = 'Reloading current suggestions; saved edits will be retained.';
  loadCategoryGroups().catch(error => {
    if (source === $('categorization-source').value) $('categorization-status').textContent = `Could not reload suggestions: ${error.message}`;
  });
};
$('categorization-select-all').onclick = () => {
  let available = Math.max(0, categoryApprovalLimit - currentCategorySelectionCount());
  document.querySelectorAll('#categorization-results article').forEach(card => {
    if (!card._approvalReady || (!card._selection.pick.checked && available <= 0)) return;
    const alreadySelected = card._selection.pick.checked;
    card._selection.pick.checked = true;
    if (!alreadySelected) available--;
    card._saveSelection();
  });
  if (currentCategorySelectionCount() >= categoryApprovalLimit) {
    $('categorization-status').textContent = 'Batch limit: select and approve up to 100 groups at a time.';
  }
};
$('categorization-approve').onclick = async () => {
  const source = $('categorization-source').value;
  const sampleSource = source === 'samples';
  const sourcePrefix = `${source}:`;
  const selections = [...categorySelections.entries()].filter(([key]) => key.startsWith(sourcePrefix)).map(([, selection]) => {
    const kind = selection.kind;
    const category = sampleSource || kind === 'expense' ? selection.category : null;
    return {
      group_id: selection.group_id, revision: selection.revision,
      ...(!sampleSource ? {kind} : {}),
      category,
    };
  });
  if (!selections.length) {
    $('categorization-status').textContent = 'Select at least one group to approve.';
    return;
  }
  if (selections.length > categoryApprovalLimit) {
    $('categorization-status').textContent = 'Batch limit: approve up to 100 groups at a time. Your selections are retained.';
    return;
  }
  if (selections.some(item => sampleSource
    ? !categoryNames.includes(item.category)
    : !item.kind || item.kind === 'unreviewed' || item.kind === 'expense' && !categoryNames.includes(item.category))) {
    $('categorization-status').textContent = 'Choose a type and one of the eight categories for each selected expense, or choose a non-spending type.';
    return;
  }
  await confirmCategoryGroups(source, selections, selections.map(item => item.group_id));
};
$('categorization-prev').onclick = () => {
  const source = $('categorization-source').value;
  categoryOffset = Math.max(0, categoryOffset - categoryPageSize);
  loadCategoryGroups().catch(error => { if (source === $('categorization-source').value) $('categorization-status').textContent = error.message; });
};
$('categorization-next').onclick = () => {
  const source = $('categorization-source').value;
  categoryOffset += categoryPageSize;
  loadCategoryGroups().catch(error => { if (source === $('categorization-source').value) $('categorization-status').textContent = error.message; });
};
refreshCategoryInfo();

const merchantReview = {
  offset: 0, limit: 20, total: 0, generation: 0, pending: new Map(), saving: new Set(),
  searches: new Map(), messages: new Map(), optionInflight: 0, optionWaiters: [],
};
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', event => {
    const hasUnsavedChoice = [...merchantReview.pending.values()].some(draft =>
      draft.candidate_id || draft.merchant_name?.trim() ||
      draft.merchant_group_id || draft.evaluation_group_id || draft.acknowledge_replacement);
    if (hasUnsavedChoice) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

function merchantReviewQuery() {
  const query = new URLSearchParams({
    status: $('merchant-status').value, offset: String(merchantReview.offset),
    limit: String(merchantReview.limit),
  });
  if ($('merchant-country').value) query.set('country', $('merchant-country').value);
  return query;
}

function readableMerchantGroupName(value, fallback) {
  if (!value) return '';
  const opaque = /^(?:overture|missing|known):/i.test(value) ||
    /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value);
  return opaque ? fallback : value;
}

async function withMerchantOptionSlot(task) {
  if (merchantReview.optionInflight >= 2) {
    await new Promise(resolve => merchantReview.optionWaiters.push(resolve));
  }
  merchantReview.optionInflight++;
  try {
    return await task();
  } finally {
    merchantReview.optionInflight--;
    merchantReview.optionWaiters.shift()?.();
  }
}

function merchantGroupCard(group) {
  const card = el('article', null, {className: 'merchant-group'});
  card.append(el('h3', group.description));
  card.append(el('p', `${group.country} · ${group.location || 'Location not supplied'} · ${group.occurrences} occurrence(s)`));
  card.append(el('p', `Status: ${group.status}`));
  const savedMerchantName = readableMerchantGroupName(group.merchant_name, '');
  const evaluationName = readableMerchantGroupName(group.merchant_group_display_name, '');
  if (savedMerchantName) card.append(el('p', `Current merchant: ${savedMerchantName}`));
  if (evaluationName) {
    card.append(el('p', `Evaluation group: ${evaluationName}`));
  }
  const replacesGold = group.confirmed_occurrences > 0;
  if (replacesGold) {
    card.append(el('p',
      `Warning: ${group.confirmed_occurrences} of ${group.occurrences} evidence rows already have confirmed labels. Any decision here changes or removes prior labels for the entire group. Acknowledge this before acting.`,
      {role: 'alert', className: 'merchant-review-warning'}));
  }

  const feedback = el('p', merchantReview.messages.get(group.id) || '', {role: 'status'});
  const optionsPanel = el('div', null, {className: 'merchant-options-panel'});
  optionsPanel.append(el('p', 'Load suggestions only when you are ready to review this group.'));
  const loadOptionsButton = el('button', 'Show local suggestions');
  loadOptionsButton.type = 'button';
  optionsPanel.append(loadOptionsButton);
  card.append(optionsPanel);

  const searchInput = el('input', null, {
    maxLength: 200, placeholder: 'Search local merchant names', ariaLabel: 'Search local merchant names',
    value: merchantReview.searches.get(group.id) || '',
  });
  const searchButton = el('button', 'Search local index');
  searchButton.type = 'button';
  searchButton.disabled = false;
  const resetSearch = el('button', 'Show initial suggestions');
  resetSearch.type = 'button';
  resetSearch.disabled = !searchInput.value;
  const searchRow = el('div', null, {className: 'merchant-index-search'});
  searchRow.append(searchInput, searchButton, resetSearch);
  const details = el('fieldset', null);
  details.append(el('legend', 'Correct merchant not listed'));
  const merchantName = el('input', null, {
    maxLength: 200, placeholder: 'Known merchant name', ariaLabel: 'Known merchant name',
    value: merchantReview.pending.get(group.id)?.merchant_name || '',
  });
  const knownGroups = el('select', null, {ariaLabel: 'Reuse existing saved merchant identity'});
  knownGroups.append(el('option', 'Enter a merchant name or choose a saved identity', {value: ''}));
  details.append(merchantName, knownGroups,
    el('p', 'Save a name only if you know it. This keeps the identity for later linking, but is not retrieval gold. Reuse a saved identity only when you know it is the same; similar names are not proof of a shared brand.'));

  let options;
  const evaluationGroup = el('select', null, {
    ariaLabel: 'Optional evaluation group for known aliases or branches',
  });
  evaluationGroup.append(el('option', 'No existing evaluation group', {value: ''}));
  const evaluationGroupField = el('fieldset', null);
  evaluationGroupField.append(el('legend', 'Evaluation group (optional)'), evaluationGroup,
    el('p', 'Only choose a group when you know these indexed aliases or branches share one merchant. This does not confirm an exact branch or infer a brand.'));
  let requestNumber = 0;
  let loadingOptions = false;
  let acknowledgement;
  const buttons = el('div', null, {className: 'merchant-review-actions'});
  const confirm = el('button', 'Confirm selected merchant/location');
  const confirmMissing = el('button', 'Save known merchant name (not retrieval gold)');
  const unsure = el('button', 'I’m not sure — skip this group');
  for (const button of [confirm, confirmMissing, unsure]) button.type = 'button';
  buttons.append(confirm, confirmMissing, unsure);
  card.append(searchRow, details);
  if (replacesGold) {
    acknowledgement = el('input', null, {
      type: 'checkbox',
      checked: !!merchantReview.pending.get(group.id)?.acknowledge_replacement,
      ariaLabel: `Acknowledge changing or removing prior labels for ${group.confirmed_occurrences} evidence rows`,
    });
    const acknowledgementLabel = el('label', null, {className: 'merchant-review-acknowledgement'});
    acknowledgementLabel.append(acknowledgement,
      el('span', 'I understand this changes or removes prior labels for the entire group.'));
    card.append(acknowledgementLabel);
  }
  card.append(buttons, feedback);

  function draft() {
    let pending = merchantReview.pending.get(group.id);
    if (!pending) {
      pending = {};
      merchantReview.pending.set(group.id, pending);
    }
    return pending;
  }

  function updateActions() {
    const pending = draft();
    const selected = options && pending.candidate_id &&
      searchInput.value.trim() === options._search &&
      pending.snapshot === options.snapshot && pending.search === options._search &&
      pending.revision === options.revision &&
      options.candidates.some(candidate => candidate.id === pending.candidate_id);
    const acknowledged = !replacesGold || !!acknowledgement?.checked;
    const saving = merchantReview.saving.has(group.id);
    for (const control of card.querySelectorAll('input, select')) control.disabled = saving;
    confirm.disabled = saving || !selected || !acknowledged;
    confirmMissing.disabled = saving || (!merchantName.value.trim() && !knownGroups.value) || !acknowledged;
    unsure.disabled = saving || !acknowledged;
    searchButton.disabled = saving || loadingOptions ||
      (!!options && !options.index_status?.available);
    loadOptionsButton.disabled = saving || !!options || loadingOptions;
    resetSearch.disabled = saving || !searchInput.value.trim();
  }

  async function loadOptions(search = merchantReview.searches.get(group.id) || '') {
    const number = ++requestNumber;
    loadingOptions = true;
    optionsPanel.replaceChildren(el('p', 'Loading local merchant suggestions…'));
    options = undefined;
    updateActions();
    try {
      const loaded = await withMerchantOptionSlot(async () => {
        const query = new URLSearchParams({id: group.id});
        if (search) query.set('search', search);
        return api('/api/merchant-review/options?' + query);
      });
      if (number !== requestNumber) return;
      if (!card.isConnected) return;
      loaded._search = search;
      const pending = draft();
      if (pending.snapshot !== undefined && (pending.snapshot !== loaded.snapshot ||
          pending.search !== search || pending.revision !== loaded.revision)) {
        delete pending.candidate_id;
        delete pending.acknowledge_replacement;
        if (acknowledgement) acknowledgement.checked = false;
        for (const radio of card.querySelectorAll('.merchant-candidate input')) radio.checked = false;
      }
      Object.assign(pending, {
        snapshot: loaded.snapshot, search, revision: loaded.revision,
      });
      options = loaded;
      const suggestionSet = el('fieldset', null);
      suggestionSet.append(el('legend', search
        ? 'Local index name search (not gold labels)'
        : 'Initial local index suggestions (up to 10; not gold labels)'));
      if (!loaded.candidates.length) {
        suggestionSet.append(el('p', loaded.index_status?.available
          ? (search
            ? 'No match for this local name search. This does not establish that the merchant is absent from the full index.'
            : 'No suitable initial suggestion. Search the local index by merchant name, enter a merchant you know, or mark uncertain.')
          : 'Merchant index unavailable. No suggestions are fabricated; you can still save a known name unlinked or mark uncertain.'));
      }
      for (const [index, candidate] of loaded.candidates.entries()) {
        const label = el('label', null, {className: 'merchant-candidate'});
        const radio = el('input', null, {
          type: 'radio', name: 'candidate-' + group.id, value: candidate.id,
          checked: pending.candidate_id === candidate.id &&
            pending.snapshot === loaded.snapshot && pending.search === search &&
            pending.revision === loaded.revision,
        });
        radio.onchange = () => {
          Object.assign(pending, {
            candidate_id: candidate.id, snapshot: loaded.snapshot,
            search, revision: loaded.revision,
          });
          updateActions();
        };
        const alias = candidate.alias && candidate.alias !== candidate.canonical_name
          ? `Matched alias: ${candidate.alias}${candidate.alias_type ? ` (${candidate.alias_type})` : ''}`
          : '';
        const businessType = candidate.basic_category
          ? `Source business type: ${candidate.basic_category}` : '';
        const text = [candidate.canonical_name, alias, candidate.country, candidate.locality,
          candidate.address_freeform, businessType].filter(Boolean).join(' · ');
        label.append(radio, el('span', text || `Suggestion ${index + 1}`));
        suggestionSet.append(label);
      }
      const known = loaded.merchant_groups || [];
      knownGroups.replaceChildren(el('option', 'Enter a merchant name or choose a saved identity', {value: ''}));
      for (const [index, item] of known.entries()) {
        const label = readableMerchantGroupName(item.display_name, `Saved identity ${index + 1} (name unavailable)`);
        knownGroups.append(el('option', label, {
          value: item.id, selected: pending.merchant_group_id === item.id,
        }));
      }
      const knownIds = new Set(known.map(item => item.id));
      if (pending.merchant_group_id && !knownIds.has(pending.merchant_group_id)) {
        delete pending.merchant_group_id;
        merchantReview.messages.set(group.id,
          'The saved identity selected earlier is no longer available. Choose a current saved identity or enter a name.');
      }
      if (pending.evaluation_group_id && !knownIds.has(pending.evaluation_group_id)) {
        delete pending.evaluation_group_id;
        merchantReview.messages.set(group.id,
          'The evaluation group selected earlier is no longer available. Choose a current group or leave it ungrouped.');
      }
      evaluationGroup.replaceChildren(el('option', 'No existing evaluation group', {value: ''}));
      for (const [index, item] of known.entries()) {
        const label = readableMerchantGroupName(item.display_name, `Saved identity ${index + 1} (name unavailable)`);
        evaluationGroup.append(el('option', label, {
          value: item.id, selected: pending.evaluation_group_id === item.id,
        }));
      }
      evaluationGroup.onchange = () => {
        Object.assign(pending, {evaluation_group_id: evaluationGroup.value});
      };
      const searchControls = el('div', null, {className: 'merchant-index-search'});
      searchControls.append(searchInput, searchButton, resetSearch);
      optionsPanel.replaceChildren(searchControls, suggestionSet, evaluationGroupField);
      resetSearch.disabled = !search;
      searchButton.disabled = !loaded.index_status?.available;
      loadingOptions = false;
      updateActions();
    } catch (error) {
      if (number !== requestNumber || !card.isConnected) return;
      loadingOptions = false;
      loadOptionsButton.disabled = false;
      optionsPanel.replaceChildren(el('p', 'Could not load suggestions: ' + error.message), loadOptionsButton);
      options = undefined;
      updateActions();
    }
  }

  loadOptionsButton.onclick = () => {
    loadOptionsButton.disabled = true;
    loadOptions();
  };
  searchButton.onclick = () => {
    const search = searchInput.value.trim();
    merchantReview.searches.set(group.id, search);
    loadOptions(search || '');
  };
  resetSearch.onclick = () => {
    merchantReview.searches.delete(group.id);
    searchInput.value = '';
    loadOptions('');
  };
  searchInput.oninput = () => {
    const search = searchInput.value.trim();
    merchantReview.searches.set(group.id, search);
    if (options && search !== options._search) {
      delete draft().candidate_id;
      delete draft().acknowledge_replacement;
      if (acknowledgement) acknowledgement.checked = false;
      for (const radio of card.querySelectorAll('.merchant-candidate input')) radio.checked = false;
    }
    updateActions();
  };
  merchantName.oninput = () => {
    Object.assign(draft(), {merchant_name: merchantName.value});
    updateActions();
  };
  knownGroups.onchange = () => {
    Object.assign(draft(), {merchant_group_id: knownGroups.value});
    updateActions();
  };
  acknowledgement && (acknowledgement.onchange = () => {
    Object.assign(draft(), {acknowledge_replacement: acknowledgement.checked});
    updateActions();
  });

  async function sendDecision(action, decision = {}) {
    if (merchantReview.saving.has(group.id)) return;
    const acknowledged = !replacesGold || !!acknowledgement?.checked;
    if (!acknowledged) {
      feedback.textContent = 'Acknowledge the effect on existing confirmed labels before changing this group.';
      return;
    }
    merchantReview.saving.add(group.id);
    updateActions();
    feedback.textContent = 'Saving…';
    try {
      const result = await api('/api/merchant-review/decide', {
        group_id: group.id, expected_revision: options?.revision ?? group.revision,
        action, snapshot: options?.snapshot,
        search: options?._search || undefined,
        acknowledge_replacement: acknowledged && replacesGold,
        ...decision,
      });
      merchantReview.pending.delete(group.id);
      if (action === 'missing_merchant') {
        merchantReview.messages.set(group.id,
          'Merchant name saved; exact location still needs linking. Not included in retrieval accuracy.');
        $('merchant-status').value = result.status === 'uncertain' ? 'uncertain' : 'all';
        merchantReview.offset = 0;
      } else if (action === 'uncertain') {
        merchantReview.messages.set(group.id, 'Marked uncertain; excluded from confirmed labels.');
      } else {
        merchantReview.messages.delete(group.id);
        $('merchant-status').value = 'pending';
        merchantReview.offset = 0;
      }
      await loadMerchantGroups();
      await loadMerchantReviewInfo();
    } catch (error) {
      feedback.textContent = error.status === 409
        ? 'This group or its suggestions changed elsewhere. Refreshing; review the current options before deciding again.'
        : error.message;
      if (error.status === 409) {
        const pending = draft();
        delete pending.candidate_id;
        delete pending.snapshot;
        delete pending.revision;
        delete pending.search;
        delete pending.acknowledge_replacement;
        merchantReview.messages.set(group.id,
          'This group or its suggestions changed. Your entered merchant name is retained; choose a fresh candidate before confirming.');
        await loadMerchantGroups();
      }
    } finally {
      merchantReview.saving.delete(group.id);
      updateActions();
    }
  }

  confirm.onclick = () => {
    const pending = draft();
    if (!options || !pending.candidate_id || pending.snapshot !== options.snapshot ||
        pending.search !== options._search || pending.revision !== options.revision) {
      feedback.textContent = 'Select a current suggestion first; stale choices are cleared.';
      return;
    }
    sendDecision('confirm_candidate', {
      candidate_id: pending.candidate_id,
      merchant_group_id: evaluationGroup.value || null,
    });
  };
  confirmMissing.onclick = () => {
    if (!merchantName.value.trim() && !knownGroups.value) {
      feedback.textContent = 'Enter a known merchant name or choose a saved identity.';
      return;
    }
    sendDecision('missing_merchant', {
      merchant_name: merchantName.value.trim() || knownGroups.options[knownGroups.selectedIndex].textContent,
      merchant_group_id: knownGroups.value || null,
    });
  };
  unsure.onclick = () => sendDecision('uncertain');
  updateActions();
  return {card, loadOptions};
}

async function loadMerchantGroups() {
  const generation = ++merchantReview.generation;
  $('merchant-group-list').textContent = 'Loading merchant groups…';
  try {
    const result = await api('/api/merchant-review/groups?' + merchantReviewQuery());
    if (generation !== merchantReview.generation) return;
    merchantReview.total = result.total;
    const cardStates = result.groups.map(merchantGroupCard);
    if (generation !== merchantReview.generation) return;
    $('merchant-group-list').replaceChildren(...cardStates.map(state => state.card));
    cardStates[0]?.loadOptions();
    const first = merchantReview.total ? merchantReview.offset + 1 : 0;
    const last = Math.min(merchantReview.offset + result.groups.length, merchantReview.total);
    $('merchant-page').textContent = `${first}–${last} of ${merchantReview.total}`;
    $('merchant-prev').disabled = merchantReview.offset === 0;
    $('merchant-next').disabled = merchantReview.offset + merchantReview.limit >= merchantReview.total;
  } catch (error) {
    $('merchant-group-list').textContent = 'Merchant review unavailable: ' + error.message;
  }
}

async function loadMerchantReviewInfo() {
  try {
    const info = await api('/api/merchant-review/info');
    const setup = info.setup || {};
    if (!setup.configured) {
      $('merchant-review-setup').textContent =
        'Not configured. Start the app with: python3 -m money.server --review-labels data/merchant-evaluation/review.csv --review-db data/merchant-evaluation/review.sqlite [--merchant-index /path/to/local-index.sqlite]. No sample labels or candidates are substituted.';
      return;
    }
    const counts = info.country_counts || {};
    const countrySummary = country => {
      const detail = counts[country] || {};
      const groups = detail.groups || {};
      const evidence = detail.evidence || {};
      return `${country}: ${detail.group_total ?? Object.values(groups).reduce((a, b) => a + b, 0)} groups ` +
        `(${groups.pending ?? 0} pending, ${groups.confirmed ?? 0} confirmed, ${groups.uncertain ?? 0} uncertain); ` +
        `${detail.evidence_total ?? 0} evidence rows (${evidence.pending ?? 0} pending, ` +
        `${evidence.confirmed ?? 0} confirmed, ${evidence.uncertain ?? 0} uncertain)`;
    };
    $('merchant-review-setup').textContent = `Prepared labels loaded locally. Merchant index: ${
      info.index_status?.available ? 'available' : 'unavailable (known names may be saved unlinked, but are not retrieval gold)'}.`;
    $('merchant-counts').textContent = countrySummary('CA') + '. ' + countrySummary('JP') + '.';
    $('merchant-review-controls').hidden = false;
  } catch (error) {
    $('merchant-review-setup').textContent = 'Merchant review setup unavailable: ' + error.message;
  }
}

for (const id of ['merchant-country', 'merchant-status']) $(id).onchange = () => {
  merchantReview.offset = 0;
  loadMerchantGroups();
};
$('merchant-prev').onclick = () => {
  merchantReview.offset = Math.max(0, merchantReview.offset - merchantReview.limit);
  loadMerchantGroups();
};
$('merchant-next').onclick = () => {
  merchantReview.offset += merchantReview.limit;
  loadMerchantGroups();
};
$('merchant-export').onclick = async () => {
  const button = $('merchant-export');
  button.disabled = true;
  try {
    const response = await fetch('/api/merchant-review/export');
    if (!response.ok) throw new Error('Export unavailable.');
    const text = await response.text();
    const blob = new Blob([text], {type: 'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = el('a', null, {href: url, download: 'confirmed-merchant-labels.csv'});
    link.click();
    URL.revokeObjectURL(url);
    const rows = Number(response.headers.get('X-Export-Row-Count') || 0);
    $('merchant-export-status').textContent =
      `Downloaded ${rows} label row(s). Only explicitly confirmed identities are gold; pending and uncertain remain pending.`;
  } catch (error) {
    $('merchant-export-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};
async function openMerchantDiagnostics() {
  await loadMerchantReviewInfo();
  if (!$('merchant-review-controls').hidden) loadMerchantGroups();
}
const merchantDiagnostics = $('merchant-review');
merchantDiagnostics.addEventListener('toggle', () => {
  if (merchantDiagnostics.open) openMerchantDiagnostics();
});
if (merchantDiagnostics.open) openMerchantDiagnostics();
