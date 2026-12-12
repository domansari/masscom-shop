const APP_ID='shop';
const enc = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
const reply = (error,status=400) => Response.json(error ? {error} : {ok:true}, {
  status, headers:{'Cache-Control':'no-store'}
});

export async function passwordRecord(password, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const key = await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);
  const hash = await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:100000,hash:'SHA-256'},key,256);
  return 'pbkdf2:'+hex(salt)+':'+hex(hash);
}

export async function matches(password, record, equal) {
  if (typeof password !== 'string' || password.length>128 || !/^pbkdf2:[0-9a-f]{32}:[0-9a-f]{64}$/.test(record)) return false;
  const salt = Uint8Array.from(record.split(':')[1].match(/../g), v=>parseInt(v,16));
  return equal(await passwordRecord(password,salt),record);
}

// The recovery address is never taken from the browser.
export async function recovery(request,env,db,body,account,login,reset) {
  const hi = APP_ID==='shop';
  const fail = (en,hindi,status) => reply(hi?hindi:en,status);
  const url = new URL(request.url);
  if(request.method!=='POST'||request.headers.get('Origin')!==url.origin) return reply('Forbidden',403);
  const to = String(env.RECOVERY_WHATSAPP||'').trim().replace(/^\+/,'').replace(/^([6-9]\d{9})$/,'91$1');
  const token = env.WHATSAPP_ACCESS_TOKEN, phone = env.WHATSAPP_PHONE_NUMBER_ID;
  const version = env.WHATSAPP_GRAPH_VERSION||env.WHATSAPP_GRAPH_API_VERSION||'v27.0';
  const template = env.WHATSAPP_OTP_TEMPLATE?.trim();
  if(!/^91[6-9]\d{9}$/.test(to)||!token||!/^\d+$/.test(phone||'')||!/^v\d+\.0$/.test(version)||!template)
    return fail('Recovery is not configured.','रिकवरी सेटअप बाकी है।',409);
  const {action,purpose,code,password} = body||{};
  if(!['login','reset'].includes(purpose)||!['send','verify'].includes(action)) return reply('Invalid request');
  const now = Date.now();
  await db.prepare(`CREATE TABLE IF NOT EXISTS wa_recovery (
    app TEXT PRIMARY KEY, proof TEXT, expires INTEGER, tries INTEGER,
    sent INTEGER, window_start INTEGER, sends INTEGER)`).run();
  const key = await crypto.subtle.importKey('raw',enc.encode(token),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const proof = async value => hex(await crypto.subtle.sign('HMAC',key,
    enc.encode(JSON.stringify([APP_ID,url.origin,account,to,purpose,value]))));
  if(action==='send'){
    let n;
    do {n=crypto.getRandomValues(new Uint32Array(1))[0]} while(n>=4294000000);
    const otp=String(n%1000000).padStart(6,'0');
    const hash=await proof(otp);
    // Reserve the send atomically. One global hourly cap also bounds costs across IPs.
    const slot=await db.prepare(`INSERT INTO wa_recovery VALUES(?,?,?,0,?,?,1)
      ON CONFLICT(app) DO UPDATE SET proof=excluded.proof, expires=excluded.expires,
      tries=0, sent=excluded.sent,
      sends=CASE WHEN window_start<=? THEN 1 ELSE sends+1 END,
      window_start=CASE WHEN window_start<=? THEN excluded.sent ELSE window_start END
      WHERE sent<=? AND (window_start<=? OR sends<3) RETURNING sent`)
      .bind(APP_ID,hash,now+300000,now,now,now-3600000,now-3600000,now-60000,now-3600000).first();
    if(!slot){
      const row=await db.prepare('SELECT sent,window_start,sends FROM wa_recovery WHERE app=?').bind(APP_ID).first();
      const hourly=row.sends>=3 && row.window_start+3600000>now;
      const until=Math.max(row.sent+60000,hourly?row.window_start+3600000:0);
      const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(Math.ceil(until/1000)*1000));
      return reply((hourly?'एक घंटे की सीमा पूरी हुई। ':'अगले कोड के लिए थोड़ा रुकें। ')+time+' बजे (भारत समय) के बाद फिर कोशिश करें।',429);
    }
    let reason="",rejected=false;
    try {
      const parameters=[{type:'text',text:otp}];
      const res=await fetch('https://graph.facebook.com/'+version+'/'+phone+'/messages',{
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({messaging_product:'whatsapp',to,type:'template',template:{
          name:template,language:{code:template==='masscom_login_otp' ? 'en' : (env.WHATSAPP_OTP_LANGUAGE?.trim()||'en_US')},
          components:[{type:'body',parameters},{type:'button',sub_type:'url',index:'0',parameters}]
        }})
      });
      const result=await res.json().catch(()=>null);
      if(res.ok && result?.messages?.[0]?.id) return reply(null,200);
      const id=result?.error?.code;
      if(Number.isSafeInteger(id)){
        rejected=res.status>=400 && res.status<500;
        reason=' (Meta '+id+')';
        if(id===132001) reason+=' टेम्पलेट का नाम, भाषा और WhatsApp खाता जाँचें।';
        if(id===132000 || id===132012) reason+=' टेम्पलेट के कोड और बटन की सेटिंग जाँचें।';
        if(id===190) reason+=' WhatsApp API का टोकन जाँचें।';
      }
    } catch {}
    await db.prepare('UPDATE wa_recovery SET proof=NULL,sends=MAX(0,sends-?) WHERE app=? AND proof=? AND sent=?').bind(rejected?1:0,APP_ID,hash,now).run();
    return fail('WhatsApp unavailable.','WhatsApp से कोड नहीं भेजा जा सका।'+reason,422);
  }
  if(typeof code!=='string'||!/^\d{6}$/.test(code)) return fail('Enter six digits.','6 अंक भरें।');
  if(purpose==='reset'&&(typeof password!=='string'||password.length<8||password.length>20||!password.trim()))
    return fail('Use 8–20 characters.','पासवर्ड 8–20 अक्षरों का रखें।');
  const hash=await proof(code);
  // Only one concurrent request can consume a correct proof.
  const row=await db.prepare(`UPDATE wa_recovery SET tries=tries+1,
    proof=CASE WHEN proof=? THEN NULL ELSE proof END
    WHERE app=? AND expires>? AND tries<5 AND proof IS NOT NULL
    RETURNING proof IS NULL AS valid`).bind(hash,APP_ID,now).first();
  if(!row?.valid) return fail('Incorrect or expired code.','कोड गलत है या समय समाप्त हो गया है।',401);
  return purpose==='login' ? login() : reset(password);
}
