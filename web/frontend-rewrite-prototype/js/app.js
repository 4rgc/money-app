import { content } from "./screens.js";
import { records, rules } from "./data.js";
import { validDate } from "./features/imports.js";
import { parseCents } from "./features/transactions.js";

const primaryNav = [
  ["overview", "Overview", "#overview"], ["review", "Review", "#categorization"],
  ["transactions", "Transactions", "#transaction-review"], ["imports", "Imports", "#imports"], ["rules", "Rules", "#rules"]
];
const screenNames = { overview:"Overview", review:"Review", transactions:"Transactions", imports:"Imports", rules:"Rules", advanced:"Merchant identity evaluation" };
const statusOptions = ["ready", "loading", "empty", "error", "conflict", "model offline", "index missing", "saving", "success", "uncertain write"];
const emptyTransactionFilters = () => ({ q:"", dateFrom:"", dateTo:"", min:"", max:"", category:"", kind:"", account:"", regularity:"" });
const state = {
  source:"ledger", focus:records[0].id, selected:new Set(), drafts:{}, kindDrafts:{}, learningDrafts:{}, branchDrafts:{}, notice:"", reviewPage:1,
  rule:"rule-1", ruleSource:"ledger", ruleMode:"view", ruleValue:"", ruleAlias:"", ruleOperation:"", ruleBefore:"", ruleNotice:"",
  status:"ready", allPeriod:false, includeIrregular:false, reviewFilter:"all", advancedNotice:"",
  transactionFilters:emptyTransactionFilters(), appliedTransactionFilters:emptyTransactionFilters(), transactionDrafts:{}, filtersExpanded:false,
  importStage:0, importPreviewValid:false, importFixedDate:"", importSelected:new Set(["i1","i3","i4","i5"]),
  importAccount:"Demo chequing", importInstitution:"", importSetup:{dateColumn:"Date",descriptionColumn:"Description",amountColumn:"Amount",dateFormat:"iso",sign:"negative"},
  focusAfterRender:""
};

function screenFromHash() {
  const hash = location.hash.toLowerCase();
  if (["#categorization", "#categorizationreview", "#review"].includes(hash)) return "review";
  if (["#transaction-review", "#transaction-reviewtransactions", "#transactions"].includes(hash)) return "transactions";
  if (["#merchant-review", "#advanced"].includes(hash)) return "advanced";
  if (hash === "#imports") return "imports";
  if (hash === "#rules") return "rules";
  return "overview";
}
function variantFromUrl() {
  const candidate = new URLSearchParams(location.search).get("variant");
  return ["A","B","C"].includes(candidate) ? candidate : "A";
}
function statusBanner() {
  const messages = {
    loading:["Loading current fictional workspace","This is a design state; no request is running.","Show ready state"],
    empty:["Nothing needs review","No pending items in this source. Change workspace or return to Overview.","Change workspace"],
    error:["Couldn’t refresh this view","Showing last loaded scope: November 2026 · ledger · stale. Retry before relying on this result.","Retry preview"],
    conflict:["Saved state changed elsewhere","Your draft is retained. Compare the current record before applying anything.","Reload and compare"],
    "model offline":["Local model unavailable","Manual review and confirmed rules remain usable. No remote fallback.","Continue manually"],
    "index missing":["Merchant index unavailable","Suggestions are unavailable; known-name entry and uncertain review remain possible.","Review without index"],
    saving:["Saving fictional draft…","Not yet saved. Avoid repeating the action.","Wait for result"],
    success:["Fictional action acknowledged","The scripted response is not a ledger write or an accuracy claim.","Continue"],
    "uncertain write":["Write outcome uncertain","Do not retry automatically. Reconcile saved state before considering another submission.","Reconcile state"]
  };
  const message = messages[state.status];
  return message ? `<aside class="state-banner ${["error","conflict","uncertain write"].includes(state.status) ? "state-alert" : ""}" role="${["error","conflict","uncertain write"].includes(state.status) ? "alert" : "status"}"><div><strong>${message[0]}</strong><span>${message[1]}</span></div><button class="secondary" data-action="state-recovery">${message[2]}</button></aside>` : "";
}

