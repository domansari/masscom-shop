// Sandbox only. Never modifies tenant, lease, payment or receipt tables.
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const base='https://sandbox.cashfree.com/pg';
const enc=new TextEncoder();
function configured(env){return env.CASHFREE_ENV==='sandbox'&&env.CASHFREE_API_URL?.replace(/\/$/,'')===base&&env.CASHFREE_API_VERSION==='2025-01-01'&&Boolean(env.CASHFREE_APP_ID&&env.CASHFREE_SECRET_KEY);}
async function ensure(db){
 await db.prepare(`CREATE TABLE IF NOT EXISTS cashfree_sandbox_links (id TEXT PRIMARY KEY, amount INTEGER NOT NULL, url TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL)`).run();
 await db.prepare(`CREATE TABLE IF NOT EXISTS cashfree_sandbox_rent (id TEXT PRIMARY KEY, target_key TEXT NOT NULL, snapshot TEXT NOT NULL, simulated_paid_at TEXT)`).run();
}
async function ensureQr(db){
 await db.prepare(`CREATE TABLE IF NOT EXISTS cashfree_sandbox_qr (id TEXT PRIMARY KEY, image TEXT NOT NULL, expires_at TEXT NOT NULL, cf_payment_id TEXT NOT NULL)`).run();
}
function qrImage(value){
 if(typeof value!=='string'||value.length>500000)return null;
 const raw=value.replace(/^data:image\/png;base64,/,'');
 return /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(raw)?'data:image/png;base64,'+raw:null;
}
function clientHeaders(request){
 const ua=request.headers.get('user-agent')||'';
 const android=/Android/i.test(ua),ios=/iPhone|iPad|iPod/i.test(ua);
 const device=/iPad|Tablet/i.test(ua)||(android&&!/Mobile/i.test(ua))?'tablet':android||ios||/Mobile/i.test(ua)?'mobile':'desktop';
 const os=android?'android':ios?'ios':/Windows/i.test(ua)?'windows':/Macintosh/i.test(ua)?'macos':/Linux/i.test(ua)?'linux':'others';
 const browser=/Edg/i.test(ua)?'edge':/Firefox|FxiOS/i.test(ua)?'firefox':/Chrome|CriOS/i.test(ua)?'chrome':/Safari/i.test(ua)?'safari':'others';
 return {'x-client-device':device,'x-client-os':os,'x-client-browser':browser,...(device==='mobile'?{'x-client-rendering-type':/; wv\)/i.test(ua)?'webview':'mweb'}:{})};
}
async function makeQr(db,env,request,data){
 const snapshot=data.action==='create-rent-qr'?await rentSnapshot(db,data):null;
 const amount=snapshot?snapshot.amount:100;
 if(snapshot&&amount!==data.expected_amount)throw new Error('Rent due changed; refresh the ledger');
 const id='shop_order_'+crypto.randomUUID().replaceAll('-','');
 // Let Cashfree choose transaction expiry; this is only the local display cutoff.
 const expiry=new Date(Date.now()+10*60000).toISOString();
 const order=await call(env,'/orders',{order_id:id,order_amount:amount/100,order_currency:'INR',customer_details:{customer_id:'devstudio_user',customer_phone:'9876543210'},order_meta:{return_url:'https://www.cashfree.com/devstudio/preview/pg/seamless?order_id={order_id}'}});
 if(order.order_id!==id||order.order_currency!=='INR'||Math.round(Number(order.order_amount)*100)!==amount||typeof order.payment_session_id!=='string'||!order.payment_session_id||order.order_status!=='ACTIVE')throw new Error('Invalid QR order response');
 const statements=[db.prepare('INSERT INTO cashfree_sandbox_links VALUES (?,?,NULL,?,?)').bind(id,amount,'ACTIVE',new Date().toISOString())];
 if(snapshot)statements.push(db.prepare('INSERT INTO cashfree_sandbox_rent(id,target_key,snapshot) VALUES(?,?,?)').bind(id,snapshot.target_key,JSON.stringify(snapshot)));
 await db.batch(statements);
 try{
 const response=await fetch(base+'/orders/sessions',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json','x-api-version':env.CASHFREE_API_VERSION,...clientHeaders(request)},body:JSON.stringify({payment_session_id:order.payment_session_id,payment_method:{upi:{channel:'qrcode'}}})});
 const result=await response.json().catch(()=>null);
 if(!response.ok||!result)throw new Error('QR API HTTP '+response.status+(result?.code&&/^[a-zA-Z0-9_-]{1,80}$/.test(result.code)?' · '+result.code:''));
 const image=qrImage(result.data?.payload?.qrcode);
 if(!image||result.channel!=='qrcode'||result.payment_method!=='upi'||Math.round(Number(result.payment_amount)*100)!==amount||!result.cf_payment_id)throw new Error('Invalid Cashfree QR response');
 await ensureQr(db);
 await db.prepare('INSERT INTO cashfree_sandbox_qr VALUES (?,?,?,?)').bind(id,image,expiry,String(result.cf_payment_id)).run();
 return {id,amount,status:'ACTIVE',qr_image:image,expires_at:expiry};
 }catch(error){
 // Keep the created order available for hosted sandbox checkout, without creating another order.
 return {id,amount,status:'ACTIVE',qr_error:String(error.message||'QR creation failed').slice(0,180),payment_session_id:order.payment_session_id};
 }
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
async function rentTestReceipt(db,id){
 // Atomic and idempotent; the sandbox never writes to the real payments table.
 await db.prepare(`UPDATE cashfree_sandbox_rent SET simulated_paid_at=?
 WHERE id=? AND simulated_paid_at IS NULL AND EXISTS(SELECT 1 FROM cashfree_sandbox_links WHERE id=? AND status='PAID')`).bind(new Date().toISOString(),id,id).run();
}
async function makeRentLink(db,env,data){
 const snapshot=await rentSnapshot(db,data);
 if(snapshot.amount!==data.expected_amount)throw new Error('Rent due changed; refresh the ledger');
 const id='shop_test_'+crypto.randomUUID().replaceAll('-','');
 // Use only dummy customer details. No real tenant identity or phone is sent to Cashfree sandbox.
 await db.batch([db.prepare('INSERT INTO cashfree_sandbox_links VALUES (?,?,NULL,?,?)').bind(id,snapshot.amount,'CREATING',new Date().toISOString()),db.prepare('INSERT INTO cashfree_sandbox_rent(id,target_key,snapshot) VALUES(?,?,?)').bind(id,snapshot.target_key,JSON.stringify(snapshot))]);
 const result=await call(env,'/links',{link_id:id,link_amount:snapshot.amount/100,link_currency:'INR',link_purpose:'Masscom rent sandbox test only',link_partial_payments:false,customer_details:{customer_name:'Sandbox Test',customer_phone:'9999999999',customer_email:'test@example.com'},link_notify:{send_sms:false,send_email:false},link_auto_reminders:false,link_expiry_time:new Date(Date.now()+3600000).toISOString()});
 const url=safeLink(result.link_url);
 if(!url||result.link_id!==id)throw new Error('Invalid link response');
 await db.prepare('UPDATE cashfree_sandbox_links SET url=?,status=? WHERE id=?').bind(url,String(result.link_status||'ACTIVE'),id).run();
 return {id,url,status:result.link_status,amount:snapshot.amount};
}
async function call(env,path,body){
 const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'x-client-id':env.CASHFREE_APP_ID,'x-client-secret':env.CASHFREE_SECRET_KEY,'x-api-version':env.CASHFREE_API_VERSION,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const result=await response.json().catch(()=>null);
 if(!response.ok||!result)throw new Error('Cashfree sandbox HTTP '+response.status+(result?.code&&/^[a-zA-Z0-9_-]{1,80}$/.test(result.code)?' · '+result.code:''));
 return result;
}
function safeLink(value){try{const u=new URL(value);return u.protocol==='https:'&&(/(^|\.)cashfree\.com$/.test(u.hostname)||/(^|\.)cashfreelink\.com$/.test(u.hostname))?u.href:null;}catch{return null;}}
// A link can have multiple order attempts; only a matching successful payment counts.
async function verifyPayments(env,orderId,amount){
 const payments=await call(env,'/orders/'+encodeURIComponent(orderId)+'/payments');
 if(!Array.isArray(payments))throw new Error('Invalid Cashfree payments response');
 const matching=payments.filter(p=>p.order_id===orderId&&p.payment_currency==='INR'&&Math.round(Number(p.payment_amount)*100)===amount);
 if(matching.some(p=>p.payment_status==='SUCCESS'&&p.cf_payment_id))return 'PAID';
 if(payments.some(p=>p.payment_status==='SUCCESS'))return 'AMOUNT_MISMATCH';
 if(matching.some(p=>p.payment_status==='PENDING'))return 'PENDING';
 return payments.length?'NOT_PAID':'ACTIVE';
}
async function reconcile(db,env,id){
 const row=await db.prepare('SELECT * FROM cashfree_sandbox_links WHERE id=?').bind(id).first();
 if(!row)return null;
 let verified;
 if(id.startsWith('shop_order_')){
 const result=await call(env,'/orders/'+encodeURIComponent(id));
 if(result.order_id!==id||result.order_currency!=='INR'||Math.round(Number(result.order_amount)*100)!==row.amount)throw new Error('Cashfree order mismatch');
 verified=await verifyPayments(env,id,row.amount);
 if(verified==='ACTIVE'&&result.order_status!=='PAID')verified=String(result.order_status||'UNKNOWN');
 }else{
 const result=await call(env,'/links/'+encodeURIComponent(id));
 if(result.link_id!==id||result.link_currency!=='INR'||Math.round(Number(result.link_amount)*100)!==row.amount)throw new Error('Cashfree response mismatch');
 const orders=await call(env,'/links/'+encodeURIComponent(id)+'/orders');
 if(!Array.isArray(orders))throw new Error('Invalid Cashfree link orders response');
 const statuses=[];
 for(const order of orders.slice(0,30)){
 if(typeof order.order_id!=='string'||order.order_currency!=='INR'||Math.round(Number(order.order_amount)*100)!==row.amount)continue;
 const status=await verifyPayments(env,order.order_id,row.amount);
 statuses.push(status);
 if(status==='PAID')break;
 }
 verified=statuses.includes('PAID')?'PAID':statuses.includes('AMOUNT_MISMATCH')?'AMOUNT_MISMATCH':statuses.includes('PENDING')?'PENDING':result.link_status==='PAID'?'VERIFY_PENDING':String(result.link_status||'UNKNOWN');
 }
 await db.prepare("UPDATE cashfree_sandbox_links SET status=? WHERE id=? AND status<>'PAID'").bind(verified,id).run();
 await rentTestReceipt(db,id);
 return db.prepare('SELECT * FROM cashfree_sandbox_links WHERE id=?').bind(id).first();
}
export async function sandboxRoute(db,env,request,data){
 if(!configured(env))return reply({error:'Cashfree sandbox variables or API version not configured.'},503);
 await ensure(db);
 if(request.method==='GET'){
 const imageId=new URL(request.url).searchParams.get('qr_image');
 if(imageId!==null){
 if(!/^shop_order_[a-f0-9]{32}$/.test(imageId))return reply({error:'Invalid QR ID'},400);
 await ensureQr(db);
 const row=await db.prepare("SELECT q.image FROM cashfree_sandbox_qr q JOIN cashfree_sandbox_links l ON l.id=q.id WHERE q.id=? AND q.expires_at>? AND l.status IN ('ACTIVE','PENDING','NOT_PAID','VERIFY_PENDING')").bind(imageId,new Date().toISOString()).first();
 const image=qrImage(row?.image);
 if(!image)return reply({error:'QR expired, paid or unavailable'},404);
 const bytes=Uint8Array.from(atob(image.slice('data:image/png;base64,'.length)),c=>c.charCodeAt(0));
 return new Response(bytes,{headers:{'Content-Type':'image/png','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}});
 }
 await ensureQr(db);
 const [rows,totals]=await db.batch([
 db.prepare("SELECT l.*,r.snapshot AS rent_snapshot,r.simulated_paid_at,q.expires_at AS qr_expires_at,q.cf_payment_id,CASE WHEN q.id IS NOT NULL THEN 'QR' WHEN l.id LIKE 'shop_order_%' THEN 'ORDER' ELSE 'LINK' END AS payment_type FROM cashfree_sandbox_links l LEFT JOIN cashfree_sandbox_rent r ON r.id=l.id LEFT JOIN cashfree_sandbox_qr q ON q.id=l.id ORDER BY l.created_at DESC LIMIT 1000"),
 db.prepare("SELECT status,COUNT(*) AS count,COALESCE(SUM(amount),0) AS amount FROM cashfree_sandbox_links GROUP BY status")
 ]);
 return reply({mode:'sandbox',links:rows.results,totals:totals.results,report_limit:1000});}
 try{
 if(['create-rent-qr','create-test-qr'].includes(data.action))return reply(await makeQr(db,env,request,data));
 if(data.action==='get-qr'&&/^shop_order_[a-f0-9]{32}$/.test(data.id||'')){
 await ensureQr(db);
 const row=await db.prepare("SELECT q.image AS qr_image,q.expires_at,l.amount,l.id,l.status FROM cashfree_sandbox_qr q JOIN cashfree_sandbox_links l ON l.id=q.id WHERE q.id=? AND q.expires_at>? AND l.status IN ('ACTIVE','PENDING','NOT_PAID','VERIFY_PENDING')").bind(data.id,new Date().toISOString()).first();
 return row?reply(row):reply({error:'QR expired, paid or unavailable'},404);
 }
 if(data.action==='simulate-qr'){
 if(!/^shop_order_[a-f0-9]{32}$/.test(data.id||'')||!['SUCCESS','FAILED','PENDING'].includes(data.payment_status))return reply({error:'Invalid simulation request'},400);
 await ensureQr(db);
 const qr=await db.prepare("SELECT q.cf_payment_id,l.amount,l.status FROM cashfree_sandbox_qr q JOIN cashfree_sandbox_links l ON l.id=q.id WHERE q.id=? AND q.expires_at>?").bind(data.id,new Date().toISOString()).first();
 if(!qr||!/^\d{1,40}$/.test(String(qr.cf_payment_id)))return reply({error:'QR expired or unavailable'},404);
 const current=await reconcile(db,env,data.id);
 if(current.status==='PAID')return reply(current);
 const payments=await call(env,'/orders/'+encodeURIComponent(data.id)+'/payments');
 const p=Array.isArray(payments)&&payments.find(x=>String(x.cf_payment_id)===String(qr.cf_payment_id)&&x.order_id===data.id&&x.payment_currency==='INR'&&Math.round(Number(x.payment_amount)*100)===qr.amount);
 if(!p||!['PENDING','NOT_ATTEMPTED'].includes(p.payment_status))return reply({error:'QR payment is not pending; create a fresh test QR'},409);
 const simulation=await call(env,'/simulate',{entity:'PAYMENTS',entity_id:String(qr.cf_payment_id),entity_simulation:{payment_status:data.payment_status,...(data.payment_status==='FAILED'?{payment_error_code:'ISSUER_NOT_AVAILABLE'}:{})}});
 if(String(simulation.entity_id)!==String(qr.cf_payment_id)||!simulation.simulation_id)throw new Error('Invalid simulation response');
 const verified=await reconcile(db,env,data.id);
 return reply({...verified,simulation_id:simulation.simulation_id,requested_status:data.payment_status});
 }
 if(data.action==='create-rent')return reply(await makeRentLink(db,env,data));
 if(data.action==='create-order'){
 const amount=Number(data.amount);if(![100,1000].includes(amount))return reply({error:'Choose ₹1 or ₹10 test amount.'},400);
 const id='shop_order_'+crypto.randomUUID().replaceAll('-','');
 const result=await call(env,'/orders',{order_id:id,order_amount:amount/100,order_currency:'INR',customer_details:{customer_id:'devstudio_user',customer_phone:'9876543210'},order_meta:{return_url:'https://www.cashfree.com/devstudio/preview/pg/seamless?order_id={order_id}'}});
 if(result.order_id!==id||result.order_currency!=='INR'||Math.round(Number(result.order_amount)*100)!==amount||typeof result.payment_session_id!=='string'||!result.payment_session_id)throw new Error('Invalid order response');
 await db.prepare('INSERT INTO cashfree_sandbox_links VALUES (?,?,NULL,?,?)').bind(id,amount,String(result.order_status||'ACTIVE'),new Date().toISOString()).run();
 return reply({id,amount,status:result.order_status,payment_session_id:result.payment_session_id});
 }
 if(data.action==='create'){
 const amount=Number(data.amount);if(![100,1000].includes(amount))return reply({error:'Choose ₹1 or ₹10 test amount.'},400);
 const id='shop_test_'+crypto.randomUUID().replaceAll('-','');
 await db.prepare('INSERT INTO cashfree_sandbox_links VALUES (?,?,NULL,?,?)').bind(id,amount,'CREATING',new Date().toISOString()).run();
 const result=await call(env,'/links',{link_id:id,link_amount:amount/100,link_currency:'INR',link_purpose:'Masscom sandbox test only',link_partial_payments:false,customer_details:{customer_name:'Sandbox Test',customer_phone:'9999999999',customer_email:'test@example.com'},link_notify:{send_sms:false,send_email:false},link_auto_reminders:false,link_expiry_time:new Date(Date.now()+3600000).toISOString()});
 const url=safeLink(result.link_url);if(!url||result.link_id!==id)throw new Error('Invalid link response');
 await db.prepare('UPDATE cashfree_sandbox_links SET url=?,status=? WHERE id=?').bind(url,String(result.link_status||'ACTIVE'),id).run();
 return reply({id,url,status:result.link_status,amount});
 }
 if(data.action==='status'&&/^shop_(?:test|order)_[a-f0-9]{32}$/.test(data.id||'')){const row=await reconcile(db,env,data.id);return row?reply(row):reply({error:'Test link not found.'},404);}
 return reply({error:'Invalid test action.'},400);
 }catch(error){return reply({error:String(error.message||'Cashfree test failed').slice(0,180)},502);}
}
export async function sandboxWebhook(db,env,request){
 if(request.method!=='POST')return reply({error:'Method not allowed'},405);
 if(!db||!configured(env))return reply({error:'Sandbox unavailable'},503);
 const stamp=request.headers.get('x-webhook-timestamp')||'',signature=request.headers.get('x-webhook-signature')||'';
 if(!/^\d{10,13}$/.test(stamp)||!signature)return reply({error:'Unauthorized'},401);
 const raw=await request.text();if(raw.length>100000)return reply({error:'Too large'},413);
 const key=await crypto.subtle.importKey('raw',enc.encode(env.CASHFREE_SECRET_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);
 let bytes;try{bytes=Uint8Array.from(atob(signature),c=>c.charCodeAt(0));}catch{return reply({error:'Unauthorized'},401);}
 if(!await crypto.subtle.verify('HMAC',key,bytes,enc.encode(stamp+raw)))return reply({error:'Unauthorized'},401);
 try{const event=JSON.parse(raw),id=event?.data?.order?.order_id||event?.data?.link_id||event?.data?.link?.link_id;
 if(typeof id==='string'&&/^shop_(?:test|order)_[a-f0-9]{32}$/.test(id)){await ensure(db);await reconcile(db,env,id);}
 return reply({ok:true});}catch{return reply({error:'Reconciliation failed'},502);}
}
