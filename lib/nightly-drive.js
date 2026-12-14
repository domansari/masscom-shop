// Server-only nightly backup. Never deletes or selects a manual backup.
const API="https://www.googleapis.com/drive/v3/files";
const UPLOAD="https://www.googleapis.com/upload/drive/v3/files";
const qstr=s=>"'"+String(s).replaceAll("\\","\\\\").replaceAll("'","\\'")+"'";
export async function nightlyDriveUpload({token,backup,name,parent,properties,space,fetcher=fetch,maxBytes=21_000_000}) {
  const headers={Authorization:"Bearer "+token};
  const bytes=new TextEncoder().encode(JSON.stringify(backup));
  if(!bytes.length||bytes.length>maxBytes) throw Error("Backup exceeds configured upload size");
  const tags={...properties,backupMode:"nightly-v1"};
  const filters=["trashed = false","name = "+qstr(name),...(space==="appDataFolder"?[]:[qstr(parent)+" in parents"]),
    ...Object.entries(tags).filter(([k])=>k!=="sha256").map(([k,v])=>"appProperties has { key="+qstr(k)+" and value="+qstr(v)+" }")];
  const params=new URLSearchParams({q:filters.join(" and "),fields:"nextPageToken,files(id,name,appProperties)",pageSize:"2"});
  if(space)params.set("spaces",space);
  const listed=await fetcher(API+"?"+params,{headers});
  if(!listed.ok)throw Error("Drive lookup failed: "+listed.status);
  const found=await listed.json(),files=found.files;
  if(!Array.isArray(files)||files.length>1||found.nextPageToken)throw Error("Ambiguous nightly backup; no files changed");
  const prior=files[0];
  if(prior&&(prior.name!==name||!prior.id||Object.entries(tags).filter(([k])=>k!=="sha256").some(([k,v])=>prior.appProperties?.[k]!==v)))throw Error("Nightly backup identity mismatch");
  const meta={name,appProperties:tags,...(!prior?{parents:[parent]}:{})};
  const url=UPLOAD+(prior?"/"+encodeURIComponent(prior.id):"")+"?uploadType=resumable&fields=id,name,modifiedTime";
  const start=await fetcher(url,{method:prior?"PATCH":"POST",headers:{...headers,"Content-Type":"application/json","X-Upload-Content-Type":"application/json","X-Upload-Content-Length":String(bytes.length)},body:JSON.stringify(meta)});
  const location=start.headers.get("Location");
  if(!start.ok||!location)throw Error("Drive upload initialization failed: "+start.status);
  const uploadURL=new URL(location);
  if(uploadURL.origin!=="https://www.googleapis.com"||!uploadURL.pathname.startsWith("/upload/drive/v3/files"))throw Error("Unexpected Drive upload destination");
  const done=await fetcher(location,{method:"PUT",headers:{...headers,"Content-Type":"application/json","Content-Range":"bytes 0-"+(bytes.length-1)+"/"+bytes.length},body:bytes});
  if(!done.ok)throw Error("Drive upload did not complete: "+done.status);
  const result=await done.json();
  if(!result.id||(prior&&result.id!==prior.id))throw Error("Drive did not confirm expected file");
  return result;
}
const schema="CREATE TABLE IF NOT EXISTS nightly_drive_backup (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), last_attempt_at TEXT, last_success_at TEXT, file_id TEXT, last_error TEXT, lock_until INTEGER NOT NULL DEFAULT 0)";
export async function nightlyStatus(db) {
  await db.prepare(schema).run();
  const row=await db.prepare("SELECT enabled,last_attempt_at,last_success_at,last_error FROM nightly_drive_backup WHERE id=1").first();
  return {enabled:row?.enabled===1,last_attempt_at:row?.last_attempt_at||null,last_success_at:row?.last_success_at||null,last_error:row?.last_error||null,time:"02:00 IST"};
}
export async function setNightlyEnabled(db,enabled) {
  if(typeof enabled!=="boolean")throw Error("Expected a boolean preference");
  await db.prepare(schema).run();
  await db.prepare("INSERT INTO nightly_drive_backup(id,enabled) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled").bind(enabled?1:0).run();
  return nightlyStatus(db);
}
export async function runNightly(env,db,job) {
  if(env.AUTO_BACKUP_ENABLED!=="true")return {enabled:false};
  if(!(await nightlyStatus(db)).enabled)return {enabled:false};
  const now=Date.now(), lease=now+30*60*1000;
  const lock=await db.prepare("UPDATE nightly_drive_backup SET lock_until=?,last_attempt_at=?,last_error=NULL WHERE id=1 AND enabled=1 AND lock_until<=?").bind(lease,new Date(now).toISOString(),now).run();
  if(!lock.meta?.changes)return {skipped:"already running"};
  try {
    const result=await job();
    await db.prepare("UPDATE nightly_drive_backup SET last_success_at=?,file_id=?,last_error=NULL,lock_until=0 WHERE id=1 AND lock_until=?").bind(new Date().toISOString(),result.id,lease).run();
    return {saved:true,id:result.id};
  } catch(e) {
    // Keep prior success timestamp and file ID. Never delete a previous file on failure.
    await db.prepare("UPDATE nightly_drive_backup SET last_error=?,lock_until=0 WHERE id=1 AND lock_until=?").bind(String(e?.message||"Backup failed").slice(0,300),lease).run();
    throw e;
  }
}
