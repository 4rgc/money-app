import { categories, records } from "../data.js";

const money = cents => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
const esc = value => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const labels = { expense: "Expense", income: "Income", transfer: "Transfer", investment: "Investment trade", contribution: "Contribution", unreviewed: "Unreviewed" };
const options = (selected, items) => items.map(item => `<option ${item === selected ? "selected" : ""}>${esc(item)}</option>`).join("");

function itemDetail(item, state) {
  const kind = state.kindDrafts[item.id] || item.kind;
  const category = state.drafts[item.id] || item.category;
  const isSample = state.source === "samples";
  const isExpense = isSample || kind === "expense";
  const learn = state.learningDrafts[item.id] !== false;
  const branches = state.branchDrafts[item.id] === true;
  const canConfirm = isSample ? category !== "Uncategorized" : kind !== "unreviewed" && (!isExpense || category !== "Uncategorized");
  return `<section class="detail-pane" aria-label="Selected review item">
    <div class="detail-top"><span class="eyebrow">Selected item</span><span class="badge ${item.status === "exception" ? "warning" : ""}">${item.status === "exception" ? "Needs a decision" : "Ready to review"}</span></div>
    <h2 class="merchant-heading">${esc(item.merchant)} ${isExpense ? `<span class="badge proposal-badge">Proposed · ${esc(category)}</span>` : `<span class="badge">Proposed type · ${esc(labels[kind])}</span>`}</h2>
    <p class="amount large">${money(item.amount)} <span>${esc(item.date)}</span></p>
    ${isSample ? `<p class="callout">Prepared sample: category judgment only. Transaction type is not part of this sample and cannot be changed here.</p>` : `<div class="field"><label for="review-kind">Transaction type</label><select id="review-kind" aria-describedby="review-kind-help" data-record-kind="${item.id}">${Object.entries(labels).map(([value,label]) => `<option value="${value}" ${kind === value ? "selected" : ""}>${label}</option>`).join("")}</select><small id="review-kind-help">Choose Transfer, Investment trade, or Contribution when that describes the record; these are not spending.</small></div>`}
    ${isExpense ? `<div class="field"><label for="review-category">Spending category</label><select id="review-category" aria-describedby="review-category-help">${options(category, ["Uncategorized", ...categories])}</select><small id="review-category-help">Suggestion only until you confirm.</small></div>` : isSample ? "" : `<p class="nonspending-note"><strong>${esc(labels[kind])} is not a spending category.</strong> Category and merchant learning are not applied to this record.</p>`}
    ${!canConfirm ? `<p class="callout error">Choose a resolved transaction type${isExpense ? " and a spending category" : ""} before confirming.</p>` : ""}
    <p class="reason"><strong>Why it’s here</strong><br>${esc(item.reason)}</p>
    <details><summary>Original description and evidence</summary><div class="evidence"><strong>Original description</strong><p class="original">${esc(item.description)}</p><p>${esc(item.detail)}</p><p class="muted">${esc(item.evidence)}</p></div></details>
    <p class="source-note">${isSample ? "Prepared sample · source-hash isolated · No ledger writes" : "Ledger review · fictional prototype data"}</p>
    ${isExpense ? `<fieldset class="consent-set"><legend>${isSample ? "Sample-only learning" : "Reusable category learning"}</legend>
      <label class="consent"><input type="checkbox" data-learn="${item.id}" ${learn ? "checked" : ""}> <span><strong>${isSample ? "Remember within this prepared sample" : "Remember this category for this merchant"}</strong><small>${isSample ? "Enabled by default; isolated to this source hash. Never creates ledger rules." : "Enabled by default. Uncheck for a one-off correction."}</small></span></label>
      <label class="consent"><input type="checkbox" data-branches="${item.id}" ${branches ? "checked" : ""}> <span><strong>Also reuse for explicit whole-token branches</strong><small>Separate consent; exact-only is the default${isSample ? " and remains sample-hash isolated" : ""}.</small></span></label>
    </fieldset>` : ""}
    <div class="actions"><button class="primary" data-action="confirm-one" ${canConfirm ? "" : "disabled"}>${isSample ? "Confirm sample judgment" : "Confirm this item"}</button><button class="quiet" data-action="skip">Skip for now</button></div>
    <p class="inline-status" role="status">${esc(state.notice || "Confirmation is scripted only; no ledger write occurs.")}</p>
  </section>`;
}

