import {isPayuMethod,onlineMethodLabels} from './payu-methods.js';
import {receiptNumberLayout} from '../public/receipt-number.js';
// PayU receipt WhatsApp outbox. Payment settlement never depends on message delivery.
const digits = value => String(value ?? '').replace(/\D/g, '');
export function indianMobile(value) {
  let phone = digits(value);
  if (phone.length === 12 && phone.startsWith('91')) phone = phone.slice(2);
  return /^[1-9][0-9]{9}$/.test(phone) ? phone : '';
}
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0,350) || '—';
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const now = () => Date.now();

export async function ensurePayuWhatsApp(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS payu_receipt_recipients (
    order_id TEXT PRIMARY KEY, payer_phone TEXT NOT NULL, tenant_phone TEXT NOT NULL,
    created_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS payu_receipt_whatsapp (
    order_id TEXT NOT NULL, phone TEXT NOT NULL, role TEXT NOT NULL,
    status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, message_id TEXT,
    error_code TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY(order_id, phone))`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS whatsapp_delivery (
    message_id TEXT PRIMARY KEY, status TEXT NOT NULL, rank INTEGER NOT NULL, error_code TEXT)`).run();
}

// Save the checkout phone once; a second visitor cannot substitute a recipient.
export async function rememberPayuRecipient(db, order, phone) {
  const payer = indianMobile(phone);
  if (!payer || order.mode !== 'live' || !order.snapshot) return false;
  const snapshot = JSON.parse(order.snapshot);
  const anchor = await db.prepare(`SELECT t.phone AS tenant_phone,l.phone AS lease_phone
    FROM leases l LEFT JOIN tenants t ON t.id=l.tenant_id WHERE l.id=?`)
    .bind(snapshot.items[0].lease_id).first();
  const tenant = indianMobile(anchor?.tenant_phone) || indianMobile(anchor?.lease_phone);
  await db.prepare(`INSERT OR IGNORE INTO payu_receipt_recipients (order_id,payer_phone,tenant_phone,created_at)
    VALUES(?,?,?,?)`).bind(order.id,payer,tenant,now()).run();
  const stored = await db.prepare('SELECT payer_phone FROM payu_receipt_recipients WHERE order_id=?').bind(order.id).first();
  return stored?.payer_phone === payer;
}

export function receiptWhatsAppConfig(env) {
  const token=env.WHATSAPP_ACCESS_TOKEN, sender=String(env.WHATSAPP_PHONE_NUMBER_ID||'').trim();
  const version=String(env.WHATSAPP_GRAPH_API_VERSION||'v27.0').trim();
  const template=String(env.WHATSAPP_RECEIPT_DETAILS_PDF_TEMPLATE_NAME||'rent_receipt_details_pdf_hi').trim();
  const fallback=String(env.WHATSAPP_RECEIPT_PDF_TEMPLATE_NAME||'rent_receipt_pdf_hi').trim();
  const account=String(env.PAYU_RECEIPT_BROWSER_ACCOUNT_ID||env.CF_ACCOUNT_ID||'').trim();
  const browserToken=String(env.PAYU_RECEIPT_BROWSER_TOKEN||'').trim();
  const enabled=env.PAYU_AUTO_RECEIPT_WHATSAPP==='true';
  const configured=enabled && typeof token==='string' && token.length>=20 && /^\d{5,30}$/.test(sender) &&
    /^v\d+\.\d+$/.test(version) && /^[a-z0-9_]+$/.test(template) && /^[a-z0-9_]+$/.test(fallback) &&
    /^[a-f0-9]{32}$/i.test(account) && browserToken.length>=20;
  return {enabled,configured,token,sender,version,template,fallback,account,browserToken};
}

