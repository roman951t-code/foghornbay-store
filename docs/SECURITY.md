# Security and demo boundaries

## Start with the local adapter

`npm run env:init` generates database and authentication secrets in an ignored `.env.local`. It checks Git exclusions and refuses to overwrite an existing file. `npm run env:check` validates both database targets, configuration and private file permissions. Keep secrets, browser profiles and the local inbox out of commits and recordings.

The default `test` provider writes messages to `.local/auth-inbox`. [Development prefill](../src/server/auth/local-code.ts) requires a same-origin request and loopback services. The browser can paste a six-digit code into the shared input. Use synthetic addresses and phone numbers. The demo does not deliver real SMS, charge cards or dispatch packages.

## Identity and data

- [Better Auth](../src/server/auth/create-auth.ts) manages sessions, password sign-in and one-time codes. Google and Resend are optional integrations. Neither is needed for the local walkthrough.
- [Contact changes](../src/server/auth/profile-contact.ts) check a fresh session, the expected owner, a revision and a code. The hosted demo binds a simulated phone identity to the browser. Accounts with a real email address still require email proof for that sign-in.
- [Checkout handlers](../src/server/checkout) verify ownership and current server state. A client-supplied price cannot replace the current quote. [Request windows](../src/server/limits) coordinate throttling across server instances.
- [Routing and response policies](../src/proxy.ts) distinguish public content from private responses. Keep private pages out of shared caches. Verify actual access control separately from indexing directives.

## Limit email use

The [hosted sender](../src/server/limits/auth.ts) reserves up to 60 attempts per 24 hours and 1,800 per 31 days in Production. Preview reserves five and 150. The same windows cover registration, sign-in, recovery and email proof for profile or simulated phone changes. A suppressed or unsuccessful delivery can still consume a reservation. Keep per-client and per-recipient limits in place. Review remaining provider capacity and other senders before enabling delivery. Integration tests use an isolated database and simulated delivery.

## Reviewing a change

Run `npm run verify` with the isolated test service. Check [identity transitions](../tests/integration/identity-flow.test.ts), [shared limits](../tests/integration/shared-limits.test.ts) and [checkout retries](../tests/integration/place-order.test.ts) when changing these boundaries. Report a suspected issue privately to the repository owner with synthetic reproduction steps. Omit credentials, contact details and raw logs.
