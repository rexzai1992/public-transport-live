/* The /my-admin dashboard: one self-contained page (no build step, no
   third-party script) served behind Basic auth by src/server.ts. It reads
   /my-admin/data once and filters in the browser: date range, comparison
   with the previous period, metric choice, and search/sort/export on every
   table. All numbers are the aggregate counters in src/stats.ts — no IPs or
   identities exist to show. The client script avoids template literals so
   this file can hold it in one. */

export const ADMIN_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PT Live Admin</title>
<style>
:root{--bg:#f4f6f9;--card:#fff;--ink:#16202c;--ink2:#5b6b7d;--ink3:#8a98a8;--rule:#e3e8ee;--soft:#eef2f7;
  --a:#2563eb;--b:#0ea5e9;--c:#16a34a;--d:#d97706;--e:#9333ea;--f:#db2777;--g:#64748b;
  --good:#16a34a;--warn:#d97706;--bad:#dc2626;--human:#2563eb;--bot:#f59e0b}
@media (prefers-color-scheme:dark){:root{--bg:#0a1018;--card:#111825;--ink:#e8f0fa;--ink2:#a9c1dd;--ink3:#7d93ad;--rule:#22304a;--soft:#172236;
  --a:#7cc4ff;--b:#5eead4;--c:#4ade80;--d:#fbbf24;--e:#c4b5fd;--f:#f9a8d4;--g:#94a3b8;
  --good:#4ade80;--warn:#fbbf24;--bad:#f87171;--human:#7cc4ff;--bot:#fbbf24}}
*{box-sizing:border-box}
body{background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,-apple-system,sans-serif;margin:0}
.wrap{margin:0 auto;max-width:1120px;padding:20px 16px 60px}
header{align-items:flex-end;display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between}
h1{font-size:20px;margin:0}
.sub{color:var(--ink2);font-size:12.5px;margin:2px 0 0}
h2{font-size:15px;margin:26px 0 10px}
h3{color:var(--ink2);font-size:12px;letter-spacing:.06em;margin:0 0 10px;text-transform:uppercase}
button,select,input{font:inherit}
.btn{background:var(--card);border:1px solid var(--rule);border-radius:8px;color:var(--ink);cursor:pointer;padding:7px 12px}
.btn.primary{background:var(--a);border-color:var(--a);color:#fff;font-weight:600}
.btn:disabled{opacity:.55;cursor:default}
.bar{background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--rule);margin:14px -16px 0;padding:10px 16px;position:sticky;top:0;z-index:5}
.barrow{align-items:center;display:flex;flex-wrap:wrap;gap:8px}
.seg{background:var(--card);border:1px solid var(--rule);border-radius:10px;display:inline-flex;flex-wrap:wrap;gap:2px;padding:3px}
.seg button{background:transparent;border:0;border-radius:7px;color:var(--ink2);cursor:pointer;font-weight:600;font-size:13px;padding:6px 12px}
.seg button.on{background:var(--ink);color:var(--card)}
.dates{align-items:center;display:inline-flex;gap:6px;color:var(--ink2);font-size:12.5px}
.dates input{background:var(--card);border:1px solid var(--rule);border-radius:8px;color:var(--ink);padding:5px 8px}
label.chk{align-items:center;color:var(--ink2);display:inline-flex;font-size:12.5px;gap:6px;cursor:pointer}
.tabs{display:flex;flex-wrap:wrap;gap:4px;margin-top:10px}
.tabs button{background:transparent;border:0;border-bottom:2px solid transparent;color:var(--ink2);cursor:pointer;font-weight:600;padding:6px 10px}
.tabs button.on{border-color:var(--a);color:var(--ink)}
.rangeinfo{color:var(--ink3);font-size:12px;margin-left:auto}
.grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fill,minmax(160px,1fr))}
.card{background:var(--card);border:1px solid var(--rule);border-radius:12px;padding:12px 14px}
.kpi b{display:block;font-size:22px;font-variant-numeric:tabular-nums;line-height:1.2}
.kpi .lbl{color:var(--ink2);font-size:12px}
.kpi .delta{font-size:11.5px;font-variant-numeric:tabular-nums;margin-left:6px}
.up{color:var(--good)} .down{color:var(--bad)} .flat{color:var(--ink3)}
.kpi .hint{color:var(--ink3);display:block;font-size:11px;margin-top:2px}
.panel{background:var(--card);border:1px solid var(--rule);border-radius:12px;padding:14px 16px}
.two{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(320px,1fr))}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.chip{align-items:center;background:var(--soft);border:1px solid transparent;border-radius:99px;color:var(--ink2);cursor:pointer;display:inline-flex;font-size:12.5px;gap:6px;padding:4px 10px}
.chip.on{background:var(--card);border-color:var(--rule);color:var(--ink);font-weight:600}
.chip i{border-radius:3px;display:inline-block;height:10px;width:10px}
.chartbox{position:relative}
svg text{fill:var(--ink3);font:10.5px system-ui}
.tip{background:var(--ink);border-radius:8px;color:var(--card);font-size:12px;padding:7px 9px;pointer-events:none;position:absolute;white-space:nowrap;z-index:3}
.tip b{display:block;margin-bottom:2px}
.tbltools{align-items:center;display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}
.tbltools input[type=search],.tbltools select{background:var(--card);border:1px solid var(--rule);border-radius:8px;color:var(--ink);padding:6px 9px}
.tbltools input[type=search]{flex:1;min-width:160px}
.tbltools .count{color:var(--ink3);font-size:12px}
.tblwrap{max-height:520px;overflow:auto}
table{border-collapse:collapse;width:100%}
th,td{border-top:1px solid var(--rule);font-size:13px;padding:7px 10px;text-align:left;vertical-align:top}
th{background:var(--card);border-top:0;color:var(--ink2);cursor:pointer;font-size:11px;letter-spacing:.05em;position:sticky;text-transform:uppercase;top:0;user-select:none;white-space:nowrap}
th.num,td.num{font-variant-numeric:tabular-nums;text-align:right}
th .arrow{color:var(--ink3);font-size:10px;margin-left:3px}
td .meter{background:var(--soft);border-radius:99px;display:block;height:4px;margin-top:4px;overflow:hidden}
td .meter span{background:var(--a);display:block;height:100%}
.empty{color:var(--ink3);font-size:12.5px;padding:8px 0}
.note{color:var(--ink3);font-size:12px;margin:8px 0 0}
.gauge{margin:6px 0 12px}
.glabel{display:flex;font-size:12.5px;justify-content:space-between;margin-bottom:5px}
.glabel b{font-variant-numeric:tabular-nums}
.gtrack{background:var(--soft);border-radius:99px;height:12px;overflow:hidden}
.gfill{border-radius:99px;height:100%}
.gfill.ok{background:var(--good)} .gfill.warn{background:var(--warn)} .gfill.bad{background:var(--bad)}
.split{border-radius:99px;display:flex;height:14px;overflow:hidden;margin:6px 0 8px}
.split span{display:block;height:100%}
.legend{color:var(--ink2);display:flex;flex-wrap:wrap;font-size:12px;gap:14px}
.legend i{border-radius:3px;display:inline-block;height:10px;margin-right:5px;vertical-align:-1px;width:10px}
.stars{color:var(--d);letter-spacing:1px}
.pill{border-radius:99px;font-size:11.5px;font-weight:600;padding:2px 8px;white-space:nowrap}
.pill.good{background:color-mix(in srgb,var(--good) 16%,transparent);color:var(--good)}
.pill.warn{background:color-mix(in srgb,var(--warn) 18%,transparent);color:var(--warn)}
.pill.bad{background:color-mix(in srgb,var(--bad) 16%,transparent);color:var(--bad)}
.hide{display:none!important}
textarea,input.text{background:var(--card);border:1px solid var(--rule);border-radius:8px;color:var(--ink);padding:9px 12px;width:100%}
@media (max-width:640px){.rangeinfo{margin-left:0;width:100%}.kpi b{font-size:19px}.bar{position:static}}
</style></head><body><div class="wrap">

