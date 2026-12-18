// PayU Hosted Checkout. Test and live records are isolated; live requires explicit opt-in.
import {ensurePayuWhatsApp,rememberPayuRecipient,receiptWhatsAppConfig,deliverPayuWhatsApp,payuWhatsAppReport,checkPayuReceiptPdf} from './payu-whatsapp.js';
import {sendPaymentReminder} from './payu-reminder.js';
import {verifiedPayuMethod,ensureOnlinePaymentMethods,standardCheckoutMethods} from './payu-methods.js';
import {checkoutCss,amountSummary,contactForm} from './payu-checkout-theme.js';
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const enc=new TextEncoder();
const safeId=/^MR[a-f0-9]{22}$/;
const sha=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-512',enc.encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
function same(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;}
function config(env,mode=env.PAYU_MODE||'test'){
 const live=mode==='live',key=live?env.PAYU_LIVE_KEY:env.PAYU_TEST_KEY,salt=live?env.PAYU_LIVE_SALT:env.PAYU_TEST_SALT;
 if(!['test','live'].includes(mode)||!key||!salt||(live&&env.PAYU_LIVE_ENABLED!=='true'))return null;
 return {mode,key,salt,checkout:live?'https://secure.payu.in/_payment':'https://test.payu.in/_payment',verify:live?'https://info.payu.in/merchant/postservice.php?form=2':'https://test.payu.in/merchant/postservice.php?form=2'};
}
const rupees=n=>(n/100).toFixed(2);
const amountMatches=(str,n)=>/^\d+(?:\.\d{1,2})?$/.test(String(str))&&Math.round(Number(str)*100)===n;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// The details page posts back only to this app. The handoff page is a separate,
// tightly controlled response that may submit solely to the PayU endpoint and
// follow PayU HTTPS subdomain redirects. No user value is allowed into the action.
function page(html,status=200,handoffNonce=''){
 const styleNonce=crypto.randomUUID().replaceAll('-','');
 return new Response('<!doctype html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>मासकॉम किराया भुगतान</title><style nonce="'+styleNonce+'">'+checkoutCss+'</style></head><body><header><div class="bar"><img class="brand-mark" src="/rent.png" alt=""><div class="brand">मासकॉम किराया प्रबंधन<small>M/S MASSCOM INFOTECH SOLUTIONS</small></div></div></header><main><section class="card"><div class="card-body"><h1>किराया भुगतान</h1>'+html+'</div></section><p class="footer">सुरक्षित भुगतान PayU के माध्यम से · <a href="/contact-us">संपर्क करें</a></p></main></body></html>',{status,headers:{
 'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
 'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
 'Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'nonce-"+styleNonce+"'; frame-ancestors 'none'; base-uri 'none'; "+(handoffNonce?
 "script-src 'nonce-"+handoffNonce+"'; form-action 'self' https://payu.in https://*.payu.in":
 "form-action 'self'")
 }});
}
function hostedCheckoutPage(notice,c,fields,amount){
 const nonce=crypto.randomUUID().replaceAll('-','');
 return page(notice+amountSummary(amount)+'<h2>PayU का भुगतान पेज खुल रहा है…</h2><p role="status">कृपया प्रतीक्षा करें।</p>'+
 '<form id="payu-handoff" method="post" action="'+esc(c.checkout)+'">'+Object.entries(fields).map(([k,v])=>'<input type="hidden" name="'+esc(k)+'" value="'+esc(v)+'">').join('')+
 '<button type="submit">यदि पेज नहीं खुला, PayU Checkout खोलें</button></form>'+
 '<script nonce="'+nonce+'">document.getElementById("payu-handoff").submit();</script>',200,nonce);
}
async function ensure(db){
 await db.prepare("CREATE TABLE IF NOT EXISTS payu_rent_orders (id TEXT PRIMARY KEY, mode TEXT NOT NULL, amount INTEGER NOT NULL, snapshot TEXT, receipt_id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, payu_id TEXT, paid_at TEXT)").run();
 await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS payu_rent_provider_id ON payu_rent_orders(mode,payu_id) WHERE payu_id IS NOT NULL").run();
 await ensurePayuWhatsApp(db);
}
async function rentSnapshot(db,data){
 const asOf=data.as_of;
 const now=new Date(Date.now()+19800000).toISOString().slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(asOf||'')||asOf>now||!['tenant','lease'].includes(data.kind)||! /^[a-f0-9-]{36}$/i.test(data.id||''))throw new Error('Invalid rent selection');
 const anchor=data.kind==='lease'?await db.prepare('SELECT id,tenant_id FROM leases WHERE id=?').bind(data.id).first():null;
 const tenantId=data.kind==='tenant'?data.id:anchor?.tenant_id;
 const tenant=tenantId?await db.prepare('SELECT id,name FROM tenants WHERE id=?').bind(tenantId).first():null;
 if((tenantId&&!tenant)||(!tenantId&&!anchor))throw new Error('Tenant not found');
 const field=tenantId?'l.tenant_id':'l.id';
 const rows=(await db.prepare(`SELECT l.id,l.tenant,l.rent,l.opening,l.start_month,l.end_month,s.code,m.name AS market_name
 FROM leases l JOIN shops s ON s.id=l.shop_id LEFT JOIN markets m ON m.id=s.market_id
 WHERE ${field}=? AND l.start_month<=? ORDER BY l.id`).bind(tenantId||anchor.id,asOf).all()).results;
 const items=[];
 for(const l of rows){
 const paid=new Map((await db.prepare('SELECT month,SUM(amount) AS amount FROM payments WHERE lease_id=? GROUP BY month').bind(l.id).all()).results.map(p=>[p.month,Number(p.amount)||0]));
 const add=(month,amount)=>{if(Number.isSafeInteger(amount)&&amount>0)items.push({lease_id:l.id,month,amount,shop:String(l.code||''),market:String(l.market_name||'')});};
 add('opening',Math.max(0,Number(l.opening||0)-(paid.get('opening')||0)));
 const last=l.end_month&&l.end_month<asOf?l.end_month:asOf;
 const cursor=new Date(l.start_month+'-01T00:00:00Z');
 for(let m=l.start_month;m<=last;m=cursor.toISOString().slice(0,7)){
 add(m,Math.max(0,Number(l.rent)-(paid.get(m)||0)));
 if(items.length>1200)throw new Error('Too many rent periods');
 cursor.setUTCMonth(cursor.getUTCMonth()+1);
 }
 }
 const amount=items.reduce((sum,x)=>sum+x.amount,0);
 if(!Number.isSafeInteger(amount)||amount<100)throw new Error('No eligible rent due (minimum Rs 1)');
 return {target_key:tenantId?'tenant/'+tenantId:'lease/'+anchor.id,name:tenant?.name||rows[0]?.tenant||'Tenant',as_of:asOf,amount,items};
}