function render(focusMain = false) {
  const active = document.activeElement;
  let restoreSelector = null;
  if (active?.closest?.("#transaction-filters")) restoreSelector = "#transaction-results-summary";
  else if (active?.dataset?.clearFilter) restoreSelector = "#transaction-results-summary";
  else if (active?.id) restoreSelector = `#${active.id}`;
  else if (active?.dataset?.select) restoreSelector = `[data-select="${active.dataset.select}"]`;
  else if (active?.dataset?.action) restoreSelector = `[data-action="${active.dataset.action}"]`;
  else if (active?.dataset?.filter) restoreSelector = `[data-filter="${active.dataset.filter}"]`;
  else if (active?.dataset?.reviewPage) restoreSelector = `[data-review-page="${active.dataset.reviewPage}"]`;
  else if (active?.dataset?.record) restoreSelector = `[data-record="${active.dataset.record}"]`;
  else if (active?.dataset?.rule) restoreSelector = `[data-rule="${active.dataset.rule}"]`;
  else if (active?.matches?.("a[href]")) restoreSelector = `a[href="${active.getAttribute("href")}"]`;
  const screen = screenFromHash(), variant = variantFromUrl();
  const title = screenNames[screen] || "Overview";
  document.title = `${title} · Local Ledger design preview`;
  document.querySelector("#app").innerHTML = `
    <a class="skip-link" href="#main-heading">Skip to content</a>
    <div class="prototype-ribbon"><strong>DESIGN PREVIEW · fictional data · no API · no persistence</strong><label>Inspect state <select id="state-select" aria-label="Select prototype state">${statusOptions.map(item => `<option ${state.status === item ? "selected" : ""}>${item}</option>`).join("")}</select></label></div>
    <div class="shell"><aside class="sidebar">
      <a class="brand" href="#overview"><span class="brand-mark" aria-hidden="true">L</span><span>Local Ledger<small>Personal finance · local</small></span></a>
      <nav aria-label="Primary">${primaryNav.map(([key,label,hash]) => `<a href="${hash}" class="${screen === key ? "active" : ""}" ${screen === key ? 'aria-current="page"' : ""}><span class="nav-dot" aria-hidden="true"></span>${label}${key === "review" ? '<span class="nav-count">6</span>' : ""}</a>`).join("")}
      <details class="developer-nav" ${screen === "advanced" ? "open" : ""}><summary>Developer tools</summary><a href="#merchant-review" ${screen === "advanced" ? 'aria-current="page"' : ""}>Merchant identity evaluation</a></details></nav>
      <div class="sidebar-foot"><span class="local-mark"></span>Local-only product<br><small>Fictional preview data</small></div></aside>
      <main class="main"><header class="topbar"><div><span class="eyebrow">Saturday, November 14, 2026</span><h1 id="main-heading" tabindex="-1">${title}</h1></div><span class="badge">Demo workspace</span></header>
      ${statusBanner()}<div class="screen-content">${content(state,screen,variant)}</div>
      <footer class="disclaimer">A fictional design prototype. Actions only simulate interface states; nothing is read, sent, saved, or written.</footer></main></div>
    <div class="variant-bar" aria-label="Review layout variants"><button aria-label="Previous review layout" data-action="variant-prev">←</button><strong>${variant} · ${variant === "A" ? "Split desk" : variant === "B" ? "Table + detail panel" : "Queue + inline focus"}</strong><button aria-label="Next review layout" data-action="variant-next">→</button></div>`;
  if (state.focusAfterRender) {
    document.querySelector(state.focusAfterRender)?.focus({preventScroll:true});
    state.focusAfterRender = "";
  } else if (focusMain) document.querySelector("#main-heading")?.focus({preventScroll:true});
  else if (restoreSelector) document.querySelector(restoreSelector)?.focus({preventScroll:true});
}
function setVariant(variant) {
  const url = new URL(location.href);
  url.searchParams.set("variant",variant);
  history.replaceState(null,"",url);
  render();
}
function cycleVariant(direction) {
  const variants = ["A","B","C"];
  const i = variants.indexOf(variantFromUrl());
  setVariant(variants[(i + direction + variants.length) % variants.length]);
}
function announce(text, property = "notice") { state[property] = text; render(); }
function currentRule() { return rules.find(item => item.id === state.rule) || rules[0]; }

