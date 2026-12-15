// Bundir public retail API. JWT gateway verifies the public anon token.
const ORIGINS = new Set(["https://bundir.com","https://www.bundir.com"]);
const apiUrl = Deno.env.get("SUPABASE_URL");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const offerId = /^[a-z0-9-]{1,80}$/;

function headers(origin) {
  return {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : "https://www.bundir.com",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}
function json(origin, data, status=200) {
  return new Response(JSON.stringify(data), {status, headers:headers(origin)});
}
async function db(path, body) {
  if (!apiUrl || !serviceKey) throw new Error("Missing server configuration");
  const res = await fetch(apiUrl+"/rest/v1/"+path,{
    method:body===undefined?"GET":"POST",
    headers:{apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  if (!res.ok) {
    console.error("Bundir data operation failed",res.status);
    throw new Error("Database unavailable");
  }
  return await res.json();
}
function secureUrl(value, allowedHosts) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if(url.protocol !== "https:" || url.username || url.password || url.port ||
      (allowedHosts && !allowedHosts.includes(url.hostname.toLowerCase()))) return null;
    return url.href;
  } catch { return null; }
}
async function catalog(id) {
  const fields = "id,title,category,direct_url,affiliate_url,price_cents,price_checked_at,bundir_merchants!inner(id,name,active,authorized_hosts,revenue_model,agreement_approved)";
  const query = "bundir_offers?select="+encodeURIComponent(fields)+"&active=eq.true&bundir_merchants.active=eq.true&order=id.asc&limit=200"+(id?"&id=eq."+encodeURIComponent(id):"");
  const rows = await db(query);
  return rows.flatMap(row=>{
    const m=row.bundir_merchants;
    const affiliate=m.agreement_approved && m.revenue_model==="affiliate" && row.affiliate_url;
    const destination=secureUrl(affiliate?row.affiliate_url:row.direct_url,m.authorized_hosts);
    if(!destination) return [];
    const checked=Date.parse(row.price_checked_at || "");
    const recent=Number.isFinite(checked) && checked <= Date.now() && Date.now()-checked<86400000;
    return [{
      id:row.id, merchant:m.name, merchant_id:m.id, title:row.title, category:row.category,
      destination, compensation:affiliate?"affiliate":m.agreement_approved&&m.revenue_model==="cpc"?"cpc":"none",
      price_cents:recent?row.price_cents:null, price_checked_at:recent?row.price_checked_at:null,
    }];
  });
}
async function readBody(req) {
  if (!(req.headers.get("content-type") || "").toLowerCase().includes("application/json")) throw new Error("Invalid JSON");
  if (!req.body || Number(req.headers.get("content-length") || 0) > 4096) throw new Error("Body too large");
  const reader = req.body.getReader();
  const decoder = new TextDecoder(); let text = "", size = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.byteLength;
    if(size>4096) { await reader.cancel(); throw new Error("Body too large"); }
    text += decoder.decode(item.value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
}
async function digest(value) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw",enc.encode(serviceKey),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const signature = await crypto.subtle.sign("HMAC",key,enc.encode(value));
  return Array.from(new Uint8Array(signature),x=>x.toString(16).padStart(2,"0")).join("");
}
async function networkHash(req,day) {
  // Short-lived pseudonym only. Forwarded headers are a best-effort fraud signal,
  // never a proof of human traffic. CPC events always require manual review.
  const ip=(req.headers.get("x-real-ip")||req.headers.get("cf-connecting-ip")||req.headers.get("x-forwarded-for")||"").split(",")[0].trim();
  if (!ip || !/^[0-9a-f:.]{3,64}$/i.test(ip)) return null;
  return await digest("network:"+day+":"+ip);
}
Deno.serve(async req=>{
  const origin=req.headers.get("origin")||"";
  if(origin&&!ORIGINS.has(origin)) return json(origin,{error:"Origin not permitted"},403);
  if(req.method==="OPTIONS") return new Response(null,{status:204,headers:headers(origin)});
  try {
    if(req.method==="GET") return json(origin,{offers:await catalog()});
    if(req.method!=="POST") return json(origin,{error:"Method not allowed"},405);
    if(!ORIGINS.has(origin)) return json(origin,{error:"Origin required"},403);
    let body;
    try { body=await readBody(req); } catch { return json(origin,{error:"Invalid request body"},400); }
    if(!body || typeof body!=="object" || Array.isArray(body)) return json(origin,{error:"Invalid request"},400);
    const day=new Date().toISOString().slice(0,10);
    const network=await networkHash(req,day);
    if(body.action==="click") {
      if(typeof body.offer_id!=="string"||!offerId.test(body.offer_id)||typeof body.session!=="string"||!uuid.test(body.session)) return json(origin,{error:"Invalid click"},400);
      if(!(await catalog(body.offer_id)).length) return json(origin,{error:"Offer unavailable"},404);
      const session=await digest("session:"+day+":"+body.session.toLowerCase());
      const result=await db("rpc/bundir_record_click",{p_offer:body.offer_id,p_session:session,p_network:network});
      return json(origin,{status:result},result==="rate_limited"?429:result==="missing"?404:200);
    }
    if(body.action==="apply") {
      const company=typeof body.company==="string"?body.company.trim():"";
      const email=typeof body.email==="string"?body.email.trim().toLowerCase():"";
      const website=secureUrl(typeof body.website==="string"?body.website.trim():"");
      const interest=body.interest;
      if(company.length<2||company.length>100||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!website||!["affiliate","cpc","sponsor","retailer"].includes(interest)) return json(origin,{error:"Please provide a valid company, email, HTTPS website and partnership choice."},400);
      const result=await db("rpc/bundir_submit_partner",{p_company:company,p_email:email,p_website:website,p_interest:interest,p_network:network});
      return json(origin,{status:result},result==="rate_limited"?429:200);
    }
    return json(origin,{error:"Unsupported action"},400);
  } catch {
    return json(origin,{error:"Shopping service temporarily unavailable"},503);
  }
});
