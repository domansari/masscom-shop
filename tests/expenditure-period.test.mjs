import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {expenditurePeriod,bazaarExpenditurePeriod} from '../lib/expenditure-period.js';

test('periods include full months and cap future data at today',()=>{
  assert.deepEqual(expenditurePeriod('2028','02','2028-03-01'),{
    from:'2028-02-01',to:'2028-02-29',yearStart:'2028-01-01',cutoff:'2028-02-29'
  });
  assert.equal(expenditurePeriod('2030','all','2026-12-30').cutoff,'2026-12-30');
  assert.equal(expenditurePeriod('2025','all','2026-12-30'),null);
  assert.equal(expenditurePeriod('2026','13','2026-12-30'),null);
});
test('bazaar totals separate expenses, exclude deleted rows, and carry prior balances',async()=>{
  const sql=new DatabaseSync(':memory:');
  try {
    sql.exec(`CREATE TABLE bazaar_register(id INTEGER PRIMARY KEY,section TEXT);
      CREATE TABLE bazaar_daily_entries(entry_date TEXT,row_id INTEGER,paise INTEGER);
      INSERT INTO bazaar_register VALUES(1,'A'),(2,'expense'),(3,'deleted:A');
      INSERT INTO bazaar_daily_entries VALUES
      ('2025-12-30',1,100),('2026-04-01',1,200),('2026-04-02',2,-30),
      ('2026-05-01',1,400),('2026-05-02',2,-50),('2026-05-02',3,999),
      ('2026-06-01',1,500);`);
    const db={prepare(query){let args=[];return {bind(...v){args=v;return this;},async first(){return sql.prepare(query).get(...args);}};}};
    const may=await bazaarExpenditurePeriod(db,expenditurePeriod('2026','05','2026-06-15'));
    assert.equal(may.collected,400);assert.equal(may.expense,50);
    assert.equal(may.yearExpense,80);assert.equal(may.netToDate,620);
    const year=await bazaarExpenditurePeriod(db,expenditurePeriod('2026','all','2026-05-15'));
    assert.equal(year.collected,600);assert.equal(year.expense,80);assert.equal(year.netToDate,620);
    const future=await bazaarExpenditurePeriod(db,expenditurePeriod('2027','all','2026-05-15'));
    assert.equal(future.collected,0);assert.equal(future.yearExpense,0);assert.equal(future.netToDate,620);
  } finally {sql.close();}
});