async function enqueue(db, order) {
  if (order.mode!=='live' || order.status!=='PAID') return false;
  // Do not contact recipients for pre-rollout orders without a recorded checkout number.
  const contact=await db.prepare('SELECT payer_phone,tenant_phone FROM payu_receipt_recipients WHERE order_id=?').bind(order.id).first();
  if (!contact) return false;
  const payer=indianMobile(contact.payer_phone), tenant=indianMobile(contact.tenant_phone);
  const recipients=new Map();
  if (tenant) recipients.set(tenant,'TENANT');
  if (payer) recipients.set(payer,recipients.has(payer)?'BOTH':'PAYER');
  for (const [phone,role] of recipients) {
    await db.prepare(`INSERT OR IGNORE INTO payu_receipt_whatsapp(order_id,phone,role,status,updated_at)
      VALUES(?,?,?,'PENDING',?)`).bind(order.id,phone,role,now()).run();
  }
  return Boolean(recipients.size);
}

async function receiptData(db,order) {
  const {results:items}=await db.prepare(`SELECT p.id,p.month,p.amount,p.paid_on,p.method,p.receipt_number,p.transaction_id,
    COALESCE(t.name,l.tenant) AS tenant,s.code AS shop,COALESCE(m.name,'बिना मार्केट') AS market
    FROM payments p JOIN leases l ON l.id=p.lease_id JOIN shops s ON s.id=l.shop_id
    LEFT JOIN tenants t ON t.id=l.tenant_id LEFT JOIN markets m ON m.id=s.market_id
    WHERE p.receipt_group=? OR (p.receipt_group IS NULL AND p.id=?) ORDER BY p.rowid`).bind(order.receipt_id,order.receipt_id).all();
  const receipt=items.find(item=>item.id===order.receipt_id);
  const total=items.reduce((sum,item)=>sum+Number(item.amount),0);
  if (!receipt || !isPayuMethod(receipt.method) || total!==order.amount || receipt.transaction_id!==order.payu_id ||
      items.some(item=>item.method!==receipt.method || item.transaction_id!==order.payu_id)) throw new Error('RECEIPT_MISMATCH');
  const monthFormat=new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long',year:'numeric'});
  const months=[...new Set(items.map(item=>item.month))];
  const calendar=months.filter(month=>/^\d{4}-(0[1-9]|1[0-2])$/.test(month)).sort();
  const periods=[...(months.includes('opening')?['शुरुआती बकाया']:[]),...calendar.map(month=>monthFormat.format(new Date(month+'-01T00:00:00Z')))];
  const shops=[...new Set(items.map(item=>item.market+' / '+item.shop))];
  const receiptNo=receipt.receipt_number||receipt.id, date=receipt.paid_on.split('-').reverse().join('/');
  const amount=(total/100).toLocaleString('en-IN',{minimumFractionDigits:total%100?2:0,maximumFractionDigits:2})+'/-';
  const params=[receipt.tenant,receiptNo,date,shops.join(', '),periods.join(', '),
    (total/100).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}),onlineMethodLabels[receipt.method],receiptNo].map(clean);
  const filename='Receipt-'+String(receiptNo).replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(0,100)+'.pdf';
  let artwork='';
  // Receipt artwork is local D1 data; never expose a public receipt URL.
  try {
    const row=await db.prepare('SELECT image FROM rent_receipt_artwork WHERE id=1').first();
    if (row?.image && row.image.length<=180000 && /^[A-Za-z0-9+/]+={0,2}$/.test(row.image)) {
      const header=atob(row.image.slice(0,16));
      if (header.slice(0,4)==='RIFF' && header.slice(8,12)==='WEBP') artwork='data:image/webp;base64,'+row.image;
    }
  } catch (error) {
    if (!String(error).includes('no such table')) throw error;
  }
  return {name:receipt.tenant,receiptNo,date,amount,periods:periods.join(', '),shops:shops.join(', '),monthCount:calendar.length,
    reference:receipt.transaction_id,method:receipt.method,methodLabel:onlineMethodLabels[receipt.method],artwork,params,filename};
}

