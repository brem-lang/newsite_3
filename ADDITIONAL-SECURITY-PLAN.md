# Additional security findings: implementation plan

Source: `additional-security.md`. Checked 2026-12-21 against the code and, with a few read-only requests, the live site. Nothing here is built yet.

**Who:** 🧑‍💻 = code in this repo · 🖥 = server or Cloudflare setting (owner)

## 1. What the check found

| # | Finding | Verdict | Action |
|---|---|---|---|
| 1 | No CAPTCHA, mass sign-ups | **Real.** Only `/auth/v1/token` has a Cloudflare limit. Worse than reported: GoTrue's documented limit is 100 emails an hour for the whole site, so one script can use it up and **block every real sign-up**. | Phases 1, 4 |
| 1b | "Publishable key is not a real JWT" | **Wrong.** It decodes to a normal Supabase `anon` JWT. `/auth/v1/user` rejects it because it belongs to no user. It is meant to be public. | None, no rotation |
| 2 | `profiles.email` is writable | **Real.** `protect_profile_columns` doesn't cover `email`. No page lets a member change it, so nobody gets locked out through the site. The actual risk is a direct API call: winner, payment and announcement emails go to `profiles.email`, so a member could point them at a stranger, or take an address and block Add staff. | Phase 2 |
| 2b | Duplicate sign-up returns `identities: []` | GoTrue's normal behaviour. `Register` turns it into "An account with this email already exists". | Accept; rate limits stop bulk checks |
| 3 | 6-character passwords | **Real.** Register and Reset have no rule. Staff forms and the `api` function use 8. | Phase 3 |
| 4 | CORS `*` | Low. The site calls its own origin and uses bearer tokens, not cookies. | Phase 6 |
| 5 | CSP only in a `<meta>` tag, weak HSTS | Low. The meta policy is enforced, and `X-Frame-Options: DENY` already stops framing. | Phase 1 |
| 6 | Version and schema disclosure | Real, low. `Via: kong/2.8.1` confirmed live. | Phases 1, 6 |
| 7 | Public image bucket | Reading is intended. The current policy allows uploads by staff only, so "authenticated uploads work" needs a re-test **with a member account**. | Phase 7 |
| 8 | Members can read `cost_price`, `other_cost`, `subscriber_ids`, limits | **Real.** Signed-in users read the base table (`base44Client.ts:200`). | Phase 5 |
| 8b | Chat `author_name` can be spoofed | **Real.** The browser sends the name. It also falls back to the member's **email address**, visible to the whole room. | Phase 2 |
| 10 | HTTP isn't redirected, TLS 1.0 accepted | **Real**, both confirmed live. | Phase 1 |
| 10b | `mazady.app` mentioned | Not in the app code; it is a value in `site_settings`. | Owner: Admin → Settings |

**Found along the way**
- **Payment gateway secrets are still readable in the browser.** `AdminPaymentMethods.jsx:83` loads `secret_key` back into the form for any staff with `payments.approve`. This comes from the earlier assessment, isn't fixed, and matters more than most items above. It is phase 2, item 3.
- `https://www.bidkita.com` returns Cloudflare error **525** (no valid TLS between Cloudflare and the server).
- `bidkita.ph` dropped the connection in my checks, but `supabase/README.md` still tells you to use it for `SITE_URL` and the email templates. If the server uses those values, templates may not load and codes would be missing from emails. Check that both use `https://bidkita.com`.

## 2. Phases

### Phase 1: server and Cloudflare settings 🖥 (no code, do now)

1. **Always Use HTTPS: on. Minimum TLS version: 1.2.** SSL mode: **Full (strict)**, after confirming the origin certificate is valid.
2. **Widen the rate limit** beyond `/auth/v1/token` to `/auth/v1/signup`, `/recover`, `/resend`, `/otp` and `/verify`. If the Cloudflare plan allows only one rule, extend the existing rule's expression with these paths.
   - Don't go too tight: many mobile users share one IP address. Start near 10 per 10 minutes, or the closest your plan offers.
3. **Close the way around Cloudflare.** The server IP and old cPanel hostname still reach `/auth/v1` directly, skipping every rule above. Allow only Cloudflare's IP ranges to the proxied Supabase paths in `zz_supabase_proxy.conf`.
   - Until this is done, `cf-connecting-ip` can also be faked, and the `api` function uses it for its anti-collusion checks.
