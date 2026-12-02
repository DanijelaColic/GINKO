# Ginko handoff — 2026-12-02

Sigurnosni checkpoint prije gašenja laptopa. **Bez mergea / deploya / produkcijskih migracija / live refundova.**

## Worktree mapa (jedan repo)

| Worktree | Branch | Remote tip | Napomena |
|---|---|---|---|
| `/home/orisnik/Ginko` | `feature/payment-hold-release` | sync `e6184562` | WIP spašen na `backup/ginko-wip-2026-12-02` |
| `/home/orisnik/Ginko-SEO` | `seo-preview` | sync | clean |
| `/home/orisnik/Ginko-Saferpay` | `feature/booking-overlap-exclusion` | sync `78fb704f` | WIP spašen na `backup/saferpay-wip-2026-12-02` |
| `/home/orisnik/Ginko-outbound-cancel` | `feature/myrent-outbound-cancel` | sync `3773af7a` | pushano večeras |
| `/home/orisnik/Ginko-payment-sync` | `feature/myrent-payment-sync-final` | sync `a90fa7f7` | clean; 022 na produ |
| `/home/orisnik/Ginko-saferpay-refund-claim` | `feature/saferpay-refund-claim` | sync `174a4c03` | PR #2 |

## Današnji napredak

### Saferpay refund claim (PR #2)
- Branch: `feature/saferpay-refund-claim`
- Commits: claim-before-HTTP ledger (`024`), unit/PGlite testovi, APPLY_EDITOR + verify + preflight + backup helper
- PR: https://github.com/DanijelaColic/GINKO/pull/2
- Embedded Postgres concurrency: **8/8 OK**
- Produkcijski RO preflight (REST): `saferpay_refund_operations` **ne postoji**; `payment_*` + `provider_*` + 022 objekti postoje; 023 outbound **nema**
- Bugbot High (ne Critical): `settleLateMoney` i dalje zove Refund **bez** 024 claima — zakrpa prije/uz app deploy
- **024 APPLY na produ još nije napravljen** (čeka backup potvrdu + SQL Editor korake)

### MyRent outbound cancel
- Pushano na `origin/feature/myrent-outbound-cancel` (`3773af7a`)
- Live HTTP blokiran (`METHOD=unconfirmed`); gateovi zatvoreni
- Migracija `023_myrent_outbound_cancel_sync.sql` samo u branchu — nije na produ

### MyRent payment sync
- Na `origin/main` via PR #1; worktree `Ginko-payment-sync` clean
- Gateovi zatvoreni; oneshot 21 EUR live_ok ranije

### Ostalo
- Lokalni `main` divergira (`dc325662` ahead 1 / behind 13) — sadržaj već na `origin/main` pod drugim SHA; **ne dirati**
- Dumpovi / `.env.local` ostaju **samo lokalno** (gitignored)

## Sigurnosni backup branchevi (ovaj checkpoint)

| Branch | Sadržaj |
|---|---|
| `backup/ginko-wip-2026-12-02` | 21 WIP iz `Ginko/`: booking-overlap + SEO draft + admin booking diffs (+ ovaj HANDOFF). Isključeno: `.tmp-hero.webp`, `.code-workspace`, `.env*`, dumpovi |
| `backup/saferpay-wip-2026-12-02` | `PROJECT_STATUS.md` + `021_booking_overlap_exclusion_apply.sql` |

Feature branchevi **nisu** mergeani ni premješteni; WIP je i dalje u radnim direktorijima.

## Plan za sutra (redoslijed)

1. **024 produkcija (SQL only, bez merge/deploy)**
   - Potvrdi lokalni dump: `Ginko-saferpay-refund-claim/supabase/scripts/backups/ginko-public-20261202-223915.dump` (`pg_restore -l`)
   - SQL Editor: `024_saferpay_refund_claim_preflight_readonly.sql`
   - SQL Editor: `024_saferpay_refund_claim_APPLY_EDITOR.sql`
   - SQL Editor: `024_saferpay_refund_claim_verify_readonly.sql`
2. **PR #2** — review; zakrpa `settleLateMoney` claim path prije app deploya
3. **Merge/deploy app** tek nakon 024 + settleLateMoney fix (zasebno odobrenje)
4. **Tek onda** kontrolirani Saferpay partial refund (npr. 10.50 €) — eksplicitna dozvola; bez auto-retry
5. **WIP triage**
   - Razdijeli `backup/ginko-wip-2026-12-02` na prave feature brancheve (overlap vs SEO vs payment-hold)
   - Isto za Saferpay backup datoteke
6. **Outbound cancel** — ostaje gated; bez live MyRent cancel dok semantika nije potvrđena
7. MyRent gateovi ostaju zatvoreni dok nije eksplicitno odobreno

## Ne raditi bez odobrenja

- Merge PR #2, Vercel deploy, produkcijski APPLY bez preflight/backup
- Stvarni Saferpay refund / naplata
- Trajne ENV / MyRent gate promjene
- `git reset --hard`, brisanje worktreeova, force push na `main`
