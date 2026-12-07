import {createServer} from 'node:http';
import {createReadStream,existsSync,mkdirSync,readdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve,extname,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {onRequest} from '../functions/api/[[route]].js';

const root=fileURLToPath(new URL('../',import.meta.url));
const publicRoot=resolve(root,'public');
const dataRoot=process.env.SHOP_DATA_DIR||join(process.env.LOCALAPPDATA,'MasscomShop','data');
const port=Number(process.env.SHOP_LOCAL_PORT||35071);
const address='http://127.0.0.1:'+port;
const hosts=new Set(['127.0.0.1:'+port,'localhost:'+port]);
mkdirSync(dataRoot,{recursive:true});
const sqlite=new DatabaseSync(join(dataRoot,'shop.sqlite'),{timeout:4000});
sqlite.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS shop_desktop_migrations (name TEXT PRIMARY KEY)');
const migrationFiles=['schema.sql',...readdirSync(join(root,'migrations')).filter(name=>name.endsWith('.sql')).sort().map(name=>'migrations/'+name)];
for (const name of migrationFiles) {
  if (sqlite.prepare('SELECT name FROM shop_desktop_migrations WHERE name=?').get(name)) continue;
  sqlite.exec('BEGIN IMMEDIATE');
  try {
    const sql=readFileSync(join(root,name),'utf8');
    sqlite.exec(name==='schema.sql'?sql.replace('CHECK(rent > 0)','CHECK(rent >= 0)'):sql);
    sqlite.prepare('INSERT INTO shop_desktop_migrations VALUES(?)').run(name);
    sqlite.exec('COMMIT');
  } catch(error) {
    sqlite.exec('ROLLBACK');
    throw error;
  }
}

function prepare(sql,values=[]) {
  const indexed=/\?\d+/.test(sql);
  const statement=()=>sqlite.prepare(indexed?sql.replace(/\?(\d+)/g,':shop_param_$1'):sql);
  const args=indexed?[Object.fromEntries(values.map((value,i)=>[':shop_param_'+(i+1),value]))]:values;
  const select=()=>({results:statement().all(...args),success:true,meta:{changes:0}});
  const run=()=>({results:[],success:true,meta:{changes:Number(statement().run(...args).changes)}});
  return {
    bind:(...parameters)=>prepare(sql,parameters),
    first:()=>statement().get(...args)??null,
    all:select,
    run,
    execute:()=>/^\s*(SELECT|PRAGMA)\b|\bRETURNING\b/i.test(sql)?select():run()
  };
}
const db={
  prepare,
  batch(statements){
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results=statements.map(statement=>statement.execute());
      sqlite.exec('COMMIT');
      return results;
    } catch(error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }
};
const env={SHOP_DB:db,SHOP_LOCAL_MODE:true,ADMIN_PASSWORD:process.env.SHOP_LOCAL_PASSWORD};
delete process.env.SHOP_LOCAL_PASSWORD;
const bootstrap=await onRequest({request:new Request(address+'/api/ledger'),env});
delete env.ADMIN_PASSWORD;
if (bootstrap.status!==401) {
  const error=await bootstrap.json();
  throw new Error('Offline initialization failed: '+error.error);
}
writeFileSync(join(dataRoot,'initialized'),'1');

const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.png':'image/png','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
const csp="default-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const browserOnly=new Set(['forgot-password','reset-password','send-rent-reminder','shop-drive-callback']);
const server=createServer(async (incoming,outgoing)=>{
  try {
    if (!hosts.has(incoming.headers.host) || ['cross-site','same-site'].includes(incoming.headers['sec-fetch-site'])&&incoming.method==='POST') {
      outgoing.writeHead(403).end();return;
    }
    const origin='http://'+incoming.headers.host;
    const url=new URL(incoming.url,origin);
    if (url.origin!==origin) {outgoing.writeHead(403).end();return;}
    if (url.pathname==='/__masscom_shop_local') {
      outgoing.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'}).end('masscom-shop-offline');return;
    }
    if (url.pathname.startsWith('/api/')) {
      const route=url.pathname.slice(5);
      if (browserOnly.has(route) || route.startsWith('whatsapp')) {
        outgoing.writeHead(503,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({error:'इस काम के लिए ऑनलाइन Shop ऐप खोलें।'}));return;
      }
      let body;
      if (incoming.method==='POST') {
        const chunks=[];let size=0;
        for await (const chunk of incoming) {
          size+=chunk.length;
          if (size>64*1024*1024) {outgoing.writeHead(413).end();return;}
          chunks.push(chunk);
        }
        body=Buffer.concat(chunks);
      }
      const request=new Request(url,{method:incoming.method,headers:incoming.headers,body});
      const response=await onRequest({request,env});
      outgoing.writeHead(response.status,Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    if (!['GET','HEAD'].includes(incoming.method)) {outgoing.writeHead(405).end();return;}
    const path=resolve(publicRoot,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
    if (!path.startsWith(publicRoot+sep)||!existsSync(path)||!statSync(path).isFile()||!types[extname(path)]) {
      outgoing.writeHead(404).end();return;
    }
    outgoing.writeHead(200,{'Content-Type':types[extname(path)],'Content-Security-Policy':csp,
      'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    if (incoming.method==='HEAD') outgoing.end();
    else createReadStream(path).pipe(outgoing);
  } catch(error) {
    console.error('Local Shop request failed',error.message);
    if (!outgoing.headersSent) outgoing.writeHead(500,{'Content-Type':'application/json; charset=utf-8'});
    outgoing.end(JSON.stringify({error:'लोकल ऐप का अनुरोध पूरा नहीं हुआ।'}));
  }
});
server.listen(port,'127.0.0.1',()=>console.log('Masscom Shop Offline '+address));
