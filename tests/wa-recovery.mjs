import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {recovery,passwordRecord,matches} from '../lib/recovery.js';
const sql=new DatabaseSync(':memory:');
const db={prepare(q){
 const stmt=sql.prepare(q);
 return {bind(...args){this.args=args;return this},first(){return stmt.get(...this.args)},run(){return stmt.run(...(this.args||[]))}};
}};
let code;
globalThis.fetch=async (url,{body})=>{
 const data=JSON.parse(body);
 assert.equal(data.to,'919000000000');
 assert.equal(data.template.language.code,'en');
 code=data.template.components[0].parameters[0].text;
 assert.match(code,/^\d{6}$/);
 return Response.json({messages:[{id:'mock'}]});
};
const env={RECOVERY_WHATSAPP:'9000000000',WHATSAPP_ACCESS_TOKEN:'mock',WHATSAPP_PHONE_NUMBER_ID:'123',WHATSAPP_OTP_TEMPLATE:'masscom_login_otp',WHATSAPP_OTP_LANGUAGE:'en_US'};
const req=new Request('https://example.org/api/wa-recovery',{method:'POST',headers:{Origin:'https://example.org'}});
const call=async(action,purpose='login',value=code)=> (await recovery(req,env,db,{action,purpose,code:value,password:'password1',to:'919999999999'},'admin',()=>new Response('ok'),()=>new Response('changed',{status:201}))).status;
const advance=()=>sql.exec('UPDATE wa_recovery SET sent=sent-61000');
assert.equal(await call('send'),200);
assert.equal(await call('send'),429);
assert.equal(await call('verify','reset'),401);
assert.deepEqual((await Promise.all([call('verify'),call('verify')])).sort(),[200,401]);
advance();assert.equal(await call('send','reset'),200);
assert.equal(await call('verify','reset'),201);
advance();assert.equal(await call('send'),200);
for(let i=0;i<5;i++)assert.equal(await call('verify','login',code==='000000'?'111111':'000000'),401);
assert.equal(await call('verify'),401);
advance();assert.equal(await call('send'),429);
sql.exec('DELETE FROM wa_recovery');
assert.equal(await call('send'),200);
sql.exec('UPDATE wa_recovery SET expires=0');
assert.equal(await call('verify'),401);
const record=await passwordRecord('password1');
assert(await matches('password1',record,(a,b)=>a===b));
assert(!await matches('password2',record,(a,b)=>a===b));
console.log('Recovery tests passed');
for (const payload of ['<!DOCTYPE html>', JSON.stringify({error:{code:132001}})]) {
  sql.exec('DELETE FROM wa_recovery');
  globalThis.fetch=async()=>new Response(payload,{status:400});
  assert.equal(await call('send'),422);
  assert.equal(sql.prepare('SELECT proof FROM wa_recovery').get().proof,null);
}
