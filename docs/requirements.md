# Requirements and verification map
Stable IDs support traceability. Update this document, README, code and tests together whenever behavior changes. This is a compact map of the agreed existing functionality; README gives full explanation.

| ID | Requirement | Primary verification |
|---|---|---|
| AUTH-01 | Google OAuth requires verified email, provider identity, minimum scopes; private endpoints require session. | auth.ts; API integration and anonymous smoke |
| ACCESS-01 | All access scoped to authenticated family membership; no cross-family reads/writes or access to avatars. | service.ts; isolated database integration |
| ACCESS-02 | Owner/admin manage limits, cycle, payment plans and all expenses; contributor may add/edit/delete own expenses only; viewer reads; only owner manages admin roles. | domain tests; role and negative integration checks |
| ACCESS-03 | Email-bound one-time invitation, expires after 7 days, revokable; revoked users cannot perform further server writes. | service.ts; integration checks |
| MONEY-01 | Integer minimal units and exact deterministic sums, no partial history totals. | domain/installments/cycle tests |
| MONEY-02 | Separate recorded expenses from scheduled obligations; combined amount is budget commitment and never indication of actual bank payment. | calculator tests; UI labels, README |
| MONEY-05 | New purchase entry defaults to one ordinary expense. Owner/admin can select installments, enter the total, count (2–600) and first payment date; save exactly one existing payment plan, never an additional expense. Preview monthly amounts. Owner/admin can explicitly convert an existing ordinary expense into one plan from its edit dialog, preserving original author and retaining the original as soft-deleted history; warn that past period totals change. Conversion, revision check and receipt are atomic, and the offline projection replaces rather than duplicates the expense. Other edits remain ordinary. | browser financial flow, role checks, installment and offline tests, isolated DB conversion and retry tests |
| MONEY-03 | Cycle starts on selected day (clamp in short months), Israel timezone, no deletion of past expenses or budgets. | budget-cycle tests |
| MONEY-04 | Every financial mutation has explicit identity, idempotency and revision checks; ambiguous responses cannot imply success or invite accidental duplicate creation. | offline/online mutation and database integration |
| PWA-01 | Installed app opens via icon, public app shell only caches; updated version activates after old windows close. | pwa-shell tests / browser smoke |
| PWA-02 | Trusted-device offline snapshot/queue is account-bound, refreshes on reconnect and handles conflicts; cached data accessible locally and revocation checked on reconnect (not retroactively while offline). | offline tests / browser offline flow |
| PWA-03 | Offline financial writes supported within role; Google access, profiles and role/invitation management require network. | offline tests / role matrix |
| PROFILE-01 | Self-edit name and square crop photo; compact 160x160 WebP, server checks and normalization; unrelated users can't access avatar. | avatar tests / profile browser dialog |
| SEC-01 | Secrets server-only, same-origin requests, strict runtime input/output validation, fail closed, limited request size, safe errors, dependency review. | API regression tests, npm audit, source review |
| A11Y-01 | Semantic native UI, responsive reflow, keyboard focus/escape, accessible names, adequate contrast, reduced motion and no misleading fallback. | automated browser axe, keyboard checks; manual AT required |
| I18N-01 | RU/EN language, explicit html lang, localized numbers/dates/messages. | browser language switch and locale checks |
| ENG-01–08 | All code follows repository AI Engineering Handbook. | independent review, CI, deployment verification |

## Known limitations / follow-up
- Full WCAG conformance requires manual screen-reader, zoom and additional browser checks, beyond automated axe.
- Offline data remains sensitive and readable in browser storage by someone with sufficient device access. The seven-day window and reconnect checks are not cryptographic encryption. Enabling PIN-based encryption requires a separate UX and background-sync design decision.
- Free Atlas/Vercel uses password-authenticated database access over public networks, not a private connection. Do not modify network settings or pay for static egress without owner approval.
- Production Google sign-in has been user-verified. Integration tests with a disposable Mongo replica set and synthetic sessions test server authorization, not Google's OAuth service itself.
- No banking integration; all recorded expenses are manual input and scheduled payments are modeled obligations, not verified bank debits.
