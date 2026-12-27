'use strict';
// D736-B candidate: private shadow receiver; no V1 route or authority writes.
const crypto=require('node:crypto');
const {normalize,get}=require('./normalize.cjs');
const BASE='/api/internal/radius/d736/';
const paths=Object.freeze(['observe','raw','witness','seal','heartbeat']);
const allowed=new Set('User-Name username NAS-Identifier nas_id Calling-Station-Id calling_station_id Acct-Session-Id acct_session_id Class Acct-Status-Type acct_status_type Acct-Input-Octets acct_input_octets Acct-Input-Gigawords acct_input_gigawords Acct-Output-Octets acct_output_octets Acct-Output-Gigawords acct_output_gigawords Event-Timestamp event_timestamp Acct-Delay-Time acct_delay_time Acct-Session-Time acct_session_time Tmp-String-1 Tmp-String-2'.split(' '));
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const nasId=x=>typeof x==='string'&&/^razafi-pool-[1-9][0-9]{0,5}$/.test(x);
const ip=x=>typeof x==='string'&&x.split('.').length===4&&x.split('.').every(s=>/^(0|[1-9][0-9]{0,2})$/.test(s)&&Number(s)<=255);
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const quote=x=>JSON.stringify(x).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
function canonical(x,d=0){
 if(d>5)throw Error('shape');
 if(typeof x==='string')return quote(x);
 if(x===null||typeof x==='boolean'||Number.isSafeInteger(x))return JSON.stringify(x);
 if(Array.isArray(x))return '['+x.map(v=>canonical(v,d+1)).join(',')+']';
 if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>quote(k)+':'+canonical(x[k],d+1)).join(',')+'}';
 throw Error('shape');
}
function scalar(x){
 if(x&&typeof x==='object'&&!Array.isArray(x)){
  if(!Object.hasOwn(x,'value')||Object.keys(x).some(k=>!['value','type','op'].includes(k))||['type','op'].some(k=>Object.hasOwn(x,k)&&(typeof x[k]!=='string'||x[k].length>64)))throw Error('shape');
  x=x.value;
 }
 if(Array.isArray(x)){if(x.length!==1)throw Error('shape');x=x[0]}
 if(typeof x!=='string'&&!Number.isSafeInteger(x))throw Error('shape');
 if(String(x).length>512)throw Error('shape');return x;
}
function config(env){
 if(env.RAZAFI_D736_WITNESS!=='MULTIPOOL_SHADOW'||env.RAZAFI_ACCOUNTING_D79!=='OFF'||env.RAZAFI_ACCOUNTING_D718_MODE!=='OFF')return null;
 try{
  const raw=env.RAZAFI_D736_REGISTRY_JSON;if(typeof raw!=='string'||raw.length>131072)return null;
  const a=JSON.parse(raw);if(!Array.isArray(a)||a.length<1||a.length>128)return null;
  const keys=new Set([env.RADIUS_API_SECRET,env.RAZAFI_D718_SHADOW_KEY,env.RAZAFI_D732_WITNESS_KEY,env.RAZAFI_D722_SIGNING_KEY].filter(Boolean)), map=new Map(), peers=new Set(), pools=new Set(), epochs=new Set();
  for(const x of a){
   if(!x||Object.keys(x).sort().join(',')!=='epoch,keys,nas,peer,poolId'||!nasId(x.nas)||!ip(x.peer)||!uuid(x.poolId)||!uuid(x.epoch)||map.has(x.nas)||peers.has(x.peer)||pools.has(x.poolId)||epochs.has(x.epoch)||!x.keys||Object.keys(x.keys).sort().join(',')!==[...paths].sort().join(','))return null;
   for(const p of paths){const k=x.keys[p];if(!hex(k)||keys.has(k))return null;keys.add(k)}
   map.set(x.nas,Object.freeze({...x,keys:Object.freeze({...x.keys})}));peers.add(x.peer);pools.add(x.poolId);epochs.add(x.epoch);
  }
  return Object.freeze({get:n=>map.get(n)});
 }catch{return null}
}
function sig(key,path,epoch,nas,peer,ts,raw){
 return crypto.createHmac('sha256',Buffer.from(key,'hex')).update(['RAZAFI-D736-v1','POST',BASE+path,epoch,nas,peer,ts,sha(raw)].join('|'),'ascii').digest('hex');
}
function receipt(epoch,nas,peer,vector,received){
 const identity=sha(['RAZAFI-D736-RECEIPT-v1',epoch,nas,peer,vector.toLowerCase(),String(Number(received))].join('|'));
 const a=Buffer.from(identity.slice(0,32),'hex');a[6]=(a[6]&15)|64;a[8]=(a[8]&63)|128;
 const h=a.toString('hex');return {identity,id:[h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-')};
}
function single(req,name){
 if(!Array.isArray(req.rawHeaders)||req.rawHeaders.length%2)return null;
 let x=[];for(let i=0;i<req.rawHeaders.length;i+=2){if(req.rawHeaders[i].toLowerCase()===name)x.push(req.rawHeaders[i+1])}
 return x.length===1&&x[0]===req.headers[name]?x[0]:null;
}
function prelim(req,c,now){
 if(!c||req.method!=='POST'||req.secure!==true||!req.headers)return null;
 const nas=single(req,'x-d736-nas'),epoch=single(req,'x-d736-epoch'),ts=single(req,'x-d736-time'),signature=single(req,'x-d736-signature'),len=single(req,'content-length');
 const x=c.get(nas),path=paths.find(p=>req.originalUrl===BASE+p);
 if(!x||!path||epoch!==x.epoch||!hex(signature)||!/^\d{10}$/.test(ts||'')||Math.abs(now-Number(ts))>15||
 req.headers['content-encoding']!==undefined||req.headers['transfer-encoding']!==undefined||single(req,'content-type')!=='application/json'||!/^\d{1,4}$/.test(len||'')||+len<1||+len>8192)return null;
 return {x,path,epoch,ts,signature,len:+len};
}
function packet(req,c,now){
 const h=prelim(req,c,now),raw=req.body;
 if(!h||!Buffer.isBuffer(raw)||raw.length!==h.len||!crypto.timingSafeEqual(Buffer.from(h.signature,'hex'),Buffer.from(sig(h.x.keys[h.path],h.path,h.epoch,h.x.nas,h.x.peer,h.ts,raw),'hex')))throw Error('denied');
 const b=JSON.parse(raw.toString('utf8'));
 if(!b||Array.isArray(b)||typeof b!=='object'||!raw.equals(Buffer.from(canonical(b),'ascii')))throw Error('canonical');
 const p={p_epoch:h.epoch,p_nas:h.x.nas,p_peer:h.x.peer,p_path:h.path,p_ts:h.ts,p_signature:h.signature,p_raw:raw.toString('ascii'),p_packet:null};
 if(h.path==='heartbeat'){if(canonical(b)!==canonical({source:h.x.nas}))throw Error('heartbeat');return p}
 if(Object.keys(b).some(k=>!allowed.has(k)))throw Error('allowlist');
 for(const v of Object.values(b))scalar(v);
 const vector=scalar(b['Tmp-String-2']),received=scalar(b['Tmp-String-1']);
 if(typeof vector!=='string'||!/^0x[0-9a-f]{32}$/i.test(vector)||typeof received!=='string'||!/^\d{1,10}$/.test(received)||Number(received)>4294967295)throw Error('identity');
 const n=normalize(b);
 if(n.p_reason!==null||n.p_nas!==h.x.nas||!n.p_sid||!n.p_unique||!n.p_class_hex||!n.p_code||!n.p_mac||!n.p_status)throw Error('normalize');
 const r=receipt(h.epoch,h.x.nas,h.x.peer,vector,received);
 return {...p,p_packet:{...n,p_receipt:r.id,p_identity:r.identity}};
}
function makeHandler(env,db,clock=()=>Math.floor(Date.now()/1000)){
 const per=new Map();let all=0;
 return async(req,res)=>{
  const c=config(env);if(!c)return res.status(404).end();
  let p;try{p=packet(req,c,clock())}catch{return res.status(403).end()}
  const nas=p.p_nas;
  if(all>=16||(per.get(nas)||0)>=4)return res.status(503).end();
  all++;per.set(nas,(per.get(nas)||0)+1);
  let timer;const ac=new AbortController();
  try{
   const task=Promise.resolve().then(()=>db(p,ac.signal)).finally(()=>{all--;const v=per.get(nas)-1;if(v)per.set(nas,v);else per.delete(nas)});
   const r=await Promise.race([task,new Promise(resolve=>{timer=setTimeout(()=>{ac.abort();resolve(null)},2200)})]);
   if(r==='ok'&&!ac.signal.aborted)return res.status(204).end();
   if(r==='conflict')return res.status(409).end();
   if(r==='denied')return res.status(403).end();
   return res.status(503).end();
  }catch{return res.status(503).end()}finally{clearTimeout(timer)}
 };
}
function register(app,express,rateLimit,env,db){
 const guard=(req,res,next)=>config(env)?next():res.status(404).end();
 const limiter=rateLimit({windowMs:60000,max:1200,standardHeaders:true,legacyHeaders:false});
 const pre=(req,res,next)=>prelim(req,config(env),Math.floor(Date.now()/1000))?next():res.status(403).end();
 app.post(BASE+':path',guard,limiter,pre,express.raw({type:'application/json',limit:8192,inflate:false}),makeHandler(env,db),(err,req,res,next)=>res.status(400).end());
}
module.exports={BASE,paths,canonical,config,sig,receipt,packet,makeHandler,register};
