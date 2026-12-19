'use strict';
// D732 candidate: dedicated, scoped HTTPS receiver. No V1 paths or writes.
const crypto=require('node:crypto');
const policy=require('./policy.cjs');
const BASE='/api/internal/radius/d732/';
const NAS='razafi-pool-4', PEER='10.200.0.4', CLIENT='razafi_mikrotik_vpn';
const allowed=new Set('User-Name username NAS-Identifier nas_id Calling-Station-Id calling_station_id Acct-Session-Id acct_session_id Class Acct-Status-Type acct_status_type Acct-Input-Octets acct_input_octets Acct-Input-Gigawords acct_input_gigawords Acct-Output-Octets acct_output_octets Acct-Output-Gigawords acct_output_gigawords Event-Timestamp event_timestamp Acct-Delay-Time acct_delay_time Acct-Session-Time acct_session_time Tmp-String-1 Tmp-String-2'.split(' '));
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const str=x=>JSON.stringify(x).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
function canonical(x,depth=0){
 if(depth>5)throw Error('shape');
 if(typeof x==='string')return str(x);
 if(x===null||typeof x==='boolean'||Number.isSafeInteger(x))return JSON.stringify(x);
 if(Array.isArray(x))return '['+x.map(v=>canonical(v,depth+1)).join(',')+']';
 if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>str(k)+':'+canonical(x[k],depth+1)).join(',')+'}';
 throw Error('shape');
}
function scalar(x){
 if(x&&typeof x==='object'&&!Array.isArray(x)){
   if(!Object.hasOwn(x,'value')||Object.keys(x).some(k=>!['value','type','op'].includes(k))||['type','op'].some(k=>Object.hasOwn(x,k)&&(typeof x[k]!=='string'||x[k].length>64)))throw Error('shape');
   x=x.value;
 }
 if(Array.isArray(x)){if(x.length!==1)throw Error('shape');x=x[0];}
 if(typeof x!=='string'&&!Number.isSafeInteger(x))throw Error('shape');
 if(String(x).length>512)throw Error('shape');
 return x;
}
function cfg(env){
 if(env.RAZAFI_D732_WITNESS!=='MANANJARY_SHADOW'||env.RAZAFI_ACCOUNTING_D79!=='OFF'||env.RAZAFI_ACCOUNTING_D718_MODE!=='MANANJARY_SHADOW')return null;
 try{
 const rawScope=env.RAZAFI_D718_SCOPE_JSON;
 if(typeof rawScope!=='string'||rawScope.length>2048)return null;
 const inner=rawScope.startsWith("'")&&rawScope.endsWith("'")?rawScope.slice(1,-1):rawScope;
 const s=JSON.parse(inner), key=env.RAZAFI_D732_WITNESS_KEY, epoch=env.RAZAFI_D732_EPOCH;
 if(JSON.stringify(s)!==inner)return null; // exactly the qualified D728 scope parser
 if(!s||Object.keys(s).sort().join(',')!=='code,mac,nas,voucherId'||!uuid(s.voucherId)||s.nas!==NAS||typeof s.mac!=='string'||!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(s.mac)||typeof s.code!=='string'||!/^[A-Za-z0-9_.:@+-]{1,128}$/.test(s.code)||!hex(key)||!uuid(epoch)||key===env.RAZAFI_D718_SHADOW_KEY||key===env.RADIUS_API_SECRET||key===env.RAZAFI_D722_SIGNING_KEY)return null;
 return {key,epoch,scope:{...s,nas:[NAS],enabled:true}};
 }catch{return null;}
}
function sig(key,path,epoch,ts,raw){return crypto.createHmac('sha256',Buffer.from(key,'hex')).update(JSON.stringify(['RAZAFI-D732-v1','POST',path,epoch,ts,sha(raw)])).digest('hex');}
function single(req,name){
 if(!Array.isArray(req.rawHeaders)||req.rawHeaders.length%2)return null;
 let hits=[];for(let i=0;i<req.rawHeaders.length;i+=2){if(req.rawHeaders[i].toLowerCase()===name)hits.push(req.rawHeaders[i+1]);}
 return hits.length===1&&hits[0]===req.headers[name]?hits[0]:null;
}
function prelim(req,c,now){
 const path=req.originalUrl,ts=single(req,'x-d732-time'),epoch=single(req,'x-d732-epoch'),mac=single(req,'x-d732-signature'),len=single(req,'content-length');
 if(!c||req.method!=='POST'||req.secure!==true||!['observe','raw','witness','seal','heartbeat'].some(p=>path===BASE+p)||
    req.headers['content-encoding']!==undefined||req.headers['transfer-encoding']!==undefined||
    single(req,'content-type')!=='application/json'||!/^\d{1,4}$/.test(len||'')||+len<1||+len>8192||
    !/^\d{10}$/.test(ts||'')||Math.abs(now-Number(ts))>15||epoch!==c.epoch||!hex(mac))return null;
 return {path,ts,epoch,mac,len:+len};
}
function packet(req,c,now){
 const h=prelim(req,c,now),raw=req.body;
 if(!h||!Buffer.isBuffer(raw)||raw.length!==h.len||!crypto.timingSafeEqual(Buffer.from(h.mac,'hex'),Buffer.from(sig(c.key,h.path,h.epoch,h.ts,raw),'hex')))throw Error('denied');
 const x=JSON.parse(raw.toString('utf8'));
 if(!x||Array.isArray(x)||typeof x!=='object'||canonical(x)!==raw.toString('ascii')||!raw.equals(Buffer.from(canonical(x),'ascii')))throw Error('canonical');
 const path=h.path.slice(BASE.length),common={p_epoch:c.epoch,p_voucher:c.scope.voucherId,p_code:c.scope.code,p_mac:c.scope.mac,p_path:path};
 if(path==='heartbeat'){
   if(canonical(x)!==canonical({source:NAS}))throw Error('heartbeat');
   return {...common,p_receipt:null,p_identity:null,p_raw:null,p_packet:null};
 }
 if(Object.keys(x).some(k=>!allowed.has(k)))throw Error('allowlist');
 for(const v of Object.values(x))scalar(v);
 const vector=scalar(x['Tmp-String-2']),received=scalar(x['Tmp-String-1']);
 if(typeof vector!=='string'||!/^0x[0-9a-f]{32}$/i.test(vector)||typeof received!=='string'||!/^\d{1,10}$/.test(received)||Number(received)>4294967295)throw Error('identity');
 const ident=sha(canonical(['rz-d717c2-receipt-v1',PEER,CLIENT,vector.toLowerCase(),String(Number(received))]));
 const id=Buffer.from(ident.slice(0,32),'hex');id[6]=(id[6]&15)|64;id[8]=(id[8]&63)|128;
 const z=id.toString('hex'),rid=[z.slice(0,8),z.slice(8,12),z.slice(12,16),z.slice(16,20),z.slice(20)].join('-');
 const norm=policy.accounting(x,{verified:true,peer:PEER,client:CLIENT},{mode:'MANANJARY_SHADOW',scopes:[c.scope]});
 if(!norm||norm.p_reason!==null||!['start','interim','stop'].includes(norm.p_status)||!norm.p_sid||!norm.p_unique||!norm.p_class_hex)throw Error('normalization');
 return {...common,p_receipt:rid,p_identity:ident,p_raw:raw.toString('ascii'),p_packet:norm};
}
function makeHandler(env,db,clock=()=>Math.floor(Date.now()/1000)){
 let inflight=0;
 return async function(req,res){
  const c=cfg(env);if(!c)return res.status(404).end();
  let p;try{p=packet(req,c,clock());}catch{return res.status(403).end();}
  if(inflight>=4)return res.status(503).end();
  inflight++;
  const ac=new AbortController();let timer,task;
  try{
   // Do not free the concurrency slot until the real RPC settles.
   task=Promise.resolve().then(()=>db(p,ac.signal)).finally(()=>{inflight--;});
   const out=await Promise.race([task,new Promise(resolve=>{timer=setTimeout(()=>{ac.abort();resolve(null)},2200)})]);
   if(out==='ok'&&!ac.signal.aborted)return res.status(204).end();
   if(out==='conflict')return res.status(409).end();
   return res.status(503).end();
  }catch{return res.status(503).end();}
  finally{clearTimeout(timer);}
 };
}
function register(app,express,rateLimit,env,db){
 // Dedicated limiter, not shared with existing customer/V1 API traffic.
 // OFF is checked before parsing; no key or request body retained while OFF.
 const guard=(req,res,next)=>cfg(env)?next():res.status(404).end();
 const limiter=rateLimit({windowMs:60000,max:600,standardHeaders:true,legacyHeaders:false});
 const pre=(req,res,next)=>prelim(req,cfg(env),Math.floor(Date.now()/1000))?next():res.status(403).end();
 const body=express.raw({type:'application/json',limit:8192,inflate:false});
 app.post(BASE+':path',guard,limiter,pre,body,makeHandler(env,db),(err,req,res,next)=>res.status(400).end());
}
module.exports={BASE,canonical,cfg,sig,packet,makeHandler,register};
