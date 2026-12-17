# Bundir
Live website: https://www.bundir.com

## Retail referrals (production)
The static site is hosted on Vercel; `shop.js` calls the deployed Supabase Edge Function
`bundir-shop` in project `wwpdejvtvevdzyvhvnvh`. The browser uses the legacy **public anon JWT** 
required by the gateway, never the service role key. The function uses Supabase's injected server
credentials. No Vercel secret or separate server is required. Direct retailer links open the
merchant's website; Bundir does not take payment, submit orders, or represent a live discount.

- GET: active offers and exact permitted destinations.
- POST `action: "click"`: records best-effort referral events with daily pseudonymous
  session/network hashes, daily merchant/session deduplication, rate limits and CPC candidate caps.
- POST `action: "apply"`: stores partnership requests privately for review.
- The shopping list persists locally in the browser, not in a customer account.
- The previously existing bundle calculator is a demonstration; its sample discounts are not
  available offers. Legacy `javascript` and `sql` files are preserved as undeployed references.

## Private administration
Use the Supabase project Table Editor/SQL Editor (not a public dashboard):
- `bundir_merchants`: Amazon uses the user-provided tracking ID `bundir-20` once activated for affiliate links; the other initial retailers are direct links. CPC rates/caps remain zero unless separately agreed. The Amazon account may still be subject to Associates review.
- `bundir_offers`: set actual product URLs, categories and optional prices with checked timestamp.
  Add the exact permitted, tracked affiliate URL to affiliate_url and the approved hostname to the merchant's
  authorized_hosts array. Set revenue_model='affiliate' and agreement_approved=true only when
  the terms permit this use. Never invent affiliate tags, incentives or discounts. Existing direct
  destinations require authorized HTTPS hostnames; invalid ones are omitted from the catalog.
- To enable a CPC campaign after an agreement, set revenue_model='cpc', agreement_approved=true,
  cpc_rate_cents and daily_cap_cents in integer USD cents. A $0.25 click and $10/day cap would be
  25 and 1000, respectively; this is an illustration, not a rate activated by default.
- `bundir_daily_click_report`: unique click sessions, affiliate link clicks, pending CPC candidates
  and reviewed/approved CPC amounts. These counts are not proof of human traffic or sales.
- `bundir_clicks`: review suspicious/duplicate traffic and verify against merchant reports before
  changing pending_review to approved or rejected. No card charging, invoicing or cash transfer
  happens automatically.
- `bundir_partner_requests`: review contact requests. No automated approval or email notification.
- `bundir_affiliate_conversions`: import actual verified provider reports manually with unique 
  provider + provider_event_id, timestamp, amount and status. No live conversion feed is connected.

All application tables use RLS with no anonymous/authenticated direct access; the sole public API
is the narrowly defined edge handler. User-facing CORS is limited to bundir.com and www.bundir.com;
the gateway requires JWT verification. Public click tracking is inherently spoofable, so CPC amounts
are candidates only, not billable events. Raw IP addresses are not persisted by app tables; daily
hashes are generated server-side. Review retention and disclosure policies before scaling.
For schema history see `supabase/migrations/20261215210045_bundir_retail_referrals.sql`.

## Amazon Associates
Bundir’s U.S. tracking ID is `bundir-20`. The marketplace link is `https://www.amazon.com/?tag=bundir-20` and goes directly to Amazon, with a separate anonymous Bundir click event. Enable affiliate catalog routing only once the tag is ready and the live site displays its required Associate disclosure. Amazon clicks are not CPC charges or sales; reconcile commissions using the Associates reports. No simulated discounts, points, cashback or other incentives apply to Amazon links or purchases. Do not use Amazon product images/prices or API data without the applicable permissions.
