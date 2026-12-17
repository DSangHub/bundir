/* Intentionally public Supabase anon JWT; no database service key is exposed. */
(() => {
  "use strict";
  const endpoint="https://wwpdejvtvevdzyvhvnvh.supabase.co/functions/v1/bundir-shop";
  const publicKey="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Ind3cGRlanZ0dmV2ZHp5dmh2bnZoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNjgwNDcsImV4cCI6MjExMjk0NDA0N30.EnC5AqdHtF_07xwA-hNZ0mUWR708g_ud_eZ0tjtJHZY";
  const headers={apikey:publicKey,Authorization:"Bearer "+publicKey,"Content-Type":"application/json"};
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  let offers=[], saved=new Set(), session=crypto.randomUUID();
  try{
    session=sessionStorage.getItem("bundir-referral-session")||session;
    sessionStorage.setItem("bundir-referral-session",session);
    const ids=JSON.parse(localStorage.getItem("bundir-shop-list")||"[]");
    if(Array.isArray(ids))saved=new Set(ids.filter(v=>typeof v==="string").slice(0,200));
  }catch{}
  async function request(body){
    const res=await fetch(endpoint,{headers,cache:"no-store",...(body?{method:"POST",body:JSON.stringify(body),keepalive:true}:{method:"GET"})});
    const data=await res.json();
    if(!res.ok)throw Error(data.error||"Service temporarily unavailable. Please retry.");
    return data;
  }
  function persist(){try{localStorage.setItem("bundir-shop-list",JSON.stringify([...saved]));}catch{}}
  function storeLink(o,cls){
    const paid=o.compensation==="affiliate", label="Shop "+o.merchant+(paid?" (paid link)":"");
    const a=el("a",cls,label+" ↗"),url=new URL(o.destination);
    if(url.protocol!=="https:"||url.username||url.password)throw Error("Invalid store link");
    a.href=url.href;a.target="_blank";a.rel="noopener noreferrer sponsored";
    a.setAttribute("aria-label",label+" (opens in a new tab)");
    const track=()=>{request({action:"click",offer_id:o.id,session}).catch(()=>{});};
    a.addEventListener("click",track);
    a.addEventListener("auxclick",e=>{if(e.button===1)track();});
    return a;
  }
  function render(){
    $("live-offers").replaceChildren();$("live-shopping-list").replaceChildren();
    for(const o of offers){
      const card=el("article","rounded-2xl border border-slate-200 bg-white p-5 flex flex-col gap-3 shadow-sm");
      card.append(el("p","text-xs font-bold uppercase tracking-wide text-indigo-600",o.category),el("h3","font-black text-xl text-slate-900",o.merchant),el("p","text-sm text-slate-600",o.title));
      if(Number.isInteger(o.price_cents))card.append(el("p","font-bold text-slate-900","Last listed: "+new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(o.price_cents/100)+" • confirm at store"));
      card.append(el("p","text-xs text-slate-500",o.compensation==="affiliate"?"Paid link — Bundir may earn commission.":o.compensation==="cpc"?"Sponsored referral — Bundir may earn from eligible clicks.":"Direct store link • no paid partnership configured."));
      if(o.merchant_id==="amazon")card.append(el("p","text-xs text-slate-600","No Bundir rewards, cashback or bundle discounts apply to Amazon links or purchases."));
      card.append(storeLink(o,"mt-auto block text-center bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl py-3 px-4"));
      const b=el("button","border border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-semibold rounded-xl py-2 px-4",saved.has(o.id)?"Remove from shopping list":"Add to shopping list");
      b.type="button";b.setAttribute("aria-pressed",String(saved.has(o.id)));
      b.addEventListener("click",()=>{saved.has(o.id)?saved.delete(o.id):saved.add(o.id);persist();render();});
      card.append(b);$("live-offers").append(card);
      if(saved.has(o.id)){
        const row=el("li","flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-3");
        row.append(el("span","font-semibold text-slate-800",o.merchant+" — "+o.title),storeLink(o,"text-sm font-bold text-indigo-700 underline")); 
        if(o.merchant_id==="amazon")row.append(el("p","w-full text-xs text-slate-600","Amazon links and purchases are excluded from Bundir rewards and bundle discounts."));
        $("live-shopping-list").append(row);
      }
    }
    const n=offers.filter(o=>saved.has(o.id)).length;$("live-list-count").textContent=String(n);
    if(!n)$("live-shopping-list").append(el("li","text-sm text-slate-500","Add retailers above, then visit each store from your list."));
  }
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
