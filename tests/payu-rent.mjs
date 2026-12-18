import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {forwardHash,reverseHash,payuRoute,payuWebhook,payuCheckout} from '../lib/payu-rent.js';
import {autoReceiptHtml,indianMobile} from '../lib/payu-whatsapp.js';
import {receiptNumberLayout} from '../public/receipt-number.js';
import {ensureOnlinePaymentMethods,onlineMethodLabels,standardCheckoutMethods} from '../lib/payu-methods.js';
import {writeFileSync} from 'node:fs';
const mem=new DatabaseSync(':memory:');
const db={prepare(sql){let args=[];return {bind(...x){args=x;return this;},run(){const r=mem.prepare(sql).run(...args);return {meta:{changes:r.changes}};},first(){return mem.prepare(sql).get(...args)||null;},all(){return {results:mem.prepare(sql).all(...args)};}};},async batch(stmts){mem.exec('BEGIN');try{const r=stmts.map(s=>s.run());mem.exec('COMMIT');return r;}catch(e){mem.exec('ROLLBACK');throw e;}}};
mem.exec("CREATE TABLE tenants(id TEXT PRIMARY KEY,name TEXT,phone TEXT);CREATE TABLE markets(id TEXT PRIMARY KEY,name TEXT);CREATE TABLE shops(id TEXT PRIMARY KEY,code TEXT,market_id TEXT);CREATE TABLE leases(id TEXT PRIMARY KEY,shop_id TEXT,tenant TEXT,tenant_id TEXT,phone TEXT,rent INTEGER,opening INTEGER,start_month TEXT,end_month TEXT);CREATE TABLE payments(id TEXT PRIMARY KEY,lease_id TEXT,month TEXT,amount INTEGER,method TEXT CHECK(method IN ('Cash','UPI','Bank Transfer','Cheque')),paid_on TEXT,transaction_id TEXT,receipt_number TEXT UNIQUE,receipt_group TEXT);CREATE INDEX payments_lease_month ON payments(lease_id,month)");
const date=new Date(Date.now()+19800000).toISOString().slice(0,7);
const tenant='11111111-1111-1111-1111-111111111111',lease='22222222-2222-2222-2222-222222222222';
mem.prepare('INSERT INTO tenants VALUES(?,?,?)').run(tenant,'Test Tenant','9000000001');
mem.prepare('INSERT INTO markets VALUES(?,?)').run('m','Market');
mem.prepare('INSERT INTO shops VALUES(?,?,?)').run('s','001','m');
mem.prepare('INSERT INTO leases VALUES(?,?,?,?,?,?,?,?,?)').run(lease,'s','Test Tenant',tenant,'9000000001',10000,0,date,null);
const env={PAYU_MODE:'test',PAYU_TEST_KEY:'test-key',PAYU_TEST_SALT:'test-salt',PAYU_LIVE_KEY:'live-key',PAYU_LIVE_SALT:'live-salt',PAYU_LIVE_ENABLED:'true',
  PAYU_AUTO_RECEIPT_WHATSAPP:'true',PAYU_RECEIPT_BROWSER_ACCOUNT_ID:'0'.repeat(32),PAYU_RECEIPT_BROWSER_TOKEN:'x'.repeat(32),
  WHATSAPP_ACCESS_TOKEN:'x'.repeat(32),WHATSAPP_PHONE_NUMBER_ID:'1234567890'};
