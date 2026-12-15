import express from 'express';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const app = express();

// Capture raw body for Shopify HMAC-SHA256 webhook verification
app.use(express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  }
}));

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

/**
 * Helper: Build outbound redirect URL per retail integration type
 */
function buildRetailCheckoutUrl(merchant, item) {
  const token = item.tracking_token;

  if (merchant.integration_method === 'shopify_direct') {
    // Shopify Cart Permalink with auto-applied bundle code & tracking note
    const url = new URL(`https://${merchant.shopify_store_domain}/cart/${item.external_product_id}:1`);
    url.searchParams.set('discount', 'BUNDLR_VIP');
    url.searchParams.set('attributes[bundlr_token]', token);
    return url.toString();
  }

  if (merchant.integration_method === 'affiliate_postback') {
    // Standard Affiliate Network SubID injection (Impact / CJ / Rakuten)
    const url = new URL(merchant.affiliate_base_url);
    url.searchParams.set('u', item.product_url);
    url.searchParams.set('subId1', token); // Impact/Rakuten SubID
    url.searchParams.set('sid', token);    // CJ Affiliate SID
    return url.toString();
  }

  // Enterprise / Financial / Insurance OAuth or Lead Pass
  const url = new URL(item.product_url);
  url.searchParams.set('bundlr_ref', token);
  return url.toString();
}

/**
 * Helper: Core Rule-of-Two Settlement & Insurance Cap Engine
 * Runs every time a retail order or service signup converts
 */
async function evaluateBundleSettlement(bundleId) {
  const { data: bundle } = await supabase
    .from('bundles')
    .select('*, ad_sponsors(*)')
    .eq('id', bundleId)
    .single();

  const { data: items } = await supabase
    .from('bundle_items')
    .select('*, merchants(*)')
    .eq('bundle_id', bundleId);

  const convertedItems = items.filter(i => i.conversion_status === 'converted');
  const convertedCount = convertedItems.length;
  const isQualifiedBundle = convertedCount >= 2;

  let totalDiscount = 0;

  for (const item of convertedItems) {
    const m = item.merchants;
    let itemDiscount = 0;

    if (m.tier_type === 'retail') {
      // Rule of Two: Retail items only get bundle discount if 2+ items converted
      if (isQualifiedBundle) {
        const rate = convertedCount >= 3
          ? Math.max(Number(m.retail_discount_pct), 15) // Escalate to 15%+ on 3+ items
          : Number(m.retail_discount_pct);
        itemDiscount = (Number(item.verified_order_amount) * rate) / 100;
      }
    } else {
      // Enterprise / Big Business: Single item gets base bonus; 2+ items escalates
      itemDiscount = isQualifiedBundle
        ? Number(m.multi_bundle_bonus)
        : Number(m.single_service_bonus);
    }

    // Enforce regulatory cap (e.g., Insurance strictly capped at $25)
    if (m.max_discount_cap !== null && itemDiscount > Number(m.max_discount_cap)) {
      itemDiscount = Number(m.max_discount_cap);
    }

    totalDiscount += itemDiscount;

    await supabase
      .from('bundle_items')
      .update({ calculated_discount: itemDiscount.toFixed(2) })
      .eq('id', item.id);
  }

  // Add Sponsored Ad Bonus once 2+ items convert
  const adBonus = isQualifiedBundle ? Number(bundle.ad_bonus_locked || 0) : 0;
  totalDiscount += adBonus;

  const newStatus = convertedCount === 0
    ? 'locked'
    : isQualifiedBundle
      ? 'qualified'
      : 'partial';

  await supabase
    .from('bundles')
    .update({
      status: newStatus,
      total_earned_discount: totalDiscount.toFixed(2),
      updated_at: new Date().toISOString()
    })
    .eq('id', bundleId);

  return { status: newStatus, convertedCount, totalDiscount };
}

/**
 * 1. Create or Add Item to a Bundle Session
 * POST /api/bundles/items
 */
