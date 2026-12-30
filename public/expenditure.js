export function mountExpenditure({root,modal,ledger,api,load,escape,money,showDate,table,submit}) {
  const categories=['मरम्मत','बिजली','पानी','सफाई','सुरक्षा','कर / शुल्क','वेतन','अन्य'];
  const methods={Cash:'नकद',UPI:'यूपीआई','Bank Transfer':'बैंक ट्रांसफ़र',Cheque:'चेक',Other:'अन्य'};
  const state=mountExpenditure.filters;
  if (state.month===null) state.month=ledger.today.slice(0,7);
  const rows=ledger.expenditures||[];
  const summaryId=crypto.randomUUID();
  const currentMonth=ledger.today.slice(0,7);
  const sum=items=>items.reduce((n,r)=>n+r.amount,0);
  const rentReceived=ledger.payments.filter(p=>p.paid_on<=ledger.today);
  const rentTotal=sum(rentReceived);
  const rentMonth=sum(rentReceived.filter(p=>p.paid_on.startsWith(currentMonth)));
  const active=rows.filter(r=>!r.voided_at && r.spent_on<=ledger.today);
  const transfers=active.filter(r=>r.entry_type==='home_transfer');
  const expenseMonth=sum(active.filter(r=>r.entry_type!=='home_transfer' && r.spent_on.startsWith(currentMonth)));
  const transferMonth=sum(transfers.filter(r=>r.spent_on.startsWith(currentMonth)));
  const shopAmount=()=>state.shopPeriod==='total'?rentTotal:rentMonth;
  let bazaarMonth=null, bazaarLifetime=null, bazaarExpense=null, bazaarError='';
  const pending=()=>bazaarError?'उपलब्ध नहीं':'लोड हो रहा है…';
  const metric=(label,value)=>'<div class="metric">'+label+'<strong>'+value+'</strong></div>';
  const summaryMarkup=()=>'<section class="panel" data-exp-summary="'+summaryId+'"><h2>खर्च का सारांश</h2><div class="metrics expenditure-summary">'+
    '<div class="metric">दुकान का किराया<select data-rent-period aria-label="दुकान किराये की अवधि">'+
      '<option value="month"'+(state.shopPeriod!=='total'?' selected':'')+'>इस महीने</option>'+
      '<option value="total"'+(state.shopPeriod==='total'?' selected':'')+'>अब तक कुल</option></select><strong>'+money(shopAmount())+'</strong></div>'+
    metric('बाज़ार की इस महीने की वसूली',bazaarMonth===null?pending():money(bazaarMonth))+
    metric('दुकान + बाज़ार का जोड़',bazaarMonth===null?pending():money(shopAmount()+bazaarMonth))+
    metric('इस महीने का खर्च',bazaarExpense===null?pending():money(expenseMonth+bazaarExpense))+
    '<div class="metric expenditure-balance">कैश इन हैंड<strong>'+(bazaarLifetime===null?pending():money(rentTotal+bazaarLifetime-sum(active)))+
      '</strong><small>अब तक, सभी भुगतान माध्यम</small><div>ट्रांसफर टू होम · इस महीने <b>'+money(transferMonth)+'</b></div></div>'+
    '</div>'+(bazaarError?'<p role="status">'+escape(bazaarError)+' <button data-retry-bazaar>फिर कोशिश करें</button></p>':'')+'</section>';
  const bindSummary=()=>{
    const period=root.querySelector('[data-rent-period]');
    if(period) period.onchange=()=>{state.shopPeriod=period.value;updateSummary();};
    root.querySelector('[data-retry-bazaar]')?.addEventListener('click',()=>void loadBazaarMonth());
  };
  const updateSummary=()=>{
    const panel=root.querySelector('[data-exp-summary="'+summaryId+'"]');
    if (!panel) return;
    panel.outerHTML=summaryMarkup();
    bindSummary();
  };
  const loadBazaarMonth=async()=>{
    bazaarError='';
    updateSummary();
    try {
      const query=new URLSearchParams({from:currentMonth+'-01',to:ledger.today,day:ledger.today,summary:'1',lifetime:'1'});
      const summary=await api('bazaar-register?'+query);
      bazaarMonth=summary.collectedMonth;
      bazaarExpense=summary.expenseMonth;
      bazaarLifetime=summary.lifetime;
    } catch (error) { bazaarError=error.message; }
    updateSummary();
  };
  const monthLabel=m=>new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long',year:'numeric'}).format(new Date(m+'-01'));
  const filtered=()=>rows.filter(r=>(state.voided||!r.voided_at)&&(!state.month||r.spent_on.startsWith(state.month))&&(!state.category||r.category===state.category))
    .sort((a,b)=>b.spent_on.localeCompare(a.spent_on)||b.created_at.localeCompare(a.created_at));
  const showForm=(row,voiding=false,home=false)=>{
    const transfer=home || row?.entry_type==='home_transfer';
    const field=(label,name,type,value,extra='')=>'<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+escape(value)+'" '+extra+'></label>';
    modal.innerHTML='<h2>'+(voiding?'खर्च रद्द करें':row?(transfer?'ट्रांसफर संपादित करें':'खर्च संपादित करें'):(transfer?'ट्रांसफर टू होम':'नया खर्च'))+'</h2><form>'+
      (voiding?'<p>'+escape(row.category)+' · '+money(row.amount)+'</p>'+
        field('रद्द करने का कारण','reason','text','','required maxlength="500"')+
        field('प्रशासक पासवर्ड','password','password','','required autocomplete="current-password"'):
        field('खर्च की तारीख','spent_on','date',row?.spent_on||ledger.today,'required max="'+escape(ledger.today)+'"')+
        (transfer?'':field('श्रेणी','category','text',row?.category||'','required maxlength="80" list="expense-categories"')+
        '<datalist id="expense-categories">'+categories.map(c=>'<option value="'+escape(c)+'"></option>').join('')+'</datalist>')+
        field('राशि (₹)','amount','number',row?row.amount/100:'','required min="0.01" max="100000000" step="0.01"')+
        '<label>विवरण<textarea name="description" required maxlength="500">'+escape(row?.description||'')+'</textarea></label>'+
        '<label>भुगतान माध्यम<select name="method" required>'+Object.entries(methods).filter(([v])=>!transfer||['Cash','Bank Transfer','UPI'].includes(v)).map(([v,label])=>
          '<option value="'+escape(v)+'"'+(v===(row?.method||'Cash')?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
        (transfer?'':field('रेफरेंस (वैकल्पिक)','reference','text',row?.reference||'','maxlength="120"')))+
      '<p class="error" role="alert"></p><div class="toolbar"><button type="button" data-cancel>रद्द करें</button><button type="submit" class="primary">'+(voiding?'खर्च रद्द करें':transfer?'ट्रांसफर करके सेव करें':'सेव करें')+'</button></div></form>';
    modal.querySelector('[data-cancel]').onclick=()=>modal.close();
    modal.querySelector('form').onsubmit=e=>submit(e,async values=>{
      const amount=Math.round(Number(values.amount)*100);
      await api('expenditures',voiding?{action:'void',id:row.id,revision:row.revision,reason:values.reason,password:values.password}:
        {...values,action:'save',entry_type:transfer?'home_transfer':'expense',id:row?.id,revision:row?.revision,amount});
      modal.close();
      await load();
    });
    modal.showModal();
  };
  const draw=()=>{
    const visible=filtered(), total=visible.filter(r=>!r.voided_at).reduce((n,r)=>n+r.amount,0);
    const months=[...new Set([ledger.today.slice(0,7),...rows.map(r=>r.spent_on.slice(0,7))])].sort().reverse();
    const cats=[...new Set(rows.map(r=>r.category))].sort();
    root.innerHTML=summaryMarkup()+'<section class="panel"><div class="toolbar"><h2>खर्च रजिस्टर · Expenditure</h2><div><button class="primary" data-add-expense>नया खर्च जोड़ें</button> <button class="expense-home-button" data-add-home>ट्रांसफर टू होम</button> <button data-export-expense>CSV डाउनलोड</button></div></div>'+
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
    bindSummary();
    root.querySelector('[data-exp-month]').onchange=e=>{state.month=e.target.value;draw();};
    root.querySelector('[data-exp-category]').onchange=e=>{state.category=e.target.value;draw();};
    root.querySelector('[data-exp-void]').onchange=e=>{state.voided=e.target.checked;draw();};
    root.querySelector('[data-add-expense]').onclick=()=>showForm(null);
    root.querySelector('[data-add-home]').onclick=()=>showForm(null,false,true);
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
