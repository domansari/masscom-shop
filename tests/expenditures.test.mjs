import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ensureExpenditures,expenditureRoute} from '../lib/expenditures.js';

function fixture() {
  const sqlite=new DatabaseSync(':memory:');
  const db={
    prepare(sql) {
      let args=[];
      return {
        bind(...values){args=values;return this;},
        async run(){return {meta:sqlite.prepare(sql).run(...args)};},
        async all(){return {results:sqlite.prepare(sql).all(...args)};}
      };
    },
    async batch(statements){return Promise.all(statements.map(s=>s.run()));}
  };
  return {db,sqlite};
}
test('expense records validate, edit with revisions and retain void history',async()=>{
  const {db,sqlite}=fixture();
  try {
    await ensureExpenditures(db);
    const options={today:'2026-12-30',send:(body,status=200)=>({body,status}),verify:async p=>p==='secret'?null:{status:401}};
    const call=data=>expenditureRoute(db,'POST',data,options);
    const valid={action:'save',spent_on:'2026-12-30',category:'Electricity',description:'Meter bill',amount:12345,method:'UPI'};
    assert.equal((await call({...valid,spent_on:'2026-02-31'})).status,400);
    assert.equal((await call({...valid,spent_on:'2026-12-31'})).status,400);
    assert.equal((await call({...valid,amount:-1})).status,400);
    assert.equal((await call(valid)).status,200);
    const row=()=>sqlite.prepare('SELECT * FROM expenditures').get();
    const original=row();
    assert.equal(original.amount,12345);
    assert.equal((await call({...valid,id:original.id,revision:original.revision,amount:20000})).status,200);
    assert.equal((await call({...valid,id:original.id,revision:original.revision})).status,409);
    const current=row();
    const voidRequest={action:'void',id:current.id,revision:current.revision,reason:'Duplicate'};
    assert.equal((await call({...voidRequest,password:'wrong'})).status,401);
    assert.equal((await call({...voidRequest,password:'secret'})).status,200);
    assert.equal(row().void_reason,'Duplicate');
    assert.ok(row().voided_at);
    assert.equal((await call({...valid,id:current.id,revision:row().revision})).status,409);
  } finally {sqlite.close();}
});

test('home transfers use a fixed category and cannot be changed into expenses',async()=>{
  const {db,sqlite}=fixture();
  try {
    await ensureExpenditures(db);
    const options={today:'2026-12-30',send:(body,status=200)=>({body,status}),verify:async()=>null};
    const call=data=>expenditureRoute(db,'POST',data,options);
    const transfer={action:'save',entry_type:'home_transfer',spent_on:'2026-12-30',description:'घर भेजे',amount:25000,method:'UPI'};
    assert.equal((await call({...transfer,method:'Cheque'})).status,400);
    assert.equal((await call(transfer)).status,200);
    const row=sqlite.prepare('SELECT * FROM expenditures').get();
    assert.equal(row.entry_type,'home_transfer');
    assert.equal(row.category,'ट्रांसफर टू होम');
    assert.equal((await call({...transfer,id:row.id,revision:row.revision,amount:30000})).status,200);
    const edited=sqlite.prepare('SELECT * FROM expenditures').get();
    assert.equal(edited.amount,30000);
    assert.equal((await call({...transfer,entry_type:'expense',category:'अन्य',id:row.id,revision:edited.revision})).status,409);
    assert.equal((await call({...transfer,entry_type:'expense',category:'ट्रांसफर टू होम'})).status,400);
  } finally {sqlite.close();}
});
test('existing expense records get the default type on migration',async()=>{
  const {db,sqlite}=fixture();
  try {
    await ensureExpenditures(db);
    const options={today:'2026-12-30',send:(body,status=200)=>({body,status}),verify:async()=>null};
    await expenditureRoute(db,'POST',{action:'save',spent_on:'2026-12-29',category:'बिजली',description:'Bill',amount:100,method:'Cash'},options);
    sqlite.exec('ALTER TABLE expenditures DROP COLUMN entry_type');
    await ensureExpenditures(db);
    assert.equal(sqlite.prepare('SELECT entry_type FROM expenditures').get().entry_type,'expense');
    await ensureExpenditures(db);
  } finally {sqlite.close();}
});