export function autoReceiptHtml(d) {
  const amount='<strong class="amount">'+escape(d.amount)+'</strong>';
  const numberLayout=receiptNumberLayout(d.receiptNo);
  const numberMarkup=numberLayout.fitClass?numberLayout.lines.map(part=>'<span class="receipt-number-line">'+escape(part)+'</span>').join(''):escape(d.receiptNo);
  const markup=d.artwork?`<article class="receipt signed">
    <div class="overlay top"><img src="${escape(d.artwork)}" alt=""><strong class="number${numberLayout.fitClass}">${numberMarkup}</strong>
    <strong class="date">${escape(d.date)}</strong><strong class="tenant">${escape(d.name)}</strong></div>
    <div class="period"><div><b>माह</b><strong>${escape(d.periods)}</strong></div><div><b>दुकान संख्या</b><strong>${escape(d.shops)}</strong></div>
    <small>कुल माह ${escape(d.monthCount)}</small></div><div class="overlay bottom"><img src="${escape(d.artwork)}" alt="">${amount}</div>
    <p class="ref">${escape(d.methodLabel||"यूपीआई")} · PayU संदर्भ: ${escape(d.reference)}</p></article>`:
    `<article class="receipt"><header><h2>मासकॉम किराया रसीद</h2><small>M/S MASSCOM INFOTECH SOLUTIONS</small></header>
    <div class="idrow"><b>नं ${escape(d.receiptNo)}</b><b>दिनांक ${escape(d.date)}</b></div>
    <p>श्री <strong>${escape(d.name)}</strong> से किराया प्राप्त किया।</p>
    <p>माह <strong>${escape(d.periods)}</strong></p><p>दुकान संख्या <strong>${escape(d.shops)}</strong></p>
    <p>कुल माह ${escape(d.monthCount)} · ${escape(d.methodLabel||"यूपीआई")}</p><p class="ref">PayU संदर्भ: ${escape(d.reference)}</p><footer>₹ ${amount}</footer></article>`;
  return `<!doctype html><html lang="hi"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">
  <style>@page{size:A5 landscape;margin:7mm}*{box-sizing:border-box}html,body{margin:0;color:#111;background:white;font-family:"Noto Sans Devanagari",Arial,sans-serif;font-size:15px;print-color-adjust:exact}
  .receipt{border:3px double #25232a;width:100%;padding:13px;overflow-wrap:anywhere}.receipt header{text-align:center;margin-bottom:15px}.receipt h2{margin:0;font-size:25px}.idrow{display:flex;justify-content:space-between;gap:12px}.receipt p{margin:13px 0}.receipt footer{display:inline-block;padding:6px;border:2px solid;font-size:22px;font-weight:bold}
  .signed{padding:0}.overlay{position:relative;container-type:inline-size;overflow:hidden}.overlay img{display:block;width:100%;height:auto}.top{aspect-ratio:1343/352}.bottom{aspect-ratio:1343/218}.bottom img{position:absolute;bottom:0}
  .overlay strong{position:absolute;line-height:1.18;font-size:3cqw;overflow-wrap:anywhere}.number{left:6.3%;top:46.3%;min-width:10%;max-width:28%;text-align:center;border:1px solid;border-radius:.18em;padding:.12em .3em;font-size:2.2cqw}.number.receipt-number-fitted{width:27%;max-width:27%;font-family:ui-monospace,Consolas,monospace;font-size:2.1cqw;line-height:1.15;padding:.12em .3em;font-variant-numeric:tabular-nums}.number.receipt-number-compact{font-size:1.75cqw}.number.receipt-number-extra-compact{font-size:1.3cqw}.receipt-number-fitted .receipt-number-line{display:block;white-space:nowrap;overflow-wrap:normal}.date{left:75.7%;top:49.5%;width:22%}.tenant{left:8.5%;top:80.1%;width:86.5%}
  .period{display:grid;grid-template-columns:1fr 1fr;gap:1%;container-type:inline-size;padding:1.15% 1.9% .2%;row-gap:.25em}.period>div{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.45em;align-items:start}.period b{white-space:nowrap;font-size:3.2cqw}.period strong{min-width:0;overflow-wrap:anywhere;font-size:2.7cqw;line-height:1.55;background:repeating-linear-gradient(to bottom,transparent 0 calc(1.55em - 2px),#111 calc(1.55em - 2px) 1.55em)}.period small{grid-column:1/-1;font-weight:700;font-size:2.1cqw}
  .overlay .amount{left:8.8%;top:50.8%;width:23.6%;height:39.45%;display:grid;place-items:center;white-space:nowrap;font-size:3.3cqw;line-height:1}.signed .ref{font-size:10px;margin:3px 9px 5px}.ref{font-size:12px}</style></head><body>${markup}</body></html>`;
}

