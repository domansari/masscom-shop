export function mountExpenditure({root,modal,ledger,api,load,escape,money,showDate,table,submit}) {
  const categories=["घरेलू खर्च","वेतन","मरम्मत और मजदूरी","एलपीजी गैस","क्रेडिट कार्ड","स्कूल फीस","फोन और मोबाइल","बिजली बिल, कर और शुल्क","किराया और भाड़ा","दवा","कार खर्च","व्यक्तिगत खर्च डॉम","व्यक्तिगत खर्च अकबर","चैरिटी और मदरसा","अन्य खर्च"];
  const methods={Cash:'नकद',UPI:'यूपीआई','Bank Transfer':'बैंक ट्रांसफ़र',Cheque:'चेक',Other:'अन्य'};
  const state=mountExpenditure.filters;
  if (state.month===null) state.month=ledger.today.slice(0,7);
  const rows=ledger.expenditures||[];
  const summaryId=crypto.randomUUID();
  const today=ledger.today;
  const currentYear=Number(today.slice(0,4));
  state.summaryYear??=String(currentYear>=2026 && currentYear<=2030?currentYear:2026);
  state.summaryMonth??='all';
  const sum=items=>items.reduce((n,r)=>n+r.amount,0);
  const metric=(label,value,detail='')=>'<div class="metric">'+label+'<strong>'+value+'</strong>'+detail+'</div>';
  const months=Array.from({length:12},(_,i)=>String(i+1).padStart(2,'0'));
  const monthName=new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long'});
  let periodData=null, summaryError='', summaryRequest=0;
  const calculate=()=>{
    if(!periodData) return null;
    const {from,yearStart,cutoff}=periodData;
    const inPeriod=date=>date>=from && date<=cutoff;
    const inYear=date=>date>=yearStart && date<=cutoff;
    const payments=ledger.payments.filter(p=>p.paid_on<=cutoff);
    const outflows=rows.filter(r=>!r.voided_at && r.spent_on<=cutoff);
    const expenses=outflows.filter(r=>r.entry_type!=='home_transfer');
    const transfers=outflows.filter(r=>r.entry_type==='home_transfer');
    const rent=sum(payments.filter(p=>inPeriod(p.paid_on)));
    const expense=sum(expenses.filter(r=>inPeriod(r.spent_on)))+periodData.expense;
    const yearExpense=sum(expenses.filter(r=>inYear(r.spent_on)))+periodData.yearExpense;
    return {rent,expense,yearExpense,bazaar:periodData.collected,
      balance:sum(payments)+periodData.netToDate-sum(outflows),
      transfer:sum(transfers.filter(r=>inPeriod(r.spent_on))),
      yearTransfer:sum(transfers.filter(r=>inYear(r.spent_on)))};
  };
  const summaryMarkup=()=>{
    const values=calculate(), pending=summaryError?'उपलब्ध नहीं':'लोड हो रहा है…';
    const amount=key=>values?money(values[key]):pending;
    const detail=values && state.summaryMonth!=='all'
      ? '<small>साल की शुरुआत से अब तक '+money(values.yearExpense)+'</small>':'';
    return '<section class="panel" data-exp-summary="'+summaryId+'"><div class="toolbar expenditure-period-header"><h2>खर्च का सारांश</h2>'+
      '<div class="expenditure-period-controls"><label>साल<select data-summary-year>'+[2026,2027,2028,2029,2030].map(y=>
        '<option value="'+y+'"'+(String(y)===state.summaryYear?' selected':'')+'>'+y+'</option>').join('')+'</select></label>'+
      '<label>महीना<select data-summary-month><option value="all"'+(state.summaryMonth==='all'?' selected':'')+'>सभी महीने</option>'+
      months.map(m=>'<option value="'+m+'"'+(state.summaryMonth===m?' selected':'')+'>'+monthName.format(new Date('2026-'+m+'-01T00:00:00Z'))+'</option>').join('')+
      '</select></label></div></div><div class="metrics expenditure-summary">'+
      metric('दुकान का किराया',amount('rent'))+metric('बाज़ार की वसूली',amount('bazaar'))+
      metric('दुकान + बाज़ार का जोड़',values?money(values.rent+values.bazaar):pending)+
      metric('चुनी अवधि का खर्च',amount('expense'),detail)+
      '<div class="metric expenditure-balance">कैश इन हैंड<strong>'+amount('balance')+'</strong>'+
      (values?'<small>'+showDate(periodData.cutoff)+' तक · सभी माध्यम</small>':'')+
      '<div>ट्रांसफर टू होम · चुनी अवधि <b>'+amount('transfer')+'</b>'+
      (values && state.summaryMonth!=='all'?'<small>साल की शुरुआत से '+money(values.yearTransfer)+'</small>':'')+'</div></div>'+
      '</div>'+(summaryError?'<p role="status">'+escape(summaryError)+' <button data-retry-bazaar>फिर कोशिश करें</button></p>':'')+'</section>';
  };
  const renderComparison=()=>{
    const host=document.getElementById('expense-hero-comparison');
    if(!host) return;
    const values=calculate();
    if(!values) {
      host.innerHTML='<small>'+(summaryError?'आंकड़े उपलब्ध नहीं':'आंकड़े लोड हो रहे हैं…')+'</small>';
      return;
    }
    const items=[
      ['कुल आमदनी',values.rent+values.bazaar,'#38bdf8'],
      ['कुल खर्च',values.expense,'#fb7185'],
      ['ट्रांसफर टू होम',values.transfer,'#fbbf24']
    ];
    const total=items.reduce((sum,[,value])=>sum+Math.max(0,value),0);
    let offset=0;
    const slices=items.map(([,value,color])=>{
      const length=total?Math.max(0,value)/total*100:0, start=offset;
      offset+=length;
      return length?'<circle cx="20" cy="20" r="10" pathLength="100" fill="none" stroke="'+color+'" stroke-width="20" stroke-dasharray="'+length+' '+(100-length)+'" stroke-dashoffset="'+(-start)+'" transform="rotate(-90 20 20)"/>':'';
    }).join('');
    host.innerHTML='<svg class="expense-hero-pie" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="#475569"/>'+slices+'</svg>'+
      '<div class="expense-hero-legend">'+items.map(([label,value,color])=>
        '<div><svg viewBox="0 0 8 8" aria-hidden="true"><circle cx="4" cy="4" r="4" fill="'+color+'"/></svg><span>'+label+' <b>'+money(value)+'</b></span></div>').join('')+'</div>';
  };
  const bindSummary=()=>{
    renderComparison();
    const year=root.querySelector('[data-summary-year]'), month=root.querySelector('[data-summary-month]');
    if(year) year.onchange=()=>{state.summaryYear=year.value;void loadSummary();};
    if(month) month.onchange=()=>{state.summaryMonth=month.value;void loadSummary();};
    root.querySelector('[data-retry-bazaar]')?.addEventListener('click',()=>void loadSummary());
  };
  const updateSummary=()=>{
    const panel=root.querySelector('[data-exp-summary="'+summaryId+'"]');
    if (!panel) return;
    panel.outerHTML=summaryMarkup();
    bindSummary();
  };
  const loadSummary=async()=>{
    const request=++summaryRequest;
    periodData=null;summaryError='';updateSummary();
    try {
      const query=new URLSearchParams({period_summary:'1',year:state.summaryYear,month:state.summaryMonth});
      const result=await api('bazaar-register?'+query);
      if(request!==summaryRequest) return;
      periodData=result;
    } catch(error) {
      if(request!==summaryRequest) return;
      summaryError=error.message;
    }
    updateSummary();
  };
  const monthLabel=m=>new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long',year:'numeric'}).format(new Date(m+'-01'));
  const filtered=()=>rows.filter(r=>(state.voided||!r.voided_at)&&(!state.month||r.spent_on.startsWith(state.month))&&(!state.category||r.category===state.category))
    .sort((a,b)=>b.spent_on.localeCompare(a.spent_on)||b.created_at.localeCompare(a.created_at));
  const orderedCategories=[...new Set([...categories,...rows.filter(r=>r.entry_type!=='home_transfer').map(r=>r.category)])];
  const customCategory='__custom_expense_category__';
  const showForm=(row,voiding=false,home=false)=>{
    const transfer=home || row?.entry_type==='home_transfer';
    const field=(label,name,type,value,extra='')=>'<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+escape(value)+'" '+extra+'></label>';
    modal.innerHTML='<h2>'+(voiding?'खर्च रद्द करें':row?(transfer?'ट्रांसफर संपादित करें':'खर्च संपादित करें'):(transfer?'ट्रांसफर टू होम':'नया खर्च'))+'</h2><form>'+
      (voiding?'<p>'+escape(row.category)+' · '+money(row.amount)+'</p>'+
        field('रद्द करने का कारण','reason','text','','required maxlength="500"')+
        field('प्रशासक पासवर्ड','password','password','','required autocomplete="current-password"'):
        field('खर्च की तारीख','spent_on','date',row?.spent_on||ledger.today,'required max="'+escape(ledger.today)+'"')+
        (transfer?'':'<label>श्रेणी<select name="category" required data-category-select><option value="">श्रेणी चुनें</option>'+
        orderedCategories.map(c=>'<option value="'+escape(c)+'"'+(row?.category===c?' selected':'')+'>'+escape(c)+'</option>').join('')+
        '<option value="'+customCategory+'">नई श्रेणी लिखें</option></select></label>'+
        '<label data-custom-category style="display:none">नई श्रेणी<input name="custom_category" maxlength="80" disabled></label>')+
        field('राशि (₹)','amount','number',row?row.amount/100:'','required min="0.01" max="100000000" step="0.01"')+
        '<label>विवरण<textarea name="description" required maxlength="500">'+escape(row?.description||'')+'</textarea></label>'+
        '<label>भुगतान माध्यम<select name="method" required>'+Object.entries(methods).filter(([v])=>!transfer||['Cash','Bank Transfer','UPI'].includes(v)).map(([v,label])=>
          '<option value="'+escape(v)+'"'+(v===(row?.method||'Cash')?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
        (transfer?'':field('रेफरेंस (वैकल्पिक)','reference','text',row?.reference||'','maxlength="120"')))+
      '<p class="error" role="alert"></p><div class="toolbar"><button type="button" data-cancel>रद्द करें</button><button type="submit" class="primary">'+(voiding?'खर्च रद्द करें':transfer?'ट्रांसफर करके सेव करें':'सेव करें')+'</button></div></form>';
    modal.querySelector('[data-cancel]').onclick=()=>modal.close();
    const categorySelect=modal.querySelector('[data-category-select]');
    if(categorySelect) categorySelect.onchange=()=>{
      const label=modal.querySelector('[data-custom-category]'), input=label.querySelector('input');
      const custom=categorySelect.value===customCategory;
      label.style.display=custom?'':'none';input.disabled=!custom;input.required=custom;
      if(custom) input.focus();
    };
    modal.querySelector('form').onsubmit=e=>submit(e,async values=>{
      if(values.category===customCategory) values.category=values.custom_category.trim();
      delete values.custom_category;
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
    const cats=[...new Set([...orderedCategories,...rows.map(r=>r.category)])];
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
  void loadSummary();
}
mountExpenditure.filters={month:null,category:'',voided:false};
