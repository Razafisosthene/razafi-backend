'use strict';
// D737 bounded pilot adapter. OFF or absent is exact pass-through at call sites.
const D736=require('../accounting-d736/auth.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAC=/^([a-f0-9]{2}:){5}[a-f0-9]{2}$/;
const CODE=/^[A-Za-z0-9_.:@+-]{1,128}$/;
const CLASS=/^727a313a(?:3[0-9]|6[1-6]){32}$/;
function config(env){
 const mode=env.RAZAFI_D737_AUTHORITY;
 if(mode===undefined||mode===''||mode==='OFF')return null;
 if(mode!=='ON')throw Error('D737 invalid mode');
 let s;try{s=JSON.parse(env.RAZAFI_D737_SCOPE_JSON)}catch{throw Error('D737 invalid scope')}
 if(!s||Object.keys(s).sort().join(',')!=='code,mac,nas,voucherId'||
 typeof s.voucherId!=='string'||typeof s.code!=='string'||typeof s.mac!=='string'||!UUID.test(s.voucherId)||!CODE.test(s.code)||!MAC.test(s.mac)||s.nas!=='razafi-pool-4'||
 !D736.config(env))throw Error('D737 invalid scope');
 return Object.freeze(s);
}
function matches(s,code,id){return !!s&&(id===s.voucherId||(typeof code==='string'&&code.toLowerCase()===s.code.toLowerCase()))}
function exact(s,code,nas,mac){return !!s&&s.code===code&&s.nas===nas&&typeof mac==='string'&&mac.toLowerCase()===s.mac}
async function authorize(s,req,raw,secret,decision,reply,timeout,db,env=process.env){
 if(!s||decision.entity_id!==s.voucherId||!exact(s,decision.code,decision.nas_id,decision.client_mac)||
 decision.metadata?.bonus_v2!==false||decision.metadata?.is_cross_pool_roaming!==false||
 Object.hasOwn(reply,'reply:Class'))return null;
 let result=null;
 const issued=await D736.afterV1Accept(req,raw,secret,decision,reply,async(p,signal)=>{
  if(p.p_voucher!==s.voucherId||!exact(s,p.p_code,p.p_nas,p.p_mac)||p.p_roaming!==false)return null;
  const r=await db(p,signal);
  if(signal.aborted||r?.outcome!=='issued'||typeof r.class_hex!=='string'||!CLASS.test(r.class_hex)||
     typeof r.remaining_bytes!=='string'||!/^\d{1,10}$/.test(r.remaining_bytes)||
     !Number.isInteger(r.session_seconds)||r.session_seconds<1||r.session_seconds>180)return null;
  const limit=Number(r.remaining_bytes), original=reply['reply:Mikrotik-Total-Limit'];
  if(!Number.isSafeInteger(limit)||limit<1||limit>4294967295||!Number.isSafeInteger(original)||original<limit)return null;
  result=r;return r;
 },env);
 if(!result||issued?.['reply:Class']?.value?.[0]!=='0x'+result.class_hex)return null;
 const st=Math.min(timeout,result.session_seconds);
 if(!Number.isInteger(st)||st<1)return null;
 return {reply:{...issued,'reply:Mikrotik-Total-Limit':Number(result.remaining_bytes)},timeout:st};
}
function clip(x,n){return typeof x==='string'?x.slice(0,n):null}
async function accounting(s,p,db){
 if(!exact(s,p.code,p.nas,p.mac)||typeof p.sid!=='string'||!(/^[!-~]{1,128}$/).test(p.sid))return {};
 const kind=String(p.kind||'').toLowerCase();
 if(!['start','interim-update','stop'].includes(kind))return {};
 const meta={session_time:Number.isInteger(p.sessionTime)&&p.sessionTime>=0&&p.sessionTime<=2147483647?String(p.sessionTime):null,
 terminate_cause:clip(p.terminateCause,128),called_station_id:clip(p.calledStationId,128),
 framed_ip:clip(p.framedIp,64),host_ip:clip(p.mikrotikHostIp,64)};
 const ac=new AbortController();let timer;
 try{
  const r=await Promise.race([Promise.resolve().then(()=>db({p_voucher:s.voucherId,p_code:s.code,p_nas:s.nas,p_mac:s.mac,p_sid:p.sid,p_kind:kind,p_meta:meta},ac.signal)),
    new Promise(resolve=>{timer=setTimeout(()=>{ac.abort();resolve(null)},1400)})]);
  if(!ac.signal.aborted&&kind==='interim-update'&&['used','expired','blocked'].includes(r))return {'control:Tmp-Integer-0':1,'control:Tmp-String-0':r};
 }catch{}finally{clearTimeout(timer)}
 return {};
}
module.exports={config,matches,exact,authorize,accounting};
