'use strict';
// D7.36 candidate: pure multipool admission policy, never an authority switch.
// source and registry must be verified server-side, never supplied by a client.
const crypto=require('node:crypto');
const {normalize,scalar,get,str,mac}=require('./normalize.cjs');
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const nasId=x=>typeof x==='string'&&/^razafi-pool-[1-9][0-9]{0,5}$/.test(x);
const ipv4=x=>typeof x==='string'&&x.split('.').length===4&&x.split('.').every(v=>/^(0|[1-9][0-9]{0,2})$/.test(v)&&Number(v)<=255);
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const safeMode=x=>x==='OFF'||x==='SHADOW';
function registry(rows){
 if(!Array.isArray(rows)||rows.length>1024)throw Error('registry');
 const byNas=new Map(),peers=new Set(),pools=new Set();
 for(const r of rows){
  if(!r||Object.keys(r).sort().join(',')!=='active,mode,nas,peer,poolId'||!nasId(r.nas)||!ipv4(r.peer)||!uuid(r.poolId)||typeof r.active!=='boolean'||!safeMode(r.mode)||byNas.has(r.nas)||peers.has(r.peer)||pools.has(r.poolId))throw Error('registry');
  byNas.set(r.nas,Object.freeze({...r}));peers.add(r.peer);pools.add(r.poolId);
 }
 // Never use an object populated with arbitrary request keys.
 return Object.freeze({get:n=>byNas.get(n)});
}
function identity(body,source,pools,mode){
 if(mode!=='SHADOW'||source?.verified!==true||source?.client!=='razafi_mikrotik_vpn'||!body||Array.isArray(body)||typeof body!=='object')return null;
 const nas=get(body,'NAS-Identifier','nas_id'),code=str(get(body,'User-Name','username')),clientMac=mac(get(body,'Calling-Station-Id','calling_station_id'));
 const pool=pools.get(nas);
 if(!pool||pool.active!==true||pool.mode!=='SHADOW'||source.peer!==pool.peer||source.nas!==nas||!code||!clientMac)return null;
 return {nas,code,clientMac,poolId:pool.poolId};
}
function issue(body,source,pools,mode,decision,reply){
 try{
  const i=identity(body,source,pools,mode);
  if(!i||!reply||Array.isArray(reply)||typeof reply!=='object'||Object.hasOwn(body,'Class')||Object.hasOwn(body,'reply:Class')||Object.hasOwn(reply,'reply:Class'))return null;
  if(decision?.accepted!==true||decision.entity_type!=='voucher_session'||!uuid(decision.entity_id)||!uuid(decision.pool_id)||decision.nas_id!==i.nas||decision.code!==i.code||mac(decision.client_mac)!==i.clientMac||decision.metadata?.bonus_v2!==false||decision.metadata.target_pool_id!==i.poolId)return null;
  // V1 alone has already decided roaming eligibility. Do not invent a new rule or
  // assume the voucher's home pool is necessarily the destination pool.
  const roaming=decision.pool_id!==i.poolId;
  if(decision.metadata.is_cross_pool_roaming!==roaming)return null;
  const vector=scalar(body['Tmp-String-0']);
  if(typeof vector!=='string'||!/^0x[a-f0-9]{32}$/i.test(vector))return null;
  const attempt=sha(JSON.stringify(['rz-auth-d736',i.nas,source.peer,vector.slice(2).toLowerCase()]));
  return Object.freeze({p_enabled:true,p_nas:i.nas,p_attempt:attempt,p_uuid:decision.entity_id,p_code:i.code,p_mac:i.clientMac,p_home_pool:decision.pool_id,p_target_pool:i.poolId,p_roaming:roaming});
 }catch{return null}
}
function accounting(body,source,pools,mode,grant){
 try{
  const i=identity(body,source,pools,mode);
  if(!i||!grant||!uuid(grant.voucherId)||grant.nas!==i.nas||grant.code!==i.code||grant.mac!==i.clientMac||grant.targetPoolId!==i.poolId||!hex(grant.classDigest)||typeof grant.closed!=='boolean'||!(grant.sid===null||str(grant.sid)))return null;
  const p=normalize(body);
  if(p.p_reason!==null||p.p_nas!==i.nas||p.p_code!==i.code||p.p_mac!==i.clientMac||!p.p_sid||!p.p_unique||!p.p_status||!/^727a313a(?:3[0-9]|6[1-6]){32}$/.test(p.p_class_hex||'')||sha(Buffer.from(p.p_class_hex,'hex'))!==grant.classDigest)return null;
  if(grant.sid!==null&&grant.sid!==p.p_sid)return null;
  if(grant.sid===null&&p.p_status==='stop')return null;
  if(grant.closed&&p.p_status==='start')return null;
  if(p.p_status!=='start'&&p.p_in===null&&p.p_out===null)return null;
  return Object.freeze({...p,p_voucher:grant.voucherId,p_target_pool:i.poolId});
 }catch{return null}
}
module.exports={registry,issue,accounting};