<header>
  <div><h1>Public Transport Live</h1><p class="sub" id="sub">Loading…</p></div>
  <div class="barrow">
    <label class="chk"><input type="checkbox" id="auto"> Auto-refresh (1 min)</label>
    <button class="btn" id="reload">Refresh</button>
  </div>
</header>

<div class="bar">
  <div class="barrow">
    <div class="seg" id="presets">
      <button data-p="today" class="on">Today</button>
      <button data-p="yesterday">Yesterday</button>
      <button data-p="7">7 days</button>
      <button data-p="30">30 days</button>
      <button data-p="all">All</button>
    </div>
    <span class="dates"><input type="date" id="from"> – <input type="date" id="to"></span>
    <label class="chk"><input type="checkbox" id="compare" checked> Compare with previous period</label>
    <span class="rangeinfo" id="rangeinfo"></span>
  </div>
  <div class="tabs" id="tabs">
    <button data-t="overview" class="on">Overview</button>
    <button data-t="visitors">Visitors</button>
    <button data-t="content">Routes &amp; guides</button>
    <button data-t="feedback">Feedback</button>
    <button data-t="system">System</button>
  </div>
</div>

<section data-tab="overview">
  <h2>Summary</h2>
  <div class="grid" id="kpis"></div>
  <h2>Trend</h2>
  <div class="panel">
    <div class="chips" id="metricChips"></div>
    <div class="chartbox" id="trend"></div>
  </div>
</section>

<section data-tab="visitors" class="hide">
  <h2>People or bots?</h2>
  <div class="two">
    <div class="panel" id="realness"></div>
    <div class="panel"><h3>Page views per day</h3><div class="chartbox" id="botChart"></div>
      <div class="legend"><span><i style="background:var(--human)"></i>People (browsers)</span><span><i style="background:var(--bot)"></i>Known bots &amp; scripts</span></div></div>
  </div>
  <div class="two" style="margin-top:12px">
    <div class="panel"><h3>Which bots</h3><div id="botsTable"></div></div>
    <div class="panel"><h3>How people open the app</h3><div id="surfaces"></div></div>
  </div>
  <h2>Where visitors are</h2>
  <div class="panel"><div id="geoTable"></div></div>
</section>

<section data-tab="content" class="hide">
  <h2>Most opened routes</h2>
  <div class="panel"><div id="routesTable"></div></div>
  <h2>Guide pages</h2>
  <div class="panel"><div id="guideTable"></div></div>
</section>

<section data-tab="feedback" class="hide">
  <h2>Feedback</h2>
  <div class="two">
    <div class="panel" id="fbSummary"></div>
    <div class="panel" id="fbDist"></div>
  </div>
  <div class="panel" style="margin-top:12px">
    <div class="chips" id="starChips"></div>
    <div id="fbTable"></div>
  </div>
</section>

<section data-tab="system" class="hide">
  <h2>Server</h2>
  <div class="panel" id="health"></div>
  <h2>Live feed check</h2>
  <div class="panel">
    <div class="tbltools"><button class="btn primary" id="apiCheck">Check now</button><span class="count" id="apiWhen"></span></div>
    <div class="chips" id="apiChips"></div>
    <div id="apiTable"><div class="empty">Run a check to test the upstream live feeds.</div></div>
  </div>
  <h2>WhatsApp feedback button</h2>
  <div class="panel" id="contact"></div>
  <h2>All-time totals</h2>
  <div class="grid" id="lifetime"></div>
  <h2>Send announcement</h2>
  <div class="panel">
    <input class="text" id="pt" placeholder="Title (e.g. Service update)" maxlength="80" style="margin-bottom:8px">
    <textarea id="pb" placeholder="Message to every push device…" maxlength="300" rows="2"></textarea>
    <div class="tbltools" style="margin-top:8px"><button class="btn primary" id="ps">Send to all devices</button><span class="count" id="pr"></span></div>
  </div>
