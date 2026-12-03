import { categories, rules } from "../data.js";

const esc = value => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const currentRule = state => rules.find(rule => rule.id === state.rule) || rules[0];
function editForm(rule, state) {
  if (state.ruleMode === "category") return `<section class="rule-edit"><h3>Change category</h3><label>New category <select id="rule-value">${categories.map(value => `<option ${value === state.ruleValue ? "selected" : ""}>${value}</option>`).join("")}</select></label><p>Only this category correction is being reviewed.</p><button id="review-rule-change" class="primary" data-action="review-rule-change">Review change</button><button class="quiet" data-action="cancel-rule-change">Cancel</button></section>`;
  if (state.ruleMode === "scope") return `<section class="rule-edit"><h3>Change where this rule can be reused</h3><label>Reuse scope <select id="rule-value"><option value="exact" ${state.ruleValue === "exact" ? "selected" : ""}>Exact descriptions only</option><option value="branches" ${state.ruleValue === "branches" ? "selected" : ""}>Merchant branches</option></select></label><p><strong>Exact descriptions</strong> reuse only the same description. <strong>Merchant branches</strong> may also reuse this decision for clearly named branch locations. Ambiguous or conflicting matches still need review.</p><button id="review-rule-change" class="primary" data-action="review-rule-change">Review reuse change</button><button class="quiet" data-action="cancel-rule-change">Cancel</button></section>`;
  if (state.ruleMode === "pause") return `<section class="rule-edit"><h3>Pause this rule?</h3><p>New matching records will no longer reuse this rule. Existing records are not changed by this prototype.</p><button id="review-rule-change" class="primary" data-action="review-rule-change">Review pause</button><button class="quiet" data-action="cancel-rule-change">Cancel</button></section>`;
  if (state.ruleMode === "alias") return `<section class="rule-edit"><h3>Remove description from this rule</h3><p><strong>${esc(state.ruleAlias)}</strong> will no longer match this rule. This does not delete the original transaction description.</p><button id="review-rule-change" class="primary" data-action="review-rule-change">Review removal</button><button class="quiet" data-action="cancel-rule-change">Cancel</button></section>`;
  return "";
}

function reviewPanel(rule, state) {
  if (state.ruleMode !== "review") return "";
  const before = state.ruleBefore;
  let sentence;
  if (state.ruleOperation === "category") sentence = `Change ${rule.merchant} from ${before} to ${state.ruleValue}.`;
  else if (state.ruleOperation === "scope") sentence = `Change reuse for ${rule.merchant} from ${before === "Explicit branches" ? "merchant branches" : "exact descriptions only"} to ${state.ruleValue === "exact" ? "exact descriptions only" : "merchant branches"}.`;
  else if (state.ruleOperation === "pause") sentence = `Pause the ${rule.merchant} rule.`;
  else sentence = `Remove “${state.ruleAlias}” from the ${rule.merchant} rule.`;
  const action = { category:"Confirm category change", scope:"Confirm reuse change", pause:"Confirm pause", alias:"Confirm removal" }[state.ruleOperation];
  return `<section class="impact-review"><span class="eyebrow">Review this change · fictional preview</span><h3>${esc(sentence)}</h3><p>Could affect <strong>14 pending</strong> records and <strong>23 automatically derived</strong> results. <strong>8 manually confirmed</strong> decisions are protected.</p><details><summary>Why these matches are included</summary><p>Only descriptions currently linked to this saved rule are counted. Ambiguous descriptions remain for review; this mock preview does not run matching or infer new identities.</p></details><details><summary>Technical revision information</summary><p>Rule revision ${rule.revision} · fictional preview reference R-${rule.revision}-P.</p></details><button id="confirm-rule-change" class="primary" data-action="confirm-rule-change">${action}</button><button class="quiet" data-action="cancel-rule-change">Back to edit</button></section>`;
}

export function renderRules(state) {
  const rule = currentRule(state);
  return `<section class="page rules-page"><div class="page-heading"><div><span class="eyebrow">Rules</span><h1>Reusable category rules</h1><p>Inspect one rule and preview one correction at a time.</p></div><label>Workspace <select id="rule-source"><option value="ledger" ${state.ruleSource === "ledger" ? "selected" : ""}>Ledger rules</option><option value="samples" ${state.ruleSource === "samples" ? "selected" : ""}>Prepared sample rules</option></select></label></div>
  ${state.ruleSource === "samples" ? '<p class="callout">Sample rules are isolated to their prepared source hash and never change ledger rules.</p>' : ""}
  <div class="rules-layout"><nav class="rule-list" aria-label="Saved category rules">${rules.map(item => `<button data-rule="${item.id}" class="${rule.id === item.id ? "selected" : ""}"><strong>${esc(item.merchant)}</strong><small>${esc(item.category)} · ${esc(item.scope === "Explicit branches" ? "Merchant branches" : "Exact descriptions only")}</small></button>`).join("")}</nav>
  <section class="rule-editor"><span class="badge">${state.ruleSource === "samples" ? "Sample-hash isolated" : "Ledger rule · fictional"}</span><h2>${esc(rule.merchant)}</h2>
    <dl class="rule-facts"><div><dt>Category</dt><dd>${esc(rule.category)} <button class="text-link" data-rule-mode="category">Change</button></dd></div><div><dt>Reuse scope</dt><dd>${esc(rule.scope === "Explicit branches" ? "Merchant branches" : "Exact descriptions only")} <button class="text-link" data-rule-mode="scope">Change</button></dd></div></dl>
    <div class="matched-list"><h3>Descriptions currently linked to this rule</h3>${rule.aliases.map((alias,index) => `<div class="matched-row"><span>${esc(alias)}</span><button id="remove-alias-${index}" class="quiet" data-remove-alias="${esc(alias)}">Remove from this rule</button></div>`).join("")}</div>
    <details class="revision-details"><summary>Revision details</summary><p>Revision ${rule.revision}. Legacy and new rules default to exact descriptions until branch reuse is explicitly selected.</p></details>
    ${state.ruleMode === "view" ? `<button class="secondary pause-rule" data-rule-mode="pause">Pause rule</button>` : ""}
    ${editForm(rule,state)}
    ${reviewPanel(rule,state)}
    <p class="inline-status" role="status">${esc(state.ruleNotice || "No preview or change is pending.")}</p>
    <p class="muted">Category, scope, pause, and description removal are separate operations. This prototype does not write rule history.</p>
  </section></div></section>`;
}
