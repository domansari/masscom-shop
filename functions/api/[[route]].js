import {expenditurePeriod,bazaarExpenditurePeriod} from '../../lib/expenditure-period.js';
import {ensureExpenditures,expenditureRoute} from '../../lib/expenditures.js';
import {onlineMethodLabels,isAdditionalPayuMethod} from '../../lib/payu-methods.js';
import {recovery} from '../../lib/recovery.js';
import {sandboxWebhook} from '../../lib/cashfree-sandbox.js';
import {payuRoute,payuCheckout,payuWebhook} from '../../lib/payu-rent.js';
import {ensureBackupTables,ensureReceiptArtwork,ensureReceiptEditColumns,ensureDepositReceiptColumns,depositCancellationSql,shopBackupRoute,shopDriveCallback} from '../../lib/shop-backup.js';
const sessionCookie = 'shop_session';
const day = () => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Kolkata'}).format(new Date());
const monthValid = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

// Require each billable month and the opening balance to be paid independently.
const leasePaidThrough = lastMonth => `
  AND opening <= COALESCE((SELECT SUM(amount) FROM payments
    WHERE lease_id=leases.id AND month='opening'),0)
  AND (rent=0 OR (
    SELECT COUNT(*) FROM (
      SELECT month FROM payments WHERE lease_id=leases.id
        AND month BETWEEN leases.start_month AND ${lastMonth}
      GROUP BY month HAVING SUM(amount)>=leases.rent
    )
  ) = (CAST(substr(${lastMonth},1,4) AS INTEGER)-CAST(substr(start_month,1,4) AS INTEGER))*12
    + CAST(substr(${lastMonth},6,2) AS INTEGER)-CAST(substr(start_month,6,2) AS INTEGER)+1)`;
const dateValid = value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;

