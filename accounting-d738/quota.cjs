'use strict';
// D738-A review only. Exact finite/unlimited RADIUS quota representation.
// Call only after authoritative SQL and V1 eligibility decision have agreed.
const LOW='reply:Mikrotik-Total-Limit';
const HIGH='reply:Mikrotik-Total-Limit-Gigawords';
const WORD=1n<<32n;
const MAX=(1n<<63n)-1n;
const own=(o,k)=>Object.hasOwn(o,k);
function parseDbBytes(s){
  if(typeof s!=='string'||! /^(0|[1-9][0-9]{0,18})$/.test(s))throw Error('DB_BYTES');
  const n=BigInt(s);if(n>MAX)throw Error('DB_RANGE');return n;
}
function splitBytes(s){
  const n=parseDbBytes(s);if(n===0n)throw Error('EXHAUSTED');
  return Object.freeze({low:Number(n%WORD),high:Number(n/WORD)});
}
function joinBytes(low,high=0){
  if(!Number.isInteger(low)||low<0||low>4294967295||
     !Number.isInteger(high)||high<0||high>2147483647)throw Error('WORDS');
  const n=BigInt(high)*WORD+BigInt(low);if(n===0n)throw Error('ZERO_LIMIT');return n;
}
function originalCap(reply){
  if(!reply||typeof reply!=='object'||Array.isArray(reply))throw Error('REPLY');
  if(!own(reply,LOW)){if(own(reply,HIGH))throw Error('HIGH_WITHOUT_LOW');return null;}
  const l=reply[LOW],h=reply[HIGH];
  // Before wire encoding, V1 currently supplies a single safe-integer total, sometimes >32 bits.
  if(!own(reply,HIGH)){if(!Number.isSafeInteger(l)||l<=0)throw Error('BAD_V1_CAP');return BigInt(l);}
  return joinBytes(l,h);
}
function authoritativeQuota(reply,{kind,remaining}){
  const old=originalCap(reply);
  const out={...reply};delete out[LOW];delete out[HIGH];
  if(kind==='unlimited'){
    if(remaining!==null||old!==null)throw Error('UNLIMITED_CONFLICT');
    return out; // No synthetic byte limit. Preserve all other fields, including time/rate policy.
  }
  if(kind!=='finite'||old===null)throw Error('FINITE_CONFLICT');
  const n=parseDbBytes(remaining);
  if(n<=0n||n>old)throw Error('QUOTA_EXCEEDS_V1_OR_EXHAUSTED');
  const w=splitBytes(remaining);
  out[LOW]=w.low;
  if(w.high>0)out[HIGH]=w.high;
  return out;
}
module.exports={parseDbBytes,splitBytes,joinBytes,authoritativeQuota,LOW,HIGH};