const req=new Request('https://rent.masscom.co.in/api/payu',{method:'POST'});
const config={key:'test-key',salt:'test-salt'}, liveConfig={key:'live-key',salt:'live-salt'};
const hash=v=>createHash('sha512').update(v).digest('hex');
const fields={txnid:'T123',amount:'10.00',productinfo:'Rent',firstname:'Test',email:'test@example.com'};
assert.equal(await forwardHash(config,fields),hash('test-key|T123|10.00|Rent|Test|test@example.com|||||||||||test-salt'));
const reverse={...fields,key:config.key,status:'success'};
assert.equal(await reverseHash(config,reverse),hash('test-salt|success|||||||||||test@example.com|Test|Rent|10.00|T123|test-key'));
const create=async()=>{const r=await payuRoute(db,env,req,{action:'create-rent',kind:'tenant',id:tenant,as_of:date,expected_amount:10000});assert.equal(r.status,200);return r.json();};
const callback=async(order,c,valid=true,isReturn=false)=>{
  const f={...fields,txnid:order.id,amount:'100.00',status:'success',key:c.key};f.hash=valid?await reverseHash(c,f):'bad';
  return payuWebhook(db,env,new Request('https://rent.masscom.co.in/api/payu-'+(isReturn?'return':'webhook'),{method:'POST',body:new URLSearchParams(f)}),isReturn);
};
const checkout=async(order,phone)=>payuCheckout(db,env,new Request('https://rent.masscom.co.in/api/payu-checkout?id='+order.id,{method:'POST',body:new URLSearchParams({firstname:'Test Payer',phone})}));
async function assertHandoff(response,endpoint){
  assert.equal(response.status,200);
  const html=await response.text(),csp=response.headers.get('Content-Security-Policy');
  const nonce=html.match(/<script nonce="([a-f0-9]{32})">/)[1];
  assert.ok(html.includes('id="payu-handoff" method="post" action="'+endpoint+'"'));
  assert.ok(html.includes('document.getElementById("payu-handoff").submit()'));
  assert.ok(html.includes('type="submit"'));
  const billingEmail=endpoint.includes('test.payu.in')?'test@example.com':'info@masscom.co.in';
  assert.ok(html.includes('name="email" value="'+billingEmail+'"'));
  assert.ok(html.includes('name="enforce_paymethod" value="'+standardCheckoutMethods+'"'));
  const styleNonce=html.match(/<style nonce="([a-f0-9]{32})">/)[1];
  assert.ok(csp.includes("style-src 'nonce-"+styleNonce+"'"));
  assert.ok(csp.includes("script-src 'nonce-"+nonce+"'"));
  assert.ok(csp.includes("form-action 'self' https://payu.in https://*.payu.in"));
  assert.ok(csp.includes("default-src 'none'"));
  assert.doesNotMatch(html,/name="salt"|live-salt|test-salt/);
}
const row=id=>mem.prepare('SELECT * FROM payu_rent_orders WHERE id=?').get(id);
const states=id=>mem.prepare('SELECT phone,role,status FROM payu_receipt_whatsapp WHERE order_id=? ORDER BY phone').all(id).map(x=>({...x}));
const countPayments=()=>mem.prepare('SELECT COUNT(*) AS n FROM payments').get().n;
let providerMode='UPI';
let verifyCalls=0,pdfRequests=0,uploads=0,recipientMessages=[],verifyUnavailable=false,messageUnavailable=false,pdfUnavailable=false;
globalThis.fetch=async(url,init)=>{
  if(String(url).includes('/merchant/postservice')){
    verifyCalls++;
    if(verifyUnavailable)return new Response('Gateway unavailable',{status:502});
    const id=new URLSearchParams(init.body).get('var1');
    return Response.json({transaction_details:{[id]:{txnid:id,amt:'100.00',status:'success',unmappedstatus:'captured',mihpayid:'provider-'+id,mode:providerMode}}});
  }
  if(String(url).endsWith('/browser-run/pdf')){
    pdfRequests++;const body=JSON.parse(init.body);
    assert.equal(body.pdfOptions.format,'a5');assert.equal(body.pdfOptions.landscape,true);
    assert.match(body.html,/Test Tenant/);assert.match(body.html,/Market \/ 001/);assert.match(body.html,/100\/-/);assert.match(body.html,new RegExp(onlineMethodLabels[({UPI:'UPI',CC:'Credit Card',DC:'Debit Card',NB:'Net Banking',CASH:'Wallet'})[providerMode]]));
    assert.doesNotMatch(body.html,/900000000[12]/);
    if(pdfUnavailable)return new Response('',{status:429});
    return new Response('%PDF-mock-test',{headers:{'Content-Type':'application/pdf'}});
  }
  if(String(url).endsWith('/media')){uploads++;assert.equal(init.body.get('file').type,'application/pdf');return Response.json({id:'12345'});}
  if(String(url).endsWith('/messages')){
    const msg=JSON.parse(init.body);recipientMessages.push(msg.to);
    assert.equal(msg.template.components[0].parameters[0].document.id,'12345');
    assert.equal(msg.template.components[1].parameters.length,8);
    if(messageUnavailable)throw new Error('No network response');
    return Response.json({messages:[{id:'wamid.mock-'+msg.to+'-'+recipientMessages.length}]});
  }
  throw new Error('Unexpected external request');
};

// Test mode never posts receipts or sends WhatsApp, even when auto delivery is enabled.
const testOrder=await create();
const startPage=await payuCheckout(db,env,new Request('https://rent.masscom.co.in/api/payu-checkout?id='+testOrder.id));
assert.equal(startPage.status,200);
assert.match(startPage.headers.get('Content-Security-Policy'),/form-action 'self'$/);
const startHtml=await startPage.text();
assert.doesNotMatch(startHtml,/<script/);assert.doesNotMatch(startHtml,/name="email"|type="email"/);
assert.match(startHtml,/contact-form/);assert.match(startHtml,/मोबाइल नंबर/);assert.match(startHtml,/₹100\.00/);
assert.doesNotMatch(startHtml,/<a\b|\/contact-us|संपर्क करें/);
const styleNonce=startHtml.match(/<style nonce="([a-f0-9]{32})">/)[1];assert.ok(startPage.headers.get('Content-Security-Policy').includes("style-src 'nonce-"+styleNonce+"'"));
if(process.env.PAYU_THEME_PREVIEW)writeFileSync(process.env.PAYU_THEME_PREVIEW,startHtml);
await assertHandoff(await checkout(testOrder,'9000000002'),'https://test.payu.in/_payment');
assert.equal((await callback(testOrder,config,false)).status,401);assert.equal(verifyCalls,0);
assert.equal((await callback(testOrder,config)).status,200);assert.equal(countPayments(),0);
assert.equal(row(testOrder.id).status,'PAID');assert.equal(recipientMessages.length,0);

