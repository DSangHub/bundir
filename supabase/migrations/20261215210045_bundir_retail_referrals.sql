-- Bundir retail referral backend. The existing simulator is not a payment system.
create table public.bundir_merchants (
  id text primary key check (id ~ '^[a-z0-9-]{1,50}$'),
  name text not null check (char_length(name) between 1 and 100),
  website text not null check (website ~ '^https://'),
  authorized_hosts text[] not null check (cardinality(authorized_hosts) > 0),
  active boolean not null default true,
  revenue_model text not null default 'direct' check (revenue_model in ('direct','affiliate','cpc')),
  agreement_approved boolean not null default false,
  cpc_rate_cents integer not null default 0 check (cpc_rate_cents between 0 and 10000),
  daily_cap_cents integer not null default 0 check (daily_cap_cents between 0 and 10000000),
  created_at timestamptz not null default now(),
  check (revenue_model <> 'cpc' or not agreement_approved or (cpc_rate_cents > 0 and daily_cap_cents >= cpc_rate_cents))
);
create table public.bundir_offers (
  id text primary key check (id ~ '^[a-z0-9-]{1,80}$'),
  merchant_id text not null references public.bundir_merchants(id),
  title text not null check (char_length(title) between 1 and 150),
  category text not null check (char_length(category) between 1 and 60),
  direct_url text not null check (direct_url ~ '^https://'),
  affiliate_url text check (affiliate_url is null or affiliate_url ~ '^https://'),
  active boolean not null default true,
  price_cents integer check (price_cents >= 0),
  price_checked_at timestamptz,
  created_at timestamptz not null default now(),
  check (price_cents is null or price_checked_at is not null)
);
create index bundir_offers_merchant_idx on public.bundir_offers(merchant_id);
create table public.bundir_clicks (
  id uuid primary key default gen_random_uuid(),
  merchant_id text not null references public.bundir_merchants(id),
  offer_id text not null references public.bundir_offers(id),
  event_day date not null,
  session_hash text not null check (session_hash ~ '^[a-f0-9]{64}$'),
  network_hash text check (network_hash is null or network_hash ~ '^[a-f0-9]{64}$'),
  channel text not null check (channel in ('direct','affiliate','cpc')),
  cpc_candidate_cents integer not null default 0 check (cpc_candidate_cents >= 0),
  review_status text not null default 'not_billable' check (review_status in ('not_billable','pending_review','approved','rejected')),
  created_at timestamptz not null default now(),
  unique(merchant_id,event_day,session_hash),
  check ((channel='cpc' and cpc_candidate_cents>0 and review_status <> 'not_billable') or (cpc_candidate_cents=0 and review_status='not_billable'))
);
create index bundir_clicks_network_day_idx on public.bundir_clicks(network_hash,event_day) where network_hash is not null;
create index bundir_clicks_merchant_day_idx on public.bundir_clicks(merchant_id,event_day);
create index bundir_clicks_offer_idx on public.bundir_clicks(offer_id);
create table public.bundir_partner_requests (
  id uuid primary key default gen_random_uuid(),
  company_name text not null,
  contact_email text not null,
  website text not null check (website ~ '^https://'),
  interest text not null check (interest in ('affiliate','cpc','sponsor','retailer')),
  status text not null default 'pending' check (status in ('pending','reviewed','accepted','declined')),
  network_hash text,
  event_day date not null,
  created_at timestamptz not null default now(),
  unique(contact_email,event_day)
);
create index bundir_requests_network_day_idx on public.bundir_partner_requests(network_hash,event_day);
create table public.bundir_affiliate_conversions (
  id uuid primary key default gen_random_uuid(),
  merchant_id text not null references public.bundir_merchants(id),
  provider text not null,
  provider_event_id text not null,
  commission_cents integer not null check (commission_cents >= 0),
  currency text not null default 'USD' check (currency = 'USD'),
  status text not null default 'pending' check (status in ('pending','approved','reversed')),
  occurred_at timestamptz not null,
  unique(provider,provider_event_id)
);
create index bundir_conversions_merchant_idx on public.bundir_affiliate_conversions(merchant_id,occurred_at);

alter table public.bundir_merchants enable row level security;
alter table public.bundir_offers enable row level security;
alter table public.bundir_clicks enable row level security;
alter table public.bundir_partner_requests enable row level security;
alter table public.bundir_affiliate_conversions enable row level security;
revoke all on public.bundir_merchants, public.bundir_offers, public.bundir_clicks, public.bundir_partner_requests, public.bundir_affiliate_conversions from public, anon, authenticated;
grant select on public.bundir_merchants,public.bundir_offers to service_role;
grant select,insert on public.bundir_clicks,public.bundir_partner_requests to service_role;
-- Locking the campaign row requires UPDATE privilege; the function never changes it.
grant update on public.bundir_merchants to service_role;

create function public.bundir_record_click(p_offer text,p_session text,p_network text)
returns text language plpgsql security invoker set search_path='' as $$
declare
  m public.bundir_merchants%rowtype;
  o public.bundir_offers%rowtype;
  d date := (now() at time zone 'UTC')::date;
  selected_channel text := 'direct';
  candidate integer := 0;
  spent bigint := 0;