function send(body, status = 200, cookie) {
  const headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};
  if (cookie !== undefined) headers['Set-Cookie'] = sessionCookie + '=' + cookie +
    '; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + (cookie ? 28800 : 0);
  return Response.json(body, {status, headers});
}
async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}
const hex = bytes => Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
function randomHex(size) {
  const bytes=new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return hex(bytes);
}
async function passwordHash(password,saltHex) {
  const salt=Uint8Array.from(saltHex.match(/.{2}/g)||[],part=>parseInt(part,16));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:100000,hash:'SHA-256'},key,256);
  return hex(new Uint8Array(bits));
}
function constantTimeTextEqual(a,b) {
  if (typeof a!=='string' || typeof b!=='string') return false;
  let difference=a.length^b.length;
  for (let i=0;i<Math.max(a.length,b.length);i++) difference|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);
  return difference===0;
}
async function ensureAuthTables(db,initialPassword) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS login_attempts (client TEXT PRIMARY KEY, expires INTEGER NOT NULL, attempts INTEGER NOT NULL)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS admin_credentials (
      id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, password_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS admin_password_resets (
      token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, used_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS password_reset_requests (
      client TEXT PRIMARY KEY, window_started INTEGER NOT NULL, attempts INTEGER NOT NULL
    )`)
  ]);
  if (await db.prepare('SELECT id FROM admin_credentials WHERE id=1').first()) return;
  if (typeof initialPassword!=='string' || initialPassword.length<8 || initialPassword.length>20) {
    throw new Error('Cloudflare का ADMIN_PASSWORD secret सेट करें।');
  }
  const salt=randomHex(16);
  const hash=await passwordHash(initialPassword,salt);
  await db.prepare('INSERT OR IGNORE INTO admin_credentials (id,salt,password_hash) VALUES (1,?,?)').bind(salt,hash).run();
}
function text(value, max = 120) {
  return typeof value === 'string' ? value.trim().slice(0,max) : '';
}
const validAmount = amount => Number.isSafeInteger(amount) && amount > 0 && amount <= 10000000000;
const validDepositPayment = (paidOn, method, reference) =>
  dateValid(paidOn) && paidOn<=day() &&
  ['Cash','UPI','Bank Transfer','Cheque'].includes(method) && (method==='Cash' || Boolean(reference));


const bazaarSeed = [
  [1,"A","जमुना"],
  [2,"A","मुन्ना"],
  [3,"A","नईम"],
  [4,"A","भोला"],
  [5,"A","आज़म"],
  [6,"A","गोला"],
  [7,"A","जयराम"],
  [8,"A","कलिका"],
  [9,"A","ब्रिजेश"],
  [10,"A","झिंगुरी सोनू"],
  [11,"A","इमरान"],
  [12,"A","जितेंदर  पाल जी"],
  [13,"A","मोहिउद्दीन गोलू"],
  [14,"A","मोनू"],
  [15,"A","दारा"],
  [16,"A","अक्षय"],
  [17,"A","साहिल"],
  [18,"A","गुड्डू"],
  [19,"A","मोती"],
  [20,"A","पर्दुमन मंगल"],
  [21,"A","राजा रफ़ीक"],
  [22,"A","इसराइल राजा"],
  [23,"A","छागुर"],
  [24,"B","मोहड़ा"],
  [25,"C","शेरा"],
  [26,"C","आजाद"],
  [27,"C","गफ्फार"],
  [28,"C","बाबर"],
  [29,"C","कल्लू"],
  [30,"C","नगीना"],
  [31,"C","अज़ीज़"],
  [32,"C","सुभाष"],
  [33,"C","जमालु"],
  [34,"C","अकबर"],
  [35,"C","लाला"],
  [36,"D","मछली"],
  [37,"expense","खर्च"]
];
async function bazaarCollectionTotals(db, from, to, selectedDay=day(), monthlyChart=false) {
  const monthStart=selectedDay.slice(0,7)+'-01';
  const nextMonth=new Date(Date.parse(monthStart)+32*86400000).toISOString().slice(0,7)+'-01';
  const firstEnd=monthStart.slice(0,8)+'10';
  const chartFrom=monthlyChart?monthStart:from;
  const chartTo=monthlyChart?new Date(Date.parse(nextMonth)-86400000).toISOString().slice(0,10):to;
  const yearStart=selectedDay.slice(0,4)+'-01-01';
  const yearEnd=selectedDay.slice(0,4)+'-12-31';
  const active=`FROM bazaar_daily_entries AS entries
    JOIN bazaar_register AS row ON row.id=entries.row_id
    WHERE row.section NOT LIKE 'deleted:%'`;
  const [totals,daily]=await db.batch([
    db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN entry_date=?9 THEN paise END),0) AS today,
      COALESCE(SUM(CASE WHEN entry_date=?1 THEN paise END),0) AS selectedDate,
      COALESCE(SUM(CASE WHEN entry_date>=?2 AND entry_date<?3 THEN paise END),0) AS month,
      COALESCE(SUM(CASE WHEN entry_date BETWEEN ?4 AND ?5 THEN paise END),0) AS period,
      COALESCE(SUM(CASE WHEN entry_date BETWEEN ?2 AND ?6 THEN paise END),0) AS firstPeriod,
      COALESCE(SUM(CASE WHEN entry_date BETWEEN ?7 AND ?8 THEN paise END),0) AS year
      ${active} AND (entry_date BETWEEN ?7 AND ?8 OR entry_date BETWEEN ?4 AND ?5 OR entry_date=?9)`)
      .bind(selectedDay,monthStart,nextMonth,from,to,firstEnd,yearStart,yearEnd,day()),
    db.prepare(`SELECT entry_date AS date,SUM(paise) AS amount ${active}
      AND entry_date BETWEEN ? AND ? GROUP BY entry_date ORDER BY entry_date`).bind(chartFrom,chartTo)
  ]);
  return {...totals.results[0],daily:daily.results};
}
async function bazaarRegister(db, method, data, query, request) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS bazaar_register (
      id INTEGER PRIMARY KEY, section TEXT NOT NULL, name TEXT NOT NULL,
      amounts TEXT NOT NULL, request_id TEXT UNIQUE, version INTEGER NOT NULL DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS bazaar_daily_entries (
      entry_date TEXT NOT NULL, row_id INTEGER NOT NULL REFERENCES bazaar_register(id),
      paise INTEGER NOT NULL, PRIMARY KEY(entry_date,row_id)
    )`)
  ]);
  if (!await db.prepare('SELECT id FROM bazaar_register LIMIT 1').first()) {
    await db.batch(bazaarSeed.map(([id,section,name])=>
      db.prepare("INSERT OR IGNORE INTO bazaar_register (id,section,name,amounts) VALUES (?,?,?,'[]')")
        .bind(id,section,name)));
  }
  const lastSeedId=bazaarSeed.at(-1)[0];
  const activeEntries=`SELECT entry_date,row_id,paise FROM bazaar_daily_entries AS entries
    JOIN bazaar_register AS row ON row.id=entries.row_id WHERE row.section NOT LIKE 'deleted:%'`;
  const normalizeBazaarRows=db.prepare(`UPDATE bazaar_register SET section=CASE WHEN id=36 THEN 'D' ELSE section END,
    name=CASE WHEN id=24 THEN 'मोहड़ा' ELSE name END, version=version+1
    WHERE (id=36 AND section='C') OR (id=24 AND section='B' AND name IN ('मोहड़ा','मोड़ा'))`);
  if (method==='GET' && query.get('backup')==='1') {
    const [,rows,entries]=await db.batch([
      normalizeBazaarRows,
      db.prepare("SELECT id,section,name FROM bazaar_register WHERE section NOT LIKE 'deleted:%' ORDER BY id"),
      db.prepare(activeEntries+' ORDER BY entry_date,row_id')
    ]);
    return send({format:'masscom-bazaar-v1',rows:rows.results,entries:entries.results});
  }
  if (method==='GET') {
    if (query.get('period_summary')==='1') {
      const period=expenditurePeriod(query.get('year'),query.get('month'),day());
      if (!period) return send({error:'साल और महीना सही चुनें।'},400);
      return send(await bazaarExpenditurePeriod(db,period));
    }
    const from=query.get('from');
    const to=query.get('to');
    if (!dateValid(from) || !dateValid(to) || from>to || Date.parse(to)-Date.parse(from)>30*86400000) {
      return send({error:'अधिकतम 31 दिनों की वैध तारीख़ें चुनें।'},400);
    }
    if (query.get('summary')==='1') {
      const selected=query.get('day')??day();
      if (!dateValid(selected)) return send({error:'वैध तारीख़ चुनें।'},400);
      const totals=await bazaarCollectionTotals(db,from,to,selected,query.get('chart')==='month');
      if (query.get('lifetime')==='1') {
        const lifetime=await db.prepare(`SELECT COALESCE(SUM(entries.paise),0) AS amount,
          COALESCE(SUM(CASE WHEN entries.entry_date>=? AND row.section<>'expense' THEN entries.paise ELSE 0 END),0) AS collectedMonth,
          COALESCE(SUM(CASE WHEN entries.entry_date>=? AND row.section='expense' THEN -entries.paise ELSE 0 END),0) AS expenseMonth
          FROM bazaar_daily_entries AS entries JOIN bazaar_register AS row ON row.id=entries.row_id
          WHERE row.section NOT LIKE 'deleted:%' AND entries.entry_date<=?`).bind(day().slice(0,7)+'-01',day().slice(0,7)+'-01',day()).first();
        return send({...totals,lifetime:lifetime.amount,collectedMonth:lifetime.collectedMonth,expenseMonth:lifetime.expenseMonth});
      }
      return send(totals);
    }
    const [,rows,entries]=await db.batch([
      normalizeBazaarRows,
      db.prepare("SELECT id,section,name,version,(id>? OR section='A') AS removable FROM bazaar_register WHERE section NOT LIKE 'deleted:%' ORDER BY id").bind(lastSeedId),
      db.prepare(activeEntries+' AND entry_date BETWEEN ? AND ?').bind(from,to)
    ]);
    return send({rows:rows.results,entries:entries.results,summary:await bazaarCollectionTotals(db,from,to)});
  }
  if (method!=='POST') return send({error:'अनुरोध अमान्य है।'},405);
  if (data.action==='import') {
    await normalizeBazaarRows.run();
    return importBazaarBackup(db,data.backup,request,data.password);
  }
  if (data.action==='delete-row' || (data.action==='row' && data.id==null)) {
    const failure=await verifyPassword(db,request,data.password);
    if (failure) return failure;
  }
  if (data.action==='delete-row') {
    if (!Number.isSafeInteger(data.id) || data.id<1 || !Number.isSafeInteger(data.version)) {
      return send({error:'पंक्ति का विवरण जाँचें।'},400);
    }
    const result=await db.prepare(`UPDATE bazaar_register SET section='deleted:'||section,version=version+1
      WHERE id=? AND version=? AND (id>? OR section='A') AND section NOT LIKE 'deleted:%'`)
      .bind(data.id,data.version,lastSeedId).run();
    if (!result.meta.changes) return send({error:'पंक्ति बदल चुकी है। पेज रीफ़्रेश करें।'},409);
    return send({ok:true});
  }
  const row=Number.isSafeInteger(data.id)
    ? await db.prepare("SELECT section FROM bazaar_register WHERE id=? AND section NOT LIKE 'deleted:%'").bind(data.id).first()
    : null;
  if (data.id!=null && !row) return send({error:'पंक्ति नहीं मिली।'},404);
  if (data.action==='cell') {
    const {date,paise}=data;
    if (!row || !dateValid(date) || (paise!==null &&
        (!Number.isSafeInteger(paise) || Math.abs(paise)>100000000000 || (row.section==='expense'?paise>0:paise<0)))) {
      return send({error:'तारीख़ और राशि जाँचें। खर्च ऋणात्मक रखें।'},400);
    }
    if (paise===null) {
      await db.prepare("DELETE FROM bazaar_daily_entries WHERE entry_date=? AND row_id=? AND EXISTS (SELECT 1 FROM bazaar_register WHERE id=row_id AND section NOT LIKE 'deleted:%')").bind(date,data.id).run();
    } else {
      await db.prepare(`INSERT INTO bazaar_daily_entries (entry_date,row_id,paise)
        SELECT ?,id,? FROM bazaar_register WHERE id=? AND section NOT LIKE 'deleted:%'
        ON CONFLICT(entry_date,row_id) DO UPDATE SET paise=excluded.paise`).bind(date,paise,data.id).run();
    }
    return send({ok:true});
  }
  const name=text(data.name,100);
  if (data.action!=='row' || !name) return send({error:'पंक्ति का विवरण जाँचें।'},400);
  if (row) {
    const result=await db.prepare('UPDATE bazaar_register SET name=?,version=version+1 WHERE id=? AND version=?')
      .bind(name,data.id,data.version ?? -1).run();
    if (!result.meta.changes) return send({error:'पंक्ति बदल चुकी है। पेज रीफ़्रेश करें।'},409);
  } else {
    if (!['A','C','expense'].includes(data.section) || typeof data.requestId!=='string' ||
        !/^[0-9a-f-]{36}$/.test(data.requestId)) return send({error:'पंक्ति का विवरण जाँचें।'},400);
    await db.prepare(`INSERT INTO bazaar_register (section,name,amounts,request_id)
      VALUES (?,?,'[]',?) ON CONFLICT(request_id) DO NOTHING`).bind(data.section,name,data.requestId).run();
  }
  return send({ok:true});
}

async function importBazaarBackup(db,backup,request,password) {
  const invalid=()=>send({error:'बाज़ार बैकअप का फ़ॉर्मेट, तारीख़ें और राशियाँ जाँचें।'},400);
  if (backup?.format!=='masscom-bazaar-v1' || !Array.isArray(backup.rows) || !Array.isArray(backup.entries)) return invalid();

  const rows=new Map();
  for (const row of backup.rows) {
    if (!row || !Number.isSafeInteger(row.id) || row.id<1 || rows.has(row.id) ||
        !['A','B','C','D','expense'].includes(row.section) || (row.section==='D')!==(row.id===36) ||
        typeof row.name!=='string' || !row.name.trim() || row.name.length>100) return invalid();
    const name=row.id===24 && row.section==='B' && ['मोहड़ा','मोड़ा'].includes(row.name)?'मोहड़ा':row.name;
    rows.set(row.id,{...row,name});
  }

  const keys=new Set();
  for (const entry of backup.entries) {
    if (!entry) return invalid();
    const row=rows.get(entry.row_id);
    const key=entry.row_id+':'+entry.entry_date;
    if (!row || typeof entry.entry_date!=='string' || !dateValid(entry.entry_date) ||
        !Number.isSafeInteger(entry.paise) || Math.abs(entry.paise)>100000000000 ||
        (row.section==='expense'?entry.paise>0:entry.paise<0) || keys.has(key)) return invalid();
    keys.add(key);
  }

  const {results}=await db.prepare('SELECT id,section,name FROM bazaar_register').all();
  if (results.some(current=>{
    const incoming=rows.get(current.id);
    return incoming && (incoming.name!==current.name ||
      (incoming.section!==current.section && 'deleted:'+incoming.section!==current.section));
  })) return send({error:'फ़ाइल में किसी मौजूदा पंक्ति का नाम या भाग अलग है। पंक्ति मिलाकर फिर कोशिश करें।'},409);

  const activeIds=new Set(results.filter(row=>!row.section.startsWith('deleted:')).map(row=>row.id));
  const needsPassword=[...rows.keys()].some(id=>!activeIds.has(id));
  if (needsPassword) {
    const failure=await verifyPassword(db,request,password);
    if (failure) return failure;
  }

  const rowJson=JSON.stringify([...rows.values()]);
  const entryJson=JSON.stringify(backup.entries.map(entry=>{
    const row=rows.get(entry.row_id);
    return {...entry,section:row.section,name:row.name};
  }));
  const statements=[];
  if (needsPassword) statements.push(db.prepare(`INSERT INTO bazaar_register(id,section,name,amounts)
      SELECT item.value->>'id',item.value->>'section',item.value->>'name','[]'
      FROM json_each(?) AS item WHERE 1
      ON CONFLICT(id) DO UPDATE SET section=excluded.section,version=bazaar_register.version+1
      WHERE bazaar_register.section='deleted:'||excluded.section AND bazaar_register.name=excluded.name`).bind(rowJson));
  statements.push(db.prepare(`INSERT INTO bazaar_daily_entries(entry_date,row_id,paise)
      SELECT entry.value->>'entry_date',row.id,entry.value->>'paise'
      FROM json_each(?) AS entry
      JOIN bazaar_register AS row ON row.id=entry.value->>'row_id'
        AND row.section=entry.value->>'section' AND row.name=entry.value->>'name'
      WHERE 1 ON CONFLICT(entry_date,row_id) DO NOTHING`).bind(entryJson));
  const inserted=(await db.batch(statements)).at(-1);
  return send({inserted:inserted.meta.changes,skipped:backup.entries.length-inserted.meta.changes});
}

async function verifyPassword(db,request,password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 20) {
    return send({error:'8 से 20 अक्षरों का पासवर्ड डालें।'},400);
  }
  await db.prepare('CREATE TABLE IF NOT EXISTS login_attempts (client TEXT PRIMARY KEY, expires INTEGER NOT NULL, attempts INTEGER NOT NULL)').run();
  const client = request.headers.get('CF-Connecting-IP') || 'unknown';
  const time = Date.now();
  const attempt = await db.prepare(`INSERT INTO login_attempts VALUES (?, ?, 1)
    ON CONFLICT(client) DO UPDATE SET
    attempts=CASE WHEN expires<=? THEN 1 ELSE attempts+1 END,
    expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END
    WHERE expires<=? OR attempts<10
    RETURNING attempts`).bind(client,time+900000,time,time,time).first();
  if (!attempt) return send({error:'बहुत ज़्यादा कोशिशें हुई हैं। 15 मिनट बाद फिर कोशिश करें।'},429);
  const credential=await db.prepare('SELECT salt,password_hash FROM admin_credentials WHERE id=1').first();
  const candidate=credential ? await passwordHash(password,credential.salt) : '';
  if (!credential || !constantTimeTextEqual(candidate,credential.password_hash)) {
    return send({error:'पासवर्ड गलत है।'},401);
  }
  await db.prepare('DELETE FROM login_attempts WHERE client=? OR expires<=?').bind(client,time).run();
  return null;
}


// D1 applies the table replacement and all index changes in one transaction.
async function ensureZeroRent(db) {
  const allowsZero = async () => {
    const table = await db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='leases'").first();
    return /CHECK\s*\(\s*rent\s*>=\s*0\s*\)/i.test(table?.sql || '');
  };
  if (await allowsZero()) return;
  await ensureReceiptEditColumns(db);
  try {
    await db.batch([
      `CREATE TABLE leases_zero_rent (
      id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL REFERENCES shops(id),
      tenant TEXT NOT NULL,
      phone TEXT NOT NULL,
      rent INTEGER NOT NULL CHECK(rent >= 0),
      start_month TEXT NOT NULL,
      end_month TEXT CHECK(end_month >= start_month),
      tenant_id TEXT REFERENCES tenants(id),
      opening INTEGER NOT NULL DEFAULT 0 CHECK(opening >= 0),
      deposit INTEGER NOT NULL DEFAULT 0 CHECK(deposit >= 0),
      deposit_returned_on TEXT,
      deposit_receipt_number TEXT,
      deposit_paid_on TEXT,
      deposit_method TEXT,
      deposit_reference TEXT,
      deposit_receipt_edited_at TEXT
    )`,
      `CREATE TABLE payments_zero_rent (
      id TEXT PRIMARY KEY,
      lease_id TEXT NOT NULL REFERENCES leases_zero_rent(id),
      month TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0),
      method TEXT NOT NULL CHECK(method IN ('Cash','UPI','Bank Transfer','Cheque','Credit Card','Debit Card','Net Banking','Wallet')),
      paid_on TEXT NOT NULL,
      transaction_id TEXT,
      receipt_group TEXT,
      receipt_number TEXT,
      edited_at TEXT,
      edit_revision TEXT
    )`,
      `INSERT INTO leases_zero_rent SELECT id,shop_id,tenant,phone,rent,start_month,end_month,tenant_id,opening,deposit,deposit_returned_on,deposit_receipt_number,deposit_paid_on,deposit_method,deposit_reference,deposit_receipt_edited_at FROM leases`,
      `INSERT INTO payments_zero_rent SELECT id,lease_id,month,amount,method,paid_on,transaction_id,receipt_group,receipt_number,edited_at,edit_revision FROM payments ORDER BY rowid`,
      `DROP TABLE payments`,
      `DROP TABLE leases`,
      `ALTER TABLE leases_zero_rent RENAME TO leases`,
      `ALTER TABLE payments_zero_rent RENAME TO payments`,
      `CREATE UNIQUE INDEX one_current_lease ON leases(shop_id) WHERE end_month IS NULL`,
      `CREATE INDEX leases_tenant ON leases(tenant_id)`,
      `CREATE INDEX payment_month ON payments(lease_id,month)`,
      `CREATE UNIQUE INDEX payments_receipt_number_unique ON payments(receipt_number COLLATE NOCASE) WHERE receipt_number IS NOT NULL`
    ].map(statement=>db.prepare(statement)));
  } catch (error) {
    if (!await allowsZero()) throw error;
  }
}

const tenantPhone = value => /^[0-9]{5}-?[0-9]{5}$/.test(value) ? value.replace('-','') : '';
const tenantNumber = value => /^(?:[0-9]{12}|[0-9]{4}-[0-9]{4}-[0-9]{4})$/.test(value) ? value.replaceAll('-','') : '';
const missingPhone = '0000000000';
const missingNumber = '000000000000';
const duplicateTenant = 'यह मोबाइल नंबर या किरायेदार आईडी पहले से दर्ज है।';

async function verifyMetaWebhookSignature(body, signature, appSecret) {
  if (typeof signature!=='string' || !/^sha256=[a-f0-9]{64}$/i.test(signature) ||
      typeof appSecret!=='string' || appSecret.length<20) return false;
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(appSecret),
    {name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body));
  return constantTimeTextEqual('sha256='+hex(new Uint8Array(mac)),signature.toLowerCase());
}
function webhookResponse(body,status=200) {
  return new Response(body,{status,headers:{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff'}});
}

async function ensureWhatsAppDelivery(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS whatsapp_delivery (
    message_id TEXT PRIMARY KEY, status TEXT NOT NULL, rank INTEGER NOT NULL, error_code TEXT
  )`).run();
}
export async function onRequest(context) {
  const {request,env}=context;
  const waitUntil=promise=>context.waitUntil(promise);
  const url = new URL(request.url);
  const route = url.pathname.slice(5);
  const method = request.method;
  const db = env.SHOP_DB;
  if (route==='payu-webhook') return payuWebhook(db,env,request,false,waitUntil);
  if (route==='payu-return') return payuWebhook(db,env,request,true,waitUntil);
  if (route==='payu-checkout') return payuCheckout(db,env,request);
  if (route==='cashfree-sandbox-webhook') return sandboxWebhook(db,env,request);
  if (route==='whatsapp-webhook') {
    if (method==='GET') {
      const mode=url.searchParams.get('hub.mode')||'';
      const token=url.searchParams.get('hub.verify_token')||'';
      const challenge=url.searchParams.get('hub.challenge')||'';
      const expected=env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
      if (mode==='subscribe' && challenge && typeof expected==='string' && expected.length>=20 &&
          constantTimeTextEqual(token,expected)) return webhookResponse(challenge);
      return webhookResponse('Forbidden',403);
    }
    if (method==='POST') {
      const appSecret=env.WHATSAPP_APP_SECRET;
      if (typeof appSecret!=='string' || appSecret.length<20) return webhookResponse('Webhook is not configured',503);
      const rawBody=await request.text();
      if (!await verifyMetaWebhookSignature(rawBody,request.headers.get('X-Hub-Signature-256'),appSecret)) {
        return webhookResponse('Unauthorized',401);
      }
      let event;
      try { event=JSON.parse(rawBody); } catch { return webhookResponse('Invalid JSON',400); }
      const updates=[];
      for (const entry of Array.isArray(event.entry)?event.entry:[]) {
        for (const change of Array.isArray(entry.changes)?entry.changes:[]) {
          const value=change?.value||{};
          for (const item of Array.isArray(value.statuses)?value.statuses:[]) {
            const status={message_id:text(item.id,240),status:text(item.status,40),
              timestamp:text(item.timestamp,40),
              errors:Array.isArray(item.errors)?item.errors.map(error=>({
                code:error.code||null,title:text(error.title,240),message:text(error.message,500),
                details:text(error.error_data?.details,500)
              })):[]};
            updates.push(status);
            console.log('WhatsApp delivery status',JSON.stringify(status));
          }
        }
      }
      const ranks={sent:1,failed:2,delivered:3,read:4};
      const known=updates.filter(item=>item.message_id && Object.hasOwn(ranks,item.status));
      if (known.length) {
        if (!db) return webhookResponse('Database unavailable',503);
        await ensureWhatsAppDelivery(db);
        for (let i=0;i<known.length;i+=50) {
          await db.batch(known.slice(i,i+50).map(item=>db.prepare(`
            INSERT INTO whatsapp_delivery(message_id,status,rank,error_code) VALUES(?,?,?,?)
            ON CONFLICT(message_id) DO UPDATE SET status=excluded.status,rank=excluded.rank,error_code=excluded.error_code
            WHERE excluded.rank>=whatsapp_delivery.rank`)
            .bind(item.message_id,item.status,ranks[item.status],item.errors[0]?.code?String(item.errors[0].code):null)));
        }
      }
      return webhookResponse('EVENT_RECEIVED');
    }
    return webhookResponse('Method not allowed',405);
  }
  if (!db) return send({error:'Cloudflare का D1 सेटअप अभी बाकी है।'},503);
  if (route==='shop-drive-callback') return shopDriveCallback(env,request,url);
  if (method !== 'GET' && (method !== 'POST' || request.headers.get('Origin') !== url.origin)) {
    return send({error:'यह अनुरोध स्वीकार नहीं किया गया।'},403);
  }
  try {
    await ensureAuthTables(db,env.ADMIN_PASSWORD);
    let data = {};
    if (method === 'POST') {
      try { data = await request.json(); } catch { return send({error:'अनुरोध अमान्य है।'},400); }
      if (!data || typeof data !== 'object') return send({error:'Invalid request.'},400);
    }
    if (method === 'POST' && route === 'forgot-password') {
      const now=Date.now();
      const client=request.headers.get('CF-Connecting-IP')||'unknown';
      const allowed=await db.prepare(`INSERT INTO password_reset_requests (client,window_started,attempts)
        VALUES (?,?,1) ON CONFLICT(client) DO UPDATE SET
        attempts=CASE WHEN window_started<=? THEN 1 ELSE attempts+1 END,
        window_started=CASE WHEN window_started<=? THEN excluded.window_started ELSE window_started END
        WHERE window_started<=? OR attempts<3 RETURNING attempts`)
        .bind(client,now,now-3600000,now-3600000,now-3600000).first();
      if (!allowed) return send({error:'कई बार अनुरोध हुआ है। एक घंटे बाद फिर कोशिश करें।'},429);
      const accountId=text(env.CF_ACCOUNT_ID,64);
      const apiToken=env.CF_EMAIL_API_TOKEN;
      const sender=text(env.ADMIN_EMAIL_FROM,160);
      if (!/^[a-f0-9]{32}$/i.test(accountId) || typeof apiToken!=='string' || apiToken.length<20 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) {
        return send({error:'पासवर्ड रीसेट ईमेल सेवा अभी सेटअप नहीं है।'},503);
      }
      const token=randomHex(32);
      const tokenHash=hex(await digest(token));
      let base;
      try { base=new URL(env.APP_BASE_URL||'https://shop.masscom.co.in'); }
      catch { return send({error:'पासवर्ड रीसेट लिंक सेटअप जाँचें।'},503); }
      if (base.protocol!=='https:') return send({error:'पासवर्ड रीसेट लिंक सेटअप जाँचें।'},503);
      const resetUrl=new URL('/#reset-password/'+token,base.origin).toString();
      await db.batch([
        db.prepare('DELETE FROM admin_password_resets'),
        db.prepare('INSERT INTO admin_password_resets (token_hash,expires,created_at) VALUES (?,?,?)').bind(tokenHash,now+1800000,now)
      ]);
      try {
        const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/email/sending/send',{
          method:'POST',headers:{'Authorization':'Bearer '+apiToken,'Content-Type':'application/json'},
          body:JSON.stringify({to:'info@masscom.co.in',from:sender,subject:'दुकान किराया प्रबंधन पासवर्ड रीसेट',
            text:'आपके पासवर्ड रीसेट का अनुरोध मिला है। नया पासवर्ड सेट करने के लिए यह लिंक 30 मिनट के भीतर खोलें: '+resetUrl+'\n\nयदि आपने अनुरोध नहीं किया, तो इस ईमेल को अनदेखा करें।',
            html:'<p>आपके पासवर्ड रीसेट का अनुरोध मिला है।</p><p><a href="'+resetUrl+'">नया पासवर्ड सेट करें</a></p><p>यह लिंक 30 मिनट बाद समाप्त हो जाएगा और एक ही बार इस्तेमाल किया जा सकता है। यदि आपने अनुरोध नहीं किया, तो इस ईमेल को अनदेखा करें।</p>'})
        });
        const result=await response.json().catch(()=>({}));
        if (!response.ok || result.success!==true) throw new Error('Email service rejected the reset request.');
      } catch (error) {
        await db.prepare('DELETE FROM admin_password_resets WHERE token_hash=?').bind(tokenHash).run();
        console.error('Password reset email failed',error.name);
        return send({error:'रीसेट ईमेल भेजा नहीं जा सका। ईमेल सेवा सेटअप जाँचकर फिर कोशिश करें।'},502);
      }
      return send({ok:true});
    }
    if (method === 'POST' && route === 'reset-password') {
      const token=typeof data.token==='string' && /^[a-f0-9]{64}$/.test(data.token) ? data.token : '';
      const password=data.password;
      if (typeof password!=='string' || password.length<8 || password.length>20) return send({error:'नया पासवर्ड 8 से 20 अक्षरों का रखें।'},400);
      if (!token) return send({error:'यह रीसेट लिंक अमान्य या समाप्त हो गया है। नया लिंक मँगाएँ।'},400);
      const tokenHash=hex(await digest(token));
      const now=Date.now();
      const valid=await db.prepare(`SELECT token_hash FROM admin_password_resets
        WHERE token_hash=? AND expires>? AND used_at IS NULL AND attempts<5`).bind(tokenHash,now).first();
      if (!valid) return send({error:'यह रीसेट लिंक अमान्य या समाप्त हो गया है। नया लिंक मँगाएँ।'},400);
      const salt=randomHex(16);
      const hash=await passwordHash(password,salt);
      const [updated]=await db.batch([
        db.prepare(`UPDATE admin_credentials SET salt=?,password_hash=?,updated_at=CURRENT_TIMESTAMP
          WHERE id=1 AND EXISTS (SELECT 1 FROM admin_password_resets WHERE token_hash=? AND expires>? AND used_at IS NULL AND attempts<5)`)
          .bind(salt,hash,tokenHash,now),
        db.prepare(`UPDATE admin_password_resets SET used_at=?,attempts=attempts+1
          WHERE token_hash=? AND expires>? AND used_at IS NULL AND attempts<5`).bind(now,tokenHash,now),
        db.prepare('DELETE FROM sessions'),
        db.prepare('DELETE FROM login_attempts')
      ]);
      if (!updated.meta.changes) return send({error:'यह रीसेट लिंक इस्तेमाल हो चुका है। नया लिंक मँगाएँ।'},400);
      return send({ok:true});
    }
    const openAdminSession = async () => {
      const id = crypto.randomUUID();
      const now = Date.now();
      await db.batch([
        db.prepare('DELETE FROM sessions WHERE expires <= ?').bind(now),
        db.prepare('INSERT INTO sessions VALUES (?, ?)').bind(id,now + 28800000)
      ]);
      return send({ok:true},200,id);
    }
    if (method === 'POST' && route === 'wa-recovery') {
      return await recovery(request,env,db,data,'admin',openAdminSession,async password=>{
        const salt=randomHex(16);
        const hash=await passwordHash(password,salt);
        await db.batch([
          db.prepare('UPDATE admin_credentials SET salt=?,password_hash=?,updated_at=CURRENT_TIMESTAMP WHERE id=1').bind(salt,hash),
          db.prepare('DELETE FROM admin_password_resets'),
          db.prepare('DELETE FROM sessions'),
          db.prepare('DELETE FROM login_attempts')
        ]);
        return send({ok:true});
      });
    }
    if (method === 'POST' && route === 'login') {
      const failure = await verifyPassword(db,request,data.password);
      if (failure) return failure;
      return await openAdminSession();
    }
    const id = request.headers.get('Cookie')?.match(/(?:^|; )shop_session=([a-f0-9-]{36})(?:;|$)/)?.[1];
    if (!id || !await db.prepare('SELECT id FROM sessions WHERE id=? AND expires>?').bind(id,Date.now()).first()) {
      return send({error:'कृपया लॉगिन करें।'},401);
    }
    if (route==='ledger' || route==='expenditures') await ensureExpenditures(db);
    if (route==='expenditures') return await expenditureRoute(db,method,data,{today:day(),verify:password=>verifyPassword(db,request,password),send});
    if (route==='payu') return await payuRoute(db,env,request,data,waitUntil);
    if (route==='cashfree-sandbox') return send({error:'Cashfree is retired; use PayU.'},410);
    if (['ledger','save-deposit-receipt','send-deposit-receipt','edit-allocation','edit-deposit','leases'].includes(route)) await ensureDepositReceiptColumns(db);
    if (['ledger','edit-deposit','return-deposit','delete-former-tenant'].includes(route)) await db.prepare(depositCancellationSql).run();
    if (method==='POST' && route==='save-deposit-receipt') {
      const receiptNo=text(data.receipt_number,120), reference=text(data.reference,120), paymentMethod=data.method;
      const amount=data.deposit, paidOn=data.paid_on, leaseId=text(data.id,120);
      if (!receiptNo || !validAmount(amount) || !validDepositPayment(paidOn,paymentMethod,reference))
        return send({error:'रसीद नंबर, राशि, तारीख, भुगतान माध्यम और आवश्यक रेफरेंस सही दर्ज करें।'},400);
      const existing=await db.prepare('SELECT * FROM leases WHERE id=?').bind(leaseId).first();
      if (!existing) return send({error:'आवंटन नहीं मिला।'},404);
      if (existing.deposit_returned_on && amount!==existing.deposit)
        return send({error:'लौटाई हुई राशि बदलने के लिए पहले वापसी रद्द करें। फिर सही राशि के साथ वापसी दोबारा दर्ज करें।'},409);
      if (existing.end_month && existing.deposit===0)
        return send({error:'इस बंद आवंटन में पहले से कोई सुरक्षा राशि जमा नहीं है।'},409);
      if (String(data.revision||'')!==String(existing.deposit_receipt_edited_at||'') || data.previous_deposit!==existing.deposit)
        return send({error:'रिकॉर्ड बदल गया है। दोबारा खोलें।'},409);
      const result=await db.prepare(`UPDATE leases SET deposit=?,deposit_receipt_number=?,deposit_paid_on=?,
        deposit_method=?,deposit_reference=?,deposit_receipt_edited_at=?
        WHERE id=? AND deposit=? AND COALESCE(deposit_receipt_number,'')=?
        AND COALESCE(deposit_receipt_edited_at,'')=?
        AND (deposit_returned_on IS NULL OR deposit=?)
        AND (end_month IS NULL OR deposit>0)
        AND NOT EXISTS (SELECT 1 FROM leases other WHERE other.id<>leases.id AND other.deposit_receipt_number=? COLLATE NOCASE)`)
        .bind(amount,receiptNo,paidOn,paymentMethod,reference||null,new Date().toISOString(),leaseId,
          existing.deposit,existing.deposit_receipt_number||'',existing.deposit_receipt_edited_at||'',amount,receiptNo).run();
      if (!result.meta.changes) return send({error:'रसीद नंबर पहले से मौजूद है या रिकॉर्ड बदल गया है। दोबारा खोलें।'},409);
      return send({ok:true,id:leaseId});
    }
    if (route==='rent-receipt-artwork') {
      await ensureReceiptArtwork(db);
      if (method==='GET') {
        const row=await db.prepare('SELECT image FROM rent_receipt_artwork WHERE id=1').first();
        if (!row) return send({error:'रसीद का नमूना सेट नहीं है।'},404);
        return new Response(Uint8Array.from(atob(row.image),character=>character.charCodeAt(0)),{headers:{
          'Content-Type':'image/webp','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'
        }});
      }
      const image=data.image;
      if (typeof image!=='string' || image.length>180000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image) || image.length%4!==0) {
        return send({error:'135 KB तक की WebP रसीद फ़ाइल चुनें।'},400);
      }
      const header=atob(image.slice(0,16));
      if (header.slice(0,4)!=='RIFF' || header.slice(8,12)!=='WEBP') return send({error:'यह मान्य WebP रसीद नहीं है।'},400);
      await db.prepare('INSERT INTO rent_receipt_artwork VALUES(1,?) ON CONFLICT(id) DO UPDATE SET image=excluded.image').bind(image).run();
      return send({saved:true});
    }
    if (route==='bazaar-register') return await bazaarRegister(db,method,data,url.searchParams,request);
    if (route==='shop-backup') {
      await ensureBackupTables(db);
      return await shopBackupRoute({db,env,request,url,data,verify:password=>verifyPassword(db,request,password)});
    }
    if (method === 'POST' && route === 'logout') {
      await db.prepare('DELETE FROM sessions WHERE id=?').bind(id).run();
      return send({ok:true},200,'');
    }
    if (['ledger','markets','archive-market','shops','archive-shop','edit-allocation','leases'].includes(route)) {
      await db.prepare('CREATE TABLE IF NOT EXISTS archived_markets (market_id TEXT PRIMARY KEY REFERENCES markets(id))').run();
      await db.prepare('CREATE TABLE IF NOT EXISTS archived_shops (shop_id TEXT PRIMARY KEY REFERENCES shops(id))').run();
    }
    if (['ledger','tenants','tenant-status','archive-tenant','delete-former-tenant'].includes(route)) {
      await db.prepare('CREATE TABLE IF NOT EXISTS archived_tenants (tenant_id TEXT PRIMARY KEY REFERENCES tenants(id))').run();
    }
    if (route === 'ledger' || route === 'shops') {
      await db.prepare('CREATE TABLE IF NOT EXISTS archived_shop_codes (shop_id TEXT PRIMARY KEY REFERENCES shops(id), code TEXT NOT NULL)').run();
    }
    if (['ledger','return-deposit','cancel-deposit-return','deposit-return-file','delete-former-tenant'].includes(route)) {
      await db.prepare(`CREATE TABLE IF NOT EXISTS deposit_returns (
        lease_id TEXT PRIMARY KEY REFERENCES leases(id), returned_on TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', attachment_data TEXT, attachment_name TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`).run();
    }
    if (method === 'GET' && route === 'ledger') {
      await ensureReceiptArtwork(db);
      const [shops, leases, payments, markets, tenants, depositReturns, receiptArtwork, expenditures] = await db.batch([
        db.prepare('SELECT shops.*, archived_shop_codes.code AS original_code, (archived_shops.shop_id IS NOT NULL OR archived_markets.market_id IS NOT NULL) AS is_archived FROM shops LEFT JOIN archived_shops ON archived_shops.shop_id=shops.id LEFT JOIN archived_markets ON archived_markets.market_id=shops.market_id LEFT JOIN archived_shop_codes ON archived_shop_codes.shop_id=shops.id ORDER BY COALESCE(archived_shop_codes.code,shops.code) COLLATE NOCASE'),
        db.prepare('SELECT leases.*, EXISTS (SELECT 1 FROM deposit_return_cancellations c WHERE c.lease_id=leases.id) AS deposit_return_cancelled FROM leases ORDER BY start_month DESC'),
        db.prepare('SELECT * FROM payments ORDER BY paid_on DESC, rowid DESC'),
        db.prepare('SELECT markets.*, archived_markets.market_id IS NOT NULL AS is_archived FROM markets LEFT JOIN archived_markets ON archived_markets.market_id=markets.id ORDER BY markets.rowid'),
        db.prepare('SELECT id,name,father_name,phone,address,business,tenant_id_number,photo IS NOT NULL AS has_photo,is_active, archived_tenants.tenant_id IS NOT NULL AS is_archived FROM tenants LEFT JOIN archived_tenants ON archived_tenants.tenant_id=tenants.id ORDER BY name COLLATE NOCASE'),
        db.prepare('SELECT lease_id,returned_on,description,attachment_name,created_at FROM deposit_returns'),
        db.prepare('SELECT id FROM rent_receipt_artwork WHERE id=1'),
        db.prepare('SELECT * FROM expenditures ORDER BY spent_on DESC, created_at DESC')
      ]);
      return send({expenditures:expenditures.results,shops:shops.results.map(({original_code,...shop})=>({...shop,code:original_code ?? shop.code})), leases:leases.results, payments:payments.results, markets:markets.results, tenants:tenants.results, deposit_returns:depositReturns.results,receipt_artwork:Boolean(receiptArtwork.results.length), today:day()});
    }
    if (method === 'GET' && route === 'deposit-return-file') {
      const row = await db.prepare('SELECT attachment_data,attachment_name FROM deposit_returns WHERE lease_id=?').bind(url.searchParams.get('id')||'').first();
      if (!row?.attachment_data) return send({error:'वापसी की रसीद नहीं मिली।'},404);
      const match=row.attachment_data.match(/^data:([^;]+);base64,(.*)$/);
      if (!match) return send({error:'वापसी की रसीद नहीं खुली।'},500);
      const bytes=Uint8Array.from(atob(match[2]),character=>character.charCodeAt(0));
      const safeName=String(row.attachment_name||'receipt').replace(/[\r\n"\\]/g,'_');
      return new Response(bytes,{headers:{'Content-Type':match[1],'Content-Disposition':'inline; filename="'+safeName+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    if (method === 'POST' && route === 'verify-admin') {
      const failure = await verifyPassword(db,request,data.password);
      if (failure) return failure;
      return send({ok:true});
    }
    if (method === 'POST' && ['send-rent-receipt','send-deposit-receipt'].includes(route)) {
      const isDeposit=route==='send-deposit-receipt';
      const phone=tenantPhone(data.phone);
      if (!/^[1-9]\d{9}$/.test(phone)) return send({error:'प्राप्तकर्ता का सही 10 अंकों का नंबर पुष्टि करें।'},400);
      if (typeof data.id!=='string' || !/^[\w-]{1,120}$/.test(data.id) ||
          typeof data.requestId!=='string' || !/^[a-f0-9-]{36}$/i.test(data.requestId)) {
        return send({error:'सही रसीद चुनें।'},400);
      }
      if (env.SHOP_LOCAL_MODE) return send({error:'WhatsApp भेजने के लिए ऑनलाइन Shop ऐप खोलें।'},503);
      const token=env.WHATSAPP_ACCESS_TOKEN;
      const sender=text(env.WHATSAPP_PHONE_NUMBER_ID,64);
      const template=text(isDeposit?(env.WHATSAPP_DEPOSIT_RECEIPT_PDF_TEMPLATE_NAME||'security_deposit_receipt_pdf_hi'):(env.WHATSAPP_RECEIPT_DETAILS_PDF_TEMPLATE_NAME||'rent_receipt_details_pdf_hi'),512);
      const fallbackTemplate=isDeposit?template:text(env.WHATSAPP_RECEIPT_PDF_TEMPLATE_NAME||'rent_receipt_pdf_hi',512);
      const version=text(env.WHATSAPP_GRAPH_API_VERSION||'v27.0',12);
      if (typeof token!=='string' || token.length<20 || !/^\d{5,30}$/.test(sender) ||
          !/^[a-z0-9_]+$/.test(template) || !/^v\d+\.\d+$/.test(version)) {
        return send({error:'WhatsApp रसीद सेवा की सेटिंग अभी बाकी है।'},503);
      }
      const {results:items}=isDeposit?await db.prepare(`SELECT l.id,'deposit' AS month,l.deposit AS amount,
        l.deposit_paid_on AS paid_on,l.deposit_method AS method,l.deposit_receipt_number AS receipt_number,l.deposit_reference AS reference,
        COALESCE(t.name,l.tenant) AS tenant,s.code AS shop,COALESCE(m.name,'बिना मार्केट') AS market
        FROM leases l JOIN shops s ON s.id=l.shop_id LEFT JOIN tenants t ON t.id=l.tenant_id
        LEFT JOIN markets m ON m.id=s.market_id WHERE l.id=? AND l.deposit>0 AND l.deposit_method IS NOT NULL
        AND l.deposit_receipt_number IS NOT NULL AND l.deposit_paid_on IS NOT NULL`).bind(data.id).all():
        await db.prepare(`SELECT p.id,p.month,p.amount,p.paid_on,p.method,p.receipt_number,
        COALESCE(t.name,l.tenant) AS tenant, s.code AS shop, COALESCE(m.name,'बिना मार्केट') AS market
        FROM payments p JOIN leases l ON l.id=p.lease_id JOIN shops s ON s.id=l.shop_id
        LEFT JOIN tenants t ON t.id=l.tenant_id LEFT JOIN markets m ON m.id=s.market_id
        WHERE p.receipt_group=? OR (p.receipt_group IS NULL AND p.id=?) ORDER BY p.rowid`).bind(data.id,data.id).all();
      const receipt=items.find(item=>item.id===data.id);
      if (!receipt) return send({error:'किराये की रसीद नहीं मिली।'},404);
      if (typeof data.pdf!=='string' || data.pdf.length>4*1024*1024 ||
          !/^JVBERi0[A-Za-z0-9+/]*={0,2}$/.test(data.pdf) || data.pdf.length%4!==0) {
        return send({error:'सही रसीद PDF जोड़ें।'},400);
      }
      const pdf=Uint8Array.from(atob(data.pdf),char=>char.charCodeAt(0));
      const filename=(isDeposit?'Security-Deposit-Receipt-':'Receipt-')+String(receipt.receipt_number||receipt.id)
        .replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(0,100)+'.pdf';
      const methods={Cash:'नकद','Bank Transfer':'बैंक ट्रांसफ़र',Cheque:'चेक',...onlineMethodLabels};
      const monthFormat=new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long',year:'numeric'});
      const months=[...new Set(items.map(item=>item.month))];
      const periods=[
        ...(months.includes('opening')?['शुरुआती बकाया']:[]),
        ...months.filter(month=>/^\d{4}-(0[1-9]|1[0-2])$/.test(month)).sort()
          .map(month=>monthFormat.format(new Date(month+'-01T00:00:00Z')))
      ];
      const shops=[...new Set(items.map(item=>item.market+' / '+item.shop))];
      const total=items.reduce((sum,item)=>sum+Number(item.amount),0);
      const receiptNo=receipt.receipt_number||receipt.id;
      const params=[receipt.tenant,receiptNo,
        receipt.paid_on.split('-').reverse().join('/'),shops.join(', '),isDeposit?'सुरक्षा राशि':periods.join(', '),
        (total/100).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}),
        methods[receipt.method]||receipt.method,isDeposit?(receipt.reference||'—'):receiptNo]
        .map(value=>String(value).replace(/\s+/g,' ').trim().slice(0,350)||'—');
      await db.prepare(`CREATE TABLE IF NOT EXISTS rent_receipt_whatsapp_requests (
        id TEXT PRIMARY KEY, target TEXT NOT NULL, message_id TEXT, created_at INTEGER NOT NULL)`).run();
      const target=hex(await digest(receipt.id+':'+phone));
      const claimed=await db.prepare('INSERT OR IGNORE INTO rent_receipt_whatsapp_requests(id,target,created_at) VALUES(?,?,?)')
        .bind(data.requestId,target,Date.now()).run();
      if (!claimed.meta.changes) {
        const prior=await db.prepare('SELECT target,message_id FROM rent_receipt_whatsapp_requests WHERE id=?').bind(data.requestId).first();
        if (prior?.target!==target) return send({error:'यह WhatsApp अनुरोध दूसरे नंबर या रसीद के लिए है। रसीद फिर खोलें।'},409);
        return prior?.message_id?send({accepted:true,message_id:prior.message_id}):
          send({error:'इस अनुरोध की पुष्टि बाकी है। दोबारा भेजने से पहले WhatsApp की स्थिति जाँचें।'},409);
      }
      let mediaId;
      try {
        const form=new FormData();
        form.set('messaging_product','whatsapp');
        form.set('file',new Blob([pdf],{type:'application/pdf'}),filename);
        const upload=await fetch('https://graph.facebook.com/'+version+'/'+sender+'/media',{
          method:'POST',headers:{Authorization:'Bearer '+token},body:form
        });
        const media=await upload.json();
        if(!upload.ok || !/^\d+$/.test(media.id))throw new Error('Meta media upload failed');
        mediaId=media.id;
      } catch {
        await db.prepare('DELETE FROM rent_receipt_whatsapp_requests WHERE id=?').bind(data.requestId).run();
        return send({error:'WhatsApp पर PDF अपलोड नहीं हुई। फिर कोशिश करें।'},502);
      }
      const requestMessage=(name,values)=>fetch('https://graph.facebook.com/'+version+'/'+sender+'/messages',{
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to:'91'+phone,type:'template',
          template:{name,language:{code:'hi'},components:[
            {type:'header',parameters:[{type:'document',document:{id:mediaId,filename}}]},
            {type:'body',parameters:values.map(value=>({type:'text',text:value}))}
          ]}})
      });
      let result,response;
      try {
        response=await requestMessage(template,params);
        result=await response.json();
        if (!response.ok && String(result.error?.code)==='132001' &&
            fallbackTemplate!==template && /^[a-z0-9_]+$/.test(fallbackTemplate)) {
          response=await requestMessage(fallbackTemplate,params.slice(0,2));
          result=await response.json();
        }
      } catch {
        return send({error:'Meta से पुष्टि नहीं मिली। दोबारा भेजने से पहले WhatsApp की स्थिति जाँचें।'},502);
      }
      if (!response.ok || !result.messages?.[0]?.id) {
        if (response.status<500 && result.error) await db.prepare('DELETE FROM rent_receipt_whatsapp_requests WHERE id=?').bind(data.requestId).run();
        const code=String(result.error?.code||'');
        return send({error:'WhatsApp ने रसीद स्वीकार नहीं की। नंबर और स्वीकृत Hindi PDF रसीद टेम्पलेट जाँचें।'+
          (/^\d+$/.test(code)?' Meta कोड '+code+'।':'')},502);
      }
      await db.prepare('UPDATE rent_receipt_whatsapp_requests SET message_id=? WHERE id=?')
        .bind(result.messages[0].id,data.requestId).run();
      return send({accepted:true,message_id:result.messages[0].id,http_status:response.status});
    }
    if (method === 'POST' && route === 'whatsapp-delivery') {
      if (!Array.isArray(data.ids) || !data.ids.length || data.ids.length>80 ||
          !data.ids.every(id=>typeof id==='string' && /^wamid\.[\w=+/-]{1,230}$/.test(id))) {
        return send({error:'WhatsApp संदेश आईडी अमान्य है।'},400);
      }
      await ensureWhatsAppDelivery(db);
      const ids=[...new Set(data.ids)];
      const {results}=await db.prepare('SELECT message_id,status,error_code FROM whatsapp_delivery WHERE message_id IN ('+
        ids.map(()=>'?').join(',')+')').bind(...ids).all();
      return send({statuses:results,webhook_configured:Boolean(env.WHATSAPP_APP_SECRET && env.WHATSAPP_WEBHOOK_VERIFY_TOKEN)});
    }
    if (method === 'POST' && route === 'send-rent-reminder') {
      const asOf=text(data.as_of,7);
      if (!monthValid(asOf) || asOf>day().slice(0,7) || !['tenant','lease'].includes(data.kind) ||
          typeof data.id!=='string' || !/^[a-f0-9-]{36}$/i.test(data.id)) {
        return send({error:'किरायेदार और बकाया स्थिति माह दोबारा चुनें।'},400);
      }
      const accessToken=env.WHATSAPP_ACCESS_TOKEN;
      const phoneNumberId=text(env.WHATSAPP_PHONE_NUMBER_ID,64);
      const templateName=text(env.WHATSAPP_TEMPLATE_NAME || 'rent_reminder_hi',512);
      const templateLanguage=text(env.WHATSAPP_TEMPLATE_LANGUAGE || 'hi',32);
      const graphVersion=text(env.WHATSAPP_GRAPH_API_VERSION || 'v27.0',12);
      if (typeof accessToken!=='string' || accessToken.length<20 || !/^\d{5,30}$/.test(phoneNumberId) ||
          !/^[a-z0-9_]{1,512}$/.test(templateName) || !/^[a-z]{2}(?:_[A-Z]{2})?$/.test(templateLanguage) ||
          !/^v\d+\.\d+$/.test(graphVersion)) {
        return send({error:'WhatsApp संदेश सेवा अभी कनेक्ट नहीं है। Cloudflare में WhatsApp API secrets सेट करने के बाद फिर कोशिश करें।'},503);
      }
      let targetTenant=null;
      let leases=[];
      if (data.kind==='tenant') {
        targetTenant=await db.prepare('SELECT id,name,phone FROM tenants WHERE id=?').bind(data.id).first();
        if (targetTenant) leases=(await db.prepare(`SELECT leases.*,shops.code AS shop_code,markets.name AS market_name
          FROM leases JOIN shops ON shops.id=leases.shop_id LEFT JOIN markets ON markets.id=shops.market_id
          WHERE leases.tenant_id=? AND leases.start_month<=?`).bind(data.id,asOf).all()).results;
      } else {
        const anchor=await db.prepare('SELECT tenant_id FROM leases WHERE id=?').bind(data.id).first();
        if (anchor?.tenant_id) {
          targetTenant=await db.prepare('SELECT id,name,phone FROM tenants WHERE id=?').bind(anchor.tenant_id).first();
          if (targetTenant) leases=(await db.prepare(`SELECT leases.*,shops.code AS shop_code,markets.name AS market_name
            FROM leases JOIN shops ON shops.id=leases.shop_id LEFT JOIN markets ON markets.id=shops.market_id
            WHERE leases.tenant_id=? AND leases.start_month<=?`).bind(anchor.tenant_id,asOf).all()).results;
        } else {
          const row=await db.prepare(`SELECT leases.*,shops.code AS shop_code,markets.name AS market_name
            FROM leases JOIN shops ON shops.id=leases.shop_id LEFT JOIN markets ON markets.id=shops.market_id
            WHERE leases.id=? AND leases.start_month<=?`).bind(data.id,asOf).first();
          if (row) {
            leases=[row];
            targetTenant={id:null,name:row.tenant,phone:row.phone};
          }
        }
      }
      if (!targetTenant || !leases.length) return send({error:'इस किरायेदार के लिए बकाया रिकॉर्ड नहीं मिला।'},404);
      const phone=tenantPhone(targetTenant.phone);
      if (!/^[1-9]\d{9}$/.test(phone)) return send({error:'किरायेदार का सही 10 अंकों का मोबाइल नंबर दर्ज करें।'},400);
      const duePeriods=new Map();
      const dueShops=[];
      for (const lease of leases) {
        const payments=(await db.prepare('SELECT month,SUM(amount) AS amount FROM payments WHERE lease_id=? GROUP BY month').bind(lease.id).all()).results;
        const paid=new Map(payments.map(payment=>[payment.month,Number(payment.amount)||0]));
        let shopDue=Math.max(0,Number(lease.opening||0)-(paid.get('opening')||0));
        if (shopDue) duePeriods.set('opening',(duePeriods.get('opening')||0)+shopDue);
        const last=lease.end_month && lease.end_month<asOf ? lease.end_month : asOf;
        const cursor=new Date(lease.start_month+'-01T00:00:00Z');
        for (let period=lease.start_month;period<=last;period=cursor.toISOString().slice(0,7)) {
          const balance=Math.max(0,Number(lease.rent)-(paid.get(period)||0));
          if (balance) {
            duePeriods.set(period,(duePeriods.get(period)||0)+balance);
            shopDue+=balance;
          }
          cursor.setUTCMonth(cursor.getUTCMonth()+1);
        }
        if (shopDue) {
          const code=String(lease.shop_code||'');
          const prefix=code.includes('-')?code.slice(0,code.lastIndexOf('-')):'';
          const shopNo=prefix?code.slice(prefix.length+1):code;
          dueShops.push((lease.market_name||'बिना मार्केट')+' — दुकान नं. '+shopNo+': '+
            (shopDue/100).toLocaleString('hi-IN',{maximumFractionDigits:2,minimumFractionDigits:0}));
        }
      }
      const total=[...duePeriods.values()].reduce((sum,value)=>sum+value,0);
      if (!total) return send({error:'इस किरायेदार का चुने गए माह तक कोई बकाया नहीं है।'},409);
      const months=[...duePeriods.keys()].filter(value=>value!=='opening').sort();
      const monthLabel=value=>new Intl.DateTimeFormat('hi-IN',{timeZone:'UTC',month:'long',year:'numeric'}).format(new Date(value+'-01T00:00:00Z'));
      const range=months.length>1 ? monthLabel(months[0])+' से '+monthLabel(months[months.length-1]) :
        months.length===1 ? monthLabel(months[0]) : '';
      const periodLabel=(duePeriods.has('opening')?'शुरुआती बकाया':'')+
        (duePeriods.has('opening')&&range?' एवं ':'')+range;
      const periodCount=months.length+(duePeriods.has('opening')?1:0);
      const shopList=dueShops.join('; ').slice(0,700);
      const parameters=[targetTenant.name,shopList,
        (total/100).toLocaleString('hi-IN',{maximumFractionDigits:2,minimumFractionDigits:0}),periodLabel,String(periodCount)];
      const response=await fetch('https://graph.facebook.com/'+graphVersion+'/'+phoneNumberId+'/messages',{
        method:'POST',headers:{'Authorization':'Bearer '+accessToken,'Content-Type':'application/json'},
        body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to:'91'+phone,
          type:'template',template:{name:templateName,language:{code:templateLanguage},components:[{
            type:'body',parameters:parameters.map(value=>({type:'text',text:String(value)}))
          }]}})
      });
      const result=await response.json().catch(()=>({}));
      console.log('WhatsApp rent reminder API result',JSON.stringify({http_status:response.status,message_id:result.messages?.[0]?.id||null,error_code:result.error?.code||null,error_subcode:result.error?.error_subcode||null,error_type:result.error?.type||null,error_message:result.error?.message||null}));
      if (!response.ok || result.error || !result.messages?.[0]?.id) {
        console.error('WhatsApp rent reminder rejected',response.status,result.error?.code||'unknown');
        return send({error:'WhatsApp ने अनुरोध स्वीकार नहीं किया। HTTP '+response.status+(result.error?.code?' · Meta '+result.error.code:'')+'।'},502);
      }
      return send({ok:true,message_id:result.messages[0].id,http_status:response.status});
    }
    if (method === 'POST' && route === 'markets') {
      const name = text(data.name,120).normalize('NFC');
      const marketId = text(data.id);
      if (marketId) {
        if (!name) return send({error:'मार्केट का नाम दर्ज करें।'},400);
        const result = await db.prepare(`UPDATE markets SET name=? WHERE id=?
          AND NOT EXISTS (SELECT 1 FROM archived_markets WHERE market_id=markets.id)
          AND NOT EXISTS (SELECT 1 FROM markets AS other WHERE other.id<>markets.id AND other.name=? COLLATE NOCASE)`)
          .bind(name,marketId,name).run();
        if (!result.meta.changes) return send({error:'मार्केट उपलब्ध नहीं है या यह नाम पहले से दर्ज है।'},409);
        return send({ok:true});
      }
      const prefix = text(data.prefix,12).toUpperCase();
      if (!name || !/^[A-Z0-9]{1,12}$/.test(prefix)) {
        return send({error:'मार्केट का नाम और अंग्रेज़ी अक्षरों या अंकों में कोड दर्ज करें।'},400);
      }
      const result = await db.prepare(`INSERT INTO markets (id,name,prefix)
        SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM markets WHERE name=? COLLATE NOCASE)
        ON CONFLICT DO NOTHING`).bind(crypto.randomUUID(),name,prefix,name).run();
      if (!result.meta.changes) return send({error:'यह मार्केट नाम या कोड पहले से दर्ज है।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'archive-market') {
      const result = await db.prepare(`INSERT INTO archived_markets (market_id)
        SELECT markets.id FROM markets WHERE markets.id=?
          AND NOT EXISTS (
            SELECT 1 FROM shops WHERE shops.market_id=markets.id
              AND (shops.is_blocked=1 OR EXISTS (
                SELECT 1 FROM leases WHERE leases.shop_id=shops.id AND (end_month IS NULL OR end_month>=?)
              ))
          )
        ON CONFLICT DO NOTHING`).bind(text(data.id),day().slice(0,7)).run();
      if (!result.meta.changes) return send({error:'मार्केट हटाने के लिए उसकी सभी दुकानें खाली होनी चाहिए।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'archive-shop') {
      const result = await db.prepare(`INSERT INTO archived_shops (shop_id)
        SELECT shops.id FROM shops WHERE shops.id=? AND shops.is_blocked=0
          AND NOT EXISTS (SELECT 1 FROM leases WHERE leases.shop_id=shops.id AND (end_month IS NULL OR end_month>=?))
        ON CONFLICT DO NOTHING`).bind(text(data.id),day().slice(0,7)).run();
      if (!result.meta.changes) return send({error:'सिर्फ खाली और बिना आगामी आवंटन वाली दुकान हटाई जा सकती है।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'shops') {
      const number = text(data.code,40);
      const selectedMarket = data.market_id
        ? await db.prepare('SELECT * FROM markets WHERE id=? AND NOT EXISTS (SELECT 1 FROM archived_markets WHERE market_id=markets.id)').bind(data.market_id).first()
        : null;
      if (data.market_id && !selectedMarket) return send({error:'सही मार्केट चुनें।'},400);
      const code = selectedMarket && number ? selectedMarket.prefix+'-'+number : number;
      if (!code) return send({error:'दुकान का नंबर या नाम दर्ज करें।'},400);
      if (data.id) {
        const blocked = data.is_blocked==='1' ? 1 : 0;
        if (blocked) {
          const current = await db.prepare('SELECT 1 FROM leases WHERE shop_id=? AND (end_month IS NULL OR end_month>=?) LIMIT 1')
            .bind(text(data.id),day().slice(0,7)).first();
          if (current) return send({error:'किरायेदारी पूरी होने तक इस दुकान को ब्लॉक नहीं किया जा सकता।'},409);
        }
        const result = await db.prepare('UPDATE shops SET code=?, address=?, market_id=?, is_blocked=? WHERE id=? AND NOT EXISTS (SELECT 1 FROM archived_shops WHERE shop_id=shops.id) AND NOT EXISTS (SELECT 1 FROM archived_markets WHERE market_id IN (shops.market_id,?))')
          .bind(code,text(data.address,240),selectedMarket?.id ?? null,blocked,text(data.id),selectedMarket?.id ?? null).run();
        if (!result.meta.changes) return send({error:'दुकान नहीं मिली।'},404);
      } else {
        const marketId = selectedMarket?.id ?? null;
        // Keep the old shop ID and printed number while freeing the unique catalog code.
        const [, , result] = await db.batch([
          db.prepare(`INSERT INTO archived_shop_codes (shop_id,code)
            SELECT shops.id,shops.code FROM shops WHERE shops.code=?
              AND (EXISTS (SELECT 1 FROM archived_shops WHERE shop_id=shops.id)
                OR EXISTS (SELECT 1 FROM archived_markets WHERE market_id=shops.market_id))
            ON CONFLICT DO NOTHING`).bind(code),
          db.prepare(`UPDATE shops SET code=? || id WHERE code=?
            AND EXISTS (SELECT 1 FROM archived_shop_codes WHERE shop_id=shops.id)`)
            .bind('~'.repeat(64),code),
          db.prepare('INSERT INTO shops (id,code,address,market_id) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM archived_markets WHERE market_id=?)')
            .bind(crypto.randomUUID(),code,text(data.address,240),marketId,marketId)
        ]);
        if (!result.meta.changes) return send({error:'यह मार्केट अब उपलब्ध नहीं है।'},409);
      }
      return send({ok:true});
    }
    if (method === 'GET' && route === 'tenant-photo') {
      const row = await db.prepare('SELECT photo FROM tenants WHERE id=?').bind(url.searchParams.get('id') || '').first();
      if (!row?.photo) return send({error:'फ़ोटो उपलब्ध नहीं है।'},404);
      return new Response(Uint8Array.from(atob(row.photo),c=>c.charCodeAt(0)),{
        headers:{'Content-Type':'image/jpeg','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
      });
    }
    if (method === 'POST' && route === 'import-tenants') {
      const rows = data.rows;
      if (!Array.isArray(rows) || !rows.length || rows.length>500) return send({error:'फ़ाइल में 1 से 500 किरायेदार रखें।'},400);
      const tenants = [];
      const ids = new Set();
      const phones = new Set();
      for (const row of rows) {
        const name = text(row?.name);
        const phone = tenantPhone(text(row?.phone,32));
        const idNumber = tenantNumber(text(row?.tenant_id_number,32));
        if (!name || !phone || !idNumber) {
          return send({error:'पंक्ति '+Number(row?.line)+' में नाम, 10 अंकों का मोबाइल और 12 अंकों की आईडी जाँचें।'},400);
        }
        if (ids.has(idNumber) || phones.has(phone)) return send({error:'पंक्ति '+Number(row.line)+' में मोबाइल नंबर या आईडी दोबारा दर्ज है।'},409);
        if (idNumber!==missingNumber) ids.add(idNumber);
        if (phone!==missingPhone) phones.add(phone);
        tenants.push({id:crypto.randomUUID(),name,phone,idNumber,address:text(row.address,240),business:text(row.business,120),fatherName:text(row.father_name)});
      }
      const result = await db.prepare(`WITH imported AS (
        SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.name') AS name,json_extract(value,'$.phone') AS phone,
          json_extract(value,'$.idNumber') AS id_number,json_extract(value,'$.address') AS address,json_extract(value,'$.business') AS business,
          json_extract(value,'$.fatherName') AS father_name
        FROM json_each(?)
      ) INSERT INTO tenants (id,name,phone,tenant_id_number,address,business,father_name)
      SELECT id,name,phone,id_number,address,business,father_name FROM imported
      WHERE NOT EXISTS (SELECT 1 FROM imported JOIN tenants ON
        (imported.id_number<>? AND replace(tenants.tenant_id_number,'-','')=imported.id_number) OR
        (imported.phone<>? AND replace(tenants.phone,'-','')=imported.phone))`)
        .bind(JSON.stringify(tenants),missingNumber,missingPhone).run();
      if (!result.meta.changes) return send({error:'फ़ाइल में कोई मोबाइल नंबर या आईडी पहले से ऐप में दर्ज है।'},409);
      return send({ok:true,count:result.meta.changes});
    }
    if (method === 'POST' && route === 'tenants') {
      const name = text(data.name);
      if (!name) return send({error:'किरायेदार का नाम दर्ज करें।'},400);
      const phone = tenantPhone(text(data.phone,32));
      const tenantIdNumber = tenantNumber(text(data.tenant_id_number,32));
      if (!phone) return send({error:'10 अंकों का मोबाइल नंबर दर्ज करें।'},400);
      if (!tenantIdNumber) return send({error:'12 अंकों का किरायेदार आईडी नंबर दर्ज करें।'},400);
      const photo = data.photo;
      if (photo != null && (typeof photo !== 'string' || photo.length>240000 ||
          !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(photo) || photo.length%4!==0)) {
        return send({error:'सही फ़ोटो चुनें।'},400);
      }
      const address = text(data.address,240);
      const business = text(data.business,120);
      const fatherName = text(data.father_name);
      const tenantId = text(data.id);
      const conflict = `SELECT 1 FROM tenants WHERE id<>? AND
        ((?<>? AND replace(phone,'-','')=?) OR (?<>? AND replace(tenant_id_number,'-','')=?))`;
      const match = [tenantId,phone,missingPhone,phone,tenantIdNumber,missingNumber,tenantIdNumber];
      const result = tenantId
        ? await db.prepare(`UPDATE tenants SET name=?,phone=?,address=?,business=?,tenant_id_number=?,father_name=?,photo=COALESCE(?,photo)
            WHERE id=? AND NOT EXISTS (SELECT 1 FROM archived_tenants WHERE tenant_id=tenants.id) AND NOT EXISTS (${conflict})`)
          .bind(name,phone,address,business,tenantIdNumber,fatherName,photo ?? null,tenantId,...match).run()
        : await db.prepare(`INSERT INTO tenants (id,name,phone,address,business,tenant_id_number,father_name,photo)
            SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (${conflict})`)
          .bind(crypto.randomUUID(),name,phone,address,business,tenantIdNumber,fatherName,photo ?? null,...match).run();
      if (!result.meta.changes) return send({error:duplicateTenant},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'archive-tenant') {
      const result = await db.prepare(`INSERT INTO archived_tenants (tenant_id)
        SELECT tenants.id FROM tenants WHERE tenants.id=? AND tenants.is_active=0
          AND NOT EXISTS (SELECT 1 FROM leases WHERE leases.tenant_id=tenants.id AND (end_month IS NULL OR end_month>=?))
        ON CONFLICT DO NOTHING`).bind(text(data.id),day().slice(0,7)).run();
      if (!result.meta.changes) return send({error:'सिर्फ निष्क्रिय किरायेदार हटाया जा सकता है जिसकी चालू या आगामी किरायेदारी बाकी न हो।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'delete-former-tenant') {
      const tenantId=text(data.id,120);
      const confirmation=text(data.confirm_name,200);
      if (!tenantId || !confirmation) return send({error:'हटाने की पुष्टि के लिए किरायेदार का पूरा नाम लिखें।'},400);
      const failure=await verifyPassword(db,request,data.password);
      if (failure) return failure;
      const currentMonth=day().slice(0,7);
      const previousLease=await db.prepare('SELECT 1 FROM leases WHERE tenant_id=? AND end_month<=? LIMIT 1')
        .bind(tenantId,currentMonth).first();
      if (!previousLease) return send({error:'पुराना आवंटन नहीं मिला।'},409);
      const eligible=`EXISTS (SELECT 1 FROM tenants WHERE id=?1 AND name=?2)
        AND NOT EXISTS (SELECT 1 FROM leases WHERE tenant_id=?1 AND (end_month IS NULL OR end_month>?3))`;
      const args=[tenantId,confirmation,currentMonth];
      const leaseIds='SELECT id FROM leases WHERE tenant_id=?1';
      const statements=['deposit_returns','deposit_return_cancellations','payments'].map(table=>
        db.prepare(`DELETE FROM ${table} WHERE lease_id IN (${leaseIds}) AND ${eligible}`).bind(...args));
      const hasSandboxRecords=await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cashfree_sandbox_rent'").first();
      if (hasSandboxRecords) statements.push(db.prepare(`DELETE FROM cashfree_sandbox_rent
        WHERE (target_key='tenant/'||?1 OR target_key IN (SELECT 'lease/'||id FROM leases WHERE tenant_id=?1))
        AND ${eligible}`).bind(...args));
      statements.push(
        db.prepare(`DELETE FROM leases WHERE tenant_id=?1 AND ${eligible}`).bind(...args),
        db.prepare(`DELETE FROM archived_tenants WHERE tenant_id=?1 AND ${eligible}`).bind(...args),
        db.prepare(`DELETE FROM tenants WHERE id=?1 AND ${eligible}`).bind(...args)
      );
      const deleted=(await db.batch(statements)).at(-1);
      if (!deleted.meta.changes) return send({error:'नाम की पुष्टि जाँचें। चालू या आगामी आवंटन वाला किरायेदार हटाया नहीं जा सकता।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'tenant-status') {
      const tenantId=text(data.id);
      const active=data.is_active===1 || data.is_active==='1' ? 1 :
        data.is_active===0 || data.is_active==='0' ? 0 : null;
      if (!tenantId || active===null) return send({error:'किरायेदार की स्थिति सही चुनें।'},400);
      const tenant=await db.prepare('SELECT id FROM tenants WHERE id=?').bind(tenantId).first();
      if (!tenant) return send({error:'किरायेदार नहीं मिला।'},404);
      if (!active) {
        const openLease=await db.prepare('SELECT 1 FROM leases WHERE tenant_id=? AND (end_month IS NULL OR end_month>=?) LIMIT 1')
          .bind(tenantId,day().slice(0,7)).first();
        if (openLease) return send({error:'पहले इस किरायेदार की सभी चालू और आगे की किरायेदारियाँ समाप्त करें।'},409);
      }
      const result = await db.prepare(`UPDATE tenants SET is_active=? WHERE id=?
        AND NOT EXISTS (SELECT 1 FROM archived_tenants WHERE tenant_id=tenants.id)
        AND (?=1 OR NOT EXISTS (
          SELECT 1 FROM leases WHERE leases.tenant_id=tenants.id AND (end_month IS NULL OR end_month>=?)
        ))`).bind(active,tenantId,active,day().slice(0,7)).run();
      if (!result.meta.changes) return send({error:'किरायेदार की स्थिति नहीं बदली जा सकी।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'edit-allocation') {
      const {rent,opening,deposit} = data;
      const shopId = text(data.shop_id,120);
      const allocation = await db.prepare('SELECT id,shop_id,start_month,deposit,deposit_receipt_number,deposit_paid_on FROM leases WHERE id=? AND end_month IS NULL')
        .bind(text(data.id)).first();
      if (!allocation) return send({error:'यह आवंटन अब संशोधित नहीं किया जा सकता।'},409);
      if (!shopId || !(rent===0 || validAmount(rent)) || ![opening,deposit].every(n=>n===0 || validAmount(n))) {
        return send({error:'दुकान चुनें और किराया, शुरुआती बकाया व सुरक्षा राशि सही दर्ज करें।'},400);
      }
      if (shopId!==allocation.shop_id) {
        const targetShop = await db.prepare('SELECT id FROM shops WHERE id=?').bind(shopId).first();
        if (!targetShop) return send({error:'चुनी गई दुकान उपलब्ध नहीं है।'},404);
        const conflict = await db.prepare(`SELECT 1 FROM leases
          WHERE shop_id=? AND id<>? AND (end_month IS NULL OR end_month>=?) LIMIT 1`)
          .bind(shopId,allocation.id,allocation.start_month).first();
        if (conflict) return send({error:'यह दुकान किसी दूसरी किरायेदारी में आवंटित है। खाली दुकान चुनें।'},409);
      }
      const depositReceiptNumber = deposit>0
        ? allocation.deposit_receipt_number || (allocation.deposit===0 ? 'SD-'+crypto.randomUUID().toUpperCase() : null)
        : null;
      const depositPaidOn = deposit>0
        ? allocation.deposit_paid_on || (allocation.deposit===0 ? day() : null)
        : null;
      if (rent===0) await ensureZeroRent(db);
      const result = await db.prepare(`UPDATE leases SET shop_id=?, rent=?, opening=?,
        deposit=CASE WHEN deposit_returned_on IS NULL THEN ? ELSE deposit END,
        deposit_receipt_number=CASE WHEN deposit_returned_on IS NULL THEN ? ELSE deposit_receipt_number END,
        deposit_paid_on=CASE WHEN deposit_returned_on IS NULL THEN ? ELSE deposit_paid_on END
        WHERE id=? AND end_month IS NULL
          AND ((deposit_returned_on IS NOT NULL AND ?=0) OR
               (deposit_returned_on IS NULL AND (deposit_method IS NULL OR deposit=?)))
          AND (shop_id=? OR (EXISTS (SELECT 1 FROM shops WHERE id=? AND is_blocked=0
            AND NOT EXISTS (SELECT 1 FROM archived_markets WHERE market_id=shops.market_id))
            AND NOT EXISTS (SELECT 1 FROM archived_shops WHERE shop_id=?)
            AND NOT EXISTS (
            SELECT 1 FROM leases AS other WHERE other.shop_id=? AND other.id<>leases.id
              AND (other.end_month IS NULL OR other.end_month>=leases.start_month)
          )))
          AND NOT EXISTS (
            SELECT 1 FROM payments WHERE lease_id=leases.id GROUP BY month
            HAVING SUM(amount)>CASE WHEN month='opening' THEN ? ELSE ? END
          )`).bind(shopId,rent,opening,deposit,depositReceiptNumber,depositPaidOn,text(data.id),deposit,deposit,shopId,shopId,shopId,shopId,opening,rent).run();
      if (!result.meta.changes) return send({error:'आवंटन बंद है, दुकान उपलब्ध नहीं है, राशि दर्ज भुगतान से कम है या सुरक्षा राशि पहले ही लौटाई जा चुकी है।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'leases') {
      const tenant = await db.prepare('SELECT * FROM tenants WHERE id=?').bind(text(data.tenant_id)).first();
      const opening = data.opening ?? 0;
      const deposit = data.deposit ?? 0;
      const startMonth = data.start_month;
      if (typeof startMonth !== 'string' || !monthValid(startMonth) || startMonth < day().slice(0,7)) {
        return send({error:'किराया शुरू होने के लिए इस महीने या आगे का कोई महीना चुनें।'},400);
      }
      if (!tenant || tenant.is_active!==1 || !(data.rent===0 || validAmount(data.rent)) || ![opening,deposit].every(n=>n===0 || validAmount(n))) {
        return send({error:'किरायेदार चुनें और किराया, पिछला बकाया व सुरक्षा राशि सही दर्ज करें।'},400);
      }
      const shopIds = data.shop_ids ?? [data.shop_id];
      if (!Array.isArray(shopIds) || !shopIds.length || shopIds.length>127 ||
          shopIds.some(id=>typeof id!=='string' || !id || id.length>120) ||
          new Set(shopIds).size!==shopIds.length) return send({error:'कम से कम एक सही दुकान चुनें।'},400);
      const payment=data.deposit_receipt;
      let receiptNumbers;
      let paidOn=deposit>0?day():null, method=null, reference=null;
      if (payment!=null) {
        reference=text(payment.reference,120)||null;
        if (!deposit || !validDepositPayment(payment.paid_on,payment.method,reference) ||
            !Array.isArray(payment.numbers) || payment.numbers.length!==shopIds.length ||
            payment.numbers.some(number=>typeof number!=='string' || !number.trim() || number.trim().length>120)) {
          return send({error:'सुरक्षा राशि की तारीख, भुगतान का तरीका, रेफरेंस और हर दुकान का रसीद नंबर जाँचें।'},400);
        }
        receiptNumbers=payment.numbers.map(number=>number.trim());
        if (new Set(receiptNumbers.map(number=>number.toLowerCase())).size!==receiptNumbers.length)
          return send({error:'हर दुकान का सुरक्षा राशि रसीद नंबर अलग रखें।'},400);
        paidOn=payment.paid_on;
        method=payment.method;
      }
      const requested = shopIds.map((shop_id,index)=>({id:crypto.randomUUID(),shop_id,
        deposit_receipt_number:receiptNumbers?.[index]??(deposit>0?'SD-'+crypto.randomUUID().toUpperCase():null)}));
      if (data.rent===0) await ensureZeroRent(db);
      const result = await db.prepare(`WITH requested AS (
        SELECT json_extract(value,'$.id') AS id, json_extract(value,'$.shop_id') AS shop_id,
          json_extract(value,'$.deposit_receipt_number') AS deposit_receipt_number FROM json_each(?)
      ), available AS (
        SELECT requested.* FROM requested JOIN shops ON shops.id=requested.shop_id
        WHERE shops.is_blocked=0
          AND NOT EXISTS (SELECT 1 FROM archived_markets WHERE market_id=shops.market_id)
          AND NOT EXISTS (SELECT 1 FROM archived_shops WHERE shop_id=shops.id)
          AND NOT EXISTS (SELECT 1 FROM leases WHERE leases.shop_id=requested.shop_id AND (end_month IS NULL OR end_month>=?))
          AND NOT EXISTS (SELECT 1 FROM leases WHERE deposit_receipt_number=requested.deposit_receipt_number COLLATE NOCASE)
      ) INSERT INTO leases (id,shop_id,tenant,phone,rent,start_month,tenant_id,opening,deposit,deposit_receipt_number,deposit_paid_on,deposit_method,deposit_reference)
      SELECT id,shop_id,?,?,?,?,?,?,?,deposit_receipt_number,?,?,? FROM available
      WHERE (SELECT count(*) FROM available)=(SELECT count(*) FROM requested)
        AND EXISTS (SELECT 1 FROM tenants WHERE id=? AND is_active=1)`)
        .bind(JSON.stringify(requested),startMonth,tenant.name,tenant.phone,data.rent,startMonth,tenant.id,opening,deposit,paidOn,method,reference,tenant.id).run();
      if (!result.meta.changes) return send({error:payment?'चुनी गई दुकान उपलब्ध नहीं है या कोई सुरक्षा राशि रसीद नंबर पहले से दर्ज है।':'चुनी गई किसी दुकान का इस महीने से आवंटन उपलब्ध नहीं है। दुकानें दोबारा चुनें।'},409);
      return send({ok:true,lease_ids:requested.map(item=>item.id)});
    }
    if (method === 'POST' && ['return-deposit','cancel-deposit-return','end-lease'].includes(route)) {
      const failure = await verifyPassword(db,request,data.password);
      if (failure) return failure;
    }
    if (method === 'POST' && route === 'edit-deposit') {
      const amount = data.deposit;
      if (!(amount===0 || validAmount(amount))) return send({error:'सुरक्षा राशि की सही रकम दर्ज करें।'},400);
      const result = await db.prepare(`UPDATE leases SET deposit=?,
        deposit_receipt_number=CASE WHEN ?>0 AND deposit_receipt_number IS NULL THEN ? ELSE deposit_receipt_number END,
        deposit_paid_on=CASE WHEN ?>0 AND deposit_paid_on IS NULL THEN ? ELSE deposit_paid_on END
        WHERE id=? AND deposit_returned_on IS NULL AND (end_month IS NULL OR EXISTS (SELECT 1 FROM deposit_return_cancellations c WHERE c.lease_id=leases.id)) AND deposit_method IS NULL`)
        .bind(amount,amount,'SD-'+crypto.randomUUID().toUpperCase(),amount,day(),data.id).run();
      if (!result.meta.changes) return send({error:'यह जमा रिकॉर्ड संशोधित नहीं हो सका। वापसी हो चुकी हो तो बदलाव नहीं किया जा सकता।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'cancel-deposit-return') {
      const leaseId=text(data.id,120), reason=text(data.reason,1000), returnedOn=data.returned_on;
      if (!leaseId || reason.length<3 || !dateValid(returnedOn)) return send({error:'वापसी रद्द करने का कारण और सही रिकॉर्ड आवश्यक हैं।'},400);
      await db.prepare(depositCancellationSql).run();
      const cancelId=crypto.randomUUID();
      const [audit,deleted,updated]=await db.batch([
        db.prepare(`INSERT INTO deposit_return_cancellations (id,lease_id,returned_on,description,attachment_data,attachment_name,original_created_at,reason,cancelled_at)
          SELECT ?,l.id,l.deposit_returned_on,r.description,r.attachment_data,r.attachment_name,r.created_at,?,?
          FROM leases l LEFT JOIN deposit_returns r ON r.lease_id=l.id
          WHERE l.id=? AND l.deposit>0 AND l.deposit_returned_on=?
          AND (r.lease_id IS NULL OR r.returned_on=l.deposit_returned_on)`)
          .bind(cancelId,reason,new Date().toISOString(),leaseId,returnedOn),
        db.prepare(`DELETE FROM deposit_returns WHERE lease_id=? AND EXISTS
          (SELECT 1 FROM deposit_return_cancellations WHERE id=?)`).bind(leaseId,cancelId),
        db.prepare(`UPDATE leases SET deposit_returned_on=NULL WHERE id=? AND deposit_returned_on=?
          AND EXISTS (SELECT 1 FROM deposit_return_cancellations WHERE id=?)`).bind(leaseId,returnedOn,cancelId)
      ]);
      if (!audit.meta.changes || !updated.meta.changes) return send({error:'वापसी पहले ही बदल चुकी है। रिकॉर्ड फिर से खोलें।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'return-deposit') {
      const leaseId = text(data.id,120);
      const description = text(data.description,1000);
      const attachment = typeof data.attachment_data==='string' ? data.attachment_data : '';
      const attachmentName = text(data.attachment_name,120);
      if (!leaseId || !dateValid(data.returned_on) || data.returned_on>day()) {
        return send({error:'वापसी की सही तारीख चुनें।'},400);
      }
      if (description.length<3 || !attachment || attachment.length>260000 || !/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/]+=*$/.test(attachment) || !attachmentName) {
        return send({error:'वापसी का विवरण लिखें और हस्ताक्षरित रसीद की JPG, PNG, WebP या PDF फ़ाइल जोड़ें (छोटी फ़ाइल, अधिकतम लगभग 190 KB)।'},400);
      }
      const returnMonth = data.returned_on.slice(0,7);
      const lastMonth = 'COALESCE(leases.end_month,?2)';
      const [result] = await db.batch([
        db.prepare(`UPDATE leases SET deposit_returned_on=?1,end_month=${lastMonth} WHERE id=?3
          AND deposit>0 AND deposit_returned_on IS NULL AND ${lastMonth}<=?2
          AND start_month<=${lastMonth}
          AND NOT EXISTS (SELECT 1 FROM deposit_returns WHERE lease_id=leases.id)
          AND NOT EXISTS (SELECT 1 FROM payments WHERE lease_id=leases.id AND month!='opening' AND month>${lastMonth})
          ${leasePaidThrough(lastMonth)}`).bind(data.returned_on,returnMonth,leaseId),
        db.prepare(`INSERT INTO deposit_returns (lease_id,returned_on,description,attachment_data,attachment_name)
          SELECT ?,?,?,?,? WHERE changes()=1`)
          .bind(leaseId,data.returned_on,description,attachment,attachmentName)
      ]);
      if (!result.meta.changes) return send({error:'वापसी दर्ज नहीं हुई। इस दुकान का शुरुआती बकाया और अंतिम माह तक का पूरा किराया जमा होना चाहिए। वापसी की तारीख, आगे के माह का भुगतान और मौजूदा वापसी रिकॉर्ड भी जाँचें।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'end-lease') {
      const active = await db.prepare('SELECT deposit,deposit_returned_on FROM leases WHERE id=? AND end_month IS NULL').bind(data.id).first();
      if (active?.deposit>0 && !active.deposit_returned_on) return send({error:'पहले सुरक्षा राशि की वापसी दर्ज करें।'},409);
      if (!monthValid(data.end_month)) return send({error:'किराये का अंतिम महीना चुनें।'},400);
      const result = await db.prepare(`UPDATE leases SET end_month=?1 WHERE id=?2 AND end_month IS NULL AND start_month<=?1
        AND (deposit=0 OR deposit_returned_on IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM payments WHERE lease_id=leases.id AND month!='opening' AND month>?1)
        ${leasePaidThrough('?1')}`)
        .bind(data.end_month,data.id).run();
      if (!result.meta.changes) return send({error:'आवंटन बंद नहीं हुआ। इस दुकान का शुरुआती बकाया और अंतिम माह तक का पूरा किराया जमा करें। अंतिम माह शुरुआती माह या दर्ज भुगतान के माह से पहले नहीं हो सकता।'},409);
      return send({ok:true});
    }
    if (method === 'POST' && route === 'edit-receipt') {
      const id = text(data.id);
      const receiptNumber = typeof data.receipt_number==='string' ? data.receipt_number.trim() : '';
      const transactionId = typeof data.transaction_id==='string' ? data.transaction_id.trim() : '';
      const requested = data.items;
      if (!id || receiptNumber.length>60 || !dateValid(data.paid_on) || data.paid_on>day() ||
          !(['Cash','UPI','Bank Transfer','Cheque'].includes(data.method)||isAdditionalPayuMethod(data.method)) ||
          ((data.method==='UPI'||isAdditionalPayuMethod(data.method)) && (!transactionId || transactionId.length>100)) ||
          !Array.isArray(requested) || !requested.length || requested.length>1200 ||
          requested.some(item=>!item || !validAmount(item.amount))) {
        return send({error:'रसीद की राशि, तारीख और भुगतान का विवरण जाँचें।'},400);
      }
      await ensureReceiptEditColumns(db);
      const {results:original} = await db.prepare(`SELECT id,lease_id,month,edit_revision,method,transaction_id FROM payments
        WHERE receipt_group=? OR (receipt_group IS NULL AND id=?)`).bind(id,id).all();
      const anchor = original.find(item=>item.id===id);
      if (!anchor) return send({error:'रसीद नहीं मिली।'},404);
      if ((isAdditionalPayuMethod(anchor.method)||isAdditionalPayuMethod(data.method)) && (data.method!==anchor.method||transactionId!==anchor.transaction_id)) return send({error:'सत्यापित PayU भुगतान का तरीका या संदर्भ नहीं बदला जा सकता।'},409);

      const conflict = () => send({error:'रसीद बदल चुकी है। पेज रीफ़्रेश करके फिर संपादित करें।'},409);
      let items = requested;
      if (Object.hasOwn(data,'edit_revision')) {
        if (data.edit_revision!==anchor.edit_revision) return conflict();
      } else {
        // Older clients send an amount for each existing line instead of new allocations.
        const byId = new Map(original.map(item=>[item.id,item]));
        if (requested.length!==byId.size || new Set(requested.map(item=>item.id)).size!==byId.size ||
            requested.some(item=>!byId.has(item.id))) return conflict();
        items = requested.map(item=>({...byId.get(item.id),amount:item.amount}))
          .sort((a,b)=>Number(b.id===id)-Number(a.id===id));
      }
      if (items.some(item=>typeof item.lease_id!=='string' || !item.lease_id || typeof item.month!=='string' ||
          (item.month!=='opening' && !monthValid(item.month))) ||
          new Set(items.map(item=>JSON.stringify([item.lease_id,item.month]))).size!==items.length) {
        return send({error:'हर दुकान और महीने के लिए एक ही सही राशि दर्ज करें।'},400);
      }
      const allocations = items.map(({lease_id,month,amount},index)=>({id:index?crypto.randomUUID():id,lease_id,month,amount}));
      const revision = crypto.randomUUID();
      const result = await db.batch([
        db.prepare(`WITH requested AS (
          SELECT key AS position, json_extract(value,'$.id') AS id, json_extract(value,'$.lease_id') AS lease_id,
            json_extract(value,'$.month') AS month, json_extract(value,'$.amount') AS amount
          FROM json_each(?)
        ), receipt AS MATERIALIZED (
          SELECT id FROM payments WHERE receipt_group=? OR (receipt_group IS NULL AND id=?)
        ), payable AS (
          SELECT requested.* FROM requested JOIN leases ON leases.id=requested.lease_id
          JOIN leases AS anchor ON anchor.id=?
          WHERE (leases.id=anchor.id OR leases.tenant_id=anchor.tenant_id)
            AND (requested.month='opening' OR (leases.start_month<=requested.month AND
              (leases.end_month IS NULL OR leases.end_month>=requested.month)))
            AND requested.amount<=CASE WHEN requested.month='opening' THEN leases.opening ELSE leases.rent END -
              COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.lease_id=requested.lease_id
                AND p.month=requested.month AND p.id NOT IN (SELECT id FROM receipt)),0)
        )
        INSERT INTO payments (id,lease_id,month,amount,method,paid_on,transaction_id,receipt_number,receipt_group,edited_at,edit_revision)
        SELECT id,lease_id,month,amount,?,?,?,CASE WHEN position=0 THEN ? END,?,
          CASE WHEN position=0 THEN ? END, CASE WHEN position=0 THEN ? END
        FROM payable WHERE (SELECT COUNT(*) FROM payable)=(SELECT COUNT(*) FROM requested)
          AND EXISTS(SELECT 1 FROM payments WHERE id=? AND edit_revision IS ?)
        ON CONFLICT(id) DO UPDATE SET lease_id=excluded.lease_id,month=excluded.month,amount=excluded.amount,
          method=excluded.method,paid_on=excluded.paid_on,transaction_id=excluded.transaction_id,
          receipt_number=excluded.receipt_number,receipt_group=excluded.receipt_group,
          edited_at=excluded.edited_at,edit_revision=excluded.edit_revision`).bind(
          JSON.stringify(allocations),id,id,items[0].lease_id,data.method,data.paid_on,
          (data.method==='UPI'||isAdditionalPayuMethod(data.method))?transactionId:null,receiptNumber||null,id,new Date().toISOString(),revision,id,anchor.edit_revision),
        // The new revision exists only if validation and the replacement write succeeded in this batch.
        db.prepare(`DELETE FROM payments WHERE receipt_group=?
          AND id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))
          AND EXISTS(SELECT 1 FROM payments WHERE id=? AND edit_revision=?)`)
          .bind(id,JSON.stringify(allocations),id,revision)
      ]);
      if (!result[0].meta.changes) {
        const current = await db.prepare('SELECT edit_revision FROM payments WHERE id=?').bind(id).first();
        if (!current || current.edit_revision!==anchor.edit_revision) return conflict();
        return send({error:'दुकान, किरायेदारी का महीना और बाकी किराये की राशि जाँचें।'},409);
      }
      return send({ok:true});
    }
    if (method === 'POST' && route === 'payments') {
      const receiptNumber = typeof data.receipt_number==='string' ? data.receipt_number.trim() : '';
      if (!receiptNumber || receiptNumber.length>60) {
        return send({error:'रसीद नंबर दर्ज करें (अधिकतम 60 अक्षर)।'},400);
      }
      const transactionId = typeof data.transaction_id==='string' ? data.transaction_id.trim() : '';
      if (data.method==='UPI' && (!transactionId || transactionId.length>100)) {
        return send({error:'यूपीआई भुगतान के लिए ट्रांज़ैक्शन आईडी दर्ज करें (अधिकतम 100 अक्षर)।'},400);
      }
      const rawItems = data.items ?? [{month:data.month,amount:data.amount}];
      const items = Array.isArray(rawItems) ? rawItems.map(item=>item && ({
        lease_id:item.lease_id ?? data.lease_id, month:item.month, amount:item.amount
      })) : null;
      if (!Array.isArray(items) || !items.length || items.length>1200 ||
          items.some(item=>!item || typeof item.lease_id!=='string' || !item.lease_id || typeof item.month!=='string' ||
            (item.month!=='opening' && !monthValid(item.month)) || !validAmount(item.amount)) ||
          new Set(items.map(item=>JSON.stringify([item.lease_id,item.month]))).size!==items.length ||
          !['Cash','UPI'].includes(data.method) ||
          !dateValid(data.paid_on) || data.paid_on > day() || !/^[a-f0-9-]{36}$/.test(data.id)) {
        return send({error:'सही राशि, भुगतान की तारीख और तरीका दर्ज करें।'},400);
      }
      if (await db.prepare('SELECT id FROM payments WHERE id=?').bind(data.id).first()) return send({ok:true});
      const allocations = items.map((item,index)=>({...item,id:index?crypto.randomUUID():data.id}));
      const result = await db.prepare(`WITH requested AS (
        SELECT key AS position, json_extract(value,'$.id') AS id,
          json_extract(value,'$.lease_id') AS lease_id,
          json_extract(value,'$.month') AS month, json_extract(value,'$.amount') AS amount
        FROM json_each(?)
      ), payable AS (
        SELECT requested.* FROM requested JOIN leases ON leases.id=requested.lease_id
        JOIN leases AS anchor ON anchor.id=?
        WHERE (leases.id=anchor.id OR leases.tenant_id=anchor.tenant_id)
          AND (requested.month='opening' OR (leases.start_month<=requested.month AND (leases.end_month IS NULL OR leases.end_month>=requested.month)))
          AND (CASE WHEN requested.month='opening' THEN leases.opening ELSE leases.rent END) -
              COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.lease_id=leases.id AND p.month=requested.month),0)>=requested.amount
      )
      INSERT INTO payments (id,lease_id,month,amount,method,paid_on,transaction_id,receipt_number,receipt_group)
      SELECT id,lease_id,month,amount,?,?,?,CASE WHEN position=0 THEN ? END,?
      FROM payable WHERE (SELECT count(*) FROM payable)=(SELECT count(*) FROM requested)
        AND NOT EXISTS (SELECT 1 FROM payments WHERE id=?)`).bind(JSON.stringify(allocations),items[0].lease_id,
          data.method,data.paid_on,data.method==='UPI'?transactionId:null,receiptNumber,data.id,data.id).run();
      if (!result.meta.changes && !await db.prepare('SELECT id FROM payments WHERE id=?').bind(data.id).first()) {
        return send({error:'राशि बाकी किराये से अधिक है या चुना हुआ महीना किरायेदारी की अवधि से बाहर है।'},409);
      }
      return send({ok:true});
    }
    return send({error:'पेज नहीं मिला।'},404);
  } catch (error) {
    if (String(error).includes('Cloudflare का ADMIN_PASSWORD secret सेट करें।')) return send({error:'Cloudflare में ADMIN_PASSWORD secret सेट करें।'},503);
    if (String(error).includes('UNIQUE constraint failed: shops.code')) return send({error:'यह दुकान नंबर पहले से दर्ज है।'},409);
    if (/UNIQUE constraint failed: payments\.receipt_number|payments_receipt_number_unique/.test(String(error))) {
      return send({error:'यह रसीद नंबर पहले से दर्ज है। दूसरा नंबर डालें।'},409);
    }
    if (route==='shop-backup' && /Google Drive/.test(String(error))) return send({error:error.message},502);
    console.error('Shop API request failed', route, error.name);
    return send({error:'काम पूरा नहीं हो सका। कृपया फिर कोशिश करें।'},500);
  }
}
