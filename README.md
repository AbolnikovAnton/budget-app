# Together (Вместе) — Family Budget PWA

English | [Русская версия](README.ru.md)

**Together** is a shared household expense tracker for planning monthly budgets, managing spending limits, and tracking installment and scheduled payments. It is a responsive, installable Progressive Web App (PWA) that opens from a home-screen icon.

- **[Open the live app](https://family-budget-il.vercel.app/)** — sign in with Google, create your family budget, and synchronize changes.
- **[Explore the interactive demo](https://family-budget-il.vercel.app/demo)** — fictional sample data, no sign-in required, and no server-side saving.

The app supports Russian and English, light and dark themes (dark by default), and uses ILS as the default currency for new budgets. Built with Next.js, TypeScript, Auth.js, MongoDB Atlas, and Vercel.

## Getting started as a user

1. Open the live app and sign in with your Google account.
2. Create your own family workspace, pick the start day of your budget month, and set monthly and category limits.
3. Record expenses, installments and scheduled payments. Invite family members using their Google email addresses and assign appropriate roles.
4. Optionally install the app on your phone and enable offline access on a personal, secured device.

You do not need your own Google Cloud or MongoDB credentials to use the hosted app. If Google restricts sign-in to test accounts, your email must be added to the OAuth test-user list. To run your own deployment, configure your own server-side credentials as described below. Together does not connect to bank accounts or make payments.

## Engineering standard

Before making changes, read the [AI Engineering Handbook](AGENTS.md) and the [requirements and verification map](docs/requirements.md).

## Features

- **Shared budgets:** Google sign-in, separate family workspaces, and switching between multiple family budgets.
- **Expense tracking:** add, edit, and delete expenses with an amount, date, category, payer, author, payment method, and notes.
- **Budget overview:** monthly and per-category limits, totals, and remaining spending allowance.
- **Custom budget cycle:** choose the start day when creating a family or in **Budgets → Budget cycle → Change day**. New budgets default to the 10th.
- **Installments and fixed-term recurring payments:** enter the total, number of payments, and first date; the schedule is calculated automatically.
- **Search and filters:** explore all expenses in the selected period. Source data is loaded page by page; incomplete totals are not displayed.
- **Family roles:** owner, administrator, contributor, and viewer. Contributors can add expenses and edit/delete only their own entries; viewers have read-only access. Owners and administrators manage limits, payment schedules, budget cycles and all expenses. Only owners manage administrator roles.
- **Invitations:** single-use links bound to a Google email address and valid for seven days. The inviter shares the link; the app does not send emails.
- **Access management:** change roles and revoke access without deleting the former member's expense history. Revoking administrator access invalidates their active invitations.
- **Profile editing:** change your display name, crop a square avatar, replace or remove the photo. Images are resized to 160 × 160 pixels and compressed to WebP locally; the original image is not uploaded.
- **Change history:** events are stored in the database; the interface shows the latest 20.
- **Synchronization:** shared data refreshes every 30 seconds while the tab is active and when returning to the window. Concurrent edits are checked for conflicts rather than silently overwriting data.
- **Installable PWA:** launch from an icon and receive new versions without reinstalling.
- **Optional offline mode:** view previously loaded budgets within the offline access window, queue financial changes permitted by your role, and synchronize on reconnect. Sign-in, profiles, invitations and role changes require a connection.
- **Financial write reliability:** stable operation IDs and server receipts prevent duplicate writes on retry after a lost response. Pending synchronization and conflicts are visible.
- **Demo:** explore fictional data at [`/demo`](https://family-budget-il.vercel.app/demo) without authentication or persistent server-side changes.

Income tracking, bank synchronization, receipt handling, indefinite subscriptions, and savings goals are not included in this version.

## Installments and recurring payments

From **Add expense → Payments**, the owner or administrator can select **Pay in installments** instead of the default single payment, enter the total, number of months and first payment date, and preview the schedule. Saving creates one payment plan, not a second ordinary expense. From **Edit expense**, an owner or administrator can also convert a previously recorded expense into installments. The original expense is retained as a soft-deleted record and replaced by one plan in the same transaction; previous budget totals can change. This works with the existing offline queue and retry protections. Contributors retain their existing expense-only permissions.

In **Payments → Add payment**, enter the total amount, number of payments/months, first payment date, category, and payer. For example, **₪3,600 over 12 months** schedules **₪300 per month**. For a fixed payment of ₪100 for six months, enter ₪600 and six payments.

Each scheduled amount is automatically included in **Budget commitments** for its budget period, even if the scheduled date has not arrived. Do not record it again as an ordinary expense. The first date determines the payment day independently of the budget cycle start. After the final payment, scheduled amounts stop.

Amounts are calculated in integer minor currency units. Any division remainder is distributed across the first payments, so the schedule exactly matches the total. A payment scheduled for the 31st falls on the final day of shorter months and returns to the 31st in subsequent months where possible.

A payment card shows the schedule, remaining amount and number of payments based on dates. This is a schedule calculation, **not confirmation of a bank transaction**. Editing the total or dates recalculates past periods, with a warning in the form. Cancelling future payments preserves earlier commitments; it changes the app's accounting only. Cancel the real obligation with the merchant or bank first.

## Browser-side calculations and compact data storage

MongoDB stores one source record per payment schedule: total amount, payment count, first payment date, and relevant attributes. Monthly copies of payments, calculated totals, balances and progress are not written to the database. Each ordinary expense is also a single source record. Separate users, families, memberships, limits, invitations and audit events support shared access.

The browser calculates budget periods, payment schedules, category totals and balances after all family source data is loaded. The API returns expenses in pages of 500 and checks the data revision across pages; if changes occur concurrently, loading is retried. Once loaded, switching budget periods works locally. Authentication, authorization, input validation and transactional writes remain server-side.

This design saves database space but increases transfer volume and browser memory usage as history grows; the app currently loads the full family history. Unless offline access is explicitly enabled, financial data remains in tab memory, and only interface preferences are stored in localStorage. Trusted-device offline mode stores snapshots and the change queue in IndexedDB (see below). Limits are 500 schedules per family and 600 payments per schedule.

## Custom budget month

Choose any start day from 1 to 31. For example, with day 10, the October budget period runs **from October 10 through November 9, inclusive**; the next starts November 10. The actual dates of the selected period are shown.

The transition uses **Asia/Jerusalem** time consistently across members. An open tab switches to the new current period on its next refresh; a deliberately selected past period remains selected. Since date boundaries are calculated in the browser, no scheduled reset job is needed.

Expenses are never deleted when a new period begins: spending is recalculated for the new period. If the new period has no limit yet, it inherits the latest configured previous period's limit and can be edited independently. Existing previous budget records are not rewritten.

For a start day of 29, 30 or 31 which does not exist in a given month, the start shifts to that month's last day. For example, day 31 in February means February 28 or 29.

Owners and administrators can change the start day. Changing it regroups expenses into new period boundaries, including past periods; actual expense records remain intact. Existing families without this setting retain the first-day default until a manager explicitly changes it.

The demo allows trying different period boundaries locally; changes are not saved to a real family.

## Local development

Node.js 22.18+ is required (Node.js 24 LTS also works).

```powershell
npm ci
Copy-Item .env.example .env.local
```

On macOS/Linux, use `cp .env.example .env.local` instead. Populate `.env.local` and run:

```sh
npm run dev
```

Open `http://localhost:3000`. The interface is available at `http://localhost:3000/demo` before Google is configured.

### Importing local Atlas credentials

You can import database connection information from a local env file. `.env.local` is ignored by Git and is not included in the source archive. Replace the path in this example with your own:

```powershell
node scripts/import-atlas.mjs "C:/private/atlas-credentials.env"
```

Only allowed MongoDB fields are imported. The file is not executed, and values are not printed. The script accepts a complete connection URI, placeholders such as `<username>`, `<password>` and `<db_password>`, and references to `${MONGODB_USERNAME}` / `${MONGODB_PASSWORD}`. If the URI does not include credentials, separate username/password values in the file are used.

The script also creates a local `AUTH_SECRET` if none exists. Use a separate persistent production secret in Vercel. Never commit `.env.local` or `atlas-credentials.env`.

## Google Cloud: configuring authentication

For a self-hosted deployment, you need your permanent app URL, an OAuth Client ID and a Client Secret.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select your own project.
2. In **Google Auth Platform**, choose **Get started** if needed. Configure the app name, support email, and contact email in **Branding**.
3. In **Audience**, select **External** for personal Gmail accounts. For initial testing, leave the status **Testing** and add each participant's Google email to **Test users**. **Internal** is only for accounts in the same Google Workspace organization.
4. In **Data Access**, request only `openid`, `email`, and `profile`. Gmail, Drive, contacts and calendar permissions are not needed.
5. In **Clients**, select **Create client**, type **Web application**.
6. Configure **Authorized JavaScript origins**:
   - `http://localhost:3000`
   - `https://your-project.vercel.app` (or your permanent domain)
7. Configure the exact **Authorized redirect URIs**:
   - `http://localhost:3000/api/auth/callback/google`
   - `https://your-project.vercel.app/api/auth/callback/google`
8. Store the Client ID and Client Secret in the server-only variables `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`.

Console labels may differ by language. Use the permanent production domain: arbitrary preview deployment URLs will not automatically match OAuth callbacks. If your domain changes, update the callback and `AUTH_URL`.

The authentication library validates the Google token. User identity is tied to Google's stable `sub`, not the display name or email address. Invitations match the signed-in user's verified email. If a name is unavailable, the part of the email before `@` is displayed.

Official documentation: [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), [Auth.js Google provider](https://authjs.dev/getting-started/providers/google).

## Environment variables

| Variable | Value |
| --- | --- |
| `MONGODB_URI` | Your own Atlas connection URI with database user credentials |
| `MONGODB_DB` | `family_budget` or your chosen separate database |
| `AUTH_SECRET` | Random secret of at least 32 bytes, consistent across production deployments |
| `AUTH_GOOGLE_ID` | Your Google OAuth Client ID |
| `AUTH_GOOGLE_SECRET` | Your Google OAuth Client Secret |
| `AUTH_URL` | Your permanent app URL, e.g. `https://your-budget.vercel.app` |

Generate a new local secret:

```sh
npm run secret:generate
```

These variables are server-only; do not prefix them with `NEXT_PUBLIC_`. Mark secrets, including the database URI, as **Sensitive** for Production/Preview in Vercel.

## Deploying to Vercel

1. Put the code in your own Git repository. Ensure `package.json` and `package-lock.json` are in the project root and that `.env.local` is not committed.
2. In Vercel, choose **Add New → Project** and import the repository. If necessary, set the project's subdirectory as **Root Directory**.
3. Use the **Next.js** framework preset, `npm run build` as the build command, and `npm ci` as the install command. Leave the output directory at its default. Use a supported Node.js 22.18+ or 24 version.
4. Add the six environment variables above in **Settings → Environment Variables** for Production. Match `AUTH_URL` and the Google callback to the permanent domain.
5. Create an Atlas database user with `readWrite` permission scoped to your selected database. The app uses indexes and transactions; use a transaction-capable replica set.
6. Configure **Atlas → Network Access** according to your Vercel network setup. A rule allowing only your home IP will not allow Vercel functions to connect. Use a fixed egress IP if available; consult your chosen platform's networking documentation.
7. Deploy. Redeploy after changing environment variables; older deployments do not receive new values automatically.
8. Sign in with Google, create a test budget and add an expense. Invite a second Google account and verify shared access.

The app uses the Node.js runtime. No separate backend project or `vercel.json` is required. Do not move MongoDB handlers to the Edge runtime.

Official documentation: [Vercel environment variables](https://vercel.com/docs/environment-variables), [MongoDB Atlas connections](https://www.mongodb.com/docs/atlas/connect-to-database-deployment/).

## Verification and project status

The [live app](https://family-budget-il.vercel.app/) is deployed to production. Google sign-in and the Atlas connection were confirmed on December 23, 2026. The December 31 purchase-entry revision passed [GitHub Actions](https://github.com/AbolnikovAnton/budget-app/actions/runs/52962059910). Subsequent changes have their own CI runs.

```sh
npm ci
npm run verify
npx --no-install playwright install chromium
npm run test:a11y
npm run test:client
```

The isolated integration tests require a disposable local MongoDB replica set named `rs0`. Never point the test suite at production. For example, after starting the test replica set (PowerShell):

```powershell
$env:TEST_MONGODB_URI = 'mongodb://127.0.0.1:27017/?replicaSet=rs0'
npm run test:integration
```

See the linked CI run for the complete automated workflow.

- Type checking, production build and 53 automated tests passed, covering money, rounding, payment dates, budget periods, permissions, validation, offline queuing and idempotency.
- 36 automated axe-core accessibility scans in Chromium found no violations; mobile layouts, keyboard interaction and avatar cropping were checked. Automated scans are not WCAG certification. Manual screen-reader and Safari/iOS verification remain open.
- A browser test simulates a lost response and restart, verifying that an expense is not duplicated during recovery.
- Authenticated integration tests using synthetic accounts and a separate MongoDB replica set verified family isolation, four roles, revocation, transactions and duplicate prevention. They do not test Google's OAuth service itself or use real financial data.
- On December 27, 2026, `npm audit --omit=dev` reported zero known dependency vulnerabilities in the deployed lockfile. This does not guarantee the absence of all security risks.
- Secrets are checked separately; unknown permissions are rejected, and family data access is enforced server-side. Remaining limitations are documented below and in the [requirements map](docs/requirements.md).

## Project structure

- `app/` — Next.js pages and server routes.
- `auth.ts` — Google authentication and Auth.js server sessions.
- `lib/db.ts` — shared MongoDB connection and indexes.
- `lib/service.ts` — membership checks, operations and transactions.
- `lib/domain.ts` — data models, money and role rules.
- `lib/calculators.ts` — browser-side period, installment and total calculations.
- `lib/i18n.ts` — Russian and English messages.
- `components/budget-app.tsx` — main UI and forms.
- `components/payment-plans.tsx`, `components/plan-fields.tsx` — payment cards, schedules and forms.
- `scripts/` — local credential import and database verification.
- `tests/` — critical business and reliability rule tests.

Dependency versions are locked in `package-lock.json`. The stack uses Next.js 16 and Auth.js v5 (a pinned beta of `next-auth`). Re-test Google sign-in when updating them.

The API validates identity and family membership on the server, and performs mutations within MongoDB transactions. Role changes are serialized with expense writes. The server does not trust authorship supplied by the client. Invitations are stored as SHA-256 token hashes. Expenses are soft-deleted with an audit event. Monetary values are stored in integer minor units.

### After deploying your own instance

Test two separate Google accounts: a contributor must not edit another member's expense or change payment schedules; a viewer must not add expenses. Revoke an account and confirm the subsequent server operation is rejected. Plan Atlas backups before entering real family data.

## Installation and offline mode (PWA)

In Chrome on Android, open the [app](https://family-budget-il.vercel.app/) and select **Install app** or **Add to Home screen**. In Safari on iOS, use **Share → Add to Home Screen**. The installed app opens without the usual browser address bar; the latest shell activates after old app windows are closed. No reinstallation is necessary.

After signing in with Google, choose **Enable offline** only on a personal, secured device. IndexedDB stores loaded budget snapshots and an account-bound change queue. Access without fresh sign-in verification has a seven-day UI limit; this is not a cryptographic lock. Data is not separately encrypted by the application. Remote revocation is detected on reconnect and cannot immediately remove a disconnected local copy. Signing out or disabling offline mode requires resolving outstanding changes. If family access is lost, its snapshot is removed after the next successful authorization check. Queued changes cannot be transferred to another account.

Offline support includes viewing previously loaded budgets and creating, editing and deleting expenses according to role; owners and administrators can also edit limits, payment plans and the cycle start day. Signing in, creating families, managing invitations/roles, profiles and photos requires internet access. Local totals recalculate immediately and queued changes are clearly marked.

The server checks identity, permission and record revisions and writes an operation receipt in the same transaction as its mutation. Retrying after a lost response does not duplicate a committed operation. A conflict does not overwrite the server record; rejected changes may be reviewed and removed from the queue, then entered again.

On reconnect, the app automatically sends its queue. Where Background Sync is supported, delivery may occur even with the window closed; elsewhere the queue is sent when the app opens, regains focus or reconnects. Browsers may clear local data if the app is removed or storage is low. Do not clear app storage while unsynchronized records exist. Original synced data resides in MongoDB; the local copy is not a backup. The service worker caches only the public shell and static resources, not API responses, OAuth or photos.

## Browser support and accessibility

Target modern Chromium/Edge/Chrome on Android, Safari on iOS, and Firefox with fetch, IndexedDB, native HTML dialogs and Web Crypto. There is an AbortController fallback for older browsers without AbortSignal.timeout; IDs use secure Web Crypto. If JavaScript is disabled, the app explains the requirement. Background Sync is progressive enhancement rather than a dependency. Foreground synchronization works when opening the app. Manual Safari/iOS and screen-reader checks remain to be completed; compatibility with all legacy browsers is not promised.

The Manrope font is self-hosted under the SIL Open Font License 1.1 ([license](public/fonts/OFL-Manrope.txt)); the app does not contact Google Fonts and caches the font with public resources. Content Security Policy limits sources to the app's origin and blocks frames and objects. Inline scripts/styles remain permitted for Next.js/PWA compatibility; a stricter nonce/hash policy requires separate verification.

### Financial write recovery after a lost response

Every financial mutation, including online writes without trusted-device offline storage, requires a stable operation ID. If the result is unknown, the browser atomically stores only the opaque ID and last attempt time per account in a separate IndexedDB store. Amounts, titles, paths and original records are not stored in this marker.

The lock survives closing the tab and signing in again within the same browser unless its storage is cleared. Checking the server receipt or retrying the original operation with the same ID does not create a duplicate. If the original operation is lost and no receipt is found, manual unlocking after 90 seconds requires reviewing history and explicit confirmation: a missing receipt does not prove the mutation did not happen. Trusted-device offline mode is required to preserve the full draft after device closure. Old app windows without operation IDs are rejected by the server; close and reopen the PWA with internet access without clearing its data.