</section>

</div>
<script>
"use strict";
var DATA=null, STATE={from:"",to:"",preset:"today",compare:true,tab:"overview",metrics:["visits","minutes"],stars:"all",api:null,apiFilter:"all"};
var DAY=86400000;
var METRICS=[
  {k:"visits",label:"Visits",col:"var(--a)"},
  {k:"minutes",label:"Minutes used",col:"var(--b)"},
  {k:"s30",label:"Stayed 30 s+",col:"var(--c)"},
  {k:"routeViews",label:"Routes opened",col:"var(--e)"},
  {k:"people",label:"Page views (people)",col:"var(--human)"},
  {k:"botViews",label:"Page views (bots)",col:"var(--bot)"},
  {k:"journeys",label:"Journeys",col:"var(--f)"},
  {k:"api",label:"API calls",col:"var(--g)"}
];
var FIELDS=["visits","activeSec","s30","s3m","s10m","api","routeViews","journeys","nearby","flights","pwa","apk","guideViews","fromGuide","pageViews","botViews","waTaps"];

function $(id){return document.getElementById(id);}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c];});}
function fmt(n){return typeof n==="number"?n.toLocaleString():n;}
function myt(){return new Date(Date.now()+8*3600000).toISOString().slice(0,10);}
function addDays(key,n){return new Date(Date.parse(key+"T00:00:00Z")+n*DAY).toISOString().slice(0,10);}
function span(from,to){var out=[];for(var k=from;k<=to;k=addDays(k,1)){out.push(k);if(out.length>400)break;}return out;}
function dayKeys(){return Object.keys(DATA.days).sort();}

function sumDays(keys){
  var a={};FIELDS.forEach(function(f){a[f]=0;});
  keys.forEach(function(k){var v=DATA.days[k];if(!v)return;FIELDS.forEach(function(f){a[f]+=v[f]||0;});});
  a.minutes=Math.round(a.activeSec/60);a.people=Math.max(0,a.pageViews-a.botViews);
  return a;
}
function metricOf(v,k){
  if(!v)return 0;
  if(k==="minutes")return Math.round((v.activeSec||0)/60);
  if(k==="people")return Math.max(0,(v.pageViews||0)-(v.botViews||0));
  return v[k]||0;
}
function prevRange(){
  var n=span(STATE.from,STATE.to).length;
  return {from:addDays(STATE.from,-n),to:addDays(STATE.from,-1)};
}
function delta(cur,prev){
  if(!STATE.compare)return "";
  if(!prev&&!cur)return "<span class='delta flat'>–</span>";
  if(!prev)return "<span class='delta up'>new</span>";
  var p=Math.round((cur-prev)/prev*100);
  var cls=p>0?"up":p<0?"down":"flat";
  return "<span class='delta "+cls+"'>"+(p>0?"▲":p<0?"▼":"")+Math.abs(p)+"%</span>";
}

/* ---------- filters ---------- */
function setPreset(p){
  STATE.preset=p;var today=myt(),keys=dayKeys();
  if(p==="today"){STATE.from=today;STATE.to=today;}
  else if(p==="yesterday"){STATE.from=addDays(today,-1);STATE.to=STATE.from;}
  else if(p==="all"){STATE.from=keys[0]||today;STATE.to=today;}
  else {STATE.from=addDays(today,-(Number(p)-1));STATE.to=today;}
  syncFilters();render();
}
function syncFilters(){
  $("from").value=STATE.from;$("to").value=STATE.to;
  document.querySelectorAll("#presets button").forEach(function(b){b.classList.toggle("on",b.dataset.p===STATE.preset);});
  var n=span(STATE.from,STATE.to).length;
  $("rangeinfo").textContent=(STATE.from===STATE.to?STATE.from:STATE.from+" → "+STATE.to)+" · "+n+" day"+(n===1?"":"s")+" (MYT)";
  try{localStorage.setItem("ptl.admin",JSON.stringify({preset:STATE.preset,from:STATE.from,to:STATE.to,compare:STATE.compare,tab:STATE.tab,metrics:STATE.metrics}));}catch(e){}
}

