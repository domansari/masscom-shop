const tables=['markets','tenants','shops','leases','payments','archived_markets','archived_shops','archived_tenants','archived_shop_codes','deposit_returns','bazaar_register','bazaar_daily_entries','rent_receipt_artwork'];
const artworkTable='rent_receipt_artwork';
const artworkSql='CREATE TABLE IF NOT EXISTS rent_receipt_artwork (id INTEGER PRIMARY KEY CHECK(id=1), image TEXT NOT NULL)';
export async function ensureReceiptArtwork(db) {
  await db.prepare(artworkSql).run();
}
const format='masscom-shop-backup-v1';
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const encoder=new TextEncoder();

export async function ensureBackupTables(db) {
  await db.batch([
    db.prepare(artworkSql),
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

async function exportShop(db,withRevision=false) {
  const statements=tables.map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid'));
  if (withRevision) statements.push(db.prepare('SELECT revision FROM shop_sync_revision WHERE id=1'));
  const rows=await db.batch(statements);
  const backup={format,createdAt:new Date().toISOString(),tables:Object.fromEntries(tables.map((table,i)=>[table,rows[i].results]))};
  return withRevision?{backup,revision:rows.at(-1).results[0].revision}:backup;
}

async function restoreShop(db,backup,expectedRevision) {
  if (backup?.format!==format || !backup.tables || tables.some(table=>!Array.isArray(backup.tables[table]) &&
    (table!==artworkTable || backup.tables[table]!==undefined))) {
    return json({error:'पूरे Shop ऐप की सही JSON बैकअप फ़ाइल चुनें।'},400);
  }
  const schema=await db.batch(tables.map(table=>db.prepare('PRAGMA table_info('+table+')')));
  const inserts=[];
  for (const [i,table] of tables.entries()) {
    const fields=schema[i].results.map(row=>row.name);
    const expected=new Set(fields);
    const rows=backup.tables[table];
    if (rows===undefined) continue;
    if (!fields.length || rows.some(row=>!row || typeof row!=='object' || Array.isArray(row) ||
      Object.keys(row).length!==fields.length || Object.entries(row).some(([key,value])=>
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
  const writes=tables.filter(table=>backup.tables[table]!==undefined).reverse().map(table=>db.prepare('DELETE FROM '+table)).concat(inserts);
  if (expectedRevision===undefined) {
    await db.batch(writes);
    return json({restored:true});
  }
  try {
    const result=await db.batch([
      db.prepare(`INSERT INTO shop_sync_guard(ok) SELECT CASE WHEN revision=? THEN 1 ELSE 0 END
        FROM shop_sync_revision WHERE id=1`).bind(expectedRevision),
      db.prepare('DELETE FROM shop_sync_guard'),
      ...writes,
      db.prepare('SELECT revision FROM shop_sync_revision WHERE id=1')
    ]);
    return json({restored:true,revision:result.at(-1).results[0].revision});
  } catch(error) {
    const current=await db.prepare('SELECT revision FROM shop_sync_revision WHERE id=1').first();
    if (current?.revision!==expectedRevision) return json({error:'सिंक के बीच रिकॉर्ड बदल गए। फिर सिंक करें।'},409);
    throw error;
  }
}

const scope='https://www.googleapis.com/auth/drive.appdata';
const drive='https://www.googleapis.com/drive/v3/files';
const site='https://shop.masscom.co.in';

async function ensureSyncRevision(db) {
  const current=await db.prepare("SELECT COUNT(*) AS total FROM sqlite_schema WHERE type='trigger' AND name GLOB 'shop_sync_*'").first();
  if (current.total===tables.length*3) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS shop_sync_revision (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL)'),
    db.prepare('INSERT INTO shop_sync_revision VALUES (1,0) ON CONFLICT(id) DO UPDATE SET revision=revision+1'),
    db.prepare('CREATE TABLE IF NOT EXISTS shop_sync_guard (ok INTEGER NOT NULL CHECK(ok=1))'),
    ...tables.flatMap(table=>['INSERT','UPDATE','DELETE'].map(action=>db.prepare(
      'CREATE TRIGGER IF NOT EXISTS shop_sync_'+table+'_'+action.toLowerCase()+' AFTER '+action+' ON '+table+
      ' BEGIN UPDATE shop_sync_revision SET revision=revision+1 WHERE id=1; END')))
  ]);
}

function snapshotContent(backup) {
  return JSON.stringify(tables.map(table=>(backup.tables[table]??[]).map(row=>
    JSON.stringify(Object.keys(row).sort().map(key=>[key,row[key]]))).sort()));
}

let localSyncRunning=false;

async function runLocalSync(db,data,mergeBazaar) {
  if (localSyncRunning) return json({error:'सिंक पहले से चल रही है।'},409);
  localSyncRunning=true;
  let session='';
  let stage='ऑनलाइन लॉगिन';
  async function cloud(path,payload) {
    const response=await fetch(site+'/api/'+path,{method:payload===undefined?'GET':'POST',
      redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{...(session?{Cookie:session}:{}),...(payload===undefined?{}:{Origin:site,'Content-Type':'application/json'})},
      body:payload===undefined?undefined:JSON.stringify(payload)});
    const result=await response.json();
    if (!response.ok) return {error:result.error||'ऑनलाइन सिंक नहीं हो सकी।',status:response.status};
    if (path==='login') session=response.headers.get('Set-Cookie')?.match(/^(shop_session=[a-f0-9-]{36})(?:;|$)/)?.[1]||'';
    return result;
  }
  try {
    if (typeof data.onlinePassword!=='string' || data.onlinePassword.length<8 || data.onlinePassword.length>20) {
      return json({error:'सही ऑनलाइन एडमिन पासवर्ड भरें।'},400);
    }
    const login=await cloud('login',{password:data.onlinePassword});
    if (!session) return json({error:login.error||'ऑनलाइन लॉगिन नहीं हुआ।',status:login.status||401},login.status||401);
    stage='ऑनलाइन रिकॉर्ड पढ़ना';
    const remote=await cloud(data.bazaarOnly===true?'bazaar-register?backup=1':'shop-backup?action=sync-export');
    if (remote.error) return json({error:stage+': '+remote.error},remote.status);
    if (data.bazaarOnly===true) {
      stage='PC में बाज़ार रिकॉर्ड जोड़ना';
      return await mergeBazaar(remote);
    }
    stage='PC रिकॉर्ड की जाँच';
    await ensureSyncRevision(db);
    await db.prepare('CREATE TABLE IF NOT EXISTS shop_sync_base (id INTEGER PRIMARY KEY CHECK(id=1), local_revision INTEGER NOT NULL, cloud_revision INTEGER NOT NULL)').run();
    const base=await db.prepare('SELECT local_revision,cloud_revision FROM shop_sync_base WHERE id=1').first();
    const local=await exportShop(db,true);
    let localRevision=local.revision, cloudRevision=remote.revision;
    let result='up-to-date';
    if (snapshotContent(local.backup)!==snapshotContent(remote.backup)) {
      if (!base && data.initialPull!==true) return json({
        error:'पहली बार दोनों रिकॉर्ड अलग हैं। ऑनलाइन रिकॉर्ड इस PC पर लाने के लिए पहली सिंक का विकल्प चुनें।'
      },409);
      const localChanged=base && local.revision!==base.local_revision;
      const remoteChanged=base && remote.revision!==base.cloud_revision;
      if (localChanged && remoteChanged) return json({
        error:'ऑनलाइन और PC दोनों में बदलाव हैं। सिंक रुकी है। दोनों तरफ के रिकॉर्ड सुरक्षित हैं।'
      },409);
      if (localChanged) {
        stage='PC रिकॉर्ड ऑनलाइन भेजना';
        const pushed=await cloud('shop-backup?action=sync-restore',{
          password:data.onlinePassword,backup:local.backup,expectedRevision:remote.revision
        });
        if (pushed.error) return json({error:pushed.error},pushed.status);
        cloudRevision=pushed.revision;
        result='pushed';
      } else if (!base || remoteChanged) {
        stage='ऑनलाइन रिकॉर्ड PC में सेव करना';
        const pulled=await restoreShop(db,remote.backup,local.revision);
        if (!pulled.ok) return pulled;
        localRevision=(await pulled.json()).revision;
        result='pulled';
      } else {
        return json({error:'दोनों रिकॉर्ड अलग हैं। दोनों बैकअप की जाँच करें।'},409);
      }
    }
    await db.prepare('INSERT INTO shop_sync_base VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET local_revision=excluded.local_revision,cloud_revision=excluded.cloud_revision')
      .bind(localRevision,cloudRevision).run();
    return json({synced:true,result});
  } catch (failure) {
    const code=failure.cause?.code||failure.code;
    console.error('Shop sync failed',stage,code||failure.name);
    const details=typeof code==='string'&&/^[A-Z_0-9]+$/.test(code)?' ('+code+')':'';
    return json({error:stage+' पूरा नहीं हुआ'+details+'। इंटरनेट और दोनों ऐप की स्थिति जाँचें।'},502);
  } finally {
    if (session) {try {await cloud('logout',{});} catch {}}
    localSyncRunning=false;
  }
}

const redirectUri=site+'/api/shop-drive-callback';
const cookie='__Host-shop-drive-state';
const stateCookie=(value,maxAge)=>cookie+'='+value+'; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age='+maxAge;
const configured=env=>env.SHOP_DRIVE_CLIENT_ID && env.SHOP_DRIVE_CLIENT_SECRET && env.SHOP_DRIVE_TOKEN_KEY?.length>=32;
const b64=bytes=>btoa(String.fromCharCode(...bytes));
const un64=value=>Uint8Array.from(atob(value),character=>character.charCodeAt(0));
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
const driveKey=async env=>crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',
  encoder.encode('shop-drive:'+env.SHOP_DRIVE_TOKEN_KEY)),'AES-GCM',false,['encrypt','decrypt']);

async function ensureDriveTables(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS shop_drive_state (state TEXT PRIMARY KEY, verifier TEXT NOT NULL, expires INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS shop_drive_link (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL)')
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
async function driveAccess(env,db) {
  const row=await db.prepare('SELECT token FROM shop_drive_link WHERE id=1').first();
  if (!row) throw new Error('पहले Google Drive कनेक्ट करें।');
  const [iv,ciphertext]=row.token.split('.');
  const token=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(iv)},await driveKey(env),un64(ciphertext)));
  return (await googleToken(env,{grant_type:'refresh_token',refresh_token:token})).access_token;
}
export async function shopDriveCallback(env,request,url) {
  if (!configured(env) || request.method!=='GET' || url.origin!==site) return json({error:'Google Drive उपलब्ध नहीं है।'},503);
  const back=status=>new Response(null,{status:303,headers:{'Location':'/?shopDrive='+status+'#shop-backup',
    'Set-Cookie':stateCookie('',0),'Cache-Control':'no-store'}});
  const state=url.searchParams.get('state');
  const browserState=request.headers.get('Cookie')?.match(/(?:^|; )__Host-shop-drive-state=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!state || browserState!==state) return back('error');
  try {
    const db=env.SHOP_DB;
    await ensureDriveTables(db);
    const row=await db.prepare('DELETE FROM shop_drive_state WHERE state=? AND expires>? RETURNING verifier').bind(state,Date.now()).first();
    const code=url.searchParams.get('code');
    if (!row || !code) return back('error');
    const data=await googleToken(env,{grant_type:'authorization_code',code,redirect_uri:redirectUri,code_verifier:row.verifier});
    if (!data.refresh_token || !data.scope?.split(' ').includes(scope)) return back('error');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await driveKey(env),encoder.encode(data.refresh_token)));
    await db.prepare('INSERT INTO shop_drive_link VALUES(1,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token')
      .bind(b64(iv)+'.'+b64(bytes)).run();
    return back('connected');
  } catch {return back('error');}
}

