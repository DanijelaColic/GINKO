# Ginko status — 2026-11-27

Bez lozinki, ključeva i podataka gostiju. Worktree `~/Ginko-Saferpay`.

## Sada

- Produkcija: `https://ginko-tau.vercel.app`
- Deployment `dpl_4YMzSYpjkHoheUUzsDQKiNDrGp9D`, Ready, 16:04 CET
- Git SHA `d117bcd054a5d5bd485dae465e345d37a92d7966`, GitHub `DanijelaColic/GINKO`, grana `main`
- `origin/main` je taj SHA. Push na `main` sam pokreće Vercel. Ručni `vercel --prod` nije korišten.
- Ovaj worktree je na `feature/booking-overlap-exclusion`, isti SHA. Praćene datoteke su čiste.
- Lokalni `main` je drugi commit, `dc325662` (MyRent `payment_add` + migracija 018). Nije na remoteu i nije u produkciji. `git merge --ff-only` na njega pada.
- `~/Ginko` je `e6184562` (`feature/payment-hold-release`). `~/Ginko-SEO` je `seo-preview`. Ne dirati.

## Završeno

- Fast-forward `origin/main` `14746283..d117bcd0`, bez forcea.
- Migracije 016, 017, 019, 020 i 021 su `applied`. 021 se ne ponavlja. 018 se ne izvršava.
- Rezervacije: pending 0, confirmed 1, cancelled 9, aktivna preklapanja 0.
- Supabase cron ostaje uključen: `payment-hold-release` svakih 5 min, `myrent-inbound-cancel-sync` svakih 10 min. `vercel.json` je `{}` i nema Vercel Cron.
- 16:10 CET, oba zakazana POST-a na novom deploymentu: HTTP 200. Hold: checked/released/kept/settled 0. MyRent cancel: scanned 1, cancelled 0, skipped 1, errors 0.
- `pg_cron` u `return_message` piše `1 row`, ne `pg_net` id. HTTP se gleda u Vercel logovima, ne SQL spoju na `net._http_response`.
- Stranice `/`, `/rooms`, `/rooms/ginko-1` i sitemap: 200. `/booking` je 307 na `/#raspolozivost`. Bez nove rezervacije i bez plaćanja.
- Testovi 300/300 (uključujući 8 lokalnih Postgres overlap testova) i `next build` prošli prije deploya. Ne ponavljati dok se kod ne mijenja.
- Saferpay je test. Produkcijski ključevi nisu uneseni.
- MyRent pricing uključen. Write je `live` / `scope=test`, production-live confirm nije postavljen. Test-live write ostaje uključen.
- Vault `ginko_app_url` i `ginko_cron_secret` postoje. Vrijednosti se ne ispisuju.
- Backupi su u `supabase/scripts/backups/`, `chmod 600`, gitignore.

## Rollback

Samo aplikacija: Vercel Promote, bez env-a, crona i baze. Constraint `bookings_no_active_overlap` ostaje. `021_booking_overlap_exclusion_rollback.sql` ne ide uz povrat aplikacije.

- Najbliži prethodni: `dpl_EYBgfJLWiPJETwzeJu5KZQPK65cs`, CLI, 27.11. 10:10 CET, bez Git SHA.
- Stariji dogovoreni: `dpl_8JVCvxCv5r5L4TnupHRKnAYsuhkj`, 25.11. 18:26 CET.

## Ne dirati bez novog odobrenja

- Env, Saferpay, MyRent, Vault, cron rasporedi, Supabase.
- Lokalni `main` / `dc325662` / migracija 018.
- `supabase/scripts/021_booking_overlap_exclusion_apply.sql` (necommitana). Ne izvršavati.
- `supabase_migrations.schema_migrations` nije punjena. Ne upisivati samo 021, inače kasniji `supabase db push` može ponoviti starije migracije.
- Preview dijeli Supabase i Saferpay s produkcijom. Booking na previewu piše u produkcijsku bazu.

## Sljedeće

Nije odobreno. Ne raditi u nastavku samog overlap deploya.

- Live Saferpay ključevi, tek zasebno.
- Odluka o `dc325662` / migraciji 018. Nije u `d117bcd0`.
- `ginko-sobe.com` nije domena ovog Vercel projekta.
