'use strict';
const crypto=require('node:crypto');
const remote=require('./remote.cjs');
const policy=require('./policy.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&!!a&&!!b&&Buffer.byteLength(a)===Buffer.byteLength(b)&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
function singleton(req,n){
 if(!req.headers||!Array.isArray(req.rawHeaders)||req.rawHeaders.length%2)return null;
 const a=[];for(let i=0;i<req.rawHeaders.length;i+=2)if(req.rawHeaders[i].toLowerCase()===n)a.push(req.rawHeaders[i+1]);
 return a.length===1&&a[0]===req.headers[n]?a[0]:null;
}
function config(env){
 if(env.RAZAFI_D736_AUTH!=='ON'||!remote.config(env))return null;
 try {
  const registry=JSON.parse(env.RAZAFI_D736_REGISTRY_JSON), auth=JSON.parse(env.RAZAFI_D736_AUTH_JSON);
  const ms=Number(env.RAZAFI_D736_AUTH_DEADLINE_MS);
  if(!Array.isArray(auth)||auth.length!==registry.length||!Number.isInteger(ms)||ms<1||ms>1500)return null;
  const keys=new Set([env.RADIUS_API_SECRET,env.SUPABASE_SERVICE_ROLE_KEY,env.RAZAFI_D718_SHADOW_KEY,env.RAZAFI_D732_WITNESS_KEY,env.RAZAFI_D722_SIGNING_KEY,...registry.flatMap(r=>Object.values(r.keys))].filter(Boolean));
  const byNas=new Map();
  for(const a of auth){
   if(!a||Object.keys(a).sort().join(',')!=='key,nas'||!hex(a.key)||keys.has(a.key)||byNas.has(a.nas))return null;
   const r=registry.find(x=>x.nas===a.nas);if(!r)return null;
   keys.add(a.key);byNas.set(a.nas,{...r,key:a.key});
  }
  return {byNas,ms,pools:policy.registry(registry.map(({nas,peer,poolId})=>({nas,peer,poolId,active:true,mode:'SHADOW'})))};
 }catch{return null}
}
function signature(key,epoch,nas,peer,ts,nonce,rawHash,attempt,code,mac){
 return crypto.createHmac('sha256',Buffer.from(key,'hex')).update(['RAZAFI-D736-AUTH-v1','POST','/api/radius/authorize',epoch,nas,peer,ts,nonce,rawHash,attempt,code,mac].join('|'),'utf8').digest('hex');
}
function proof(req,raw,secret,decision,reply,c,now){
 if(!c||req.secure!==true||req.method!=='POST'||req.originalUrl!=='/api/radius/authorize'||!Buffer.isBuffer(raw)||!raw.length||raw.length>65536||req.headers?.['content-encoding']!==undefined||singleton(req,'content-type')!=='application/json'||!same(singleton(req,'x-radius-secret'),secret))return null;
 const nas=singleton(req,'x-d736-nas'),epoch=singleton(req,'x-d736-epoch'),peer=singleton(req,'x-d736-peer'),client=singleton(req,'x-d736-client'),ts=singleton(req,'x-d736-auth-time'),nonce=singleton(req,'x-d736-auth-nonce'),sig=singleton(req,'x-d736-auth-signature');
 const r=c.byNas.get(nas);
 if(!r||epoch!==r.epoch||peer!==r.peer||client!=='razafi_mikrotik_vpn'||!/^\d{10}$/.test(ts||'')||Math.abs(now-Number(ts))>15||!/^[a-f0-9]{32}$/.test(nonce||'')||!hex(sig))return null;
 const b=JSON.parse(raw.toString('utf8'));const p=policy.issue(b,{verified:true,nas,peer,client},c.pools,'SHADOW',decision,reply);
 if(!p||!/^[A-Za-z0-9_.:@+-]{1,128}$/.test(p.p_code))return null;
 const rawHash=sha(raw);
 if(!same(sig,signature(r.key,epoch,nas,peer,ts,nonce,rawHash,p.p_attempt,p.p_code,p.p_mac)))return null;
 return {p_epoch:epoch,p_nas:nas,p_peer:peer,p_ts:ts,p_nonce:nonce,p_signature:sig,p_raw_sha:rawHash,p_attempt:p.p_attempt,p_voucher:p.p_uuid,p_code:p.p_code,p_mac:p.p_mac,p_home_pool:p.p_home_pool,p_target_pool:p.p_target_pool,p_roaming:p.p_roaming};
}
let all=0;const pending=new Map();
async function afterV1Accept(req,raw,secret,decision,reply,db,env=process.env,clock=()=>Math.floor(Date.now()/1000)){
 let c,p;try{c=config(env);p=proof(req,raw,secret,decision,reply,c,clock())}catch{return reply}
 if(!p||all>=16||(pending.get(p.p_nas)||0)>=4)return reply;
 all++;pending.set(p.p_nas,(pending.get(p.p_nas)||0)+1);
 const ac=new AbortController();let timer;
 try{
  const work=Promise.resolve().then(()=>db(p,ac.signal)).finally(()=>{all--;const n=pending.get(p.p_nas)-1;if(n)pending.set(p.p_nas,n);else pending.delete(p.p_nas)});
  const result=await Promise.race([work,new Promise(resolve=>{timer=setTimeout(()=>{ac.abort();resolve(null)},c.ms)})]);
  if(ac.signal.aborted||result?.outcome!=='issued'||typeof result.class_hex!=='string'||!/^727a313a(?:3[0-9]|6[1-6]){32}$/.test(result.class_hex))return reply;
  return {...reply,'reply:Class':{op:':=',value:['0x'+result.class_hex]}};
 }catch{return reply}finally{clearTimeout(timer)}
}
module.exports={config,signature,proof,afterV1Accept};