async function driveList(token) {
  const params=new URLSearchParams({spaces:'appDataFolder',q:"trashed=false and appProperties has { key='app' and value='masscom-shop' }",
    fields:'files(id,name,createdTime,size),nextPageToken',orderBy:'createdTime desc',pageSize:'50'});
  const response=await fetch(drive+'?'+params,{headers:{Authorization:'Bearer '+token}});
  if (!response.ok) throw new Error('Google Drive के बैकअप नहीं खुल सके।');
  return (await response.json()).files;
}

export async function shopBackupRoute({db,env,request,url,data,verify,mergeBazaar}) {
  const action=url.searchParams.get('action');
  const method=request.method;
  if (method==='GET' && action==='drive-status') {
    if (!configured(env) || url.origin!==site) return json({configured:false,connected:false});
    await ensureDriveTables(db);
    return json({configured:true,connected:Boolean(await db.prepare('SELECT id FROM shop_drive_link WHERE id=1').first())});
  }
  if (method==='GET' && action==='export') return json(await exportShop(db));
  if (method==='GET' && action==='sync-export') {
    await ensureSyncRevision(db);
    return json(await exportShop(db,true));
  }
  if (method==='POST' && action==='sync-restore') {
    const failure=await verify(data.password);
    if (failure) return failure;
    if (!Number.isSafeInteger(data.expectedRevision) || data.expectedRevision<0) {
      return json({error:'सिंक का संस्करण अमान्य है।'},400);
    }
    await ensureSyncRevision(db);
    return restoreShop(db,data.backup,data.expectedRevision);
  }
  if (method==='POST' && action==='sync') {
    if (!env.SHOP_LOCAL_MODE) return json({error:'सिंक Windows ऑफलाइन ऐप से शुरू करें।'},400);
    const failure=await verify(data.password);
    return failure||await runLocalSync(db,data,mergeBazaar);
  }
  if (method==='POST' && action==='restore') {
    const failure=await verify(data.password);
    return failure||await restoreShop(db,data.backup);
  }
  if (!configured(env) || url.origin!==site) return json({error:'Google Drive सेटअप अभी बाकी है।'},503);
  await ensureDriveTables(db);
  if (method==='POST' && action==='connect') {
    const failure=await verify(data.password);
    if (failure) return failure;
    const state=random(),verifier=random();
    const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(verifier))))
      .replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_');
    await db.batch([
      db.prepare('DELETE FROM shop_drive_state WHERE expires<=?').bind(Date.now()),
      db.prepare('INSERT INTO shop_drive_state VALUES(?,?,?)').bind(state,verifier,Date.now()+600000)
    ]);
    const params=new URLSearchParams({client_id:env.SHOP_DRIVE_CLIENT_ID,redirect_uri:redirectUri,response_type:'code',
      scope,access_type:'offline',prompt:'consent',state,code_challenge:challenge,code_challenge_method:'S256'});
    return Response.json({authorize:'https://accounts.google.com/o/oauth2/v2/auth?'+params},
      {headers:{'Cache-Control':'no-store','Set-Cookie':stateCookie(state,600)}});
  }
  if (method==='GET' && action==='drive-list') return json({files:await driveList(await driveAccess(env,db))});
  if (method==='POST' && action==='drive-save') {
    const token=await driveAccess(env,db);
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
    const token=await driveAccess(env,db);
    const files=await driveList(token);
    if (!files.some(file=>file.id===data.id)) return json({error:'बैकअप फ़ाइल नहीं मिली।'},404);
    const response=await fetch(drive+'/'+encodeURIComponent(data.id)+'?alt=media',{headers:{Authorization:'Bearer '+token}});
    if (!response.ok) return json({error:'Google Drive की बैकअप फ़ाइल नहीं खुली।'},502);
    return restoreShop(db,await response.json());
  }
  return json({error:'बैकअप विकल्प नहीं मिला।'},404);
}
