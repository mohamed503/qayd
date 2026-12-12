# Open-source building blocks for a proprietary Node.js + PostgreSQL ERP/POS: e-commerce storefront and AI business-action assistant (licenses, fit, maturity, LLM costs, safety) — as of 2026-12-12

Method note: Repo license, stars, last push, archived flag and latest release came from the GitHub REST API (`/repos/{owner}/{repo}`, `/releases/latest`, `/license`) and npm registry metadata on 2026-12-12. License texts were read from the LICENSE files themselves where the API returned `NOASSERTION`. Star counts and release dates are a snapshot and will drift. Nothing here is legal advice; GPL/FSL conclusions should be checked by counsel.

## 1. Storefronts: which projects are permissively licensed, fit Node/Postgres, support Arabic/RTL, and can run headless against our own API?

### Takeaway
Only Medusa (MIT core, with a new proprietary "Enterprise" carve-out) is both permissive and Node/TypeScript-native among the full commerce engines. Vendure is GPLv3/commercial and EverShop is GPL-3.0. Saleor is BSD-3 but Python, and its official storefront is now FSL (non-compete), not open source. Next.js Commerce (MIT) is archived but was designed for swapping the backend. For an ERP that already owns products and stock, the best fit is a custom headless Next.js storefront on the ERP's own API, borrowing MIT code and patterns, rather than a second commerce engine with its own catalog.

### Cited Findings

**Snapshot table (GitHub API, npm registry, 2026-12-12)**

| Project | License (verified) | Stack | Stars | Latest release | Status |
|---|---|---|---|---|---|
| Medusa (`medusajs/medusa`) | MIT, except Enterprise paths (see below) | TypeScript/Node | 37,679 | v2.23.2 (2026-12-03) | Active |
| Vendure (`vendure-ecommerce/vendure`) | GPLv3 (Community) or Vendure Commercial License | TypeScript/Node | 8,645 | v3.8.3 (2026-12-11) | Active |
| Saleor core (`saleor/saleor`) | BSD-3-Clause | Python, GraphQL | 23,654 | 3.23.54 (2026-12-11) | Active |
| Saleor storefront (`saleor/storefront`) | FSL-1.1-ALv2 (not OSI open source) | TypeScript/Next.js | 1,659 | no GitHub releases | Active |
| Next.js Commerce (`vercel/commerce`) | MIT | TypeScript/Next.js | 14,303 | v1 (2023-04-18) | **Archived** |
| EverShop (`evershopcommerce/evershop`) | GPL-3.0 | TypeScript/Node | 10,587 | v2.4.0 (2026-11-09) | Active |
| Bagisto (`bagisto/bagisto`) | MIT | PHP/Laravel | 28,528 | v2.5.2 (2026-11-18) | Active |
| Spree (`spree/spree`) | BSD-3-Clause (repo-level SPDX) | Ruby/Rails | 15,885 | v6.0.7 (2026-11-27) | Active |
| Sylius (`Sylius/Sylius`) | MIT | PHP/Symfony | 8,580 | v2.3.4 (2026-12-08) | Active |
| Vue Storefront (`vuestorefront/vue-storefront`) | no license detected by GitHub API | — | 10,962 | middleware@5.4.0 (2025-04-23) | Last push 2026-06-09 |
| Medusa Next.js starter (`medusajs/nextjs-starter-medusa`) | MIT | TypeScript/Next.js | 2,784 | — | **Archived** (last push 2026-04-23) |

