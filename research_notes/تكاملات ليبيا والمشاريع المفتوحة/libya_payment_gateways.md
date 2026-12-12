# Libyan Payment Gateways and Providers with Developer APIs (state as of Dec 2026)

Research date: 2026-12-12. Scope: Libya only. Everything below is sourced. Anything older than 2025 or not confirmed from a primary source is marked. "Not found" means I looked and found no verifiable public information.

## Q1. Which Libyan payment gateways/aggregators exist with developer APIs?

### Takeaway
Two merchant-facing aggregators have public, self-serve REST API docs with a sandbox: **Plutu** (Sadad, Adfali/Edfali, local NUMO bank cards, T-Lync, MPGS) and **DPay** (Edfali, MobiCash, Sadad, MasrefyPay, YousrPay, SaharaPay, Moamalat, MPGS). **Moamalat** (card acquirer and national switch operator) offers a hosted "Lightbox" card checkout. Its docs host was unreachable, so the details below come from community SDKs. **T-Lync** (from Tadawul) is itself an aggregator: it is reachable through Plutu and has a community Laravel SDK. The CBL's **LYPay/OnePay** instant-payment APIs are for banks and approved institutions, not merchants. I found **no public developer API** for Sadad, Edfali, MobiCash or Tadawul used directly. I found nothing for a provider called "LibyaPay".

### Cited Findings

