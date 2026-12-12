# Meta (WhatsApp / Facebook / Instagram) Commerce & Messaging + OTP/SMS Options for Libyan Businesses (as of Dec 2026)

Context: notes for an architect planning (a) automatic + manual WhatsApp order/reservation confirmations, (b) OTP verification, (c) product catalog on Facebook/Instagram/WhatsApp, for a Node.js + PostgreSQL ERP/e-commerce used by small Libyan merchants. Research date: 2026-12-12. Where a figure comes from a third-party mirror or vendor blog rather than Meta/provider primary pages, it is marked as such.

## 1. WhatsApp Business Platform (Cloud API) for a Libyan business: eligibility, +218 numbers, pricing 2025-2026, templates, 24h window, Node SDK and permissive libraries

### Takeaway
Libya is NOT on Meta's excluded list, so a Libyan business can use the Cloud API and message +218 users; Libya is billed at the "Rest of Africa" regional rate, which (per a third-party mirror of Meta's Oct 1 2026 rate card) is about $0.0225/marketing message and $0.0040/utility, authentication and service message. Meta's official Node SDK is archived; the practical permissive option is the MIT-licensed `whatsapp-api-js` or calling the Graph API directly over HTTPS.

### Cited Findings
**Eligibility / country restrictions**
- Businesses in Cuba, Iran, North Korea, Syria and the Crimea, Donetsk and Luhansk regions of Ukraine are not eligible for the WhatsApp Business Platform; users in those same places cannot receive Platform messages. Libya is not on the list. Türkiye was formerly restricted but has been messageable via Cloud API since May 15, 2024 — [Meta: WhatsApp Business Platform support](https://developers.facebook.com/documentation/business-messaging/whatsapp/support)
- Third-party BSP lists of blocked phone prefixes (Crimea +7978, Cuba +53, Iran +98, North Korea +850, Syria +963) do not include Libya's +218; the block is based on the user's WhatsApp number, not location — [Twilio error 63058](https://www.twilio.com/docs/api/errors/63058); [Vonage support: WhatsApp country restrictions](https://api.support.vonage.com/hc/en-us/articles/4406453102868-What-are-the-country-restrictions-for-sending-or-receiving-messages-with-the-WhatsApp-Business-Platform)
- Meta Business Verification is required to unlock certain WhatsApp API, advertising, developer, billing and spending features, and is needed to scale on the Platform (though not mandatory for all businesses) — [360dialog: Meta business verification](https://docs.360dialog.com/docs/waba-management/meta-business-verification)

**Pricing model (Meta primary source)**
- Since July 1, 2025 Meta charges per delivered message (replacing conversation-based pricing); price depends on message category and recipient market (country calling code). Only delivered messages are charged; user-to-business messages are free — [Meta: Pricing on the WhatsApp Business Platform](https://developers.facebook.com/docs/whatsapp/pricing)
- Categories: template messages = Marketing, Utility, Authentication (sendable any time); non-template messages = Service (human/AI replies) and "Meta Business Agent" (billed per token at $2.00 per million tokens, roughly 4-5 cents per message), sendable only inside an open customer-service window. Each message carries one charge based on category — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)
- 24-hour customer service window: opens when the user messages or calls the business and resets with every new user message/call; inside it, non-template (free-form) messages are allowed; outside it, only templates — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)
- Free entry point (FEP): when a user starts a chat from a Click-to-WhatsApp ad (Android/iOS), the business's reply (any category) is free and opens a free window (the fetched page summary said "up to 7 days"; historically this was 72 hours — verify on the live page). Meta Business Agent messages remain charged — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)
- Free service tier: each business phone number gets 1,000 free service messages per month (no rollover), starting October 1, 2026 — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)
- Utility templates sent inside an open service window were free from July 1, 2025, but are charged from October 1, 2026 (same date service messages became chargeable beyond the free tier) — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing). NOTE: this is a material change versus most 2025 blog posts that say in-window utility is free; confirm on the live page before costing.
- Volume tiers apply only to utility and authentication messages, aggregated per business portfolio per market per month (FEP messages excluded); tier changes announced via `account_update` webhooks since Oct 1, 2025 — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)
- Rate-card change dates: Jul 1 2025, Oct 1 2025, Jan 1 2026, Apr 1 2026, Jul 1 2026, Sep 1 2026 (auth-international eligibility across 18 markets), Oct 1 2026 (40 rate updates, 9 markets moved to standalone rates, 9 new authentication-international rates), Jan 1 2027 (announced USD/INR/IDR card changes) — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)
- Libya (+218) is billed under the "Rest of Africa" regional rate (one rate for all ~40 markets in that region). Libya was not among the 9 markets that got new authentication-international rates on Oct 1, 2026 — [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)

