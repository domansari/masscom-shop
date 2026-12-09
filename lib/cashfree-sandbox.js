// Sandbox only. Never modifies tenant, lease, payment or receipt tables.
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const base='https://sandbox.cashfree.com/pg';
const enc=new TextEncoder();
function configured(env){return env.CASHFREE_ENV==='sandbox'&&env.CASHFREE_API_URL?.replace(/\/$/,'')===base&&env.CASHFREE_API_VERSION==='2025-01-01'&&Boolean(env.CASHFREE_APP_ID&&env.CASHFREE_SECRET_KEY);}
async function ensure(db){await db.prepare(`CREATE TABLE IF NOT EXISTS cashfree_sandbox_links (id TEXT PRIMARY KEY, amount INTEGER NOT NULL, url TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL)`).run();}
async function call(env,path,body){
 const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'x-client-id':env.CASHFREE_APP_ID,'x-client-secret':env.CASHFREE_SECRET_KEY,'x-api-version':env.CASHFREE_API_VERSION,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const result=await response.json().catch(()=>null);
 if(!response.ok||!result)throw new Error('Cashfree sandbox HTTP '+response.status+(result?.code&&/^[a-zA-Z0-9_-]{1,80}$/.test(result.code)?' · '+result.code:''));
 return result;
}
function safeLink(value){try{const u=new URL(value);return u.protocol==='https:'&&(/(^|\.)cashfree\.com$/.test(u.hostname)||/(^|\.)cashfreelink\.com$/.test(u.hostname))?u.href:null;}catch{return null;}}
async function reconcile(db,env,id){
 if(id.startsWith('shop_order_')){
 const row=await db.prepare('SELECT * FROM cashfree_sandbox_links WHERE id=?').bind(id).first();
 if(!row)return null;
 const result=await call(env,'/orders/'+encodeURIComponent(id));
 if(result.order_id!==id||result.order_currency!=='INR'||Math.round(Number(result.order_amount)*100)!==row.amount)throw new Error('Cashfree order mismatch');
 await db.prepare("UPDATE cashfree_sandbox_links SET status=? WHERE id=? AND status<>'PAID'").bind(String(result.order_status||'UNKNOWN'),id).run();
 return db.prepare('SELECT id,amount,status,created_at FROM cashfree_sandbox_links WHERE id=?').bind(id).first();
 }
 const row=await db.prepare('SELECT * FROM cashfree_sandbox_links WHERE id=?').bind(id).first();
 if(!row)return null;
 const result=await call(env,'/links/'+encodeURIComponent(id));
 if(result.link_id!==id||result.link_currency!=='INR'||Math.round(Number(result.link_amount)*100)!==row.amount)throw new Error('Cashfree response mismatch');
 const status=String(result.link_status||'UNKNOWN');
 const verified=status==='PAID'&&Math.round(Number(result.link_amount_paid)*100)===row.amount?'PAID':status==='PAID'?'AMOUNT_MISMATCH':status;
 await db.prepare("UPDATE cashfree_sandbox_links SET status=? WHERE id=? AND status<>'PAID'").bind(verified,id).run();
 return db.prepare('SELECT * FROM cashfree_sandbox_links WHERE id=?').bind(id).first();
}
export async function sandboxRoute(db,env,request,data){
 if(!configured(env))return reply({error:'Cashfree sandbox variables or API version not configured.'},503);
 await ensure(db);
 if(request.method==='GET'){const rows=await db.prepare('SELECT * FROM cashfree_sandbox_links ORDER BY created_at DESC LIMIT 30').all();return reply({mode:'sandbox',links:rows.results});}
 try{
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