export async function forwardHash(c,f){return sha([c.key,f.txnid,f.amount,f.productinfo,f.firstname,f.email,f.udf1||'',f.udf2||'',f.udf3||'',f.udf4||'',f.udf5||'','','','','','',c.salt].join('|'));}
export async function reverseHash(c,f){
 const parts=[c.salt,f.status,'','','','','',f.udf5||'',f.udf4||'',f.udf3||'',f.udf2||'',f.udf1||'',f.email||'',f.firstname||'',f.productinfo||'',f.amount||'',f.txnid||'',f.key||''];
 const extra=f.additionalCharges??f.additional_charges;
 if(extra!==undefined&&extra!=='')parts.unshift(extra);
 return sha(parts.join('|'));
}
async function lookup(db,id){return db.prepare('SELECT * FROM payu_rent_orders WHERE id=?').bind(id).first();}
function link(request,id){return new URL('/api/payu-checkout?id='+id,request.url).href;}
async function receipt(db,row,payuId,paidAt,method){
 const s=JSON.parse(row.snapshot);const items=s.items.map((x,i)=>({...x,id:i?crypto.randomUUID():row.receipt_id}));
 // Atomic conditional insert. If rent was collected in the meantime, keep provider
 // payment visible as REVIEW rather than over-credit the tenant or create a duplicate.
 const insert=db.prepare("WITH requested AS (SELECT key AS position,json_extract(value,'$.id') AS id,json_extract(value,'$.lease_id') AS lease_id,json_extract(value,'$.month') AS month,json_extract(value,'$.amount') AS amount FROM json_each(?)), payable AS (SELECT requested.* FROM requested JOIN leases ON leases.id=requested.lease_id JOIN leases anchor ON anchor.id=? WHERE (leases.id=anchor.id OR leases.tenant_id=anchor.tenant_id) AND (requested.month='opening' OR (leases.start_month<=requested.month AND (leases.end_month IS NULL OR leases.end_month>=requested.month))) AND (CASE WHEN requested.month='opening' THEN leases.opening ELSE leases.rent END)-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.lease_id=leases.id AND p.month=requested.month),0)>=requested.amount) INSERT INTO payments(id,lease_id,month,amount,method,paid_on,transaction_id,receipt_number,receipt_group) SELECT id,lease_id,month,amount,?,?,?,CASE WHEN position=0 THEN ? END,? FROM payable WHERE (SELECT count(*) FROM payable)=(SELECT count(*) FROM requested) AND EXISTS(SELECT 1 FROM payu_rent_orders WHERE id=? AND status NOT IN ('PAID','REVIEW') AND payu_id IS NULL) AND NOT EXISTS(SELECT 1 FROM payments WHERE id=?)").bind(JSON.stringify(items),items[0].lease_id,method,new Date(Date.now()+19800000).toISOString().slice(0,10),payuId,'PAYU-'+row.id,row.receipt_id,row.id,row.receipt_id);
 const update=db.prepare("UPDATE payu_rent_orders SET payu_id=?,paid_at=?,status=CASE WHEN EXISTS(SELECT 1 FROM payments WHERE id=?) THEN 'PAID' ELSE 'REVIEW' END WHERE id=? AND status NOT IN ('PAID','REVIEW') AND payu_id IS NULL").bind(payuId,paidAt,row.receipt_id,row.id);
 await db.batch([insert,update]);
}
async function reconcile(db,env,row){
 if(['PAID','REVIEW'].includes(row.status))return row;
 const c=config(env,row.mode);if(!c)throw Error('PayU mode not configured');
 const command='verify_payment',hash=await sha([c.key,command,row.id,c.salt].join('|'));
 const res=await fetch(c.verify,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},body:new URLSearchParams({key:c.key,command,var1:row.id,hash}),signal:AbortSignal.timeout(12000)});
 if(!res.ok)throw Error('PayU verification unavailable');
 const body=await res.json(),p=body.transaction_details?.[row.id];
 if(!p||p.status==='Not Found')return row;
 const provider=String(p.mihpayid||p.mihpayupid||''),method=verifiedPayuMethod(p.mode);
 if(p.status==='success'){
   if(p.txnid!==row.id||!amountMatches(p.amt,row.amount)||!provider||String(p.unmappedstatus).toLowerCase()!=='captured'){
    await db.prepare("UPDATE payu_rent_orders SET status='VERIFY_PENDING' WHERE id=? AND status NOT IN ('PAID','REVIEW')").bind(row.id).run();
   }else if(row.mode==='live'&&row.snapshot&&method){
    if(method!=='UPI')await ensureOnlinePaymentMethods(db);
    await receipt(db,row,provider,new Date().toISOString(),method);
   }else{
    const status=row.mode==='live'?'REVIEW':'PAID';
    await db.prepare("UPDATE payu_rent_orders SET status=?,payu_id=?,paid_at=? WHERE id=? AND status NOT IN ('PAID','REVIEW')").bind(status,provider,new Date().toISOString(),row.id).run();
   }
 }else{
 const state=p.status==='failure'?'FAILED':'PENDING';
 await db.prepare("UPDATE payu_rent_orders SET status=? WHERE id=? AND status NOT IN ('PAID','REVIEW')").bind(state,row.id).run();
 }
 return lookup(db,row.id);
}
async function deferVerify(db,row){
 if(!row||['PAID','REVIEW'].includes(row.status))return row;
 await db.prepare("UPDATE payu_rent_orders SET status='VERIFY_PENDING' WHERE id=? AND status NOT IN ('PAID','REVIEW')").bind(row.id).run();
 return lookup(db,row.id);
}
async function notifyPaid(db,env,row,waitUntil){
 if(row?.mode!=='live'||row.status!=='PAID')return;
 const task=deliverPayuWhatsApp(db,env,row).catch(()=>console.warn('PayU receipt WhatsApp deferred',row.id));
 if(typeof waitUntil==='function')waitUntil(task);else await task;
}
const pendingPage=id=>page('<h2>भुगतान की पुष्टि बाकी है</h2><p>यदि आपके खाते से राशि कट चुकी है, दोबारा भुगतान न करें। बैंक और PayU से पुष्टि होने पर रसीद जारी होगी।</p>'+(id?'<p>संदर्भ: '+esc(id)+'</p>':'')+'<p>किराया प्रबंधन कार्यालय से स्थिति जाँचें।</p>');
export async function payuRoute(db,env,request,data,waitUntil){
 await ensure(db);const c=config(env);
 if(request.method==='GET'){
 const records=(await db.prepare('SELECT * FROM payu_rent_orders ORDER BY created_at DESC LIMIT 1000').all()).results;
 const notifications=await payuWhatsAppReport(db),whatsapp=receiptWhatsAppConfig(env);
 let standard_methods_ready=c?.mode==='test';
 if(c?.mode==='live'){try{await ensureOnlinePaymentMethods(db);standard_methods_ready=true;}catch{console.warn('PayU payment methods schema not ready');}}
 return json({standard_methods_ready,mode:env.PAYU_MODE||'test',configured:!!c,whatsapp_enabled:whatsapp.enabled,whatsapp_configured:whatsapp.configured,orders:records.map(r=>({...r,url:link(request,r.id),whatsapp:notifications.get(r.id)||[]}))});
 }
 if(data.action==='whatsapp-pdf-check')return json(await checkPayuReceiptPdf(env));
 if(!c)return json({error:'PayU keys or live activation not configured'},503);
 if(data.action==='send-rent-reminder-qr'){
 if(c.mode!=='live')return json({error:'QR के साथ किराया संदेश केवल लाइ‍व PayU मोड में भेजा जा सकता है।'},409);
 let snapshot;try{snapshot=await rentSnapshot(db,data);}catch{return json({error:'बकाया रिकॉर्ड नहीं मिला या बदल गया है। सूची रिफ्रेश करें।'},409);}
 const result=await sendPaymentReminder(db,env,data,snapshot);
 return json(result,result.ok?200:result.http_status||502);
 }
 if(data.action==='status'&&safeId.test(data.id||'')){
 const r=await lookup(db,data.id);if(!r)return json({error:'Order not found'},404);
 let current;
 try{current=await reconcile(db,env,r);}catch{console.warn('PayU status verification deferred',r.id);current=await deferVerify(db,r);}
 await notifyPaid(db,env,current,waitUntil);
 return json(current);
 }
 if(!['create','create-rent'].includes(data.action))return json({error:'Invalid request'},400);
 const s=data.action==='create-rent'?await rentSnapshot(db,data):null;
 if(s&&s.amount!==data.expected_amount)return json({error:'Rent due changed; refresh ledger'},409);
 if(!s&&(c.mode!=='test'||![100,1000].includes(data.amount)))return json({error:'Test amount only in test mode'},400);
 const id='MR'+crypto.randomUUID().replaceAll('-','').slice(0,22),now=new Date();
 await db.prepare("INSERT INTO payu_rent_orders(id,mode,amount,snapshot,receipt_id,status,created_at,expires_at) VALUES(?,?,?,?,?,'ACTIVE',?,?)").bind(id,c.mode,s?.amount||data.amount,s?JSON.stringify(s):null,crypto.randomUUID(),now.toISOString(),new Date(+now+3600000).toISOString()).run();
 return json({id,url:link(request,id),amount:s?.amount||data.amount,status:'ACTIVE',mode:c.mode});
}
export async function payuCheckout(db,env,request){
 const id=new URL(request.url).searchParams.get('id')||'';
 if(!db||!safeId.test(id))return page('<p>लिंक अमान्य है।</p>',404);
 await ensure(db);const r=await lookup(db,id),c=r&&config(env,r.mode);
 if(!r||!c||!['ACTIVE','FAILED'].includes(r.status)||Date.parse(r.expires_at)<Date.now())return page('<p>लिंक उपलब्ध नहीं है। नया लिंक माँगें।</p>',410);
 const notice=r.mode==='test'?'<p class="test">TEST MODE — वास्तविक भुगतान नहीं</p>':'';
 if(request.method==='GET')return page(notice+contactForm(r.amount,r.mode==='live'));
 if(request.method!=='POST')return page('<p>Method not allowed</p>',405);
 if(r.snapshot&&r.mode==='live'){
 const s=JSON.parse(r.snapshot),[kind,target]=s.target_key.split('/');
 let fresh;try{fresh=await rentSnapshot(db,{kind,id:target,as_of:s.as_of});}catch{return page('<p>बकाया बदल गया है। नया लिंक माँगें।</p>',409);}
 if(JSON.stringify(fresh.items)!==JSON.stringify(s.items))return page('<p>बकाया बदल गया है। नया लिंक माँगें।</p>',409);
 }
 const input=await request.formData(),firstname=r.mode==='test'?'Test':String(input.get('firstname')||'').trim(),email=r.mode==='test'?'test@example.com':String(env.PAYU_BILLING_EMAIL||'info@masscom.co.in').trim(),phone=r.mode==='test'?'9999999999':String(input.get('phone')||'').trim();
 if(!firstname||firstname.length>60||/[|\r\n]/.test(firstname)||! /^[1-9]\d{9}$/.test(phone))return page('<p>सही नाम और मोबाइल नंबर भरें।</p>',400);
 // Customer email is not collected. Use the merchant-controlled billing contact, never an invented payer address or client-provided value.
 if(!/^[^\s|@]+@[^\s|@]+\.[^\s|@]+$/.test(email)||email.length>100)return page('<p>भुगतान की सेटिंग में समस्या है। कृपया कार्यालय से संपर्क करें।</p>',503);
 let checkoutMethods=standardCheckoutMethods,checkoutNotice=notice;
 if(r.mode==='live'){
  try{await ensureOnlinePaymentMethods(db);}catch{console.warn('PayU payment methods schema not ready');checkoutMethods='upi';checkoutNotice+='<p class="test">अभी केवल UPI भुगतान उपलब्ध है।</p>';}
 }
 if(r.mode==='live'&&!await rememberPayuRecipient(db,r,phone))return page('<p>इस भुगतान लिंक पर पहले से दूसरा मोबाइल नंबर दर्ज है। कार्यालय से नया भुगतान लिंक माँगें।</p>',409);
 const callback=new URL('/api/payu-return',request.url).href;
 const f={key:c.key,txnid:id,amount:rupees(r.amount),productinfo:'Masscom Rent',firstname,email,phone,surl:callback,furl:callback,enforce_paymethod:checkoutMethods};
 f.hash=await forwardHash(c,f);
 return hostedCheckoutPage(checkoutNotice,c,f,r.amount);
}
export async function payuWebhook(db,env,request,isReturn=false,waitUntil){
 if(request.method!=='POST')return json({error:'Method not allowed'},405);
 try{
 if(!db)return json({error:'Unavailable'},503);
 const raw=await request.text();if(raw.length>100000)return json({error:'Too large'},413);
 const f=Object.fromEntries(new URLSearchParams(raw));if(!safeId.test(f.txnid||''))return json({error:'Invalid transaction'},400);
 await ensure(db);const r=await lookup(db,f.txnid),c=r&&config(env,r.mode);
 if(!r||!c||f.key!==c.key||!amountMatches(f.amount,r.amount)||!same((f.hash||'').toLowerCase(),await reverseHash(c,f)))return json({error:'Invalid signature'},401);
 let current;
 try{
  current=await reconcile(db,env,r);
  if(f.status==='success'&&['ACTIVE','PENDING','VERIFY_PENDING'].includes(current.status))current=await deferVerify(db,current);
 }catch{
  console.warn('PayU callback verification deferred',r.id);
  try{await deferVerify(db,r);}catch{}
  return isReturn?pendingPage(r.id):json({error:'Verification unavailable; retry'},502);
 }
 await notifyPaid(db,env,current,waitUntil);
 if(isReturn){
  if(current.status==='PAID')return page('<h2>भुगतान सफल</h2><p>राशि: ₹'+rupees(current.amount)+'</p><p>संदर्भ: '+esc(r.id)+'</p>'+(current.mode==='live'?'<p>WhatsApp रसीद की पुष्टि अलग से होगी।</p>':'<p>यह परीक्षण भुगतान है।</p>'));
  if(current.status==='FAILED')return page('<h2>भुगतान असफल</h2><p>यदि खाते से राशि कटी है, दोबारा भुगतान से पहले स्थिति जाँचें।</p><p>संदर्भ: '+esc(r.id)+'</p>');
  return pendingPage(r.id);
 }
 return json({ok:true,status:current.status});
 }catch{console.warn('PayU callback temporarily unavailable');return isReturn?pendingPage(''):json({error:'Verification unavailable; retry'},502);}
}