env.PAYU_MODE='live';
const live=await create(),duplicate=await create();
// Existing cash receipt, reference and index survive atomic schema upgrade.
mem.prepare("INSERT INTO payments VALUES('legacy',?,'opening',100,'Cash','2026-01-01','legacy-ref','LEGACY','legacy')").run(lease);
const legacy=mem.prepare("SELECT * FROM payments WHERE id='legacy'").get();
await ensureOnlinePaymentMethods(db);
assert.deepEqual(mem.prepare("SELECT * FROM payments WHERE id='legacy'").get(),legacy);
assert.ok(mem.prepare("SELECT name FROM sqlite_schema WHERE name='payments_lease_month'").get());
mem.prepare("DELETE FROM payments WHERE id='legacy'").run();
await assertHandoff(await checkout(live,'9000000002'),'https://secure.payu.in/_payment');
const forged=await payuCheckout(db,env,new Request('https://rent.masscom.co.in/api/payu-checkout?id='+live.id,{method:'POST',body:new URLSearchParams({firstname:'Test Payer',phone:'9000000002',email:'external@example.com'})}));
const forgedHtml=await forged.text();assert.match(forgedHtml,/name="email" value="info@masscom\.co\.in"/);assert.doesNotMatch(forgedHtml,/external@example\.com/);
const expectedFields={key:'live-key',txnid:live.id,amount:'100.00',productinfo:'Masscom Rent',firstname:'Test Payer',email:'info@masscom.co.in'};
assert.ok(forgedHtml.includes('name="hash" value="'+await forwardHash(liveConfig,expectedFields)+'"'));
assert.equal((await checkout(live,'9000000003')).status,409);
assert.equal((await checkout(duplicate,'9000000002')).status,200);
// A temporarily unreachable verifier must never issue a receipt or advise paying again.
verifyUnavailable=true;
const pending=await callback(live,liveConfig,true,true);
assert.equal(pending.status,200);assert.match(await pending.text(),/पुष्टि बाकी है/);
assert.equal(row(live.id).status,'VERIFY_PENDING');assert.equal(countPayments(),0);
assert.equal((await callback(live,liveConfig)).status,502);
verifyUnavailable=false;
const [one,two]=await Promise.all([callback(live,liveConfig),callback(live,liveConfig)]);
assert.equal(one.status,200);assert.equal(two.status,200);assert.equal(countPayments(),1);
assert.equal(row(live.id).status,'PAID');assert.equal(mem.prepare('SELECT amount FROM payments').get().amount,10000);
assert.deepEqual(recipientMessages.sort(),['919000000001','919000000002']);
assert.equal(pdfRequests,1);assert.equal(uploads,1);
assert.deepEqual(states(live.id),[{phone:'9000000001',role:'TENANT',status:'ACCEPTED'},{phone:'9000000002',role:'PAYER',status:'ACCEPTED'}]);
await payuRoute(db,env,req,{action:'status',id:live.id});
assert.equal(recipientMessages.length,2);assert.equal(countPayments(),1);
assert.equal((await callback(duplicate,liveConfig)).status,200);assert.equal(row(duplicate.id).status,'REVIEW');
assert.equal(recipientMessages.length,2);assert.equal(countPayments(),1);

// Same registered and checkout number is one message, not two.
mem.prepare('UPDATE leases SET rent=20000 WHERE id=?').run(lease);
const same=await create();assert.equal((await checkout(same,'9000000001')).status,200);
assert.equal((await callback(same,liveConfig)).status,200);assert.equal(recipientMessages.length,3);
assert.deepEqual(states(same.id),[{phone:'9000000001',role:'BOTH',status:'ACCEPTED'}]);

// A failed PDF render may be retried without duplicating payments or messages.
mem.prepare('UPDATE leases SET rent=30000 WHERE id=?').run(lease);
const retry=await create();assert.equal((await checkout(retry,'9000000001')).status,200);
pdfUnavailable=true;assert.equal((await callback(retry,liveConfig)).status,200);
assert.equal(row(retry.id).status,'PAID');assert.equal(states(retry.id)[0].status,'RETRY');assert.equal(recipientMessages.length,3);
pdfUnavailable=false;await payuRoute(db,env,req,{action:'status',id:retry.id});
assert.equal(states(retry.id)[0].status,'ACCEPTED');assert.equal(recipientMessages.length,4);assert.equal(countPayments(),3);

