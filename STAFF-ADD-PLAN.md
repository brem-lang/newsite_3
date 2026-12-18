# Adding staff — plan

Status: **built 2026-12-18**, uncommitted, not deployed, not browser-tested.

## Decisions (owner, 2026-12-18)

| # | Question | Decision |
|---|---|---|
| 1 | Ways to add | **Manual only.** The super admin sets a password; no email is sent and no verification is needed. The email invitation was removed. |
| 2 | Who can add staff | **Super admin only.** |
| 3 | Change password on first sign-in | **Yes, ticked by default** (a checkbox the super admin can untick). |

## How it works

1. Admin → Staff → **Add staff**: full name, email, role, password (type it or **Generate**), and "Ask them to change it when they first sign in" (ticked).
2. The server (`addStaff`) creates the account with `email_confirm: true`, so it's usable at once. It's made staff with the role and the name saved, and `must_change_password` is set when the box is ticked.
3. The dialog shows the sign-in link, email and password **once**, with **Copy details**. Closing the dialog forgets them.
4. The new staff member signs in at `/admin`. While `must_change_password` is true they see only **Choose your own password**: current password, new one, confirm, and Sign out. After saving, the normal admin panel loads.

Existing email:
- already staff → refused ("use Set password on their row");
- confirmed customer with no bids, wallet history or seats → converted to staff, and the password replaced;
- customer with history, or an unfinished sign-up → refused.

**Set password** on a staff row has the same "change on next sign-in" checkbox (ticked). On an old, never-accepted invitation it reads **Set password to activate**: it confirms the email and makes the account usable.

## Security

- **Super admin only:** the api checks `is_super`. The `addStaff` capability key is `users.invite`, but the handler refuses anyone who isn't a super admin.
- **Rate limit:** 20 adds per super admin per hour (counted from `activity_logs`).
- **The forced change can't be skipped:**
  - **Database:** `has_role(…,'admin')` is false while `must_change_password` is true. That turns off every staff right: row policies, storage policies, `staff_can`, `has_admin_capability`.
  - **API:** every admin action returns `password_change_required` (403), except `changeOwnPassword`.
  - **Flag protection:** a trigger (`protect_must_change_password`) stops any browser session from setting or clearing the flag. Only the api function (service role) can.
- **`changeOwnPassword`:**
  - checks the current password against GoTrue with a throwaway session, which it then signs out;
  - requires 8–72 characters, not the email, and different from the current password.
  - Wrong-password errors use status 400, not 401, so the client doesn't refresh and retry.
- **No secrets in logs:** passwords are never logged or stored; the activity log has `staff_added`, `user_password_set` and `staff_password_changed`, with the email and role only.
- **Super admins are never flagged.**

## Files

| File | Change |
|---|---|
| `supabase/migrations/20261229000000_staff_add_manual.sql` (new) | `profiles.must_change_password`; `protect_must_change_password` trigger; `has_role` and `my_staff_access` replaced (the latter returns `must_change_password: true` with no capabilities) |
| `supabase/functions/api/handlers.ts` | `inviteUser` replaced by `addStaff`; new `changeOwnPassword` and `passwordWorks`; `setUserPassword` takes `force_change` and confirms the email for staff; dispatcher blocks admin actions while a change is due |
| `src/components/admin/AddStaffDialog.jsx` (new) | Add staff form and the one-time sign-in details |
| `src/components/admin/ForcePasswordChange.jsx` (new) | First sign-in "Choose your own password" screen |
| `src/components/AdminGate.jsx` | Shows that screen while `caps.must_change_password` |
| `src/components/admin/AdminStaff.jsx` | Add staff button and dialog; invite/resend removed; new status "Must set password"; Set password on old invitations |
| `src/components/admin/SetPasswordDialog.jsx` | `staff` prop with the checkbox, `onSaved`, `generatePassword` exported |
| `src/api/base44Client.ts` | Unused `base44.users.inviteUser` removed |
| `src/lib/i18n.jsx` | `t.admin.staff.add`, `t.admin.staff.firstSignIn`, new states |

**Deploy order:** migration → edge function → front end. The functions service needs `SUPABASE_ANON_KEY` in its env (standard in the self-hosted compose). Without it, `changeOwnPassword` answers "password check isn't available".

## Known limits

- The email is never verified, so a typo isn't caught and "Forgot password" won't reach them. Staff names can be edited, but not emails, so fix a typo by deleting that account and adding it again.
- Staff accounts still have only a password (no 2FA).

## Acceptance checklist

- [ ] Add staff with the box ticked: no email is sent; sign-in works; only the "Choose your own password" screen shows; after saving, the panel loads with only that role's sections.
- [ ] Before changing the password, admin API calls return `password_change_required` and direct table reads return nothing staff-only.
- [ ] Add staff with the box unticked: the password works as is.
- [ ] A wrong current password on the first-sign-in screen shows "The current password is wrong".
- [ ] A new password that's the same as the given one is refused.
- [ ] An email already on staff is refused; a customer with history is refused.
- [ ] Set password on a staff row with the box ticked puts them back on the forced screen at their next page load.
- [ ] An old "Invited" row → Set password to activate → it can sign in.
- [ ] A non-super-admin gets 403 from `addStaff`.
- [ ] Passwords don't appear in the activity log.
