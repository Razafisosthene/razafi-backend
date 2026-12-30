'use strict';
// OFF is exactly the original handler. ON is a future coordinated deployment:
// requires DB tracking enabled and complete instance coverage, never auto-enable.
const {randomUUID}=require('node:crypto');
const scope=Symbol('D738F route pin');
const CODE=/^[A-Za-z0-9.:@+-]{1,128}$/;
function config(e){const v=e.RAZAFI_D738_V1_TRACKING;if(v===undefined||v==='OFF')return false;if(v!=='ON')throw Error('D738F tracking config');return true;}
function scalar(x){if(Array.isArray(x))return x[0];if(x&&typeof x==='object'){const y=x.value??x.Value??x.values??x.Values;return Array.isArray(y)?y[0]:y;}return x;}
function codeFor(k,b){
 const x=k==='authorize'?(b.username??scalar(b['User-Name'])):scalar(b['User-Name']??b.username);
 return k==='authorize'?String(x??'').trim():String(x??'');
}
function deny(kind,res){return kind==='authorize'?res.status(200).json({'control:Auth-Type':'Reject','reply:Reply-Message':'accounting_transition_hold'}):res.status(503).json({});}
function finished(res,ms=5000){
 if(res.writableFinished)return Promise.resolve(true);
 if(res.destroyed)return Promise.resolve(false);
 return new Promise(resolve=>{
  let timer;
  const done=v=>{clearTimeout(timer);res.off('finish',onFinish);res.off('close',onClose);resolve(v);};
  const onFinish=()=>done(true),onClose=()=>done(!!res.writableFinished);
  res.once('finish',onFinish);res.once('close',onClose);timer=setTimeout(()=>done(false),ms);timer.unref?.();
 });
}
function wrap(enabled,kind,handler,{allowed,rpc,allowV2=false,log=()=>{}}){
 if(!enabled)return handler;
 if(!['authorize','accounting'].includes(kind))throw Error('D738F kind');
 return async (req,res)=>{
  if(!allowed(req))return handler(req,res); // existing caller rejection path, no writes
  const code=codeFor(kind,req.body||{});
  if(!CODE.test(code))return deny(kind,res); // no ILIKE wildcard aliases
  const args={p_request:randomUUID(),p_code:code,p_kind:kind};
  let route;
  try{route=await rpc('razafi_d738_v1_enter',args);}catch{return deny(kind,res);}
  if(route!=='v1'&&(route!=='v2'||!allowV2))return deny(kind,res);
  req[scope]=route;
  let complete=false;
  try{await handler(req,res);complete=true;}catch{
   log("D738F handler uncertain");
   if(!res.headersSent&&!res.destroyed)deny(kind,res);
  }finally{
   // No release merely because a timer expired or HTTP client disconnected.
   // Failed/unknown leave stays a blocking ticket. No automated stale cleanup.
   if(route==='v1'&&complete&&await finished(res)){
    try{if(await rpc('razafi_d738_v1_leave',args)!==true)log('D738F ticket retained');}
    catch{log('D738F ticket release uncertain');}
   }
  }
 };
}
function routeMatches(req,route){const p=req[scope];return p===undefined||route==='hold'||(p==='v1'?route==='v1':['active','draining'].includes(route));}
module.exports={config,wrap,routeMatches};
