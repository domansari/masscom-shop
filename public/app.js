import {mountRecovery} from './wa-recovery.js?v=2';
import {readTenantWorkbook} from './tenant-import.js?v=father1';
const formatMobile = value => (value || '').replace(/^([0-9]{5})([0-9]{5})$/,'$1-$2');
const formatTenantId = value => (value || '').replace(/^([0-9]{4})([0-9]{4})([0-9]{4})$/,'$1-$2-$3');
const root = document.querySelector('#app');
const modal = document.querySelector('#modal');
const logout = document.querySelector('#logout');
const loginBrand = document.querySelector('#login-brand');
const managementNav = document.querySelector('#management-nav');
const rentNav = document.querySelector('#rent-nav');
const marketNav = document.querySelector('#market-nav');
const rentNavigation = document.querySelector('#rent-navigation');
const rentShell = document.querySelector('#rent-shell');
const rentDashboardHeading = document.querySelector('#rent-dashboard-heading');
const rentMainNav = document.querySelector('#rent-main-nav');
const bazaarMainNav = document.querySelector('#bazaar-main-nav');
const shopSubnav = document.querySelector('#shop-subnav');
const tenantSubnav = document.querySelector('#tenant-subnav');
rentNavigation.addEventListener('click',event=>{
  if (event.target.closest('a') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) window.scrollTo(0,0);
});
const topButton = document.createElement('button');
topButton.id = 'back-to-top';
topButton.type = 'button';
topButton.setAttribute('aria-label','ऊपर जाएँ');
topButton.title = 'ऊपर जाएँ';
topButton.textContent = '↑';
document.body.append(topButton);
const updateTopButton = () => {
  const isLongPage = document.documentElement.scrollHeight > window.innerHeight + 240;
  topButton.classList.toggle('is-visible', isLongPage && window.scrollY > 240);
};
window.addEventListener('scroll',updateTopButton,{passive:true});
window.addEventListener('resize',updateTopButton);
topButton.addEventListener('click',()=>{
  window.scrollTo({
    top:0,
    behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'
  });
});
new MutationObserver(updateTopButton).observe(root,{childList:true,subtree:true});
const methods = {Cash:'नकद',UPI:'यूपीआई','Bank Transfer':'बैंक ट्रांसफ़र',Cheque:'चेक'};
const shortDate = new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
const monthDate = new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long',year:'numeric'});
const showDate = value => shortDate.format(new Date(value));
const showMonth = value => monthDate.format(new Date(value+'-01'));
function startMonthOptions(today) {
  const [year, month] = today.split('-').map(Number);
  return Array.from({length:60}, (_, offset)=>{
    const date = new Date(Date.UTC(year,month-1+offset,1));
    const value = date.toISOString().slice(0,7);
    return '<option value="'+value+'">'+showMonth(value)+'</option>';
  }).join('');
}
const money = amount => (amount/100).toLocaleString('hi-IN',{style:'currency',currency:'INR'});
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const table = (headers,rows) => rows.length ? '<div class="table"><table><thead><tr>'+
  headers.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+
  rows.map(cells=>'<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>' :
  '<p>अभी कोई रिकॉर्ड नहीं है।</p>';
let ledger, month, clock;
let authNotice = '';
let tenantDueMonth = '';
let tenantDueRows = [];
let latestReminderReport = null;
let receiptDateFrom = '';
let receiptDateTo = '';
let receiptMonthFilter = '';
let receiptSortDirection = 'desc';
let marketFilter = '';
let tenantListMarket = '';
const rentShopFilter = {market:'',shopId:''};
const tenancyShopFilter = {market:'',shopId:''};
const depositShopFilter = {market:'',shopId:''};
const depositReturnPasswords = new Map();
const heldDeposit = l => l.deposit_returned_on ? 0 : l.deposit;
const depositStatus = l => l.deposit_returned_on
  ? money(l.deposit)+' वापस · '+showDate(l.deposit_returned_on) : l.deposit>0 ? 'जमा' : 'जमा नहीं';
const vacateShopAction = l => l.deposit>0 && !l.deposit_returned_on
  ? action('return-deposit',l.id,'वापसी और दुकान खाली करें','pay')
  : action('end',l.id,'दुकान खाली करें');
const depositReceiptActions=l=>action('deposit-receipt',l.id,l.deposit_method?'रसीद सुधारें':l.deposit>0?'रसीद नंबर जोड़ें':'सुरक्षा राशि जमा करें','edit')+(l.deposit_method&&l.deposit>0?' '+action('print-deposit',l.id,'रसीद देखें','details'):'');
const activeMarkets = () => ledger.markets.filter(m=>!m.is_archived);
const activeShops = () => ledger.shops.filter(s=>!s.is_archived);
const shop = id => ledger.shops.find(s=>s.id===id);
const marketOf = s => ledger.markets.find(m=>m.id===s.market_id);
const shopNumber = s => marketOf(s) ? s.code.slice(marketOf(s).prefix.length+1) : s.code;
const shopLabel = s => marketOf(s) ? marketOf(s).name+' · '+shopNumber(s) : s.code;
const shopNumberOrder = new Intl.Collator('hi-IN',{numeric:true,sensitivity:'base'});
const compareShops = (a,b) => shopNumberOrder.compare(shopNumber(a),shopNumber(b)) ||
  shopNumberOrder.compare(shopLabel(a),shopLabel(b));
const compareLeaseShops = (a,b) => compareShops(shop(a.shop_id),shop(b.shop_id));
const matchesMarket = (s,market) => !market || (s?.market_id || 'unassigned')===market;
const inMarket = s => matchesMarket(s,marketFilter);
const marketOptions = (selected, filter=false) =>
  '<option value="">'+(filter?'सभी मार्केट':'मार्केट नहीं चुना')+'</option>'+
  (filter && activeShops().some(s=>!s.market_id)?'<option value="unassigned"'+(selected==='unassigned'?' selected':'')+'>बिना मार्केट</option>':'')+
  activeMarkets().map(m=>'<option value="'+escape(m.id)+'"'+(m.id===selected?' selected':'')+'>'+escape(m.name)+'</option>').join('');
const marketPicker = () => '<label>मार्केट<select id="market-filter">'+marketOptions(marketFilter,true)+'</select></label>';
function shopFilterLeases(leases,filter) {
  return leases.filter(l=>matchesMarket(shop(l.shop_id),filter.market));
}
function shopFilterControls(prefix,filter,leases,marketLabel='मार्केट') {
  const shops=[...new Set(leases.map(l=>l.shop_id))].map(shop).sort(compareShops);
  return '<label>'+marketLabel+'<select id="'+prefix+'-market">'+marketOptions(filter.market,true)+'</select></label>'+
    '<label>दुकान नंबर चुनें<select id="'+prefix+'-shop"><option value="">सभी दुकानें</option>'+
    shops.map(s=>'<option value="'+escape(s.id)+'"'+(s.id===filter.shopId?' selected':'')+'>'+
      escape(filter.market?shopNumber(s):shopLabel(s))+'</option>').join('')+'</select></label>';
}
const tenantFor = l => ledger.tenants.find(t=>t.id===l.tenant_id);
const lease = id => ledger.leases.find(l=>l.id===id);
const includesMonth = (l,m) => l.start_month <= m && (!l.end_month || l.end_month >= m);
const action = (name,id,label,variant='') => '<button type="button" class="action-'+variant+'" data-action="'+name+'" data-id="'+escape(id)+'">'+label+'</button>';
const dateFormat = new Intl.DateTimeFormat('hi-IN',{timeZone:'Asia/Kolkata',dateStyle:'full'});
const clockFormat = new Intl.DateTimeFormat('hi-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',numberingSystem:'latn'});

const internetMessage='इंटरनेट कनेक्शन नहीं है। कृपया इंटरनेट से जुड़ें।';
const connectionStatus=document.querySelector('#connection-status');
const legacyMobileCache='shop-mobile-private-v1';
const legacyLogoutKey=legacyMobileCache+'-logout';

function updateConnectionStatus() {
  connectionStatus.hidden=navigator.onLine;
}

async function clearLegacyMobileCache() {
  try { localStorage.removeItem(legacyMobileCache); } catch {}
  if ('caches' in window) await caches.delete(legacyMobileCache);
}

function hasLegacyLogout() {
  try { return localStorage.getItem(legacyLogoutKey)==='1'; }
  catch { return false; }
}

async function api(route,data) {
  if (!navigator.onLine) throw new Error(internetMessage);
  let response;
  try {
    response=await fetch('/api/'+route, data===undefined ? {cache:'no-store'} : {
      cache:'no-store',method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)
    });
  } catch {
    throw new Error(navigator.onLine ? 'Shop सर्वर से संपर्क नहीं हो सका। इंटरनेट जाँचकर फिर कोशिश करें।' : internetMessage);
  }
  const raw = await response.text();
  let result = {};
  if (raw) {
    try { result = JSON.parse(raw); }
    catch {
      const serverMessage = response.status === 502
        ? 'Cloudflare Function से HTTP 502 मिला। कुछ क्षण बाद फिर कोशिश करें।'
        : 'सर्वर ने अमान्य response दिया (HTTP '+response.status+').';
      throw Object.assign(new Error(serverMessage),{status:response.status});
    }
  }
  if (!response.ok) throw Object.assign(new Error(result.error || 'सर्वर से संपर्क नहीं हो सका। कृपया फिर कोशिश करें।'),{status:response.status});
  return result;
}
async function load() {
  try {
    if (hasLegacyLogout()) {
      try {await api('logout',{});}
      catch(error) {if(error.status!==401)throw error;}
      localStorage.removeItem(legacyLogoutKey);
    }
    ledger = await api('ledger');
    month ??= ledger.today.slice(0,7);
    render();
  } catch (error) {
    ledger = null;
    render(error.status === 401 || !navigator.onLine ? '' : error.message);
  }
}
function rentRows(selected) {
  const totals = new Map();
  for (const p of ledger.payments) if (p.month === selected) totals.set(p.lease_id,(totals.get(p.lease_id)||0)+p.amount);
  return ledger.leases.filter(l=>includesMonth(l,selected)).map(l=>{
    const paid = totals.get(l.id)||0;
    return {l,paid,balance:l.rent-paid};
  }).sort((a,b)=>compareLeaseShops(a.l,b.l));
}
function openingRows() {
  const totals = new Map();
  for (const p of ledger.payments) if (p.month==='opening') totals.set(p.lease_id,(totals.get(p.lease_id)||0)+p.amount);
  return ledger.leases.filter(l=>l.opening>0).map(l=>{
    const paid = totals.get(l.id)||0;
    return {l,paid,balance:l.opening-paid};
  }).sort((a,b)=>compareLeaseShops(a.l,b.l));
}
function tenantOutstandingData(asOf) {
  const paidByPeriod = new Map();
  for (const p of ledger.payments) {
    const key = p.lease_id+'|'+p.month;
    paidByPeriod.set(key,(paidByPeriod.get(key)||0)+p.amount);
  }
  const openingDue = new Map(openingRows().map(({l,balance})=>[l.id,Math.max(0,balance)]));
  const groups = new Map();
  for (const l of ledger.leases) {
    if (l.start_month>asOf) continue;
    const last = l.end_month && l.end_month<asOf ? l.end_month : asOf;
    let total = openingDue.get(l.id)||0;
    const date = new Date(l.start_month+'-01T00:00:00Z');
    for (let period=l.start_month;period<=last;period=date.toISOString().slice(0,7)) {
      total += Math.max(0,l.rent-(paidByPeriod.get(l.id+'|'+period)||0));
      date.setUTCMonth(date.getUTCMonth()+1);
    }
    if (total<=0) continue;
    const tenant = tenantFor(l);
    const leasedShop = shop(l.shop_id);
    const groupKey = l.tenant_id ? 'tenant/'+l.tenant_id : 'lease/'+l.id;
    if (!groups.has(groupKey)) groups.set(groupKey,{
      id:l.tenant_id,leaseId:l.id,name:tenant?.name||l.tenant||'—',phone:tenant?.phone||l.phone||'',
      shops:[],total:0
    });
    const group = groups.get(groupKey);
    group.shops.push({
      leasedShop,market:marketOf(leasedShop)?.name||'बिना मार्केट',
      shop:leasedShop?shopNumber(leasedShop):'—',
      amount:total
    });
    group.total += total;
  }
  for (const group of groups.values()) group.shops.sort((a,b)=>compareShops(a.leasedShop,b.leasedShop));
  return [...groups.values()].sort((a,b)=>compareShops(a.shops[0].leasedShop,b.shops[0].leasedShop));
}
function receiptRows() {
  const groups = new Map();
  for (const p of ledger.payments) {
    const key = p.receipt_group || p.id;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(p);
  }
  return [...groups.entries()].map(([key,items])=>({
    ...items.find(p=>p.id===key),items,amount:items.reduce((sum,p)=>sum+p.amount,0)
  }));
}
function payablePeriods(l,payments=ledger.payments,lastPaidMonth='') {
  const current = ledger.today.slice(0,7);
  const available = new Map();
  if (l.opening) available.set('opening',l.opening);
  const date = new Date(l.start_month+'-01T00:00:00Z');
  const limit = new Date(Math.max(date.getTime(),Date.parse(current+'-01')));
  limit.setUTCMonth(limit.getUTCMonth()+12);
  const horizon = limit.toISOString().slice(0,7);
  const last = [lastPaidMonth>horizon?lastPaidMonth:horizon,l.end_month || '9999-12'].sort()[0];
  for (let period=l.start_month;period<=last;period=date.toISOString().slice(0,7)) {
    available.set(period,l.rent);
    date.setUTCMonth(date.getUTCMonth()+1);
  }
  for (const p of payments) {
    if (p.lease_id===l.id && available.has(p.month)) available.set(p.month,available.get(p.month)-p.amount);
  }
  return [...available].filter(([,balance])=>balance>0);
}
const paymentPeriod = p => p.month==='opening' ? 'शुरुआती बकाया' : showMonth(p.month);
function tenancyPayments(receipts) {
  if (!receipts.length) return 'कोई भुगतान दर्ज नहीं है';
  const rows = receipts.flatMap(receipt=>receipt.items.map(item=>{
    const paidMonth = item.paid_on.slice(0,7);
    const kind = item.month==='opening' || item.month<paidMonth ? 'बकाया जमा' :
      item.month>paidMonth ? 'एडवांस जमा' : 'चालू किराया';
    return [showDate(item.paid_on),kind,paymentPeriod(item),money(item.amount),
      escape(methods[receipt.method]),escape(receipt.receipt_number || '—'),
      action('print',receipt.id,'रसीद देखें / प्रिंट करें')];
  }));
  const total = receipts.reduce((sum,p)=>sum+p.amount,0);
  return '<details><summary>जमा भुगतान देखें · '+money(total)+'</summary>'+
    table(['जमा तारीख','भुगतान का प्रकार','किराये का महीना','जमा राशि','तरीका','रसीद नंबर',''],rows)+'</details>';
}
const passwordField = '<label>एडमिन पासवर्ड<input name="password" type="password" minlength="8" maxlength="20" autocomplete="current-password" required></label>';
function overdue() {
  const current = ledger.today.slice(0,7);
  let amount = 0;
  for (const l of ledger.leases) {
    const until = l.end_month && l.end_month < current ? l.end_month : current;
    const serial = m => Number(m.slice(0,4))*12+Number(m.slice(5));
    const count = Math.max(0,serial(until)-serial(l.start_month)+(until < current ? 1 : 0));
    amount += count*l.rent;
  }
  return amount+openingRows().reduce((sum,row)=>sum+row.balance,0)-ledger.payments.filter(p=>p.month<current).reduce((sum,p)=>sum+p.amount,0);
}
function chartPanel(title, rows, format, bar=false) {
  const total = rows.reduce((sum,[,value])=>sum+value,0);
  const max = Math.max(1,...rows.map(([,value])=>value));
  let offset=0;
  const segments = rows.map(([,value,color])=>{
    const length=total?value/total*100:0;
    const position=offset;
    offset+=length;
    return '<circle cx="60" cy="60" r="44" pathLength="100" fill="none" stroke="'+color+'" stroke-width="30" stroke-dasharray="'+length+' '+(100-length)+'" stroke-dashoffset="'+(-position)+'" transform="rotate(-90 60 60)"/>';
  }).join('');
  const graph = bar ? '' : '<svg class="rent-donut" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="44" fill="none" stroke="#334155" stroke-width="30"/>'+segments+'</svg>';
  return '<section class="panel rent-chart"><h2>'+title+'</h2>'+graph+'<ul>'+
    rows.map(([label,value,color])=>'<li><span class="rent-chart-label">'+label+' <strong>'+format(value)+'</strong></span>'+
      (bar?'<svg class="rent-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="6" fill="#334155"/><rect width="'+value/max*100+'" height="6" fill="'+color+'"/></svg>':
      '<svg class="rent-swatch" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="5" fill="'+color+'"/></svg>')+'</li>').join('')+'</ul></section>';
}
function collectionMetrics(current) {
  const collected = prefix => ledger.payments.filter(p=>p.paid_on.startsWith(prefix)).reduce((sum,p)=>sum+p.amount,0);
  return [['आज की वसूली',collected(ledger.today)],['इस महीने की वसूली',collected(current)]];
}
function renderMetrics(metrics) {
  return metrics.map(([name,value])=>'<div class="metric">'+name+'<strong>'+money(value)+'</strong></div>').join('');
}
function dashboardHero(title) {
  return '<div class="hero dashboard-hero"><img class="dashboard-logo" src="/dashboard-logo.png" width="713" height="515" alt="लोगो"><div><h1>'+title+'</h1><p>मासकॉम इन्फोटेक सॉल्यूशंस</p></div>'+
      '<div class="dashboard-clock"><svg viewBox="0 0 80 80" aria-hidden="true"><circle class="clock-face" cx="40" cy="40" r="37"/>'+
      Array.from({length:12},(_,i)=>'<line class="clock-tick" x1="40" y1="8" x2="40" y2="'+(i%3===0?14:11)+'" transform="rotate('+i*30+' 40 40)"/>').join('')+
      '<line id="clock-hour" class="clock-hour" x1="40" y1="40" x2="40" y2="22"/>'+
      '<line id="clock-minute" class="clock-minute" x1="40" y1="40" x2="40" y2="15"/>'+
      '<line id="clock-second" class="clock-second" x1="40" y1="46" x2="40" y2="13"/>'+
      '<circle class="clock-pin" cx="40" cy="40" r="3"/></svg><time id="date"></time></div></div>';
}
function startDashboardClock(container=root) {
  const hands = ['hour','minute','second'].map(name=>container.querySelector('#clock-'+name));
  const date = container.querySelector('#date');
  const tick = ()=>{
    const now = new Date();
    const parts = Object.fromEntries(clockFormat.formatToParts(now).map(({type,value})=>[type,Number(value)]));
    const {hour,minute,second} = parts;
    const angles = [hour*30+minute/2,minute*6+second/10,second*6];
    hands.forEach((hand,i)=>hand.setAttribute('transform','rotate('+angles[i]+' 40 40)'));
    date.textContent = dateFormat.format(now);
    date.dateTime = now.toISOString();
    date.title = clockFormat.format(now)+' IST';
  };
  tick();
  clock = setInterval(tick,1000);
}


