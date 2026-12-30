// Date boundaries use the date of receipt or spending, inclusive.
export function expenditurePeriod(year,month,today) {
  if (!/^202[6-9]$|^2030$/.test(year??'') || !/^(all|0[1-9]|1[0-2])$/.test(month??'')) return null;
  const yearStart=year+'-01-01';
  const from=month==='all'?yearStart:year+'-'+month+'-01';
  const to=month==='all'?year+'-12-31':
    new Date(Date.UTC(Number(year),Number(month),0)).toISOString().slice(0,10);
  return {from,to,yearStart,cutoff:to<today?to:today};
}
export async function bazaarExpenditurePeriod(db,period) {
  const {from,yearStart,cutoff}=period;
  const result=await db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN entries.entry_date>=? AND row.section<>'expense' THEN entries.paise ELSE 0 END),0) AS collected,
    COALESCE(SUM(CASE WHEN entries.entry_date>=? AND row.section='expense' THEN -entries.paise ELSE 0 END),0) AS expense,
    COALESCE(SUM(CASE WHEN entries.entry_date>=? AND row.section='expense' THEN -entries.paise ELSE 0 END),0) AS yearExpense,
    COALESCE(SUM(entries.paise),0) AS netToDate
    FROM bazaar_daily_entries AS entries JOIN bazaar_register AS row ON row.id=entries.row_id
    WHERE row.section NOT LIKE 'deleted:%' AND entries.entry_date<=?`)
    .bind(from,from,yearStart,cutoff).first();
  return {...period,...result};
}
