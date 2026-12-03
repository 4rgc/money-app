import { categories, records } from "../data.js";

const money = cents => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
const esc = value => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const kinds = ["Expense", "Income", "Transfer", "Investment trade", "Contribution", "Unreviewed"];
const kindLabel = kind => ({ expense:"Expense", income:"Income", transfer:"Transfer", investment:"Investment trade", contribution:"Contribution", unreviewed:"Unreviewed" })[kind] || kind;
const filterLabel = (key, value) => ({ q:`Text: ${value}`, dateFrom:`From ${value}`, dateTo:`To ${value}`, min:`At least $${value}`, max:`At most $${value}`, category:`Category: ${value}`, kind:`Type: ${kindLabel(value)}`, account:`Account: ${value}`, regularity:`${value} only` })[key];
const parseCents = value => {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2,"0"));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
};

function filterRecords(filters) {
  return records.filter(item => {
    const text = filters.q.trim().toLocaleLowerCase();
    if (text && !`${item.merchant} ${item.description}`.toLocaleLowerCase().includes(text)) return false;
    if (filters.dateFrom && item.dateISO < filters.dateFrom) return false;
    if (filters.dateTo && item.dateISO > filters.dateTo) return false;
    const amount = Math.abs(item.amount);
    if (filters.min !== "" && (parseCents(filters.min) === null || amount < parseCents(filters.min))) return false;
    if (filters.max !== "" && (parseCents(filters.max) === null || amount > parseCents(filters.max))) return false;
    if (filters.category && item.category !== filters.category) return false;
    if (filters.kind && item.kind !== filters.kind) return false;
    if (filters.account && item.account !== filters.account) return false;
    if (filters.regularity === "regular" && item.irregular) return false;
    if (filters.regularity === "irregular" && !item.irregular) return false;
    return true;
  });
}