document.addEventListener("click", event => {
  const target = event.target.closest("button");
  if (!target || event.target.matches('input[type="checkbox"]')) return;
  if (target.dataset.record) { state.focus = target.dataset.record; render(); return; }
  if (target.dataset.rule) { state.rule = target.dataset.rule; state.ruleMode = "view"; state.ruleNotice = ""; render(); return; }
  if (target.dataset.ruleMode) {
    state.ruleMode = target.dataset.ruleMode;
    state.ruleValue = target.dataset.ruleMode === "category" ? currentRule().category : currentRule().scope === "Explicit branches" ? "branches" : "exact";
    state.ruleNotice = "";
    state.focusAfterRender = ["category","scope"].includes(target.dataset.ruleMode) ? "#rule-value" : "#review-rule-change";
    render(); return;
  }
  if (target.dataset.removeAlias) {
    state.ruleMode = "alias"; state.ruleAlias = target.dataset.removeAlias; state.ruleNotice = ""; state.focusAfterRender = "#review-rule-change"; render(); return;
  }
  if (target.dataset.filter) { state.reviewFilter = target.dataset.filter; state.reviewPage = 1; render(); return; }
  if (target.dataset.reviewPage) {
    state.reviewPage = Math.max(1,(state.reviewPage || 1) + (target.dataset.reviewPage === "next" ? 1 : -1));
    state.focusAfterRender = "#review-page-status";
    render(); return;
  }
  if (target.dataset.clearFilter) {
    state.transactionFilters[target.dataset.clearFilter] = "";
    state.appliedTransactionFilters[target.dataset.clearFilter] = "";
    render(); return;
  }
  switch (target.dataset.action) {
    case "variant-prev": cycleVariant(-1); break;
    case "variant-next": cycleVariant(1); break;
    case "confirm-one": {
      const item = records.find(record => record.id === state.focus);
      const kind = state.source === "samples" ? "sample category judgment" : state.kindDrafts[item.id] || item.kind;
      const category = kind === "expense" || state.source === "samples" ? state.drafts[item.id] || item.category : null;
      const learning = (state.learningDrafts[item.id] !== false) && (kind === "expense" || state.source === "samples")
        ? `${state.source === "samples" ? "Learning isolated to the prepared source hash" : `Reusable category learning · ${state.branchDrafts[item.id] ? "merchant branches by separate consent" : "exact-only scope"}`}`
        : "One-off review · no reusable category rule";
      announce(`Scripted only: ${item.merchant} · ${kind}${category ? ` · proposed category ${category}` : " · excluded from spending totals"}. ${learning}. No ledger write.`);
      break;
    }
    case "skip": announce("Skipped in the mock view; no decision was saved."); break;
    case "bulk": announce(`${state.selected.size} selected items would be reviewed. Selection alone is not confirmation; no write occurred.`); break;
    case "next-record": {
      const i = records.findIndex(item => item.id === state.focus);
      state.focus = records[(i + 1) % records.length].id; render(); break;
    }
    case "save-transaction": announce("Fictional draft shown only. The original description and transaction are unchanged."); break;
    case "clear-filters":
      state.transactionFilters = emptyTransactionFilters(); state.appliedTransactionFilters = emptyTransactionFilters(); render(); break;
    case "import-next":
      if (state.importStage === 2 && !state.importPreviewValid) break;
      state.importStage = Math.min(3,state.importStage + 1);
      if (state.importStage === 3) state.focusAfterRender = "#import-final-heading";
      render(); break;
    case "import-back":
      state.importStage = Math.max(0,state.importStage - 1);
      if (state.importStage === 0) state.focusAfterRender = "#import-step-1-heading";
      render(); break;
    case "validate-import":
      state.importPreviewValid = validDate(state.importFixedDate);
      render(); break;
    case "simulate-import":
      announce(`Simulation only: ${state.importSelected.size} rows selected for ${state.importAccount}; no import or transaction was written.`);
      break;
    case "review-rule-change":
      state.ruleOperation = state.ruleMode;
      state.ruleBefore = state.ruleMode === "category" ? currentRule().category : currentRule().scope;
      state.ruleMode = "review"; state.focusAfterRender = "#confirm-rule-change"; render(); break;
    case "cancel-rule-change": {
      const mode = state.ruleMode === "review" ? state.ruleOperation : state.ruleMode;
      state.ruleMode = "view"; state.ruleNotice = "";
      state.focusAfterRender = mode === "alias" ? `#remove-alias-${Math.max(0,currentRule().aliases.indexOf(state.ruleAlias))}` : `[data-rule-mode="${mode}"]`;
      render(); break;
    }
    case "confirm-rule-change": {
      const action = {category:"Category change",scope:"Reuse-scope change",pause:"Rule pause",alias:"Description removal"}[state.ruleOperation];
      const operation = state.ruleOperation;
      state.focusAfterRender = operation === "alias" ? `#remove-alias-${Math.max(0,currentRule().aliases.indexOf(state.ruleAlias))}` : `[data-rule-mode="${operation}"]`;
      state.ruleMode = "view";
      announce(`${action} acknowledged in the mock preview. Rule revision and saved history are unchanged.`, "ruleNotice");
      break;
    }
    case "state-recovery":
      if (state.status === "empty") state.source = state.source === "ledger" ? "samples" : "ledger";
      state.status = "ready"; state.notice = "Returned to a ready fictional state; no network request was made."; render(); break;
    case "merchant-search": announce("Search is unavailable because the optional local index is missing.", "advancedNotice"); break;
    case "merchant-export": announce("No export was generated; the download action is mock-only.", "advancedNotice"); break;
  }
});

