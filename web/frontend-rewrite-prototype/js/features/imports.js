const esc = value => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const rows = [
  { id: "i1", date: "2026-11-14", description: "KUMO COFFEE ROASTERS", amountCents: -685, overlap: false },
  { id: "i2", date: "2026-11-14", description: "TRANSIT FARE", amountCents: -325, overlap: true },
  { id: "i3", date: "2026-11-14", description: "TRANSIT FARE", amountCents: -325, overlap: false },
  { id: "i4", date: "2026-11-13", description: "NORTH SHORE MARKET", amountCents: -4287, overlap: false },
  { id: "i5", date: "31/31/26", description: "CLOUD NINE MEDIA", amountCents: -1299, overlap: false }
];
const money = cents => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
const stepNames = ["File & account", "Map columns", "Preview rows", "Final check"];
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}

export function renderImports(state) {
  const stage = state.importStage;
  const canContinue = stage < 3 && (stage !== 2 || state.importPreviewValid);
  const selectedCount = rows.filter(row => state.importSelected.has(row.id)).length;
  return `<section class="page import-page"><div class="page-heading"><div><span class="eyebrow">Imports</span><h1>Review an import</h1><p>Four explicit steps · fictional seeded CSV · no file reading or commit.</p></div><span class="badge">Generic CSV/TSV · not a bank adapter</span></div>
  <ol class="steps" aria-label="Import steps">${stepNames.map((name,index) => `<li class="${stage === index ? "current" : stage > index ? "complete" : ""}"><span>${index + 1}</span> ${name}</li>`).join("")}</ol>
  ${stage === 0 ? `<section class="editor import-stage"><span class="eyebrow">Step 1 of 4</span><h2 id="import-step-1-heading" tabindex="-1">Choose source and account</h2><p class="callout">The seeded file is fictional. This prototype does not open or read local files.</p><label>Selected file <input value="november-sample.csv (fictional)" readonly></label><label>Account <select id="import-account"><option ${state.importAccount === "Demo chequing" ? "selected" : ""}>Demo chequing</option><option ${state.importAccount === "Demo card" ? "selected" : ""}>Demo card</option></select></label><label>Institution (optional) <select id="import-institution"><option value="" ${!state.importInstitution ? "selected" : ""}>Unspecified · generic mapping</option><option value="Fictional demo" ${state.importInstitution === "Fictional demo" ? "selected" : ""}>Fictional demo</option></select></label></section>` : ""}
  ${stage === 1 ? `<section class="editor import-stage"><span class="eyebrow">Step 2 of 4</span><h2 id="import-step-2-heading" tabindex="-1">Map columns and format</h2><div class="editor-grid"><label>Date column <select data-import-setup="dateColumn"><option ${state.importSetup.dateColumn === "Date" ? "selected" : ""}>Date</option><option ${state.importSetup.dateColumn === "Transaction date" ? "selected" : ""}>Transaction date</option></select></label><label>Description column <select data-import-setup="descriptionColumn"><option ${state.importSetup.descriptionColumn === "Description" ? "selected" : ""}>Description</option><option ${state.importSetup.descriptionColumn === "Details" ? "selected" : ""}>Details</option></select></label><label>Amount column <select data-import-setup="amountColumn"><option ${state.importSetup.amountColumn === "Amount" ? "selected" : ""}>Amount</option><option ${state.importSetup.amountColumn === "Debit/Credit" ? "selected" : ""}>Debit/Credit</option></select></label><label>Date format <select data-import-setup="dateFormat"><option value="iso" ${state.importSetup.dateFormat === "iso" ? "selected" : ""}>YYYY-MM-DD</option><option value="dmy" ${state.importSetup.dateFormat === "dmy" ? "selected" : ""}>DD/MM/YY</option></select></label><label>Expense sign <select data-import-setup="sign"><option value="negative" ${state.importSetup.sign === "negative" ? "selected" : ""}>Negative amounts</option><option value="positive" ${state.importSetup.sign === "positive" ? "selected" : ""}>Positive amounts</option></select></label></div><p class="callout">Mapping edits invalidate any prior preview. Fix all row errors before final review.</p></section>` : ""}
  ${stage === 2 ? `<section class="editor import-stage"><span class="eyebrow">Step 3 of 4</span><h2 id="import-step-3-heading" tabindex="-1">Preview and select rows</h2><p>Same-file identical transit purchases are separate rows and remain distinct. Possible historical overlap starts unchecked.</p>
    <div class="table-wrap"><table><thead><tr><th>Import</th><th>Date</th><th>Description</th><th>Signed amount</th><th>Match note</th></tr></thead><tbody>${rows.map(row => {
      const date = row.id === "i5" ? (state.importFixedDate || row.date) : row.date;
      const valid = validDate(date);
      return `<tr><td><input type="checkbox" data-import-row="${row.id}" aria-label="Include ${esc(row.description)}" ${state.importSelected.has(row.id) ? "checked" : ""}></td><td>${row.id === "i5" ? `<label class="sr-only" for="date-${row.id}">Correct date for row 5</label><input id="date-${row.id}" data-import-date value="${esc(date)}" aria-invalid="${!valid}" aria-describedby="date-error-${row.id}"><small class="error-text" id="date-error-${row.id}" ${valid ? "hidden" : ""}>Invalid date · use YYYY-MM-DD</small>` : date}</td><td>${esc(row.description)}</td><td class="money">${money(row.amountCents)}</td><td>${row.overlap ? "Possible historical overlap · starts unchecked" : row.id === "i3" ? "Identical same-file purchase · retained separately" : "No known overlap"}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="import-errors" role="status">${state.importPreviewValid ? '<strong>All seeded rows validate.</strong> Ready for final review.' : '<strong>Row 5 has an invalid date.</strong> Correct the date above, then validate preview again. No rows are partially committed.'}</div>
    <button class="secondary" data-action="validate-import">Validate preview</button>
  </section>` : ""}
  ${stage === 3 ? `<section class="editor import-stage"><span class="eyebrow">Step 4 of 4</span><h2 id="import-final-heading" tabindex="-1">Final check</h2><div class="final-summary"><p><strong>${selectedCount}</strong> selected · <strong>${rows.length-selectedCount}</strong> skipped</p><p>Possible overlap remains unchecked unless explicitly selected. Two identical purchases within this file are separate retained rows.</p></div><div class="callout error"><strong>Finalization warning:</strong> committing or skipping rows finalizes this exact file for the account. Omitted rows cannot be recovered through exact replay.</div><button class="primary" data-action="simulate-import">Simulate import of ${selectedCount} rows</button><p class="muted">Simulation only. No account, import batch, or transaction is written.</p></section>` : ""}
  <div class="wizard-actions">${stage > 0 ? '<button class="secondary" data-action="import-back">Back</button>' : ""}${stage < 3 ? `<button class="primary" data-action="import-next" ${canContinue ? "" : "disabled"}>${stage === 2 ? "Continue to final check" : "Continue"}</button>` : ""}<span class="muted">${stage === 2 && !state.importPreviewValid ? "Validate current rows to continue." : ""}</span></div>
  <p class="muted">A network result is never simulated as a successful server response. These controls only advance the fictional walkthrough.</p></section>`;
}

export { rows as importRows, validDate };