4. **`.htaccess`:** add `Header always set Content-Security-Policy "frame-ancestors 'none'"`. It works alongside the meta policy. The full policy stays in the meta tag because its script hashes change with the build.
5. **HSTS:** fix `www` first, then check every subdomain serves HTTPS, then add `includeSubDomains`. Leave `preload` for later; it takes months to undo.
6. **Hide versions and schema:** `KONG_HEADERS=off` on Kong and `PGRST_OPENAPI_MODE=disabled` on PostgREST. Check Admin → System still shows healthy.

### Phase 2: identity and secrets 🧑‍💻 (one migration + `api` function + front end)

1. **Email always follows the login account.**
   - New trigger on `profiles` (insert and update): for browser requests, `new.email` is always taken from `auth.users`. A separate trigger, so it also covers super admins, whom `protect_profile_columns` skips.
   - New trigger on `auth.users`, after an email change: copy it to `profiles.email`. GoTrue only changes it after confirmation.
   - Before running, list mismatches, then correct them:
     ```sql
     select p.id, p.email as profile_email, u.email as login_email
       from public.profiles p join auth.users u on u.id = p.id
      where lower(p.email) is distinct from lower(u.email);
     ```
2. **Chat names set by the database.** A `before insert` trigger on `auction_messages` sets `author_name` from the member's profile, or "Member" if empty. Never the email. Replace old rows whose name contains `@`.
3. **Payment secrets write-only.** *(Built 2026-12-21, not deployed. Super admins only. Also closes `api_keys` to the browser.)* New super-admin action `setPaymentCredential` in the `api` function, plus a status action returning only "set / not set" and the last 4 characters. The form stops loading the secret. Then drop the table's policy and revoke it from `authenticated`.
   - Deploy in order: function, front end, then the revoke.
4. **Length limits** in `handle_new_user` (names 100, phone 40, country 80). Today a direct API call can store any length.

### Phase 3: password rule 🧑‍💻 + 🖥

Proposed rule: **10 to 72 characters, with a letter and a number, and not found in known breaches.** GoTrue has no zxcvbn setting, as the report suggests; its breached-password check does the more useful half of that job.

1. One shared `src/lib/passwordRule.js` with a live hint, used in Register, Reset password, Change password, Force password change, Set password and Add staff.
2. The same rule in `handlers.ts` (`checkNewPassword` and `setUserPassword`, both 8 today). `generatePassword()` must always include a digit; today it can miss one.
3. Server: `GOTRUE_PASSWORD_MIN_LENGTH=10`, `GOTRUE_PASSWORD_REQUIRED_CHARACTERS=<letters>:<digits>`, `GOTRUE_PASSWORD_HIBP_ENABLED=true`.

Ship the front end and function first, then the server settings. Existing passwords should keep working until they are changed; confirm with a test account.

### Phase 4: Turnstile and sign-up guard 🧑‍💻 + 🖥

**GoTrue's captcha switch covers every auth endpoint at once.** Turning it on for sign-up also turns it on for login, password reset and resend. Any form that doesn't send a token stops working.

1. Shared `Turnstile` component. Tokens work once, so it resets after every attempt. Without a site key it renders nothing, so local development keeps working.
2. Pass `captchaToken` in all of these:

   | Where | Call |
   |---|---|
   | Register | `signUp` |
   | Login | `signInWithPassword` |
   | Admin login | `signInWithPassword` |
   | Forgot password | `resetPasswordForEmail` |
   | Verify email → Resend | `resend` |
   | Change password | `signInWithPassword` (checks the current password) |

3. **`passwordWorks()` in `handlers.ts:2412` signs in from the server and can't solve a captcha.** Left alone, every new staff member would be stuck at the forced password change. Send the service-role key as the bearer token, which GoTrue should exempt from captcha; prove this on staging first.
4. `scripts/csp.mjs`: add `https://challenges.cloudflare.com` to `script-src` and `frame-src` (now `'none'`).
5. Go live: deploy the site and function first. Then set `GOTRUE_SECURITY_CAPTCHA_ENABLED=true`, `_PROVIDER=turnstile` and `_SECRET`. **Rollback:** set `ENABLED=false` and restart `auth`.
6. **Sign-up guard** (second layer): GoTrue's *before user created* hook, as a Postgres function like the login lockout. Limits per IP (10 an hour to start) and per email domain, exempting large providers such as Gmail, and blocks a short list of disposable domains.
   - It needs the visitor's real IP, so phase 1 item 3 comes first. If GoTrue sees one proxy address for everyone, this would block all sign-ups. Log only for a day before enforcing.
   - Check Add staff and test-mode players still work.
