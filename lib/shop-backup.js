import {ensureExpenditures} from './expenditures.js';
import {nightlyDriveUpload,runNightly,nightlyStatus,setNightlyEnabled} from "./nightly-drive.js";
const tables=['markets','tenants','shops','leases','payments','archived_markets','archived_shops','archived_tenants','archived_shop_codes','deposit_returns','deposit_return_cancellations','bazaar_register','bazaar_daily_entries','rent_receipt_artwork','expenditures'];
const optionalTables=new Set(['rent_receipt_artwork','deposit_return_cancellations','expenditures']);
export const depositCancellationSql=`CREATE TABLE IF NOT EXISTS deposit_return_cancellations (id TEXT PRIMARY KEY, lease_id TEXT NOT NULL REFERENCES leases(id), returned_on TEXT NOT NULL, description TEXT, attachment_data TEXT, attachment_name TEXT, original_created_at TEXT, reason TEXT NOT NULL, cancelled_at TEXT NOT NULL)`;
const artworkSql='CREATE TABLE IF NOT EXISTS rent_receipt_artwork (id INTEGER PRIMARY KEY CHECK(id=1), image TEXT NOT NULL)';
export async function ensureReceiptArtwork(db) {
  await db.prepare(artworkSql).run();
}
const receiptEditColumns=['edited_at','edit_revision'];
export async function ensureReceiptEditColumns(db) {
  const {results}=await db.prepare('PRAGMA table_info(payments)').all();
  for (const column of receiptEditColumns) {
    if (results.some(field=>field.name===column)) continue;
    try { await db.prepare('ALTER TABLE payments ADD COLUMN '+column+' TEXT').run(); }
    catch (error) { if (!String(error).includes('duplicate column name: '+column)) throw error; }
  }
}
export const depositReceiptColumns=['deposit_method','deposit_reference','deposit_receipt_edited_at'];
export async function ensureDepositReceiptColumns(db) {
  const {results}=await db.prepare('PRAGMA table_info(leases)').all();
  for (const column of depositReceiptColumns) {
    if (results.some(field=>field.name===column)) continue;
    try { await db.prepare('ALTER TABLE leases ADD COLUMN '+column+' TEXT').run(); }
    catch (error) { if (!String(error).includes('duplicate column name: '+column)) throw error; }
  }
}
const format='masscom-shop-backup-v1';
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const encoder=new TextEncoder();