let bazaarRows;
let bazaarRange;
let bazaarSummary;
let bazaarSummaryRequest=0;
let bazaarLoading=false;
let bazaarError='';
const bazaarWeekday=new Intl.DateTimeFormat('hi-IN',{weekday:'short',timeZone:'UTC'});
const bazaarAmount=new Intl.NumberFormat('hi-IN',{maximumFractionDigits:2});
const bazaarDateLabel=date=>date.slice(8)+'/'+date.slice(5,7)+'/'+date.slice(0,4);
const shiftBazaarDate=(date,days)=>new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
function defaultBazaarRange() {
  const from=ledger.today.slice(0,8)+'01';
  return {from,to:shiftBazaarDate(from,9)};
}
function bazaarDates({from,to}) {
  return Array.from({length:Math.round((Date.parse(to)-Date.parse(from))/86400000)+1},(_,i)=>shiftBazaarDate(from,i));
}
function bazaarPaise(input) {
  return input.value==='' ? null : Math.round(input.valueAsNumber*100);
}
function updateBazaarTotals(panel) {
  const totals=new Map();
  const panelRows=panel.querySelectorAll('tr[data-bazaar-section]');
  panelRows.forEach(row=>{
    let rowTotal=0;
    row.querySelectorAll('input[data-bazaar-date]').forEach(input=>{
      const amount=input.validity.valid ? bazaarPaise(input)??0 : 0;
      for (const group of [row.dataset.bazaarSection,'all']) {
        const key=group+':'+input.dataset.bazaarDate;
        totals.set(key,(totals.get(key)??0)+amount);
      }
      rowTotal+=amount;
    });
    row.querySelector('[data-row-total]').textContent=bazaarAmount.format(rowTotal/100);
    for (const group of [row.dataset.bazaarSection,'all']) {
      const key=group+':total';
      totals.set(key,(totals.get(key)??0)+rowTotal);
    }
  });
  panel.querySelectorAll('[data-bazaar-total]').forEach(cell=>{
    cell.textContent=bazaarAmount.format((totals.get(cell.dataset.bazaarTotal)??0)/100);
  });
}
function bazaarSummaryMetrics(summary,range,month) {
  const metrics=month?[
    ['आज की वसूली','today',bazaarDateLabel(ledger.today)],
    ['पहले पखवाड़े की वसूली','firstPeriod','01–10/'+month.slice(5)],
    ['महीने की वसूली','month',month.slice(5)+'/'+month.slice(0,4)],
    ['साल की वसूली','year',month.slice(0,4)]
  ]:[
    ['आज की वसूली','today'],
    ['पखवाड़े की वसूली','period',bazaarDateLabel(range.from)+' – '+bazaarDateLabel(range.to)],
    ['महीने की वसूली','month']
  ];
  return metrics.map(([label,key,detail])=>'<div class="metric">'+label+
    (detail?'<small>'+detail+'</small>':'')+
    '<strong>'+(summary?money(summary[key]):'—')+'</strong></div>').join('');
}
function bazaarMonthPeriods(summary,range) {
  const byDate=new Map(summary.daily.map(({date,amount})=>[date,amount]));
  const dates=bazaarDates(range);
  return [
    [dates.slice(0,10),'#49dcb1','mint'],
    [dates.slice(10,20),'#79b8ff','blue'],
    [dates.slice(20),'#f9c76b','amber']
  ].map(([days,color,tone])=>({
    days:days.map(date=>({date,amount:byDate.get(date)??0})),color,tone,
    label:days[0].slice(8)+'–'+days.at(-1).slice(8),
    amount:days.reduce((sum,date)=>sum+(byDate.get(date)??0),0)
  }));
}
function bazaarDonutOverview(parts,total,totalLabel) {
  const absoluteTotal=parts.reduce((sum,part)=>sum+Math.abs(part.amount),0);
  const hasNegative=parts.some(part=>part.amount<0);
  const shares=parts.map(part=>absoluteTotal?Math.abs(part.amount)/absoluteTotal*100:0);
  let offset=0;
  const segments=parts.map(({color},i)=>{
    const share=shares[i];
    const gap=Math.min(1.35,share*.2);
    const length=share-gap;
    const segment=share>0?'<circle cx="100" cy="100" r="78" pathLength="100" stroke="'+color+
      '" stroke-dasharray="'+length+' '+(100-length)+'" stroke-dashoffset="'+(-offset-gap/2)+'"></circle>':'';
    offset+=share;
    return segment;
  }).join('');
  const legend=parts.map(({label,amount,color},i)=>
    '<li><svg class="bazaar-period-key" viewBox="0 0 10 10" aria-hidden="true">'+
    '<circle cx="5" cy="5" r="5" fill="'+color+'"></circle></svg>'+
    '<span>'+label+'</span><strong>'+money(amount)+'</strong>'+
    '<small>'+shares[i].toFixed(1)+'%</small></li>').join('');
  return '<div class="bazaar-donut-overview"><div class="bazaar-donut-graphic">'+
    '<svg class="bazaar-donut-ring" viewBox="0 0 200 200" aria-hidden="true" fill="none" stroke-width="22">'+
    '<circle cx="100" cy="100" r="78" stroke="#303f54"></circle>'+segments+'</svg>'+
    '<div class="bazaar-donut-total"><span>'+totalLabel+'</span><strong>'+money(total)+'</strong></div></div>'+
    '<ul class="bazaar-donut-legend" role="list">'+legend+'</ul></div>'+
    (hasNegative?'<p class="bazaar-donut-note">ऋणात्मक रकम होने पर प्रतिशत रकम के आकार पर आधारित हैं।</p>':'');
}
function bazaarMonthChart(summary,range) {
  if (!summary?.daily) return '';
  const periods=bazaarMonthPeriods(summary,range);
  const details=periods.map(({days,label,amount,tone})=>
    '<section class="bazaar-date-group bazaar-color-'+tone+'"><h3>'+label+' तारीख़ <strong>'+money(amount)+'</strong></h3>'+
    '<ul role="list">'+days.map(({date,amount:value})=>
      '<li'+(value===0?' class="bazaar-zero-day"':'')+'><time datetime="'+date+'">'+
        bazaarDateLabel(date).slice(0,5)+'</time><strong>'+money(value)+'</strong></li>').join('')+'</ul></section>').join('');
  return '<figure class="bazaar-month-donut"><figcaption>महीने की वसूली <small>खर्च घटाकर</small></figcaption>'+
    bazaarDonutOverview(periods.map(period=>({...period,label:period.label+' तारीख़'})),summary.month,'महीने का कुल')+
    '<div class="bazaar-date-breakdown">'+details+'</div></figure>'+
    '<figure class="bazaar-month-donut bazaar-period-trend"><figcaption>पखवाड़े की वसूली का रुझान <small>खर्च घटाकर</small></figcaption>'+
    '<label>पखवाड़ा<select id="bazaar-trend-period">'+periods.map((period,index)=>
      '<option value="'+index+'">'+period.label+' तारीख़</option>').join('')+'</select></label>'+
    '<div id="bazaar-period-trend-output"></div></figure>';
}
function dailyCollectionTrend(days,{axisLabel,height=188}={}) {
  const low=Math.min(0,...days.map(day=>day.amount));
  const high=Math.max(0,...days.map(day=>day.amount));
  const y=value=>height-44-(value-low)/(high-low||1)*(height-78);
  const zero=y(0);
  const colors=['#49dcb1','#79b8ff','#f9c76b','#ce98ff','#fb8ab4','#65dfe6','#a4db70','#ff9b77','#9ba9ff','#f8e281','#c8a08a'];
  const labels=days.map(day=>money(day.amount));
  const spacing=Math.max(68,...labels.map(label=>label.length*8+12));
  const width=spacing*days.length;
  const points=days.map(({date,amount},i)=>({date,label:labels[i],x:spacing*(i+.5),y:y(amount),color:colors[i]}));
  const line=points.map(({x,y},i)=>i?'<line x1="'+points[i-1].x+'" y1="'+points[i-1].y+'" x2="'+x+'" y2="'+y+'" stroke="'+points[i].color+'"/>':'').join('');
  const markers=points.map(({date,label,x,y,color})=>
    '<circle cx="'+x+'" cy="'+y+'" r="5" fill="'+color+'"><title>'+bazaarDateLabel(date)+' · '+label+'</title></circle>'+
    '<text class="bazaar-trend-value" x="'+x+'" y="'+(y-11)+'" fill="'+color+'">'+label+'</text>'+
    '<text class="bazaar-trend-date" x="'+x+'" y="'+(height-14)+'">'+bazaarDateLabel(date).slice(0,5)+'</text>').join('');
  return '<div class="bazaar-trend-scroll"><svg width="'+width+'" viewBox="0 0 '+width+' '+height+'" role="img" aria-label="'+axisLabel+'">'+
    '<line x1="12" y1="'+zero+'" x2="'+(width-12)+'" y2="'+zero+'" stroke="#7288a2" stroke-dasharray="4 5"/>'+
    '<g stroke-width="3" stroke-linecap="round">'+line+'</g>'+markers+'</svg></div>';
}
function bazaarTrendChart({days,amount}) {
  return '<p class="bazaar-trend-total">पखवाड़े का कुल <strong>'+money(amount)+'</strong></p>'+
    dailyCollectionTrend(days,{axisLabel:'चुने हुए पखवाड़े की दैनिक वसूली का रुझान'})+
    '<details><summary>तारीख़वार रकम</summary><ul>'+days.map(({date,amount})=>
      '<li>'+bazaarDateLabel(date)+' <strong>'+money(amount)+'</strong></li>').join('')+'</ul></details>';
}
function rentDailyCollections() {
  const to=ledger.today;
  const from=shiftBazaarDate(to,-6);
  const totals=new Map(bazaarDates({from,to}).map(date=>[date,0]));
  for (const payment of ledger.payments) {
    const date=payment.paid_on.slice(0,10);
    if (totals.has(date)) totals.set(date,totals.get(date)+payment.amount);
  }
  const days=[...totals].map(([date,amount])=>({date,amount}));
  return '<section class="panel rent-daily-trend"><h2>दैनिक किराया वसूली <small>पिछले 7 दिन</small></h2>'+
    dailyCollectionTrend(days,{axisLabel:'पिछले सात दिनों में जमा किराया',height:128})+'</section>';
}
function bindBazaarPeriodTrend(output,summary,range) {
  const periods=bazaarMonthPeriods(summary,range);
  const select=output.querySelector('#bazaar-trend-period');
  const chart=output.querySelector('#bazaar-period-trend-output');
  const renderPeriod=()=>{
    chart.innerHTML=bazaarTrendChart(periods[Number(select.value)]);
  };
  if (range.from.slice(0,7)===ledger.today.slice(0,7)) {
    select.value=String(Math.min(2,Math.floor((Number(ledger.today.slice(8))-1)/10)));
  }
  select.onchange=renderPeriod;
  renderPeriod();
}
function bazaarSummaryContent(summary,range,month) {
  return '<div class="metrics">'+bazaarSummaryMetrics(summary,range,month)+'</div>'+
    (month?bazaarMonthChart(summary,range):'');
}
async function refreshBazaarSummary(range) {
  const request=++bazaarSummaryRequest;
  const summary=await api('bazaar-register?'+new URLSearchParams({...range,summary:'1'}));
  if (request!==bazaarSummaryRequest || bazaarRange!==range) return;
  bazaarSummary=summary;
  const report=document.querySelector('#bazaar-quick-summary');
  if (report) report.innerHTML=bazaarSummaryContent(summary,range);
}
function bindBazaarReport() {
  const form=document.querySelector('#bazaar-report-filter');
  const output=document.querySelector('#bazaar-report-output');
  const status=document.querySelector('#bazaar-report-status');
  const {year,month}=form.elements;
  let request=0;
  async function update() {
    if (!form.reportValidity()) return;
    const current=++request;
    const selectedMonth=String(Number(year.value))+'-'+month.value;
    const last=new Date(Date.UTC(Number(year.value),Number(month.value),0)).getUTCDate();
    const range={from:selectedMonth+'-01',to:selectedMonth+'-'+last};
    output.innerHTML=bazaarSummaryContent(null,range,selectedMonth);
    status.textContent='सारांश लोड हो रहा है…';
    try {
      const summary=await api('bazaar-register?'+new URLSearchParams({...range,day:range.from,summary:'1',chart:'month'}));
      if (current!==request || !output.isConnected) return;
      output.innerHTML=bazaarSummaryContent(summary,range,selectedMonth);
      bindBazaarPeriodTrend(output,summary,range);
      status.textContent='';
    } catch (failure) {
      if (current===request && output.isConnected) status.textContent=failure.message;
    }
  }
  year.onchange=month.onchange=()=>void update();
  form.onsubmit=event=>{event.preventDefault();void update();};
  void update();
}
async function loadBazaarRows(range=bazaarRange??defaultBazaarRange()) {
  bazaarRange=range;
  bazaarSummary=undefined;
  bazaarSummaryRequest++;
  bazaarLoading=true;
  bazaarError='';
  try {
    const {rows,entries,summary}=await api('bazaar-register?'+new URLSearchParams(range));
    bazaarSummary=summary;
    const amounts=new Map(entries.map(entry=>[entry.row_id+':'+entry.entry_date,entry.paise]));
    bazaarRows=rows.map(row=>({...row,amounts}));
  } catch (error) {
    bazaarRows=undefined;
    bazaarError=error.message;
  } finally {
    bazaarLoading=false;
    if (ledger && location.hash==='#markets') render();
  }
}
function bazaarRegisterPanel() {
  const range=bazaarRange??defaultBazaarRange();
  const controls='<form id="bazaar-range"><label>से<input type="date" name="from" required value="'+range.from+
    '"></label><label>तक<input type="date" name="to" required value="'+range.to+
    '"></label><button type="submit">दिखाएँ</button><button type="button" id="bazaar-prev">पिछले 10 दिन</button><button type="button" id="bazaar-next">अगले 10 दिन</button></form>';
  const start='<section class="panel bazaar-register"><div class="toolbar"><h2>बाज़ार वसूली</h2>'+
    (bazaarRows&&!bazaarLoading?'<button class="primary" id="bazaar-add">नई पंक्ति जोड़ें</button>':'')+
    '</div>'+controls+'<p class="error" id="bazaar-error" role="alert">'+escape(bazaarError)+'</p>';
  if (bazaarError) return start+'<button id="bazaar-retry">फिर कोशिश करें</button></section>';
  if (!bazaarRows || bazaarLoading) return start+'<p role="status">बाज़ार की पंक्तियाँ लोड हो रही हैं…</p></section>';
  const dates=bazaarDates(range);
  const dateClass=date=>[2,6].includes(new Date(date).getUTCDay())?' class="bazaar-highlight"':'';
  const subtotal=(label,group)=>'<tr class="bazaar-total" data-bazaar-subtotal="'+group+'"><th scope="row" colspan="3">'+label+'</th>'+
    [...dates,'total'].map(date=>'<td'+dateClass(date)+' data-bazaar-total="'+group+':'+date+'"></td>').join('')+'<td></td></tr>';
  const renderRow=(row,index)=>{
    const limits=row.section==='expense'?'min="-1000000000" max="0"':'min="0" max="1000000000"';
    const amounts=dates.map(date=>{
      const paise=row.amounts.get(row.id+':'+date);
      return '<td'+dateClass(date)+'><input type="number" step="0.01" placeholder="0" '+limits+' data-bazaar-date="'+date+
        '" aria-label="'+escape(row.name+' · '+bazaarDateLabel(date))+'" value="'+(paise==null?'':paise/100)+'"></td>';
    }).join('');
    return '<tr data-bazaar-section="'+row.section+'" data-bazaar-id="'+row.id+'"><td>'+
      (row.section==='expense'?'E':row.section)+'</td><td>'+(['A','C'].includes(row.section)?index+1:'')+
      '</td><th scope="row">'+escape(row.name)+'</th>'+amounts+'<td data-row-total></td>'+
      '<td><button type="button" data-bazaar-row="'+row.id+'" aria-label="'+escape(row.name+' की पंक्ति संपादित करें')+
      '" title="एडिट">एडिट</button></td></tr>';
  };
  const group=section=>bazaarRows.filter(row=>row.section===section).map(renderRow).join('');
  const headings=dates.map(date=>'<th'+dateClass(date)+' scope="col">'+bazaarWeekday.format(new Date(date))+
    '<br><time datetime="'+date+'">'+bazaarDateLabel(date).slice(0,5)+'</time></th>').join('');
  return start+'<div class="table" tabindex="0" aria-label="बाज़ार वसूली की तालिका"><table><colgroup><col class="bazaar-col-section"><col class="bazaar-col-index"><col class="bazaar-col-name">'+
    '<col span="'+dates.length+'"><col class="bazaar-col-total"><col class="bazaar-col-action"></colgroup><thead><tr>'+
    '<th scope="col">भाग</th><th scope="col">क्रम सं.</th><th scope="col">नाम</th>'+headings+
    '<th scope="col">टोटल</th><th scope="col">कार्रवाई</th></tr></thead><tbody>'+
    group('A')+subtotal('A — कमीशन एजेंट · कुल','A')+group('B')+
    group('C')+subtotal('C — आलू बोरी / प्याज बोरी · कुल','C')+group('D')+
    group('expense')+subtotal('E — खर्च · कुल','expense')+
    '</tbody><tfoot>'+subtotal('कुल (खर्च घटाकर)','all')+'</tfoot></table></div></section>';
}
function bazaarPasswordField(required=true) {
  return '<label>एडमिन पासवर्ड<input type="password" name="password" minlength="8" maxlength="20" autocomplete="current-password"'+
    (required?' required':'')+'></label>';
}
function editBazaarRow(row) {
  const requestId=crypto.randomUUID();
  const sectionField=row?'':'<label>भाग<select name="section"><option value="A">A — कमीशन एजेंट</option><option value="C">C — सब्ज़ी (आलू बोरी / प्याज बोरी)</option>'+
    '<option value="expense">E — खर्च</option></select></label>';
  modal.innerHTML='<h2>'+(row?'पंक्ति संपादित करें':'नई पंक्ति जोड़ें')+'</h2><form>'+sectionField+
    '<label>नाम<input name="name" required maxlength="100" value="'+escape(row?.name??'')+'"></label>'+(row?'':bazaarPasswordField())+
    '<p class="error" role="alert"></p><div class="toolbar">'+
    (row?.removable?'<button type="button" id="bazaar-delete-row">पंक्ति हटाएँ</button>':'')+
    '<button type="button" id="bazaar-row-cancel">रद्द करें</button>'+
    '<button class="primary" type="submit">सेव करें</button></div></form>';
  modal.querySelector('#bazaar-row-cancel').onclick=()=>modal.close();
  const deleteButton=modal.querySelector('#bazaar-delete-row');
  deleteButton?.addEventListener('click',()=>{
    modal.innerHTML='<h2>पंक्ति हटाएँ</h2><form><p>'+escape(row.name)+
      ' और इसकी सभी तारीख़ों की एंट्रियाँ शीट से हटेंगी।</p>'+bazaarPasswordField()+
      '<p class="error" role="alert"></p><div class="toolbar"><button type="button">रद्द करें</button>'+
      '<button class="primary" type="submit">पंक्ति हटाएँ</button></div></form>';
    modal.querySelector('button[type=button]').onclick=()=>modal.close();
    modal.querySelector('form').onsubmit=event=>submit(event,async ({password})=>{
      await api('bazaar-register',{action:'delete-row',id:row.id,version:row.version,password});
      modal.close();
      await loadBazaarRows();
    });
  });
  modal.querySelector('form').onsubmit=event=>submit(event,async values=>{
    await api('bazaar-register',{action:'row',id:row?.id,version:row?.version,...values,requestId});
    modal.close();
    await loadBazaarRows();
  });
  modal.showModal();
}
function downloadBazaarFile(content,type,extension,prefix='bazaar') {
  const url=URL.createObjectURL(new Blob([content],{type}));
  const link=document.createElement('a');
  link.href=url;
  link.download=prefix+'-'+ledger.today+'.'+extension;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const bazaarWideHeading=['भाग','क्रम सं.','नाम'];
const bazaarLegacyHeading=['तारीख','भाग','पंक्ति आईडी','नाम','राशि'];
const bazaarCsvDate=/^\d{4}-\d{2}-\d{2}$/;
const bazaarCsvAmount=/^-?\d+(?:\.\d{1,2})?$/;
const bazaarUnsafeCsvName=/^\s*[=+\-@]/;
function bazaarSheetCsv(panel,template) {
  const dates=bazaarDates(bazaarRange);
  const quote=value=>'"'+String(value).replaceAll('"','""')+'"';
  const records=[[...bazaarWideHeading,...dates,'टोटल']];
  for (const row of panel.querySelectorAll('tbody tr, tfoot tr')) {
    const totals=[...row.querySelectorAll('[data-bazaar-total], [data-row-total]')];
    const values=totals.map(cell=>template?'':cell.textContent);
    if (row.matches('[data-bazaar-section]')) {
      const name=row.cells[2].textContent;
      records.push([row.cells[0].textContent,row.cells[1].textContent,
        bazaarUnsafeCsvName.test(name)?"'"+name:name,
        ...[...row.querySelectorAll('[data-bazaar-date]')].map(input=>template?'':input.value),...values]);
    } else {
      records.push(['','',row.cells[0].textContent,...values]);
    }
  }
  return '\uFEFF'+records.map(record=>record.map(quote).join(',')).join('\r\n');
}
function parseBazaarCsv(content) {
  const source=content.replace(/^\uFEFF/,'').trimEnd();
  const fields=/"((?:[^"]|"")*)"(?=,|\r?\n|$)|([^",\r\n]*)(?=,|\r?\n|$)/y;
  const records=[];
  let offset=0;
  while (offset<source.length) {
    const record=[];
    do {
      fields.lastIndex=offset;
      const match=fields.exec(source);
      if (!match) throw new Error('CSV फ़ाइल की पंक्तियाँ और कॉलम जाँचें।');
      record.push(match[1]===undefined?match[2]:match[1].replaceAll('""','"'));
      offset=fields.lastIndex+1;
    } while (source[offset-1]===',');
    if (source[offset-1]==='\r') offset++;
    records.push(record);
  }
  return records;
}
function readBazaarCsv(content) {
  const [heading,...records]=parseBazaarCsv(content);
  const legacy=heading?.join(',')===bazaarLegacyHeading.join(',');
  const dates=legacy?[]:heading?.slice(3,-1);
  const invalid=()=>new Error('बाज़ार CSV का हेडर, YYYY-MM-DD तारीख़ें और राशियाँ जाँचें।');
  if (!legacy && (!dates?.length || heading.slice(0,3).join(',')!==bazaarWideHeading.join(',') ||
      heading.at(-1)!=='टोटल' || dates.some(date=>!bazaarCsvDate.test(date)) ||
      new Set(dates).size!==dates.length)) throw invalid();

  const rows=new Map();
  const entries=[];
  const addEntry=(id,date,amount)=>{
    if (!amount.trim()) return;
    if (!bazaarCsvDate.test(date) || !bazaarCsvAmount.test(amount.trim())) throw invalid();
    entries.push({entry_date:date,row_id:id,paise:Math.round(Number(amount)*100)});
  };
  for (const record of records) {
    if (record.every(cell=>!cell.trim())) continue;
    if (record.length!==heading.length) throw invalid();
    const [part,index,safeName]=legacy?record.slice(1,4):record;
    if (!legacy && !part) continue;
    const section=part==='E'?'expense':part;
    const name=safeName.startsWith("'")&&bazaarUnsafeCsvName.test(safeName.slice(1))?safeName.slice(1):safeName;
    let id=Number(index);
    if (!legacy) {
      const sectionRows=bazaarRows.filter(row=>row.section===section);
      const named=sectionRows.filter(row=>row.name===name);
      const numbered=sectionRows[id-1];
      const match=named.length===1?named[0]:index&&numbered?.name===name?numbered:null;
      if (!match) throw new Error('बाज़ार में इस भाग और नाम की एक पंक्ति चाहिए। '+part+' · '+name);
      id=match.id;
    }
    const previous=rows.get(id);
    if (previous && (previous.section!==section || previous.name!==name)) throw invalid();
    rows.set(id,{id,section,name});
    if (legacy) addEntry(id,record[0],record[4]);
    else dates.forEach((date,i)=>addEntry(id,date,record[i+3]));
  }
  return {format:'masscom-bazaar-v1',rows:[...rows.values()],entries};
}
function importBazaarDialog() {
  modal.innerHTML='<h2>बाज़ार बैकअप इम्पोर्ट</h2><form>'+
    '<p>बाज़ार की JSON बैकअप या CSV फ़ाइल चुनें। पुराने डेटा के लिए CSV इम्पोर्ट टेम्पलेट में तारीख़ और राशि भरें। पहले से भरी एंट्रियाँ सुरक्षित रहेंगी।</p>'+
    '<label>बैकअप फ़ाइल<input type="file" name="file" accept=".json,.csv,application/json,text/csv" required></label>'+
    '<p>नई या हटाई गई पंक्तियाँ जोड़ने वाले बैकअप के लिए एडमिन पासवर्ड भरें।</p>'+bazaarPasswordField(false)+
    '<p class="error" role="alert"></p><div class="toolbar"><button type="button">रद्द करें</button>'+
    '<button class="primary" type="submit">इम्पोर्ट करें</button></div></form>';
  modal.querySelector('button[type=button]').onclick=()=>modal.close();
  modal.querySelector('form').onsubmit=event=>submit(event,async ({file,password})=>{
    let backup;
    const content=await file.text();
    if (/\.csv$/i.test(file.name)) backup=readBazaarCsv(content);
    else {
      try {backup=JSON.parse(content);}
      catch {throw new Error('बाज़ार की सही JSON बैकअप फ़ाइल चुनें।');}
    }
    const {inserted,skipped}=await api('bazaar-register',{action:'import',backup,password});
    modal.close();
    await loadBazaarRows();
    const status=document.querySelector('#bazaar-backup-status');
    if (status) status.textContent=inserted+' एंट्रियाँ जोड़ी गईं · '+skipped+' पहले से मौजूद';
  });
  modal.showModal();
}