document.addEventListener("submit", event => {
  if (event.target.id !== "transaction-filters") return;
  event.preventDefault();
  const data = new FormData(event.target);
  const min = String(data.get("min") || ""), max = String(data.get("max") || "");
  const error = min && parseCents(min) === null ? "Enter a non-negative CAD amount with up to two decimal places." : max && parseCents(max) === null ? "Enter a non-negative CAD amount with up to two decimal places." : min && max && parseCents(min) > parseCents(max) ? "Minimum amount must not exceed maximum." : "";
  const errorNode = event.target.querySelector(".filter-error");
  errorNode.textContent = error;
  if (error) {
    const invalid = event.target.querySelector(`[name="${min && parseCents(min) === null ? "min" : "max"}"]`);
    invalid.setAttribute("aria-invalid","true"); invalid.focus(); return;
  }
  event.target.querySelectorAll("[aria-invalid]").forEach(input => input.removeAttribute("aria-invalid"));
  state.transactionFilters = Object.fromEntries([...data.entries()]);
  state.appliedTransactionFilters = {...state.transactionFilters};
  render();
});

document.addEventListener("toggle", event => {
  if (event.target.matches(".more-filters")) state.filtersExpanded = event.target.open;
}, true);

document.addEventListener("input", event => {
  const target = event.target;
  if (target.form?.id === "transaction-filters" && target.name) state.transactionFilters[target.name] = target.value;
  if (target.matches("[data-import-date]")) {
    state.importFixedDate = target.value;
    state.importPreviewValid = false;
    const isValid = validDate(target.value);
    target.setAttribute("aria-invalid",String(!isValid));
    const rowError = target.parentElement.querySelector(".error-text");
    rowError.hidden = isValid;
    const next = document.querySelector('[data-action="import-next"]');
    if (next) next.disabled = true;
    const message = document.querySelector(".import-errors");
    if (message) message.innerHTML = `<strong>${validDate(target.value) ? "Date looks valid." : "Row 5 has an invalid date."}</strong> ${validDate(target.value) ? "Validate preview again before continuing." : "Use YYYY-MM-DD, then validate preview again."} No rows are partially committed.`;
  }
});

