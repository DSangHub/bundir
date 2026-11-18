-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Partner Merchants & Service Providers
CREATE TABLE merchants (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  domain TEXT NOT NULL,
  vertical TEXT NOT NULL CHECK (vertical IN (
    'clothing', 'tires', 'phones', 'accessories', 'shoes', 'jewelry',
    'insurance', 'telecom', 'banking', 'brokerage'
  )),
  tier_type TEXT NOT NULL CHECK (tier_type IN ('retail', 'enterprise')),
  integration_method TEXT NOT NULL CHECK (integration_method IN ('shopify_direct', 'affiliate_postback', 'enterprise_api')),
  
  -- Discount & Commission Rules
  retail_discount_pct NUMERIC(5,2) DEFAULT 0.00,       -- e.g., 10.00 for 10%
  single_service_bonus NUMERIC(10,2) DEFAULT 0.00,     -- Big business 1-item bonus
  multi_bundle_bonus NUMERIC(10,2) DEFAULT 0.00,       -- Big business 2+ item bonus
  max_discount_cap NUMERIC(10,2),                      -- Set to 25.00 for insurance
  
  -- Integration Credentials / Config
  affiliate_base_url TEXT,
  shopify_store_domain TEXT,
  webhook_secret TEXT,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Sponsored Ad Campaigns (Subsidize extra bundle discounts)
CREATE TABLE ad_sponsors (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  sponsor_name TEXT NOT NULL,
  bonus_amount NUMERIC(10,2) NOT NULL DEFAULT 25.00,
  min_bundle_items INT NOT NULL DEFAULT 2,
  remaining_budget NUMERIC(12,2) NOT NULL,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Universal User Bundle Sessions
CREATE TABLE bundles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID, -- Nullable for guest sessions before email/login capture
  guest_email TEXT,
  status TEXT NOT NULL DEFAULT 'building' CHECK (status IN (
    'building',       -- User adding items
    'locked',         -- User clicked checkout, outbound links generated
    'partial',        -- Only 1 item converted so far (no retail bundle discount yet)
    'qualified',      -- 2+ items converted -> full bundle + ad discount unlocked
    'settled'         -- Rebates/cashback paid out
  )),
  ad_sponsor_id UUID REFERENCES ad_sponsors(id),
  ad_bonus_locked NUMERIC(10,2) DEFAULT 0.00,
  total_earned_discount NUMERIC(10,2) DEFAULT 0.00,
  expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '48 hours'),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. Individual Items / Services Inside a Bundle
CREATE TABLE bundle_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  bundle_id UUID NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  external_product_id TEXT,
  product_url TEXT NOT NULL,
  title TEXT NOT NULL,
  quoted_price NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  
  -- Outbound Tracking & Conversion State
  tracking_token TEXT UNIQUE NOT NULL, -- Passed as SubID / cart attribute to retail site
  conversion_status TEXT NOT NULL DEFAULT 'pending' CHECK (conversion_status IN (
    'pending', 'clicked', 'converted', 'rejected'
  )),
  merchant_order_id TEXT,
  verified_order_amount NUMERIC(10,2),
  calculated_discount NUMERIC(10,2) DEFAULT 0.00,
  converted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. Webhook Deduplication Log (Prevents double-crediting retried webhooks)
CREATE TABLE webhook_events (
  event_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  payload JSONB NOT NULL,
  processed_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_bundle_items_token ON bundle_items(tracking_token);
CREATE INDEX idx_bundle_items_bundle ON bundle_items(bundle_id);