// A network failure after issuing a message is ambiguous; never auto resend.
mem.prepare('UPDATE leases SET rent=40000 WHERE id=?').run(lease);
const uncertain=await create();assert.equal((await checkout(uncertain,'9000000001')).status,200);
messageUnavailable=true;assert.equal((await callback(uncertain,liveConfig)).status,200);
assert.equal(states(uncertain.id)[0].status,'UNKNOWN');assert.equal(row(uncertain.id).status,'PAID');
messageUnavailable=false;await payuRoute(db,env,req,{action:'status',id:uncertain.id});
assert.equal(recipientMessages.length,5);assert.equal(countPayments(),4);

// Pre-rollout paid records have no saved payer contact and are never automatically messaged.
mem.prepare('UPDATE leases SET rent=50000 WHERE id=?').run(lease);
const old=await create();assert.equal((await callback(old,liveConfig)).status,200);assert.equal(recipientMessages.length,5);
assert.equal(countPayments(),5);
const report=await (await payuRoute(db,env,new Request('https://rent.masscom.co.in/api/payu'),{})).json();
assert.equal(report.whatsapp_configured,true);assert.equal(report.standard_methods_ready,true);
assert.equal(report.orders.find(r=>r.id===same.id).whatsapp[0].phone,'******0001');
assert.equal(report.orders.find(r=>r.id===old.id).whatsapp.length,0);
const diagnostic=await (await payuRoute(db,env,req,{action:'whatsapp-pdf-check'})).json();
assert.equal(diagnostic.ok,true);assert.equal(recipientMessages.length,5);assert.equal(countPayments(),5);
assert.equal(indianMobile('+91 90000-00001'),'9000000001');
// Long IDs remain complete, in two lines, both in browser markup and automatic PDF.
const longNo='PAYU-MR0123456789abcdef012345';
const layout=receiptNumberLayout(longNo);
assert.equal(layout.fitClass,' receipt-number-fitted');assert.equal(layout.lines.length,2);assert.equal(layout.lines.join(''),longNo);
assert.deepEqual(receiptNumberLayout('MR-123'),{fitClass:'',lines:['MR-123']});
assert.equal(receiptNumberLayout('X'.repeat(60)).lines.join(''),'X'.repeat(60));assert.match(receiptNumberLayout('X'.repeat(60)).fitClass,/extra-compact/);
const signed=autoReceiptHtml({name:'Test Tenant',receiptNo:longNo,date:'18/12/2026',amount:'100/-',periods:'December',shops:'Shop 01',monthCount:1,reference:'TEST',artwork:'data:image/webp;base64,AAAA'});
assert.ok(signed.includes('<strong class="number receipt-number-fitted">'+layout.lines.map(x=>'<span class="receipt-number-line">'+x+'</span>').join('')+'</strong>'));assert.match(signed,/\.number\.receipt-number-fitted\{width:27%/);
assert.doesNotMatch(autoReceiptHtml({name:'<script>alert(1)</script>',receiptNo:'<x>',date:'',amount:'1',periods:'',shops:'',monthCount:1,reference:''}),/<script>/);
// Verify every newly offered PayU payment method creates exactly one correctly labeled receipt and WhatsApp message.
for(const [code,method] of Object.entries({CC:'Credit Card',DC:'Debit Card',NB:'Net Banking',CASH:'Wallet'})){
 providerMode=code;mem.prepare('UPDATE leases SET rent=rent+10000 WHERE id=?').run(lease);
 const o=await create();await assertHandoff(await checkout(o,'9000000001'),'https://secure.payu.in/_payment');
 const before=countPayments(),messages=recipientMessages.length;
 assert.equal((await callback(o,liveConfig)).status,200);assert.equal(row(o.id).status,'PAID');
 assert.equal(mem.prepare('SELECT method FROM payments WHERE id=?').get(row(o.id).receipt_id).method,method);
 assert.equal(countPayments(),before+1);assert.equal(recipientMessages.length,messages+1);
 assert.equal((await callback(o,liveConfig)).status,200);assert.equal(countPayments(),before+1);
}
providerMode='unknown';mem.prepare('UPDATE leases SET rent=rent+10000 WHERE id=?').run(lease);
const unknown=await create();await checkout(unknown,'9000000001');const before=countPayments();await callback(unknown,liveConfig);assert.equal(row(unknown.id).status,'REVIEW');assert.equal(countPayments(),before);
console.log('PayU multiple methods, migration, themed checkout, hash, callback recovery, test isolation, live receipt idempotency, competing payments, two-recipient WhatsApp deduplication, safe retries and masked report passed');
