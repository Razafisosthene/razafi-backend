'use strict';
// Pure candidate adapter policy. source is TRUSTED INTERNAL context from
// RADIUS peer verification, never a body/header supplied by a WiFi client.
// No HTTP listener, no FreeRADIUS modification, no V1 side effects.
const {normalize,scalar,get,str,mac}=require('./normalize.cjs');
const crypto=require('node:crypto');
const targets=Object.freeze({
  'razafi-pool-2':{peer:'10.200.0.2',pool:'39c39977-e47b-40ee-9beb-f01d3af880cf'},
  'razafi-pool-3':{peer:'10.200.0.3',pool:'e3a7bb4c-94df-4047-b0f1-6b3b384ad73e'},
  'razafi-pool-4':{peer:'10.200.0.4',pool:'573b4f84-3c5a-4bc1-9132-27613e8ccb57'}
});
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
function authorizedScope(body,source,config){
  try {
    if(config?.mode!=='MANANJARY_SHADOW'||source?.verified!==true||
       source?.client!=='razafi_mikrotik_vpn')return null;
    const nas=get(body,'NAS-Identifier','nas_id');
    if(nas!=='razafi-pool-4'||!Object.hasOwn(targets,nas)||source.peer!==targets[nas].peer)return null;
    const code=get(body,'User-Name','username'), clientMac=mac(get(body,'Calling-Station-Id','calling_station_id'));
    if(!str(code)||!clientMac||!Array.isArray(config.scopes))return null;
    // Unique scope matching all identity fields; duplicated configurations fail closed.
    const same=config.scopes.filter(s=>s.code===code);
    if(same.length!==1)return null;
    const s=same[0];
    if(s.enabled!==true||!uuid(s.voucherId)||mac(s.mac)!==clientMac||!Array.isArray(s.nas)||!s.nas.includes(nas))return null;
    return {nas,pool:targets[nas].pool,code,clientMac,voucherId:s.voucherId};
  }catch(_){return null;}
}
function accounting(body,source,config){
  const s=authorizedScope(body,source,config);if(!s)return null;
  const p=normalize(body);
  // Same normalized identity must survive independent parsing.
  if(p.p_nas!==s.nas||p.p_code!==s.code||p.p_mac!==s.clientMac)return null;
  return p;
}
function issue(body,source,config,v1Decision,reply){
  const s=authorizedScope(body,source,config);
  if(!s||v1Decision?.accepted!==true||v1Decision.entity_type!=='voucher_session'||
   v1Decision.entity_id!==s.voucherId||v1Decision.nas_id!==s.nas||
   v1Decision.pool_id!==s.pool||v1Decision.metadata?.target_pool_id!==s.pool||
   v1Decision.metadata?.bonus_v2!==false||v1Decision.code!==s.code||
   mac(v1Decision.client_mac)!==s.clientMac||!reply||Object.hasOwn(reply,'reply:Class'))return null;
  const vector=scalar(body['Tmp-String-0']);
  if(typeof vector!=='string'||!/^0x[a-f0-9]{32}$/i.test(vector))return null;
  const attempt=crypto.createHash('sha256').update(JSON.stringify(['rz-auth-d717',s.nas,source.peer,vector.slice(2).toLowerCase()])).digest('hex');
  return {p_enabled:true,p_nas:s.nas,p_attempt:attempt,p_uuid:s.voucherId,p_code:s.code,p_mac:s.clientMac};
}
module.exports={accounting,issue,authorizedScope};
