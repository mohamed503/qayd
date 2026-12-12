# ERP Industry Templates, Vertical Modules and Licensing for Reuse by a Proprietary Node.js + PostgreSQL SaaS ERP

Research date: 2026-12-12. Scope: licensing of open-source ERPs and vertical apps (restaurant, laundry/dry cleaning, car wash, real estate/property management, contracting/construction, manufacturing/MRP), how mature ERPs package industry templates, and sales-rep commission / customer-reassignment patterns.

NOT LEGAL ADVICE. Every "can/cannot reuse" statement below is an engineering-level reading of license texts and should be confirmed by a lawyer, especially (a) whether translating code from Python/Java to JS creates a derivative work, (b) whether serving JavaScript to browsers counts as "conveying", and (c) the law of the jurisdictions where Qayd is sold (Libya/MENA law was not researched).

Verification legend: [VERIFIED] = read from the project's own LICENSE/manifest file or official page in this session. [SECONDARY] = from search results / third-party index, not from the official file. [UNVERIFIED] = background knowledge, not checked in this session.

---

## Q1. Exact licenses and what a proprietary SaaS may do: copy code vs. learn design ideas (GPL vs AGPL vs LGPL "SaaS loophole")

### Takeaway
Only MIT (Frappe framework) and Apache-2.0 (Apache OFBiz) code can be copied into a closed-source Qayd codebase with low risk (keep notices). GPL/LGPL code (ERPNext, Dolibarr, iDempiere, Tryton, Odoo Community) can technically run in SaaS without releasing source, but copying it into Qayd's own codebase is dangerous because any later distribution (on-prem installer, desktop/offline POS, mobile app, possibly browser JS) would force release; AGPL code (Axelor, URY, Frappe Books) closes the SaaS loophole and must not be copied; Odoo Enterprise (OEEL-1) code, including the official Odoo "Industry" modules, must not be copied at all. Ideas, workflows, processes and "systems" are not protected by copyright (17 U.S.C. 102(b)), so studying these products to design Qayd's own templates is the safe path.

### Cited Findings

License table (per official file unless marked):