begin
  if p_session is null or p_session !~ '^[a-f0-9]{64}$' or (p_network is not null and p_network !~ '^[a-f0-9]{64}$') then return 'invalid'; end if;
  select * into o from public.bundir_offers where id=p_offer and active;
  if not found then return 'missing'; end if;
  -- Serialize by network and merchant; cap activity and avoid overspending.
  if p_network is not null then
    perform pg_advisory_xact_lock(hashtextextended('bundir-network:'||p_network||':'||d::text,0));
    if (select count(*) from public.bundir_clicks where network_hash=p_network and event_day=d) >= 25 then return 'rate_limited'; end if;
  end if;
  select * into m from public.bundir_merchants where id=o.merchant_id and active for update;
  if not found then return 'missing'; end if;
  if exists(select 1 from public.bundir_clicks where merchant_id=m.id and event_day=d and session_hash=p_session) then return 'duplicate'; end if;
  if m.agreement_approved and m.revenue_model='affiliate' and o.affiliate_url is not null then
    selected_channel := 'affiliate';
  elsif m.agreement_approved and m.revenue_model='cpc' and p_network is not null and
    not exists(select 1 from public.bundir_clicks where merchant_id=m.id and event_day=d and network_hash=p_network and cpc_candidate_cents>0) then
    select coalesce(sum(cpc_candidate_cents),0) into spent from public.bundir_clicks where merchant_id=m.id and event_day=d and review_status in ('pending_review','approved');
    if m.cpc_rate_cents>0 and spent+m.cpc_rate_cents<=m.daily_cap_cents then
      selected_channel := 'cpc'; candidate := m.cpc_rate_cents;
    end if;
  end if;
  insert into public.bundir_clicks(merchant_id,offer_id,event_day,session_hash,network_hash,channel,cpc_candidate_cents,review_status)
    values(m.id,o.id,d,p_session,p_network,selected_channel,candidate,case when candidate>0 then 'pending_review' else 'not_billable' end)
    on conflict(merchant_id,event_day,session_hash) do nothing;
  if not found then return 'duplicate'; end if;
  return 'recorded';
end $$;
revoke all on function public.bundir_record_click(text,text,text) from public, anon, authenticated;
grant execute on function public.bundir_record_click(text,text,text) to service_role;

create function public.bundir_submit_partner(p_company text,p_email text,p_website text,p_interest text,p_network text)
returns text language plpgsql security invoker set search_path='' as $$
declare d date := (now() at time zone 'UTC')::date;
begin
  if p_network is not null then
    perform pg_advisory_xact_lock(hashtextextended('bundir-apply:'||p_network||':'||d::text,0));
    if (select count(*) from public.bundir_partner_requests where network_hash=p_network and event_day=d)>=5 then return 'rate_limited'; end if;
  end if;
  insert into public.bundir_partner_requests(company_name,contact_email,website,interest,network_hash,event_day)
    values(p_company,lower(p_email),p_website,p_interest,p_network,d) on conflict(contact_email,event_day) do nothing;
  if not found then return 'duplicate'; end if;
  return 'received';
end $$;
revoke all on function public.bundir_submit_partner(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.bundir_submit_partner(text,text,text,text,text) to service_role;

create view public.bundir_daily_click_report with (security_invoker=true) as
select merchant_id,event_day,count(*) as unique_click_sessions,
count(*) filter (where channel='affiliate') as affiliate_link_clicks,
count(*) filter (where review_status='pending_review') as cpc_pending_clicks,
coalesce(sum(cpc_candidate_cents) filter (where review_status='pending_review'),0) as pending_cpc_cents,
coalesce(sum(cpc_candidate_cents) filter (where review_status='approved'),0) as approved_cpc_cents
from public.bundir_clicks group by merchant_id,event_day;
revoke all on public.bundir_daily_click_report from public,anon,authenticated;
grant select on public.bundir_daily_click_report to service_role;

-- Direct, non-compensated browse links. No merchant is represented as a partner.
insert into public.bundir_merchants(id,name,website,authorized_hosts) values
('amazon','Amazon','https://www.amazon.com/',array['www.amazon.com','amazon.com']),
('walmart','Walmart','https://www.walmart.com/',array['www.walmart.com','walmart.com']),
('target','Target','https://www.target.com/',array['www.target.com','target.com']),
('ebay','eBay','https://www.ebay.com/',array['www.ebay.com','ebay.com']);
insert into public.bundir_offers(id,merchant_id,title,category,direct_url) values
('amazon-shop','amazon','Browse Amazon','Marketplace','https://www.amazon.com/'),
('walmart-shop','walmart','Browse Walmart','General merchandise','https://www.walmart.com/'),
('target-shop','target','Browse Target','Home & everyday essentials','https://www.target.com/'),
('ebay-shop','ebay','Browse eBay','Marketplace','https://www.ebay.com/');