async function createPdf(config,data) {
  const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+config.account+'/browser-run/pdf',{
    method:'POST',headers:{Authorization:'Bearer '+config.browserToken,'Content-Type':'application/json'},
    body:JSON.stringify({html:autoReceiptHtml(data),pdfOptions:{format:'a5',landscape:true,preferCSSPageSize:true,printBackground:true,displayHeaderFooter:false},viewport:{width:900,height:650}}),
    signal:AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error('PDF_HTTP_'+response.status);
  const content=new Uint8Array(await response.arrayBuffer());
  if (content.length<5 || content.length>3*1024*1024 || new TextDecoder().decode(content.slice(0,5))!=='%PDF-') throw new Error('INVALID_PDF');
  return content;
}
// Admin-only, synthetic test: no payer information, ledger changes, or Meta messages.
export async function checkPayuReceiptPdf(env) {
  const config=receiptWhatsAppConfig(env);
  if (!config.configured) return {ok:false,error:'PDF_OR_WHATSAPP_NOT_CONFIGURED'};
  try {
    const pdf=await createPdf(config,{name:'Test Tenant',receiptNo:'TEST-PDF',date:'01/01/2026',amount:'100/-',periods:'जनवरी 2026',shops:'Market / 001',monthCount:1,reference:'TEST'});
    return {ok:true,bytes:pdf.byteLength};
  } catch (error) {
    return {ok:false,error:/^(INVALID_PDF|PDF_HTTP_\d+)$/.test(error?.message)?error.message:'PDF_PREPARATION_FAILED'};
  }
}
async function uploadPdf(config,pdf,filename) {
  const form=new FormData();form.set('messaging_product','whatsapp');form.set('file',new Blob([pdf],{type:'application/pdf'}),filename);
  const response=await fetch('https://graph.facebook.com/'+config.version+'/'+config.sender+'/media',{
    method:'POST',headers:{Authorization:'Bearer '+config.token},body:form,signal:AbortSignal.timeout(8000)});
  const result=await response.json();
  if (!response.ok || !/^\d+$/.test(result.id)) throw new Error('MEDIA_HTTP_'+response.status);
  return result.id;
}
async function finish(db,orderId,phone,status,error,messageId,expectedStatus,expectedStamp) {
  await db.prepare(`UPDATE payu_receipt_whatsapp SET status=?,error_code=?,message_id=?,updated_at=? WHERE order_id=? AND phone=? AND status=? AND updated_at=?`)
    .bind(status,error,messageId,now(),orderId,phone,expectedStatus,expectedStamp).run();
}
async function sendMessage(config,phone,mediaId,data,name,values) {
  const response=await fetch('https://graph.facebook.com/'+config.version+'/'+config.sender+'/messages',{
    method:'POST',headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/json'},signal:AbortSignal.timeout(8000),
    body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to:'91'+phone,type:'template',template:{name,language:{code:'hi'},components:[
      {type:'header',parameters:[{type:'document',document:{id:mediaId,filename:data.filename}}]},
      {type:'body',parameters:values.map(text=>({type:'text',text}))}]}})});
  return {response,result:await response.json()};
}

