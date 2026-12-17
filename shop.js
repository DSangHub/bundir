/* Intentionally public Supabase anon JWT; no database service key is exposed. */
(() => {
  "use strict";
  const endpoint="https://wwpdejvtvevdzyvhvnvh.supabase.co/functions/v1/bundir-shop";
  const publicKey="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Ind3cGRlanZ0dmV2ZHp5dmh2bnZoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNjgwNDcsImV4cCI6MjExMjk0NDA0N30.EnC5AqdHtF_07xwA-hNZ0mUWR708g_ud_eZ0tjtJHZY";
  const headers={apikey:publicKey,Authorization:"Bearer "+publicKey,"Content-Type":"application/json"};
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  let offers=[], saved=new Map(), query="", session=crypto.randomUUID();
  const listKey="bundir-shop-list-v2";
  const cleanQuery=value=>typeof value==="string"?value.trim().replace(/\s+/g," ").slice(0,150):"";
  const entryKey=(id,q)=>JSON.stringify([id,q]);
  try{
    session=sessionStorage.getItem("bundir-referral-session")||session;
    sessionStorage.setItem("bundir-referral-session",session);
    const entries=JSON.parse(localStorage.getItem(listKey)||"null");
    if(Array.isArray(entries)){
      for(const v of entries.slice(0,200)){
        if(v&&typeof v.id==="string"){const q=cleanQuery(v.query);saved.set(entryKey(v.id,q),{id:v.id,query:q});}
      }
    }else{
      const ids=JSON.parse(localStorage.getItem("bundir-shop-list")||"[]");
      if(Array.isArray(ids))for(const id of ids.filter(v=>typeof v==="string").slice(0,200))saved.set(entryKey(id,""),{id,query:""});
    }
  }catch{}
  async function request(body){
    const res=await fetch(endpoint,{headers,cache:"no-store",...(body?{method:"POST",body:JSON.stringify(body),keepalive:true}:{method:"GET"})});
    const data=await res.json();
    if(!res.ok)throw Error(data.error||"Service temporarily unavailable. Please retry.");
    return data;
  }
  function persist(){try{localStorage.setItem(listKey,JSON.stringify([...saved.values()]));}catch{}}
  // Search only known store-home links. Product-specific and third-party
  // paid destinations stay exactly as configured by the catalog.
  const searchStores={
    amazon:{host:"amazon.com",path:"/s",param:"k"},
    ebay:{host:"ebay.com",path:"/sch/i.html",param:"_nkw"},
    target:{host:"target.com",path:"/s",param:"searchTerm"},
    walmart:{host:"walmart.com",path:"/search",param:"q"}
  };
  function destination(o,q){
    const url=new URL(o.destination);
    if(url.protocol!=="https:"||url.username||url.password||url.port)throw Error("Invalid store link");
    const config=searchStores[o.merchant_id];
    const home=url.pathname==="/" && config && [config.host,"www."+config.host].includes(url.hostname);
    const permitted=o.compensation==="none"||(o.merchant_id==="amazon"&&o.compensation==="affiliate"&&url.searchParams.has("tag"));
    const searching=Boolean(q&&home&&permitted);
    if(searching){
      url.pathname=config.path;
      url.searchParams.set(config.param,q);
      url.hash="";
    }
    return {url,searching};
  }
  function storeLink(o,cls,q=""){
    const {url,searching}=destination(o,q);
    const label=(searching?"Find at ":"Shop ")+o.merchant+(o.compensation==="affiliate"?" (paid link)":o.compensation==="cpc"?" (sponsored)":"");
    const a=el("a",cls,label+" ↗");
    a.href=url.href;a.target="_blank";a.rel="noopener noreferrer"+(o.compensation!=="none"?" sponsored":"");
    a.setAttribute("aria-label",label+(searching?" for "+q:"")+" (opens in a new tab)");
    const track=()=>{request({action:"click",offer_id:o.id,session}).catch(()=>{});};
    a.addEventListener("click",track);
    a.addEventListener("auxclick",e=>{if(e.button===1)track();});
    return a;
  }
  function render(){
    $("live-offers").replaceChildren();$("live-shopping-list").replaceChildren();
    let visible=0;
    for(const o of offers){
      const {searching}=destination(o,query);
      const matching= !query || searching || query.toLowerCase().split(" ").every(word=>(o.title+" "+o.category+" "+o.merchant).toLowerCase().includes(word));
      if(!matching)continue;
      visible++;
      const card=el("article","rounded-2xl border border-slate-200 bg-white p-5 flex flex-col gap-3 shadow-sm");
      card.append(el("p","text-xs font-bold uppercase tracking-wide text-indigo-600",o.category),el("h3","font-black text-xl text-slate-900",o.merchant),el("p","text-sm text-slate-600",searching?"Search for: "+query:o.title));
      if(!searching&&Number.isInteger(o.price_cents))card.append(el("p","font-bold text-slate-900","Last listed: "+new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(o.price_cents/100)+" • confirm at store"));
      card.append(el("p","text-xs text-slate-500",o.compensation==="affiliate"?"Paid link — Bundir may earn commission.":o.compensation==="cpc"?"Sponsored referral — Bundir may earn from eligible clicks.":"Direct store link • no paid partnership configured."));
      if(o.merchant_id==="amazon")card.append(el("p","text-xs text-slate-600","No Bundir rewards, cashback or bundle discounts apply to Amazon links or purchases."));
      card.append(storeLink(o,"mt-auto block text-center bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl py-3 px-4",query));
      const item=searching?query:"",key=entryKey(o.id,item);
      const b=el("button","border border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-semibold rounded-xl py-2 px-4",saved.has(key)?"Remove from shopping list":item?"Save item to shopping list":"Add to shopping list");
      b.type="button";b.setAttribute("aria-pressed",String(saved.has(key)));
      b.addEventListener("click",()=>{if(saved.has(key))saved.delete(key);else if(saved.size<200)saved.set(key,{id:o.id,query:item});else {alert("Your shopping list is full. Remove an item first.");return;}persist();render();});
      card.append(b);$("live-offers").append(card);
    }
    const status=$("shop-query-status");
    status.hidden=!query;
    status.textContent=query?(visible?"Looking for: "+query+" — choose a retailer below.":"No matching retailer links available. Try another search or refresh stores."):"";
    for(const [key,entry] of saved){
      const o=offers.find(o=>o.id===entry.id);
      if(!o)continue;
      const row=el("li","flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-3");
      row.append(el("span","font-semibold text-slate-800",o.merchant+" — "+(entry.query||o.title)),storeLink(o,"text-sm font-bold text-indigo-700 underline",entry.query));
      const remove=el("button","text-sm font-semibold text-slate-600 hover:text-indigo-700","Remove");
      remove.type="button";remove.setAttribute("aria-label","Remove "+(entry.query||o.title)+" from "+o.merchant);
      remove.addEventListener("click",()=>{saved.delete(key);persist();render();});
      row.append(remove);
      if(o.merchant_id==="amazon")row.append(el("p","w-full text-xs text-slate-600","Amazon links and purchases are excluded from Bundir rewards and bundle discounts."));
      $("live-shopping-list").append(row);
    }
    const n=[...saved.values()].filter(entry=>offers.some(o=>o.id===entry.id)).length;
    $("live-list-count").textContent=String(n);
    if(!n)$("live-shopping-list").append(el("li","text-sm text-slate-500","Save an item or retailer above, then visit each store from your list."));
  }
  const input=$("shop-query");
  const updateQuery=()=>{query=cleanQuery(input.value);render();};
  input.addEventListener("input",updateQuery);
  $("shop-search").addEventListener("submit",e=>{e.preventDefault();updateQuery();});
  $("shop-clear-query").addEventListener("click",()=>{input.value="";updateQuery();input.focus();});
  async function load(){
    $("shop-status").textContent="Loading live retailer catalog…";
    try{
      const data=await request();
      if(!Array.isArray(data.offers))throw Error("Invalid catalog");
      offers=data.offers.filter(o=>typeof o.id==="string"&&typeof o.destination==="string"&&o.destination.startsWith("https://"));
      render();$("shop-status").textContent=offers.length?"Retailer links loaded. Purchases, prices and shipping are handled by each store.":"No retailer links available.";
    }catch{$("shop-status").textContent="Live retailer catalog could not be loaded. Please select Refresh stores.";}
  }
  $("shop-retry").addEventListener("click",load);
  $("clear-live-list").addEventListener("click",()=>{saved.clear();persist();render();});
  const form=$("partner-form"),submit=form.querySelector("button[type=submit]");
  form.addEventListener("submit",async e=>{
    e.preventDefault();if(!form.reportValidity()||submit.disabled)return;
    submit.disabled=true;$("partner-status").textContent="Submitting request…";
    const d=new FormData(form);
    try{
      const data=await request({action:"apply",company:d.get("company"),email:d.get("email"),website:d.get("website"),interest:d.get("interest")});
      if(data.status==="received"){$("partner-status").textContent="Your request has been saved for review. No fees have been charged.";form.reset();}
      else if(data.status==="duplicate")$("partner-status").textContent="A request with this email was already submitted today.";
      else $("partner-status").textContent="Could not save request. Please retry later.";
    }catch(err){$("partner-status").textContent=err.message;}
    finally{submit.disabled=false;}
  });
  load();
})();
