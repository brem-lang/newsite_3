-- Proof-of-payment images for manual top-ups (TOPUP-PROOF-PLAN.md).
--
-- Two images per manual top-up, both in the private bucket "topup-proofs":
--   proof_path           the member's payment screenshot, attached when they submit
--                        ({user_id}/{uuid}.{ext})
--   received_proof_path  staff's screenshot of the payment they received, attached when
--                        they approve (staff/{transaction_id}/{uuid}.{ext})
-- The bucket has NO storage.objects policies: only the service role (the api edge
-- function) can read or write it. Uploads use server-issued signed upload URLs and
-- viewing uses 5-minute signed URLs, so nothing in it is ever public.

/* 1. Private bucket --------------------------------------------------------------------- */
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('topup-proofs', 'topup-proofs', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

/* 2. Columns ---------------------------------------------------------------------------- */
alter table public.wallet_transactions
  add column if not exists proof_path text,
  add column if not exists proof_sha256 text,
  add column if not exists proof_uploaded_at timestamptz,
  add column if not exists received_proof_path text,
  add column if not exists received_proof_sha256 text,
  add column if not exists received_proof_by uuid,
  add column if not exists received_proof_at timestamptz,
  add column if not exists proofs_purged_at timestamptz;

create unique index if not exists wallet_txn_proof_path_uniq
  on public.wallet_transactions (proof_path) where proof_path is not null;
create unique index if not exists wallet_txn_received_proof_path_uniq
  on public.wallet_transactions (received_proof_path) where received_proof_path is not null;
-- Duplicate-screenshot warnings for staff.
create index if not exists wallet_txn_proof_sha_idx
  on public.wallet_transactions (proof_sha256) where proof_sha256 is not null;
-- Duplicate-reference warnings for staff.
create index if not exists wallet_txn_topup_reference_idx
  on public.wallet_transactions (lower(reference)) where type = 'topup' and coalesce(reference, '') <> '';

/* 3. Ledger guard: proofs are part of the record ------------------------------------------
   A proof column may only be filled (NULL -> value) while the row is still pending, i.e.
   at insert (member) or in the approving update (staff). After that it never changes. */
create or replace function public.wallet_ledger_append_only()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('bidkita.ledger_override', true), '') = 'on' then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    if old.is_test then return old; end if;
    raise exception 'ledger_append_only: wallet transactions cannot be deleted (%). Add an adjustment instead.', old.id
      using errcode = 'insufficient_privilege';
  end if;

  if old.is_test then return new; end if;

  if (new.user_id, new.type, new.amount, new.currency, new.paid_amount, new.paid_currency,
      new.fx_rate, new.fee_amount, new.reference_code, new.auction_id, new.provider_txn_id)
     is distinct from
     (old.user_id, old.type, old.amount, old.currency, old.paid_amount, old.paid_currency,
      old.fx_rate, old.fee_amount, old.reference_code, old.auction_id, old.provider_txn_id) then
    raise exception 'ledger_append_only: amounts of wallet transaction % cannot be changed', old.id
      using errcode = 'insufficient_privilege';
  end if;

  if new.status is distinct from old.status and old.status <> 'pending' then
    raise exception 'ledger_append_only: wallet transaction % is already %', old.id, old.status
      using errcode = 'insufficient_privilege';
  end if;

  if ((new.proof_path, new.proof_sha256) is distinct from (old.proof_path, old.proof_sha256)
        and (old.proof_path is not null or old.status <> 'pending'))
     or ((new.received_proof_path, new.received_proof_sha256, new.received_proof_by)
           is distinct from (old.received_proof_path, old.received_proof_sha256, old.received_proof_by)
        and (old.received_proof_path is not null or old.status <> 'pending')) then
    raise exception 'ledger_append_only: payment proof of wallet transaction % cannot be changed', old.id
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end; $$;

/* 4. Cleanup candidates (service role only) -----------------------------------------------
   orphan:  uploaded more than 24 h ago but never attached to a request
   expired: both images of a decided top-up requested more than 180 days ago */
create or replace function public.topup_proof_cleanup_candidates(_limit int default 200)
returns table (path text, received_path text, transaction_id uuid)
language sql stable security definer set search_path = public, storage as $$
  (select o.name, null::text, null::uuid
     from storage.objects o
    where o.bucket_id = 'topup-proofs'
      and o.created_at < now() - interval '24 hours'
      and not exists (select 1 from public.wallet_transactions w
                       where w.proof_path = o.name or w.received_proof_path = o.name)
    limit _limit)
  union all
  (select w.proof_path, w.received_proof_path, w.id
     from public.wallet_transactions w
    where w.proofs_purged_at is null
      and w.status <> 'pending'
      and w.created_date < now() - interval '180 days'
      and (w.proof_path is not null or w.received_proof_path is not null)
    limit _limit);
$$;
revoke all on function public.topup_proof_cleanup_candidates(int) from public, anon, authenticated;
grant execute on function public.topup_proof_cleanup_candidates(int) to service_role;