export async function deliverPayuWhatsApp(db,env,order) {
  if (order.mode!=='live' || order.status!=='PAID' || !await enqueue(db,order)) return;
  const config=receiptWhatsAppConfig(env);
  if (!config.configured) return;
  const stamp=now();
  // Claim each recipient atomically. Preparing can safely be retried after a crash;
  // SENDING/UNKNOWN cannot, since Meta may already have accepted that message.
  const candidates=(await db.prepare(`SELECT phone FROM payu_receipt_whatsapp WHERE order_id=? AND attempts<5
    AND (status IN ('PENDING','RETRY') OR (status='PREPARING' AND updated_at<?))`).bind(order.id,stamp-120000).all()).results;
  const claimed=[];
  for (const {phone} of candidates) {
    const result=await db.prepare(`UPDATE payu_receipt_whatsapp SET status='PREPARING',attempts=attempts+1,updated_at=?,error_code=NULL
      WHERE order_id=? AND phone=? AND attempts<5 AND (status IN ('PENDING','RETRY') OR (status='PREPARING' AND updated_at<?))`)
      .bind(stamp,order.id,phone,stamp-120000).run();
    if (result.meta.changes) claimed.push(phone);
  }
  if (!claimed.length) return;
  let data,mediaId;
  try {data=await receiptData(db,order);mediaId=await uploadPdf(config,await createPdf(config,data),data.filename);}
  catch (error) {
    const code=/^(RECEIPT_MISMATCH|INVALID_PDF|PDF_HTTP_\d+|MEDIA_HTTP_\d+)$/.test(error?.message)?error.message:'PREPARATION_FAILED';
    await Promise.all(claimed.map(phone=>finish(db,order.id,phone,code==='RECEIPT_MISMATCH'?'FAILED':'RETRY',code,null,'PREPARING',stamp)));
    return;
  }
  await Promise.all(claimed.map(async phone=>{
    // Persist before the irreversible outbound message. Uncertain responses must not be retried automatically.
    const sendStamp=now();
    const lock=await db.prepare(`UPDATE payu_receipt_whatsapp SET status='SENDING',updated_at=? WHERE order_id=? AND phone=? AND status='PREPARING' AND updated_at=?`)
      .bind(sendStamp,order.id,phone,stamp).run();
    if (!lock.meta.changes) return;
    try {
      let {response,result}=await sendMessage(config,phone,mediaId,data,config.template,data.params);
      if (!response.ok && String(result.error?.code)==='132001' && config.fallback!==config.template) {
        ({response,result}=await sendMessage(config,phone,mediaId,data,config.fallback,data.params.slice(0,2)));
      }
      const messageId=result.messages?.[0]?.id;
      if (response.ok && typeof messageId==='string' && messageId.startsWith('wamid.')) return finish(db,order.id,phone,'ACCEPTED',null,messageId,'SENDING',sendStamp);
      const code=String(result.error?.code||'');
      const knownError=/^\d+$/.test(code)?'META_'+code:'META_HTTP_'+response.status;
      const definite=response.status>=400 && response.status<500 && Boolean(result.error);
      return finish(db,order.id,phone,definite?(response.status===429?'RETRY':'FAILED'):'UNKNOWN',knownError,null,'SENDING',sendStamp);
    } catch {return finish(db,order.id,phone,'UNKNOWN','META_RESPONSE_UNCERTAIN',null,'SENDING',sendStamp);}
  }));
}

export async function payuWhatsAppReport(db) {
  const {results}=await db.prepare(`SELECT n.order_id,n.phone,n.role,n.status,n.attempts,n.error_code,n.message_id,n.updated_at,d.status AS delivery,d.error_code AS delivery_error
    FROM payu_receipt_whatsapp n LEFT JOIN whatsapp_delivery d ON d.message_id=n.message_id
    WHERE n.order_id IN (SELECT id FROM payu_rent_orders ORDER BY created_at DESC LIMIT 1000) ORDER BY n.role`).all();
  const report=new Map();
  for (const row of results) {
    if (!report.has(row.order_id)) report.set(row.order_id,[]);
    const stalled=row.status==='SENDING' && now()-row.updated_at>120000;
    const exhausted=['RETRY','PREPARING'].includes(row.status)&&row.attempts>=5;
    report.get(row.order_id).push({role:row.role,phone:'******'+row.phone.slice(-4),status:row.delivery||(stalled?'UNKNOWN':exhausted?'FAILED':row.status),attempts:row.attempts,error:row.delivery_error||row.error_code||(stalled?'META_RESPONSE_UNCERTAIN':exhausted?'RETRY_LIMIT':null)});
  }
  return report;
}