export async function ensureBackupTables(db) {
  await ensureExpenditures(db);
  await ensureReceiptEditColumns(db);
  await ensureDepositReceiptColumns(db);
  await db.batch([
    db.prepare(artworkSql),
    db.prepare(depositCancellationSql),
    db.prepare('CREATE TABLE IF NOT EXISTS archived_markets (market_id TEXT PRIMARY KEY REFERENCES markets(id))'),
    db.prepare('CREATE TABLE IF NOT EXISTS archived_shops (shop_id TEXT PRIMARY KEY REFERENCES shops(id))'),
    db.prepare('CREATE TABLE IF NOT EXISTS archived_tenants (tenant_id TEXT PRIMARY KEY REFERENCES tenants(id))'),
    db.prepare('CREATE TABLE IF NOT EXISTS archived_shop_codes (shop_id TEXT PRIMARY KEY REFERENCES shops(id), code TEXT NOT NULL)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS deposit_returns (
      lease_id TEXT PRIMARY KEY REFERENCES leases(id), returned_on TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', attachment_data TEXT, attachment_name TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS bazaar_register (
      id INTEGER PRIMARY KEY, section TEXT NOT NULL, name TEXT NOT NULL,
      amounts TEXT NOT NULL, request_id TEXT UNIQUE, version INTEGER NOT NULL DEFAULT 0)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS bazaar_daily_entries (
      entry_date TEXT NOT NULL, row_id INTEGER NOT NULL REFERENCES bazaar_register(id),
      paise INTEGER NOT NULL, PRIMARY KEY(entry_date,row_id))`)
  ]);
}

async function exportShop(db) {
  const rows=await db.batch(tables.map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid')));
  return {format,createdAt:new Date().toISOString(),tables:Object.fromEntries(tables.map((table,i)=>[table,rows[i].results]))};
}

async function restoreShop(db,backup) {
  if (backup?.format!==format || !backup.tables || tables.some(table=>!Array.isArray(backup.tables[table]) &&
    (!optionalTables.has(table) || backup.tables[table]!==undefined))) {
    return json({error:'पूरे Shop ऐप की सही JSON बैकअप फ़ाइल चुनें।'},400);
  }
  const schema=await db.batch(tables.map(table=>db.prepare('PRAGMA table_info('+table+')')));
  const inserts=[];
  for (const [i,table] of tables.entries()) {
    const fields=schema[i].results.map(row=>row.name);
    const expected=new Set(fields);
    const rows=table==='expenditures' && Array.isArray(backup.tables[table])
      ? backup.tables[table].map(row=>row && typeof row==='object' && !Array.isArray(row) ? {entry_type:'expense',...row} : row)
      : backup.tables[table];
    if (rows===undefined) continue;
    if (!fields.length || rows.some(row=>!row || typeof row!=='object' || Array.isArray(row) ||
      fields.some(field=>!Object.hasOwn(row,field) && !(table==='payments' && receiptEditColumns.includes(field) || table==='leases' && depositReceiptColumns.includes(field))) ||
      Object.entries(row).some(([key,value])=>
        !expected.has(key) || (value!==null && typeof value!=='string' && typeof value!=='number')))) {
      return json({error:'बैकअप की संरचना मौजूदा ऐप से मेल नहीं खाती।'},400);
    }
    const statement='INSERT INTO '+table+' ('+fields.join(',')+') SELECT '+
      fields.map(field=>"json_extract(value,'$."+field+"')").join(',')+' FROM json_each(?)';
    let chunk=[],size=2;
    for (const row of rows) {
      const record=JSON.stringify(row);
      const bytes=encoder.encode(record).length+1;
      if (bytes>900000) return json({error:'बैकअप में एक रिकॉर्ड बहुत बड़ा है।'},413);
      if (size+bytes>800000 && chunk.length) {
        inserts.push(db.prepare(statement).bind('['+chunk.join(',')+']'));
        chunk=[];size=2;
      }
      chunk.push(record);size+=bytes;
    }
    if (chunk.length) inserts.push(db.prepare(statement).bind('['+chunk.join(',')+']'));
  }
  const writes=tables.filter(table=>backup.tables[table]!==undefined || table==='deposit_return_cancellations').reverse().map(table=>db.prepare('DELETE FROM '+table)).concat(inserts);
  await db.batch(writes);
  return json({restored:true});
}

const scope='https://www.googleapis.com/auth/drive.appdata';
const drive='https://www.googleapis.com/drive/v3/files';
const shopSite='https://shop.masscom.co.in';
const rentSite='https://rent.masscom.co.in';
const allowedOrigin=url=>url.origin===shopSite || url.origin===rentSite;
const isRent=url=>url.origin===rentSite;
const redirectUri=url=>url.origin+'/api/shop-drive-callback';
// Separate OAuth clients and token tables preserve prior backups and authorizations.
const driveEnv=(env,url)=>isRent(url)?{
  ...env,SHOP_DRIVE_CLIENT_ID:env.RENT_DRIVE_CLIENT_ID,
  SHOP_DRIVE_CLIENT_SECRET:env.RENT_DRIVE_CLIENT_SECRET
}:env;
const linkTable=url=>isRent(url)?'rent_drive_link':'shop_drive_link';
const stateTable=url=>isRent(url)?'rent_drive_state':'shop_drive_state';
const cookie='__Host-shop-drive-state';
const stateCookie=(value,maxAge)=>cookie+'='+value+'; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age='+maxAge;
const configured=env=>env.SHOP_DRIVE_CLIENT_ID && env.SHOP_DRIVE_CLIENT_SECRET && env.SHOP_DRIVE_TOKEN_KEY?.length>=32;
const b64=bytes=>btoa(String.fromCharCode(...bytes));
const un64=value=>Uint8Array.from(atob(value),character=>character.charCodeAt(0));
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
const driveKey=async env=>crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',
  encoder.encode('shop-drive:'+env.SHOP_DRIVE_TOKEN_KEY)),'AES-GCM',false,['encrypt','decrypt']);

async function ensureDriveTables(db,url) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS '+stateTable(url)+' (state TEXT PRIMARY KEY, verifier TEXT NOT NULL, expires INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS '+linkTable(url)+' (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL)')
  ]);
}
async function googleToken(env,parameters) {
  const response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({
    client_id:env.SHOP_DRIVE_CLIENT_ID,client_secret:env.SHOP_DRIVE_CLIENT_SECRET,...parameters
  })});
  const data=await response.json();
  if (!response.ok || !data.access_token) throw new Error('Google Drive की अनुमति जाँचें और दोबारा कनेक्ट करें।');
  return data;
}
async function driveAccess(env,db,url) {
  const row=await db.prepare('SELECT token FROM '+linkTable(url)+' WHERE id=1').first();
  if (!row) throw new Error('पहले Google Drive कनेक्ट करें।');
  const [iv,ciphertext]=row.token.split('.');
  const token=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(iv)},await driveKey(env),un64(ciphertext)));
  return (await googleToken(env,{grant_type:'refresh_token',refresh_token:token})).access_token;
}
export async function shopDriveCallback(env,request,url) {
  env=driveEnv(env,url);
  if (!configured(env) || request.method!=='GET' || !allowedOrigin(url)) return json({error:'Google Drive उपलब्ध नहीं है।'},503);
  const back=status=>new Response(null,{status:303,headers:{'Location':'/?shopDrive='+status+'#shop-backup',
    'Set-Cookie':stateCookie('',0),'Cache-Control':'no-store'}});
  const state=url.searchParams.get('state');
  const browserState=request.headers.get('Cookie')?.match(/(?:^|; )__Host-shop-drive-state=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!state || browserState!==state) return back('error');
  try {
    const db=env.SHOP_DB;
    await ensureDriveTables(db,url);
    const row=await db.prepare('DELETE FROM '+stateTable(url)+' WHERE state=? AND expires>? RETURNING verifier').bind(state,Date.now()).first();
    const code=url.searchParams.get('code');
    if (!row || !code) return back('error');
    const data=await googleToken(env,{grant_type:'authorization_code',code,redirect_uri:redirectUri(url),code_verifier:row.verifier});
    if (!data.refresh_token || !data.scope?.split(' ').includes(scope)) return back('error');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await driveKey(env),encoder.encode(data.refresh_token)));
    await db.prepare('INSERT INTO '+linkTable(url)+' VALUES(1,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token')
      .bind(b64(iv)+'.'+b64(bytes)).run();
    return back('connected');
  } catch {return back('error');}
}

async function driveList(token) {
  const params=new URLSearchParams({spaces:'appDataFolder',q:"trashed=false and appProperties has { key='app' and value='masscom-shop' }",
    fields:'files(id,name,createdTime,size),nextPageToken',orderBy:'modifiedTime desc',pageSize:'50'});
  const response=await fetch(drive+'?'+params,{headers:{Authorization:'Bearer '+token}});
  if (!response.ok) throw new Error('Google Drive के बैकअप नहीं खुल सके।');
  return (await response.json()).files;
}

export async function shopBackupRoute({db,env,request,url,data,verify}) {
  env=driveEnv(env,url);
  const action=url.searchParams.get('action');
  const method=request.method;
  if (method==='GET' && action==='drive-status') {
    if (!configured(env) || !allowedOrigin(url)) return json({configured:false,connected:false});
    await ensureDriveTables(db,url);
    return json({configured:true,connected:Boolean(await db.prepare('SELECT id FROM '+linkTable(url)+' WHERE id=1').first())});
  }
  if(action==='nightly' && isRent(url)){
    if(method==='GET')return json(await nightlyStatus(db));
    if(method==='POST'){
      if(typeof data.enabled!=='boolean')return json({error:'सही बैकअप विकल्प चुनें।'},400);
      if(data.enabled){
        if(!configured(env))return json({error:'Google Drive सेटअप बाकी है।'},409);
        await ensureDriveTables(db,url);
        if(!await db.prepare('SELECT id FROM '+linkTable(url)+' WHERE id=1').first())return json({error:'पहले Google Drive कनेक्ट करें।'},409);
      }
      return json(await setNightlyEnabled(db,data.enabled));
    }
  }
  if (method==='GET' && action==='export') return json(await exportShop(db));
  if (['sync','sync-export','sync-restore'].includes(action)) {
    return json({error:'ऑफलाइन सिंक बंद कर दी गई है।'},410);
  }
  if (method==='POST' && action==='restore') {
    const failure=await verify(data.password);
    return failure||await restoreShop(db,data.backup);
  }
  if (!configured(env) || !allowedOrigin(url)) return json({error:'Google Drive सेटअप अभी बाकी है।'},503);
  await ensureDriveTables(db,url);
  if (method==='POST' && action==='connect') {
    const failure=await verify(data.password);
    if (failure) return failure;
    const state=random(),verifier=random();
    const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(verifier))))
      .replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_');
    await db.batch([
      db.prepare('DELETE FROM '+stateTable(url)+' WHERE expires<=?').bind(Date.now()),
      db.prepare('INSERT INTO '+stateTable(url)+' VALUES(?,?,?)').bind(state,verifier,Date.now()+600000)
    ]);
    const params=new URLSearchParams({client_id:env.SHOP_DRIVE_CLIENT_ID,redirect_uri:redirectUri(url),response_type:'code',
      scope,access_type:'offline',prompt:'consent',state,code_challenge:challenge,code_challenge_method:'S256'});
    return Response.json({authorize:'https://accounts.google.com/o/oauth2/v2/auth?'+params},
      {headers:{'Cache-Control':'no-store','Set-Cookie':stateCookie(state,600)}});
  }
  if (method==='GET' && action==='drive-list') return json({files:await driveList(await driveAccess(env,db,url))});
  if (method==='POST' && action==='drive-save') {
    const token=await driveAccess(env,db,url);
    const backup=await exportShop(db);
    const name='Masscom-Shop-'+backup.createdAt.replace(/[:.]/g,'-')+'.json';
    const boundary='shop-'+random();
    const metadata=JSON.stringify({name,parents:['appDataFolder'],appProperties:{app:'masscom-shop'}});
    const body='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+metadata+'\r\n--'+boundary+
      '\r\nContent-Type: application/json\r\n\r\n'+JSON.stringify(backup)+'\r\n--'+boundary+'--\r\n';
    const response=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',{method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'multipart/related; boundary='+boundary},body});
    if (!response.ok) return json({error:'Google Drive पर बैकअप सेव नहीं हुआ।'},502);
    return json({saved:true,name});
  }
  if (method==='POST' && action==='drive-restore') {
    const failure=await verify(data.password);
    if (failure) return failure;
    const token=await driveAccess(env,db,url);
    const files=await driveList(token);
    if (!files.some(file=>file.id===data.id)) return json({error:'बैकअप फ़ाइल नहीं मिली।'},404);
    const response=await fetch(drive+'/'+encodeURIComponent(data.id)+'?alt=media',{headers:{Authorization:'Bearer '+token}});
    if (!response.ok) return json({error:'Google Drive की बैकअप फ़ाइल नहीं खुली।'},502);
    return restoreShop(db,await response.json());
  }
  return json({error:'बैकअप विकल्प नहीं मिला।'},404);
}

export async function nightlyBackup(env) {
  const db=env.SHOP_DB,url=new URL("https://rent.masscom.co.in");
  return runNightly(env,db,async()=>{
    const rentEnv=driveEnv(env,url);
    if(!configured(rentEnv))throw Error("Rent Google Drive is not configured");
    const token=await driveAccess(rentEnv,db,url);
    return nightlyDriveUpload({token,backup:await exportShop(db),name:"Masscom-Rent-Auto-Backup.json",parent:"appDataFolder",space:"appDataFolder",properties:{app:"masscom-shop"}});
  });
}