/* ---------- tables: search, sort, limit, CSV ---------- */
var TABLES={};
function table(id,cfg){
  var t=TABLES[id]||(TABLES[id]={q:"",sort:cfg.sort,dir:-1,limit:25,filter:"all"});
  t.cfg=cfg;drawTable(id);
}
function drawTable(id){
  var t=TABLES[id],cfg=t.cfg,el=$(id);
  var rows=cfg.rows.slice();
  if(cfg.filters&&t.filter!=="all")rows=rows.filter(function(r){return cfg.filters.test(r,t.filter);});
  if(t.q){var q=t.q.toLowerCase();rows=rows.filter(function(r){return cfg.cols.some(function(c){return String(r[c.k]==null?"":r[c.k]).toLowerCase().indexOf(q)>=0;});});}
  rows.sort(function(a,b){var x=a[t.sort],y=b[t.sort];if(typeof x==="number"&&typeof y==="number")return (x-y)*t.dir;return String(x).localeCompare(String(y))*t.dir;});
  var total=rows.length,max=0;
  rows.forEach(function(r){if(cfg.bar&&r[cfg.bar]>max)max=r[cfg.bar];});
  var shown=t.limit?rows.slice(0,t.limit):rows;
  var tools="<div class=tbltools><input type=search placeholder='Search…' value='"+esc(t.q)+"' data-act=q>"+
    (cfg.filters?"<select data-act=f>"+cfg.filters.options.map(function(o){return "<option value='"+esc(o[0])+"'"+(o[0]===t.filter?" selected":"")+">"+esc(o[1])+"</option>";}).join("")+"</select>":"")+
    "<select data-act=l>"+[10,25,100,0].map(function(n){return "<option value="+n+(n===t.limit?" selected":"")+">"+(n?"Top "+n:"All")+"</option>";}).join("")+"</select>"+
    "<span class=count>"+shown.length+" of "+total+"</span><button class=btn data-act=csv>CSV</button></div>";
  var head="<tr>"+cfg.cols.map(function(c){return "<th data-k='"+c.k+"' class='"+(c.num?"num":"")+"'>"+esc(c.label)+(t.sort===c.k?"<span class=arrow>"+(t.dir>0?"▲":"▼")+"</span>":"")+"</th>";}).join("")+"</tr>";
  var body=shown.map(function(r){return "<tr>"+cfg.cols.map(function(c){
      var v=c.render?c.render(r):esc(fmt(r[c.k]));
      if(cfg.bar===c.k&&max)v+="<span class=meter><span style='width:"+Math.round(r[c.k]/max*100)+"%'></span></span>";
      return "<td class='"+(c.num?"num":"")+"'"+(c.title?" title='"+esc(c.title(r))+"'":"")+">"+v+"</td>";}).join("")+"</tr>";}).join("");
  el.innerHTML=tools+(total?"<div class=tblwrap><table>"+head+body+"</table></div>":"<div class=empty>"+esc(cfg.empty||"Nothing in this range.")+"</div>")+(cfg.note?"<p class=note>"+cfg.note+"</p>":"");
  var input=el.querySelector("[data-act=q]");
  input.addEventListener("input",function(){t.q=input.value;drawTable(id);var again=$(id).querySelector("[data-act=q]");again.focus();again.setSelectionRange(again.value.length,again.value.length);});
  var f=el.querySelector("[data-act=f]");if(f)f.addEventListener("change",function(){t.filter=f.value;drawTable(id);});
  el.querySelector("[data-act=l]").addEventListener("change",function(e){t.limit=Number(e.target.value);drawTable(id);});
  el.querySelector("[data-act=csv]").addEventListener("click",function(){
    var nl=String.fromCharCode(10),cell=function(v){v=String(v==null?"":v);return /[",]/.test(v)||v.indexOf(nl)>=0?'"'+v.replace(/"/g,'""')+'"':v;};
    var csv=[cfg.cols.map(function(c){return cell(c.label);}).join(",")].concat(rows.map(function(r){return cfg.cols.map(function(c){return cell(r[c.k]);}).join(",");})).join(nl);
    var a=document.createElement("a");a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));a.download=id+"-"+STATE.from+"_"+STATE.to+".csv";a.click();
  });
  el.querySelectorAll("th[data-k]").forEach(function(th){th.addEventListener("click",function(){var k=th.dataset.k;if(t.sort===k)t.dir=-t.dir;else{t.sort=k;t.dir=k===cfg.cols[0].k?1:-1;}drawTable(id);});});
}

/* Per-day tables (locations, routes, guide pages, bots) for the range. Days
   before per-day detail began fall back to all-time totals, and say so. */
function rangeTable(table,allTime){
  var keys=span(STATE.from,STATE.to),det=DATA.dayDetail||{},first=Object.keys(det).sort()[0];
  var covered=keys.filter(function(k){return det[k];});
  if(STATE.preset==="all"&&allTime)return {map:allTime,note:"All-time totals."};
  if(!covered.length){
    return allTime?{map:allTime,note:"No per-day breakdown for these dates"+(first?" (it starts "+first+")":"")+", so these are all-time totals."}:{map:{},note:first?"Per-day breakdown starts "+first+".":"Per-day breakdown starts today."};
  }
  var map={};covered.forEach(function(k){var t=det[k][table]||{};Object.keys(t).forEach(function(l){map[l]=(map[l]||0)+t[l];});});
  return {map:map,note:covered.length<keys.length?"Breakdown covers "+covered.length+" of "+keys.length+" days (it starts "+first+").":""};
}