Sources: [medusa](https://github.com/medusajs/medusa), [vendure](https://github.com/vendure-ecommerce/vendure), [saleor](https://github.com/saleor/saleor), [saleor/storefront](https://github.com/saleor/storefront), [vercel/commerce](https://github.com/vercel/commerce), [evershop](https://github.com/evershopcommerce/evershop), [bagisto](https://github.com/bagisto/bagisto), [spree](https://github.com/spree/spree), [Sylius](https://github.com/Sylius/Sylius), [vue-storefront](https://github.com/vuestorefront/vue-storefront), [nextjs-starter-medusa](https://github.com/medusajs/nextjs-starter-medusa) (all via GitHub REST API).

**Medusa license detail**
- Medusa's LICENSE now reads: "Except for the Enterprise Edition materials identified in ENTERPRISE-LICENSE.md, the repository is licensed under the MIT License" — [Medusa LICENSE](https://github.com/medusajs/medusa/blob/develop/LICENSE)
- Enterprise Materials are proprietary. They are RBAC, SSO and audit logs, at `packages/modules/rbac/` (`@medusajs/rbac`), `packages/modules/providers/auth-oidc/` (`@medusajs/auth-oidc`) and `packages/modules/audit/` (`@medusajs/audit`). Use requires a commercial agreement, and circumventing feature-gating "is itself a violation" — [Medusa ENTERPRISE-LICENSE.md](https://github.com/medusajs/medusa/blob/develop/ENTERPRISE-LICENSE.md)
- "Everything outside these paths remains under the MIT License," including integrating middleware, workflows, SDK resources and admin pages. The notice "applies prospectively and does not withdraw rights already granted for earlier versions" — [Medusa ENTERPRISE-LICENSE.md](https://github.com/medusajs/medusa/blob/develop/ENTERPRISE-LICENSE.md)
- npm: `@medusajs/medusa` 2.23.2 and `@medusajs/js-sdk` 2.23.2 are both declared MIT — [npm @medusajs/medusa](https://www.npmjs.com/package/@medusajs/medusa), [npm @medusajs/js-sdk](https://www.npmjs.com/package/@medusajs/js-sdk)

**Vendure license detail (verified that it changed to GPL)**
- "This software is available under two different licenses: GNU General Public License version 3 (GPLv3) as Vendure Community Edition [and] Vendure Commercial License (VCL)… The default Vendure license, without a valid Vendure Commercial License agreement, is the Open-Source GPLv3 license." — [Vendure LICENSE.md](https://github.com/vendure-ecommerce/vendure/blob/master/LICENSE.md)
- README: "Building against the GraphQL API doesn't make your storefront or services subject to GPLv3." A plugin license exception lets you release your own plugins under any license — [Vendure README](https://github.com/vendure-ecommerce/vendure)
- Paid plans (Starter, Growth, Scale, Enterprise) add B2B features, SSO and audit logs, and include a commercial license — [Vendure README](https://github.com/vendure-ecommerce/vendure)
- npm `@vendure/core` 3.8.3 is declared `GPL-3.0-or-later` — [npm @vendure/core](https://www.npmjs.com/package/@vendure/core)

**Saleor storefront license**
- `saleor/storefront` is under "Functional Source License, Version 1.1, ALv2 Future License (FSL-1.1-ALv2)", Copyright 2026 Saleor Commerce. The permitted purpose is "any purpose other than a Competing Use" — [saleor/storefront LICENSE](https://github.com/saleor/storefront/blob/main/LICENSE)

**Next.js Commerce (headless pattern)**
- README: "This repository is archived and the template is deprecated. Development has moved to vercel/shop, Vercel's Shopify storefront built with Next.js." — [vercel/commerce README](https://github.com/vercel/commerce)
- It is built with React Server Components, Server Actions, `Suspense` and `useOptimistic`. "Alternative providers should be able to fork this repository and swap out the `lib/shopify` file with their own implementation while leaving the rest of the template mostly unchanged." Forks exist for BigCommerce, Ecwid and Geins — [vercel/commerce README](https://github.com/vercel/commerce)

**EverShop**
- GPL-3.0 per GitHub's license detection, and npm `@evershop/evershop` 2.4.0 declares "GNU GENERAL PUBLIC LICENSE 3.0" — [evershop repo](https://github.com/evershopcommerce/evershop), [npm @evershop/evershop](https://www.npmjs.com/package/@evershop/evershop)

**Arabic / RTL**
- Medusa announced experimental translations in its open-source core. A missing translation falls back to the entity's original string, carts and orders get line items in the customer's locale, and the storefront example passes the locale through a `_medusa_locale` cookie and an `x-medusa-locale` header — [Medusa blog: Introducing experimental translations](https://medusajs.com/blog/introducing-experimental-translations) (search-result summary; page not fully fetched)
- A 2024 Medusa GitHub issue tracks Arabic admin translations and RTL. A contributor noted that RTL requires `dir="rtl"` plus RTL CSS. Merge status is unverified, and it was seen via a non-official mirror — [medusajs/medusa#8124](https://github.com/medusajs/medusa/issues/8124)
- I found no Medusa storefront starter with built-in RTL/Arabic — search result, [Medusa blog](https://medusajs.com/blog/introducing-experimental-translations)

### Inferences
- **Medusa:** usable in proprietary products under MIT, but avoid `@medusajs/rbac`, `@medusajs/auth-oidc` and `@medusajs/audit` without a contract. This matters because an ERP needs RBAC and audit, which you would build yourself anyway. Medusa runs its own product/inventory/order database, so using it as the storefront backend means two sources of truth for products and stock plus a sync layer to the ERP. It is better as **ideas/reference code** (workflows, cart and checkout modules, the JS SDK pattern) than as a second system.
- **Vendure:** a separate service talking over GraphQL is explicitly not GPL-contaminating per its README. But bundling or modifying Vendure core and shipping it to customers (e.g., on-prem ERP installs) brings in GPLv3 obligations unless you buy the VCL. It also duplicates catalog and stock. Its weaker permissive fit means **ideas only**, unless you buy a license.
- **EverShop:** GPL-3.0, Node-based (Postgres-based per common knowledge, not re-verified this session). Same distribution concern; **ideas only** for a proprietary product.
- **Saleor:** the core is BSD-3 and safe to run as a separate Python service, but it adds a second stack and catalog. The official storefront's FSL license forbids "Competing Use", so do not copy its code into a competing commerce product. Under the standard FSL text it converts to Apache-2.0 two years after each release; I did not read that clause in the fetched excerpt.
- **Next.js Commerce:** MIT code stays reusable even though the repo is archived, and its single-provider-file design (`lib/shopify`) maps directly onto "storefront reads products/stock from our own ERP API". **Recommended starting point** (fork, replace the provider layer with the ERP's REST/GraphQL API). Archival means no upstream updates, so you own Next.js upgrades.
- **Bagisto (MIT, PHP) and Sylius (MIT, PHP):** permissive but wrong stack. Spree (BSD-3, Ruby): wrong stack. Use as ideas only (they include RTL/multi-locale themes per common knowledge, not verified here).
- **Headless against our own API:** yes. Storefront frontends (Next.js Commerce, Medusa's Next.js starter, Saleor storefront) are API clients, so any of them can point at the ERP's API once their data layer is rewritten. Licensing decides which you may copy: MIT ones yes, FSL with care.
- **RTL:** none of the Node candidates ships turnkey Arabic RTL storefronts. Plan your own `dir="rtl"`, logical CSS properties (Tailwind `rtl:`/`ms-`/`me-` utilities), Arabic fonts, and number/currency formatting (`Intl.NumberFormat('ar-LY')`).

### Gaps
- Medusa's and EverShop's Postgres requirements were not re-verified from docs this session (common knowledge: Medusa v2 requires PostgreSQL; EverShop uses PostgreSQL).
- Where Medusa's Next.js starter moved after archival (likely into the monorepo or a new repo) was not checked.
- Vue Storefront's license (the API returned none) and Spree's possible per-package license differences were not verified.
- Bagisto/Sylius RTL theme support was not verified from source.

## 2. AI agent tooling for a Node.js "business actions" assistant: licenses, multi-provider support, and human approval before tool execution

### Takeaway
All major JS agent libraries are permissively licensed (Apache-2.0 or MIT) and safe to embed as libraries in a proprietary Node app. The Vercel AI SDK (Apache-2.0, v7) is the best multi-provider core. It has first-party Anthropic, Google and OpenAI providers plus OpenRouter, Ollama and OpenAI-compatible providers, and native tool approval (`toolApproval`). The OpenAI Agents SDK JS (MIT) and LangChain/LangGraph.js (MIT) also have first-class human-in-the-loop interrupts with serializable state. MCP is a protocol layer, and its spec says a human SHOULD be able to deny tool calls.

### Cited Findings

**Licenses and maturity (GitHub API + npm, 2026-12-12)**

| Library | License | Latest | Stars |
|---|---|---|---|
| Vercel AI SDK (`vercel/ai`, npm `ai`) | Apache-2.0 | `ai` 7.1.4 (2026-12-09) | 28,510 |
| `@ai-sdk/anthropic` / `@ai-sdk/google` / `@ai-sdk/openai` / `@ai-sdk/openai-compatible` | Apache-2.0 | 4.0.119 / 4.0.138 / 4.0.133 / 3.0.104 | — |
| `@openrouter/ai-sdk-provider` | Apache-2.0 | 3.1.0 (2026-09-19) | 703 |
| `ollama-ai-provider-v2` (community) | Apache-2.0 | 4.1.0 (2026-10-22) | — |
| MCP TypeScript SDK (`modelcontextprotocol/typescript-sdk`) | Transitioning MIT to Apache-2.0 (see below); npm `@modelcontextprotocol/sdk` declares MIT | GitHub release v2.5.0 (2026-12-08); npm `@modelcontextprotocol/sdk` 1.32.2 (2026-10-23) | 13,901 |
| LangChain.js (`langchain`) | MIT | 1.6.11 | 18,395 |
| LangGraph.js (`@langchain/langgraph`) | MIT | 1.8.0 (2026-12-12) | 3,460 |
| OpenAI Agents SDK JS (`@openai/agents`) | MIT | 0.23.2 (2026-12-09) | 4,086 |
| Anthropic TS SDK (`@anthropic-ai/sdk`) | Apache-2.0 | 1.20.0 (2026-12-10) | 2,218 |
| Google Gen AI JS SDK (`@google/genai`) | Apache-2.0 | 3.9.0 (2026-12-10) | 1,734 |
| OpenAI Node SDK (`openai`) | Apache-2.0 | 7.73.0 | — |
| Mastra (`mastra-ai/mastra`) | Apache-2.0, except `ee/` directories (separate license) | `@mastra/core` 1.89.0 | 30,152 |
| CopilotKit (chat/agent UI) | MIT | v1.92.0 (2026-12-09) | 39,249 |
| assistant-ui (React chat UI) | MIT | `@assistant-ui/react` 0.15.40 | 13,622 |

Sources: [vercel/ai](https://github.com/vercel/ai), [vercel/ai LICENSE](https://github.com/vercel/ai/blob/main/LICENSE), [npm ai](https://www.npmjs.com/package/ai), [npm @ai-sdk/anthropic](https://www.npmjs.com/package/@ai-sdk/anthropic), [npm @ai-sdk/google](https://www.npmjs.com/package/@ai-sdk/google), [npm @ai-sdk/openai](https://www.npmjs.com/package/@ai-sdk/openai), [OpenRouter ai-sdk-provider](https://github.com/OpenRouterTeam/ai-sdk-provider), [npm ollama-ai-provider-v2](https://www.npmjs.com/package/ollama-ai-provider-v2), [MCP TS SDK](https://github.com/modelcontextprotocol/typescript-sdk), [langchainjs](https://github.com/langchain-ai/langchainjs), [langgraphjs](https://github.com/langchain-ai/langgraphjs), [openai-agents-js](https://github.com/openai/openai-agents-js), [anthropic-sdk-typescript](https://github.com/anthropics/anthropic-sdk-typescript), [js-genai](https://github.com/googleapis/js-genai), [mastra LICENSE.md](https://github.com/mastra-ai/mastra/blob/main/LICENSE.md), [CopilotKit](https://github.com/CopilotKit/CopilotKit), [assistant-ui](https://github.com/assistant-ui/assistant-ui)

**MCP license transition**
- "The MCP project is undergoing a licensing transition from the MIT License to the Apache License, Version 2.0… All new code and specification contributions to the project are licensed under Apache-2.0… Contributions made by authors who originally licensed their work under the MIT License and who have not yet granted explicit permission to relicense remain licensed under the MIT License." — [MCP TS SDK LICENSE](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/LICENSE)

**Vercel AI SDK: tool approval**
- `toolApproval` is set on `generateText`, `streamText` or `ToolLoopAgent`. It takes a generic function or a per-tool object. Statuses are `'not-applicable'` (default), `'approved'`, `'denied'` and `'user-approval'`. "The older `needsApproval` property on `tool()` definitions is deprecated." — [AI SDK: Tools and tool calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- The flow is non-blocking. `generateText`/`streamText` return `tool-approval-request` parts (`approvalId`, `toolCall`, `reason`). The app pushes a `tool-approval-response` (`approvalId`, `approved`, `reason`) as a `role: 'tool'` message and calls again. A denial produces an `execution-denied` tool result. `useChat` exposes `addToolApprovalResponse` — [AI SDK docs](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- Approval can depend on the input; the docs' example is "only transactions over $1000 require approval" — [AI SDK docs](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- Caveat: "Provider-executed tools are executed provider-side without considering the tool approval setting." — [AI SDK docs](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

**OpenAI Agents SDK JS: human in the loop**
- `needsApproval` takes `true` or an async function of the arguments. When approval is needed, "the SDK pauses the run, returns `interruptions`, and lets you resume later from the same `RunState`." Use `result.state.approve(item)` or `reject(item)`; options are `alwaysApprove`/`alwaysReject` and a rejection `message` — [OpenAI Agents JS: Human-in-the-loop](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- For long approvals, `result.state.toString()` then `RunState.fromString(agent, s)`. Security warning: `RunState.fromString()` does not authenticate the snapshot. Keep snapshots server-side, verify integrity, authorize the reviewer, and "consum[e] each pending request atomically to prevent replay" — [OpenAI Agents JS HITL guide](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- The docs sidebar lists an "AI SDK Integration" extension, so non-OpenAI models can be used via AI SDK providers. Details not read — [OpenAI Agents JS docs](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)

**LangGraph.js / LangChain.js**
- `interrupt()` saves graph state and waits; it needs a checkpointer (durable in production) and a `thread_id`. Resume with `new Command({ resume })`. On resume "the runtime restarts the entire node from the beginning," so "Side effects called before interrupt must be idempotent." — [LangGraph.js Interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts)
- LangChain `createAgent` plus `humanInTheLoopMiddleware({ interruptOn: { toolName: true | { allowedDecisions, description, when } } })`. Decisions are `approve`, `edit` (modified args), `reject`, and `respond`. "Do not use `respond` to deny side-effecting tools, because its message is treated as a successful tool result." A checkpointer is required. `interruptMode: "per_call"` is recommended for new agents and needs `langchain>=1.5.18` — [LangChain.js Human-in-the-loop](https://docs.langchain.com/oss/javascript/langchain/human-in-the-loop)

**MCP spec (2025-11-25) on human approval**
- "For trust & safety and security, there SHOULD always be a human in the loop with the ability to deny tool invocations." Applications SHOULD "Present confirmation prompts to the user for operations" — [MCP spec: Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- "Clients MUST consider tool annotations to be untrusted unless they come from trusted servers." — [MCP spec: Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- Servers MUST validate all tool inputs, implement access controls, rate limit tool invocations, and sanitize outputs. Clients SHOULD prompt for confirmation on sensitive operations, show tool inputs to the user before calling, validate results, set timeouts, and "Log tool usage for audit purposes" — [MCP spec: Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- Tools may declare `outputSchema`; servers MUST conform, and clients SHOULD validate. Business-logic errors are returned as `isError: true` so the model can self-correct — [MCP spec: Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

### Inferences
- **Recommended core:** use the Vercel AI SDK as an in-process **library** inside the Node API. It switches between Claude, Gemini and OpenAI (and OpenRouter/Ollama for free or open models) with one tool definition set, and `toolApproval` covers the confirmation step natively. Keep all tools app-executed, never provider-executed, so approval is never bypassed.
- **Durable approvals:** the AI SDK approval flow is stateless between calls (the app stores messages). For approvals that outlive an HTTP request (e.g., a manager approving later), either persist the message history and pending `approvalId`s in Postgres yourself, or use the OpenAI Agents SDK's `RunState` or LangGraph checkpointers (a Postgres checkpointer exists in the LangGraph ecosystem; not verified here).
- **MCP:** use it as a **separate-service** interface only if external clients (Claude Desktop, IDEs, other agents) should drive the ERP. Internally, plain function tools in the AI SDK are simpler. If adopted, treat the spec's "SHOULD human-in-the-loop" as MUST for financial writes.
- **UI:** assistant-ui (MIT) or CopilotKit (MIT) can render chat plus approval cards. Both are libraries; check RTL support yourself (not verified).
- **Mastra (Apache-2.0 core):** usable as a library, but avoid anything under `ee/` without a license.

### Gaps
- The AI SDK version that introduced tool approval, and whether `toolApproval` state can be persisted natively, were not confirmed.
- MCP TS SDK v2.x npm package names were not confirmed. The GitHub v2.5.0 release likely ships under new package names; `@modelcontextprotocol/sdk` on npm is still 1.32.2 (MIT).
- RTL support in assistant-ui/CopilotKit and Postgres checkpointers for LangGraph.js were not verified.
- The OpenAI Agents JS "AI SDK Integration" page content was not read.

## 3. Best practices for safe AI agents that write financial data (confirmation, permission scoping, idempotency, audit, prompt injection)

### Takeaway
Authoritative guidance (OWASP LLM06:2025 Excessive Agency, the MCP spec, and agent SDK docs) converges on a few rules. Give the model narrow, granular tools. Execute with the end user's own permissions. Enforce authorization in the backend, not the model. Require human approval for high-impact actions. Validate inputs and outputs, rate-limit, and log everything. Treat any snapshot or annotation as untrusted. For financial writes this maps to a "propose, then deterministic validation, then human confirm, then idempotent post" pipeline.

### Cited Findings
- OWASP defines Excessive Agency as damaging actions taken "in response to unexpected, ambiguous or manipulated outputs" from the LLM. Triggers include hallucination and prompt injection. The root causes are excessive functionality, permissions and autonomy — [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- OWASP mitigations: minimize extensions; minimize extension functionality; avoid open-ended extensions (e.g., shell); minimize extension permissions; execute extensions in the user's context (e.g., OAuth scopes); require "a human to approve high-impact actions before they are taken"; complete mediation, meaning authorization is enforced in downstream systems "rather than relying on the LLM"; sanitize inputs and outputs (SAST/DAST) — [OWASP LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- OWASP: logging, monitoring and rate-limiting do not prevent Excessive Agency but limit damage — [OWASP LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- MCP spec: servers MUST validate inputs, enforce access controls, rate-limit and sanitize outputs. Clients SHOULD show tool inputs before calling, confirm sensitive operations, and log tool usage for audit. Tool annotations (hints) are untrusted unless the server is trusted — [MCP spec: Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- LangGraph: on resume, code before `interrupt()` re-runs, so side effects must be idempotent; place them after the interrupt or use upserts/deduplicated writes — [LangGraph.js Interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts)
- OpenAI Agents SDK: serialized run state is not authenticated. Store it server-side, verify integrity, authorize the reviewer, and consume each pending approval atomically to prevent replay — [OpenAI Agents JS HITL](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- LangChain: do not use `respond` to deny side-effecting tools, because it is treated as a successful tool result — [LangChain.js HITL](https://docs.langchain.com/oss/javascript/langchain/human-in-the-loop)
- AI SDK: approval can be conditional on arguments (e.g., amount > 1000), and provider-executed tools bypass approval — [AI SDK tool calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

### Inferences (design pattern for this ERP)
- **Tools as narrow verbs,** e.g. `draft_sales_invoice`, `draft_receipt`, `draft_journal_entry`, `lookup_customer`, `get_stock`. Never `run_sql` or a generic `post_anything`.
- **Two-phase writes:** the LLM calls `draft_*`, which runs the ERP's existing deterministic validation (balanced debits/credits, open period, account active, stock available, tax rules) and returns a preview with totals. A separate `confirm(draft_id)` is gated by `toolApproval: 'user-approval'` (always for postings, not only above thresholds). Posting reuses the existing posting engine and its period locks and ledger seals.
- **Permission scoping:** each tool executes with the requesting user's session and RBAC (complete mediation). The agent gets no service-role DB credentials. Read tools get row-level scoping (branch/company).
- **Idempotency:** every draft and confirm carries an idempotency key, e.g. `(conversation_id, approval_id)` with a unique constraint. Approvals are consumed atomically (`UPDATE … WHERE status='pending' RETURNING`) to prevent replay or double-posting.
- **Audit:** log prompt hash, model/provider and version, tool name, arguments, approver, decision, resulting document IDs and timestamps in an append-only table tied to the existing audit/seal mechanisms.
- **Prompt injection:** treat product descriptions, customer names, uploaded invoices and emails as untrusted data. Never let tool output widen permissions. Show the human the structured diff, not the model's prose summary.
- **Limits:** rate-limit agent writes per user per day, cap amounts per approval tier, and keep a kill switch.

### Gaps
- The OWASP LLM01:2025 Prompt Injection page and the OWASP Agentic AI threats/mitigations guidance were not fetched this session. Cite them directly in the final report if needed.
- No provider-specific (Anthropic, Google) safety docs on agentic financial actions were fetched.

## 4. Free and low-cost LLM API tiers (2026), open-weight model licenses, and Arabic quality

### Takeaway
Google Gemini is the only major first-party provider with an ongoing free API tier. Flash and Flash-Lite models are free, Pro-class models are not, and free-tier data is used to improve Google products. Anthropic and OpenAI offer no ongoing free API tier, only one-time or program credits (low-confidence third-party sources). OpenRouter `:free` models allow 20 RPM and 50 requests/day, or 1,000/day after a $10 credit purchase. Open-weight options with permissive licenses include Qwen (Apache-2.0), DeepSeek V4 (MIT) and Mistral (Apache-2.0). Llama uses a custom community license. On Arabic leaderboards, Qwen models rank near the top.

### Cited Findings

**Google Gemini API**
- Pricing page (fetched 2026-12-12) lists **Free tier "Free of charge"** for: Gemini 4 Hydrogen (paid $1.50/$7.50 per 1M input/output), Gemini 3.8 Flash ($0.75/$3.75), Gemini 3.6 Flash ($0.75/$3.75), Gemini 3.5 Flash-Lite ($0.30/$2.50), Gemini 3.1 Flash-Lite ($0.25/$1.50), Gemini 3 Flash Preview ($0.50/$3.00) and Gemini 2.5 Flash-Lite ($0.10/$0.40) — [Gemini API pricing](https://aistudio.google.com/docs/pricing)
- **Free tier "Not available"** for Gemini 4 Carbon ($4/$20), Gemini 4 Neon ($3/$15) and Gemini 3.1 Pro Preview ($2/$12 up to 200k tokens) — [Gemini API pricing](https://aistudio.google.com/docs/pricing)
- On the free tier, content is "used to improve our products: Yes"; on paid, "No" — [Gemini API pricing](https://aistudio.google.com/docs/pricing)
- Gemini 3.8 Flash and 3.6 Flash prices rise on 2027-01-01 to $1.50 input / $7.50 output. Gemini 4 Argon is deprecated and routes to 4 Carbon from 2026-12-15 — [Gemini API pricing](https://aistudio.google.com/docs/pricing)
- Rate-limit tiers: Free (active project; some projects need verification). Tier 1: billing set up with at least $5 prepay, $250 billing cap. Tier 2: $100 paid, $2,000 cap. Tier 3: $1,000 paid, $20,000 to $100,000+ cap. "View your active rate limits in AI Studio"; "Specified rate limits are not guaranteed and actual capacity may vary." — [Gemini API rate limits](https://aistudio.google.com/docs/rate-limits)
- The public rate-limits page's free-tier table, as fetched, listed only specialty models (e.g., "Gemini Decision 1": 200 RPM / 50,000 TPM / 10,000 RPD; "Gemini Transcribe 1": 30 RPM / 100,000 TPM / 300 RPD), not per-model RPM/RPD for the Flash text models — [Gemini API rate limits](https://aistudio.google.com/docs/rate-limits)

**Anthropic / OpenAI (low-confidence; third-party sources only)**
- Anthropic API: no permanent free tier. New Console accounts may get a small one-time trial credit (sources say about $5) and must prepay to continue. Startup programs offer larger credits (one report says $1,000 for eligible founders) — [getaiperks 2026 comparison](https://www.getaiperks.com/en/blogs/27-ai-api-free-tier-credits-2026), [apidog: Claude API credits](https://apidog.com/blog/claude-api-credits/), [androidheadlines: Claude startups program](https://androidheadlines.com/2026/10/anthropic-expands-claude-startups-program.html)
- OpenAI API: sources conflict. One reports a $5 signup credit with 3-month expiry; a more recent comparison says there is no free API tier and no automatic signup credits. The Researcher Access Program offers up to $1,000 — [getaiperks 2026 comparison](https://www.getaiperks.com/en/blogs/27-ai-api-free-tier-credits-2026), [fin.ai: AI credits for startups](https://fin.ai/learn/ai-credits-for-startups)

**OpenRouter**
- `:free` model variants: 20 requests/minute. 50 requests/day if fewer than 10 credits have been purchased, 1,000/day with at least 10 credits ($10). The tier is based on all-time credits purchased — [OpenRouter limits](https://openrouter.ai/docs/api-reference/limits)

**Open-weight models (Hugging Face API, 2026-12-12)**
- Qwen: Qwen4-35B-A3B, Qwen3.6-27B, Qwen3.5-27B and Qwen3.5-35B-A3B are all `apache-2.0` — [Qwen/Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B), [Qwen/Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- DeepSeek: V4.1-Flash and V4-Pro-0813 are `mit` — [deepseek-ai/DeepSeek-V4.1-Flash](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash)
- Mistral: Mistral-Large-3-675B-Instruct-2512 and Mistral-Small-4 are `apache-2.0` — [mistralai/Mistral-Large-3-675B-Instruct-2512-NVFP4](https://huggingface.co/mistralai/Mistral-Large-3-675B-Instruct-2512-NVFP4)
- Meta Llama: Llama-4-Scout and Maverick are tagged license `other` (Llama 4 Community License). Llama 3 is under `llama3` — [meta-llama/Llama-4-Scout-17B-16E-Instruct](https://huggingface.co/meta-llama/Llama-4-Scout-17B-16E-Instruct)
- Google Gemma models carry the `gemma` license (custom terms) — [google/datagemma-rag-27b-it](https://huggingface.co/google/datagemma-rag-27b-it)
- ALLaM-7B-Instruct-preview (Saudi, Arabic-focused) is `apache-2.0` — [humain-ai/ALLaM-7B-Instruct-preview](https://huggingface.co/humain-ai/ALLaM-7B-Instruct-preview)
- Ollama (local runtime) is MIT, 189,901 stars, v0.40.22 (2026-12-05) — [ollama/ollama](https://github.com/ollama/ollama)

**Arabic quality (search-result summaries; leaderboards disagree)**
- The QIMMA Arabic leaderboard (April 2026 snapshot) ranks Qwen3.5-397B-A17B first. Qwen2.5-72B-Instruct, Qwen3.5-122B-A10B and Llama-3.3-70B-Instruct are also in its top 10 — [QIMMA (TII, Hugging Face blog)](https://huggingface.co/blog/tiiuae/qimma-arabic-leaderboard)
- HELM Arabic Enterprise (Stanford CRFM, May 2026, legal QA) covers Qwen3.5, Llama 4 and DeepSeek v4 alongside ALLaM, JAIS and AceGPT-v2. Arabic-specific models were outperformed by general multilingual models, possibly because they are older — [HELM Arabic Enterprise](https://crfm.stanford.edu/2026/05/26/helm-arabic-enterprise.html); see also [HELM Arabic (Dec 2025)](https://crfm.stanford.edu/2025/12/18/helm-arabic.html)
- A secondary blog claims Falcon-H1 Arabic 34B tops the Open Arabic LLM Leaderboard. This is unverified against the official board — [Open Arabic LLM Leaderboard 2 (background)](https://huggingface.co/blog/leaderboard-arabic-v2)

### Inferences
- **Zero-cost development path:** Gemini Flash or Flash-Lite on the free tier, via `@ai-sdk/google`, for prototyping. Because free-tier prompts are used to improve Google products, do not send real customer or financial data on the free tier; use a paid Tier 1 key ($5 prepay) for production.
- **Production:** Gemini Flash (cheap), Claude or OpenAI (paid only) for hardest tool-use cases, selectable per tenant via the AI SDK. OpenRouter's free models are fine for demos but 50 requests/day (1,000 with $10) is too low for production.
- **Fully local/offline (data sovereignty, no API cost):** Ollama (MIT) with Qwen 3.5/3.6/4 (Apache-2.0) is the best license and Arabic combination. DeepSeek (MIT) and Mistral (Apache-2.0) are alternatives. Llama's custom license adds terms (acceptable-use policy, attribution) that need review. Hardware cost replaces API cost.
- Arabic quality is benchmark-dependent; evaluate on the ERP's own Arabic prompts (Libyan dialect and accounting terms) before choosing.

### Gaps
- Gemini free-tier RPM/RPD for the Flash text models were not visible on the public page (shown per-project in AI Studio). The new Gemini model names (Gemini 4 Hydrogen/Carbon/Neon, 3.8/3.6 Flash) came from a summarized fetch and should be re-checked live.
- Anthropic and OpenAI free-credit facts come only from third-party, partly affiliate, blogs. Official pricing pages were not fetched.
- Gemini free-tier availability by country (e.g., Libya, the EU/UK) was not found.
- No benchmark specifically measures Arabic tool/function-calling accuracy; none was found.

## 5. Is "zero errors" achievable with LLM agents? Evidence on tool-calling reliability

### Takeaway
No. Peer-reviewed evidence (τ-bench, ICLR 2025) shows that even strong function-calling agents succeed on under half of realistic multi-turn tool tasks. They are also inconsistent across repeated trials (pass^8 below 25%). OWASP explicitly lists hallucination as a trigger for damaging actions. "Zero errors" must therefore come from the deterministic system: validation, human confirmation, idempotency and reversibility. It cannot come from the model.

### Cited Findings
- τ-bench (Yao et al., Sierra; ICLR 2025) simulates tool-agent-user conversations under domain policies (retail, airline), scored by final database state. "Even state-of-the-art function calling agents (like gpt-4o) succeed on <50% of the tasks, and are quite inconsistent (pass^8 <25% in retail)." — [τ-bench, arXiv 2406.12045](https://arxiv.org/abs/2406.12045); [ICLR 2025 proceedings](https://proceedings.iclr.cc/paper_files/paper/2025/file/1b126cc38b8638e07bef37e7b2bb72bf-Paper-Conference.pdf)
- pass^k is the probability of succeeding on all k independent trials of the same task. It is a reliability metric, distinct from pass@k — [τ-bench, arXiv 2406.12045](https://arxiv.org/abs/2406.12045)
- Dated leaderboard figure: Claude-3.5-Sonnet (Oct 2024) scored 69.2% pass^1 on retail and 46.0% on airline — [alphaXiv τ-bench](https://alphaxiv.org/benchmarks/sierra/tau-bench)
- A practitioner blog argues single-attempt benchmark scores overestimate production reliability (non-peer-reviewed) — [Splunk: Evaluating AI agents on tool calling](https://www.splunk.com/en_us/blog/artificial-intelligence/agent-evaluation-tool-calling-planning.html)
- A 2026 paper audits noise floors in agent benchmarks (title only seen; not read) — [arXiv 2608.22331](https://arxiv.org/pdf/2608.22331)
- OWASP: damaging actions can result from "unexpected, ambiguous or manipulated outputs," including hallucination and prompt injection — [OWASP LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- The MCP spec has tool execution errors return `isError: true` with actionable feedback "that language models can use to self-correct and retry", which implies errors are expected and must be designed for — [MCP spec: Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

### Inferences
- Set expectations as "zero **unreviewed** errors reach the ledger", not "the model never errs". The LLM is a drafting assistant; the ERP's deterministic rules and a human approver are the control.
- Model reliability decays with task length and repetition (pass^k). Keep each agent action short and single-purpose: one document per approval, no long autonomous chains.
- Measure it: build an internal eval set of Arabic and English prompts mapped to expected tool calls and arguments. Track pass^k per model and provider before enabling any model in production, and re-run on model upgrades.
- Prefer structured arguments validated with JSON Schema/Zod, enum-constrained account codes or IDs resolved by lookup tools, and server-side recomputation of totals and taxes. Never trust model-computed amounts.

### Gaps
- No 2026 τ-bench, τ²-bench or BFCL (Berkeley Function Calling Leaderboard) figures for current models were retrieved; the latest numbers here are from 2024.
- No study specific to accounting or ERP tool-calling accuracy was found.