function bindBazaarRegister() {
  if (!bazaarRows && !bazaarLoading && !bazaarError) void loadBazaarRows();
  const panel=document.querySelector('.bazaar-register');
  const error=panel.querySelector('#bazaar-error');
  const pending=new Map();
  const cells=[...panel.querySelectorAll('input[data-bazaar-date]')];
  updateBazaarTotals(panel);
  const table=panel.querySelector('table');
  if (table) {
    const fitNames=()=>{
      const names=[...table.querySelectorAll('tr[data-bazaar-section] th')];
      const context=document.createElement('canvas').getContext('2d');
      if (!context || !names.length) return;
      const widths=names.map(cell=>{
        const style=getComputedStyle(cell);
        context.font=[style.fontWeight,style.fontSize,style.fontFamily].join(' ');
        return context.measureText(cell.textContent).width;
      });
      table.style.setProperty('--bazaar-name-width',Math.ceil(Math.max(...widths))+12+'px');
    };
    fitNames();
    void document.fonts.ready.then(()=>{if (table.isConnected) fitNames();});
  }
  async function saveCell(input) {
    if (pending.has(input)) await pending.get(input);
    if (input.value===input.defaultValue && input.validity.valid) return true;
    if (!input.validity.valid) {input.reportValidity();return false;}
    const record=bazaarRows.find(row=>row.id===Number(input.closest('tr').dataset.bazaarId));
    const date=input.dataset.bazaarDate;
    const paise=bazaarPaise(input);
    const savedValue=input.value;
    const request=api('bazaar-register',{action:'cell',id:record.id,date,paise})
      .then(()=>{
        record.amounts.set(record.id+':'+date,paise);
        input.defaultValue=savedValue;
        input.removeAttribute('aria-invalid');
        return true;
      }).catch(failure=>{
        input.setAttribute('aria-invalid','true');
        error.textContent=failure.message;
        return false;
      }).finally(()=>{
        pending.delete(input);
        if (!pending.size && bazaarRange) {
          void refreshBazaarSummary(bazaarRange).catch(failure=>{
            error.textContent='वसूली का सारांश अपडेट नहीं हुआ। '+failure.message;
          });
        }
      });
    pending.set(input,request);
    return request;
  }
  async function saveChanges() {
    const results=await Promise.all(cells.filter(input=>pending.has(input) || input.value!==input.defaultValue || !input.validity.valid).map(saveCell));
    return results.every(Boolean);
  }
  for (const link of bazaarMainNav.querySelectorAll('a:not([href="#markets"])')) {
    link.onclick=async event=>{
      event.preventDefault();
      if (await saveChanges()) location.hash=link.hash;
    };
  }
  panel.addEventListener('input',event=>{
    if (event.target.matches('[data-bazaar-date]')) updateBazaarTotals(panel);
  });
  panel.addEventListener('focusout',event=>{
    if (event.target.matches('[data-bazaar-date]')) void saveCell(event.target);
  });
  panel.addEventListener('keydown',event=>{
    if (event.key!=='Enter' || !event.target.matches('[data-bazaar-date]')) return;
    event.preventDefault();
    if (!event.target.reportValidity()) return;
    const column=event.target.dataset.bazaarDate;
    const next=cells.slice(cells.indexOf(event.target)+1).find(input=>input.dataset.bazaarDate===column);
    if (next) next.focus();
    else event.target.blur();
  });
  async function openRange(from,to) {
    if (bazaarLoading) return;
    if (!from || !to || from>to || Date.parse(to)-Date.parse(from)>9*86400000) {
      error.textContent='अधिकतम 10 दिनों की वैध तारीख़ें चुनें।';
      return;
    }
    if (await saveChanges()) await loadBazaarRows({from,to});
  }
  panel.querySelector('#bazaar-range').onsubmit=event=>{
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    void openRange(values.get('from'),values.get('to'));
  };
  panel.querySelector('#bazaar-prev').onclick=()=>{
    const to=shiftBazaarDate((bazaarRange??defaultBazaarRange()).from,-1);
    void openRange(shiftBazaarDate(to,-9),to);
  };
  panel.querySelector('#bazaar-next').onclick=()=>{
    const from=shiftBazaarDate((bazaarRange??defaultBazaarRange()).to,1);
    void openRange(from,shiftBazaarDate(from,9));
  };
  panel.querySelector('#bazaar-retry')?.addEventListener('click',()=>void loadBazaarRows());
  panel.querySelector('#bazaar-add')?.addEventListener('click',async ()=>{
    if (await saveChanges()) editBazaarRow();
  });
  panel.querySelectorAll('[data-bazaar-row]').forEach(button=>button.addEventListener('click',async ()=>{
    if (await saveChanges()) editBazaarRow(bazaarRows.find(row=>row.id===Number(button.dataset.bazaarRow)));
  }));
}

function shopBackupPanel() {
  const from=(bazaarRange??defaultBazaarRange()).from;
  const to=(bazaarRange??defaultBazaarRange()).to;
  return '<section class="panel shop-backup-panel"><div class="toolbar"><h2>बैकअप और रिस्टोर</h2>'+
    '<nav><a class="button" href="#markets">बाज़ार रजिस्टर</a> <a class="button" href="#bazaar-summary">वसूली सारांश</a></nav></div>'+
    '<p id="shop-backup-status" role="status"></p><div class="shop-backup-grid">'+
    '<section class="metric"><h3>PC बैकअप</h3><p>दुकान किराया और बाज़ार रजिस्टर का पूरा बैकअप।</p>'+
    '<button type="button" id="shop-export">पूरा JSON डाउनलोड</button> <button type="button" id="shop-restore">PC से रिस्टोर</button></section>'+
    '<section class="metric"><h3>Google Drive</h3><div id="shop-drive-controls"><p>कनेक्शन जाँच रहे हैं…</p></div></section>'+
    '<section class="metric"><h3>बाज़ार शीट</h3><p>'+bazaarDateLabel(from)+' – '+bazaarDateLabel(to)+'</p>'+
    '<button type="button" id="bazaar-csv">शीट का CSV</button> <button type="button" id="bazaar-template">CSV टेम्पलेट</button>'+
    ' <button type="button" id="bazaar-export">बाज़ार JSON</button> <button type="button" id="bazaar-import">CSV / JSON इम्पोर्ट</button>'+
    '<p id="bazaar-backup-status" role="status"></p></section></div></section>';
}
function shopBackupDialog(title,description,file,action,label) {
  modal.classList.add('shop-backup-dialog');
  modal.addEventListener('close',()=>modal.classList.remove('shop-backup-dialog'),{once:true});
  modal.innerHTML='<h2>'+title+'</h2><form><p>'+escape(description)+'</p>'+
    (file?'<label>बैकअप फ़ाइल<input type="file" name="file" accept=".json,application/json" required></label>':'')+
    bazaarPasswordField()+'<p class="error" role="alert"></p><div class="toolbar"><button type="button">रद्द करें</button>'+
    '<button type="submit" class="primary">'+label+'</button></div></form>';
  modal.querySelector('button[type=button]').onclick=()=>modal.close();
  modal.querySelector('form').onsubmit=event=>submit(event,action);
  modal.showModal();
}
async function bindShopBackup() {
  const panel=document.querySelector('.shop-backup-panel');
  const status=panel.querySelector('#shop-backup-status');
  const drive=panel.querySelector('#shop-drive-controls');
  const report=(message)=>{status.textContent=message;};
  const run=(selector,action)=>panel.querySelector(selector)?.addEventListener('click',async event=>{
    const button=event.currentTarget;
    button.disabled=true;
    report('');
    try {await action();}
    catch (failure) {report(failure.message);}
    finally {button.disabled=false;}
  });
  const restore=async (action,data)=>{
    await api('shop-backup?action='+action,data);
    modal.close();
    bazaarRows=undefined;
    bazaarSummary=undefined;
    await load();
    const message=document.querySelector('#shop-backup-status');
    if (message) message.textContent='पूरा बैकअप रिस्टोर हो गया।';
  };
  run('#shop-export',async ()=>{
    const backup=await api('shop-backup?action=export');
    downloadBazaarFile(JSON.stringify(backup),'application/json','json','masscom-shop-backup');
  });
  run('#shop-restore',()=>shopBackupDialog('PC से पूरा बैकअप रिस्टोर',
    'रिस्टोर करने पर इस ऐप के मौजूदा दुकान और बाज़ार रिकॉर्ड चुने हुए बैकअप से बदल जाएँगे। पहले मौजूदा बैकअप डाउनलोड कर लें।',
    true,async ({file,password})=>{
      let backup;
      try {backup=JSON.parse(await file.text());} catch {throw new Error('सही JSON बैकअप फ़ाइल चुनें।');}
      await restore('restore',{backup,password});
    },'रिस्टोर करें'));
  for (const id of ['bazaar-csv','bazaar-template','bazaar-export']) {
    run('#'+id,async ()=>{
      if (id==='bazaar-export') {
        const backup=await api('bazaar-register?backup=1');
        downloadBazaarFile(JSON.stringify(backup,null,2),'application/json','json');
        return;
      }
      await loadBazaarRows();
      if (!bazaarRows) throw new Error(bazaarError);
      const sheet=document.createElement('div');
      sheet.innerHTML=bazaarRegisterPanel();
      updateBazaarTotals(sheet);
      const template=id==='bazaar-template';
      downloadBazaarFile(bazaarSheetCsv(sheet,template),'text/csv;charset=utf-8','csv',template?'bazaar-template':'bazaar-sheet');
    });
  }
  run('#bazaar-import',async ()=>{
    if (!bazaarRows) await loadBazaarRows();
    if (!bazaarRows) throw new Error(bazaarError);
    modal.classList.add('shop-backup-dialog');
    modal.addEventListener('close',()=>modal.classList.remove('shop-backup-dialog'),{once:true});
    importBazaarDialog();
  });
  const sources=new URLSearchParams(location.search);
  if (sources.has('shopDrive')) {
    report(sources.get('shopDrive')==='connected'?'Google Drive कनेक्ट हो गया।':'Google Drive कनेक्ट नहीं हुआ। फिर कोशिश करें।');
    history.replaceState(null,'',location.pathname+location.hash);
  }
  try {
    const {configured,connected}=await api('shop-backup?action=drive-status');
    if (!panel.isConnected) return;
    if (!configured) {
      drive.innerHTML='<p>Google Drive की Cloudflare सेटिंग बाकी है।</p>';
      return;
    }
    drive.innerHTML=connected?
      '<button type="button" id="shop-drive-save">Drive पर बैकअप</button> <button type="button" id="shop-drive-list">Drive से रिस्टोर</button> <button type="button" id="shop-drive-connect">दोबारा कनेक्ट करें</button><div id="shop-drive-files"></div>':
      '<button type="button" id="shop-drive-connect">Google Drive कनेक्ट करें</button>';
    run('#shop-drive-connect',()=>shopBackupDialog('Google Drive कनेक्ट करें','Shop के बैकअप आपके Google Drive में सेव होंगे।',false,
      async ({password})=>{const result=await api('shop-backup?action=connect',{password});location.assign(result.authorize);},'कनेक्ट करें'));
    run('#shop-drive-save',async ()=>{
      const result=await api('shop-backup?action=drive-save',{});
      report('Drive पर बैकअप सेव हुआ। '+result.name);
    });
    run('#shop-drive-list',async ()=>{
      const {files}=await api('shop-backup?action=drive-list');
      const list=panel.querySelector('#shop-drive-files');
      list.replaceChildren();
      if (!files.length) {list.textContent='Drive पर कोई बैकअप नहीं मिला।';return;}
      const select=document.createElement('select');
      select.setAttribute('aria-label','Google Drive बैकअप');
      for (const file of files) select.add(new Option(file.name,file.id));
      const button=document.createElement('button');
      button.type='button';button.textContent='चुना हुआ बैकअप रिस्टोर करें';
      button.onclick=()=>shopBackupDialog('Drive से पूरा बैकअप रिस्टोर',
        'मौजूदा दुकान और बाज़ार रिकॉर्ड '+select.selectedOptions[0].textContent+' से बदल जाएँगे।',
        false,({password})=>restore('drive-restore',{id:select.value,password}),'रिस्टोर करें');
      list.append(select,button);
    });
  } catch (failure) {if (panel.isConnected) drive.textContent=failure.message;}
}