function queueRows(items, state, variant) {
  const proposal = item => {
    const kind = state.kindDrafts[item.id] || item.kind;
    if (state.source === "samples" || kind === "expense") return `Proposed · ${state.drafts[item.id] || item.category}`;
    if (kind === "unreviewed") return "Type unresolved";
    return `Type · ${{income:"Income",transfer:"Transfer",investment:"Investment trade",contribution:"Contribution"}[kind] || kind}`;
  };
  if (variant === "B") return `<div class="queue-table-wrap"><table class="queue-table"><thead><tr><th>Select</th><th>Merchant / date</th><th>Original description</th><th>Proposal / reason</th><th>Amount</th></tr></thead><tbody>${items.map(item => `<tr class="${item.id === state.focus ? "selected" : ""}"><td><input type="checkbox" data-select="${item.id}" aria-label="Select ${esc(item.merchant)}" ${item.status === "exception" ? "disabled" : ""}></td><td><button class="text-link row-open" data-record="${item.id}">${esc(item.merchant)}</button><small>${item.date}</small></td><td class="description-cell">${esc(item.description)}</td><td><span class="badge ${proposal(item).startsWith("Proposed") ? "proposal-badge" : ""}">${esc(proposal(item))}</span><small>${esc(item.reason)}</small></td><td class="money">${money(item.amount)}</td></tr>`).join("")}</tbody></table></div>`;
  return `<div class="queue-list">${items.map(item => `<div class="queue-row ${item.id === state.focus ? "selected" : ""}">
    <span class="queue-check"><input type="checkbox" data-select="${item.id}" aria-label="Select ${esc(item.merchant)}" ${item.status === "exception" ? "disabled" : ""}></span>
    <button class="queue-item-open" data-record="${item.id}"><strong>${esc(item.merchant)} <span class="badge ${proposal(item).startsWith("Proposed") ? "proposal-badge" : ""}">${esc(proposal(item))}</span></strong><small>${esc(item.description)}</small><span class="row-meta">${esc(item.reason)}</span></button>
    <span class="amount">${money(item.amount)}</span></div>`).join("")}</div>`;
}

export function renderReview(state, variant) {
  if (state.status === "empty") return `<section class="page empty-state"><span class="eyebrow">Review queue</span><h2>Nothing needs review</h2><p>This fictional source has no pending items. Switch the inspected state to continue exploring.</p><label>Workspace <select id="source"><option value="ledger" ${state.source === "ledger" ? "selected" : ""}>Ledger · fictional</option><option value="samples" ${state.source === "samples" ? "selected" : ""}>Prepared samples</option></select></label></section>`;
  const selected = records.find(record => record.id === state.focus) || records[0];
  const filtered = state.reviewFilter === "exceptions" ? records.filter(item => item.status === "exception") : state.reviewFilter === "ready" ? records.filter(item => item.status === "ready") : records;
  const pageCount = Math.max(1,Math.ceil(filtered.length / 3));
  const page = Math.min(state.reviewPage || 1,pageCount);
  const visible = filtered.slice((page - 1) * 3,page * 3);
  const queue = `<section class="queue"><div class="queue-heading"><div><span class="eyebrow">Review queue</span><h2>6 items to review</h2></div><label class="source-select">Workspace <select id="source"><option value="ledger" ${state.source === "ledger" ? "selected" : ""}>Ledger · fictional</option><option value="samples" ${state.source === "samples" ? "selected" : ""}>Prepared samples</option></select></label></div>
    ${state.source === "samples" ? '<div class="callout">Sample decisions are bound to this fictional source hash. No ledger writes.</div>' : ""}
    <div class="queue-filters"><button class="filter ${state.reviewFilter === "all" ? "active" : ""}" data-filter="all">All <span>6</span></button><button class="filter ${state.reviewFilter === "ready" ? "active" : ""}" data-filter="ready">Ready <span>4</span></button><button class="filter ${state.reviewFilter === "exceptions" ? "active" : ""}" data-filter="exceptions">Exceptions <span>2</span></button></div>
    ${queueRows(visible, state, variant)}
    <div class="pagination"><button class="secondary" data-review-page="prev" ${page === 1 ? "disabled" : ""}>Previous</button><span id="review-page-status" tabindex="-1" role="status" aria-live="polite">Page ${page} of ${pageCount}</span><button class="secondary" data-review-page="next" ${page === pageCount ? "disabled" : ""}>Next</button></div>
    <p class="muted selection-summary">Checkboxes select only; no decision or learning occurs. ${state.selected.size} selected across pages · max 100.</p></section>`;
  const bulk = state.selected.size ? `<div class="bulk-bar"><span>${state.selected.size} ready items selected · limit 100</span><button data-action="bulk">Confirm selected</button></div>` : "";
  if (variant === "B") return `<div class="review-v-b">${queue}<div class="detail-panel-wrap"><div class="detail-panel-heading">Selected row · detail panel</div>${itemDetail(selected, state)}</div>${bulk}</div>`;
  if (variant === "C") return `<div class="review-v-c">${queue}<section class="inline-focus"><div class="inline-heading"><span>Focused item · ${selected.id}</span><button class="quiet" data-action="next-record">Next item</button></div>${itemDetail(selected, state)}</section>${bulk}</div>`;
  return `<div class="review-v-a">${queue}${itemDetail(selected, state)}${bulk}</div>`;
}
