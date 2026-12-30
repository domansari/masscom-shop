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
