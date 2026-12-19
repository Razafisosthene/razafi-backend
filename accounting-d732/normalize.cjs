'use strict';
const crypto=require('node:crypto');
  const scalar = x => {
    if (x && typeof x === "object" && !Array.isArray(x)) x = x.value;
    if (Array.isArray(x)) x = x.length === 1 ? x[0] : undefined;
    return typeof x === "string" || typeof x === "number" ? x : undefined;
  };
  const get = (b,a,c) => {
    const x=scalar(b[a]), y=scalar(b[c]);
    if ((b[a]!=null && x===undefined)||(b[c]!=null && y===undefined)) throw Error("malformed");
    if (b[a]!=null && b[c]!=null && (x===undefined || y===undefined || String(x)!==String(y))) throw Error("ambiguous");
    return x ?? y;
  };
  const str = x => typeof x==="string" && /^[!-~]{1,128}$/.test(x) ? x : null;
  const mac = x => typeof x==="string" && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(x) ? x.toLowerCase() : null;
  const uint = x => {
    if (x==null || x==="") return null;
    if (!/^\d{1,10}$/.test(String(x)) || BigInt(x)>4294967295n) throw Error("counter");
    return BigInt(x);
  };
  // D7.14-B: FreeRADIUS 3.2.5 rlm_rest date encoding; only Event-Timestamp.
  const eventEpoch = x => {
    if (typeof x !== "string") return uint(x);
    const m = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( ?[1-9]|0[1-9]|[12][0-9]|3[01]) ([0-9]{4}) ([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9]) UTC$/.exec(x);
    if (!m || m[0] !== x) return uint(x);
    const month = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].indexOf(m[1]);
    const day=Number(m[2]), year=Number(m[3]), hour=Number(m[4]), minute=Number(m[5]), second=Number(m[6]);
    if (year<1970 || year>2106) throw Error("event_time");
    const ms=Date.UTC(year,month,day,hour,minute,second), d=new Date(ms);
    if(d.getUTCFullYear()!==year || d.getUTCMonth()!==month || d.getUTCDate()!==day ||
       d.getUTCHours()!==hour || d.getUTCMinutes()!==minute || d.getUTCSeconds()!==second) throw Error("event_time");
    return uint(ms/1000); // same uint32 range as numeric timestamps
  };
  function normalize(b) {
    let reason=null;
    const field=(a,c)=>get(b,a,c);
    const counter=(oct,gw)=>{
      const l=uint(oct), h=uint(gw);
      if(l===null || h===null) return null; // missing not zero
      const v=(h<<32n)+l;
      if(v>9223372036854775807n)throw Error("overflow");
      return v.toString();
    };
    const p={p_enabled:true,p_nas:null,p_sid:null,p_class_hex:null,p_unique:null,p_code:null,p_mac:null,p_status:null,p_in:null,p_out:null,p_reason:null};
    try {
      p.p_nas=str(field("NAS-Identifier","nas_id"));
      p.p_sid=str(field("Acct-Session-Id","acct_session_id"));
      const c=scalar(b.Class);
      if (b.Class!=null && c===undefined) throw Error("malformed_class");
      if (typeof c==="string" && /^0x[0-9a-f]{72}$/i.test(c)) p.p_class_hex=c.slice(2).toLowerCase();
      else if(typeof c==="string" && /^rz1:[a-f0-9]{32}$/.test(c)) p.p_class_hex=Buffer.from(c,"ascii").toString("hex");
      if(p.p_class_hex && /^727a313a(?:3[0-9]|6[1-6]){32}$/.test(p.p_class_hex) && p.p_sid)
        p.p_unique=crypto.createHash("md5").update(Buffer.from(p.p_class_hex,"hex").toString("ascii").slice(4)+","+p.p_sid).digest("hex");
      p.p_code=str(field("User-Name","username"));
      p.p_mac=mac(field("Calling-Station-Id","calling_station_id"));
      p.p_status=({start:"start","interim-update":"interim",stop:"stop"})[String(field("Acct-Status-Type","acct_status_type")??"").toLowerCase()]||null;
      p.p_in=counter(field("Acct-Input-Octets","acct_input_octets"),field("Acct-Input-Gigawords","acct_input_gigawords"));
      p.p_out=counter(field("Acct-Output-Octets","acct_output_octets"),field("Acct-Output-Gigawords","acct_output_gigawords"));
      const ev=eventEpoch(field("Event-Timestamp","event_timestamp")), delay=uint(field("Acct-Delay-Time","acct_delay_time")), received=uint(scalar(b["Tmp-String-1"]));
      if(received!==null && ((delay!==null && delay>received)||(ev!==null && ev>received+300n)||(ev!==null && delay!==null && (ev-(received-delay)>300n || (received-delay)-ev>300n)))) reason="time_conflict";
      if((ev!==null||delay!==null)&&received===null)reason="time_unverified";
      uint(field("Acct-Session-Time","acct_session_time"));
    } catch (_) {reason="invalid_packet";}
    p.p_reason=reason;return p;
  }

module.exports={normalize,scalar,get,str,mac};