| Project | License | Status |
|---|---|---|
| Odoo Community (odoo/odoo) | LGPL-3.0; LICENSE header says Odoo is published under the GNU LGPL v3 and points to a COPYRIGHT file; notes some bundled libraries are under other GPL-compatible licenses | [VERIFIED] — [odoo/odoo LICENSE](https://raw.githubusercontent.com/odoo/odoo/master/LICENSE) |
| Odoo localization modules (example l10n_sa, Saudi CoA + tax report) | manifest `'license': 'LGPL-3'`; CoA lives in `data/account_data.xml`, tax report in `data/account_tax_report_data.xml` | [VERIFIED] — [l10n_sa manifest](https://raw.githubusercontent.com/odoo/odoo/18.0/addons/l10n_sa/__manifest__.py) |
| Odoo Enterprise | Odoo Enterprise Edition License v1.0 (OEEL-1) | [SECONDARY] — [Odoo licenses page](https://www.odoo.com/documentation/master/legal/licenses.html) (fetched page lists "Odoo 19 Enterprise Edition" section but body text not extracted); [Wind River copy of OEEL v1.0](https://open.windriver.com/info/uni-license-list/licenses/odoo-eel-1.0.html) |
| odoo/industry repo | Repo-level LICENSE file = LGPL-3 text, BUT individual industry modules declare `'license': 'OEEL-1'` in their manifests (checked `industry_restaurant` and `construction`) | [VERIFIED] — [industry LICENSE](https://raw.githubusercontent.com/odoo/industry/20.0/LICENSE); [industry_restaurant manifest](https://raw.githubusercontent.com/odoo/industry/20.0/industry_restaurant/__manifest__.py); [construction manifest](https://raw.githubusercontent.com/odoo/industry/20.0/construction/__manifest__.py) |
| Frappe framework | MIT; "Copyright (c) 2016-2021 Frappe Technologies Pvt. Ltd." | [VERIFIED] — [frappe LICENSE](https://raw.githubusercontent.com/frappe/frappe/develop/LICENSE) |
| ERPNext | GNU GPL v3 (29 June 2007) | [VERIFIED] — [erpnext license.txt](https://raw.githubusercontent.com/frappe/erpnext/develop/license.txt); Wikipedia lists GPL-3.0-only [SECONDARY] — [Wikipedia ERPNext](https://en.wikipedia.org/wiki/ERPNext) |
| Dolibarr | GNU GPL v3 (COPYING file); the "or any later version" wording appears in the standard how-to-apply appendix, project-header wording not checked | [VERIFIED for COPYING] — [Dolibarr COPYING](https://raw.githubusercontent.com/Dolibarr/dolibarr/develop/COPYING) |
| iDempiere | GNU GPL v2 (June 1991) in LICENSE.md; README badge links to GPL-2.0 | [VERIFIED] — [iDempiere LICENSE.md](https://raw.githubusercontent.com/idempiere/idempiere/master/LICENSE.md); [iDempiere repo](https://github.com/idempiere/idempiere) |
| ADempiere | Not checked (historically GPL-2, same lineage as iDempiere) | [UNVERIFIED] |
| Tryton | GPL-3.0-or-later (Wikipedia, LinuxLinks, Debian copyright metadata; Debian packaging dir itself is Apache-2.0) | [SECONDARY] — [Wikipedia Tryton](https://en.wikipedia.org/wiki/Tryton); [Debian tryton-server copyright](https://sources.debian.org/copyright/license/tryton-server/5.0.33-2%2Bdeb11u2) |
| Apache OFBiz | Apache License 2.0 (project site + Wikipedia; one LinuxLinks page wrongly says GPL-2) | [SECONDARY] — [OFBiz site](https://svn.apache.org/repos/asf/ofbiz/site/index.html?p=1400000); [Wikipedia OFBiz](https://en.wikipedia.com/wiki/OFBiz); contradicted by [LinuxLinks](https://www.linuxlinks.com/ApacheOFBiz) (likely error) |
| Axelor Open Suite | GNU AGPL v3 (19 Nov 2007); bundled libs may be under other AGPLv3-compatible licenses | [VERIFIED] — [axelor-open-suite LICENSE](https://raw.githubusercontent.com/axelor/axelor-open-suite/master/LICENSE) |
| Axelor Open Platform | Not verified | Gap |
| URY (restaurant on ERPNext) | AGPL-3.0 | [VERIFIED via repo sidebar] — [ury-erp/ury](https://github.com/ury-erp/ury) |
| URY POS sub-app | AGPL-3.0 per third-party index | [SECONDARY] — [ecosyste.ms ury-erp/pos](https://repos.ecosyste.ms/hosts/GitHub/repositories/ury-erp%2Fpos) |
| Frappe Books (JS: Vue + Electron + SQLite) | AGPL-3.0 | [VERIFIED via repo sidebar] — [frappe/books](https://github.com/frappe/books) |

OEEL-1 key terms (from secondary copies of the license text):
- Use/modification only with a valid Odoo Enterprise Subscription for the right number of users; partner agreements extend this only for testing/development — [Wind River OEEL copy](https://open.windriver.com/info/uni-license-list/licenses/odoo-eel-1.0.html); [Odoo licenses](https://www.odoo.com/licenses)
- Publishing, distributing, sublicensing or selling copies or modified copies of the Software is forbidden — same sources.
- Modules built on top may be licensed under any OEEL-compatible license (examples: LGPL, MIT, or OEEL-like proprietary) — same sources.
- Odoo states the Community/Enterprise licenses for all versions since Odoo 9 are the same as for Odoo 19 Community/Enterprise respectively — [Odoo licenses page](https://www.odoo.com/documentation/master/legal/licenses.html) (via search summary).

SaaS loophole (GPL vs AGPL):
- The AGPL preamble itself states that the ordinary GNU GPL permits making a modified version and letting the public access it on a server without releasing source — [AGPLv3 at OSI](https://opensource.org/license/agpl-v3); [gnu.org AGPL mirror](https://www.southampton.ac.uk/~qs2g22/mirror/www.gnu.org/licenses/agpl-3.0.ca.html)
- GPLv3/AGPLv3 define that mere interaction with a user over a network, without transferring a copy, is not "conveying" — [AGPLv3 at OSI](https://opensource.org/license/agpl-v3) (via search summary)
- AGPLv3 Section 13 ("Remote Network Interaction") begins "Notwithstanding any other provision of this License, if you modify the Program," and requires a modified version to prominently offer all users interacting with it remotely a no-charge way to obtain its Corresponding Source — [AGPLv3 at OSI](https://opensource.org/license/agpl-v3)
- A compliance guide notes the AGPL trigger is modification plus remote interaction, and no court has settled how far it reaches — [Synopsys AGPL blog](https://synopsys.com/blogs/software-security/agpl-affero-gpl-3) [SECONDARY]

Ideas vs. expression:
- US copyright never extends to "any idea, procedure, process, system, method of operation, concept, principle, or discovery", regardless of how it is described or embodied — [17 U.S.C. 102(b), Cornell LII](https://www.law.cornell.edu/uscode/text/17/102)

### Inferences
- Practical reuse matrix for Qayd (Node.js/PostgreSQL, proprietary, SaaS-first):
  - MIT (Frappe framework): may copy/translate code into Qayd if the MIT copyright + permission notice is kept in Qayd's third-party notices. Note the useful parts of Frappe for ERP design (DocType metadata model, naming series, permission model) are MIT, while all accounting/vertical logic is in ERPNext (GPL-3), so the boundary matters file by file.
  - Apache-2.0 (OFBiz): may copy with LICENSE + NOTICE retained, modified files marked as changed; includes a patent license. OFBiz's data model (party/product/order/accounting entities) is the only large ERP data model that can legally be copied verbatim into proprietary code. [Apache-2.0 terms: UNVERIFIED in this session, well-known]
  - LGPL-3 (Odoo Community incl. l10n chart-of-accounts modules): Qayd is not "using a library" — copying/translating Odoo Python into JS would make those Qayd files a modified version of the LGPL work. Under pure SaaS with no distribution there is no source obligation, but the moment Qayd ships an on-prem build, offline desktop POS, mobile app, or (arguably) browser-delivered JS containing that code, the copied portions must be offered under LGPL. Recommendation: do not copy Odoo code; read it for behaviour only.
  - GPL-2/GPL-3 (ERPNext, Dolibarr, iDempiere, Tryton): same as above but stronger — distribution of a work containing copied code requires the whole combined work under GPL. SaaS-only use avoids the obligation today but creates a latent liability (any future on-prem/offline edition, sale of the codebase, or due diligence in fundraising). Recommendation: clean-room only.
  - AGPL-3 (Axelor, URY, Frappe Books, URY POS): copying into a hosted SaaS that users interact with triggers Section 13 → Qayd would have to publish its Corresponding Source. Do not copy code; do not even run modified AGPL services that are part of the Qayd product.
  - OEEL-1 (Odoo Enterprise, all official Odoo Industry modules incl. their data XML, knowledge articles, demo data): no rights at all without a subscription; copying any file (including data XML and knowledge article texts) is infringement regardless of SaaS. Only ideas visible from public marketing pages/docs/trial usage should be used, and Odoo's subscription terms may additionally restrict competitive analysis — check the Odoo Enterprise Subscription Agreement before using a trial for that purpose.
- Data models, CoA templates, UI ideas:
  - Workflows, document types, state machines, field concepts ("a lease has a start date, rent amount, deposit"), and screen layouts as ideas are in the 102(b) unprotected zone; re-expressing them in Qayd's own schema/naming is the standard clean-room approach.
  - Copying a schema/DDL or JSON doctype files verbatim (field names, ordering, labels, help texts) is riskier: it may be protectable "expression"/selection-and-arrangement, and the files themselves are licensed (GPL/LGPL). Re-derive rather than copy.
  - Chart-of-accounts templates: national charts mandated by regulators (e.g., SOCPA-aligned structures, Libyan unified accounting guidance) are largely factual/official; Qayd should build its CoA from the official national source rather than from Odoo `l10n_*` XML (LGPL) or ERPNext `chart_of_accounts/verified/*.json` (GPL-3). If a CoA is copied from those files, the copied data file must be treated as LGPL/GPL-licensed. [Lawyer to confirm whether a CoA list is copyrightable in target jurisdictions; EU sui generis database right may also apply — UNVERIFIED]
  - [UNVERIFIED, background knowledge] EU law (Software Directive 2009/24/EC art. 1(2); CJEU SAS Institute v World Programming, C-406/10, 2012) holds that functionality, programming languages and data file formats are not protected as such; US Google v. Oracle (2021) treated reuse of API declarations as fair use on its facts. These support clean-room reimplementation but must be confirmed by counsel.
- Clean-room process recommendation: (1) a "reader" team writes functional specs from docs/UI/public behaviour (no code excerpts, no field-by-field copies); (2) a separate "writer" team implements from specs; (3) keep a THIRD_PARTY_NOTICES file for any MIT/Apache code actually copied; (4) add a license-scan CI gate (e.g., block GPL/AGPL/OEEL in dependencies).

### Gaps
- Full OEEL-1 text was not fetched from odoo.com directly (page body not extracted); clauses above come from a third-party copy and search summaries.
- gnu.org GPL FAQ (UnreleasedMods, GPLPlugins, LGPL linking entries) returned HTTP 429 repeatedly; the GPL/LGPL SaaS reading relies on the AGPL preamble/Section 13 rather than the FAQ text.
- Axelor Open Platform license, ADempiere license, Tryton official LICENSE file, and OFBiz LICENSE file were not read directly.
- Libyan copyright law and its treatment of software/databases were not researched; a local lawyer should confirm.
- Whether serving minified JS (derived from GPL code) to browsers is "conveying" is debated; not resolved by any source fetched here.

---

## Q2. Odoo "Industries": what an industry package contains (restaurant, laundry, car wash, real estate, construction, manufacturing)

### Takeaway
Odoo Industries are thin, data-only Odoo modules (in the public `odoo/industry` GitHub repo, but licensed OEEL-1) that declare dependencies on standard + Enterprise apps and ship configuration, master data (product categories, pricelists, UoM, products), project/task stages, POS configs, in-app Knowledge articles (setup guides), website pages, and a rich demo dataset. Restaurant, construction ("General Contractor"), real estate agency, property management and several manufacturing niches exist; laundry/dry-cleaning and car wash have no official Odoo industry and are served only by third-party marketplace apps.

### Cited Findings
- `odoo/industry` is a public repo named "Odoo Industry Apps" on a 20.0 branch (~1,533 commits, 116 stars, 128 forks at fetch time) containing folders such as `base_industry_data`, `industry_restaurant`, `fast_food`, `food_trucks`, `bar_industry`, `bakery`, `catering`, `construction`, `construction_developer`, `condominium`, `real_estate`, `industry_real_estate`, `property_listing`, `property_assets_distribution`, `metal_fabricator`, `custom_furniture`, `custom_industrial_equipment`, `garage_auto_repair`, `automobile`, `cleaning_services`, `recurring_rental_billing`, `machine_tool_rental`, `agri_equipment_rental`, `product_conversion`, `deposit_management` and ~100 others; the visible alphabetical list (truncated after `spa_resort`) contains no `laundry` or `car_wash` folder — [odoo/industry](https://github.com/odoo/industry)
- The Odoo industries web page groups packages into sections incl. Food & Beverage (Bakery, Bar & Pub, Beverage Distributor, Catering, Fast Food, Food Trucks, Restaurant, Takeaway Restaurant); Manufacturing & Supply Chain (3PL, Carpenter, Custom Furniture Production, Custom Industrial Equipment, Food Distribution, Metal Fabricator, Microbrewery, Textile Manufacturing, Vineyard, …); Real Estate, Construction & Maintenance (Architecture Firm, Property Owner Association, General Contractor, Property Developer, Garage & Auto repair, HVAC Services, Property Management, Interior Design, Machine & Tools Rental, Real Estate Agency, Solar Energy Systems); Trades & Home Services (Cleaning Services, …). No laundry or car wash package is listed — [Odoo Industries](https://www.odoo.com/industries)
- Restaurant package = module `industry_restaurant`, name "Fine Dining Restaurant", v1.4, category Hospitality, `license: OEEL-1`, author Odoo S.A., `application: True`, trial URL `odoo.com/trial?industry&selected_app=industry_restaurant` — [industry_restaurant manifest](https://raw.githubusercontent.com/odoo/industry/20.0/industry_restaurant/__manifest__.py)
  - depends (12): `account_followup, base_industry_data, contacts, hr_attendance, planning, pos_enterprise, pos_loyalty, pos_online_payment_self_order, pos_restaurant_appointment, project, purchase, website_appointment`
  - data (16): module-dependency records, menus, product categories, pricelists, config settings, default values, UoM, products, project task stages, projects, Knowledge covers/articles/favorites, mail messages, POS config
  - demo (26): company, working calendar, POS payment methods, payment provider, partners, employees, planning roles + shift templates + slots, POS configs/categories, supplier info, products, kitchen display, purchase orders + lines, tasks, website pages/menus/theme, POS orders + lines
- Construction package = module `construction`, name "General Contractor", category Construction, `license: OEEL-1`, website `odoo.com/industries/construction` — [construction manifest](https://raw.githubusercontent.com/odoo/industry/20.0/construction/__manifest__.py)
  - depends (9): `base_industry_data, crm_enterprise, documents, helpdesk, purchase_stock, sale_crm, sale_margin, sale_project_forecast, sale_timesheet_enterprise`
  - data (21): views, config settings, document folders, Knowledge articles, projects + task stages, product categories/templates/variants, UoM, sale order templates (+ lines + spreadsheet), planning roles, HR jobs, activity types
  - demo (27): departments/employees/resources, CRM leads + tags, sale orders (+ confirmation, spreadsheet), supplier info, stock quants, purchase orders, tasks/tags/project updates, documents, activities, analytic lines, planning recurrences/slots
- Laundry and car wash exist only as third-party Odoo Apps-store modules (e.g., `laundry_management`, `tis_laundry`, `laundry_iron_business`, `laundry_setup`, `leapai_laundry_management`, `laundry_management_wizkron`; car wash `aminitech_carwash`). One laundry module handles customer laundry requests via website and backend work orders; the AminiTech car-wash app covers wash bays, a numbered daily queue, size-based pricing per vehicle, and attendant commissions, and is paid — [Odoo Apps laundry_management](https://apps.odoo.com/apps/modules/10.0/laundry_management); [tis_laundry](https://apps.odoo.com/apps/modules/16.0/tis_laundry); [aminitech_carwash 17.0](https://apps.odoo.com/apps/modules/17.0/aminitech_carwash) [SECONDARY: features from search summaries; each app's own license not checked]

### Inferences
- Odoo's template architecture is: industry = (1) dependency set of feature apps, (2) idempotent configuration data (settings, defaults, menus), (3) master data seed (product categories, products, UoM, pricelists, POS config, project stages, sale order templates, document folders, activity types, job positions), (4) onboarding content (Knowledge articles = in-app setup guide), (5) optional demo dataset (transactions to show reports populated), (6) a shared `base_industry_data` base. Qayd can mirror this as an "Industry Pack" manifest (own format, own content):
  - `requires`: feature flags/modules (e.g., `pos.tables`, `pos.kds`, `recipes_bom`, `projects`, `progress_billing`, `leases`)
  - `coa_overlay`: extra accounts on top of the national CoA (e.g., restaurant: food cost, beverage cost, tips payable, delivery-platform clearing; property: security deposits held, rent receivable, owner payables; contracting: retention receivable/payable, WIP/contract assets, advance from customers)
  - `masters`: product categories, UoM, price lists, tax mappings, document sequences, warehouses/locations
  - `workflows`: document stages and approval rules
  - `roles`: default role/permission sets (waiter, cashier, kitchen; site engineer; property manager)
  - `reports`: dashboards/KPIs per vertical (food cost %, table turnover; occupancy, arrears aging; cost-to-complete, WIP)
  - `onboarding`: checklist + help articles (Qayd's own text, Arabic first)
  - `demo`: optional demo dataset loadable into a sandbox tenant only
  - Versioned and idempotent (re-applying a pack must not duplicate data), with uninstall = deactivate, never delete posted data.
- Because laundry/car wash are not covered by Odoo officially, they are a differentiation opportunity for Qayd in MENA; designs can draw on generic ideas (ticket/tag per garment, service x item-type price matrix, ready/delivered states; car-wash queue, bays, vehicle-size pricing, washer commission) which are unprotectable functional ideas.
- Odoo's mapping from marketing names to folder names is not 1:1 (e.g., "Fine Dining Restaurant" = `industry_restaurant`, "General Contractor" = `construction`); for property management the likely folders are `real_estate`/`industry_real_estate`/`property_listing`/`condominium`, but this mapping was not verified.

### Gaps
- Odoo official documentation describing Industries (install flow, what "industry" trial preselects) was not found; content above is derived from manifests and the marketing page.
- Manifests for real_estate / property management / metal_fabricator industries were not read (budget); their dependency sets (likely rental, sign, subscription, mrp) are unverified.
- Licenses of the third-party laundry/car-wash Odoo apps were not checked (many Apps-store paid modules use OPL-1, a proprietary license — UNVERIFIED).

---

## Q3. ERPNext/Frappe vertical apps (restaurant, laundry, car wash, real estate, construction, manufacturing): names, licenses, maturity; ERPNext "domain" setup

### Takeaway
ERPNext itself (GPL-3) covers manufacturing natively and historically used "Domains" (Manufacturing, Retail, Services, Education, Healthcare, …) chosen in the setup wizard to show/hide modules; since v14 most verticals were split into separate apps. Vertical apps exist mainly as third-party Frappe apps: URY for restaurants (AGPL-3, most mature), PropMS and several paid apps for property management, a paid built-to-order laundry app (ECOSIRE), and no car-wash app was found. None of these is permissively licensed, so they are design references only.

### Cited Findings
- ERPNext Domain Settings only toggle code that is already installed; they cannot activate uninstalled code — [ERPNext Domain Settings docs](https://docs.frappe.io/erpnext/domain-settings.md); older docs: [v13 domain settings](https://docs.frappe.io/erpnext/v13/user/manual/en/setting-up/domain-settings)
- In v14 many modules were split into separate apps (e.g., Healthcare and Education come from separate apps); users report Manufacturing and Retail present by default while Services needed extra steps — [Frappe forum: domains in v14](https://discuss.frappe.io/t/where-are-the-othe-domains-in-domain-settings-in-erpnext-version-14-x/92714); [Frappe forum: v14 modules on Frappe Cloud](https://discuss.frappe.io/t/erpnext-v14-modules-not-present-in-frappe-cloud-installation/95512) [SECONDARY: forum reports, not release notes]
- A later forum thread announces "Setup Wizard Changes (Breaking Change)" — [Frappe forum](https://discuss.frappe.io/t/setup-wizard-changes-breaking-change/149026) [content not read]
- Restaurant — URY (by Tridz Technologies, built on ERPNext): AGPL-3.0; ~438 stars, 273 forks, 1,097 commits on `version-2` branch; features: POS for dine-in/takeaway/delivery with offline mode and printer management, shift open/close and cash reconciliation, mobile waiter ordering with live sync, kitchen display + KOT printing with multi-kitchen printer routing and Preparing/Ready/Served states, daily P&L and consumption/shortage reports, BOM-based recipe mapping, combos, modifiers, per-outlet pricing, operational alerts (delayed orders, unclosed bills, excessive cancellations) — [ury-erp/ury](https://github.com/ury-erp/ury); Frappe Cloud listing — [URY on Frappe Cloud](https://cloud.frappe.io/marketplace/apps/ury)
- Property management:
  - No core ERPNext property-management module (forum statement) — [Frappe forum property module](https://discuss.frappe.io/t/property-real-estate-module/50852/7)
  - PropMS (Aakvatech): GPL-licensed, requires ERPNext + CSF_TZ app, ~338 installs on Frappe Cloud — [PropMS on Frappe Cloud](https://cloud.frappe.io/marketplace/apps/propms); [amadhaji/PropMS](https://github.com/amadhaji/PropMS) [SECONDARY: license from listing/search]
  - Utility Billing & Property Management (navariltd): leasing, tenants, utility billing — [navariltd/utility-billing](https://github.com/navariltd/utility-billing) [license not checked]
  - Paid apps: Solufy Property Management (property items, maintenance, insurance, utilities, rent reminders; tenants/landlords) — [Frappe Cloud property_management](https://cloud.frappe.io/marketplace/apps/property_management); NexGen PMS / EstateFlow (rent collection, WhatsApp reminders, v15/v16) — [nexgen_pms](https://cloud.frappe.io/marketplace/apps/nexgen_pms); ECOSIRE suite with DocTypes Property, Property Unit, Lease Contract, Tenant, Landlord, Broker — [ECOSIRE real estate](https://ecosire.com/apps/erpnext/erpnext-real-estate-property-management)
  - "Rental Management" on Frappe Cloud is equipment rental, not real estate — [rental_management](https://cloud.frappe.io/marketplace/apps/rental_management)
- Laundry: ECOSIRE "Laundry & Dry-Cleaning Management" for ERPNext v15/v16, built to order, indicative price from USD 999, creates a linked Sales Invoice on completion via doc event — [ECOSIRE laundry](https://ecosire.com/apps/erpnext/erpnext-laundry-management) [SECONDARY: vendor marketing]
- Car wash: no ERPNext/Frappe car-wash app found in searches — (negative result; see Gaps)
- Commission/sales features are native to ERPNext (see Q5).

### Inferences
- ERPNext's domain model evolved from "one app, domains toggle visibility" (v10–v13) to "core + separately installed vertical apps" (v14+). For Qayd, the Odoo-style "pack = config + data on top of feature modules" is a better fit than ERPNext's old visibility-toggle domains, because packs can be combined (e.g., a restaurant that also does catering, a contractor that also rents equipment).
- URY's feature list is a good functional checklist for a restaurant pack (KOT routing per kitchen station, offline POS, shift cash-up, recipe BOM → theoretical vs actual consumption). Use it as a requirement checklist only (AGPL).
- Property-management DocType sets across vendors converge on: Property → Unit → Lease/Tenancy Contract → Tenant/Landlord(Owner) → rent schedule → invoices/receipts, plus maintenance requests, deposits, utilities and brokers. This is a functional concept set (free to reuse as ideas).
- Construction/contracting on ERPNext is typically done with core Projects + Timesheets + Purchase + Sales Order billing; no dedicated, mature open construction app surfaced in this research.

### Gaps
- ERPNext core manufacturing features (BOM, Work Order, Job Card, Production Plan, MRP) were not fetched from docs in this session [UNVERIFIED but widely known].
- No dedicated Frappe construction/contracting app (progress billing, retention, BOQ) was identified; a targeted search of Frappe Cloud marketplace is needed.
- Car-wash app for Frappe: none found; may exist on GitHub under other names.
- URY supported Frappe/ERPNext versions and last commit date were not visible.
- Frappe Cloud marketplace pricing/licensing of PropMS conflicts (listed as GPL and under a "Paid" category).

---

## Q4. Permissively licensed (MIT/Apache) projects for these verticals, ideally JS/TS

### Takeaway
Permissive options are scarce: Apache OFBiz (Java, Apache-2.0) is the only full ERP with a reusable data model, and the Frappe framework (Python/JS, MIT) is permissive but contains no vertical/accounting logic. A handful of small MIT TypeScript restaurant-POS projects exist (e.g., KitchenAsty, FloCafe) but are young/unproven; no MIT laundry or car-wash project was found. The well-known JS ERP-like projects (Frappe Books, URY) are AGPL.

### Cited Findings
- Apache OFBiz is licensed under Apache License 2.0 — [OFBiz site](https://svn.apache.org/repos/asf/ofbiz/site/index.html?p=1400000); [Wikipedia OFBiz](https://en.wikipedia.com/wiki/OFBiz) [SECONDARY]
- Frappe framework is MIT — [frappe LICENSE](https://raw.githubusercontent.com/frappe/frappe/develop/LICENSE)
- Frappe Books (Vue.js + Electron + SQLite; TS files present) is AGPL-3.0, ~5k stars — [frappe/books](https://github.com/frappe/books)
- MIT TypeScript restaurant systems surfaced by search: KitchenAsty (ordering, reservations, management; TS monorepo) and FloCafe (offline-first POS for cafes/restaurants); Kasirku (Laravel + React/TS, MIT) — [SourceForge TS restaurant directory](https://www.sourceforge.net/directory/restaurant-management/typescript); [dev.to KitchenAsty post](https://dev.to/mighty840/i-built-an-open-source-alternative-to-toast-and-square-for-restaurant-management-3mdf); [FloCafe on AlternativeTo](https://alternativeto.net/software/flo-cafe/about/) [SECONDARY: licenses from listings, LICENSE files not read]
- Posnic POS is AGPL-3.0 (not permissive) — [Posnic/POS](https://github.com/Posnic/POS) [SECONDARY]
- No MIT laundry-management project found in the searches run.

### Inferences
- For Qayd, permissive code reuse is realistically limited to: (a) OFBiz entity model ideas/definitions for party/product/order/accounting (Apache-2.0 allows copying the entity XML into a translated PostgreSQL schema with attribution); (b) Frappe framework patterns (metadata-driven forms, naming series, role permissions) under MIT. Vertical logic should be written in-house.
- Small MIT restaurant POS repos may be useful for UI/flow inspiration (KDS screens, table maps) but should be vetted (LICENSE file present at the commit used, no copied GPL code inside, active maintenance) before copying any snippet.

### Gaps
- LICENSE files of KitchenAsty, FloCafe, Kasirku were not read directly; maturity (stars, contributors, last release) not checked.
- No MIT/Apache JS/TS projects found for laundry, car wash, property management or construction; a dedicated GitHub topic search (e.g., `topic:property-management license:mit language:typescript`) is still needed.
- Other permissive ERP-adjacent JS projects (e.g., commerce engines, accounting libraries) were not surveyed.

---

## Q5. Sales rep commissions and reassigning a departing rep's customers/documents (Odoo, ERPNext, Salesforce) while keeping historical attribution

### Takeaway
All three systems separate "current ownership" (who owns the customer/open work now) from "attribution on posted documents" (who earned the sale). ERPNext stores a Sales Team table (rep + contribution %) on every Quotation/Sales Order/Delivery Note/Sales Invoice, copied from the customer default, and explicitly does not rewrite existing transactions when the customer default changes. Salesforce's mass-transfer tool moves accounts plus selected open opportunities/cases/activities while leaving closed history and completed activities with the original owner. Odoo uses commission plans (targets or achievements, per person or team, periodic) computed from documents.

### Cited Findings
ERPNext:
- Each sales transaction (Quotation, Sales Order, Delivery Note, Sales Invoice) has a Sales Team table with Sales Person + Contribution (%) summing to 100%, computed against Net Total (not Grand Total) — [ERPNext: Sales Persons in Sales Transactions](https://docs.frappe.io/erpnext/user/manual/en/sales-persons-in-the-sales-transactions)
- A default Sales Team can be set on the Customer and is carried into new transactions; it maps forward through Quotation → Sales Order → Delivery Note → Sales Invoice; "Changes to the Customer's default Sales Team do not retroactively update existing transactions" — same source
- Sales Person master has a default Commission Rate; Incentive = Contribution to Net Total × Commission Rate / 100 (docs example: USD 4,164 net split 60/40 at 2.5% and 2% → 62.46 and 33.31); Sales Team contribution does not by itself create a payroll incentive — [ERPNext: Calculate Incentive for Sales Team](https://docs.frappe.io/erpnext/calculate-incentive-for-sales-team); [ERPNext Sales Person](https://docs.frappe.io/erpnext/sales-person.md)
- External Sales Partners have their own commission rate copied to transactions; the commission figure is operational data and does not automatically create an expense, payable or payment; Sales Partner Commission Summary report — [ERPNext Sales Partner](https://docs.frappe.io/erpnext/sales-partner); [ERPNext Sales Commission](https://docs.frappe.io/erpnext/how-to-give-commission-to-sales-partner)
- Reports: Sales Person-wise Transaction Summary; target vs actual via Sales Person Target Allocation — [ERPNext: Sales Persons in Sales Transactions](https://docs.frappe.io/erpnext/user/manual/en/sales-persons-in-the-sales-transactions); HRMS has a "Sales Commission Payout" doc page — [ERPNext v14 Sales Commission Payout](https://docs.frappe.io/erpnext.erpnext.com/erpnext/v14/user/manual/en/human-resources/sales-commission-payout.md) [not read]

Odoo:
- Commissions are enabled in Sales › Configuration › Settings (Invoicing section); Commission Plans are "Based on" Targets or Achievements, apply "per" individual salesperson or team, with monthly/quarterly/yearly target frequency; approved plans are locked until Reset to Draft; after approval Odoo tracks performance and computes commissions; MRR metric needs Subscriptions — [Odoo 19 docs: Commissions](https://www.odoo.com/documentation/19.0/applications/sales/sales/commissions.html); [Odoo 18 docs (de)](https://www.odoo.com/documentation/18.0/de/applications/sales/sales/commissions.html)
- A forum answer notes the salesperson in commission plans/achievements is not the same field as the salesperson on the sale order/invoice — [Odoo forum: Commissions in Odoo 18](https://www.odoo.com/forum/help-1/commissions-in-odoo-18-264318) [SECONDARY]
- Many third-party target/commission apps exist for v18/v19 (e.g., `sh_sales_commission_target`, `bi_sale_target_commission`, `commission_plan`, `sales_commission_by_range`) — [Odoo Apps commission_plan](https://apps.odoo.com/apps/modules/18.0/commission_plan); [sh_sales_commission_target](https://apps.odoo.com/apps/modules/18.0/sh_sales_commission_target)

Salesforce:
- Setup › Mass Transfer Records lets an admin move accounts from one owner to another, with checkboxes for open opportunities not owned by the account owner, closed opportunities, open cases owned by the account owner, closed cases, and keeping account/opportunity teams — [Open Exam Prep: data transfer/ownership](https://open-exam-prep.com/study-guides/salesforce-admin/data-and-analytics-management/data-transfer-ownership-mass-update-and-mass-delete); [MST Solutions: mass transfer accounts](https://www.mstsolutions.com/technical/mass-transfer-accounts) [SECONDARY]
- API header `AccountOwnerChangeOptions` exposes options such as TransferOwnedOpenCases and TransferOwnedOpenOpportunities; when changing owners of multiple accounts in one call, all must share the same old owner and the same new owner; an option controls whether the opportunity team is kept or deleted — [Salesforce API: AccountOwnerChangeOptions (v58 docs, marked older)](https://developer.salesforce.com/docs/atlas.en-us.246.0.api.meta/api/sforce_api_header_ownerchangeoptions.htm)
- Completed activities are not transferred; common practice is to move open work and current accounts and leave closed history for audit and performance reporting — [Coefficient guide](https://coefficient.io/salesforce-tutorials/how-to-mass-change-account-owners-in-salesforce); [Trailblazer community thread](https://trailhead.salesforce.com/trailblazer-community/feed/0D5KX00000jAP6L0AW) [SECONDARY]

### Inferences
Design pattern for Qayd (synthesis, not copied from any product):
- Two separate concepts:
  1. Ownership (who is responsible now): `customer_rep_assignment(customer_id, rep_id, role[owner|collector|co-owner], share_pct, valid_from, valid_to, reason, created_by)` — effective-dated, never overwritten; current owner = row where `valid_to IS NULL`. Optional `territory_id` on customer with territory → rep mapping, also effective-dated.
  2. Attribution (who earned it): a `document_sales_team(document_id, rep_id, share_pct, commission_rate, commission_basis)` snapshot written at document creation (defaulted from current assignment) and frozen when the document is posted. Commission calculation reads only the frozen snapshot, never the customer's current owner — this is what keeps historical attribution intact (same principle as ERPNext's non-retroactive Sales Team).
- "Reassign departing rep" wizard (Salesforce-like scope checkboxes): from_rep, to_rep, effective_date, scope = {customers (all / filtered by territory/branch), open quotations, open sales orders, draft invoices, open tasks/follow-ups, collection responsibility for unpaid posted invoices}, flags = {move posted-invoice collection only (not attribution), keep closed documents untouched}. Executed as one transaction that (a) closes old assignment rows and opens new ones, (b) rewrites the sales-team snapshot only on unposted/draft/open documents, (c) writes an audit event per affected record, (d) optionally deactivates the user's login and sales-person record (keep the sales-person row for history; never delete).
- Commission policy options to make explicit per tenant: earned on invoice posting vs on cash collection; for collection-based plans, whether commission on invoices posted before departure but collected after goes to original rep, new collecting rep, or is split/forfeited; clawback on credit notes/returns referencing the original invoice's snapshot (credit note inherits the original invoice's sales team).
- Accounting: commission accrual is a separate posting (Dr Commission expense / Cr Commissions payable or payroll liability) generated from a commission run, not from the invoice itself — consistent with ERPNext treating commission as operational data until finance records it.
- Reports needed: commission statement per rep per period, attribution by document, reassignment audit log, and portfolio transfer report (customers/open values moved, by date).

### Gaps
- Odoo's native mechanism for reassigning a partner's salesperson (`user_id` on contacts) and whether it affects existing orders/invoices was not verified from Odoo docs in this session (expected: no retroactive change — UNVERIFIED).
- Official Salesforce Help page for Mass Transfer Records was not fetched; feature details come from the API doc and secondary guides. Salesforce Enterprise Territory Management behaviour on rep departure was not researched.
- ERPNext HRMS "Sales Commission Payout" page was not read; how ERPNext posts commission payouts to payroll is unverified.