/* ---------- charts ---------- */
function lineChart(el,keys,series){
  var W=1000,H=240,P={l:42,r:12,t:12,b:26},iw=W-P.l-P.r,ih=H-P.t-P.b;
  var maxV=4;series.forEach(function(s){s.vals.forEach(function(v){if(v>maxV)maxV=v;});});
  var step=Math.ceil(maxV/4),top=step*4;
  var x=function(i){return P.l+(keys.length<2?iw/2:i*iw/(keys.length-1));},y=function(v){return P.t+ih-v/top*ih;};
  var g="";
  for(var t=0;t<=4;t++){var yy=y(step*t);g+="<line x1="+P.l+" y1="+yy+" x2="+(W-P.r)+" y2="+yy+" stroke='var(--rule)'/><text x="+(P.l-6)+" y="+(yy+3.5)+" text-anchor=end>"+fmt(step*t)+"</text>";}
  var every=Math.max(1,Math.ceil(keys.length/8));
  keys.forEach(function(k,i){if(i%every===0||i===keys.length-1)g+="<text x="+x(i)+" y="+(H-8)+" text-anchor=middle>"+k.slice(5)+"</text>";});
  series.forEach(function(s){
    g+="<path d='"+s.vals.map(function(v,i){return (i?"L":"M")+x(i).toFixed(1)+" "+y(v).toFixed(1);}).join(" ")+"' fill=none stroke='"+s.col+"' stroke-width=2.2 stroke-linejoin=round />";
    if(keys.length<=45)s.vals.forEach(function(v,i){g+="<circle cx="+x(i).toFixed(1)+" cy="+y(v).toFixed(1)+" r=2.6 fill='"+s.col+"'/>";});
  });
  var hw=keys.length<2?iw:iw/(keys.length-1);
  keys.forEach(function(k,i){g+="<rect data-i="+i+" x="+(x(i)-hw/2).toFixed(1)+" y="+P.t+" width="+hw.toFixed(1)+" height="+ih+" fill=transparent />";});
  el.innerHTML="<svg viewBox='0 0 "+W+" "+H+"' style='width:100%;height:auto;display:block'>"+g+"</svg><div class='tip hide'></div>";
  hover(el,keys,function(i){return series.map(function(s){return "<i style='display:inline-block;width:8px;height:8px;border-radius:2px;background:"+s.col+";margin-right:5px'></i>"+esc(s.label)+": <b style='display:inline'>"+fmt(s.vals[i])+"</b>";}).join("<br>");});
}
function stackChart(el,keys,a,b){
  var W=1000,H=200,P={l:42,r:12,t:10,b:26},iw=W-P.l-P.r,ih=H-P.t-P.b;
  var maxV=4;keys.forEach(function(k,i){if(a[i]+b[i]>maxV)maxV=a[i]+b[i];});
  var step=Math.ceil(maxV/4),top=step*4,bw=Math.max(2,iw/keys.length*0.7),g="";
  for(var t=0;t<=4;t++){var yy=P.t+ih-step*t/top*ih;g+="<line x1="+P.l+" y1="+yy+" x2="+(W-P.r)+" y2="+yy+" stroke='var(--rule)'/><text x="+(P.l-6)+" y="+(yy+3.5)+" text-anchor=end>"+fmt(step*t)+"</text>";}
  var every=Math.max(1,Math.ceil(keys.length/8));
  keys.forEach(function(k,i){
    var cx=P.l+(i+0.5)*iw/keys.length,ha=a[i]/top*ih,hb=b[i]/top*ih;
    g+="<rect x="+(cx-bw/2).toFixed(1)+" y="+(P.t+ih-ha).toFixed(1)+" width="+bw.toFixed(1)+" height="+ha.toFixed(1)+" fill='var(--human)' rx=2 />";
    g+="<rect x="+(cx-bw/2).toFixed(1)+" y="+(P.t+ih-ha-hb).toFixed(1)+" width="+bw.toFixed(1)+" height="+hb.toFixed(1)+" fill='var(--bot)' rx=2 />";
    g+="<rect data-i="+i+" x="+(P.l+i*iw/keys.length).toFixed(1)+" y="+P.t+" width="+(iw/keys.length).toFixed(1)+" height="+ih+" fill=transparent />";
    if(i%every===0||i===keys.length-1)g+="<text x="+cx.toFixed(1)+" y="+(H-8)+" text-anchor=middle>"+k.slice(5)+"</text>";
  });
  el.innerHTML="<svg viewBox='0 0 "+W+" "+H+"' style='width:100%;height:auto;display:block'>"+g+"</svg><div class='tip hide'></div>";
  hover(el,keys,function(i){var tot=a[i]+b[i];return "People: <b style='display:inline'>"+fmt(a[i])+"</b><br>Bots: <b style='display:inline'>"+fmt(b[i])+"</b>"+(tot?" ("+Math.round(b[i]/tot*100)+"%)":"");});
}
function hover(el,keys,html){
  var tip=el.querySelector(".tip"),svg=el.querySelector("svg");
  svg.addEventListener("mousemove",function(e){
    var r=e.target.closest("rect[data-i]");if(!r){tip.classList.add("hide");return;}
    var i=Number(r.dataset.i),box=el.getBoundingClientRect();
    tip.innerHTML="<b>"+keys[i]+"</b>"+html(i);tip.classList.remove("hide");
    var left=e.clientX-box.left+14;if(left+tip.offsetWidth>box.width)left=e.clientX-box.left-tip.offsetWidth-14;
    tip.style.left=Math.max(0,left)+"px";tip.style.top=Math.max(0,e.clientY-box.top-tip.offsetHeight-10)+"px";
  });
  svg.addEventListener("mouseleave",function(){tip.classList.add("hide");});
}

/* ---------- sections ---------- */
function renderOverview(){
  var keys=span(STATE.from,STATE.to),a=sumDays(keys),pr=prevRange(),b=sumDays(span(pr.from,pr.to));
  var avg=function(x){return x.visits?Math.round(x.activeSec/x.visits):0;};
  var eng=function(x){return x.visits?Math.round(x.s30/x.visits*100):0;};
  var cards=[
    ["Visits",a.visits,b.visits,"app opened (its script ran)"],
    ["Stayed 30 s+",a.s30,b.s30,eng(a)+"% of visits"],
    ["Time used",a.minutes,b.minutes,"minutes, app in view"],
    ["Avg per visit",avg(a),avg(b),"seconds"],
    ["Routes opened",a.routeViews,b.routeViews,""],
    ["Journeys planned",a.journeys,b.journeys,""],
    ["Nearby lookups",a.nearby,b.nearby,""],
    ["Guide views",a.guideViews,b.guideViews,a.fromGuide+" came on to the app"],
    ["Page views by people",a.people,b.people,"browsers, not known bots"],
    ["Page views by bots",a.botViews,b.botViews,a.pageViews?Math.round(a.botViews/a.pageViews*100)+"% of page views":""],
    ["App installs used",a.pwa+a.apk,b.pwa+b.apk,a.pwa+" PWA · "+a.apk+" APK"],
    ["WhatsApp taps",a.waTaps,b.waTaps,"from the thank-you card"],
    ["API calls",a.api,b.api,""]
  ];
  $("kpis").innerHTML=cards.map(function(c){return "<div class='card kpi'><span class=lbl>"+c[0]+"</span><b>"+fmt(c[1])+delta(c[1],c[2])+"</b><span class=hint>"+esc(c[3])+(STATE.compare?" · before: "+fmt(c[2]):"")+"</span></div>";}).join("");
  $("metricChips").innerHTML=METRICS.map(function(m){return "<span class='chip"+(STATE.metrics.indexOf(m.k)>=0?" on":"")+"' data-m="+m.k+"><i style='background:"+m.col+"'></i>"+m.label+"</span>";}).join("");
  var chartKeys=keys.length<7?span(addDays(STATE.to,-6),STATE.to):keys;
  var series=METRICS.filter(function(m){return STATE.metrics.indexOf(m.k)>=0;}).map(function(m){return {label:m.label,col:m.col,vals:chartKeys.map(function(k){return metricOf(DATA.days[k],m.k);})};});
  if(series.length)lineChart($("trend"),chartKeys,series);else $("trend").innerHTML="<div class=empty>Pick a metric above.</div>";
}