app.post('/api/bundles/items', async (req, res) => {
  try {
    const { bundleId, merchantSlug, productUrl, externalProductId, title, quotedPrice } = req.body;

    // Look up partner merchant
    const { data: merchant, error: mErr } = await supabase
      .from('merchants')
      .select('*')
      .eq('slug', merchantSlug)
      .eq('is_active', true)
      .single();

    if (mErr || !merchant) {
      return res.status(404).json({ error: 'Merchant is not an active Bundir partner.' });
    }

    // Create bundle if none exists yet
    let activeBundleId = bundleId;
    if (!activeBundleId) {
      const { data: activeAd } = await supabase
        .from('ad_sponsors')
        .select('*')
        .eq('is_active', true)
        .gt('remaining_budget', 25)
        .limit(1)
        .single();

      const { data: newBundle, error: bErr } = await supabase
        .from('bundles')
        .insert({
          ad_sponsor_id: activeAd?.id || null,
          ad_bonus_locked: activeAd?.bonus_amount || 0
        })
        .select()
        .single();

      if (bErr) throw bErr;
      activeBundleId = newBundle.id;
    }

    const trackingToken = `bndl_${crypto.randomBytes(12).toString('hex')}`;

    const { data: item, error: iErr } = await supabase
      .from('bundle_items')
      .insert({
        bundle_id: activeBundleId,
        merchant_id: merchant.id,
        external_product_id: externalProductId || null,
        product_url: productUrl,
        title,
        quoted_price: quotedPrice,
        tracking_token: trackingToken
      })
      .select()
      .single();

    if (iErr) throw iErr;

    res.status(201).json({
      bundleId: activeBundleId,
      item,
      outboundUrl: buildRetailCheckoutUrl(merchant, item)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 2. Lock Bundle & Generate Multi-Site Checkout Links (Enforces >= 2 items)
 * POST /api/bundles/:bundleId/lock
 */
app.post('/api/bundles/:bundleId/lock', async (req, res) => {
  try {
    const { bundleId } = req.params;
    const { guestEmail } = req.body;

    const { data: items } = await supabase
      .from('bundle_items')
      .select('*, merchants(*)')
      .eq('bundle_id', bundleId);

    if (!items || items.length < 2) {
      return res.status(400).json({
        error: "Don't buy just 1 item! Add at least 2 items or services to unlock bundle checkout."
      });
    }

    await supabase
      .from('bundles')
      .update({ status: 'locked', guest_email: guestEmail })
      .eq('id', bundleId);

    const checkoutLinks = items.map(item => ({
      itemId: item.id,
      merchant: item.merchants.name,
      category: item.merchants.vertical,
      title: item.title,
      trackingToken: item.tracking_token,
      checkoutUrl: buildRetailCheckoutUrl(item.merchants, item)
    }));

    res.json({
      message: 'Bundle locked! Complete your purchases across these partner sites to claim your discount.',
      bundleId,
      checkoutLinks
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 3. Shopify Direct Store Webhook Receiver (orders/paid)
 * POST /api/webhooks/shopify
 */
app.post('/api/webhooks/shopify', async (req, res) => {
  try {
    const hmacHeader = req.get('X-Shopify-Hmac-SHA256');
    const webhookId = req.get('X-Shopify-Webhook-Id');
    const shopDomain = req.get('X-Shopify-Shop-Domain');

    if (!hmacHeader || !webhookId) {
      return res.status(401).send('Missing Shopify webhook headers');
    }

    // Idempotency check
    const { data: existing } = await supabase
      .from('webhook_events')
      .select('event_id')
      .eq('event_id', webhookId)
      .single();

    if (existing) return res.status(200).send('Already processed');

    // Look up store secret
    const { data: merchant } = await supabase
      .from('merchants')
      .select('*')
      .eq('shopify_store_domain', shopDomain)
      .single();

    if (!merchant) return res.status(404).send('Unknown shop');

    // Verify HMAC-SHA256 signature
    const digest = crypto
      .createHmac('sha256', merchant.webhook_secret)
      .update(req.rawBody)
      .digest('base64');

    if (!crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(hmacHeader))) {
      return res.status(401).send('Invalid HMAC signature');
    }

    // Extract bundlr_token from Shopify note_attributes
    const noteAttrs = req.body.note_attributes || [];
    const bundlrAttr = noteAttrs.find(a => a.name === 'bundlr_token');

    if (bundlrAttr?.value) {
      const { data: bundleItem } = await supabase
        .from('bundle_items')
        .update({
          conversion_status: 'converted',
          merchant_order_id: String(req.body.id),
          verified_order_amount: Number(req.body.subtotal_price),
          converted_at: new Date().toISOString()
        })
        .eq('tracking_token', bundlrAttr.value)
        .select()
        .single();

      if (bundleItem) {
        await evaluateBundleSettlement(bundleItem.bundle_id);
      }
    }

    await supabase.from('webhook_events').insert({
      event_id: webhookId,
      provider: `shopify:${shopDomain}`,
      payload: req.body
    });

    res.status(200).send('OK');
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 4. Affiliate Network Server-to-Server (S2S) Conversion Postback
 * GET /api/webhooks/affiliate-postback?subid=bndl_xxx&order_id=9912&amount=185.00&secret=...
 */
app.get('/api/webhooks/affiliate-postback', async (req, res) => {
  try {
    const { subid, order_id, amount, secret } = req.query;

    if (secret !== process.env.AFFILIATE_POSTBACK_SECRET) {
      return res.status(403).json({ error: 'Unauthorized postback' });
    }

    const eventKey = `aff_${order_id}_${subid}`;
    const { data: existing } = await supabase
      .from('webhook_events')
      .select('event_id')
      .eq('event_id', eventKey)
      .single();

    if (existing) return res.status(200).json({ status: 'duplicate_ignored' });

    const { data: bundleItem, error } = await supabase
      .from('bundle_items')
      .update({
        conversion_status: 'converted',
        merchant_order_id: String(order_id),
        verified_order_amount: Number(amount),
        converted_at: new Date().toISOString()
      })
      .eq('tracking_token', subid)
      .select()
      .single();

    if (error || !bundleItem) {
      return res.status(404).json({ error: 'Tracking token not found' });
    }

    await supabase.from('webhook_events').insert({
      event_id: eventKey,
      provider: 'affiliate_s2s',
      payload: req.query
    });

    const settlement = await evaluateBundleSettlement(bundleItem.bundle_id);

    res.json({
      status: 'recorded',
      bundleId: bundleItem.bundle_id,
      settlement
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Bundir Retail Integration API running on port ${PORT}`));
