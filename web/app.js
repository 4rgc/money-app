const $ = id => document.getElementById(id);
const cad = cents => new Intl.NumberFormat('en-CA', {style:'currency', currency:'CAD'}).format(cents / 100);
let preview;
function message(text, error=false) { $('notice').textContent=text; $('notice').classList.toggle('error',error); }
async function api(path, data) {
  const r = await fetch(path, data === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
  const result=await r.json(); if(!r.ok) throw new Error(result.error); return result;
}
function el(tag, text, attrs={}) { const e=document.createElement(tag); if(text!==null)e.textContent=text; Object.assign(e,attrs); return e; }
function cell(row, child) {const td=el('td',null); td.append(child); row.append(td);}
async function refresh() {
 const month=$('month').value;
 const s=await api('/api/summary?month='+encodeURIComponent(month)+'&all='+($('include').checked?'1':'0'));
 $('total').textContent=cad(s.total_cents); $('pending').textContent=s.unreviewed_count;
 $('total-label').textContent=($('include').checked?'ALL':'REGULAR')+' SPENDING · ACTUAL';
 $('categories').replaceChildren();
 for(const [category,amount] of Object.entries(s.categories).sort((a,b)=>b[1]-a[1])) {
   const line=el('div',null,{className:'category'}); line.append(el('span',category),el('b',cad(amount))); $('categories').append(line);
 }
 if(!Object.keys(s.categories).length)$('categories').append(el('p','No reviewed expenses in this period.'));
 const rows=await api('/api/transactions'); $('transactions').replaceChildren();
 for(const t of rows.filter(t=>(!month||t.date.startsWith(month))&&(!$('only-pending').checked||t.kind==='unreviewed'))) {
  const tr=el('tr',null); cell(tr,el('span',t.date+' / '+t.account)); cell(tr,el('span',t.description)); cell(tr,el('span',cad(t.amount_cents)));
  const type=el('select',null,{'ariaLabel':'Transaction type'});
  for(const k of ['unreviewed','expense','income','transfer','investment','contribution'])type.append(el('option',k,{value:k,selected:k===t.kind}));
  const category=el('input',null,{value:t.category,maxLength:100,ariaLabel:'Category'});
  const irregular=el('input',null,{type:'checkbox',checked:!!t.irregular,ariaLabel:'Irregular expense'});
  const group=el('input',null,{value:t.group_name,maxLength:100,placeholder:'e.g. Japan trip',ariaLabel:'Group'});
  const save=el('button','Save'); save.onclick=async()=>{save.disabled=true;try{await api('/api/update',{id:t.id,changes:{kind:type.value,category:category.value,irregular:irregular.checked,group_name:group.value}});await refresh();message('Transaction saved.');}catch(e){message(e.message,true);save.disabled=false;}};
  for(const control of [type,category,irregular,group,save])cell(tr,control); $('transactions').append(tr);
 }
}
$('import-form').onsubmit=async event=>{
 event.preventDefault(); const button=event.submitter; button.disabled=true; $('preview').hidden=true;
 try{
 const file=$('file').files[0]; if(!file||file.size>2000000)throw new Error('Choose a CSV/TSV file under 2 MB.');
 const mapping={date:$('date-col').value,description:$('desc-col').value,amount:$('amount-col').value,date_format:$('date-format').value,expense_positive:$('sign').value==='positive'};
 preview=await api('/api/preview',{source:await file.text(),account:$('account').value,mapping});
 $('preview-rows').replaceChildren();
 preview.rows.forEach((row,i)=>{const tr=el('tr',null); const check=el('input',null,{type:'checkbox',checked:!row.possible_duplicate,ariaLabel:'Import row '+(i+1)});check.dataset.index=i;cell(tr,check);for(const value of [row.date,row.description,cad(row.amount_cents),row.possible_duplicate?'Possible duplicate':'New'])cell(tr,el('span',value));$('preview-rows').append(tr);});
 $('preview').hidden=false; $('commit').disabled=preview.already_imported;
 message(preview.already_imported?'This file is already imported for this account.':`${preview.rows.length} rows previewed. Check dates and signs before importing.`,preview.already_imported);
 }catch(e){message(e.message,true);}finally{button.disabled=false;}
};
$('commit').onclick=async()=>{
 $('commit').disabled=true;
 try {const selected=[...$('preview-rows').querySelectorAll('input:checked')].map(e=>Number(e.dataset.index));const r=await api('/api/commit',{token:preview.token,selected});$('preview').hidden=true;await refresh();message(`${r.imported} transactions imported. Review their types and categories below.`);}catch(e){message(e.message,true);$('commit').disabled=false;}
};
for(const id of ['month','include','only-pending'])$(id).onchange=()=>refresh().catch(e=>message(e.message,true));
refresh().catch(e=>message(e.message,true));
