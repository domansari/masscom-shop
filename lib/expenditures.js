export const expenditureSql = `CREATE TABLE IF NOT EXISTS expenditures (
  id TEXT PRIMARY KEY,
  spent_on TEXT NOT NULL,
  category TEXT NOT NULL,
  entry_type TEXT NOT NULL DEFAULT 'expense',
  description TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  method TEXT NOT NULL,
  reference TEXT,
  revision TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  voided_at TEXT,
  void_reason TEXT
)`;
export async function ensureExpenditures(db) {
  await db.batch([
    db.prepare(expenditureSql),
    db.prepare('CREATE INDEX IF NOT EXISTS expenditures_date ON expenditures(spent_on DESC)')
  ]);
  const hasEntryType=async()=>((await db.prepare('PRAGMA table_info(expenditures)').all()).results||[]).some(c=>c.name==='entry_type');
  if (!await hasEntryType()) {
    try { await db.prepare("ALTER TABLE expenditures ADD COLUMN entry_type TEXT NOT NULL DEFAULT 'expense'").run(); }
    catch (error) { if (!await hasEntryType()) throw error; }
  }
  const oldCategory='व्यक्तिगत खर्च दाम';
  const existing=await db.prepare("SELECT 1 FROM expenditures WHERE category=? AND entry_type='expense' LIMIT 1").bind(oldCategory).first();
  if (existing) await db.prepare("UPDATE expenditures SET category=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), revision=lower(hex(randomblob(16))) WHERE category=? AND entry_type='expense'")
    .bind('व्यक्तिगत खर्च डॉम',oldCategory).run();
}
export async function expenditureRoute(db, method, data, {today, verify, send}) {
  if (method !== 'POST') return send({error:'अनुरोध स्वीकार नहीं किया गया।'},405);
  const clean=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
  const id=clean(data.id,80);
  if (data.action==='void') {
    const reason=clean(data.reason,500);
    if (!id || !reason) return send({error:'रद्द करने का कारण दर्ज करें।'},400);
    const failure=await verify(data.password);
    if (failure) return failure;
    const now=new Date().toISOString();
    const result=await db.prepare('UPDATE expenditures SET voided_at=?,void_reason=?,updated_at=?,revision=? WHERE id=? AND revision=? AND voided_at IS NULL')
      .bind(now,reason,now,crypto.randomUUID(),id,clean(data.revision,80)).run();
    if (!result.meta.changes) return send({error:'रिकॉर्ड बदल गया है। दोबारा खोलें।'},409);
    return send({ok:true});
  }
  if (data.action!=='save') return send({error:'अनुरोध अमान्य है।'},400);
  const entryType=data.entry_type??'expense';
  if (!['expense','home_transfer'].includes(entryType)) return send({error:'रिकॉर्ड का प्रकार अमान्य है।'},400);
  const homeCategory='ट्रांसफर टू होम';
  const spent=clean(data.spent_on,10), categoryInput=entryType==='home_transfer'?homeCategory:clean(data.category,80),
    category=categoryInput==='व्यक्तिगत खर्च दाम'?'व्यक्तिगत खर्च डॉम':categoryInput, description=clean(data.description,500);
  const methodName=clean(data.method,30), reference=clean(data.reference,120);
  const validDate=/^\d{4}-\d{2}-\d{2}$/.test(spent) && Number.isFinite(Date.parse(spent)) &&
    new Date(spent).toISOString().slice(0,10)===spent && spent<=today;
  if (!validDate || !category || (entryType==='expense' && category===homeCategory) || !description || !Number.isSafeInteger(data.amount) ||
    data.amount<1 || data.amount>10000000000 || !['Cash','UPI','Bank Transfer','Cheque','Other'].includes(methodName) ||
    (entryType==='home_transfer' && !['Cash','UPI','Bank Transfer'].includes(methodName)))
    return send({error:'तारीख, श्रेणी, राशि, भुगतान माध्यम और विवरण सही दर्ज करें।'},400);
  const now=new Date().toISOString(), revision=crypto.randomUUID();
  if (id) {
    const result=await db.prepare('UPDATE expenditures SET spent_on=?,category=?,description=?,amount=?,method=?,reference=?,updated_at=?,revision=? WHERE id=? AND revision=? AND entry_type=? AND voided_at IS NULL')
      .bind(spent,category,description,data.amount,methodName,reference||null,now,revision,id,clean(data.revision,80),entryType).run();
    if (!result.meta.changes) return send({error:'रिकॉर्ड बदल गया है। दोबारा खोलें।'},409);
  } else {
    await db.prepare('INSERT INTO expenditures (id,spent_on,category,description,amount,method,reference,revision,created_at,updated_at,entry_type) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(),spent,category,description,data.amount,methodName,reference||null,revision,now,now,entryType).run();
  }
  return send({ok:true});
}
