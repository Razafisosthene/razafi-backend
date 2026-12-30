'use strict';
// Review only. Authoritative ownership lookup, then signed D736 issue.
const D736=require('../accounting-d736/auth.cjs');
const {authoritativeQuota}=require('./quota.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAC=/^([a-f0-9]{2}:){5}[a-f0-9]{2}$/;
const CLASS=/^727a313a(?:3[0-9]|6[1-6]){32}$/;
function config(env){
 const mode=env.RAZAFI_D738_AUTHORITY;
 if(mode===undefined||mode==='OFF')return null;
 if(mode!=='ON'||env.RAZAFI_D737_AUTHORITY!=='OFF'||!D736.config(env))throw Error('D738 invalid configuration');
 return Object.freeze({enabled:true});
}
async function lookup(c,code,id,db){
 if(!c)return {route:'v1'};
 if(typeof code!=='string'||!code.length||code.length>512)return {route:'hold'};
 let timer;const ac=new AbortController();
 try{
  const r=await Promise.race([Promise.resolve().then(()=>db({p_code:code,p_voucher:typeof id==='string'&&UUID.test(id)?id:null},ac.signal)),
    new Promise(resolve=>{timer=setTimeout(()=>{ac.abort();resolve(null)},1400)})]);
  if(ac.signal.aborted||!r)return {route:'hold'};
  if(r.route==='v1')return {route:'v1'};
  if(!['active','draining'].includes(r.route)||r.code!==code||!UUID.test(r.voucher_id)||!UUID.test(r.home_pool)||!MAC.test(r.mac)||!['finite','unlimited'].includes(r.quota_kind))return {route:'hold'};
  if(id!=null&&id!==r.voucher_id)return {route:'hold'};
  return Object.freeze({...r});
 }catch{return {route:'hold'}}finally{clearTimeout(timer)}
}
async function authorize(o,req,raw,secret,decision,reply,timeout,db,env=process.env){
 if(o?.route!=='active'||decision.entity_id!==o.voucher_id||decision.code!==o.code||decision.pool_id!==o.home_pool||
 typeof decision.client_mac!=='string'||decision.client_mac.toLowerCase()!==o.mac||decision.metadata?.bonus_v2!==false||Object.hasOwn(reply,'reply:Class'))return null;
 let result=null,encoded=null;
 const issued=await D736.afterV1Accept(req,raw,secret,decision,reply,async(p,signal)=>{
  if(p.p_voucher!==o.voucher_id||p.p_code!==o.code||p.p_mac!==o.mac||p.p_home_pool!==o.home_pool)return null;
  const r=await db(p,signal);
  if(signal.aborted||r?.outcome!=='issued'||typeof r.class_hex!=='string'||!CLASS.test(r.class_hex)||
   r.quota_kind!==o.quota_kind||!Number.isInteger(r.session_seconds)||r.session_seconds<1||r.session_seconds>180)return null;
  try{encoded=authoritativeQuota(reply,{kind:r.quota_kind,remaining:r.remaining_bytes})}catch{return null}
  result=r;return r;
 },env);
 if(!result||!encoded||issued?.['reply:Class']?.value?.[0]!=='0x'+result.class_hex)return null;
 const st=Math.min(timeout,result.session_seconds);if(!Number.isInteger(st)||st<1)return null;
 return {reply:{...encoded,'reply:Class':issued['reply:Class']},timeout:st};
}
function clip(x,n){return typeof x==='string'?x.slice(0,n):null}
async function accounting(o,p,db){
 if(!['active','draining'].includes(o?.route)||o.code!==p.code||typeof p.mac!=='string'||p.mac.toLowerCase()!==o.mac||
 typeof p.nas!=='string'||!/^razafi-pool-[1-9][0-9]{0,5}$/.test(p.nas)||typeof p.sid!=='string'||!(/^[!-~]{1,128}$/).test(p.sid))return null;
 const kind=String(p.kind||'').toLowerCase();if(!['start','interim-update','stop'].includes(kind))return null;
 const meta={session_time:Number.isInteger(p.sessionTime)&&p.sessionTime>=0&&p.sessionTime<=2147483647?String(p.sessionTime):null,
 terminate_cause:clip(p.terminateCause,128),called_station_id:clip(p.calledStationId,128),framed_ip:clip(p.framedIp,64),host_ip:clip(p.mikrotikHostIp,64)};
 const ac=new AbortController();let timer;
 try{
  const r=await Promise.race([Promise.resolve().then(()=>db({p_voucher:o.voucher_id,p_code:o.code,p_nas:p.nas,p_mac:o.mac,p_sid:p.sid,p_kind:kind,p_meta:meta},ac.signal)),
   new Promise(resolve=>{timer=setTimeout(()=>{ac.abort();resolve(null)},1400)})]);
  if(ac.signal.aborted||!['ok','used','expired','blocked'].includes(r))return null;
  return kind==='interim-update'&&r!=='ok'?{'control:Tmp-Integer-0':1,'control:Tmp-String-0':r}:{};
 }catch{return null}finally{clearTimeout(timer)}
}
module.exports={config,lookup,authorize,accounting};