function renderVisitors(){
  var keys=span(STATE.from,STATE.to),a=sumDays(keys);
  var botShare=a.pageViews?Math.round(a.botViews/a.pageViews*100):0;
  var eng=a.visits?Math.round(a.s30/a.visits*100):0;
  var tracked=Object.keys(DATA.days).filter(function(k){return keys.indexOf(k)>=0&&(DATA.days[k].pageViews||0)>0;}).length;
  $("realness").innerHTML="<h3>Real people vs bots</h3>"+
    (a.pageViews?"<div class=split><span style='width:"+(100-botShare)+"%;background:var(--human)'></span><span style='width:"+botShare+"%;background:var(--bot)'></span></div>"+
     "<div class=legend><span><i style='background:var(--human)'></i>"+fmt(a.people)+" page views by browsers ("+(100-botShare)+"%)</span><span><i style='background:var(--bot)'></i>"+fmt(a.botViews)+" by known bots ("+botShare+"%)</span></div>":
     "<div class=empty>Bot counting started 2026-11-23; no page views recorded in this range yet.</div>")+
    "<p class=note><b>"+fmt(a.visits)+"</b> visits ran the app's own script — simple bots never do — and <b>"+eng+"%</b> of them stayed 30 s or more ("+fmt(a.s3m)+" over 3 min, "+fmt(a.s10m)+" over 10 min). Bots that pretend to be a browser are counted as people in the page-view split, so read the two together."+(tracked&&tracked<keys.length?" Page views are counted from 2026-11-23 only.":"")+"</p>";
  stackChart($("botChart"),keys.length<7?span(addDays(STATE.to,-6),STATE.to):keys,
    (keys.length<7?span(addDays(STATE.to,-6),STATE.to):keys).map(function(k){return metricOf(DATA.days[k],"people");}),
    (keys.length<7?span(addDays(STATE.to,-6),STATE.to):keys).map(function(k){return metricOf(DATA.days[k],"botViews");}));
  var bots=rangeTable("bots",null);
  table("botsTable",{rows:Object.keys(bots.map).map(function(k){return {name:k,n:bots.map[k]};}),sort:"n",bar:"n",
    cols:[{k:"name",label:"Crawler / script"},{k:"n",label:"Page views",num:true}],empty:"No known bots in this range.",note:bots.note});
  var browser=Math.max(0,a.visits-a.pwa-a.apk);
  $("surfaces").innerHTML=[["Browser",browser,"var(--a)"],["Installed web app (PWA)",a.pwa,"var(--c)"],["Android app (APK)",a.apk,"var(--e)"]].map(function(s){
    var p=a.visits?Math.round(s[1]/a.visits*100):0;
    return "<div class=gauge><div class=glabel><span>"+s[0]+"</span><b>"+fmt(s[1])+" · "+p+"%</b></div><div class=gtrack><div class=gfill style='width:"+p+"%;background:"+s[2]+"'></div></div></div>";}).join("")+
    "<p class=note>"+fmt(a.fromGuide)+" visits came from the travel guide.</p>";
  var geo=rangeTable("geo",DATA.allGeo);
  table("geoTable",{rows:Object.keys(geo.map).map(function(k){var parts=k.split(" · ");return {place:k,country:parts.length>1?parts[0]:k,n:geo.map[k]};}),sort:"n",bar:"n",
    filters:{options:[["all","All countries"],["Malaysia","Malaysia"],["Singapore","Singapore"],["other","Elsewhere"]],test:function(r,f){return f==="other"?r.country!=="Malaysia"&&r.country!=="Singapore":r.country===f;}},
    cols:[{k:"place",label:"Location"},{k:"n",label:"Visits",num:true}],note:geo.note});
}

function networkOf(key){return String(key).split(":")[0];}
function renderContent(){
  var r=rangeTable("routes",DATA.allRoutes),names=DATA.routeNames||{};
  var nets={};Object.keys(r.map).forEach(function(k){nets[networkOf(k)]=1;});
  table("routesTable",{rows:Object.keys(r.map).map(function(k){return {name:names[k]||k,network:networkOf(k),key:k,n:r.map[k]};}),sort:"n",bar:"n",
    filters:{options:[["all","All networks"]].concat(Object.keys(nets).sort().map(function(n){return [n,n];})),test:function(row,f){return row.network===f;}},
    cols:[{k:"name",label:"Route",title:function(row){return row.key;},render:function(row){return "<a href='/route/"+esc(row.key.split(":")[0])+"/"+encodeURIComponent(row.key.split(":").slice(1).join(":"))+"' target=_blank rel=noopener style='color:inherit'>"+esc(row.name)+"</a>";}},{k:"network",label:"Network"},{k:"n",label:"Opens",num:true}],note:r.note});
  var g=rangeTable("guide",DATA.allGuidePages);
  table("guideTable",{rows:Object.keys(g.map).map(function(k){return {page:k,n:g.map[k]};}),sort:"n",bar:"n",cols:[{k:"page",label:"Page"},{k:"n",label:"Views",num:true}],note:g.note});
}

