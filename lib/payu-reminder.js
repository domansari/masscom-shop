// Sends an individual, approved utility template with a locally generated payment QR.
// No message or order is created in test mode; an accepted/uncertain send is not retried automatically.
import {paymentQrPng} from './payu-payment-qr.js';
import {indianMobile} from './payu-whatsapp.js';
export const REMINDER_VALID_MS=7*24*60*60*1000;
export const REMINDER_URL_PREFIX='https://rent.masscom.co.in/api/payu-checkout?id=';
const templateDefault='rent_payment_qr_hi';
const clean=(v,n=120)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n)||'—';
const money=n=>(n/100).toLocaleString('hi-IN',{maximumFractionDigits:2,minimumFractionDigits:0});
export function reminderConfig(env){
 const token=env.WHATSAPP_ACCESS_TOKEN,sender=String(env.WHATSAPP_PHONE_NUMBER_ID||'').trim();
 const version=String(env.WHATSAPP_GRAPH_API_VERSION||'v27.0').trim();
 const template=String(env.PAYU_QR_REMINDER_TEMPLATE_NAME||templateDefault).trim();
 return {enabled:env.PAYU_QR_REMINDER_ENABLED==='true',configured:typeof token==='string'&&token.length>=20&&/^\d{5,30}$/.test(sender)&&/^v\d+\.\d+$/.test(version)&&/^[a-z0-9_]{1,512}$/.test(template),token,sender,version,template};
}
export function reminderBody(s,expires){
 const shopTotals=new Map();
 for(const item of s.items){
  const key=JSON.stringify([item.market,item.shop]);shopTotals.set(key,(shopTotals.get(key)||0)+item.amount);
 }
 const shops=[...shopTotals].map(([key,total])=>{const [market,code]=JSON.parse(key);return clean(market,70)+' — दुकान '+clean(String(code).split('-').at(-1),40)+': ₹'+money(total);});
 let list='';for(let i=0;i<shops.length;i++){
  const candidate=list+(list?'; ':'')+shops[i];
  if(candidate.length>350){list+=(list?'; ':'')+'अन्य '+(shops.length-i)+' दुकानें';break;}list=candidate;
 }
 const month=new Intl.DateTimeFormat('hi-IN',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(s.as_of+'-01T00:00:00Z'));
 const expiry=new Intl.DateTimeFormat('hi-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(expires))+' (IST)';
 return [clean(s.name,100),list||'दुकान का किराया',month,money(s.amount),clean(expiry,100)];
}
export function reminderPayload(config,phone,mediaId,orderId,body){
 return {messaging_product:'whatsapp',recipient_type:'individual',to:'91'+phone,type:'template',template:{
  name:config.template,language:{code:'hi'},components:[
   {type:'header',parameters:[{type:'image',image:{id:mediaId}}]},
   {type:'body',parameters:body.map(text=>({type:'text',text}))},
   {type:'button',sub_type:'url',index:'0',parameters:[{type:'text',text:orderId}]}
  ]
 }};
}
const ensure=async db=>db.prepare(`CREATE TABLE IF NOT EXISTS payu_payment_reminders (
 request_id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE, target_key TEXT NOT NULL,
 status TEXT NOT NULL, message_id TEXT, error_code TEXT, created_at TEXT NOT NULL
)`).run();
const resultFor=r=>{
 if(r?.status==='ACCEPTED'&&r.message_id)return {ok:true,message_id:r.message_id,id:r.order_id,http_status:200};
 if(r?.status==='REJECTED')return {error:'WhatsApp QR संदेश स्वीकार नहीं हुआ। '+(r.error_code||'सेटअप जाँचें।'),http_status:502};
 return {error:'इस अनुरोध की WhatsApp पुष्टि अभी बाकी है। डुप्लिकेट संदेश से बचने के लिए नया अनुरोध न भेजें; पहले WhatsApp जाँचें।',http_status:409};
};
async function setStatus(db,id,status,messageId=null,error=null){
 await db.prepare('UPDATE payu_payment_reminders SET status=?,message_id=?,error_code=? WHERE request_id=?').bind(status,messageId,error,id).run();
}
const reject=async(db,id,error)=>{
 await setStatus(db,id,'REJECTED',null,error);
 // The link was never communicated when preparation/Meta definitively rejected the send.
 await db.prepare("UPDATE payu_rent_orders SET status='CANCELLED' WHERE id=(SELECT order_id FROM payu_payment_reminders WHERE request_id=?) AND status='ACTIVE'").bind(id).run();
 return {error:'WhatsApp QR संदेश नहीं भेजा गया। '+error,http_status:502};
};
export async function sendPaymentReminder(db,env,data,snapshot){
 const c=reminderConfig(env),requestId=String(data.request_id||'');
 if(!c.enabled)return {error:'QR वाला WhatsApp टेम्पलेट अभी सक्रिय नहीं है। Meta की मंजूरी और सेटअप के बाद भेजें।',http_status:503};
 if(!c.configured)return {error:'WhatsApp सेटअप अधूरा है।',http_status:503};
 if(!/^[a-f0-9-]{36}$/i.test(requestId))return {error:'भेजने का अनुरोध अमान्य है।',http_status:400};
 if(snapshot.amount!==data.expected_amount)return {error:'बकाया राशि बदल गई है। सूची रिफ्रेश करें।',http_status:409};
 const contact=await db.prepare('SELECT t.phone AS tenant_phone,l.phone AS lease_phone FROM leases l LEFT JOIN tenants t ON t.id=l.tenant_id WHERE l.id=?').bind(snapshot.items[0].lease_id).first();
 const phone=indianMobile(contact?.tenant_phone)||indianMobile(contact?.lease_phone);
 if(!phone||phone!==indianMobile(data.expected_phone))return {error:'किरायेदार का मोबाइल नंबर बदल गया या अमान्य है। सूची रिफ्रेश करें।',http_status:409};
 await ensure(db);
 const id='MR'+crypto.randomUUID().replaceAll('-','').slice(0,22),created=new Date().toISOString(),expires=new Date(Date.now()+REMINDER_VALID_MS).toISOString();
 const claim=await db.prepare("INSERT OR IGNORE INTO payu_payment_reminders (request_id,order_id,target_key,status,created_at) VALUES(?,?,?,'SENDING',?)").bind(requestId,id,snapshot.target_key,created).run();
 if(!claim.meta.changes){
  const prior=await db.prepare('SELECT * FROM payu_payment_reminders WHERE request_id=?').bind(requestId).first();
  if(prior?.target_key!==snapshot.target_key)return {error:'अनुरोध अमान्य है।',http_status:409};
  return resultFor(prior);
 }
 try{
  await db.prepare("INSERT INTO payu_rent_orders(id,mode,amount,snapshot,receipt_id,status,created_at,expires_at) VALUES(?,'live',?,?,?,'ACTIVE',?,?)").bind(id,snapshot.amount,JSON.stringify(snapshot),crypto.randomUUID(),created,expires).run();
 }catch{return reject(db,requestId,'भुगतान लिंक नहीं बना।');}
 let mediaId;
 try{
  const png=await paymentQrPng(REMINDER_URL_PREFIX+id);
  const form=new FormData();form.set('messaging_product','whatsapp');form.set('type','image/png');form.set('file',new Blob([png],{type:'image/png'}),'rent-payment-qr.png');
  const media=await fetch('https://graph.facebook.com/'+c.version+'/'+c.sender+'/media',{method:'POST',headers:{Authorization:'Bearer '+c.token},body:form,signal:AbortSignal.timeout(10000)});
  const result=await media.json().catch(()=>({}));
  if(!media.ok||!result.id)return reject(db,requestId,'QR इमेज अपलोड नहीं हुई (Meta '+(result.error?.code||media.status)+')।');
  mediaId=result.id;
 }catch{return reject(db,requestId,'QR इमेज तैयार/अपलोड नहीं हुई।');}
 try{
  const response=await fetch('https://graph.facebook.com/'+c.version+'/'+c.sender+'/messages',{method:'POST',headers:{Authorization:'Bearer '+c.token,'Content-Type':'application/json'},body:JSON.stringify(reminderPayload(c,phone,mediaId,id,reminderBody(snapshot,expires))),signal:AbortSignal.timeout(12000)});
  const result=await response.json().catch(()=>({}));
  if(result.messages?.[0]?.id&&response.ok){
   await setStatus(db,requestId,'ACCEPTED',result.messages[0].id);
   return {ok:true,message_id:result.messages[0].id,id,http_status:response.status};
  }
  // A definite Meta client rejection permits a consciously initiated new attempt; do not
  // automatically send again after any ambiguous transport or server failure.
  if(response.status>=400&&response.status<500&&result.error){
   const code=String(result.error.code||response.status);
   return reject(db,requestId,code==='132001'?'Meta टेम्पलेट अनुपलब्ध/मंजूरी बाकी (132001)।':'Meta '+code+'।');
  }
 }catch{/* A message may have reached Meta; preserve uncertainty. */}
 await setStatus(db,requestId,'UNKNOWN',null,'META_UNCERTAIN');
 return resultFor({status:'UNKNOWN'});
}