**Plutu (plutu.ly), primary merchant aggregator**
- Plutu calls itself an e-commerce payment platform "supported by LibyanSpider". Payment methods listed on its site: Edfali ("Pay Me"), Sadad, bank cards, T-Lync and Mastercard. — [plutu.ly](https://plutu.ly/)
- Its docs list five gateways: Sadad (Al-Madar mobile payment), Adfali (Bank of Commerce and Development), Local Bank Cards ("run on the Numo network"), MPGS (Mastercard Payment Gateway Services) and T-Lync (Tadawul). — [Plutu docs index](https://docs.plutu.ly/llms.txt)
- The API is REST/JSON with an API key plus an access token from the dashboard. Test Mode and Live Mode are selected by which access token you use. — [Plutu docs intro](https://docs.plutu.ly/)
- An IP whitelist feature restricts API calls to your servers. — [Plutu docs index](https://docs.plutu.ly/llms.txt)
- The API base URL is `https://api.plutus.ly/api/v1` (note "plutus.ly"; docs and marketing use "plutu.ly"). Headers are `Authorization: Bearer <ACCESS_TOKEN>` and `X-API-KEY: <API_KEY>`. — [Plutu Local Bank Cards doc](https://docs.plutu.ly/api-documentation/payments/local-bank-cards.md)
- **Sadad (OTP, server-to-server):**
  - `POST /transaction/sadadapi/verify` takes `mobile_number` (091/093), `birth_year` and `amount`. It sends an OTP and returns `process_id`.
  - `POST /transaction/sadadapi/confirm` takes `process_id`, `code` (OTP), `amount`, a unique `invoice_no` and optional `customer_ip`. It returns `transaction_id`.
  - Amounts are LYD strings with at most 2 decimals.
  - Source: [Plutu Sadad doc](https://docs.plutu.ly/api-documentation/payments/sadad.md)
- **Adfali/Edfali (OTP):** the community Node SDK shows the same verify/confirm pattern, `verify(mobileNumber, amount)` then `confirm(processId, code, amount, invoiceNo)`. — [plutu-node README](https://app.unpkg.com/plutu-node@1.0.1/files/README.md)
- **Local Bank Cards / NUMO (redirect):**
  - `POST /transaction/localbankcards/confirm` takes `amount`, a unique `invoice_no`, `return_url` and optional `lang` ar/en. It returns `CHECKOUT_REDIRECT` plus `redirect_url`.
  - The return is an HTTP GET to `return_url` with `gateway`, `approved=1` or `canceled`, `invoice_no`, `amount`, `transaction_id` and `hashed`.
  - Source: [Plutu Local Bank Cards doc](https://docs.plutu.ly/api-documentation/payments/local-bank-cards.md)
- **MPGS / Mastercard (redirect):**
  - `POST /transaction/mpgs/confirm`. The amount is in **US dollars**; the page says it "currently supports USD".
  - The callback is a GET with `currency`, `approved` or `canceled`, `transaction_id` and `hashed`.
  - Source: [Plutu MPGS doc](https://docs.plutu.ly/api-documentation/payments/mpgs.md)
- **T-Lync (redirect + webhook):**
  - `POST /transaction/tlync/confirm` takes `amount`, `invoice_no`, `mobile_number`, `return_url` and `callback_url`. The callback URL must be public; localhost and private addresses are rejected.
  - Plutu POSTs JSON to `callback_url` with `gateway=tlync`, `approved`, `invoice_no`, `amount`, `paymet_method` (sic) and `hashed`.
  - Possible `paymet_method` values: tadawul, edfaly, sadad, mobicash, moamalat.
  - Source: [Plutu T-Lync doc](https://docs.plutu.ly/api-documentation/payments/t-lync.md)
- **Callback integrity:** compute a SHA-256 HMAC over all parameters except `hashed`, keyed with the account secret key, uppercase the result and compare. The docs do not specify the exact string-building format (order, delimiter). — [Plutu Local Bank Cards doc](https://docs.plutu.ly/api-documentation/payments/local-bank-cards.md); [Plutu T-Lync doc](https://docs.plutu.ly/api-documentation/payments/t-lync.md)
- **Refunds:** no refund endpoint is documented on the Sadad, local cards, MPGS or T-Lync pages. — [Sadad](https://docs.plutu.ly/api-documentation/payments/sadad.md); [Local cards](https://docs.plutu.ly/api-documentation/payments/local-bank-cards.md); [MPGS](https://docs.plutu.ly/api-documentation/payments/mpgs.md); [T-Lync](https://docs.plutu.ly/api-documentation/payments/t-lync.md)
- **Sandbox:**
  - A Test Mode token can be generated before the account is activated.
  - Adfali and Sadad simulate success and failure (expired OTP, invalid OTP, disallowed amount) with Plutu-owned test mobile numbers and fixed OTPs.
  - Card, T-Lync and MPGS test runs use a simulated checkout with "Pay Now" and "Cancel" buttons.
  - The sandbox has stricter rate limits (HTTP 429) and a cap on transactions per time window.
  - Source: [Plutu Testing doc](https://docs.plutu.ly/api-documentation/testing.md)
- **Fees:** "No fixed subscription fees; you only pay for transactions on your store," and nothing if there are no payments. **No commission percentage is published.** — [plutu.ly](https://plutu.ly/)
- **Onboarding:** email and phone, a commercial register (السجل التجاري), a business practice licence (رخصة مزاولة) and a merchant account with one of the e-payment methods on Plutu. Unlicensed businesses cannot open merchant accounts. — [plutu.ly](https://plutu.ly/)
- **Other features:** invoicing, payment links, monthly reports, IP allow/block. Ready-made plugins: WooCommerce, OpenCart, Formidable Forms. — [plutu.ly](https://plutu.ly/)

**DPay (dpay.ly), second aggregator (newer; dates seen 2026)**
- DPay is run by Abaad for Technical and Information Solutions (dits.ly), with offices in Benghazi and Tripoli.
- Providers: Edfali, MobiCash, MasrefyPay, YousrPay, SaharaPay, Moamalat, Mastercard (via MPGS, in USD) and Sadad.
- API: base URL `https://dpay.ly/api` with a Bearer token.
  - v2 hosted checkout: `POST /api/v2/checkout-sessions` (also get, list and cancel).
  - v1 direct sessions: `/api/payment/sessions/open` and `/verify`, with OTP or the Moamalat response.
- Webhooks:
  - Events: `payment.paid`, `payment.failed`, `payment.expired`, `payment.refunded`, `payment.voided`, `checkout.completed`, `checkout.expired`, `checkout.cancelled`.
  - Signature: the `X-DPAY-Signature` header is HMAC-SHA256 of `{timestamp}.{body}`, lowercase hex, with a 5-minute freshness window.
  - Failed deliveries are retried about 5 times.
- Sandbox: `sb_tk_` tokens on `/api/sandbox/...`, with fixed success and decline OTPs. Sadad and MPGS are not available in the sandbox.
- No refund endpoint is documented; only a `payment.refunded` event exists, for Moamalat.
- Rate limits: 60 requests/min by default, 20/min for session creation and 5/min for verification.
- Source: [DPay API docs](https://dpay.ly/docs/api)
- **Fees (examples, not a price list):** fees are set per payment method and **added on top of the order amount**, so the customer pays them. Sample responses show 1% for the wallets (Edfali, MobiCash, MasrefyPay, YousrPay, SaharaPay, Sadad) and 2.5% for Moamalat and Mastercard. Sample amount limits are 5 to 60,000. — [DPay API docs](https://dpay.ly/docs/api)
- **Settlement:** "funds go directly to your bank account". No schedule is given. **Onboarding:** register, then verify the account (unverified accounts get 403), then configure each provider's merchant credentials. — [DPay API docs](https://dpay.ly/docs/api)
- DPay's iOS app listing advertises access to 6+ gateways and cross-bank payments via OnePay. — [DPay LY App Store](https://apps.apple.com/ly/app/dpay-ly/id6760252459)

**Moamalat, card acquirer / national switch**
- The CBL lists Moamalat as "Licensed, Local Cards Issuance & Acceptance Processor". — [CBL approved e-payment list](https://cbl.gov.ly/en/?p=15034)
- Moamalat runs the national switch and is a merchant acquirer (secondary sources). — [search summary citing Zawya / IBSI](https://ibsintelligence.com/ibsi-news/moamalat-financial-services-and-afs-partner-to-develop-libyas-payment-ecosystem)
- **Integration model:** a hosted "Lightbox" (JS popup) card checkout. It is configured with Merchant ID (MID), Terminal ID (TID) and a secure key; the server computes a `SecureHash` (64-char uppercase hex in samples). The test/prod switch is a config flag. — [alifaraun/laravel-moamalat-pay (GitHub)](https://github.com/alifaraun/laravel-moamalat-pay)
- **Amounts** are integers in Libyan **dirhams**, not dinars (1 LYD = 1000 dirhams; responses carry `DecimalFraction` 3). — [alifaraun/laravel-moamalat-pay](https://github.com/alifaraun/laravel-moamalat-pay)
- **Refund and void exist**, by system reference or network reference. A refund before settlement becomes a void; after settlement it is a refund. — [alifaraun/laravel-moamalat-pay](https://github.com/alifaraun/laravel-moamalat-pay)
- **Server notifications (webhooks)** exist and are verified by `SecureHash`. Events cover approved sale, refund and void. — [Packagist laravel-moamalat-pay](https://packagist.org/packages/alifaraun/laravel-moamalat-pay)
- Transaction query by reference or date range also exists. — [moneszarrugh/moamalat-node](https://github.com/moneszarrugh/moamalat-node)
- Credentials come from contacting Moamalat; there is no self-serve signup. — [pub.dev moamalat_payment](https://pub.dev/packages/moamalat_payment)
- **Official docs:** referenced at `docs.moamalat.net:55/lightbox.html`. I could not reach them (connection refused/timeout, Dec 2026), and `moamalat.net` did not resolve from my fetcher. **Unverified.** — [Shopify community thread](https://community.shopify.com/t/can-i-manage-libyan-payments-using-moamalat-gateway-in-my-online-store/126353)
- Shopify said it did not support the Moamalat gateway. The thread is undated and probably old. — [Shopify community](https://community.shopify.com/t/can-i-manage-libyan-payments-using-moamalat-gateway-in-my-online-store/126353)
- **Fees for Moamalat directly:** not found. The only indicator is DPay's sample 2.5% for Moamalat. — [DPay API docs](https://dpay.ly/docs/api)

**T-Lync (Tadawul Digital Solution Provider)**
- T-Lync is an independent Libyan digital solutions company "powered by Tadawul technology" (App Store listing). — [T-Lync App Store](https://apps.apple.com/bb/app/tlync/id1664524756)
- Through Plutu it aggregates tadawul, edfaly, sadad, mobicash and moamalat. — [Plutu T-Lync doc](https://docs.plutu.ly/api-documentation/payments/t-lync.md)
- Direct integration (community SDK): API key and secret, a store ID and token per environment, separate test and live URLs, `InitiatePayment` returns a redirect URL, and T-Lync POSTs a status callback. — [Packagist elshaden/laravel-tlync](https://packagist.org/packages/elshaden/laravel-tlync)
- **Official T-Lync API docs:** not found.
- Tadawul also has a "Tadawul MP بوابة التاجر" (merchant portal) app and a "Tajer" merchant card. Fuel-station use dates from 2020 (**old**). — [Libya Herald 2020](https://www.libyaherald.com/2020/01/sharara-petrol-stations-and-tadawul-technology-activate-first-phase-of-e-payments-services/); [Tadawul MP App Store](https://apps.apple.com/us/app/id1522895296)

**Wallets with no public direct API found**
- **Sadad (Almadar mobile wallet):** launched in 2017 by Almadar with the CBL. Merchant integration in practice goes through Plutu, DPay or T-Lync. — [Libya Herald 2017](https://www.libyaherald.com/2017/10/12/cbl-and-madar-launch-sadad-mobile-e-payment-service/); [Plutu Sadad doc](https://docs.plutu.ly/api-documentation/payments/sadad.md)
- **Edfali ("ادفع لي"):** run by Bank of Commerce & Development. Direct API not found; available via Plutu, DPay and T-Lync. — [Plutu docs index](https://docs.plutu.ly/llms.txt); [DPay docs](https://dpay.ly/docs/api)
- **MobiCash:** run by Wahda Bank. Direct API not found; available via DPay and T-Lync. — [DPay docs](https://dpay.ly/docs/api); [Plutu T-Lync doc](https://docs.plutu.ly/api-documentation/payments/t-lync.md)
- **MasrefyPay, YousrPay, SaharaPay:** reachable via DPay; no other developer info found. — [DPay docs](https://dpay.ly/docs/api)

**CBL instant payments (LYPay / OnePay) and the NUMO card network**
- The CBL's developer portal documents the LYPay API for "banks and approved financial institutions":
  - Bearer-token auth with HMAC-signed webhooks.
  - Two-step initiate then confirm: `POST /api/v1/payments/funds-transfers` and `.../{UUID}/confirm`.
  - Refund: `.../{UUID}/refund`, capped at the original amount.
  - Status, debited/credited lists, and a merchant internal-reference enquiry.
  - Webhook types: `transaction_status_update` and `transaction_credit_notice`.
  - Transaction types: P2P, P2M, M2M.
  - Sandbox: not documented. Dates: none given.
  - Source: [CBL devportal LYPay technical overview](https://central-bank-of-libya.gitbook.io/devportal/lypay/lypay-instant-payment-system-technical-overview)
- The devportal also contains "NUMO QR Code Standards" and "Accounting & Settlement in LYPay" sections. — [CBL devportal LYPay](https://central-bank-of-libya.gitbook.io/devportal/lypay)
- A search summary of the CBL devportal says integration is only through banks and licensed institutions, and that open banking is not yet available. I could not see that exact sentence on the pages I fetched. **Partially verified.** — [CBL devportal](https://central-bank-of-libya.gitbook.io)
- Merchants reach LYPay through their bank. For example, NCB's "LYPay Business" lets a merchant take QR payments credited instantly regardless of the payer's bank. — [NCB Business LYPay](https://www.ncb.ly/en/business/business-electronic-services/business-lypay)
- OnePay is the other CBL instant-payment service. From 1 Aug to 26 Dec 2024 it had 43,744 POS terminals and 29,317 active merchants (**2024 data**). — [CBL statistics via search](https://cbl.gov.ly/en/instant-payment-services-statistics-2/)
- "Local bank cards run on the Numo network" (NUMO is the national local card scheme). — [Plutu docs index](https://docs.plutu.ly/llms.txt)

**CBL-licensed e-payment companies (list last updated 8 Dec 2026, 13 companies)**
- E-Wallet: Almadar Aljadid; International Union Company; Meza Financial Services; Dalil Libya Company; Fawry for E-Payment Services; Albidaya Fintech Company; Mousahamat Digital Payment ("RUNPAY").
- Local Cards Issuance & Acceptance Processor: Tadalul Technology Company; Oboor for E-Payment Solutions; Moamalat.
- Local Cards Acceptance Processor: Tafani Communications & Technology.
- Mobile Banking & Local Cards Issuance Processor: Masarat Information Technology.
- Local Cards Issuance Processor: Ethmar for E-Payment.
- Source: [CBL approved e-payment list](https://cbl.gov.ly/en/?p=15034)
- Neither Plutu nor DPay appears on this list by name. — [CBL approved e-payment list](https://cbl.gov.ly/en/?p=15034)

### Inferences
- "Tadalul Technology Company" on the CBL English list is very likely a transliteration of تداول (Tadawul Technology), T-Lync's parent. **Unverified**; check the Arabic list.
- Plutu and DPay do not appear on the CBL licensed list. They probably act as technical aggregators over licensed providers, which is why each merchant needs their own merchant account with each underlying wallet or acquirer. Plutu's requirement that the merchant hold "a merchant account with one of the e-payment methods" supports this. Confirm each aggregator's regulatory status directly before contracting.
- Integration flows fall into two shapes:
  - **(a) OTP server-to-server:** Sadad and Edfali via Plutu; wallets via DPay v1. There is no redirect, and the ERP or storefront collects the phone number and OTP itself.
  - **(b) Hosted redirect or popup:** NUMO cards, MPGS, T-Lync, Moamalat Lightbox, DPay v2 checkout. A return URL and/or webhook is needed.
  - A provider-agnostic `PaymentIntent` model should support both shapes.
- Amount units differ by provider:
  - Plutu: LYD string, 2 decimals.
  - Moamalat: integer dirhams; LYD has 3 decimals.
  - Plutu MPGS: USD only.
  - The ERP should store money in minor units with an explicit currency and per-provider scaling.
- Plutu has no documented refund API. Refunds and voids would be manual (dashboard or provider) and need to be modelled as separate accounting events. Moamalat (via community SDKs) and LYPay do support refunds through the API.
- `invoice_no` must be unique per Plutu transaction. Retries need a fresh invoice number, or idempotency handling on the ERP side.

### Gaps
- Plutu's per-transaction commission, settlement schedule and refund process: not published.
- Moamalat's official docs (docs.moamalat.net) were unreachable; endpoints, hash algorithm and fees are unverified from a primary source.
- Official API docs for T-Lync, Sadad direct, Edfali direct, MobiCash, Tadawul and Masarat: not found.
- "LibyaPay" as a distinct provider: not found. "LYPay" is the CBL instant-payment system.
- "1Pay" appears to be OnePay (a CBL instant-payment service); its merchant API was not found.
- A POS-terminal integration API (ERP pushing an amount to a bank POS terminal): none found for any Libyan acquirer.

## Q2. Open-source GitHub/npm/Packagist libraries and SDKs for Libyan gateways

### Takeaway
Plutu has **official** PHP and Laravel SDKs (MIT). **No official Node.js SDK exists for any Libyan gateway.** The Node/TypeScript options are small community packages: `plutu-node` (MIT) and `moamalat-node` (MIT, 0 stars). The most mature community library overall is `alifaraun/laravel-moamalat-pay` (MIT, about 23k installs, v7.0 March 2026).

### Cited Findings
- **getplutu/plutu-php**: official PHP SDK, about 7 stars. — [GitHub getplutu](https://github.com/getplutu)
- **getplutu/plutu-laravel**: official Laravel package on top of plutu-php, MIT. Packagist v1.1.0 dated 2023-03-26 with about 500 installs (**appears unmaintained since 2023**). — [GitHub getplutu](https://github.com/getplutu); [Packagist plutu-laravel](https://packagist.org/packages/plutu/plutu-laravel) (search summary)
- **plutu-node** v1.0.1: TypeScript SDK for Plutu, MIT, by a community author (repo github.com/melkmeshi/plutu-node).
  - Classes: PlutuAdfali, PlutuSadad, PlutuLocalBankCards, PlutuTlync, PlutuMpgs, plus `callbackHandler` with hash check.
  - Env vars: `PLUTU_API_KEY`, `PLUTU_ACCESS_TOKEN`, `PLUTU_SECRET_KEY`.
  - No refund method. Requires Node 14+.
  - Source: [unpkg plutu-node README](https://app.unpkg.com/plutu-node@1.0.1/files/README.md)
- **plutu-jsdk**: JS SDK for Plutu (Sadad, Adfali, Cards, T-Lync). Seen only on pkgstats; license and maintainer **unverified**. — [pkgstats plutu-jsdk](https://www.pkgstats.com/pkg:plutu-jsdk)
- **MathRoda/plutu-api-kotlin-client**: Kotlin (Retrofit/coroutines) client; license not checked. — [GitHub](https://github.com/MathRoda/plutu-api-kotlin-client)
- **Plutu WordPress plugins:**
  - plutu-woocommerce v1.1.0: 40+ installs, last updated about Nov 2024, not tested with recent WordPress. — [WordPress.org](https://wordpress.org/plugins/plutu-woocommerce/)
  - plutu-formidable. — [WordPress.org](https://wordpress.org/plugins/plutu-formidable/)
- **alifaraun/laravel-moamalat-pay**: MIT, v7.0 (2026-03-28, PHP 8.3 / Laravel 13), 23,441 installs, 25 stars. Covers Lightbox, transaction checks, refund and void, and webhook notifications stored in the DB. States it is not official. — [Packagist](https://packagist.org/packages/alifaraun/laravel-moamalat-pay); [GitHub](https://github.com/alifaraun/laravel-moamalat-pay)
- **moneszarrugh/moamalat-node**: TypeScript, MIT, 0 stars, 34 commits. Covers Lightbox checkout data, `transactionApproved()` and `transactions()` queries. No refund method; "based on the official docs". — [GitHub moamalat-node](https://github.com/moneszarrugh/moamalat-node)
- **npm `moamalat`**: another Moamalat package on npm; license not verified. — [npmjs moamalat](https://npmjs.com/package/moamalat)
- **moamalat_payment** (Flutter/Dart): WebView payment page with callbacks. — [pub.dev](https://pub.dev/packages/moamalat_payment)
- **elshaden/laravel-tlync**: MIT, v4.0.0 (2025-07-14), 49 installs, 3 stars. Covers initiate payment and callback routing; no status check or refund. — [Packagist](https://packagist.org/packages/elshaden/laravel-tlync)
- **aliagela-dev/dpay-php**: MIT, v0.4.0 (2026-08-18), 435 installs. Framework-agnostic PHP 8.2 SDK with an optional Laravel bridge, covering sessions, OTP and webhook signature verification. — [Packagist dpay-php](https://packagist.org/packages/aliagela-dev/dpay-php)

### Inferences
- For a Node.js + PostgreSQL stack, the safest route is a **thin in-house TypeScript client** per provider, modelled on the official Plutu REST docs and DPay docs, both of which are clean and small. Community packages are useful as reference only.
- The Moamalat Laravel package is the best reference for Moamalat's refund, void and notification semantics, but should be re-verified against Moamalat's official docs once merchant credentials are obtained.
- All libraries found are MIT-licensed where a license was confirmed, so there is no copyleft concern for reuse or porting.

### Gaps
- The licenses of plutu-jsdk, the npm `moamalat` package and the Kotlin client were not verified.
- Last-commit dates for plutu-node and moamalat-node were not visible.

## Q3. Cash-on-delivery dominance and card/wallet adoption in Libya

### Takeaway
CBL data shows explosive e-payment growth in 2025–2026, driven by bank mobile apps and instant payments (LYPay/OnePay). Licensed e-wallets remain tiny by value. POS card acceptance is large and growing, and QR at POS launched in March 2026. I found **no credible consumer survey** quantifying cash on delivery in Libyan e-commerce. Only a vendor blog claims COD is still most Libyans' preference online.

### Cited Findings
- **2025 totals:**
  - Per the CBL bulletin, e-payment value was LD 389 bn in 2025 vs LD 136 bn in 2024, with volume up 186% (Libya Herald, 20 Jan 2026). — [Libya Herald](https://www.libyaherald.com/2026/01/e-payment-transactions-for-2025-increased-by-186-percent-to-ld-389-billion-cbl)
  - **Conflicting figure:** LD 313.6 bn and 200.7 m transactions in 2025 (North Africa Post / Libyan Express). The two figures probably cover different scopes. — [North Africa Post](https://northafricapost.com/95030-libya-electronic-payments-exceed-313bn-dinars-in-record-2025-digital-surge.html); [Libyan Express](https://www.libyanexpress.com/?p=61557)
- **POS terminals:** 165,313 in 2025 vs 150,205 in 2024 (North Africa Post / Libyan Express); OBG instead gives 150,205 (2025) vs 76,356 (2024). The sources conflict. — [North Africa Post](https://northafricapost.com/95030-libya-electronic-payments-exceed-313bn-dinars-in-record-2025-digital-surge.html); [Oxford Business Group](https://oxfordbusinessgroup.com/articles-interviews/naji-issa-belgasem-governor-central-bank-of-libya-cbl-expands-digital-payments-economic-modernisation-national-payment-services-viewpoint/)
- **POS transactions in 2025:** 288.6 m operations worth LD 37.8 bn (Libyan Express) vs about 231 m worth LD 30.6 bn (OBG). — [Libyan Express](https://www.libyanexpress.com/?p=61557); [OBG](https://oxfordbusinessgroup.com/articles-interviews/naji-issa-belgasem-governor-central-bank-of-libya-cbl-expands-digital-payments-economic-modernisation-national-payment-services-viewpoint/)
- **Instant payments (LYPay/OnePay) in 2025:** 6.8 m individual users and 171,804 merchants; value LD 74.7 bn vs LD 1.4 bn in 2024. — [OBG](https://oxfordbusinessgroup.com/articles-interviews/naji-issa-belgasem-governor-central-bank-of-libya-cbl-expands-digital-payments-economic-modernisation-national-payment-services-viewpoint/)
- **Jan 1 – Feb 28, 2026** (CBL meeting, Libya Herald 3 Mar 2026):
  - 170,149 POS terminals issued; 5,531,507 activated cards.
  - POS volume LD 11.74 bn.
  - 4,300,280 mobile banking subscribers; LD 47.9 bn via mobile apps.
  - LYPay + OnePay LD 44.6 bn.
  - **E-wallets: 187,335 wallets, 6,096 acceptance points, 89,808 transactions, only LD 8.2 m volume.**
  - Source: [Libya Herald, 3 Mar 2026](https://www.libyaherald.com/2026/03/cbl-governor-issa-reviews-latest-e-payment-indicators-continued-increases-across-multiple-areas)
- The CBL agreed to launch **QR code payments at POS** starting the Sunday after that meeting (early March 2026). — [Libya Herald, 3 Mar 2026](https://www.libyaherald.com/2026/03/cbl-governor-issa-reviews-latest-e-payment-indicators-continued-increases-across-multiple-areas); [Libya Update](https://libyaupdate.com/the-central-bank-announces-the-launch-of-qr-payments-on-sunday-and-reviews-record-growth-in-electronic-transactions/)
- **POS merchant fees (headlines only, article bodies not read):**
  - The CBL cut POS e-payment charges to 1% and 1.5% from 3.75% (Nov 2024).
  - POS bank card commissions were later cut to under 1% (Mar 2025).
  - Source: linked headlines on [Libya Herald](https://www.libyaherald.com/2026/01/e-payment-transactions-for-2025-increased-by-186-percent-to-ld-389-billion-cbl)
- **COD:** a vendor blog (Shopify COD app) says COD is still how most Libyans prefer to pay online, and that most CBL e-transactions are bill payments and P2P rather than e-commerce. It is **not a survey; low reliability.** — [EasySell blog](https://easysellapp.com/blogs/wiki/libya-ecommerce-cod-shopify-market-entry-2026)
- **Older academic data:** UNCTAD figures cited in a paper show 15% of adults and 23% of internet users made an online purchase in 2017 (**2017 data, outdated**). — [LJMU thesis](https://researchonline.ljmu.ac.uk/id/eprint/9709/1/2018mrabetphd.pdf) (search summary)

### Inferences
- E-wallet value (LD 8.2 m over two months) is negligible compared with bank mobile apps and instant payments (tens of billions). For small merchants, the highest-impact methods are probably:
  - (1) **bank-card POS (NUMO)** in-store;
  - (2) **LYPay/OnePay QR** through the merchant's bank;
  - (3) Sadad, Edfali and MobiCash via an aggregator online.
- COD should remain a first-class flow in the storefront: order, then delivery, then cash collected by a courier, then reconciliation. Online payments are an addition, not a replacement.
- In-store, POS terminals are bank or processor devices. With no public terminal-integration API found, ERP/POS integration is likely "record the tender type + reference + reconcile against the bank statement or settlement report" rather than direct device control.

### Gaps
- No primary CBL bulletin was opened directly; figures come from news outlets and OBG, which conflict on 2024/2025 bases.
- No Libya-specific measurement of COD share in e-commerce.
- No breakdown of e-commerce (card-not-present) volume.

## Q4. Regulatory notes (CBL licensing of e-payments)

### Takeaway
The CBL is the competent authority. E-payment providers need a CBL licence under the **2020 Electronic Payment Services Regulation**, and the CBL publishes a list of licensed companies (13 as of 8 Dec 2026). There are also local-payment-network rules (2024) and AML/CFT rules for e-payment companies (Circular 18/2025). A merchant integrating a gateway does not itself need a CBL licence. Gateways require a commercial register and a practice licence from the merchant.

### Cited Findings
- **Electronic Payment Services Regulation (لائحة خدمات الدفع الإلكتروني), March 2020,** issued by the National Payments Council. The CBL is the competent authority, and a payment service provider is an entity licensed by it.
  - It applies to e-service companies with a practice permit for payment services or payment-system operation, to mobile payment companies, and to commercial banks.
  - Source: [Libyan Law Society, regulation 2020](https://lawsociety.ly/akn/ly/act/regulation/cbl/2020/1); [CBL PDF](https://cbl.gov.ly/en/micifaf/2022/08/لائحة-خدمات-الدفع-الإلكتروني.pdf)
- **Local Payment Network Regulation** (لائحة تنظيم شبكة الدفع المحلية, CBL PDF dated Jan 2024): sets conditions for joining and accreditation on the local network. — [CBL PDF](https://cbl.gov.ly/micifaf/2024/01/%D9%84%D8%A7%D8%A6%D8%AD%D8%A9-%D8%AA%D9%86%D8%B8%D9%8A%D9%85-%D8%B4%D8%A8%D9%83%D8%A9-%D8%A7%D9%84%D8%AF%D9%81%D8%B9-%D8%A7%D9%84%D9%85%D8%AD%D9%84%D9%8A%D8%A9.pdf)
- **CBL Circular 7/2020:** banks must submit contracts with e-payment companies to the CBL for approval. — [Law Society](https://lawsociety.ly/akn/ly/doc/circular/cbl/2020/7)
- **CBL Circular 18/2025:** a data-protection system and regulatory rules for the banking sector, plus AML/CFT controls extended to licensed e-payment companies. — [Law Society](https://lawsociety.ly/legislation/%d9%85%d9%86%d8%b4%d9%88%d8%b1-%d8%b1%d9%82%d9%85-18-%d9%84%d8%b3%d9%86%d8%a9-2025-%d9%85-%d8%a8%d8%b4%d8%a3%d9%86-%d9%86%d8%b8%d8%a7%d9%85-%d8%ad%d9%85%d8%a7%d9%8a%d8%a9-%d8%a7%d9%84%d8%a8%d9%8a/)
- **CBL Circular 10/2017:** controls for mobile-phone e-payment services (**2017, older**). — [Law Society](https://lawsociety.ly/legislation/%d9%85%d9%86%d8%b4%d9%88%d8%b1-%d8%b1%d9%82%d9%85-10-%d9%84%d8%b3%d9%86%d8%a9-2017-%d9%85-%d8%a8%d8%b4%d8%a3%d9%86-%d8%a7%d9%84%d8%b6%d9%88%d8%a7%d8%a8%d8%b7-%d9%88%d8%a7%d9%84%d8%aa%d8%b9%d9%84%d9%8a/)
- **CBL licensed list:** 13 companies, updated 8 Dec 2026 (see Q1). — [CBL](https://cbl.gov.ly/en/?p=15034)
- **LYPay regulatory guidelines** exist as a devportal section. Access is for banks and approved financial institutions. — [CBL devportal LYPay](https://central-bank-of-libya.gitbook.io/devportal/lypay)
- **Merchant-side requirement (Plutu):** commercial register plus a practice licence. Unlicensed businesses cannot open merchant accounts with payment methods. — [plutu.ly](https://plutu.ly/)

### Inferences
- An ERP/POS vendor that only integrates with licensed providers or aggregators, and never holds or moves funds itself, should stay outside the licensing perimeter. Holding customer funds or operating wallets would require a CBL licence. This is not legal advice; a Libyan lawyer should confirm.
- Onboarding UX for small merchants should collect the commercial register number, the practice licence and a settlement bank account (IBAN). Each gateway connection then stores per-merchant credentials (API key, token, secret or MID/TID/secure key), encrypted at rest.

### Gaps
- The full licensing conditions in the 2020 regulation (capital, fees) were not read.
- Whether the 2020 regulation has been superseded or amended in 2025–2026 was not confirmed.
- The regulatory status of the aggregators Plutu and DPay (licensed, or operating under a licensed partner) is not confirmed.
