export function mountExpenditure({root,modal,ledger,api,load,escape,money,showDate,table,submit}) {
  const categories=['मरम्मत','बिजली','पानी','सफाई','सुरक्षा','कर / शुल्क','वेतन','अन्य'];
  const methods={Cash:'नकद',UPI:'यूपीआई','Bank Transfer':'बैंक ट्रांसफ़र',Cheque:'चेक',Other:'अन्य'};
  const state=mountExpenditure.filters;
  if (state.month===null) state.month=ledger.today.slice(0,7);
  const rows=ledger.expenditures||[];
  const summaryId=crypto.randomUUID();
  const currentMonth=ledger.today.slice(0,7);
  const rentTotal=ledger.payments.filter(p=>p.paid_on<=ledger.today).reduce((sum,p)=>sum+p.amount,0);
  const expenseMonth=rows.filter(r=>!r.voided_at&&r.spent_on.startsWith(currentMonth)).reduce((sum,r)=>sum+r.amount,0);
  let bazaarMonth=null, bazaarError='';
  const summaryMarkup=()=>'<section class="panel" data-exp-summary="'+summaryId+'"><h2>खर्च का सारांश</h2><div class="metrics">'+
    [['दुकान के किराये से अब तक प्राप्त कुल',money(rentTotal)],
     ['बाज़ार की इस महीने की वसूली',bazaarMonth===null?(bazaarError?'उपलब्ध नहीं':'लोड हो रहा है…'):money(bazaarMonth)],
     ['इस महीने का खर्च',money(expenseMonth)]].map(([label,value])=>'<div class="metric">'+label+'<strong>'+value+'</strong></div>').join('')+
    '</div>'+(bazaarError?'<p role="status">'+escape(bazaarError)+' <button data-retry-bazaar>फिर कोशिश करें</button></p>':'')+'</section>';
  const updateSummary=()=>{
    const panel=root.querySelector('[data-exp-summary="'+summaryId+'"]');
    if (!panel) return;
    panel.outerHTML=summaryMarkup();
    root.querySelector('[data-retry-bazaar]')?.addEventListener('click',()=>void loadBazaarMonth());
  };
  const loadBazaarMonth=async()=>{
    bazaarError='';
    updateSummary();
    try {
      const query=new URLSearchParams({from:currentMonth+'-01',to:ledger.today,day:ledger.today,summary:'1'});
      const summary=await api('bazaar-register?'+query);
      bazaarMonth=summary.month;
    } catch (error) { bazaarError=error.message; }
    updateSummary();
  };
  const monthLabel=m=>new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long',year:'numeric'}).format(new Date(m+'-01'));
  const filtered=()=>rows.filter(r=>(state.voided||!r.voided_at)&&(!state.month||r.spent_on.startsWith(state.month))&&(!state.category||r.category===state.category))
    .sort((a,b)=>b.spent_on.localeCompare(a.spent_on)||b.created_at.localeCompare(a.created_at));
  const showForm=(row,voiding=false)=>{
    const field=(label,name,type,value,extra='')=>'<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+escape(value)+'" '+extra+'></label>';
    modal.innerHTML='<h2>'+(voiding?'खर्च रद्द करें':row?'खर्च संपादित करें':'नया खर्च')+'</h2><form>'+
      (voiding?'<p>'+escape(row.category)+' · '+money(row.amount)+'</p>'+
        field('रद्द करने का कारण','reason','text','','required maxlength="500"')+
        field('प्रशासक पासवर्ड','password','password','','required autocomplete="current-password"'):
        field('खर्च की तारीख','spent_on','date',row?.spent_on||ledger.today,'required max="'+escape(ledger.today)+'"')+
        field('श्रेणी','category','text',row?.category||'','required maxlength="80" list="expense-categories"')+
        '<datalist id="expense-categories">'+categories.map(c=>'<option value="'+escape(c)+'"></option>').join('')+'</datalist>'+
        field('राशि (₹)','amount','number',row?row.amount/100:'','required min="0.01" max="100000000" step="0.01"')+
        '<label>विवरण<textarea name="description" required maxlength="500">'+escape(row?.description||'')+'</textarea></label>'+
        '<label>भुगतान माध्यम<select name="method" required>'+Object.entries(methods).map(([v,label])=>
          '<option value="'+escape(v)+'"'+(v===(row?.method||'Cash')?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
        field('रेफरेंस (वैकल्पिक)','reference','text',row?.reference||'','maxlength="120"'))+
      '<p class="error" role="alert"></p><div class="toolbar"><button type="button" data-cancel>रद्द करें</button><button type="submit" class="primary">'+(voiding?'खर्च रद्द करें':'सेव करें')+'</button></div></form>';
    modal.querySelector('[data-cancel]').onclick=()=>modal.close();
    modal.querySelector('form').onsubmit=e=>submit(e,async values=>{
      const amount=Math.round(Number(values.amount)*100);
      await api('expenditures',voiding?{action:'void',id:row.id,revision:row.revision,reason:values.reason,password:values.password}:
        {...values,action:'save',id:row?.id,revision:row?.revision,amount});
      modal.close();
      await load();
    });
    modal.showModal();
  };
  const draw=()=>{
    const visible=filtered(), total=visible.filter(r=>!r.voided_at).reduce((n,r)=>n+r.amount,0);
    const months=[...new Set([ledger.today.slice(0,7),...rows.map(r=>r.spent_on.slice(0,7))])].sort().reverse();
    const cats=[...new Set(rows.map(r=>r.category))].sort();
    root.innerHTML=summaryMarkup()+'<section class="panel"><div class="toolbar"><h2>खर्च रजिस्टर · Expenditure</h2><div><button class="primary" data-add-expense>नया खर्च जोड़ें</button> <button data-export-expense>CSV डाउनलोड</button></div></div>'+
      '<div class="receipt-filters"><label>महीना<select data-exp-month><option value="">सभी महीने</option>'+
      months.map(m=>'<option value="'+m+'"'+(m===state.month?' selected':'')+'>'+monthLabel(m)+'</option>').join('')+'</select></label>'+
      '<label>श्रेणी<select data-exp-category><option value="">सभी श्रेणियाँ</option>'+cats.map(c=>'<option value="'+escape(c)+'"'+(c===state.category?' selected':'')+'>'+escape(c)+'</option>').join('')+'</select></label>'+
      '<label><input type="checkbox" data-exp-void'+(state.voided?' checked':'')+'> रद्द रिकॉर्ड दिखाएँ</label></div>'+
      '<div class="metrics"><article><strong>कुल खर्च '+money(total)+'</strong></article></div>'+
      table(['तारीख','श्रेणी','विवरण','राशि','भुगतान माध्यम','रेफरेंस','स्थिति','कार्य'],visible.map(r=>[
        showDate(r.spent_on),escape(r.category),escape(r.description),money(r.amount),escape(methods[r.method]||r.method),
        escape(r.reference||'—'),r.voided_at?'रद्द · '+escape(r.void_reason):'दर्ज',
        r.voided_at?'—':'<button data-edit-expense="'+escape(r.id)+'">संपादित करें</button> <button data-void-expense="'+escape(r.id)+'">रद्द करें</button>'
      ]))+'</section>';
    root.querySelector('[data-retry-bazaar]')?.addEventListener('click',()=>void loadBazaarMonth());
    root.querySelector('[data-exp-month]').onchange=e=>{state.month=e.target.value;draw();};
    root.querySelector('[data-exp-category]').onchange=e=>{state.category=e.target.value;draw();};
    root.querySelector('[data-exp-void]').onchange=e=>{state.voided=e.target.checked;draw();};
    root.querySelector('[data-add-expense]').onclick=()=>showForm(null);
    root.querySelectorAll('[data-edit-expense]').forEach(b=>b.onclick=()=>showForm(rows.find(r=>r.id===b.dataset.editExpense)));
    root.querySelectorAll('[data-void-expense]').forEach(b=>b.onclick=()=>showForm(rows.find(r=>r.id===b.dataset.voidExpense),true));
    root.querySelector('[data-export-expense]').onclick=()=>{
      const cell=v=>{let s=String(v??'');if(/^[=+@\-\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
      const csv=[['Date','Category','Description','Amount INR','Method','Reference','Status','Void reason'],
        ...visible.map(r=>[r.spent_on,r.category,r.description,(r.amount/100).toFixed(2),r.method,r.reference,r.voided_at?'Void':'Recorded',r.void_reason])]
        .map(r=>r.map(cell).join(',')).join('\r\n');
      const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download='expenditure.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
  };
  if (state.category&&!rows.some(r=>r.category===state.category)) state.category='';
  draw();
  void loadBazaarMonth();
}
mountExpenditure.filters={month:null,category:'',voided:false};