function renderFeedback(){
  var all=(DATA.allFeedback||[]).filter(function(f){var d=String(f.at).slice(0,10);return d>=STATE.from&&d<=STATE.to;});
  var dist=[5,4,3,2,1].map(function(s){return all.filter(function(f){return f.stars===s;}).length;});
  var avg=all.length?(all.reduce(function(x,f){return x+f.stars;},0)/all.length).toFixed(1):"–";
  $("fbSummary").innerHTML="<h3>In this range</h3><div class=kpi><b>"+avg+" <span class=stars>★</span></b><span class=lbl>"+all.length+" rating"+(all.length===1?"":"s")+", "+all.filter(function(f){return f.msg;}).length+" with a message · all-time "+(DATA.feedbackAvg||"–")+"★ from "+(DATA.feedbackCount||0)+"</span></div>";
  var mx=Math.max(1,Math.max.apply(null,dist));
  $("fbDist").innerHTML="<h3>Stars</h3>"+dist.map(function(n,i){return "<div class=glabel style='margin:4px 0'><span class=stars>"+"★".repeat(5-i)+"</span><b>"+n+"</b></div><div class=gtrack style='height:6px'><div class=gfill style='width:"+Math.round(n/mx*100)+"%;background:var(--d)'></div></div>";}).join("");
  $("starChips").innerHTML=[["all","All"],["msg","With message"],["5","5★"],["4","4★"],["3","3★"],["2","2★"],["1","1★"],["low","1–2★"]].map(function(o){return "<span class='chip"+(STATE.stars===o[0]?" on":"")+"' data-s="+o[0]+">"+o[1]+"</span>";}).join("");
  var rows=all.filter(function(f){var s=STATE.stars;return s==="all"||(s==="msg"?!!f.msg:s==="low"?f.stars<=2:f.stars===Number(s));}).map(function(f){return {at:f.at,stars:f.stars,msg:f.msg||""};});
  table("fbTable",{rows:rows,sort:"at",cols:[{k:"at",label:"When (MYT)"},{k:"stars",label:"Stars",num:true,render:function(r){return "<span class=stars>"+"★".repeat(r.stars)+"</span>";}},{k:"msg",label:"Message",render:function(r){return r.msg?esc(r.msg):"<span style='color:var(--ink3)'>—</span>";}}],empty:"No feedback in this range."});
}

function gauge(label,value,max,unit,note){
  var pct=Math.min(100,value/max*100),cls=pct>=85?"bad":pct>=70?"warn":"ok";
  return "<div class=gauge><div class=glabel><span>"+label+"</span><b>"+fmt(value)+" / "+fmt(max)+" "+unit+"</b></div><div class=gtrack><div class='gfill "+cls+"' style='width:"+pct.toFixed(1)+"%'></div></div><p class=note style='margin-top:3px'>"+note+"</p></div>";
}
function renderSystem(){
  var d=DATA,t=d.today||{};
  $("health").innerHTML=gauge("Memory (RSS)",d.memoryMb,d.memoryLimitMb,"MB","pm2 restarts the app at the limit")+gauge("API calls today",t.api||0,d.apiSoftBudget,"calls","soft daily budget");
  $("lifetime").innerHTML=[["Total visits",d.visits],["PWA devices",d.pwaDevices||0],["APK devices",d.apkDevices||0],["PWA installs seen",d.pwaInstalls||0],["Push devices (app)",d.pushDevices||0],["Push devices (web)",d.webPushDevices||0]]
    .map(function(c){return "<div class='card kpi'><span class=lbl>"+c[0]+"</span><b>"+fmt(c[1])+"</b></div>";}).join("");
  renderContact(d.contact);
  renderApi();
}
function renderContact(c){
  if(!c){$("contact").innerHTML="<div class=empty>Not available.</div>";return;}
  var state=c.manualOff?["Switched off","bad"]:c.enabled?["On","good"]:["Paused for today (limit reached)","warn"];
  $("contact").innerHTML="<div class=tbltools><span class='pill "+state[1]+"'>"+state[0]+"</span><span class=count>"+c.tapsToday+" of "+c.limit+" taps today · when off, people get the in-app feedback form instead</span>"+
    "<button class='btn"+(c.manualOff?" primary":"")+"' id=contactToggle style='margin-left:auto'>"+(c.manualOff?"Switch on":"Switch off")+"</button></div>";
  $("contactToggle").addEventListener("click",async function(){
    var r=await fetch("/my-admin/contact?off="+(c.manualOff?"0":"1"),{cache:"no-store"});
    if(r.ok){DATA.contact=await r.json();renderContact(DATA.contact);}
  });
}
function statusInfo(s){return ({live:["Live","good"],"connected-empty":["No vehicles now","warn"],unavailable:["Unavailable","bad"],"not-configured":["No live feed","warn"],configured:["Configured","good"],"missing-key":["Missing API key","bad"]})[s]||[s,"warn"];}
function renderApi(){
  if(!STATE.api)return;
  var feeds=STATE.api.feeds,counts={all:feeds.length};feeds.forEach(function(f){counts[f.status]=(counts[f.status]||0)+1;});
  $("apiChips").innerHTML=["all","live","connected-empty","unavailable","not-configured"].filter(function(s){return counts[s];}).map(function(s){return "<span class='chip"+(STATE.apiFilter===s?" on":"")+"' data-a="+s+">"+(s==="all"?"All":statusInfo(s)[0])+" · "+counts[s]+"</span>";}).join("");
  table("apiTable",{rows:feeds.filter(function(f){return STATE.apiFilter==="all"||f.status===STATE.apiFilter;}).map(function(f){return {label:f.label,id:f.id,status:f.status,vehicles:f.vehicles,ms:f.latencyMs,detail:f.error||f.note||(f.newestTimestamp?"newest "+new Date(f.newestTimestamp).toLocaleTimeString():"")};}),sort:"label",
    cols:[{k:"label",label:"Feed",render:function(r){return "<b>"+esc(r.label)+"</b><br><small style='color:var(--ink3)'>"+esc(r.id)+"</small>";}},{k:"status",label:"Status",render:function(r){var s=statusInfo(r.status);return "<span class='pill "+s[1]+"'>"+s[0]+"</span>";}},{k:"vehicles",label:"Vehicles",num:true},{k:"ms",label:"Response ms",num:true},{k:"detail",label:"Detail"}]});
  TABLES.apiTable.dir=1;
}
async function runApiCheck(){
  var btn=$("apiCheck");btn.disabled=true;btn.textContent="Checking…";
  try{var r=await fetch("/my-admin/api-check");var j=await r.json();if(!r.ok)throw new Error(j.error||("HTTP "+r.status));STATE.api=j;$("apiWhen").textContent="Checked "+new Date(j.checkedAt).toLocaleString();renderApi();}
  catch(e){$("apiTable").innerHTML="<div class=empty style='color:var(--bad)'>Check failed: "+esc(e.message)+"</div>";}
  finally{btn.disabled=false;btn.textContent="Check now";}
}