document.addEventListener("change", event => {
  const target = event.target;
  if (target.id === "state-select") { state.status = target.value; render(); }
  if (target.id === "source") {
    state.source = target.value; state.selected.clear(); state.drafts = {}; state.kindDrafts = {};
    state.learningDrafts = {}; state.branchDrafts = {}; state.notice = ""; render();
  }
  if (target.id === "period") { state.allPeriod = target.value === "All dates"; render(); }
  if (target.id === "spending-view") { state.includeIrregular = target.value === "Include irregular"; render(); }
  if (target.matches("[data-select]")) {
    if (target.checked) state.selected.add(target.dataset.select);
    else state.selected.delete(target.dataset.select);
    render();
  }
  if (target.matches("[data-record-kind]")) { state.kindDrafts[target.dataset.recordKind] = target.value; render(); }
  if (target.id === "review-category") state.drafts[state.focus] = target.value;
  if (target.matches("[data-learn]")) state.learningDrafts[target.dataset.learn] = target.checked;
  if (target.matches("[data-branches]")) state.branchDrafts[target.dataset.branches] = target.checked;
  if (target.matches("[data-tx-draft]")) {
    const id = target.dataset.id, key = target.dataset.txDraft;
    state.transactionDrafts[id] ||= {};
    state.transactionDrafts[id][key] = key === "irregular" ? target.value === "true" : target.value;
    if (key === "kind") render();
  }
  if (target.matches("[data-tx-branches]")) {
    const id = target.dataset.txBranches;
    state.transactionDrafts[id] ||= {};
    state.transactionDrafts[id].branches = target.checked;
  }
  if (target.matches("[data-import-row]")) {
    if (target.checked) state.importSelected.add(target.dataset.importRow);
    else state.importSelected.delete(target.dataset.importRow);
  }
  if (target.id === "import-account" || target.id === "import-institution") {
    if (target.id === "import-account") state.importAccount = target.value;
    else state.importInstitution = target.value;
    state.importPreviewValid = false;
    state.importSelected = new Set(["i1","i3","i4","i5"]);
  }
  if (target.matches("[data-import-setup]")) {
    state.importSetup[target.dataset.importSetup] = target.value;
    state.importPreviewValid = false;
    state.importSelected = new Set(["i1","i3","i4","i5"]);
  }
  if (target.form?.id === "transaction-filters" && target.name) state.transactionFilters[target.name] = target.value;
  if (target.id === "rule-source") { state.ruleSource = target.value; state.ruleMode = "view"; state.ruleNotice = ""; render(); }
  if (target.id === "rule-value") { state.ruleValue = target.value; }
  if (target.name === "reuse-scope") state.transactionDrafts[state.focus] = {...state.transactionDrafts[state.focus], reuseScope:target.value};
});

document.addEventListener("keydown", event => {
  const tag = event.target.tagName;
  if (event.altKey || event.ctrlKey || event.metaKey || ["INPUT","TEXTAREA","SELECT"].includes(tag) || event.target.isContentEditable) return;
  if (event.key === "ArrowLeft") cycleVariant(-1);
  if (event.key === "ArrowRight") cycleVariant(1);
});
window.addEventListener("hashchange", () => render(true));
render();