export function renderTransactions(state) {
  const filters = state.transactionFilters;
  const applied = state.appliedTransactionFilters;
  const found = filterRecords(applied);
  const current = records.find(record => record.id === state.focus) || records[0];
  const draft = state.transactionDrafts[current.id] || {};
  const draftKind = draft.kind || current.kind;
  const filterKeys = ["q","dateFrom","dateTo","min","max","category","kind","account","regularity"];
  const chips = filterKeys.filter(key => applied[key]).map(key => `<button class="filter-chip" type="button" data-clear-filter="${key}">${esc(filterLabel(key,applied[key]))} <span aria-hidden="true">×</span><span class="sr-only">Clear</span></button>`).join("");
  return `<section class="page transactions-page"><div class="page-heading"><div><span class="eyebrow">Transactions</span><h1>Browse records</h1><p>Fictional records · original import descriptions are immutable.</p></div><span class="badge">Local preview only</span></div>
  <form id="transaction-filters" class="filter-form">
    <div class="filter-primary"><label>Search merchant or description <input name="q" value="${esc(filters.q)}" placeholder="Search text"></label><label>From date <input type="date" name="dateFrom" value="${filters.dateFrom}"></label><label>To date <input type="date" name="dateTo" value="${filters.dateTo}"></label></div>
    <details class="more-filters" ${state.filtersExpanded ? "open" : ""}><summary>Amount, category, type, account and regularity filters</summary><div class="filter-grid">
      <label>Minimum absolute CAD amount <input name="min" inputmode="decimal" value="${esc(filters.min)}" placeholder="0.00"><small>Magnitude in dollars; debit or credit.</small></label>
      <label>Maximum absolute CAD amount <input name="max" inputmode="decimal" value="${esc(filters.max)}" placeholder="0.00"><small>Magnitude in dollars; debit or credit.</small></label>
      <label>Category <select name="category"><option value="">Any category</option>${categories.map(value => `<option ${filters.category === value ? "selected" : ""}>${value}</option>`).join("")}<option ${filters.category === "Uncategorized" ? "selected" : ""}>Uncategorized</option></select></label>
      <label>Type <select name="kind"><option value="">Any type</option>${kinds.map((value,index) => `<option value="${["expense","income","transfer","investment","contribution","unreviewed"][index]}" ${filters.kind === ["expense","income","transfer","investment","contribution","unreviewed"][index] ? "selected" : ""}>${value}</option>`).join("")}</select></label>
      <label>Account <select name="account"><option value="">Any account</option>${["Demo card","Demo chequing"].map(value => `<option ${filters.account === value ? "selected" : ""}>${value}</option>`).join("")}</select></label>
      <label>Regularity <select name="regularity"><option value="">Any</option><option value="regular" ${filters.regularity === "regular" ? "selected" : ""}>Regular</option><option value="irregular" ${filters.regularity === "irregular" ? "selected" : ""}>Irregular</option></select></label>
    </div></details>
    <div class="filter-actions"><button class="primary" type="submit">Apply filters</button><button class="secondary" type="button" data-action="clear-filters">Clear all</button><span class="muted" id="transaction-results-summary" tabindex="-1" role="status" aria-live="polite">${found.length} of ${records.length} fictional records</span></div><p class="filter-error" role="alert"></p>
  </form>
  <div class="filter-chips" aria-label="Active filters">${chips}</div>
  <div class="table-wrap"><table><thead><tr><th>Merchant / date</th><th>Original description</th><th>Type</th><th>Category</th><th>Regularity</th><th>Amount</th></tr></thead><tbody>${found.map(item => `<tr><td><button class="text-link row-open" data-record="${item.id}">${esc(item.merchant)}</button><small>${item.date} · ${esc(item.account)}</small></td><td class="description-cell">${esc(item.description)}</td><td>${kindLabel(item.kind)}</td><td>${item.kind === "expense" ? esc(item.category) : "—"}</td><td>${item.irregular ? "Irregular" : "Regular"}</td><td class="money">${money(item.amount)}</td></tr>`).join("")}</tbody></table></div>
  ${found.length ? "" : `<div class="empty-filter"><h2>No matching records</h2><p>Remove a filter or clear all filters. Your transaction draft remains in memory.</p><button class="secondary" data-action="clear-filters">Clear all filters</button></div>`}
  <section class="editor"><span class="eyebrow">Selected transaction</span><h2>${esc(current.merchant)}</h2><p class="original">${esc(current.description)}</p><div class="editor-grid"><label>Type <select id="tx-kind" data-tx-draft="kind" data-id="${current.id}">${kinds.map((value,index) => `<option value="${["expense","income","transfer","investment","contribution","unreviewed"][index]}" ${draftKind === ["expense","income","transfer","investment","contribution","unreviewed"][index] ? "selected" : ""}>${value}</option>`).join("")}</select></label>${draftKind === "expense" ? `<label>Category <select data-tx-draft="category" data-id="${current.id}">${["Uncategorized",...categories].map(value => `<option ${(draft.category || current.category) === value ? "selected" : ""}>${value}</option>`).join("")}</select></label>` : `<p class="nonspending-note"><strong>${kindLabel(draftKind)}</strong> is not a spending category.</p>`}<label>Regularity <select data-tx-draft="irregular" data-id="${current.id}"><option value="false" ${(draft.irregular ?? current.irregular) === false ? "selected" : ""}>Regular</option><option value="true" ${(draft.irregular ?? current.irregular) === true ? "selected" : ""}>Irregular</option></select></label><label>Optional group <input data-tx-draft="group" data-id="${current.id}" value="${esc(draft.group || "")}" placeholder="e.g. trip label"></label></div>
  ${draftKind === "expense" ? `<fieldset class="reuse-fieldset"><legend>Use this decision again (optional)</legend><label><input type="radio" name="reuse-scope" value="none" ${!draft.reuseScope || draft.reuseScope === "none" ? "checked" : ""}> One transaction only</label><label><input type="radio" name="reuse-scope" value="exact" ${draft.reuseScope === "exact" ? "checked" : ""}> Exact description only</label><label><input type="radio" name="reuse-scope" value="merchant" ${draft.reuseScope === "merchant" ? "checked" : ""}> This merchant · exact matches only</label><label class="consent"><input type="checkbox" data-tx-branches="${current.id}" ${draft.branches ? "checked" : ""}> <span>Also reuse for explicit whole-token branches<small>Separate consent; exact matches remain the default.</small></span></label></fieldset>` : `<p class="muted">Reusable spending-category rules apply only to expenses.</p>`}
  <p class="muted">Save is a mock interaction; no rule or transaction is written.</p><button class="primary" data-action="save-transaction">Save fictional draft</button></section></section>`;
}

export { parseCents };