function render(){
  if(!DATA)return;
  document.querySelectorAll("section[data-tab]").forEach(function(s){s.classList.toggle("hide",s.dataset.tab!==STATE.tab);});
  document.querySelectorAll("#tabs button").forEach(function(b){b.classList.toggle("on",b.dataset.t===STATE.tab);});
  if(STATE.tab==="overview")renderOverview();
  else if(STATE.tab==="visitors")renderVisitors();
  else if(STATE.tab==="content")renderContent();
  else if(STATE.tab==="feedback")renderFeedback();
  else renderSystem();
}

async function load(){
  var r=await fetch("/my-admin/data",{cache:"no-store"});DATA=await r.json();
  $("sub").textContent="Tracking since "+DATA.startedTracking+" · uptime "+Math.floor(DATA.uptimeSeconds/3600)+"h "+Math.floor(DATA.uptimeSeconds%3600/60)+"m · updated "+new Date().toLocaleTimeString();
  if(STATE.preset!=="custom")setPreset(STATE.preset);else render();
}

/* ---------- wiring ---------- */
$("presets").addEventListener("click",function(e){var b=e.target.closest("button[data-p]");if(b)setPreset(b.dataset.p);});
["from","to"].forEach(function(id){$(id).addEventListener("change",function(){
  STATE.from=$("from").value||STATE.from;STATE.to=$("to").value||STATE.to;
  if(STATE.from>STATE.to){var x=STATE.from;STATE.from=STATE.to;STATE.to=x;}
  STATE.preset="custom";syncFilters();render();});});
$("compare").addEventListener("change",function(e){STATE.compare=e.target.checked;syncFilters();render();});
$("tabs").addEventListener("click",function(e){var b=e.target.closest("button[data-t]");if(!b)return;STATE.tab=b.dataset.t;syncFilters();render();if(STATE.tab==="system"&&!STATE.api)runApiCheck();});
$("metricChips").addEventListener("click",function(e){var c=e.target.closest("[data-m]");if(!c)return;var k=c.dataset.m,i=STATE.metrics.indexOf(k);if(i>=0)STATE.metrics.splice(i,1);else STATE.metrics.push(k);syncFilters();renderOverview();});
$("starChips").addEventListener("click",function(e){var c=e.target.closest("[data-s]");if(!c)return;STATE.stars=c.dataset.s;renderFeedback();});
$("apiChips").addEventListener("click",function(e){var c=e.target.closest("[data-a]");if(!c)return;STATE.apiFilter=c.dataset.a;renderApi();});
$("apiCheck").addEventListener("click",runApiCheck);
$("reload").addEventListener("click",load);
var timer=null;$("auto").addEventListener("change",function(e){clearInterval(timer);if(e.target.checked)timer=setInterval(load,60000);});
$("ps").addEventListener("click",async function(){
  var t=$("pt").value.trim(),b=$("pb").value.trim();
  if(!t||!b){$("pr").textContent="Title and message are both needed.";return;}
  if(!confirm("Send this to every push device?"))return;
  $("pr").textContent="Sending…";
  try{var r=await fetch("/my-admin/push?title="+encodeURIComponent(t)+"&body="+encodeURIComponent(b));var j=await r.json();
    $("pr").textContent=r.ok?"Sent to "+j.sent+", failed "+j.failed:"Error: "+(j.error||r.status);
    if(r.ok){$("pt").value="";$("pb").value="";}}catch(e){$("pr").textContent="Failed to send.";}
});
try{var saved=JSON.parse(localStorage.getItem("ptl.admin")||"null");
  if(saved){STATE.preset=saved.preset||"today";STATE.from=saved.from||"";STATE.to=saved.to||"";STATE.compare=saved.compare!==false;STATE.tab=saved.tab||"overview";if(Array.isArray(saved.metrics))STATE.metrics=saved.metrics;}}catch(e){}
$("compare").checked=STATE.compare;
load();
</script></body></html>`;
