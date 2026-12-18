// PayU Verify Payment returns the provider payment category in mode.
// Never infer a card or bank payment from the untrusted browser callback.
export const payuMethods=Object.freeze({UPI:'UPI',CC:'Credit Card',DC:'Debit Card',NB:'Net Banking',CASH:'Wallet',WALLET:'Wallet'});
export const onlineMethodLabels=Object.freeze({UPI:'यूपीआई','Credit Card':'क्रेडिट कार्ड','Debit Card':'डेबिट कार्ड','Net Banking':'नेट बैंकिंग',Wallet:'वॉलेट'});
export const standardCheckoutMethods='upi|creditcard|debitcard|netbanking|cashcard';
export function verifiedPayuMethod(mode){return Object.hasOwn(payuMethods,String(mode||'').toUpperCase())?payuMethods[String(mode).toUpperCase()]:null;}
export const isPayuMethod=method=>Object.hasOwn(onlineMethodLabels,method);
export const isAdditionalPayuMethod=method=>isPayuMethod(method)&&method!=='UPI';
const extra="'Credit Card','Debit Card','Net Banking','Wallet'";
const oldCheck=/CHECK\s*\(\s*method\s+IN\s*\(\s*'Cash'\s*,\s*'UPI'\s*,\s*'Bank Transfer'\s*,\s*'Cheque'\s*\)\s*\)/i;
const leadingTable=/^CREATE TABLE(?: IF NOT EXISTS)?\s+(?:"payments"|\[payments\]|`payments`|payments)\s*\(/i;
const expanded=sql=>['Credit Card','Debit Card','Net Banking','Wallet'].every(method=>sql.includes("'"+method+"'"));
const ensureSql="SELECT sql FROM sqlite_schema WHERE type='table' AND name='payments'";
// D1 batch is transactional. Copy every column, including receipt revisions, and
// preserve all explicit indexes and triggers. Refuse an unexpected table layout.
export async function ensureOnlinePaymentMethods(db){
 const table=await db.prepare(ensureSql).first(),sql=String(table?.sql||'');
 if(expanded(sql))return;
 if(!oldCheck.test(sql)||!leadingTable.test(sql))throw Error('Unsupported payments schema');
 const tableInfo=(await db.prepare('PRAGMA table_info(payments)').all()).results;
 const columns=tableInfo.map(c=>c.name);
 if(!columns.includes('transaction_id')||!columns.includes('receipt_number')||!columns.includes('receipt_group')||columns.some(c=>!/^[a-z_][a-z_0-9]*$/i.test(c)))throw Error('Unsupported payments columns');
 const objects=(await db.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name='payments' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name").all()).results;
 // Prevent deleting referenced records if a future schema added a foreign key.
 const tables=(await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name!='payments'").all()).results;
 for(const {name} of tables){
  if(!/^[a-z_][a-z_0-9]*$/i.test(name))throw Error('Unsupported schema table name');
  if((await db.prepare('PRAGMA foreign_key_list("'+name+'")').all()).results.some(f=>String(f.table).toLowerCase()==='payments'))throw Error('Payments schema has dependent records');
 }
 const list=columns.map(c=>'"'+c+'"').join(',');
 const replacement=sql.replace(leadingTable,'CREATE TABLE payu_payments_methods_new (').replace(oldCheck,"CHECK(method IN ('Cash','UPI','Bank Transfer','Cheque',"+extra+"))");
 try{
  await db.batch([replacement,'INSERT INTO payu_payments_methods_new ('+list+') SELECT '+list+' FROM payments ORDER BY rowid',
    'DROP TABLE payments','ALTER TABLE payu_payments_methods_new RENAME TO payments',...objects.map(o=>o.sql)].map(q=>db.prepare(q)));
 }catch(err){
  const after=await db.prepare(ensureSql).first();
  if(!expanded(String(after?.sql||'')))throw err;
 }
}