7. Resend limit: GoTrue already has a per-address wait between emails. Confirm `GOTRUE_SMTP_MAX_FREQUENCY` is 60s or more.

### Phase 5: hide private auction columns 🧑‍💻 (highest chance of breaking pages)

> **Built 2026-12-22, not deployed.** Differs from the plan below: `winner_id` and `highest_bidder_id` are hidden too (own id, or zeros for "someone else"), as the security report asks. Deploy order: `supabase/README.md`, "Who can read auctions".

Staff and members share one database role, and `select *` fails outright once any column is hidden. So reads move to two views, which leaves the ~20 screens using `subscriber_ids` mostly unchanged.

| View | Who | Contents |
|---|---|---|
| `auctions_public` (exists) | Signed out | As today |
| `auctions_member` (new) | Signed in | No costs or internal limits. `subscriber_ids` holds **only the caller's own id**, plus blanks so seat counts still work |
| `auctions_staff` (new) | `/admin` | Every column, only if `has_role(auth.uid(), 'admin')` |

1. Migration A: create both views.
   - **Then `revoke all … from anon, authenticated` and `grant select` only.** Supabase grants full access to new views by default, and an owner-rights view skips row security, so without this members could **edit auctions** through it.
2. `base44Client.ts`:
   - `source()` picks the view by area.
   - `create()` and `update()` return only `id`, then re-read through the view; returning the whole row would now fail.
   - Realtime rows no longer carry `subscriber_ids`. Rebuild it from `subscriber_count` and keep the caller's own id, or seat counts freeze in the auction room and on Live.
3. Move the chat read policy to a `security definer` helper, `is_auction_participant(id)`. It reads `subscriber_ids` directly and would **break chat for every member** after the revoke.
4. Deploy the front end, then Migration B: revoke `select` on `auctions` from `authenticated` and grant back only the safe columns. Realtime needs those, and respects the hidden ones.
   - Members with an old tab open will see errors until they reload, so run B at a quiet time.
5. `winner_id` and `highest_bidder_id` stay visible. Pages need them for "you won" and "you were outbid", and members can't read other profiles.

### Phase 6: upgrades and CORS 🖥

1. **Back up, then move to the versions in the current official Supabase Docker release**, as a set and on staging first. Don't jump Kong alone: from 2.8 to 3.x, the config format and path matching change, and a mistake takes the whole API down.
2. Limit Kong's CORS plugin to the site's own origins, and do the same in `functions/api/index.ts` (🧑‍💻).

### Phase 7: verify

- [ ] Member: `PATCH profiles` with a new `email` → unchanged.
- [ ] Member: `select=cost_price` on `auctions` → refused; `auctions_member` shows no one else's id; `PATCH auctions_staff` and `auctions_member` → refused.
- [ ] Member: chat message with a fake `author_name` → real name shown.
- [ ] Member: image upload to `auction-images` → refused.
- [ ] Staff with `payments.approve`: `payment_method_credentials` → refused; gateway top-up still works.
- [ ] Passwords `1234567` and `abcdefghij` → refused by the form and by a direct API call.
- [ ] Sign-up without a captcha token → refused. Register, Login, Admin login, Forgot, Resend, Change password and forced staff change → all work.
- [ ] Join, bid, chat, seat count, outbid alert, winner screen, Admin Live, Revenue, P&L, auction create/edit → all work after phase 5.
- [ ] `http://` redirects; TLS 1.0 and 1.1 refused; no `Via: kong` header; server IP refuses `/auth/v1`.

## 3. Order

| Phase | Priority | Size | Risk |
|---|---|---|---|
| 1 Server settings | Now | Small | Low; item 3 needs care |
| 2 Identity and secrets | Now | Medium | Low |
| 3 Password rule | Next | Small | Low |
| 4 Turnstile and guard | Next | Medium | Medium: can block all logins if misordered |
| 5 Auction columns | After 4 | Large | High: touches every auction page |
| 6 Upgrades, CORS | Planned window | Medium | High for Kong |
| 7 Verify | After each phase | Small | None |

## 4. Decisions for the owner

1. **Password rule:** 10+ characters, a letter and a number, breach check? *(Recommended.)*
2. **Turnstile on every login**, not only Register? GoTrue doesn't allow one without the other. *(Recommended; most people see no puzzle.)*
3. **Payment secrets:** may only super admins change them? *(Recommended.)*
4. **Staging:** is there a copy of the server to test phases 4 to 6? If not, they need a quiet window and a tested backup.