function render(error = '') {
  clearInterval(clock);
  logout.hidden = !ledger;
  loginBrand.hidden = Boolean(ledger);
  managementNav.hidden = !ledger;
  rentShell.hidden = true;
  if (!ledger) {
    const authRoute=location.hash.slice(1);
    if (authRoute==='forgot-password') {
      root.innerHTML='<section class="login panel"><h1>पासवर्ड रीसेट</h1><p>रीसेट लिंक '+escape('info@masscom.co.in')+' पर भेजें।</p><form id="forgot-password-form"><p class="error" role="alert">'+escape(error)+'</p><p id="reset-email-status" role="status" aria-live="polite"></p><button class="primary">रीसेट लिंक भेजें</button><a class="button" href="#dashboard">लॉगिन पर वापस जाएँ</a></form></section>';
      document.querySelector('#forgot-password-form').addEventListener('submit',event=>submit(event,async()=>{
        await api('forgot-password',{});
        document.querySelector('#reset-email-status').textContent='यदि ईमेल सेवा सेटअप है, तो रीसेट लिंक भेज दिया गया है। Inbox और Spam फ़ोल्डर देखें।';
      }));
      return;
    }
    if (authRoute.startsWith('reset-password/')) {
      const token=authRoute.slice('reset-password/'.length);
      root.innerHTML='<section class="login panel"><h1>नया पासवर्ड सेट करें</h1><form id="reset-password-form"><label>नया पासवर्ड<input type="password" name="password" minlength="8" maxlength="20" autocomplete="new-password" required></label><label>पासवर्ड फिर लिखें<input type="password" name="confirm_password" minlength="8" maxlength="20" autocomplete="new-password" required></label><p class="error" role="alert">'+escape(error)+'</p><button class="primary">पासवर्ड बदलें</button></form></section>';
      document.querySelector('#reset-password-form').addEventListener('submit',event=>submit(event,async({password,confirm_password})=>{
        if(password!==confirm_password) throw new Error('दोनों पासवर्ड एक जैसे दर्ज करें।');
        await api('reset-password',{token,password});
        authNotice='पासवर्ड बदल गया है। नए पासवर्ड से लॉगिन करें।';
        location.hash='dashboard';
        await load();
      }));
      return;
    }
    root.innerHTML = '<section class="login panel"><h1>प्रशासक लॉगिन</h1><p role="status">'+escape(authNotice)+'</p><form id="login"><label>पासवर्ड<input type="password" name="password" minlength="8" maxlength="20" autocomplete="current-password" required></label><p class="error" role="alert">'+escape(error)+'</p><button class="primary">लॉगिन करें</button></form></section>';
    mountRecovery(document.querySelector('#login'),true);
    document.querySelector('#login').addEventListener('submit',e=>submit(e,async d=>{await api('login',d);authNotice='';await load();}));
    return;
  }
  const requestedRoute = location.hash.slice(1);
  const route = requestedRoute==='cashfree-test'?'online-payments':requestedRoute;
  const activeNav = ['markets','bazaar-summary','shop-backup'].includes(route) ? marketNav : rentNav;
  for (const tab of [rentNav, marketNav]) {
    if (tab===activeNav) tab.setAttribute('aria-current','location');
    else tab.removeAttribute('aria-current');
  }
  for (const link of bazaarMainNav.querySelectorAll('a')) link.onclick=null;
  const isRent=activeNav===rentNav;
  const heading=isRent?'दुकान किराया प्रबंधन':'बाज़ार प्रबंधन';
  if (rentDashboardHeading.dataset.title!==heading) {
    rentDashboardHeading.innerHTML=dashboardHero(heading);
    rentDashboardHeading.dataset.title=heading;
  }
  rentShell.hidden=false;
  startDashboardClock(rentDashboardHeading);
  rentMainNav.hidden=!isRent;
  bazaarMainNav.hidden=isRent;
  shopSubnav.hidden=true;
  tenantSubnav.hidden=true;
  if (isRent) {
    const isShopSection=['shop-markets','shops'].includes(route) || (route.startsWith('tenant/') && route.endsWith('/shops'));
    const isTenantSection=!isShopSection && (route==='tenants' || /^(tenants|tenant|deposit-return)\//.test(route) || route==='deposits');
    const currentTab=isShopSection?'shop-markets':isTenantSection?'tenants':route||'dashboard';
    const currentTenantTab=route.startsWith('tenants/')?route:
      route.startsWith('deposit-return/')||route==='deposits'?'tenants/deposits':
      route.endsWith('/former')?'tenants/former':'tenants';
    shopSubnav.hidden=!isShopSection;
    tenantSubnav.hidden=!isTenantSection;
    for (const link of rentNavigation.querySelectorAll('a')) {
      const nav=link.parentElement;
      const selected=nav===shopSubnav?(route==='shop-markets'?'shop-markets':'shops'):nav===tenantSubnav?currentTenantTab:currentTab;
      if (link.hash!=='#'+selected) {
        link.removeAttribute('aria-current');
        continue;
      }
      link.setAttribute('aria-current',nav.classList.contains('rent-nav-sub')?'page':'location');
      if (!nav.hidden) {
        const row=nav.getBoundingClientRect();
        const target=link.getBoundingClientRect();
        nav.scrollLeft+=target.left<row.left?target.left-row.left:Math.max(0,target.right-row.right);
      }
    }
  } else {
    for (const link of bazaarMainNav.querySelectorAll('a')) {
      if (link.hash==='#'+route) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
  }
  if (route==='shop-backup' || route==='settings') {
    root.innerHTML=shopBackupPanel();
    bindShopBackup();
    return;
  }
  if (route==='bazaar-summary') {
    root.innerHTML='<section class="panel market-summary bazaar-report"><div class="toolbar"><h2>बाज़ार वसूली का सारांश</h2></div>'+
      '<form id="bazaar-report-filter"><label>साल<input type="number" name="year" min="1000" max="9998" step="1" required value="'+ledger.today.slice(0,4)+'"></label>'+
      '<label>महीना<select name="month">'+
      ['जनवरी','फ़रवरी','मार्च','अप्रैल','मई','जून','जुलाई','अगस्त','सितंबर','अक्टूबर','नवंबर','दिसंबर'].map((label,index)=>{
        const month=String(index+1).padStart(2,'0');
        return '<option value="'+month+'"'+(month===ledger.today.slice(5,7)?' selected':'')+'>'+label+'</option>';
      }).join('')+'</select></label><button type="submit">दिखाएँ</button></form>'+
      '<p id="bazaar-report-status" role="status"></p><div id="bazaar-report-output"></div></section>';
    bindBazaarReport();
    return;
  }
  const tenantTab = route.split('/')[1] || 'tenants';
  const toolbar = (title,tools='')=>'<div class="toolbar"><h2>'+title+'</h2><div>'+tools+'</div></div>';
  let body;
  const current = ledger.today.slice(0,7);
  const isOccupied = l => l.start_month<=current && (!l.end_month || l.end_month>current);
  const occupied = id => ledger.leases.some(l=>l.shop_id===id && isOccupied(l));
  if (route==='online-payments') {
    const due=tenantOutstandingData(ledger.today.slice(0,7));
    body='<div class="cf-dashboard">'+toolbar('ऑनलाइन भुगतान','<span class="cf-mode">SANDBOX</span>')+
      '<p class="cf-notice">Cashfree · परीक्षण मोड — वास्तविक किराया, बैंक भुगतान या WhatsApp संदेश नहीं। Production और Webhook एक्टिवेशन बाकी।</p><nav class="cf-tabs" aria-label="ऑनलाइन भुगतान"><button type="button" data-cf-tab="summary">सारांश</button><button type="button" data-cf-tab="report">भुगतान रिपोर्ट</button><button type="button" data-cf-tab="test">Cashfree Testing</button></nav>'+
      '<section id="cf-summary"><div id="cf-metrics" class="cf-metrics">लोड हो रहा है…</div><div class="cf-info"><h3>भुगतान गेटवे</h3><p>Cashfree · Sandbox</p><p>निर्धारित सेटलमेंट बैंक: SBI Current Account</p><p>वास्तविक भुगतान / बैंक सेटलमेंट: अभी चालू नहीं</p><p id="cf-last-update"></p></div><button type="button" data-cf-tab="report">विस्तृत रिपोर्ट देखें</button></section><section id="cf-testing" hidden><h3>Cashfree Testing</h3>'+
      '<div class="toolbar"><button type="button" id="cf-test-one">₹1 Create Order</button> <button type="button" id="cf-test-ten">₹10 Create Order</button> <button type="button" id="cf-link-one">₹1 टेस्ट लिंक</button> <button type="button" id="cf-qr-one">₹1 UPI QR टेस्ट</button> <button type="button" id="cf-test-refresh">रिपोर्ट देखें</button></div>'+
      '<h3>बकाया किराया — टेस्ट लिंक</h3><label>किरायेदार<select id="cf-rent-target"><option value="">चुनें</option>'+due.map(row=>'<option value="'+escape((row.id?'tenant/':'lease/')+(row.id||row.leaseId))+'" data-amount="'+row.total+'">'+escape(row.name)+' — '+money(row.total)+'</option>').join('')+'</select></label>'+
      '<button type="button" id="cf-rent-create">पूरे बकाये का टेस्ट लिंक बनाएँ</button> <button type="button" id="cf-rent-qr">पूरे बकाये का UPI QR बनाएँ</button><p>Cashfree checkout में उपलब्ध UPI विकल्प से टेस्ट करें। यह पेज सामने खुला रहने पर हर 20 सेकंड में एक लंबित टेस्ट भुगतान की स्थिति जाँची जाएगी।</p>'+
      '</section><section id="cf-report" hidden><h3>भुगतान रिपोर्ट</h3><div class="cf-filters"><label>तारीख से<input type="date" id="cf-date-from"></label><label>तारीख तक<input type="date" id="cf-date-to"></label><label>स्थिति<select id="cf-filter-status"><option value="">सभी</option><option value="PAID">सफल</option><option value="pending">लंबित</option><option value="failed">असफल / समाप्त</option><option value="other">अन्य</option></select></label><label>प्रकार<select id="cf-filter-type"><option value="">सभी</option><option value="QR">UPI QR</option><option value="LINK">Payment Link</option><option value="ORDER">Create Order</option></select></label><label>किरायेदार / मार्केट / दुकान / ID<input id="cf-filter-search" type="search" placeholder="खोजें"></label></div><div class="toolbar"><button type="button" id="cf-export">CSV डाउनलोड</button><button type="button" id="cf-report-refresh">रिफ्रेश</button></div><p id="cf-report-count"></p><div id="cf-test-links" class="cf-table"></div></section><p id="cf-test-status" role="status"></p><div id="cf-order-session"></div></div>';
  } else if (route.startsWith('deposit-return/')) {
    const id=route.slice('deposit-return/'.length);
    const l=lease(id);
    if (!l || !l.deposit || l.deposit_returned_on) body='<p>यह सुरक्षा राशि वापसी के लिए उपलब्ध नहीं है।</p><a class="button" href="#tenants/deposits">← सुरक्षा राशि सूची</a>';
    else if (!depositReturnPasswords.has(id)) body='<a class="button" href="#tenants/deposits">← सुरक्षा राशि सूची</a><h2>वापसी की अनुमति</h2><form id="deposit-return-auth" data-id="'+escape(id)+'"><label>एडमिनिस्ट्रेटिव पासवर्ड<input type="password" name="password" minlength="8" maxlength="20" required autocomplete="current-password"></label><p class="error" role="alert"></p><button class="primary">पासवर्ड जाँचें</button></form>';
    else body='<a class="button" href="#tenants/deposits">← सुरक्षा राशि सूची</a><h2>सुरक्षा राशि वापसी दर्ज करें</h2><p>'+escape(tenantFor(l)?.name||l.tenant)+' · '+escape(shopLabel(shop(l.shop_id)))+' · '+money(l.deposit)+'</p>'+
      (!l.end_month?'<p>वापसी दर्ज करने पर इस दुकान का आवंटन समाप्त होगा। वापसी का महीना किराये का अंतिम महीना होगा। इस दुकान का शुरुआती बकाया और उस महीने तक का पूरा किराया जमा होना चाहिए।</p>':'')+
      action('print-return-form',id,'वापसी रसीद प्रिंट करें')+'<form id="deposit-return-form" data-id="'+escape(id)+'"><label>वापसी की तारीख<input type="date" name="returned_on" value="'+ledger.today+'" max="'+ledger.today+'" required></label><label>वापसी का विवरण<textarea name="description" maxlength="1000" rows="4" required placeholder="वापसी और किरायेदार की सहमति का विवरण"></textarea></label><label>हस्ताक्षरित रसीद संलग्न करें<input type="file" name="attachment" accept="image/jpeg,image/png,image/webp,application/pdf" required></label><p class="field-help">रसीद JPG, PNG, WebP या PDF हो सकती है। छोटी फ़ाइल चुनें, अधिकतम 180 KB।</p><p class="error" role="alert"></p><button class="primary">'+(l.end_month?'वापसी सेव करें':'वापसी सेव करें और दुकान खाली करें')+'</button></form>';
  } else if (route === 'deposits') {
    const records=ledger.leases.filter(l=>l.deposit>0||!l.end_month).map(l=>({l,t:tenantFor(l),s:shop(l.shop_id)}))
      .sort((a,b)=>compareShops(a.s,b.s));
    const held=records.reduce((sum,{l})=>sum+heldDeposit(l),0);
    body=toolbar('सुरक्षा राशि')+table(['किरायेदार','मार्केट','दुकान संख्या','शेष सुरक्षा राशि','स्थिति',''],records.map(({l,t,s})=>[
      escape(t?.name||l.tenant),escape(marketOf(s)?.name||'बिना मार्केट'),escape(s?shopNumber(s):'—'),money(heldDeposit(l)),
      depositStatus(l),
      action('deposit-details',l.id,'विवरण देखें','details')+' '+depositReceiptActions(l)+' '+(l.deposit_returned_on?action('cancel-deposit-return',l.id,'वापसी रद्द करें','edit'):l.deposit>0?action('return-deposit',l.id,'वापस करें','pay'):'')
    ]))+'<h2>कुल शेष सुरक्षा राशि · '+money(held)+'</h2>';
  } else if (route.startsWith('tenant/')) {
    const [tenantId, source] = route.slice(7).split('/');
    const tenant = ledger.tenants.find(t=>t.id===tenantId);
    body = source==='shops'
      ? '<a class="button" href="#shops">← दुकानें</a>'
      : source==='former' ? '<a class="button" href="#tenants/former">← पुराने किरायेदार</a>'
      : '<a class="button" href="#tenants">← किरायेदार</a>';
    if (tenant) {
      const hasActiveLease = ledger.leases.some(l=>l.tenant_id===tenant.id && (!l.end_month || l.end_month>=current));
      const statusAction = tenant.is_archived || (tenant.is_active && hasActiveLease) ? '' :
        action('tenant-status',tenant.id,tenant.is_active?'निष्क्रिय करें':'सक्रिय करें',tenant.is_active?'edit':'assign');
      body += toolbar(escape(tenant.name)+(tenant.is_archived?' · हटाए गए':''),tenant.is_archived?'':action('tenant',tenant.id,'विवरण संपादित करें')+
        (statusAction?' '+statusAction:'')+(!tenant.is_archived && !tenant.is_active && !hasActiveLease?' '+action('archive-tenant',tenant.id,'किरायेदार हटाएँ'):'')) +
        (tenant.has_photo?'<img width="144" src="/api/tenant-photo?id='+encodeURIComponent(tenant.id)+'" alt="किरायेदार की फ़ोटो">':'') + '<p>मोबाइल नंबर · '+escape(formatMobile(tenant.phone) || '—')+'</p>'+
        '<p>पिता का नाम · '+escape(tenant.father_name || '—')+'</p>'+
        '<p>पता · '+escape(tenant.address || '—')+'</p>'+
        '<p>व्यापार · '+escape(tenant.business || '—')+'</p>'+
        '<p>किरायेदार आईडी नंबर · '+escape(formatTenantId(tenant.tenant_id_number) || '—')+'</p>'+
        '<p>स्थिति · '+(tenant.is_active?'सक्रिय':'निष्क्रिय')+'</p>'+
        table(['दुकान','सुरक्षा राशि जमा','वापसी','किरायेदारी','रसीद',''],ledger.leases.filter(l=>l.tenant_id===tenant.id).sort(compareLeaseShops).map(l=>[
          escape(shopLabel(shop(l.shop_id))),money(l.deposit),
          l.deposit_returned_on ? showDate(l.deposit_returned_on) : l.deposit ? 'वापसी बाकी' : '—',
          l.end_month ? showMonth(l.end_month)+' तक' : 'जारी',
          (l.deposit>0&&l.deposit_receipt_number?escape(l.deposit_receipt_number)+' ':'')+(!l.end_month||l.deposit>0?depositReceiptActions(l):'—'),
          (l.deposit_returned_on ? action('cancel-deposit-return',l.id,'वापसी रद्द करें','edit')+' ' : '')+
          (!l.end_month ? vacateShopAction(l) : heldDeposit(l)>0 ? action('return-deposit',l.id,'सुरक्षा राशि वापस करें') : '')
        ]));
    }
  } else if (route === 'markets') {
    body = bazaarRegisterPanel();
  } else if (route === 'shop-markets') {
    body = toolbar('मार्केट',action('market','','मार्केट जोड़ें')) + table(['मार्केट','कुल दुकानें','किराये पर','आगे के लिए आवंटित','स्वयं उपयोग','खाली',''],activeMarkets().map(m=>{
      const shops = activeShops().filter(s=>s.market_id===m.id);
      const blocked = shops.filter(s=>s.is_blocked).length;
      const rentable = shops.filter(s=>!s.is_blocked);
      const rented = rentable.filter(s=>occupied(s.id)).length;
      const reserved = rentable.filter(s=>!occupied(s.id) && ledger.leases.some(l=>l.shop_id===s.id && l.start_month>current)).length;
      const canArchive = !blocked && !shops.some(s=>ledger.leases.some(l=>l.shop_id===s.id && (!l.end_month || l.end_month>=current)));
      return [escape(m.name),shops.length,rented,reserved,blocked,rentable.length-rented-reserved,
        action('open-market',m.id,'दुकानें देखें','shops')+' '+action('market',m.id,'मार्केट संपादित करें')+
        (canArchive?' '+action('archive-market',m.id,'मार्केट हटाएँ'):'')];
    }));
  } else if (route === 'shops') {
    const headers = ['मार्केट','दुकान','पता','स्थिति','आवंटित किरायेदार','चालू माह जमा / बाकी',''];
    const currentRentByLease = new Map(rentRows(current).map(row=>[row.l.id,row]));
    const rows = activeShops().filter(inMarket).sort(compareShops).map(s=>{
      const allocations = ledger.leases.filter(l=>l.shop_id===s.id);
      const currentLease = allocations.find(isOccupied);
      const nextLease = allocations.filter(l=>l.start_month>current).at(-1);
      const allocation = s.is_blocked ? null : currentLease || nextLease;
      const tenant = allocation ? tenantFor(allocation) : null;
      const status = s.is_blocked ? 'स्वयं उपयोग (ब्लॉक)' : currentLease ? 'किराये पर' : nextLease ? 'आगे के लिए आवंटित' : 'खाली';
      const tenantName = escape(tenant?.name || allocation?.tenant || '—');
      const tenantDetails = tenant
        ? '<a class="button action-details" href="#tenant/'+escape(tenant.id)+'/shops">'+tenantName+'</a>'
        : tenantName;
      const paymentLease = currentLease || nextLease;
      const currentRent = currentLease ? currentRentByLease.get(currentLease.id) : null;
      const pay = paymentLease ? ' '+action(tenant?.id?'tenant-payment':'payment',tenant?.id || paymentLease.id,currentRent && currentRent.balance<=0?'एडवांस जमा करें':'किराया जमा करें','pay') : '';
      const paidStatus = currentRent
        ? (currentRent.balance<=0?'पूरा जमा':money(currentRent.paid)+' जमा · '+money(Math.max(0,currentRent.balance))+' बाकी')
        : '—';
      const remove = !s.is_blocked && !allocations.some(l=>!l.end_month || l.end_month>=current)
        ? ' '+action('archive-shop',s.id,'दुकान हटाएँ') : '';
      return [escape(marketOf(s)?.name || '—'),escape(shopNumber(s)),escape(s.address),status,tenantDetails,paidStatus,
        action('shop',s.id,'संपादित करें')+remove+pay+(currentLease&&!currentLease.end_month&&!s.is_blocked?' '+vacateShopAction(currentLease):'')];
    });
    body = toolbar('दुकानें',marketPicker()+action('shop','','दुकान जोड़ें')) + table(headers,rows);
  } else if (route==='tenants' || ['defaulters','leases','deposits','former'].some(tab=>route==='tenants/'+tab)) {
    const receiptsByLease = new Map();
    for (const receipt of receiptRows()) {
      for (const leaseId of new Set(receipt.items.map(item=>item.lease_id))) {
        const items = receipt.items.filter(item=>item.lease_id===leaseId);
        if (!receiptsByLease.has(leaseId)) receiptsByLease.set(leaseId,[]);
        receiptsByLease.get(leaseId).push({...receipt,items,amount:items.reduce((sum,item)=>sum+item.amount,0)});
      }
    }
    const assignedMarkets = new Map();
    const formerLeases = [];
    for (const l of ledger.leases) {
      if (l.end_month && l.end_month<=current) {
        formerLeases.push(l);
        continue;
      }
      if (!assignedMarkets.has(l.tenant_id)) assignedMarkets.set(l.tenant_id,new Set());
      assignedMarkets.get(l.tenant_id).add(shop(l.shop_id)?.market_id || 'unassigned');
    }
    const dueMonths = new Set([current]);
    for (const l of ledger.leases) {
      const last = l.end_month && l.end_month<current ? l.end_month : current;
      const date = new Date(l.start_month+'-01T00:00:00Z');
      for (let key=l.start_month;key<=last;key=date.toISOString().slice(0,7)) {
        dueMonths.add(key);
        date.setUTCMonth(date.getUTCMonth()+1);
      }
    }
    if (!dueMonths.has(tenantDueMonth)) tenantDueMonth=current;
    const dueMonthOptions = [...dueMonths].sort().reverse().map(key=>
      '<option value="'+escape(key)+'"'+(key===tenantDueMonth?' selected':'')+'>'+showMonth(key)+'</option>'
    ).join('');
    const dueMonthPicker = '<label>बकाया स्थिति माह<select data-tenant-due-month>'+dueMonthOptions+'</select></label>';
    tenantDueRows = tenantOutstandingData(tenantDueMonth);
    const tenantDueTable = () => table(['क्र.','किरायेदार','मोबाइल नंबर','मार्केट और दुकानें','कुल बकाया',''],tenantDueRows.map((row,index)=>[
      String(index+1),escape(row.name),escape(formatMobile(row.phone)||'—'),
      row.shops.map(item=>escape(item.market)+' — दुकान '+escape(item.shop)+' ('+money(item.amount)+')').join('<br>'),
      money(row.total),
      action(row.id?'tenant-payment':'payment',row.id || row.leaseId,'किराया जमा करें','pay')+
      ' <button type="button" class="action-message" data-action="send-rent-reminder" data-id="'+escape(row.id||row.leaseId)+'" data-kind="'+(row.id?'tenant':'lease')+'">WhatsApp भेजें</button>'
    ]));
    const defaultersContent = toolbar('बकायेदार',dueMonthPicker+action('print-defaulters','','A4 PDF प्रिंट / डाउनलोड करें','print')+' '+
      (tenantDueRows.length?action('send-all-rent-reminders','','सभी को WhatsApp भेजें','message')+' ':'')+
      action('show-rent-reminder-report','','WhatsApp रिपोर्ट','message'))+
      '<p>चुने गए माह तक जिन किरायेदारों का किराया बाकी है, उनकी सूची।</p>'+tenantDueTable();
    const firstShop = new Map();
    for (const allocation of ledger.leases) {
      if (allocation.end_month && allocation.end_month<=current) continue;
      const assignedShop = shop(allocation.shop_id);
      if (!assignedShop || (tenantListMarket && (assignedShop.market_id || 'unassigned')!==tenantListMarket)) continue;
      const future = allocation.start_month>current;
      const previous = firstShop.get(allocation.tenant_id);
      if (!previous || (previous.future && !future) ||
          (previous.future===future && compareShops(assignedShop,previous.shop)<0)) {
        firstShop.set(allocation.tenant_id,{shop:assignedShop,future});
      }
    }
    const formerTenantIds = new Set(formerLeases.map(l=>l.tenant_id));
    const visibleTenants = ledger.tenants.filter(t=>!t.is_archived &&
      (!formerTenantIds.has(t.id) || assignedMarkets.has(t.id)) && (!tenantListMarket ||
      (tenantListMarket==='no-allocation' ? !assignedMarkets.has(t.id) : assignedMarkets.get(t.id)?.has(tenantListMarket))))
      .sort((a,b)=>{
        const first = firstShop.get(a.id);
        const second = firstShop.get(b.id);
        if (!first || !second) return Number(Boolean(second))-Number(Boolean(first));
        return compareShops(first.shop,second.shop);
      });
    const tenantMarketPicker = '<label>मार्केट<select id="tenant-list-market">'+marketOptions(tenantListMarket,true)+
      '<option value="no-allocation"'+(tenantListMarket==='no-allocation'?' selected':'')+'>बिना आवंटन</option></select></label>';
    const tenantListContent = toolbar('किरायेदार',tenantMarketPicker+action('tenant','','किरायेदार जोड़ें','add-tenant')+' '+action('lease','','आवंटन करें','assign')+' '+action('import-tenants','','Excel इम्पोर्ट','import')+' <a class="button action-template" href="/kirayedaar-import-template.xlsx?v=father1" download>Excel टेम्पलेट</a>') +
      table(['किरायेदार','पिता का नाम','मोबाइल नंबर','अभी किराये पर ली गई दुकानें',''],visibleTenants.map(t=>{
        const allocations = ledger.leases.filter(l=>l.tenant_id===t.id && (!l.end_month || l.end_month>current));
        const shops = new Set(allocations.map(l=>l.shop_id));
        const currentLease = allocations.find(isOccupied) || allocations[0];
        const hasActiveLease = ledger.leases.some(l=>l.tenant_id===t.id && (!l.end_month || l.end_month>=current));
        const pay = t.is_active && currentLease
          ? action('tenant-payment',t.id,'किराया जमा करें','pay') : '';
        const statusAction = t.is_active
          ? (hasActiveLease ? '' : action('tenant-status',t.id,'निष्क्रिय करें','edit'))
          : action('tenant-status',t.id,'सक्रिय करें','assign') +
            (hasActiveLease?'':' '+action('archive-tenant',t.id,'किरायेदार हटाएँ'));
        const tenancyActions = t.is_active
          ? ' '+action('lease',t.id,'आवंटन करें','assign')+
            (allocations.some(l=>!l.end_month)?' '+action('edit-allocation',t.id,'आवंटन संशोधित करें','edit'):'')+' '+pay
          : '';
        return [escape(t.name)+(t.is_active?'':' <span class="tenant-inactive">निष्क्रिय</span>'),escape(t.father_name || '—'),escape(formatMobile(t.phone)),
          allocations.filter(isOccupied).map(l=>shop(l.shop_id)).sort(compareShops).map(s=>escape(shopLabel(s))).join('<br>') || '—',
          '<a class="button action-details" href="#tenant/'+escape(t.id)+'">विवरण</a> '+statusAction+tenancyActions];
      }));
    const formerContent = toolbar('पुराने किरायेदार')+
      table(['किरायेदार','मोबाइल नंबर','खाली की गई दुकान','अंतिम किराया माह','सुरक्षा राशि','स्थिति',''],formerLeases
        .sort((a,b)=>b.end_month.localeCompare(a.end_month)||compareLeaseShops(a,b)).map(l=>{
          const t=tenantFor(l);
          return [escape(t?.name||l.tenant),escape(formatMobile(t?.phone||l.phone)||'—'),
            escape(shopLabel(shop(l.shop_id))),showMonth(l.end_month),depositStatus(l),
            assignedMarkets.has(l.tenant_id)?'अन्य दुकानें आवंटित हैं':'सभी आवंटन समाप्त',
            t?'<a class="button action-details" href="#tenant/'+escape(t.id)+'/former">विवरण</a>'+
              (assignedMarkets.has(t.id)?'':' '+action('delete-former-tenant',t.id,'पूरा रिकॉर्ड हटाएँ')):'—'];
        }));
    const tenancyLeases=shopFilterLeases(ledger.leases,tenancyShopFilter);
    const tenancyControls='<div class="shop-filter-row">'+shopFilterControls('tenancy',tenancyShopFilter,tenancyLeases)+'</div>';
    const tenancyRecordContent = toolbar('किरायेदारी का रिकॉर्ड',tenancyControls) + table(['दुकान','किरायेदार','फ़ोन','मासिक किराया','शुरुआती माह','अंतिम माह','जमा भुगतान',''],tenancyLeases
      .filter(l=>!tenancyShopFilter.shopId || l.shop_id===tenancyShopFilter.shopId)
      .sort(compareLeaseShops).map(l=>[
      escape(shopLabel(shop(l.shop_id))),escape(tenantFor(l)?.name ?? l.tenant),escape(tenantFor(l)?.phone ?? l.phone),money(l.rent),showMonth(l.start_month),
      l.end_month ? showMonth(l.end_month) : 'जारी',tenancyPayments(receiptsByLease.get(l.id) || []),'<a class="button action-details" href="#tenant/'+escape(l.tenant_id)+'">किरायेदार विवरण</a>'
    ]));
    const depositLeases=shopFilterLeases(ledger.leases.filter(l=>l.deposit>0||!l.end_month),depositShopFilter);
    const depositRecords=depositLeases.filter(l=>!depositShopFilter.shopId || l.shop_id===depositShopFilter.shopId)
      .map(l=>({l,t:tenantFor(l),s:shop(l.shop_id)}))
      .sort((a,b)=>compareShops(a.s,b.s));
    const heldDeposits=depositRecords.reduce((sum,{l})=>sum+heldDeposit(l),0);
    const depositControls='<div class="shop-filter-row">'+shopFilterControls('deposit',depositShopFilter,depositLeases)+'</div>';
    const depositContent=toolbar('सुरक्षा राशि',depositControls)+table(['किरायेदार','मार्केट','दुकान संख्या','शेष सुरक्षा राशि','स्थिति',''],depositRecords.map(({l,t,s})=>[
      escape(t?.name||l.tenant),escape(marketOf(s)?.name||'बिना मार्केट'),escape(s?shopNumber(s):'—'),money(heldDeposit(l)),
      depositStatus(l),
      action('deposit-details',l.id,'विवरण देखें','details')+' '+depositReceiptActions(l)+' '+(l.deposit_returned_on?action('cancel-deposit-return',l.id,'वापसी रद्द करें','edit'):l.deposit>0?action('return-deposit',l.id,'वापस करें','pay'):'')
    ]))+'<h2>कुल शेष सुरक्षा राशि · '+money(heldDeposits)+'</h2>';
    body = '<section class="tenant-tab-panel"'+(tenantTab==='tenants'?'':' hidden')+'>'+tenantListContent+'</section>'+
      '<section class="tenant-tab-panel"'+(tenantTab==='defaulters'?'':' hidden')+'>'+defaultersContent+'</section>'+
      '<section class="tenant-tab-panel"'+(tenantTab==='leases'?'':' hidden')+'>'+tenancyRecordContent+'</section>'+
      '<section class="tenant-tab-panel"'+(tenantTab==='deposits'?'':' hidden')+'>'+depositContent+'</section>'+
      '<section class="tenant-tab-panel"'+(tenantTab==='former'?'':' hidden')+'>'+formerContent+'</section>';
  } else if (route === 'rent') {
    const rentLeases=shopFilterLeases(ledger.leases,rentShopFilter);
    const inRentShop=l=>matchesMarket(shop(l.shop_id),rentShopFilter.market) &&
      (!rentShopFilter.shopId || l.shop_id===rentShopFilter.shopId);
    const tenantIds=[...new Set(rentLeases.filter(inRentShop).sort(compareLeaseShops).map(l=>l.tenant_id))];
    const tenants=new Map(ledger.tenants.map(t=>[t.id,t]));
    const months = new Set([current,month]);
    for (const l of ledger.leases) {
      const date = new Date(l.start_month+'-01T00:00:00Z');
      const limit = new Date(Math.max(date.getTime(),Date.parse(current+'-01')));
      limit.setUTCMonth(limit.getUTCMonth()+12);
      const last = l.end_month || limit.toISOString().slice(0,7);
      for (let key=l.start_month;key<=last;key=date.toISOString().slice(0,7)) {
        months.add(key);
        date.setUTCMonth(date.getUTCMonth()+1);
      }
    }
    const monthOptions = [...months].sort().reverse().map(key=>
      '<option value="'+escape(key)+'"'+(key===month?' selected':'')+'>'+showMonth(key)+'</option>'
    ).join('');
    const tenantOptions = tenantIds.map(id=>tenants.get(id)).filter(Boolean).map(t=>
      '<option value="'+escape(t.id)+'">'+escape(t.name+(t.phone?' · '+formatMobile(t.phone):''))+'</option>'
    ).join('');
    body = '<form id="rent-tenant-form" class="shop-filter-row">'+shopFilterControls('rent-tenant',rentShopFilter,rentLeases,'मार्केट चुनें')+
      '<label>किरायेदार चुनें<select name="tenant_id" required>'+
      '<option value="">किरायेदार चुनें</option>'+tenantOptions+'</select></label>'+
      '<button class="action-pay" type="submit">किराया जमा करें</button></form>'+
      '<hr>'+toolbar('मासिक किराया','<label>किराये का महीना<select id="month">'+monthOptions+'</select></label>') +
      table(['दुकान','किरायेदार','किराया','जमा','बाकी',''],rentRows(month).filter(({l})=>inRentShop(l)).map(({l,paid,balance})=>[
        escape(shopLabel(shop(l.shop_id))),escape(tenantFor(l)?.name ?? l.tenant),money(l.rent),money(paid),money(balance),
        (balance>0?action(tenantFor(l)?.id?'tenant-payment':'payment',tenantFor(l)?.id || l.id,'किराया जमा करें','pay'):'पूरा जमा '+action(tenantFor(l)?.id?'tenant-payment':'payment',tenantFor(l)?.id || l.id,'एडवांस जमा करें','pay'))+receiptActionFor(l.id,month)
      ]));
    body += toolbar('शुरुआती बकाया') + table(['दुकान','किरायेदार','शुरुआत में दर्ज रकम','जमा','अब बाकी',''],
      openingRows().filter(({l})=>inRentShop(l)).map(({l,paid,balance})=>[
        escape(shopLabel(shop(l.shop_id))),escape(tenantFor(l)?.name ?? l.tenant),money(l.opening),money(paid),money(balance),
        (balance>0?action(tenantFor(l)?.id?'tenant-payment':'opening-payment',tenantFor(l)?.id || l.id,'सभी दुकानों का बकाया जमा करें','pay'):'पूरा जमा')+receiptActionFor(l.id,'opening')
      ]));
  } else if (route === 'receipts') {
    const itemInMarket = item=>inMarket(shop(lease(item.lease_id).shop_id));
    const matchingReceipts = receiptRows()
      .filter(p=>p.items.some(itemInMarket))
      .filter(p=>receiptDateTo
        ? (!receiptDateFrom || p.paid_on>=receiptDateFrom) && p.paid_on<=receiptDateTo
        : !receiptDateFrom || p.paid_on===receiptDateFrom);
    const receiptMonths = [...new Set(matchingReceipts.flatMap(p=>p.items.filter(itemInMarket).map(item=>item.month)))]
      .sort((a,b)=>a==='opening'?1:b==='opening'?-1:b.localeCompare(a));
    if (!receiptMonths.includes(receiptMonthFilter)) receiptMonthFilter='';
    const receiptControls = marketPicker()+
      '<label>जमा तारीख़<input id="receipt-date-from" type="date" value="'+escape(receiptDateFrom)+'"></label>'+
      '<label>तक (वैकल्पिक)<input id="receipt-date-to" type="date" min="'+escape(receiptDateFrom)+'" value="'+escape(receiptDateTo)+'"></label>'+
      '<label>किराये का महीना<select id="receipt-month-filter"><option value="">सभी महीने</option>'+
      receiptMonths.map(value=>'<option value="'+escape(value)+'"'+(receiptMonthFilter===value?' selected':'')+'>'+
        (value==='opening'?'शुरुआती बकाया':showMonth(value))+'</option>').join('')+'</select></label>'+
      '<label>क्रम<select id="receipt-sort-direction"><option value="desc"'+(receiptSortDirection==='desc'?' selected':'')+'>नवीनतम पहले</option>'+
      '<option value="asc"'+(receiptSortDirection==='asc'?' selected':'')+'>पुराने पहले</option></select></label>';
    const receipts = matchingReceipts
      .filter(p=>!receiptMonthFilter || p.items.some(item=>itemInMarket(item) && item.month===receiptMonthFilter))
      .sort((a,b)=>receiptSortDirection==='asc' ? a.paid_on.localeCompare(b.paid_on) : b.paid_on.localeCompare(a.paid_on));
    body = '<h2>किराये की रसीदें</h2><div class="receipt-filters">'+receiptControls+'</div>' + table(['भुगतान की तारीख','दुकान','किरायेदार','किराये का महीना','राशि','भुगतान का तरीका','ट्रांज़ैक्शन आईडी','रसीद नंबर',''],receipts.map(p=>[
      showDate(p.paid_on),[...new Set(p.items.map(item=>escape(shopLabel(shop(lease(item.lease_id).shop_id)))))].join('<br>'),escape(lease(p.lease_id).tenant),
      p.items.map(paymentPeriod).join(' · '),money(p.amount),escape(methods[p.method]),escape(p.transaction_id || '—'),escape(p.receipt_number || '—'),action('edit-receipt',p.id,'रसीद संपादित करें','edit')+' '+action('print',p.id,'रसीद देखें / प्रिंट करें')
    ]));
  } else {
    const metrics = [...collectionMetrics(current),
      ['पिछले महीनों का बकाया',overdue()],['इस महीने का बाकी किराया',rentRows(current).reduce((sum,r)=>sum+r.balance,0)]];
    const blocked = activeShops().filter(s=>s.is_blocked).length;
    const rentable = activeShops().filter(s=>!s.is_blocked);
    const rented = rentable.filter(s=>occupied(s.id)).length;
    const reserved = rentable.filter(s=>!occupied(s.id) && ledger.leases.some(l=>l.shop_id===s.id && l.start_month>current)).length;
    const monthRent = rentRows(current);
    const advance = ledger.payments.filter(p=>p.month!=='opening' && p.month>current).reduce((sum,p)=>sum+p.amount,0);
    const counts = new Intl.NumberFormat('hi-IN');
    const charts = chartPanel('मार्केट और दुकानें · '+counts.format(activeMarkets().length)+' मार्केट',[
      ['किराये पर',rented,'#34d399'],['खाली',rentable.length-rented-reserved,'#60a5fa'],
      ['आगे के लिए आवंटित',reserved,'#fbbf24'],['स्वयं उपयोग',blocked,'#a78bfa']
    ],value=>counts.format(value)) +
    chartPanel('चालू महीना · '+showMonth(current),[
      ['किराया जमा',monthRent.reduce((sum,row)=>sum+row.paid,0),'#34d399'],
      ['किराया बाकी',monthRent.reduce((sum,row)=>sum+row.balance,0),'#fb7185']
    ],money) +
    chartPanel('बकाया और एडवांस',[
      ['पुराना बकाया',Math.max(0,overdue()),'#fb7185'],
      ['चालू माह बकाया',Math.max(0,monthRent.reduce((sum,row)=>sum+Math.max(0,row.balance),0)),'#fbbf24'],
      ['कुल एडवांस',advance,'#60a5fa']
    ],money);
    const cards = [['किरायेदार प्रबंधन','किरायेदार जोड़ें, आवंटन करें, संदेश भेजें','♙','tenants'],
      ['मासिक किराया','किराया जमा करें और बकाया देखें','₹','rent'],['किराये की रसीदें','भुगतान देखें और रसीद प्रिंट करें','▤','receipts']];
    root.innerHTML = '<section class="panel">'+toolbar('किराये का सारांश',action('dashboard-payment','','किराया जमा करें','pay'))+'<div class="metrics">'+
      renderMetrics(metrics)+'</div></section>'+
      '<div class="rent-charts">'+charts+'</div>'+
      '<div class="grid dashboard-grid"><section class="card"><span class="icon" aria-hidden="true">▦</span><h2>मार्केट और दुकानें</h2>'+
      '<nav class="catalog-tabs" aria-label="मार्केट और दुकानें"><a class="button" href="#shop-markets">मार्केट <strong>'+activeMarkets().length+'</strong></a>'+
      '<a class="button" href="#shops">दुकानें <strong>'+activeShops().length+'</strong></a></nav></section>'+cards.map(([title,description,icon,target])=>'<a class="card" href="#'+target+'"><span class="icon" aria-hidden="true">'+icon+'</span><h2>'+title+'</h2><p>'+description+'</p></a>').join('')+
      '</div>'+rentDailyCollections();
    return;
  }
  const isMarketPage = route==='markets';
  const pageHeader = isMarketPage
    ? '<section class="panel market-summary">'+toolbar('बाज़ार का सारांश')+
      '<div id="bazaar-quick-summary">'+bazaarSummaryContent(bazaarSummary,bazaarRange??defaultBazaarRange())+'</div></section>'
    : '';
  root.innerHTML = pageHeader+(isMarketPage ? body : '<section class="panel">'+body+'</section>');
  if(route==='online-payments'){
    const status=root.querySelector('#cf-test-status'),list=root.querySelector('#cf-test-links'),session=root.querySelector('#cf-order-session');
    let busy=false,rows=[],cursor=0,displayedQr=null,totals=[];
    const pendingStates=['ACTIVE','PENDING','NOT_PAID','VERIFY_PENDING','PARTIALLY_PAID','CREATING'];
    const failedStates=['FAILED','EXPIRED','CANCELLED','TERMINATED','AMOUNT_MISMATCH','USER_DROPPED'];
    const group=state=>state==='PAID'?'PAID':pendingStates.includes(state)?'pending':failedStates.includes(state)?'failed':'other';
    const selectTab=tab=>{for(const [key,id] of [['summary','cf-summary'],['report','cf-report'],['test','cf-testing']])root.querySelector('#'+id).hidden=key!==tab;root.querySelectorAll('[data-cf-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.cfTab===tab)));};
    root.querySelectorAll('[data-cf-tab]').forEach(b=>b.onclick=()=>selectTab(b.dataset.cfTab));
    selectTab(requestedRoute==='cashfree-test'?'test':'summary');
    const safeUrl=value=>{try{const u=new URL(value);return u.protocol==='https:'&&(/(^|\.)cashfree\.com$/.test(u.hostname)||/(^|\.)cashfreelink\.com$/.test(u.hostname))?u.href:'';}catch{return '';}};
    const snapshot=row=>{try{return JSON.parse(row.rent_snapshot||'null');}catch{return null;}};
    const showQr=result=>{
      if(!/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(result.qr_image||'')||Date.parse(result.expires_at)<=Date.now())throw new Error('QR अमान्य है या समय समाप्त हो गया।');
      displayedQr={id:result.id,expires_at:result.expires_at};
      session.innerHTML='<h3>Sandbox UPI QR — वास्तविक भुगतान नहीं</h3><p><strong>'+money(result.amount)+'</strong></p><p>टेस्ट Order: '+escape(result.id)+'</p><p><img id="cf-qr-image" alt="Cashfree sandbox UPI QR" width="260" height="260" class="cashfree-qr-image"></p><p>स्क्रीन पर दिखाने की सीमा: '+escape(new Date(result.expires_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))+' IST (Cashfree की वास्तविक वैधता अलग हो सकती है)</p><a id="cf-qr-download" class="button" download="sandbox-upi-qr.png">QR डाउनलोड</a><div class="toolbar"><button type="button" data-cf-sim="SUCCESS">टेस्ट सफल</button> <button type="button" data-cf-sim="PENDING">टेस्ट लंबित</button> <button type="button" data-cf-sim="FAILED">टेस्ट असफल</button></div><p>केवल Cashfree Sandbox टेस्ट के लिए; वास्तविक UPI भुगतान न करें।</p>';
      const qrUrl='/api/cashfree-sandbox?qr_image='+encodeURIComponent(result.id);
      const qrElement=session.querySelector('#cf-qr-image');
      qrElement.onerror=()=>{if(qrElement.isConnected)status.textContent='QR चित्र लोड नहीं हुआ। समय सीमा और लॉगिन जाँचें, या QR डाउनलोड करें।';};
      qrElement.src=qrUrl;session.querySelector('#cf-qr-download').href=result.qr_image;
      session.querySelectorAll('[data-cf-sim]').forEach(button=>button.onclick=()=>run({action:'simulate-qr',id:result.id,payment_status:button.dataset.cfSim}));
    };
    const preview=row=>{
      displayedQr=null;
      const rent=snapshot(row);if(!rent)return;
      const paid=row.status==='PAID'&&row.simulated_paid_at;
      const msg='SANDBOX — केवल परीक्षण\nप्रिय '+rent.name+', '+(paid?'टेस्ट भुगतान सफल। टेस्ट रसीद: '+row.id:'कुल बकाया '+money(row.amount)+'। टेस्ट भुगतान लिंक: '+safeUrl(row.url))+'\nवास्तविक किराया जमा नहीं हुआ है।';
      session.innerHTML='<h3>'+(paid?'टेस्ट रसीद — वास्तविक रसीद नहीं':'टेस्ट भुगतान संदेश')+'</h3><p>'+escape(rent.name)+' · '+money(row.amount)+'</p>'+table(['मार्केट / दुकान','माह','राशि'],rent.items.map(x=>[escape(x.market+' / '+x.shop),escape(x.month==='opening'?'शुरुआती बकाया':showMonth(x.month)),money(x.amount)]))+
      '<p>टेस्ट ID: '+escape(row.id)+'</p>'+(paid?'<p>सत्यापित टेस्ट भुगतान: '+escape(row.simulated_paid_at)+'</p>':'')+'<label>WhatsApp ड्राफ्ट<textarea readonly id="cf-wa-draft">'+escape(msg)+'</textarea></label><button type="button" id="cf-copy-draft">संदेश कॉपी करें</button> '+(paid?'<button type="button" id="cf-print-test">टेस्ट रसीद PDF / प्रिंट</button>':'');
      session.querySelector('#cf-copy-draft').onclick=async()=>{try{await navigator.clipboard.writeText(msg);status.textContent='टेस्ट ड्राफ्ट कॉपी हुआ; कोई संदेश नहीं भेजा गया।';}catch{session.querySelector('#cf-wa-draft').select();}};
      const print=session.querySelector('#cf-print-test');
      if(print)print.onclick=()=>{const w=window.open('','_blank');if(!w){status.textContent='प्रिंट के लिए popup की अनुमति दें।';return;}w.document.title='SANDBOX TEST RECEIPT';const h=w.document.createElement('h2');h.textContent='SANDBOX — वास्तविक रसीद नहीं';w.document.body.append(h);const pre=w.document.createElement('pre');pre.style.whiteSpace='pre-wrap';pre.style.fontFamily='sans-serif';pre.textContent=msg+'\n\n'+rent.items.map(x=>x.market+' / '+x.shop+' | '+x.month+' | '+money(x.amount)).join('\n');w.document.body.append(pre);w.print();};
    };
    const renderSummary=()=>{const total=totals.reduce((a,x)=>a+Number(x.count),0),amount=totals.reduce((a,x)=>a+Number(x.amount),0);const cards=[['कुल टेस्ट अनुरोध',total,amount,'all'],...['PAID','pending','failed','other'].map((key,i)=>{const items=totals.filter(x=>group(x.status)===key);return [['सफल भुगतान','लंबित भुगतान','असफल / समाप्त','अन्य स्थिति'][i],items.reduce((a,x)=>a+Number(x.count),0),items.reduce((a,x)=>a+Number(x.amount),0),key];})];root.querySelector('#cf-metrics').innerHTML=cards.map(([label,count,value,key])=>'<article class="cf-stat cf-'+key+'"><small>'+escape(label)+'</small><strong>'+money(value)+'</strong><span>'+count+' अनुरोध</span></article>').join('');root.querySelector('#cf-last-update').textContent='रिपोर्ट अपडेट: '+new Date().toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST';};
    const localDate=value=>{const date=new Date(value);return Number.isFinite(date.getTime())?new Date(date.getTime()+19800000).toISOString().slice(0,10):'';};
    const filtered=()=>{const from=root.querySelector('#cf-date-from').value,to=root.querySelector('#cf-date-to').value,state=root.querySelector('#cf-filter-status').value,type=root.querySelector('#cf-filter-type').value,q=root.querySelector('#cf-filter-search').value.trim().toLowerCase();return rows.filter(row=>{const date=localDate(row.created_at),rent=snapshot(row);const search=[row.id,row.cf_payment_id,rent?.name,...(rent?.items||[]).flatMap(x=>[x.market,x.shop])].join(' ').toLowerCase();return (!from||date>=from)&&(!to||date<=to)&&(!state||group(row.status)===state)&&(!type||row.payment_type===type)&&(!q||search.includes(q));});};
    const renderReport=()=>{const visible=filtered();root.querySelector('#cf-report-count').textContent=visible.length+' / '+rows.length+' रिकॉर्ड (नवीनतम अधिकतम 1,000)';
      list.innerHTML=table(['तारीख','टेस्ट ID / किरायेदार','मार्केट / दुकान','प्रकार','राशि','स्थिति','लिंक / रसीद'],visible.map(row=>{
        const url=safeUrl(row.url),rent=snapshot(row);
        return [escape(localDate(row.created_at).split('-').reverse().join('/')),escape(row.id)+(rent?'<br>'+escape(rent.name):'')+(row.cf_payment_id?'<br>CF: '+escape(row.cf_payment_id):''),escape([...new Set((rent?.items||[]).map(x=>x.market+' / '+x.shop))].join(', ')||'—'),escape(row.payment_type||'—'),money(row.amount),'<span class="cf-status cf-'+group(row.status)+'">'+escape(row.status)+'</span>',(url&&row.status!=='PAID'?'<a target="_blank" rel="noopener noreferrer" href="'+escape(url)+'">टेस्ट भुगतान</a> ':'')+'<button type="button" data-cf-status="'+escape(row.id)+'">स्थिति जाँचें</button> '+(row.qr_expires_at&&Date.parse(row.qr_expires_at)>Date.now()&&['ACTIVE','PENDING','NOT_PAID','VERIFY_PENDING'].includes(row.status)?'<button type="button" data-cf-qr="'+escape(row.id)+'">QR देखें</button> ':'')+(rent?'<button type="button" data-cf-preview="'+escape(row.id)+'">'+(row.simulated_paid_at?'टेस्ट रसीद':'WhatsApp ड्राफ्ट')+'</button>':'')];}));
      list.querySelectorAll('[data-cf-status]').forEach(b=>b.onclick=()=>run({action:'status',id:b.dataset.cfStatus}));
      list.querySelectorAll('[data-cf-qr]').forEach(b=>b.onclick=()=>run({action:'get-qr',id:b.dataset.cfQr}));
      list.querySelectorAll('[data-cf-preview]').forEach(b=>b.onclick=()=>preview(rows.find(row=>row.id===b.dataset.cfPreview)));
    };
    const refresh=async()=>{const result=await api('cashfree-sandbox');if(!list.isConnected)return;rows=result.links;totals=result.totals||[];if(displayedQr){const row=rows.find(x=>x.id===displayedQr.id);if(Date.parse(displayedQr.expires_at)<=Date.now()||row?.status==='PAID'){displayedQr=null;if(row?.simulated_paid_at)preview(row);else session.textContent=row?.status==='PAID'?'टेस्ट भुगतान सफल — PAID':'QR की समय सीमा समाप्त।';}}renderSummary();renderReport();};
    for(const id of ['cf-date-from','cf-date-to','cf-filter-status','cf-filter-type','cf-filter-search'])root.querySelector('#'+id).addEventListener('input',renderReport);
    root.querySelector('#cf-report-refresh').onclick=()=>refresh().catch(e=>status.textContent=e.message);
    root.querySelector('#cf-export').onclick=()=>{const cell=v=>{let t=String(v??'');if(/^[=+@\-\t\r\n]/.test(t))t="'"+t;return '"'+t.replaceAll('"','""')+'"';};const data=[['Date','Test ID','Tenant','Market / Shop','Type','Amount INR','Status','Cashfree Payment ID'],...filtered().map(row=>{const rent=snapshot(row);return [localDate(row.created_at),row.id,rent?.name,[...new Set((rent?.items||[]).map(x=>x.market+' / '+x.shop))].join('; '),row.payment_type,row.amount/100,row.status,row.cf_payment_id];})].map(row=>row.map(cell).join(',')).join('\r\n');const url=URL.createObjectURL(new Blob(['\ufeff'+data],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='cashfree-sandbox-report.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
    const run=async data=>{if(busy)return;busy=true;status.textContent='Cashfree से संपर्क…';try{const result=await api('cashfree-sandbox',data);if(!list.isConnected)return;status.textContent=result.qr_error?'QR उपलब्ध नहीं: '+result.qr_error+(result.qr_error.includes('HTTP 403')?' — Cashfree S2S अनुमति जाँचें।':''):'टेस्ट स्थिति: '+(result.status||'OK');if(result.qr_image)showQr(result);if(result.payment_session_id){displayedQr=null;session.innerHTML='<p><strong>Payment Session ID</strong></p><input readonly id="cf-session-id" value="'+escape(result.payment_session_id)+'"><button type="button" id="cf-copy-session">कॉपी करें</button>';session.querySelector('#cf-copy-session').onclick=async()=>{try{await navigator.clipboard.writeText(result.payment_session_id);}catch{session.querySelector('#cf-session-id').select();}};}await refresh();if(data.action==='create-rent'){const row=rows.find(x=>x.id===result.id);if(row)preview(row);}}catch(e){status.textContent=e.message;}finally{busy=false;}};
    root.querySelector('#cf-test-one').onclick=()=>run({action:'create-order',amount:100});
    root.querySelector('#cf-test-ten').onclick=()=>run({action:'create-order',amount:1000});
    root.querySelector('#cf-link-one').onclick=()=>run({action:'create',amount:100});
    root.querySelector('#cf-qr-one').onclick=()=>run({action:'create-test-qr'});
    const createRent=action=>{const opt=root.querySelector('#cf-rent-target').selectedOptions[0];if(!opt?.value){status.textContent='किरायेदार चुनें।';return;}const [kind,id]=opt.value.split('/');run({action,kind,id,as_of:ledger.today.slice(0,7),expected_amount:Number(opt.dataset.amount)});};
    root.querySelector('#cf-rent-create').onclick=()=>createRent('create-rent');
    root.querySelector('#cf-rent-qr').onclick=()=>createRent('create-rent-qr');
    root.querySelector('#cf-test-refresh').onclick=()=>{selectTab('report');refresh().catch(e=>status.textContent=e.message);};
    refresh().catch(e=>status.textContent=e.message);
    const timer=setInterval(async()=>{if(!list.isConnected){clearInterval(timer);return;}if(busy||document.hidden)return;busy=true;try{const pending=rows.filter(r=>['ACTIVE','PENDING','NOT_PAID','VERIFY_PENDING','PARTIALLY_PAID'].includes(r.status));if(pending.length){const row=pending[cursor++%pending.length];await api('cashfree-sandbox',{action:'status',id:row.id});}await refresh();}catch(e){status.textContent='ऑटो जाँच: '+e.message;}finally{busy=false;}},20000);
  }
  if (route==='markets') bindBazaarRegister();
  document.querySelector('#deposit-return-auth')?.addEventListener('submit',event=>submit(event,async ({password})=>{
    const id=event.currentTarget.dataset.id;
    await api('verify-admin',{password});
    depositReturnPasswords.set(id,password);
    render();
  }));
  document.querySelector('#deposit-return-form')?.addEventListener('submit',event=>submit(event,async values=>{
    const id=event.currentTarget.dataset.id;
    const file=values.attachment;
    if (!file?.size) throw new Error('हस्ताक्षरित वापसी रसीद की फ़ाइल चुनें।');
    let attachmentData;
    let attachmentName=file.name;
    if (file.type==='application/pdf') {
      if (file.size>180000) throw new Error('PDF फ़ाइल 180 KB से छोटी रखें।');
      attachmentData=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('फ़ाइल पढ़ी नहीं जा सकी।'));reader.readAsDataURL(file);});
    } else {
      const jpeg=await tenantPhoto(file);
      attachmentData='data:image/jpeg;base64,'+jpeg;
    }
    await api('return-deposit',{id,password:depositReturnPasswords.get(id),returned_on:values.returned_on,description:values.description,attachment_data:attachmentData,attachment_name:attachmentName});
    depositReturnPasswords.delete(id);
    location.hash='tenants/deposits';
    await load();
  }));
  for (const [prefix,filter] of [['rent-tenant',rentShopFilter],['tenancy',tenancyShopFilter],['deposit',depositShopFilter]]) {
    for (const [suffix,field] of [['market','market'],['shop','shopId']]) {
      const selector='#'+prefix+'-'+suffix;
      document.querySelector(selector)?.addEventListener('change',event=>{
        filter[field]=event.target.value;
        if (field==='market') filter.shopId='';
        render();
        document.querySelector(selector)?.focus();
      });
    }
  }
  document.querySelector('#rent-tenant-form')?.addEventListener('submit',event=>{
    event.preventDefault();
    openTenantPayment('tenant-payment',new FormData(event.currentTarget).get('tenant_id'),rentShopFilter.shopId);
  });
  document.querySelectorAll('[data-tenant-due-month]').forEach(select=>select.addEventListener('change',event=>{
    if (!event.target.value) return;
    tenantDueMonth=event.target.value;
    render();
    document.querySelector('[data-tenant-due-month]')?.focus();
  }));
  document.querySelector('#tenant-list-market')?.addEventListener('change',event=>{
    tenantListMarket=event.target.value;
    render();
    document.querySelector('#tenant-list-market')?.focus();
  });
  document.querySelector('#market-filter')?.addEventListener('change',event=>{marketFilter=event.target.value;render();});
  document.querySelector('#receipt-date-from')?.addEventListener('change',event=>{
    receiptDateFrom=event.target.value;
    if (receiptDateTo && receiptDateTo<receiptDateFrom) receiptDateTo='';
    render();
    document.querySelector('#receipt-date-from')?.focus();
  });
  document.querySelector('#receipt-date-to')?.addEventListener('change',event=>{
    if (event.target.value && event.target.value<receiptDateFrom) {
      event.target.value=receiptDateTo;
      return;
    }
    receiptDateTo=event.target.value;
    render();
    document.querySelector('#receipt-date-to')?.focus();
  });
  document.querySelector('#receipt-month-filter')?.addEventListener('change',event=>{
    receiptMonthFilter=event.target.value;
    render();
    document.querySelector('#receipt-month-filter')?.focus();
  });
  document.querySelector('#receipt-sort-direction')?.addEventListener('change',event=>{
    receiptSortDirection=event.target.value;
    render();
    document.querySelector('#receipt-sort-direction')?.focus();
  });
  document.querySelector('#month')?.addEventListener('change',event=>{
    if (event.target.validity.valid && event.target.value) {month=event.target.value;render();}
  });
}
async function submit(event,save) {
  event.preventDefault();
  const form=event.currentTarget;
  const buttons=[...form.querySelectorAll('button[type=submit]:enabled,button:not([type]):enabled')];
  const error=form.querySelector('.error');
  error.textContent='';
  buttons.forEach(button=>button.disabled=true);
  try {await save(Object.fromEntries(new FormData(form)));}
  catch (failure) {error.textContent=failure instanceof TypeError ? 'इंटरनेट कनेक्शन जाँचकर फिर कोशिश करें।' : failure.message;}
  finally {buttons.forEach(button=>button.disabled=false);}
}
function dialog(title,fields,route,convert,button='सेव करें',afterSave) {
  modal.innerHTML='<h2>'+title+'</h2><form>'+fields+'<p class="error" role="alert"></p>'+
    '<div class="toolbar"><button type="button" id="cancel">रद्द करें</button><button class="primary" type="submit">'+button+'</button></div></form>';
  modal.querySelector('#cancel').onclick=()=>modal.close();
  modal.querySelector('form').onsubmit=event=>submit(event,async values=>{
    const result=await api(route,await convert(values,event.submitter));
    modal.close();
    await load();
    afterSave?.(result);
  });
  modal.showModal();
}
async function tenantPhoto(file) {
  if (file.size>25*1024*1024) throw new Error('25 MB तक की फ़ोटो चुनें।');
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error('यह फ़ोटो नहीं खुली। दूसरी फ़ोटो चुनें।'); }
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,720/Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    for (const quality of [0.82,0.65,0.45,0.25]) {
      const jpeg = canvas.toDataURL('image/jpeg',quality).split(',')[1];
      if (jpeg?.length<=240000) return jpeg;
    }
    throw new Error('छोटी फ़ोटो चुनें।');
  } finally { bitmap.close(); }
}
const minor = value => Math.round(Number(value)*100);
function openDepositReceiptForm(id) {
    const l=lease(id);
    if(!l||(!l.deposit&&(l.end_month||l.deposit_returned_on)))return;
    const old=l.deposit>0&&!l.deposit_method;
    const locked=Boolean(l.deposit_returned_on);
    dialog(old?'पुरानी सुरक्षा राशि की रसीद जोड़ें':l.deposit_method?'सुरक्षा राशि रसीद सुधारें':'सुरक्षा राशि जमा करें',
      '<p>'+escape(tenantFor(l)?.name||l.tenant)+' · '+escape(shopLabel(shop(l.shop_id)))+'</p>'+
      (old?'<p>यह रसीद मौजूदा जमा रिकॉर्ड को अपडेट करेगी।</p>':'')+
      (locked?'<p>लौटाई हुई राशि सुधारने के लिए पहले वापसी रद्द करें और सुधार के बाद वापसी दोबारा दर्ज करें।</p>':'')+
      '<label>रसीद नंबर<input name="receipt_number" maxlength="120" required value="'+escape(l.deposit_receipt_number&&!/^SD-[a-f0-9-]{36}$/i.test(l.deposit_receipt_number)?l.deposit_receipt_number:'')+'"></label>'+
      '<label>जमा तारीख<input type="date" name="paid_on" max="'+ledger.today+'" required value="'+escape(l.deposit_paid_on||(!old?ledger.today:''))+'"></label>'+
      '<label>सुरक्षा राशि (₹)<input type="number" name="deposit" min=".01" step=".01" required '+(locked?'readonly ':'')+'value="'+(l.deposit/100||'')+'"></label>'+
      '<label>भुगतान माध्यम<select name="method" required><option value="">चुनें</option>'+
      Object.entries(methods).map(([key,label])=>'<option value="'+escape(key)+'"'+(key===l.deposit_method?' selected':'')+'>'+escape(label)+'</option>').join('')+'</select></label>'+
      '<label>भुगतान रेफरेंस<input name="reference" maxlength="120" value="'+escape(l.deposit_reference||'')+'"></label>',
      'save-deposit-receipt',d=>({id,receipt_number:d.receipt_number,paid_on:d.paid_on,deposit:minor(d.deposit),method:d.method,reference:d.reference,previous_deposit:l.deposit,revision:l.deposit_receipt_edited_at||''}),'सेव करें',()=>openRentReceipt(id,false,true));
    const method=modal.querySelector('[name=method]'),ref=modal.querySelector('[name=reference]');
    const sync=()=>{ref.required=!!method.value&&method.value!=='Cash';};
    method.onchange=sync;sync();
}

root.addEventListener('click',async event=>{
  const button=event.target.closest('[data-action]');
  if (!button) return;
  const {action:name,id}=button.dataset;
  if (name==='open-market') {
    marketFilter=id;
    location.hash='shops';
  }
  if (name==='show-rent-reminder-report') {
    if (latestReminderReport) showReminderReport(latestReminderReport);
    else showWhatsAppResponse('WhatsApp रिपोर्ट','इस सत्र में अभी कोई बकाया संदेश नहीं भेजा गया है।');
    return;
  }
  if (name==='send-rent-reminder' || name==='send-all-rent-reminders') {
    const rows=name==='send-all-rent-reminders'?tenantDueRows:
      tenantDueRows.filter(item=>(button.dataset.kind==='tenant'?item.id:item.leaseId)===id);
    if (rows.length) sendRentReminderBatch(rows,tenantDueMonth);
    return;
  }
  if (name==='deposit-receipt') {
    openDepositReceiptForm(id);
    return;
  }
  if (name==='deposit-details') {
    const l=lease(id), info=ledger.deposit_returns?.find(item=>item.lease_id===id);
    if (!l) return;
    const tenant=tenantFor(l), s=shop(l.shop_id);
    const fileLink=info?.attachment_name?'<p><a class="button" href="/api/deposit-return-file?id='+encodeURIComponent(id)+'" target="_blank" rel="noopener">हस्ताक्षरित वापसी रसीद · '+escape(info.attachment_name)+'</a></p>':'';
    dialog('सुरक्षा राशि का विवरण','<p>किरायेदार · '+escape(tenant?.name||l.tenant)+'</p><p>मार्केट · '+escape(marketOf(s)?.name||'बिना मार्केट')+'</p><p>दुकान · '+escape(shopNumber(s))+'</p><p>जमा राशि · '+money(l.deposit)+'</p><p>जमा तारीख · '+(l.deposit_paid_on?showDate(l.deposit_paid_on):'पुराने रिकॉर्ड में उपलब्ध नहीं')+'</p><p>वापसी तारीख · '+(l.deposit_returned_on?showDate(l.deposit_returned_on):'वापसी बाकी')+'</p><p>वापसी विवरण · '+escape(info?.description||'—')+'</p>'+fileLink,
      'deposit-details',()=>({id}),'बंद करें');
    modal.querySelector('form').onsubmit=event=>{event.preventDefault();modal.close();};
  }
  if (name==='edit-deposit') {
    const l=lease(id);
    if (!l || l.deposit_returned_on) return;
    dialog('सुरक्षा राशि सुधारें','<p>'+escape(tenantFor(l)?.name||l.tenant)+' · '+escape(shopLabel(shop(l.shop_id)))+'</p><label>जमा सुरक्षा राशि (₹)<input type="number" name="deposit" min="0" step=".01" required value="'+(l.deposit/100)+'"></label>',
      'edit-deposit',d=>({id,deposit:minor(d.deposit)}));
  }
  if (name==='cancel-deposit-return') {
    const l=lease(id);
    if (!l?.deposit_returned_on) return;
    dialog('सुरक्षा राशि वापसी रद्द करें','<p>'+escape(tenantFor(l)?.name||l.tenant)+' · '+escape(shopLabel(shop(l.shop_id)))+'</p>'+
      '<p>वापसी की तारीख · '+showDate(l.deposit_returned_on)+' · '+money(l.deposit)+'</p>'+
      (l.end_month?'<p>इससे राशि शेष सुरक्षा राशि में फिर जुड़ जाएगी। दुकान का आवंटन समाप्त ही रहेगा।</p>':'')+
      '<p>केवल गलत दर्ज हुई वापसी रद्द करें। जमा राशि फिर से बकाया वापसी में आ जाएगी। पुरानी वापसी का रिकॉर्ड सुरक्षित रहेगा। किरायेदारी की समाप्ति की तारीख नहीं बदलेगी।</p>'+
      '<label>वापसी रद्द करने का कारण<textarea name="reason" required minlength="3" maxlength="1000" rows="3"></textarea></label>'+
      '<label>एडमिनिस्ट्रेटिव पासवर्ड<input type="password" name="password" minlength="8" maxlength="20" required autocomplete="current-password"></label>',
      'cancel-deposit-return',d=>({id,returned_on:l.deposit_returned_on,reason:d.reason,password:d.password}),'वापसी रद्द करें');
    return;
  }
  if (name==='return-deposit') {
    const l=lease(id);
    if (!l || !l.deposit || l.deposit_returned_on) return;
    modal.innerHTML='<h2>एडमिन पासवर्ड जाँच</h2><p>'+escape(tenantFor(l)?.name||l.tenant)+' · '+escape(shopLabel(shop(l.shop_id)))+' · '+money(l.deposit)+'</p><form><label>एडमिनिस्ट्रेटिव पासवर्ड<input type="password" name="password" minlength="8" maxlength="20" required autocomplete="current-password"></label><p class="error" role="alert"></p><div class="toolbar"><button type="button" id="cancel">रद्द करें</button><button class="primary">आगे बढ़ें</button></div></form>';
    modal.querySelector('#cancel').onclick=()=>modal.close();
    modal.querySelector('form').onsubmit=event=>submit(event,async ({password})=>{await api('verify-admin',{password});depositReturnPasswords.set(id,password);modal.close();location.hash='deposit-return/'+encodeURIComponent(id);});
    modal.showModal();
  }
  if (name==='print-return-form') {
    const l=lease(id);
    if (!l) return;
    const t=tenantFor(l), s=shop(l.shop_id);
    document.querySelector('#print').innerHTML='<article class="deposit-return-receipt"><h1>सुरक्षा राशि वापसी रसीद</h1><p>मासकॉम इन्फोटेक सॉल्यूशंस</p><p>रसीद संख्या · ____________________</p><p>वापसी की तारीख · ____________________</p><hr><p>मैं, <strong>'+escape(t?.name||l.tenant)+'</strong>, मार्केट <strong>'+escape(marketOf(s)?.name||'बिना मार्केट')+'</strong>, दुकान संख्या <strong>'+escape(shopNumber(s))+'</strong> का किरायेदार, पुष्टि करता/करती हूँ कि मुझे जमा सुरक्षा राशि <strong>'+money(l.deposit)+'</strong> पूरी प्राप्त हो गई है। इस वापसी के संबंध में मेरी सहमति है।</p><p>विवरण · __________________________________________________________________</p><p>________________________________________________________________________</p><div class="signature-row"><span>किरायेदार का हस्ताक्षर / अंगूठा निशान<br><br>________________________</span><span>प्राप्तकर्ता / अधिकृत हस्ताक्षर<br><br>________________________</span></div></article>';
    window.print();
  }
  if (name==='import-tenants') {
    dialog('Excel से किरायेदार इम्पोर्ट करें',
      '<p><a class="button" href="/kirayedaar-import-template.xlsx?v=father1" download>Excel टेम्पलेट डाउनलोड करें</a></p>'+
      '<label>भरी हुई Excel फ़ाइल चुनें<input name="workbook" type="file" accept=".xlsx" required></label>',
      'import-tenants',async ({workbook})=>({rows:await readTenantWorkbook(workbook)}),'इम्पोर्ट करें');
  }
  if (name==='tenant') {
    const t = ledger.tenants.find(tenant=>tenant.id===id);
    dialog(t?'किरायेदार का विवरण संपादित करें':'किरायेदार जोड़ें',
      '<label>किरायेदार का नाम<input name="name" maxlength="120" required value="'+escape(t?.name)+'"></label>'+
      '<label>पिता का नाम<input name="father_name" maxlength="120" value="'+escape(t?.father_name)+'"></label>'+
      '<label>मोबाइल नंबर<input name="phone" type="tel" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" placeholder="10 अंक" required value="'+escape(String(t?.phone||'').replaceAll('-',''))+'"></label>'+
      '<label>पता<input name="address" maxlength="240" value="'+escape(t?.address)+'"></label>'+
      '<label>व्यापार<input name="business" maxlength="120" value="'+escape(t?.business)+'"></label>'+
      '<label>किरायेदार आईडी नंबर<input name="tenant_id_number" inputmode="numeric" pattern="[0-9]{12}" maxlength="12" placeholder="12 अंक" required value="'+escape(String(t?.tenant_id_number||'').replaceAll('-',''))+'"></label>'+
      '<label>फ़ोटो चुनें<input type="file" name="photo_file" accept="image/*"></label>',
      'tenants',async ({photo_file,...details})=>({
        ...details,id:t?.id,photo:photo_file?.size ? await tenantPhoto(photo_file) : null
      }));
  }
  if (name==='archive-tenant') {
    const tenant = ledger.tenants.find(t=>t.id===id);
    if (!tenant || tenant.is_active || tenant.is_archived) return;
    dialog('किरायेदार हटाएँ',
      '<p>'+escape(tenant.name)+'</p><p>किरायेदार सूची से हट जाएगा। पुरानी किरायेदारी, भुगतान और रसीदें सुरक्षित रहेंगी।</p>',
      'archive-tenant',()=>({id}),'किरायेदार हटाएँ');
  }
  if (name==='delete-former-tenant') {
    const tenant=ledger.tenants.find(t=>t.id===id);
    if (!tenant) return;
    dialog('पुराने किरायेदार का पूरा रिकॉर्ड हटाएँ',
      '<p>'+escape(tenant.name)+'</p><p>किरायेदार की जानकारी, सभी पुराने आवंटन, भुगतान, सुरक्षा राशि और रसीदें स्थायी रूप से हट जाएँगी। ऐप में इन्हें वापस लाने का विकल्प नहीं है।</p>'+
      '<label>पुष्टि के लिए किरायेदार का पूरा नाम लिखें<input name="confirm_name" required maxlength="200" autocomplete="off"></label>'+passwordField,
      'delete-former-tenant',d=>({id,confirm_name:d.confirm_name,password:d.password}),'स्थायी रूप से हटाएँ');
    return;
  }
  if (name==='tenant-status') {
    const tenant=ledger.tenants.find(t=>t.id===id);
    if (!tenant) return;
    const nextActive=tenant.is_active?0:1;
    dialog(nextActive?'किरायेदार सक्रिय करें':'किरायेदार निष्क्रिय करें',
      '<p>'+escape(tenant.name)+'</p><p>पुराने किरायेदारी और भुगतान रिकॉर्ड सुरक्षित रहेंगे।</p>',
      'tenant-status',()=>({id,is_active:nextActive}),nextActive?'सक्रिय करें':'निष्क्रिय करें');
  }
  if (name==='market') {
    const market = activeMarkets().find(m=>m.id===id);
    if (id && !market) return;
    dialog(market?'मार्केट संपादित करें':'मार्केट जोड़ें',
      '<label>मार्केट का नाम<input name="name" maxlength="120" value="'+escape(market?.name)+'" required></label>'+
      (market?'<p>मार्केट कोड · '+escape(market.prefix)+'</p>':
        '<label>मार्केट कोड<input name="prefix" maxlength="12" pattern="[A-Za-z0-9]{1,12}" placeholder="जैसे BZ" required></label>'),
      'markets',values=>({...values,id:market?.id}),market?'नाम सेव करें':'मार्केट जोड़ें');
  }
  if (name==='archive-market') {
    const market = activeMarkets().find(m=>m.id===id);
    if (!market) return;
    dialog('मार्केट हटाएँ',
      '<p>'+escape(market.name)+'</p><p>यह मार्केट और इसकी दुकानें सूची व नए आवंटन से हट जाएँगी। पुराने किराये और रसीदों का रिकॉर्ड सुरक्षित रहेगा।</p>',
      'archive-market',()=>({id}),'मार्केट हटाएँ');
  }
  if (name==='archive-shop') {
    const s = shop(id);
    if (!s || s.is_archived) return;
    dialog('दुकान हटाएँ',
      '<p>'+escape(shopLabel(s))+'</p><p>दुकान सूची और नए आवंटन से हट जाएगी। पुरानी किरायेदारी, भुगतान और रसीदें सुरक्षित रहेंगी।</p>',
      'archive-shop',()=>({id}),'दुकान हटाएँ');
  }
  if (name==='shop') {
    const s=shop(id);
    const hasUnfinishedLease = s && ledger.leases.some(l=>l.shop_id===s.id &&
      (!l.end_month || l.end_month>=ledger.today.slice(0,7)));
    const blockControl = s
      ? '<input type="hidden" name="is_blocked" value="0"><label class="checkbox-label"><input type="checkbox" name="is_blocked" value="1"'+
        (s.is_blocked?' checked':'')+(hasUnfinishedLease?' disabled':'')+'> स्वयं उपयोग के लिए दुकान ब्लॉक करें</label>'+
        (hasUnfinishedLease?'<p class="field-help">किरायेदारी पूरी होने तक दुकान ब्लॉक नहीं की जा सकती।</p>':'')
      : '';
    dialog(s?'दुकान संपादित करें':'दुकान जोड़ें','<label>मार्केट<select name="market_id">'+marketOptions(s?.market_id || (!s && marketFilter !== 'unassigned' ? marketFilter : ''))+'</select></label>'+
      '<label>दुकान का नंबर या नाम<input name="code" maxlength="40" required value="'+escape(s ? shopNumber(s) : '')+'"></label>'+
      '<label>पता<input name="address" maxlength="240" value="'+escape(s?.address)+'"></label>'+blockControl,'shops',d=>({...d,id}));
  }
  if (name==='edit-allocation') {
    const allocations = ledger.leases.filter(l=>l.tenant_id===id && !l.end_month);
    if (!allocations.length) return;
    let receiptLeaseId;
    dialog('आवंटन संशोधित करें','<label>किरायेदारी चुनें<select name="id" required>'+
      allocations.map(l=>'<option value="'+escape(l.id)+'">'+escape(shopLabel(shop(l.shop_id)))+'</option>').join('')+
      '</select></label>'+
      '<label>आवंटित दुकान बदलें<select name="shop_id" required></select></label>'+
      '<label>मासिक किराया (₹)<input type="number" name="rent" min="0" step=".01" required></label>'+
      '<label>शुरुआती बकाया (₹)<input type="number" name="opening" min="0" step=".01" required></label>'+
      '<label>शेष सुरक्षा राशि (₹)<input type="number" name="deposit" min="0" step=".01" required></label>',
      'edit-allocation',(d,submitter)=>{
        receiptLeaseId=submitter?.id==='allocation-deposit-receipt'?d.id:null;
        return {id:d.id,shop_id:d.shop_id,rent:minor(d.rent),opening:minor(d.opening),deposit:minor(d.deposit)};
      },'सेव करें',()=>{if(receiptLeaseId) openDepositReceiptForm(receiptLeaseId);});
    const form = modal.querySelector('form');
    form.querySelector('.toolbar').insertAdjacentHTML('beforeend','<button type="submit" id="allocation-deposit-receipt"></button>');
    const receiptButton=form.querySelector('#allocation-deposit-receipt');
    const picker = form.elements.namedItem('id');
    const shopPicker = form.elements.namedItem('shop_id');
    const populate = ()=>{
      const allocation = lease(picker.value);
      for (const field of ['rent','opening']) form.elements.namedItem(field).value=allocation[field]/100;
      form.elements.namedItem('deposit').value=heldDeposit(allocation)/100;
      form.elements.namedItem('deposit').readOnly=Boolean(allocation.deposit_method||allocation.deposit_returned_on);
      receiptButton.textContent=allocation.deposit_method||allocation.deposit_returned_on
        ? 'सेव करें और सुरक्षा राशि रसीद सुधारें' : 'सेव करें और सुरक्षा राशि जमा करें';
      const availableShops = activeShops().filter(s=>(!s.is_blocked || s.id===allocation.shop_id) && !ledger.leases.some(other=>
        other.id!==allocation.id && other.shop_id===s.id &&
        (!other.end_month || other.end_month>=allocation.start_month)));
      shopPicker.innerHTML=availableShops.map(s=>
        '<option value="'+escape(s.id)+'">'+escape(shopLabel(s))+'</option>'
      ).join('');
      shopPicker.value=allocation.shop_id;
    };
    picker.addEventListener('change',populate);
    populate();
  }
  if (name==='lease') {
    let allocationTenant;
    let createDepositReceipts;
    const options=activeShops().filter(s=>!s.is_blocked && !ledger.leases.some(l=>l.shop_id===s.id&&!l.end_month));
    const tenantOptions = tenants=>'<option value="">किरायेदार चुनें</option>'+
      tenants.map(t=>'<option value="'+escape(t.id)+'">'+escape(t.name+(t.phone?' · '+formatMobile(t.phone):''))+'</option>').join('');
    dialog('दुकान आवंटित करें','<label>किरायेदार का मार्केट<select name="tenant_market"><option value="">सभी मार्केट</option>'+
      activeMarkets().map(m=>'<option value="'+escape(m.id)+'">'+escape(m.name)+'</option>').join('')+
      '<option value="unallocated">बिना चालू आवंटन</option></select></label><label>किरायेदार<select name="tenant_id" required>'+
      tenantOptions(ledger.tenants.filter(t=>t.is_active))+
      '</select></label><label>मार्केट<select name="market_id" required><option value="">मार्केट चुनें</option>'+
      activeMarkets().map(m=>'<option value="'+escape(m.id)+'">'+escape(m.name)+'</option>').join('')+
      (options.some(s=>!s.market_id)?'<option value="unassigned">बिना मार्केट</option>':'')+'</select></label>'+
      '<label>किराया शुरू होने का महीना<select name="start_month" required><option value="">महीना चुनें</option>'+
      startMonthOptions(ledger.today)+'</select></label>'+
      '<fieldset><legend>दुकानें चुनें</legend><div id="allocation-shops">पहले मार्केट और शुरुआती महीना चुनें</div></fieldset>'+
      '<label>मासिक किराया प्रति दुकान (₹)<input type="number" name="rent" min="0" step=".01" required></label>'+
      '<label>शुरुआती बकाया प्रति दुकान (₹)<input type="number" name="opening" min="0" step=".01" value="0"></label>'+
      '<label>जमा सुरक्षा राशि प्रति दुकान (₹)<input type="number" name="deposit" min="0" step=".01" value="0"></label>'+
      '<fieldset id="allocation-deposit-payment" hidden disabled><legend>सुरक्षा राशि की नई रसीद</legend>'+
      '<label>जमा तारीख<input type="date" name="deposit_paid_on" value="'+escape(ledger.today)+'" max="'+escape(ledger.today)+'" required></label>'+
      '<label>भुगतान माध्यम<select name="deposit_method" required><option value="">चुनें</option>'+
      Object.entries(methods).map(([key,label])=>'<option value="'+escape(key)+'">'+escape(label)+'</option>').join('')+'</select></label>'+
      '<label>भुगतान रेफरेंस<input name="deposit_reference" maxlength="120"></label>'+
      '<div id="allocation-deposit-numbers"></div></fieldset>',
      'leases',d=>{
      const shop_ids = Object.keys(d).filter(key=>key.startsWith('shop_')).map(key=>key.slice(5));
      if (!shop_ids.length) throw new Error('कम से कम एक दुकान चुनें।');
      allocationTenant=d.tenant_id;
      const deposit=minor(d.deposit);
      createDepositReceipts=deposit>0;
      const deposit_receipt=createDepositReceipts?{
        paid_on:d.deposit_paid_on,method:d.deposit_method,reference:d.deposit_reference,
        numbers:shop_ids.map(shopId=>d['receipt_'+shopId])
      }:undefined;
      return {shop_ids,tenant_id:d.tenant_id,start_month:d.start_month,rent:minor(d.rent),opening:minor(d.opening),deposit,deposit_receipt};
    },'आवंटन सेव करें',({lease_ids})=>{
      location.hash='tenant/'+encodeURIComponent(allocationTenant);
      if (createDepositReceipts && lease_ids?.length===1) openRentReceipt(lease_ids[0],false,true);
    });
    const tenantMarket = modal.querySelector('[name="tenant_market"]');
    const tenantSelect = modal.querySelector('[name="tenant_id"]');
    if (id) tenantSelect.value=id;
    tenantMarket.addEventListener('change',()=>{
      const selectedTenant = tenantSelect.value;
      const market = tenantMarket.value;
      const current = ledger.today.slice(0,7);
      const activeLeases = ledger.leases.filter(l=>!l.end_month || l.end_month>current);
      const activeTenants = ledger.tenants.filter(t=>t.is_active);
      const tenants = !market ? activeTenants : activeTenants.filter(t=>market==='unallocated'
        ? !activeLeases.some(l=>l.tenant_id===t.id)
        : activeLeases.some(l=>l.tenant_id===t.id && shop(l.shop_id)?.market_id===market));
      tenantSelect.innerHTML=tenantOptions(tenants);
      tenantSelect.value=tenants.some(t=>t.id===selectedTenant)?selectedTenant:'';
    });
    const marketSelect = modal.querySelector('[name="market_id"]');
    const monthSelect = modal.querySelector('[name="start_month"]');
    const shopList = modal.querySelector('#allocation-shops');
    const depositInput=modal.querySelector('[name="deposit"]');
    const paymentFields=modal.querySelector('#allocation-deposit-payment');
    const paymentMethod=paymentFields.querySelector('[name="deposit_method"]');
    const paymentReference=paymentFields.querySelector('[name="deposit_reference"]');
    const numberFields=paymentFields.querySelector('#allocation-deposit-numbers');
    const receiptNumbers=new Map();
    const updateReceipts=()=>{
      const hasDeposit=minor(depositInput.value)>0;
      paymentFields.hidden=paymentFields.disabled=!hasDeposit;
      if (!hasDeposit) return;
      const selected=[...shopList.querySelectorAll('input:checked')].map(input=>input.name.slice(5));
      numberFields.innerHTML=selected.map(shopId=>{
        if (!receiptNumbers.has(shopId)) {
          receiptNumbers.set(shopId,'SD-'+ledger.today.replaceAll('-','')+'-'+crypto.randomUUID().slice(0,13).replace('-','').toUpperCase());
        }
        return '<label>'+escape(shopLabel(shop(shopId)))+' · रसीद नंबर<input name="receipt_'+escape(shopId)+
          '" value="'+escape(receiptNumbers.get(shopId))+'" maxlength="120" required></label>';
      }).join('');
    };
    numberFields.addEventListener('input',event=>receiptNumbers.set(event.target.name.slice(8),event.target.value));
    depositInput.addEventListener('input',updateReceipts);
    shopList.addEventListener('change',updateReceipts);
    paymentMethod.addEventListener('change',()=>{
      paymentReference.required=Boolean(paymentMethod.value && paymentMethod.value!=='Cash');
    });
    const updateShops = ()=>{
      const selected = marketSelect.value;
      const start = monthSelect.value;
      if (!selected || !start) {
        shopList.textContent='पहले मार्केट और शुरुआती महीना चुनें';
        updateReceipts();
        return;
      }
      const shops = options.filter(s=>(s.market_id || 'unassigned')===selected &&
        !ledger.leases.some(l=>l.shop_id===s.id && (!l.end_month || l.end_month>=start)));
      shopList.innerHTML = shops.length ? shops.map(s=>'<label><span><input type="checkbox" name="shop_'+escape(s.id)+'"> '+escape(shopNumber(s))+'</span></label>').join('')
        : 'इस महीने से कोई दुकान उपलब्ध नहीं है।';
      updateReceipts();
    };
    marketSelect.addEventListener('change',updateShops);
    monthSelect.addEventListener('change',updateShops);
  }
  if (name==='end') {
    const l=lease(id);
    if (!l || l.end_month) return;
    const lastPaidMonth=ledger.payments.reduce((last,p)=>p.lease_id===id && p.month!=='opening' && p.month>last ? p.month : last,l.start_month);
    const suggestedMonth=l.deposit_returned_on?.slice(0,7)||ledger.today.slice(0,7);
    dialog('दुकान का आवंटन समाप्त करें','<p>'+escape(shopLabel(shop(l.shop_id)))+
      ' · '+escape(tenantFor(l)?.name||l.tenant)+'</p><p>इस दुकान का शुरुआती बकाया और अंतिम माह तक का पूरा किराया जमा होना चाहिए।</p>'+
      '<label>किराये का अंतिम महीना<input type="month" name="end_month" min="'+lastPaidMonth+'" value="'+
      (suggestedMonth<lastPaidMonth?lastPaidMonth:suggestedMonth)+'" required></label>'+passwordField,
      'end-lease',d=>({...d,id}),'आवंटन समाप्त करें');
  }
  if (name==='dashboard-payment') openDashboardPayment();
  if (['payment','opening-payment','tenant-payment'].includes(name)) openTenantPayment(name,id);
  if (name==='print-defaulters') {
    const compactClass=tenantDueRows.length>80?'due-report-extra-compact':tenantDueRows.length>35?'due-report-compact':'';
    const rows=tenantDueRows.map((row,index)=>[
      String(index+1),escape(row.name),escape(formatMobile(row.phone)||'—'),
      row.shops.map(item=>escape(item.market)+' — दुकान '+escape(item.shop)+' ('+money(item.amount)+')').join('<br>'),
      money(row.total)
    ]);
    const total=tenantDueRows.reduce((sum,row)=>sum+row.total,0);
    document.querySelector('#print').innerHTML='<article class="due-report '+compactClass+'">'+
      '<h1>किराया बकाया सूची</h1><p>मासकॉम इन्फोटेक सॉल्यूशंस</p>'+
      '<p>बकाया स्थिति माह · '+showMonth(tenantDueMonth)+' · प्रिंट तारीख · '+showDate(ledger.today)+'</p>'+
      table(['क्र.','किरायेदार','मोबाइल नंबर','मार्केट और दुकानें','कुल बकाया'],rows)+
      '<h2>सभी किरायेदारों का कुल बकाया · '+money(total)+'</h2></article>';
    window.print();
  }
  if (name==='print-deposit') openRentReceipt(id,false,true);
  if (name==='edit-receipt') openReceiptEditor(id);
  if (name==='print') openRentReceipt(id);
});
function openReceiptEditor(id) {
  const receipt=receiptRows().find(p=>p.id===id);
  if (!receipt) return;
  const originalIds=new Set(receipt.items.map(item=>item.id));
  const otherPayments=ledger.payments.filter(p=>!originalIds.has(p.id));
  const editedMonths=new Map();
  for (const item of receipt.items) {
    if (item.month!=='opening' && item.month>(editedMonths.get(item.lease_id)||'')) {
      editedMonths.set(item.lease_id,item.month);
    }
  }
  const renterKey=l=>l.tenant_id?'tenant:'+l.tenant_id:'lease:'+l.id;
  const renters=new Map();
  for (const l of ledger.leases) {
    const key=renterKey(l);
    if (!renters.has(key)) renters.set(key,{name:tenantFor(l)?.name||l.tenant,leases:[]});
    renters.get(key).leases.push(l);
  }
  const currentRenter=renterKey(lease(receipt.lease_id));
  const renterOptions=[...renters.entries()].sort(([,a],[,b])=>a.name.localeCompare(b.name,'hi'))
    .map(([key,renter])=>'<option value="'+escape(key)+'"'+(key===currentRenter?' selected':'')+'>'+
      escape(renter.name)+'</option>').join('');
  const upi=receipt.method==='UPI';
  dialog('रसीद संपादित करें',
    '<label>किरायेदार<select id="receipt-edit-renter">'+renterOptions+'</select></label>'+
    '<div id="receipt-edit-items"></div>'+
    '<button type="button" id="receipt-add-item">दुकान या माह जोड़ें</button>'+
    '<p>कुल भुगतान <strong id="receipt-edit-total"></strong></p>'+
    '<label>रसीद नंबर<input name="receipt_number" maxlength="60" value="'+escape(receipt.receipt_number)+'"></label>'+
    '<label>भुगतान की तारीख<input type="date" name="paid_on" required max="'+ledger.today+'" value="'+escape(receipt.paid_on)+'"></label>'+
    '<label>भुगतान का तरीका<select name="method">'+Object.entries(methods).map(([key,label])=>
      '<option value="'+key+'"'+(receipt.method===key?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
    '<label id="edit-receipt-transaction"'+(upi?'':' hidden')+'>यूपीआई ट्रांज़ैक्शन आईडी<input name="transaction_id" maxlength="100" value="'+
      escape(receipt.transaction_id)+'"'+(upi?' required':' disabled')+'></label>',
    'edit-receipt',values=>{
      const items=[...lines.children].map(row=>({
        lease_id:row.querySelector('[data-edit-lease]').value,
        month:row.querySelector('[data-edit-month]').value,
        amount:minor(row.querySelector('[data-edit-amount]').value)
      }));
      if (new Set(items.map(item=>JSON.stringify([item.lease_id,item.month]))).size!==items.length) {
        throw new Error('एक दुकान और महीने की राशि एक ही पंक्ति में रखें।');
      }
      return {...values,id,edit_revision:receipt.edit_revision??null,items};
    },'संशोधन सेव करें',()=>openRentReceipt(id));

  const renter=modal.querySelector('#receipt-edit-renter');
  const lines=modal.querySelector('#receipt-edit-items');
  const add=modal.querySelector('#receipt-add-item');
  const total=modal.querySelector('#receipt-edit-total');
  const transaction=modal.querySelector('#edit-receipt-transaction');
  const current=ledger.today.slice(0,7);
  const categories={arrears:'बकाया',current:'चालू',advance:'एडवांस'};
  let available=new Map();
  const refreshTotal=()=>{
    total.textContent=money([...lines.querySelectorAll('[data-edit-amount]')].reduce((sum,input)=>sum+minor(input.value),0));
    for (const remove of lines.querySelectorAll('[data-edit-remove]')) remove.disabled=lines.children.length===1;
    add.disabled=lines.children.length>=1200 || available.size===0;
  };
  const addLine=(item={})=>{
    const row=document.createElement('div');
    row.className='receipt-edit-line';
    row.innerHTML='<label>दुकान<select data-edit-lease required><option value="">दुकान चुनें</option>'+
      [...available.keys()].map(leaseId=>{
        const l=lease(leaseId);
        const label=shopLabel(shop(l.shop_id))+' · '+showMonth(l.start_month)+(l.end_month?' – '+showMonth(l.end_month):'');
        return '<option value="'+escape(leaseId)+'">'+escape(label)+'</option>';
      }).join('')+'</select></label>'+
      '<label>किराये का महीना<select data-edit-month required></select></label>'+
      '<label>राशि (₹)<input data-edit-amount type="number" min=".01" step=".01" required></label>'+
      '<button type="button" data-edit-remove>हटाएँ</button>';
    const shopSelect=row.querySelector('[data-edit-lease]');
    const period=row.querySelector('[data-edit-month]');
    const amount=row.querySelector('[data-edit-amount]');
    const balanceLimit=()=>{
      const balance=available.get(shopSelect.value)?.get(period.value);
      amount.max=balance===undefined?'':String(balance/100);
    };
    const showPeriods=selected=>{
      const months=available.get(shopSelect.value)||new Map();
      period.innerHTML='<option value="">महीना चुनें</option>'+[...months].map(([month,balance])=>
        '<option value="'+escape(month)+'">'+(month==='opening'?'':categories[paymentCategory(month,current)]+' · ')+
        paymentPeriod({month})+' (बाकी '+money(balance)+')</option>').join('');
      period.value=months.has(selected)?selected:'';
      balanceLimit();
    };
    shopSelect.value=item.lease_id||'';
    showPeriods(item.month);
    amount.value=item.amount?item.amount/100:'';
    shopSelect.addEventListener('change',()=>showPeriods(period.value));
    period.addEventListener('change',balanceLimit);
    amount.addEventListener('input',refreshTotal);
    row.querySelector('[data-edit-remove]').onclick=()=>{row.remove();refreshTotal();};
    lines.append(row);
    refreshTotal();
    return shopSelect;
  };
  const showRenter=items=>{
    available=new Map(renters.get(renter.value).leases
      .map(l=>[l.id,new Map(payablePeriods(l,otherPayments,editedMonths.get(l.id)))])
      .filter(([,months])=>months.size));
    lines.replaceChildren();
    for (const item of items.length?items:[{}]) addLine(item);
  };
  const originalItems=[...receipt.items].sort((a,b)=>Number(b.id===id)-Number(a.id===id));
  renter.addEventListener('change',()=>showRenter(renter.value===currentRenter?originalItems:[]));
  add.onclick=()=>addLine().focus();
  modal.querySelector('[name="method"]').addEventListener('change',event=>{
    const isUpi=event.target.value==='UPI';
    const input=transaction.querySelector('input');
    transaction.hidden=input.disabled=!isUpi;
    input.required=isUpi;
  });
  showRenter(originalItems);
}
function rentReceiptMarkup(receipt) {
  const rental=lease(receipt.lease_id);
  const renter=tenantFor(rental);
  const isDeposit=receipt.isDeposit===true;
  const calendarMonths=[...new Set(receipt.items.map(item=>item.month))].filter(month=>/^\d{4}-\d{2}$/.test(month)).sort();
  const periods=isDeposit?'सुरक्षा राशि':[
    ...(receipt.items.some(item=>item.month==='opening')?['शुरुआती बकाया']:[]),
    ...calendarMonths.map(month=>paymentPeriod({month}))
  ].join(', ');
  const monthCount=isDeposit?'सुरक्षा राशि': 'कुल माह '+calendarMonths.length;
  const shops=[...new Set(receipt.items.map(item=>shopLabel(shop(lease(item.lease_id).shop_id))))].join(', ');
  const displayId=receipt.receipt_number||receipt.id;
  const editedAt=Date.parse(receipt.edited_at);
  const edited=Number.isFinite(editedAt)
    ? '<p class="receipt-edited">संपादित · '+new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',dateStyle:'short'}).format(editedAt)+'</p>'
    : '';
  const date=String(receipt.paid_on).slice(0,10).split('-').reverse().join('/');
  const amount=Number(receipt.amount/100).toLocaleString('en-IN',{minimumFractionDigits:receipt.amount%100?2:0,maximumFractionDigits:2})+'/-';
  const amountValue='<strong class="receipt-value-amount" style="--amount-length:'+amount.length+'"><span>'+amount+'</span></strong>';
  const artwork=(alt)=>'<img src="/api/rent-receipt-artwork" width="1343" height="784" alt="'+alt+'">';
  if (ledger.receipt_artwork && !isDeposit) {
    const rentArtwork=artwork('किराया रसीद का मूल फॉर्म');
    return '<article class="rent-receipt-paper rent-receipt-signed">'+
      '<div class="rent-receipt-overlay receipt-art-top">'+rentArtwork+
      '<strong class="receipt-value-number">'+escape(displayId)+'</strong>'+
      '<strong class="receipt-value-date">'+escape(date)+'</strong>'+
      '<strong class="receipt-value-tenant">'+escape(renter?.name||rental.tenant)+'</strong></div>'+
      '<div class="receipt-period-lines"><div><b>माह</b><strong>'+escape(periods)+'</strong></div>'+
      '<div><b>दुकान संख्या</b><strong>'+escape(shops)+'</strong></div>'+
      '<small class="receipt-month-count">'+monthCount+'</small></div>'+
      '<div class="rent-receipt-overlay receipt-art-bottom">'+rentArtwork+amountValue+'</div>'+edited+'</article>';
  }
  const useDepositArtwork=isDeposit && ledger.receipt_artwork;
  const logo=useDepositArtwork
    ? '<div class="deposit-receipt-art deposit-receipt-logo">'+artwork('लोगो')+'</div>'
    : '<img src="/dashboard-logo.png" alt="लोगो" width="145" height="104">';
  const signatures=useDepositArtwork
    ? '<div class="deposit-receipt-art deposit-receipt-signatures">'+artwork('प्राप्तकर्ता और अधिकृत हस्ताक्षर')+'</div>'
    : '<div class="rent-receipt-signature"><span aria-hidden="true"></span><b>हस्ताक्षर प्राप्तकर्ता</b></div>'+
      '<div class="rent-receipt-signature"><small>हस्ताक्षर</small><span aria-hidden="true"></span><b>अब्दुल मालिक अंसारी</b></div>';
  return '<article class="rent-receipt-paper"><div class="rent-receipt-heading'+(isDeposit?' deposit-receipt-heading':'')+'">'+
    logo+
    '<h2>'+(isDeposit?'Security Deposit Receipt':'Receipt')+'</h2></div>'+
    '<div class="rent-receipt-reference"><p>नं <strong class="receipt-value-number">'+escape(displayId)+'</strong></p>'+
    '<p>दिनांक <strong>'+escape(date)+'</strong></p></div>'+
    '<div class="rent-receipt-formline"><b>श्री</b><strong>'+escape(renter?.name||rental.tenant)+'</strong><b>से</b></div>'+
    '<div class="rent-receipt-formline rent-receipt-period"><b>'+(isDeposit?'प्रकार':'माह')+'</b><strong>'+escape(periods)+'</strong>'+
    '<b>दुकान संख्या</b><strong>'+escape(shops)+'</strong></div>'+
    (isDeposit?'':'<small class="receipt-month-count">'+monthCount+'</small>')+
    '<p class="rent-receipt-statement">'+(isDeposit?'की सुरक्षा राशि प्राप्त की ।':'का किराया प्राप्त किया ।')+'</p>'+
    '<p class="rent-receipt-method">'+escape(methods[receipt.method]||receipt.method)+
    (receipt.transaction_id?' · '+(isDeposit?'संदर्भ':'UPI संदर्भ')+' '+escape(receipt.transaction_id):'')+'</p>'+
    '<footer><div class="rent-receipt-amount"><span>₹</span>'+amountValue+'</div>'+
    signatures+'</footer>'+edited+'</article>';
}
function showWhatsAppResponse(title,message,back) {
  modal.innerHTML='<h2>'+escape(title)+'</h2><p role="status">'+escape(message)+'</p>'+
    '<div class="toolbar">'+(back?'<button type="button" data-wa-back>रसीद देखें</button>':'')+
    '<button type="button" data-wa-close>बंद करें</button></div>';
  modal.querySelector('[data-wa-close]').onclick=()=>modal.close();
  if (back) modal.querySelector('[data-wa-back]').onclick=back;
  if (!modal.open) modal.showModal();
}
function updateReminderReport(report) {
  const panel=report.panel;
  if (!panel?.isConnected) return;
  const rows=report.rows;
  const accepted=rows.filter(row=>row.messageId);
  const delivered=accepted.filter(row=>['delivered','read'].includes(row.delivery)).length;
  const failed=rows.filter(row=>row.error||row.delivery==='failed').length;
  panel.innerHTML='<p role="status">कुल '+rows.length+' · सफलतापूर्वक भेजे गए '+accepted.length+
    ' · पहुँचे '+delivered+' · असफल '+failed+
    ' · डिलीवरी पुष्टि बाकी '+accepted.filter(row=>!['delivered','read','failed'].includes(row.delivery)).length+
    ' · भेजने बाकी '+rows.filter(row=>!row.messageId&&!row.error).length+'</p>'+
    (report.note?'<p>'+escape(report.note)+'</p>':'')+
    table(['किरायेदार','डिलीवरी रिपोर्ट'],rows.map(row=>[
      escape(row.name),escape(row.error?'संदेश भेजने में विफल':(({sent:'सफलतापूर्वक भेजा गया',delivered:'सफलतापूर्वक डिलीवर हुआ',read:'पढ़ा गया',failed:'डिलीवरी विफल'})[row.delivery]||(row.messageId?'सफलतापूर्वक भेजा गया — डिलीवरी पुष्टि बाकी':'भेजने की कतार में')))
    ]));
}
async function refreshReminderReport(report) {
  if (report.refreshing) return;
  const ids=report.rows.filter(row=>row.messageId).map(row=>row.messageId);
  if (!ids.length) return;
  report.refreshing=true;
  try {
    for (let i=0;i<ids.length;i+=80) {
      const result=await api('whatsapp-delivery',{ids:ids.slice(i,i+80)});
      report.note=result.webhook_configured?'':'डिलीवरी की पुष्टि के लिए Meta webhook सेटअप बाकी है।';
      const statuses=new Map(result.statuses.map(item=>[item.message_id,item]));
      for (const row of report.rows) {
        const match=statuses.get(row.messageId);
        if (match) {row.delivery=match.status;row.code=match.error_code;}
      }
    }
  } catch(error) {
    report.note='डिलीवरी स्थिति अपडेट नहीं हुई। फिर कोशिश करें।';
  } finally {
    report.refreshing=false;
    updateReminderReport(report);
  }
}
function showReminderReport(report) {
  modal.innerHTML='<h2>'+escape(report.title||'बकाया WhatsApp रिपोर्ट')+'</h2><div data-wa-report></div>'+
    '<div class="toolbar"><button type="button" data-wa-refresh>डिलीवरी स्थिति अपडेट करें</button>'+
    '<button type="button" data-wa-close>बंद करें</button></div>';
  const panel=modal.querySelector('[data-wa-report]');
  report.panel=panel;
  modal.querySelector('[data-wa-refresh]').onclick=()=>refreshReminderReport(report);
  modal.querySelector('[data-wa-close]').onclick=report.back||(()=>modal.close());
  if (!modal.open) modal.showModal();
  updateReminderReport(report);
  void refreshReminderReport(report);
  const poll=()=>{
    if (!modal.open || report.panel!==panel || !panel.isConnected) return;
    if (!report.sending && !report.rows.some(row=>row.messageId && !['delivered','read','failed'].includes(row.delivery))) return;
    refreshReminderReport(report).finally(()=>setTimeout(poll,5000));
  };
  setTimeout(poll,5000);
}
async function sendRentReminderBatch(rows,asOf) {
  if (latestReminderReport?.sending) {showReminderReport(latestReminderReport);return;}
  const report={rows:rows.map(row=>({id:row.id||row.leaseId,kind:row.id?'tenant':'lease',name:row.name})),sending:true};
  latestReminderReport=report;
  showReminderReport(report);
  for (const row of report.rows) {
    try {
      const result=await api('send-rent-reminder',{id:row.id,kind:row.kind,as_of:asOf});
      row.messageId=result.message_id;
      row.http=result.http_status;
    } catch(error) {
      row.error=(error.status?'HTTP '+error.status+' · ':'')+error.message;
    }
    updateReminderReport(report);
  }
  report.sending=false;
  void refreshReminderReport(report);
}
function confirmShopWhatsApp({description,phone,send,done,back}) {
  modal.innerHTML='<h2>WhatsApp नंबर की पुष्टि करें</h2><form><p>'+escape(description)+'</p>'+
    '<label>मोबाइल नंबर (+91)<input name="phone" type="tel" inputmode="numeric" autocomplete="off" required pattern="[1-9][0-9]{9}" maxlength="10" value="'+
    escape(String(phone||'').replace(/\D/g,'').slice(-10))+'"></label>'+
    '<p class="error" role="alert"></p><div class="toolbar"><button type="button">रद्द करें</button>'+
    '<button type="submit" class="primary">पुष्टि करके भेजें</button> <button type="button" data-wa-close>बंद करें</button></div></form>';
  modal.querySelector('button[type=button]').onclick=back??(()=>modal.close());
  modal.querySelector('[data-wa-close]').onclick=()=>modal.close();
  modal.querySelector('form').onsubmit=event=>submit(event,async ({phone})=>{
    done(await send(phone));
  });
  if (!modal.open) modal.showModal();
  modal.querySelector('input').focus();
}
function receiptPdfBlob(jpeg,width,height) {
  const pageWidth=595.28,pageHeight=419.53,margin=25;
  const scale=Math.min((pageWidth-2*margin)/width,(pageHeight-2*margin)/height);
  const w=width*scale,h=height*scale;
  const command='q '+w+' 0 0 '+h+' '+((pageWidth-w)/2)+' '+((pageHeight-h)/2)+' cm /Receipt Do Q\n';
  const parts=['%PDF-1.4\n'];
  const offsets=[0];
  let offset=parts[0].length;
  const append=(...chunks)=>{
    parts.push(...chunks);
    offset+=chunks.reduce((sum,chunk)=>sum+(typeof chunk==='string'?chunk.length:chunk.byteLength),0);
  };
  const object=(...chunks)=>{
    offsets.push(offset);
    append(offsets.length-1+' 0 obj\n',...chunks,'\nendobj\n');
  };
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+pageWidth+' '+pageHeight+'] /Resources << /XObject << /Receipt 4 0 R >> >> /Contents 5 0 R >>');
  object('<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+jpeg.byteLength+' >>\nstream\n',jpeg,'\nendstream');
  object('<< /Length '+command.length+' >>\nstream\n'+command+'endstream');
  const xref=offset;
  append('xref\n0 '+offsets.length+'\n0000000000 65535 f \n',...offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n'),
    'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
  return new Blob(parts,{type:'application/pdf'});
}
async function createRentReceiptPdf(paper) {
  // Lay out at a fixed width so the downloaded receipt is independent of screen size.
  const staging=document.createElement('div');
  staging.style.cssText='position:fixed;left:-2000px;top:0;width:900px;pointer-events:none';
  const copy=paper.cloneNode(true);
  staging.append(copy);
  document.body.append(staging);
  try {
    await Promise.all([...copy.querySelectorAll('img')].map(img=>img.decode()));
    await document.fonts.ready;
    const bounds=copy.getBoundingClientRect();
    const canvas=document.createElement('canvas');
    canvas.width=Math.ceil(bounds.width*2);
    canvas.height=Math.ceil(bounds.height*2);
    const ctx=canvas.getContext('2d');
    ctx.scale(2,2);
    ctx.translate(-bounds.left,-bounds.top);
    ctx.fillStyle='#fff';
    ctx.fillRect(bounds.left,bounds.top,bounds.width,bounds.height);
    const box=(rect,color,inset=0)=>{
      ctx.strokeStyle=color;
      ctx.lineWidth=1;
      ctx.strokeRect(rect.left+inset+.5,rect.top+inset+.5,rect.width-2*inset-1,rect.height-2*inset-1);
    };
    box(bounds,'#25232a');
    box(bounds,'#25232a',2);
    for(const img of copy.querySelectorAll('img')){
      const rect=img.getBoundingClientRect(),clip=img.parentElement.getBoundingClientRect();
      ctx.save();
      ctx.beginPath();
      ctx.rect(clip.left,clip.top,clip.width,clip.height);
      ctx.clip();
      ctx.filter=getComputedStyle(img).filter;
      ctx.drawImage(img,rect.left,rect.top,rect.width,rect.height);
      ctx.restore();
    }
    for(const el of copy.querySelectorAll('.receipt-value-number,.rent-receipt-amount')){
      box(el.getBoundingClientRect(),'#25232a');
    }
    for(const line of copy.querySelectorAll('.rent-receipt-signature span')){
      const rect=line.getBoundingClientRect();
      const style=getComputedStyle(line);
      const thickness=parseFloat(style.borderBottomWidth);
      ctx.fillStyle=style.borderBottomColor;
      ctx.fillRect(rect.left,rect.bottom-thickness,rect.width,thickness);
    }
    const walker=document.createTreeWalker(copy,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    while(walker.nextNode()){
      const node=walker.currentNode;
      const style=getComputedStyle(node.parentElement);
      const runs=[];
      const graphemes=new Intl.Segmenter('hi',{granularity:'grapheme'});
      for(const {segment,index} of graphemes.segment(node.data)){
        range.setStart(node,index);
        range.setEnd(node,index+segment.length);
        const rect=range.getBoundingClientRect();
        const last=runs.at(-1);
        if(!rect.width){
          if(last)last.end=index+segment.length;
          continue;
        }
        if(last && Math.abs(last.top-rect.top)<1)last.end=index+segment.length;
        else runs.push({start:index,end:index+segment.length,top:rect.top,left:rect.left,height:rect.height});
      }
      ctx.font=style.fontStyle+' '+style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
      ctx.fillStyle='#111';
      ctx.textBaseline='middle';
      for(const run of runs)ctx.fillText(node.data.slice(run.start,run.end),run.left,run.top+run.height/2);
      if(node.parentElement.matches('.receipt-period-lines strong,.rent-receipt-formline strong')){
        const rect=node.parentElement.getBoundingClientRect();
        const step=parseFloat(style.lineHeight)||rect.height;
        ctx.fillStyle='#111';
        const thickness=parseFloat(getComputedStyle(copy).getPropertyValue('--receipt-rule-px'))||2;
        for(let y=rect.top+step;y<=rect.bottom+.5;y+=step)ctx.fillRect(rect.left,y-thickness,rect.width,thickness);
      }
    }
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.96));
    if(!jpeg)throw new Error('PDF raster failed');
    return receiptPdfBlob(await jpeg.arrayBuffer(),canvas.width,canvas.height);
  } finally {
    staging.remove();
  }
}
function saveRentReceiptPdf(pdf,filename) {
  const url=URL.createObjectURL(pdf);
  const link=document.createElement('a');
  link.href=url;
  link.download=filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
async function rentReceiptPdfPayload(markup) {
  const template=document.createElement('template');
  template.innerHTML=markup;
  const pdf=await createRentReceiptPdf(template.content.firstElementChild);
  if(pdf.size>3*1024*1024)throw new Error('रसीद PDF का आकार बहुत बड़ा है।');
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=()=>reject(new Error('रसीद PDF तैयार नहीं हुई।'));
    reader.readAsDataURL(pdf);
  });
}
function openRentReceipt(id,confirmOnSave=false,isDeposit=false) {
  const l=isDeposit?lease(id):null;
  const receipt=isDeposit?(l?.deposit_method&&l.deposit>0?{id,lease_id:id,receipt_number:l.deposit_receipt_number,paid_on:l.deposit_paid_on,amount:l.deposit,method:l.deposit_method,transaction_id:l.deposit_reference,edited_at:l.deposit_receipt_edited_at,isDeposit:true,items:[{lease_id:id,month:'deposit'}]}:null):receiptRows().find(item=>item.id===id);
  if (!receipt) {window.alert('रसीद नहीं मिली। किराये की रसीदें फिर से खोलें।');return;}
  const rental=lease(receipt.lease_id);
  const renter=tenantFor(rental);
  const markup=rentReceiptMarkup(receipt);
  let requestId=crypto.randomUUID();
  const draw=(status='')=>{
    modal.innerHTML='<div class="rent-receipt-preview">'+markup+
      '<div class="toolbar"><div><button type="button" data-receipt-print>प्रिंट करें</button> '+
      '<button type="button" data-receipt-download>PDF डाउनलोड करें</button> '+
      (isDeposit?'<button type="button" data-deposit-edit>रसीद सुधारें</button> ':'')+
      '<button type="button" class="primary" data-receipt-whatsapp>WhatsApp</button></div><button type="button" data-receipt-close>बंद करें</button></div>'+
      '<p role="status">'+escape(status)+'</p></div>';
    modal.querySelector('[data-receipt-close]').onclick=()=>modal.close();
    modal.querySelector('[data-deposit-edit]')?.addEventListener('click',()=>{
      modal.close();
      openDepositReceiptForm(id);
    });
    modal.querySelector('[data-receipt-print]').onclick=async event=>{
      const button=event.currentTarget;
      const out=document.querySelector('#print');
      button.disabled=true;
      try {
        out.innerHTML=markup;
        await Promise.all([...out.querySelectorAll('img')].map(img=>img.decode()));
        window.print();
      } catch {
        modal.querySelector('[role=status]').textContent='रसीद का नमूना नहीं खुला। फिर कोशिश करें।';
      } finally {button.disabled=false;}
    };
    modal.querySelector('[data-receipt-download]').onclick=async ({currentTarget:button})=>{
      const filename=((isDeposit?'सुरक्षा राशि रसीद ':'रसीद ')+(receipt.receipt_number||receipt.id)+' - '+(renter?.name||rental.tenant))
        .replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').slice(0,170)+'.pdf';
      button.disabled=true;
      try {saveRentReceiptPdf(await createRentReceiptPdf(modal.querySelector('.rent-receipt-paper')),filename);}
      catch {modal.querySelector('[role=status]').textContent='PDF डाउनलोड नहीं बना। फिर कोशिश करें या प्रिंट से PDF सेव करें।';}
      finally {button.disabled=false;}
    };
    modal.querySelector('[data-receipt-whatsapp]').onclick=confirm;
    if (!modal.open) modal.showModal();
  };
  const confirm=()=>confirmShopWhatsApp({
    description:(isDeposit?'सुरक्षा राशि रसीद ':'किराया रसीद ')+(receipt.receipt_number||receipt.id)+' · '+(renter?.name||rental.tenant)+' · '+money(receipt.amount),
    phone:renter?.phone||rental.phone,
    send:async phone=>{
      let pdf;
      try {pdf=await rentReceiptPdfPayload(markup);}
      catch {throw new Error('WhatsApp के लिए रसीद PDF तैयार नहीं हुई। फिर कोशिश करें।');}
      return api(isDeposit?'send-deposit-receipt':'send-rent-receipt',{id,phone,requestId,pdf});
    },
    done:result=>{
      requestId=crypto.randomUUID();
      showReminderReport({title:'रसीद WhatsApp डिलीवरी रिपोर्ट',back:()=>draw(),rows:[{name:renter?.name||rental.tenant,messageId:result.message_id,error:!result.message_id}],sending:false});
    },
    back:()=>draw()
  });
  if (confirmOnSave) confirm();
  else draw();
}
function receiptActionFor(leaseId,period) {
  const payment=ledger.payments.find(item=>item.lease_id===leaseId && item.month===period);
  return payment?' '+action('print',payment.receipt_group||payment.id,'रसीद देखें / प्रिंट करें'):'';
}
function paymentCategory(period,current) {
  return period==='opening' || period<current ? 'arrears' : period===current ? 'current' : 'advance';
}
function openDashboardPayment() {
  const due=tenantOutstandingData(ledger.today.slice(0,7))
    .sort((a,b)=>a.name.localeCompare(b.name,'hi'));
  modal.innerHTML='<h2>किराया जमा करें</h2>'+
    (due.length?'<form><label>मार्केट चुनें<select name="market">'+marketOptions('',true)+'</select></label>'+
      '<label>किरायेदार चुनें<select name="renter" required></select></label>'+
      '<button class="primary" type="submit">पूरा बकाया भरें</button></form>':
      '<p>किसी किरायेदार का किराया बकाया नहीं है।</p>')+
    '<button type="button" id="cancel">बंद करें</button>';
  modal.querySelector('#cancel').onclick=()=>modal.close();
  const form=modal.querySelector('form');
  if (form) {
    const market=form.elements.namedItem('market');
    const renter=form.elements.namedItem('renter');
    const button=form.querySelector('[type="submit"]');
    const updateRenters=()=>{
      const previous=renter.value;
      const options=due.map((row,index)=>row.shops.some(item=>matchesMarket(item.leasedShop,market.value))
        ? '<option value="'+index+'">'+escape(row.name+(row.phone?' · '+formatMobile(row.phone):'')+
          ' · '+row.shops.map(item=>item.market+' '+item.shop).join(', '))+' · '+money(row.total)+'</option>'
        : '').join('');
      renter.innerHTML='<option value="">'+(options?'किरायेदार चुनें':'इस मार्केट में कोई बकायेदार नहीं है')+'</option>'+options;
      if ([...renter.options].some(option=>option.value===previous)) renter.value=previous;
      renter.disabled=button.disabled=!options;
    };
    market.onchange=updateRenters;
    updateRenters();
    form.onsubmit=event=>{
      event.preventDefault();
      if (!renter.value) return;
      const row=due[Number(renter.value)];
      modal.close();
      openTenantPayment(row.id?'tenant-payment':'payment',row.id||row.leaseId,'',true);
    };
  }
  modal.showModal();
}
function openTenantPayment(name,id,shopId='',fillDue=false) {
  const combined = name==='tenant-payment';
  const leases = combined
    ? ledger.leases.filter(l=>l.tenant_id===id && (!shopId || l.shop_id===shopId)).sort(compareLeaseShops)
    : [lease(id)];
  const current = ledger.today.slice(0,7);
  const paymentOptions = leases.map(l=>({l,periods:payablePeriods(l)})).filter(({periods})=>periods.length);
  if (!paymentOptions.length) { window.alert('जमा करने के लिए कोई किराया बाकी नहीं है।'); return; }
  const periodFields = paymentOptions.map(({l,periods})=>{
    const fields = periods.map(([key,balance])=>{
      const type = key==='opening' ? '' : key<current ? 'बकाया · ' : key===current ? 'चालू · ' : 'एडवांस · ';
      return '<label>'+type+paymentPeriod({month:key})+' (बाकी '+money(balance)+')'+
        '<input type="number" name="period_'+escape(l.id)+'/'+key+'" step=".01" min="0" max="'+balance/100+'"></label>';
    }).join('');
    const label = escape(shopLabel(shop(l.shop_id)));
    return '<h3>'+label+'</h3>'+fields;
  }).join('');
  const months = [...new Set(paymentOptions.flatMap(({periods})=>periods.map(([key])=>key))
    .filter(key=>paymentCategory(key,current)==='advance'))].sort();
  const categories = new Set(paymentOptions.flatMap(({periods})=>periods.map(([key])=>paymentCategory(key,current))));
  const quickFill = '<div class="payment-quick-actions">'+
    '<button type="button" data-fill="current"'+(!categories.has('current')||categories.has('arrears')?' disabled':'')+'>चालू माह</button> '+
    '<button type="button" data-fill="arrears"'+(categories.has('arrears')?'':' disabled')+'>बकाया</button>'+
    (months.length?' <button type="button" id="select-advance" aria-controls="advance-controls" aria-expanded="false"'+(categories.has('arrears')||categories.has('current')?' disabled':'')+'>एडवांस जमा करें</button>':'')+
    '</div>'+
    (months.length?'<div id="advance-controls" hidden>'+
      '<div id="advance-month-selectors"><label>एडवांस का महीना<select id="advance-month-0" data-advance-month><option value="">महीना चुनें</option>'+
      months.map(m=>'<option value="'+escape(m)+'">'+showMonth(m)+'</option>').join('')+
      '</select></label></div>'+
      '<button type="button" id="add-advance-month" hidden>एक माह और जोड़ें</button>'+
      '</div>':'')+
    '<p id="payment-fill-status" role="status"></p>';
  const paymentId=crypto.randomUUID();
  const tenant = combined ? ledger.tenants.find(t=>t.id===id) : tenantFor(leases[0]);
  dialog('किराया जमा करें','<p>'+escape(tenant?.name ?? leases[0].tenant)+'</p>'+
    quickFill+'<div id="payment-period-fields" hidden>'+periodFields+'</div>'+
    '<p>कुल भुगतान <strong id="payment-total"></strong></p>'+
    '<label>रसीद नंबर<input name="receipt_number" maxlength="60" required></label>'+
    '<label>भुगतान की तारीख<input type="date" name="paid_on" value="'+ledger.today+'" max="'+ledger.today+'" required></label>'+
    '<label>भुगतान का तरीका<select name="method"><option value="Cash">नकद</option><option value="UPI">यूपीआई</option></select></label>'+
    '<label id="transaction-field" hidden>यूपीआई ट्रांज़ैक्शन आईडी<input name="transaction_id" maxlength="100" disabled></label>',
    'payments',({receipt_number,paid_on,method,transaction_id,...amounts})=>{
      const items = Object.entries(amounts).map(([key,value])=>{
        const [lease_id,month] = key.slice(7).split('/');
        return {lease_id,month,amount:minor(value)};
      }).filter(item=>item.amount>0);
      if (!items.length) throw new Error('किसी महीने या बकाये की राशि चुनें।');
      return {id:paymentId,receipt_number,paid_on,method,transaction_id,items};
    },'भुगतान सेव करें',()=>openRentReceipt(paymentId,true));
  const paymentFields = [...modal.querySelectorAll('[name^="period_"]')];
  const updateTotal = ()=>{modal.querySelector('#payment-total').textContent=money(paymentFields.reduce((sum,input)=>sum+minor(input.value),0));};
  const currentFields = paymentFields.filter(input=>paymentCategory(input.name.split('/')[1],current)==='current');
  const arrearsFields = paymentFields.filter(input=>paymentCategory(input.name.split('/')[1],current)==='arrears');
  const advanceFields = paymentFields.filter(input=>paymentCategory(input.name.split('/')[1],current)==='advance');
  const fillStatus = modal.querySelector('#payment-fill-status');
  const currentButton = modal.querySelector('[data-fill="current"]');
  const arrearsButton = modal.querySelector('[data-fill="arrears"]');
  const advanceButton = modal.querySelector('#select-advance');
  const fieldsIncluded = fields=>fields.every(input=>
    Math.round(Number(input.value||0)*100)>=Math.round(Number(input.max||0)*100));
  if (fillDue) {
    for (const input of [...arrearsFields,...currentFields]) input.value=input.max;
    fillStatus.textContent='चालू माह तक का पूरा बकाया भर दिया गया है।';
  }
  const updatePaymentButtons = () => {
    if (arrearsButton) arrearsButton.disabled=!arrearsFields.length;
    if (currentButton) currentButton.disabled=!currentFields.length || !fieldsIncluded(arrearsFields);
    if (advanceButton) advanceButton.disabled=!advanceFields.length ||
      !fieldsIncluded(arrearsFields) || !fieldsIncluded(currentFields);
  };
  for (const input of paymentFields) input.addEventListener('input',()=>{
    updateTotal();
    updatePaymentButtons();
  });
  for (const button of modal.querySelectorAll('[data-fill]')) {
    button.addEventListener('click',()=>{
      if (button.dataset.fill==='current' && !fieldsIncluded(arrearsFields)) return;
      for (const input of paymentFields) {
        if (paymentCategory(input.name.split('/')[1],current)===button.dataset.fill) input.value=input.max;
      }
      updateTotal();
      updatePaymentButtons();
      fillStatus.textContent=button.dataset.fill==='arrears'
        ? 'बकाया कुल भुगतान में जुड़ गया है।'
        : 'चालू माह का किराया कुल भुगतान में जुड़ गया है।';
    });
  }
  const advanceControls = modal.querySelector('#advance-controls');
  const advanceSelectors = modal.querySelector('#advance-month-selectors');
  const addAdvanceButton = modal.querySelector('#add-advance-month');
  let advanceSelectCount=1;
  const selectedAdvanceMonths = () => [...advanceSelectors.querySelectorAll('[data-advance-month]')]
    .map(select=>select.value).filter(Boolean);
  const refreshAdvanceSelectors = () => {
    const selects=[...advanceSelectors.querySelectorAll('[data-advance-month]')];
    const selected=selects.map(select=>select.value).filter(Boolean);
    for (const select of selects) {
      const keep=select.value;
      select.innerHTML='<option value="">महीना चुनें</option>'+
        months.filter(month=>month===keep || !selected.includes(month))
          .map(month=>'<option value="'+escape(month)+'">'+showMonth(month)+'</option>').join('');
      select.value=keep;
    }
  };
  const updateAdvancePayments = () => {
    const selected=new Set(selectedAdvanceMonths());
    for (const input of advanceFields) {
      const period=input.name.split('/')[1];
      input.value=selected.has(period)?input.max:'';
    }
    updateTotal();
    refreshAdvanceSelectors();
    const selects=advanceSelectors.querySelectorAll('[data-advance-month]');
    const selectedCount=selected.size;
    addAdvanceButton.hidden=selectedCount===0;
    addAdvanceButton.disabled=selects.length>=months.length;
    fillStatus.textContent=selectedCount
      ? [...selected].map(showMonth).join(' और ')+' का एडवांस कुल भुगतान में जुड़ गया है।'
      : '';
  };
  advanceButton?.addEventListener('click',()=>{
    if (!fieldsIncluded(arrearsFields) || !fieldsIncluded(currentFields)) return;
    advanceControls.hidden=false;
    advanceButton.setAttribute('aria-expanded','true');
    advanceSelectors.querySelector('[data-advance-month]')?.focus();
  });
  advanceSelectors?.addEventListener('change',event=>{
    if (event.target.matches('[data-advance-month]')) updateAdvancePayments();
  });
  addAdvanceButton?.addEventListener('click',()=>{
    const selects=advanceSelectors.querySelectorAll('[data-advance-month]');
    if (selectedAdvanceMonths().length===0 || selects.length>=months.length) return;
    const id='advance-month-'+advanceSelectCount++;
    advanceSelectors.insertAdjacentHTML('beforeend','<label>एक और एडवांस महीना<select id="'+id+'" data-advance-month><option value="">महीना चुनें</option>'+
      months.map(m=>'<option value="'+escape(m)+'">'+showMonth(m)+'</option>').join('')+
      '</select></label>');
    refreshAdvanceSelectors();
    advanceSelectors.querySelector('#'+id)?.focus();
    updateAdvancePayments();
  });
  updatePaymentButtons();
  updateTotal();
  const method=modal.querySelector('[name="method"]');
  const field=modal.querySelector('#transaction-field');
  const input=field.querySelector('input');
  method.addEventListener('change',()=>{
    const upi=method.value==='UPI';
    field.hidden=!upi;
    input.disabled=!upi;
    input.required=upi;
  });
}
logout.onclick=async ()=>{
  logout.disabled=true;
  try { await api('logout',{}); }
  catch (error) { if(error.status!==401){window.alert((error instanceof TypeError ? 'इंटरनेट कनेक्शन जाँचकर फिर कोशिश करें।' : error.message));return;} }
  finally {logout.disabled=false;}
  ledger=null;
  bazaarRows=undefined;
  bazaarRange=undefined;
  bazaarSummary=undefined;
  bazaarError='';
  month=null;
  location.hash='dashboard';
  render();
};
window.addEventListener('hashchange',()=>render());
window.addEventListener('offline',updateConnectionStatus);
window.addEventListener('online',()=>{
  updateConnectionStatus();
  if (!ledger) void load();
});
updateConnectionStatus();
void clearLegacyMobileCache().catch(()=>{});
void load();
