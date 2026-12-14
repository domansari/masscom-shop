import test from "node:test";
import assert from "node:assert/strict";
import {nightlyDriveUpload,runNightly} from "../lib/nightly-drive.js";
const file={id:"nightly-file",name:"Auto.json",appProperties:{app:"example",backupMode:"nightly-v1"}};
const base={token:"test",backup:{rows:[{id:1}]},name:"Auto.json",parent:"appDataFolder",space:"appDataFolder",properties:{app:"example"}};
const location="https://www.googleapis.com/upload/drive/v3/files?upload_id=test";
function mock(files,failUpload=false){const calls=[];return {calls,fetcher:async(url,opt)=>{
  calls.push({url,method:opt.method||"GET",body:opt.body});
  if(calls.length===1)return Response.json({files});
  if(calls.length===2)return new Response(null,{headers:{Location:location}});
  return failUpload?new Response(null,{status:500}):Response.json({id:file.id,name:file.name});
}}}
test("first run creates only tagged nightly file",async()=>{const m=mock([]);await nightlyDriveUpload({...base,fetcher:m.fetcher});
  assert.equal(m.calls[1].method,"POST");const q=new URL(m.calls[0].url).searchParams;assert.equal(q.get("spaces"),"appDataFolder");assert.match(q.get("q"),/nightly-v1/);
  assert.deepEqual(JSON.parse(m.calls[1].body).parents,["appDataFolder"]);assert.equal(JSON.parse(m.calls[1].body).appProperties.backupMode,"nightly-v1");
});
test("second run updates same tagged file",async()=>{const m=mock([file]);await nightlyDriveUpload({...base,fetcher:m.fetcher});
  assert.equal(m.calls[1].method,"PATCH");assert.match(m.calls[1].url,/nightly-file/);assert.equal(JSON.parse(m.calls[1].body).parents,undefined);assert.ok(m.calls.every(x=>x.method!=="DELETE"));
});
test("manual file and duplicate candidates are never overwritten",async()=>{for(const files of [[{...file,appProperties:{app:"example"}}],[file,file]]){const m=mock(files);await assert.rejects(nightlyDriveUpload({...base,fetcher:m.fetcher}));assert.equal(m.calls.length,1)}});
test("failed upload does not delete previous file",async()=>{const m=mock([file],true);await assert.rejects(nightlyDriveUpload({...base,fetcher:m.fetcher}),/did not complete/);assert.ok(m.calls.every(x=>x.method!=="DELETE"))});
test("disabled worker never reads database",async()=>{assert.deepEqual(await runNightly({},null,()=>{throw Error("unexpected")}),{enabled:false})});
