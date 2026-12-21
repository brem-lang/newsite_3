
Findings

Medium

1. No CAPTCHA / bot protection on auth (email/SMS bombing, mass signups)

- VITE_SUPABASE_PUBLISHABLE_KEY is in the JS bundle (eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk0NjY5Nzk4LCJleHAiOjIxMTAwMjk3OTh9.yOqJWPpDmwgI0Egk8_SSga9ZXF3DE0pyfa1hWAg9Mlo) and points to self-hosted Supabase at https://bidkita.com/auth/v1.
- Signup with email + password issues an OTP email immediately, with no Turnstile/hCaptcha (captcha absent from /auth/v1/settings).
- In testing, 5 rapid signups all returned 200 → any script can create unlimited accounts and trigger unlimited verification emails.
- Bonus: the publishable key is not a real JWT — it's a placeholder used for only the apikey header. /rest/v1/ and /auth/v1/user reject it as a bearer token, so the API works only via /auth/v1-issued JWTs.

2. Broken/inconsistent email handling — identity confusion

- profiles.email is a writable column, but logins authenticate against auth.users.email.
- Changing profiles.email returns 200 but login still uses the old email, and the new email fails. Users who "change email" will lock themselves out.
- Signup with a confirmed email returns identities: [] (account-enumeration signal) instead of a clean duplicate response.

3. Weak password policy

- GoTrue default only: minimum 6 characters. 1234567 and abcdefgh both signed up fine. No complexity or breach check.

4. Access-Control-Allow-Origin: * on all Supabase endpoints

- Not fatal with Bearer-token auth, but lets any origin read auth/REST responses. See CORS notes below.

5. Missing security headers

- Content-Security-Policy is delivered only as a <meta> tag, not a header (no frame-ancestors/report-uri enforcement; breaks if JS is stripped).
- HSTS is max-age=31536000 with no includeSubDomains and no preload.

Low / Informational

6. Version disclosure gadgetry

- Via: kong/2.8.1 leaked on every /auth, /rest, /storage response (Kong 2.8.x EOL → known CVEs).
- /rest/v1/ exposes the full 39-table PostgREST OpenAPI schema to anyone.
- /auth/v1/health discloses GoTrue v2.186.0.

7. Public bucket + uploads

- auction-images is public (reads fine, 39 objects). Authenticated uploads work but are restrictive:
  - Only raster images accepted — image/svg+xml and text/html are rejected → no stored XSS via storage.
  - Object overwrite is blocked by RLS.
  - Every object is listed via the storage.objects REST API.

8. IDOR is limited

- Authenticated users can read the full auctions table, including cost_price, other_cost, bid_holds, max_submissions*, bid_rate_*, and subscriber_ids. Handy for cartel/margin analysis.
- bids, wallet_transactions, notifications, winner_payments, profiles (by user), user_roles, payment_method_credentials all stay owner-only → no cross-user reads found.
- All RPCs (caller_is_super, bid_window_start, is_confirmed_txn) are locked down (false/404 for anon).
- auction_messages PATCH by another user's id returns [] and author_name spoofing is possible on own rows (minor display-only).

9. Source maps are not shipped (/assets/*.js.map → SPA fallback), so the app JS is not readable server-side.

10. Minor

- HTTP → HTTPS not redirected at the origin (Cloudflare "Always Use HTTPS" is likely off).
- TLS terminated at Cloudflare, so curl --tlsv1.0 succeeds and the origin's TLS config isn't visible (Cloudflare SSL/TLS mode unclear).
- mazady.app is referenced internally but not linked to the deployment.

What works well

- RLS on all 39 tables, correct anon vs authenticated separation, safe views (auctions_public, pages, payment_methods) instead of raw tables.
- GoTrue email confirmation required, rate limiting (429 after ~5 auth attempts), no anonymous users.
- CSP is reasonably tight and sha256-based; X-Frame-Options: DENY.
- No .env, config.toml, .git, or package.json exposure.

Recommended fixes

1. Enable Cloudflare Turnstile on signup/login for bot mitigation.
2. Add a server signup guard (IP + email domain throttle) and an email verification resend limit.
3. Fix the email mismatch: sync profiles.email via a DB trigger/UPDATE auth.users instead of a raw PATCH.
4. Raise password policy to min 8–10 + zxcvbn in Supabase Auth config.
5. Move CSP to a real response header; add frame-ancestors 'none', includeSubDomains, and preload to HSTS.
6. Lock down auctions (or add a filtered view) so regular users don't read _cost, _holds, and subscriber_ids.
7. Bump Kong (>3.x) and GoTrue to current releases.
8. Enable "Always Use HTTPS" and force modern TLS (1.2+) at the edge.
