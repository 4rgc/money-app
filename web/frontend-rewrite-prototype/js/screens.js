import { renderReview } from "./features/review.js";
import { renderTransactions } from "./features/transactions.js";
import { renderImports } from "./features/imports.js";
import { renderRules } from "./features/rules.js";

const money = cents => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
const esc = value => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

function overview(state) {
  const set = state.includeIrregular
    ? state.allPeriod ? [["Groceries",480000],["Dining",340000],["Home",220000],["Transportation",185000],["Entertainment",130000],["Shopping",329725]]
      : [["Groceries",45000],["Dining",31000],["Home",21700],["Transportation",16450],["Entertainment",19299],["Shopping",17754]]
    : state.allPeriod ? [["Groceries",420000],["Dining",280000],["Home",200000],["Transportation",180000],["Entertainment",109990],["Shopping",189200]]
      : [["Groceries",38240],["Dining",24850],["Home",21700],["Transportation",16450],["Entertainment",1299],["Shopping",22144]];
  const total = set.reduce((sum, [,cents]) => sum + cents, 0);
  const period = state.allPeriod ? "All dates" : "November 2026";
  return `<section class="page"><div class="page-heading"><div><span class="eyebrow">Overview</span><h1>Actual spending</h1><p>Fictional activity · CAD · payment dates</p></div><div class="control-pair"><label>Period <select id="period"><option ${!state.allPeriod ? "selected" : ""}>November 2026</option><option ${state.allPeriod ? "selected" : ""}>All dates</option></select></label><label>View <select id="spending-view"><option ${!state.includeIrregular ? "selected" : ""}>Regular only</option><option ${state.includeIrregular ? "selected" : ""}>Include irregular</option></select></label></div></div>
  <div class="report-note"><strong>Incomplete report</strong><span>2 unreviewed transactions may change these totals.</span><a href="#categorization">Review unresolved items →</a></div>
  <div class="total-line"><span>${state.includeIrregular ? "All spending" : "Regular spending"} · ${period}</span><strong>${money(total)}</strong></div>
  <table><thead><tr><th>Category</th><th>Actual</th><th>Coverage</th></tr></thead><tbody>${set.map(([name,amount]) => `<tr><td>${name}</td><td class="money">${money(amount)}</td><td>${name === "Shopping" ? "Incomplete" : "Reviewed"}</td></tr>`).join("")}</tbody></table><p class="muted">Actual reviewed expenses only. Graphs and insights are a later design aspiration; budgets, savings capacity, proration and trends are not implemented.</p></section>`;
}

function advanced(state) {
  return `<section class="page"><div class="page-heading"><div><span class="eyebrow">Developer tools</span><h1>Merchant identity evaluation</h1><p>Checks local merchant matching quality. It does not categorize spending and is not needed for everyday budgeting.</p></div><span class="badge warning">Index unavailable</span></div>
  <div class="callout"><strong>Developer-only diagnostic.</strong> No local merchant index is configured. You can record a known name for later linkage or mark a candidate uncertain. No candidate is preselected; a known name is not retrieval gold.</div>
  <div class="merchant-card"><span class="eyebrow">Fictional sample group · 3 records</span><h2>“MIZU*ONLINE / MIZU JP”</h2><p>Inspect original labels and evidence for evaluation. This workflow does not set spending categories.</p><fieldset><legend>Identity decision</legend><label><input type="radio" name="merchant" value="none" checked> No identity selected</label><label><input type="radio" name="merchant" value="known"> Save a known name (not retrieval gold) <input placeholder="Known merchant name" aria-label="Known merchant name"></label><label><input type="radio" name="merchant" value="uncertain"> Mark uncertain</label></fieldset><button class="secondary" data-action="merchant-search">Search local index</button><button class="secondary" data-action="merchant-export">Download CSV backup (mock)</button><p class="inline-status" role="status">${esc(state.advancedNotice || "Search and export are mock actions; no local index or workspace is connected.")}</p></div>
  <details><summary>Configuration and source status</summary><p>Prepared source fingerprint is fictional. Separate review workspace not configured. Index absence does not erase labels or block everyday category review.</p></details></section>`;
}

export function content(state, screen, variant) {
  if (screen === "review") return renderReview(state, variant);
  if (screen === "transactions") return renderTransactions(state);
  if (screen === "imports") return renderImports(state);
  if (screen === "rules") return renderRules(state);
  if (screen === "advanced") return advanced(state);
  return overview(state);
}