**Libya rate numbers (third-party mirror — verify against Meta's USD rate card CSV/PDF)**
- Libya / Rest of Africa, USD, "official Meta rates from October 1, 2026": Marketing $0.0225 (no volume tiers); Utility $0.0040; Authentication $0.0040; Authentication-international "—" (not applicable); Service $0.0040 after the first 1,000/month free. Utility/auth volume discounts step down to $0.0038 / $0.0036 / $0.0034 / $0.0032 / $0.0030 (−5% … −25%), first drop "after 100,000 messages" (breakpoints shown at 100K, 1M, 4.5M, 40M, 80M) — [useinvent.com: WhatsApp pricing Libya](https://www.useinvent.com/whatsapp-pricing/libya)
- Salesforce publishes per-message WhatsApp rate cards (e.g., Nov 2026) that can be used to cross-check the Rest of Africa row — [Salesforce Message Credits WhatsApp Rate Card Nov 2026 (PDF)](https://www.salesforce.com/en-us/wp-content/uploads/sites/4/Salesforce-Message-Credits-WhatsApp-Rate-Card-per-message-Nov-2026.pdf) (not opened in this session; Salesforce cards may include a reseller markup)

**Templates / authentication templates**
- Authentication templates are mandatory for apps sending OTPs over WhatsApp; they use preset, non-customizable text, an optional security disclaimer, an optional expiry footer (1-90 minutes in the Preview API), and one button: copy-code, one-tap autofill (Android; iOS 26+ autofills from the push notification via keyboard suggestions, earlier iOS has no autofill) or zero-tap (Android only, no button, captured via broadcast receiver). On Cloud API, "linked device security" is on by default: codes go only to the primary device — [Meta: Authentication templates](https://developers.facebook.com/docs/whatsapp/business-management-api/authentication-templates)
- Multi-language templates are supported via a `languages` parameter (Arabic not explicitly mentioned on the page) — [Meta: Authentication templates](https://developers.facebook.com/docs/whatsapp/business-management-api/authentication-templates)

**Node.js SDK / libraries**
- Meta's official `WhatsApp/WhatsApp-Nodejs-SDK` repository is archived (read-only), "archived by the owner on Jun 7, 2023"; licensed under a Meta Platforms LICENSE file (type not named on the page); no alternative recommended — [GitHub: WhatsApp-Nodejs-SDK](https://github.com/WhatsApp/WhatsApp-Nodejs-SDK)
- `whatsapp-api-js` (Secreto31126): MIT license; "lightweight, dependency-less, efficient TS library for interacting with the official WhatsApp Cloud API"; v6; Node.js and Deno topics; includes webhook GET verification and POST handler with `x-hub-signature-256` signature check using the app secret; 1,697 commits, 359 stars — [GitHub: whatsapp-api-js](https://github.com/Secreto31126/whatsapp-api-js)

### Inferences
- A Libyan merchant (or the ERP vendor acting as a Tech Provider / via a BSP) can legally use the Cloud API with a +218 number; nothing in Meta's restriction list blocks Libya.
- Cost model for order/reservation confirmations (utility templates) to Libyan customers ≈ $0.004 each (≈ $4 per 1,000) at Oct 2026 rates; marketing broadcasts ≈ $0.0225 each. Free-form replies inside the 24h window: first 1,000 service messages per number per month free, then ≈ $0.004 each. Design the ERP to (1) prefer replying within the open window, (2) track per-message category and cost in PostgreSQL from the `pricing` object in status webhooks, (3) keep rate cards as data (they change quarterly: Jan/Apr/Jul/Oct).
- Since the official Node SDK is archived, the safest architecture is a thin internal HTTP client against the Graph API (`/PHONE_NUMBER_ID/messages`) plus webhook handler with HMAC verification, optionally using MIT `whatsapp-api-js`; avoid depending on Meta's archived SDK.
- Multi-tenant ERP: each merchant needs its own WABA + phone number (or the vendor uses Embedded Signup as a Tech Provider); billing to Meta needs a payment method Meta accepts — a practical obstacle in Libya (see Gaps), which may push merchants toward a BSP that invoices them.

### Gaps
- Exact official Meta USD rate-card row for "Rest of Africa" was not opened directly (the CSV/PDF links were not exposed by the fetch); the $0.0225 / $0.0040 figures are from a third-party mirror.
- Libya-specific Meta Business Verification document acceptance (e.g., Libyan commercial registry extracts, Arabic-only documents) — no source found.
- Whether Meta can bill a Libyan business directly (accepted cards / currencies; Libyan-issued Visa/Mastercard acceptance) — no source found. BSPs (360dialog, Twilio, Infobip, etc.) may invoice instead; not verified for Libya.
- Current messaging-limit tiers for unverified vs. verified businesses (historically 250 business-initiated recipients/24h before verification) — not verified in this session.
- Template review SLAs and Meta's right to re-categorize utility templates as marketing — not verified in this session.

## 2. Unofficial WhatsApp libraries (Baileys, whatsapp-web.js): licenses and ToS / ban risk

### Takeaway
Both libraries are permissively licensed (Baileys MIT, whatsapp-web.js Apache-2.0) but are unofficial clients that WhatsApp does not allow; their own READMEs disclaim any affiliation and warn of blocking. They are unsuitable as the production channel for a commercial multi-merchant ERP.

### Cited Findings
- Baileys (WhiskeySockets): MIT license ("Copyright (c) 2026 Rajeh Taher/WhiskeySockets"); actively developed (~3,000 commits, v7.2.x migration guides); README: "This project is not affiliated, associated, authorized, endorsed by, or in any way officially connected with WhatsApp", maintainers do not condone ToS-violating use and discourage spam/bulk/automated messaging — [GitHub: WhiskeySockets/Baileys](https://github.com/WhiskeySockets/Baileys)
- whatsapp-web.js: Apache-2.0; ~23k stars, 5.2k forks; README: "WhatsApp does not allow bots or unofficial clients on their platform, so this shouldn't be considered totally safe" and "it is not guaranteed you will not be blocked by using this method" — [GitHub: wwebjs/whatsapp-web.js](https://github.com/wwebjs/whatsapp-web.js)

### Inferences
- Risk profile: the merchant's personal/business WhatsApp number can be banned (losing chat history and customer reach); no SLA; protocol changes break the library without notice; automated bulk messages are the behavior most likely to trigger bans. whatsapp-web.js also requires a headless browser session per number (resource-heavy for multi-tenant hosting).
- Acceptable only (if at all) as an explicitly opt-in, merchant-owned "experimental" connector with clear warnings; the ERP default should be the Cloud API (automatic) + wa.me links (manual).
- Licensing is not the blocker (MIT/Apache-2.0 are compatible with commercial use); ToS compliance is.

### Gaps
- No primary WhatsApp ToS clause text was fetched in this session (only the libraries' own disclaimers); quote WhatsApp's Terms of Service/Business Terms directly if a formal legal note is needed.
- No data on ban rates for Libyan numbers specifically.

## 3. Click-to-chat (wa.me) links as a free manual option

### Takeaway
wa.me links are free, official and need no API: the ERP can generate `https://wa.me/218XXXXXXXXX?text=<url-encoded message>` so a merchant clicks once to open WhatsApp with a pre-filled order/reservation confirmation and presses send manually.

### Cited Findings
- Format: `https://wa.me/<number>` where number is the full international number without plus sign, leading zeros, brackets or dashes; pre-filled text via `?text=<URL-encoded text>` (spaces → `%20`), which appears in the chat input; `wa.me/?text=...` (no number) opens a contact picker — [WhatsApp FAQ: How to use click to chat](https://faq.whatsapp.com/5913398998672934); [WhatsApp FAQ: link to WhatsApp from a different app](https://faq.whatsapp.com/425247423114725/?cms_platform=iphone)
- Meta also offers short `wa.me/message/<code>` QR/short links for pre-filled messages to a business number, editable/deletable later and hiding the phone number — [Meta: QR codes and short links](https://developers.facebook.com/documentation/business-messaging/whatsapp/qr-codes)

### Inferences
- For a Libyan customer number like 091-xxxxxxx the link becomes `https://wa.me/21891xxxxxxx?...` (drop the leading 0, prefix 218). The ERP must normalize phone numbers to E.164 at capture time (store `+21891…`, emit `21891…` for wa.me).
- Arabic pre-filled text works if UTF-8 percent-encoded (`encodeURIComponent`). Keep templates short and include order number, total in LYD, pickup/reservation time.
- Zero marginal cost and zero ban risk (a human sends it from their own app), but no delivery status, no automation, no audit trail beyond what the ERP logs as "link opened".
- Reverse direction: a "Chat with us" wa.me link on the storefront lets the customer open the 24h window, after which Cloud API service replies are cheap/free (1,000/month free tier).

### Gaps
- No official statement found on rate limits or length limits for the `text` parameter.

## 4. Meta Commerce Manager / Facebook Shops / Instagram Shopping / WhatsApp catalog: is Libya eligible, alternatives, feed formats

### Takeaway
No source confirms Libya as a supported market for Facebook Shops or Instagram Shopping (MENA markets named in sources are Saudi Arabia, UAE, Lebanon, Egypt, Algeria), and on-platform checkout is US-only; treat Shops as unavailable for Libyan merchants. The viable paths are: a Commerce Manager catalog used for WhatsApp catalog/product messages (Meta's WhatsApp catalog docs list no general country limit) and for catalog ads, the WhatsApp Business app's built-in catalog (manual), and the ERP's own web storefront linked from the Page/Instagram bio.

### Cited Findings
**Shops / Instagram Shopping eligibility**
- Meta's Commerce Eligibility Requirements: the Facebook Page or Instagram professional account must be located in a supported market to use Commerce surfaces; supported-markets lists are separate pages for Facebook and Instagram — [Meta Business Help: Commerce Eligibility Requirements](https://www.facebook.com/business/help/1627591223954487) (page body could not be fetched; requirement quoted via search snippet); [Instagram Help](https://help.instagram.com/iphone-app/1627591223954487)
- Shops are available only in supported markets meeting the Commerce Eligibility Requirements — [Meta Business Help: About Shops on Facebook and Instagram](https://www.facebook.com/business/help/2343035149322466)
- "Checkout on Facebook and Instagram is currently only supported in the United States"; elsewhere Shops send buyers to the business website or to messaging — [Meta Business Help: How to set up a Shop](https://www.facebook.com/business/help/268860861184453?id=1077620002609475) (via search snippet); Shopify lists a different, broader checkout set (AU, BR, CA, IN, JP, MX, NZ, SG, KR, UK, US) — [Shopify Help: requirements and considerations](https://help.shopify.com/en/manual/online-sales-channels/social-commerce/facebook-instagram-by-meta/requirements-and-considerations) — sources conflict.
- Instagram shopping tags launched in Saudi Arabia, UAE and Lebanon (April 28, 2019); Libya not mentioned — [MENAbytes](https://www.menabytes.com/instagram-shopping-tags-mena/). A later expansion named Egypt, Algeria, UAE, Lebanon and Saudi Arabia (article date unclear) — [Images RetailME](https://imagesretailme.com/instagram-expands-shopping-feature) (via search snippet)
- Users/merchants in unsupported regions report the error "Facebook Shops and Instagram Shopping is unavailable in your region" — [Shopify Community](https://community.shopify.com/t/how-can-i-resolve-instagram-shop-connection-issues-in-unsupported-countries/183927)

**WhatsApp catalog (Cloud API and Business app)**
- Cloud API catalogs: catalog must be uploaded to Meta (Commerce API or Commerce Manager) and connected to the WhatsApp account; message types: catalog message (thumbnail inviting browsing), single-product message, multi-product message (up to 30 products in sections), product carousel; per-phone-number commerce settings (cart enabled, catalog visible); customers submit a cart as one order received via webhook; carts can't be edited once sent; up to 99 units per item; Cloud API product messages don't show the cart icon in the chat header. The only market-specific rule on the page is India (online-selling law compliance) — no general country availability limit is listed — [Meta: WhatsApp Catalogs overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/catalogs/catalogs-overview/)
- Multi-product template messages: up to 30 products in up to 10 sections; require WhatsApp v2.22.24+; single-product templates have forwarding disabled; if no items match the catalog the message is not sent — [Meta: share products](https://developers.facebook.com/docs/whatsapp/cloud-api/guides/sell-products-and-services/share-products); [Meta: MPM templates](https://developers.facebook.com/documentation/business-messaging/whatsapp/catalogs/mpm-template-messages)
- A business needs an Ecommerce-category catalog in Commerce Manager connected to its WABA; one catalog per WABA, shareable by multiple phone numbers — [Sinch: WhatsApp catalogs](https://sinch.com/messaging/conversation-api/channels/whatsapp/catalogs/) (vendor doc)
- WhatsApp FAQ: some commerce features "are currently limited to specific regions or products"; any product allowed by the Commerce Policy may use commerce features; catalog items are auto-reviewed and disapprovals can be appealed in Commerce Manager — [WhatsApp FAQ: comply with Business Messaging and Commerce policies](https://faq.whatsapp.com/933578044281252/?helpref=faq_content); [WhatsApp Commerce Policy](https://www.facebook.com/policies_center/commerce)
- WhatsApp Business app catalog launched Nov 2019 in 7 markets (Brazil, Germany, India, Indonesia, Mexico, UK, US), "rolling out around the world soon" — [WhatsApp blog: introducing catalogs](https://blog.whatsapp.com/introducing-catalogs-for-small-businesses) (old; no later country list found)

**Product feed / Catalog API**
- Catalog Batch API endpoint `/{catalog_id}/items_batch`: CREATE payloads must include all required fields for the item type; `item_type` should be `PRODUCT_ITEM` when migrating from the legacy `/batch` endpoint; some fields renamed (e.g., `category` → `google_product_category`); batch size limit 5,000 items — [Meta: items_batch reference](https://developers.facebook.com/docs/marketing-api/reference/product-catalog/items_batch); [Meta: migrate to items_batch](https://developers.facebook.com/documentation/ads-commerce/catalog/guides/manage-catalog-items/catalog-batch-api/migrate-to-items-batch); a third-party doc says 3,000 per call — conflict, use Meta's figure.
- Typical required product fields used by integrations: `id`, `title`, `availability`, `price`, `link`, `image_link` (defaults also `description`, `condition`, `brand`) — [Zeotap: Meta Product Catalog](https://composable.zeotap.com/destinations/advertising/meta-catalog) (third-party, not Meta's official list)
- Catalog item changes can be pushed to your server via catalog webhooks — [Meta: catalog webhooks reference](https://developers.facebook.com/docs/graph-api/webhooks/reference/catalog/)
- Meta Business SDK can be used for catalog integration — [Meta: Catalog integration via Meta Business SDK](https://developers.facebook.com/documentation/ads-commerce/catalog/get-started/integrate-via-meta-sdk.md)

### Inferences
- Plan for Libya: (1) Do NOT depend on a Facebook "Shop" tab / Instagram product tagging — likely unavailable to Libya-located Pages; (2) DO sync the ERP product table to a Commerce Manager catalog via `items_batch` (or a scheduled CSV/XML feed URL served by the ERP) — that same catalog can power WhatsApp catalog/product messages and catalog (Advantage+) ads even where Shops are unavailable; (3) offer the merchant's own hosted storefront (ERP web shop) as the canonical "shop" link on Facebook Page and Instagram bio; (4) for very small merchants, the WhatsApp Business app catalog (manual entry in-app) is a zero-integration fallback.
- WhatsApp order webhooks (cart → order) map naturally to an ERP "draft sales order / reservation" record; prices in the catalog should be in LYD and must be kept in sync with ERP prices to avoid disputes.
- Product data for Libya: Arabic titles/descriptions are fine; `link` must point to a public product URL — the ERP needs public product pages per merchant for feed compliance.

### Gaps
- Meta's current official "supported markets for Commerce on Facebook" and "Instagram Shopping supported countries" lists could not be fetched (pages returned only titles); Libya's status is therefore UNCONFIRMED (no source lists it; inference is "likely not supported").
- Whether the WhatsApp Business app catalog and Cloud API catalog messages actually render for +218 business numbers — no Libya-specific confirmation; should be tested on a real Libyan number.
- Whether catalog ads (Advantage+ catalog ads) can be run from a Libya-located ad account with LYD pricing — not researched.
- Official feed file formats list (CSV/TSV/XML RSS/ATOM/Google Sheets) and full required-field table not fetched from Meta in this session.

## 5. OTP: WhatsApp authentication templates vs SMS; SMS providers reaching Libyana / Almadar / LTT; Twilio Verify; free alternatives

### Takeaway
WhatsApp authentication templates (~$0.004 per OTP to Libya at Oct 2026 Rest-of-Africa rates, third-party mirror) are roughly 75-110x cheaper than international A2P SMS to Libya (~$0.30-$0.44 per segment). International SMS APIs (Twilio, Plivo, Infobip, Sinch, SMS.to, D7, ExpertTexting) claim Libya coverage; no Libyan local bulk-SMS company with a documented public API was found. Recommended chain: WhatsApp auth template → SMS fallback → email OTP / TOTP as free options.

### Cited Findings
**Libyan mobile market / SMS rules (mostly vendor guides — indicative)**
- Operators: Libyana (≈55%+ share, ~6.3M subscribers, Q2 2024), Almadar Aljadid (≈44%, ~3.5M), LibyaPhone (LTT, prefix 095). Prefix lists in the guide overlap (091 listed for both Libyana and Almadar) — treat prefixes as unreliable for carrier detection. Regulator: GATI/GACI (Law No. 22 of 2010). No number portability (planned, no date) — [Sent.dm: Libya SMS guide (2025)](https://www.sent.dm/resources/libya-sms-guide); market-share figures conflict across sources (55% vs ~60% for Libyana) — [same search context](https://sent.dm/en/resources/sms-compliance/libya-sms-guide)
- Sender IDs: alphanumeric 3-11 chars supported on both major carriers; numeric sender IDs, long codes and short codes generally not supported; two-way SMS not supported via standard providers; generic IDs (INFO, SMS, ALERT) reportedly prohibited on Almadar; Twilio/Sinch/Vonage support dynamic sender IDs without registration, Telnyx requires registration with business documents — [Sent.dm: Libya SMS guide](https://www.sent.dm/resources/libya-sms-guide)
- Almadar Aljadeed supports alphanumeric sender IDs but not numeric IDs or short codes — [LINK Mobility: Libya sender ID](https://docs.linkmobility.com/regulatory-guidelines/sender-id/libya)
- Almadar Aljadid reportedly has an exclusive agreement (as of 2024) with Vox Solutions for international A2P SMS; international senders must route Almadar traffic through Vox for reliable delivery — [Sent.dm: Libya SMS guide](https://www.sent.dm/resources/libya-sms-guide) (single source, unverified)
- Arabic OTP text requires UCS-2: 70 chars per single SMS, 67 per concatenated segment (GSM-7 Latin: 160/153). Content restrictions include gambling, adult, unauthorized political/religious content, crypto, unsolicited promos without opt-in, P2P traffic over A2P — [Sent.dm: Libya SMS guide](https://www.sent.dm/resources/libya-sms-guide)
- Delivery baseline 85-95% for established sender IDs (vendor claim) — [Sent.dm: Libya SMS guide](https://www.sent.dm/resources/libya-sms-guide)
- Further country rule pages exist from Clickatell, Telnyx and D7 — [Clickatell: Libya](https://www.clickatell.com/sms-country-regulations/libya); [Telnyx: Libya SMS guidelines](https://support.telnyx.com/en/articles/6674989-libya-sms-guidelines); [D7 Networks: Libya regulations](https://d7networks.com/sms/libya/sms-regulations) (not opened)

**SMS prices to Libya**
- Twilio: $0.4435 per outbound segment to Libya (same for international numbers and alphanumeric sender IDs), no per-carrier breakdown, $0.001 fee for failed messages; page "current as of November 2026" — [Twilio SMS pricing: Libya](https://www.twilio.com/en-us/sms/pricing/ly)
- Earlier/indicative figures: Twilio $0.3984 (verified Oct 2025); Plivo $0.3682 (Almadar) / $0.4555 (Libyana); Sinch ~$0.37; Infobip ~$0.30 (Q4 2025 "indicative estimates only") — [Sent.dm: Libya SMS pricing](https://www.sent.dm/resources/libya-sms-pricing). Twilio's figure rose from $0.3984 (Oct 2025) to $0.4435 (Nov 2026).
- Local operator retail SMS: LYD 0.25-0.50 per message (~$0.056-$0.112 at the official rate), but operators mainly serve consumers and generally lack business API access — [Sent.dm: Libya SMS pricing](https://www.sent.dm/resources/libya-sms-pricing)
- Providers claiming Libya coverage: SMS.to (claims all Libyan networks: Almadar, Libyana, Libya Phone) — [SMS.to: Libya gateway](https://sms.to/gateway/libyan-arab-jamahiriya); ExpertTexting (Libyana, Al Madar) — [ExpertTexting: Libya](https://www.experttexting.com/country/libya); D7 Networks — [D7: Libya](https://d7networks.com/sms/libya/) (vendor marketing; not independently verified)

**Twilio Verify**
- $0.05 per successful verification plus channel fees; SMS channel fee varies by country (US $0.0083 shown; Libya not listed on the Verify page — use the SMS country rate); WhatsApp channel shown as $0.0034 (table) vs $0.0147 (FAQ) for US — inconsistent on the page; Email and Voice: $0.05/verification; TOTP: no separate channel fee. "Pricing current as of October 2026" — [Twilio Verify pricing](https://www.twilio.com/en-us/verify/pricing)

### Inferences
- Indicative per-OTP cost to a Libyan user: WhatsApp auth template direct via Cloud API ≈ $0.004; SMS via Twilio ≈ $0.44 (Arabic text >70 chars doubles it); via Twilio Verify add $0.05 per success. For a small-merchant ERP, direct Cloud API auth templates + a pluggable SMS fallback (Twilio/Infobip/SMS.to adapter interface) is the cost-sane design.
- Use Latin/digits-only SMS OTP text (GSM-7, e.g., "Your code is 123456") or keep Arabic under 70 chars to stay in one segment.
- Use an alphanumeric sender ID (non-generic, e.g., the platform brand) and expect occasional Almadar filtering; log delivery receipts per carrier and alert if delivery < 80%.
- Free alternatives: email OTP (cost ≈ SMTP only), TOTP authenticator apps (RFC 6238; good for merchant staff/admin users, not for casual shoppers), and "login via WhatsApp click-to-chat" (user sends a code to the business number via wa.me — inbound messages are free and open the 24h window) — these are design options, not sourced product offerings.
- Libyan customers' WhatsApp penetration is high in practice (not sourced here), so WhatsApp-first OTP is reasonable, but SMS fallback is needed for users without WhatsApp on that number.

### Gaps
- No Libyan local bulk-SMS aggregator with a public, documented HTTP API and published price was found (searches in English and Arabic returned only international providers); direct enterprise agreements with Libyana/Almadar/LTT may exist but are not documented online.
- Vonage, Infobip (official page), Unifonic and MessageBird/Bird per-message Libya prices were not verified from their own pricing pages; Infobip's ~$0.30 is a third-party estimate. Unifonic's Libya coverage unconfirmed.
- Whether Twilio Verify's SMS channel is enabled for Libya (Verify geo-permissions) — not confirmed.
- Payment methods for Libyan entities to pay international SMS providers (card acceptance, sanctions screening/KYC) — not researched; may be a practical blocker.
- Open-source TOTP/OTP Node library licenses (e.g., otplib) not verified in this session.
