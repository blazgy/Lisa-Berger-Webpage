# Online-Terminbuchung (Cloudflare)

Replaces the earlier Firebase prototype (`booking-dev` branch). One Cloudflare Worker serves the
website plus the booking API; data lives in a D1 database restricted to the **EU jurisdiction**.

```
booking/
  src/            Worker (TypeScript): API, admin auth, e-mails, .ics, cleanup cron
  migrations/     D1 schema + seed data (services, default rules)
  public/         booking.js/.css (modal on index.html), termin.html (client self-service),
                  admin.html/.js/.css (Praxis-Dashboard)
  scripts/        build-site.mjs (copies the allow-listed site files into .site/), hash-password.mjs
  test/           Vitest tests running inside the Workers runtime
```

## Features

- Psychotherapie, Paartherapie, Spieltherapie – names, duration, price and "online bookable" editable in the dashboard
- Erstgespräch or Folgetermin chosen by the client
- Client confirmation e-mail with `.ics` attachment and a private link to view/cancel (`termin.html`)
- Reminder e-mail N hours before the appointment (default 24, only for bookings made well in advance)
- Self-service cancellation until a configurable number of hours before the appointment (default 48 h)
- Practice notification e-mails, admin cancellation (optionally re-releasing the slot)
- Weekly template applied to 1–12 weeks, overlap protection, atomic double-booking protection
- Private iCal subscription feed for the practice calendar + per-booking `.ics` download
- Spam protection without third parties (honeypot field + signed form timestamp, see `src/spam.ts`),
  per-IP rate limits, escaped e-mail content, CSP/noindex headers
- Overall limit on online bookings per 24 hours (default 20, editable in the dashboard). It keeps one
  sender from filling the calendar or making the mailbox send unlimited e-mails; when it is reached,
  the form asks people to get in touch by e-mail
- Automatic deletion of booking data N days after the appointment (default 90)

## Local development

```bash
cd booking
npm install
npm run hash-password            # → put the output into .dev.vars as ADMIN_PASSWORD_HASH='…'
# .dev.vars also needs SESSION_SECRET='<32+ random chars>'
npm run db:migrate:local
npm run dev                      # http://localhost:8787 (admin: /admin.html)
npm test
```

## E-mail

E-mails are sent from `termine@psychotherapieberger.at` through the netcup mail server (SMTP, port 465).
SPF, DKIM (`key1`/`key2`) and DMARC pass for this address, so netcup signs and delivers like a normal
mail client would. Replies go to the reply-to address set in the dashboard (default `info@`).

- `EMAIL_MODE` `log` (local development): nothing is sent; e-mails appear in the dashboard's Versandprotokoll.
- `EMAIL_MODE` `smtp` (staging, production): real sending with secrets `SMTP_USER` / `SMTP_PASSWORD`.
  On staging only addresses on the dashboard's "Test-Empfänger" list receive e-mails; all others are logged as blocked.
- Every e-mail is queued and tried immediately; failures are retried by the 10-minute cron job
  (3 attempts: now, +5 min, +30 min), then shown as failed with an "Erneut senden" button.
  After delivery only metadata is kept; the e-mail log is deleted after 30 days.
- The same cron job sends the reminders. Settings (sender name, reply-to, practice addresses, which
  e-mails are sent, signature and extra texts, reminder lead time) are edited in the dashboard's E-Mail section.

## Staging

`https://lisa-berger-booking-staging.blazgyoha.workers.dev` – separate Worker and database
(`lisa-berger-booking-staging`, jurisdiction `eu`), `noindex`, visible "TESTUMGEBUNG" badge.

```bash
npm run db:migrate:staging
npm run deploy:staging
npm run set-password -- staging    # change the dashboard password and test the login in one step
```

`npm run set-password -- production` does the same for the live site; add `--check` to only test a
password without changing anything.

`npm run set-mail -- production` (or `staging`) sets the mailbox login for sending (`SMTP_USER`,
`SMTP_PASSWORD`). It tries the login at the mail server first and stores it only if the server accepts
it; `--check` only tests. If e-mails don't arrive, the dashboard's "E-Mails" list shows the server's
error for each message.

## Admin sessions

A login lasts 12 hours. It ends earlier when:

- **Abmelden is clicked.** This ends every open session, also on other devices.
- **The password changes** (`ADMIN_PASSWORD_HASH`). All sessions issued with the old password stop working.
- **`SESSION_SECRET` changes.** Do this if the secret itself may have leaked. Booking forms that are
  open at that moment fetch a new form timestamp on their own.

## Going live

The live site runs entirely on Cloudflare: the `production` environment in `wrangler.jsonc` serves the
website and the booking system on `www.psychotherapieberger.at` (the address without `www` redirects
there). netcup keeps the mailboxes only. **Do not deploy `main` to the netcup web space**: netcup cannot
run the booking system, and `icons.js`, `booking.js` and `booking.css` only exist in the built `.site/`.

**Live since 2026-12-04.** The domain's nameservers are Cloudflare's (`alla`/`yoxall.ns.cloudflare.com`),
the mailboxes stay at netcup, and steps 1–7 below are done. They are kept as a record and for a
future move. Later deployments are just `npm run deploy:production`.

Browsers keep stylesheets, scripts and images for a year. That is safe because the build
(`scripts/build-site.mjs`) adds `?v=<hash of the file's content>` to every such reference in the
pages, so a changed file automatically gets a new address. The `?v=` numbers written in the HTML
source are only placeholders.

1. **Cloudflare account (done).** The live site lives in the practice's own Cloudflare account (she is
   the data controller); the developer is a member with the Administrator role. `wrangler.jsonc` pins
   each environment to its account with `account_id`, so `--env production` always goes to the
   practice account and development and the test site stay in the developer's account.
2. **Add the domain to Cloudflare** (Free plan). Cloudflare imports the existing DNS records; compare
   them with the full list at GoDaddy. The records that keep e-mail working must be there, all as
   "DNS only" (grey cloud):
   - `MX` `@` → `mail.psychotherapieberger.at` (priority 10) and `mx152d.netcup.net` (priority 50)
   - `A` `mail` → `89.58.21.45`
   - `TXT` `@` → `v=spf1 mx a include:_spf.webhosting.systems ~all`
   - `CNAME` `key1._domainkey` → `key1._domainkey.webhosting.systems`, same for `key2._domainkey` (DKIM)
   - `TXT` `_dmarc` → `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc_rua@onsecureserver.net;`
   - `CNAME` `autoconfig` → `autoconfig.netcup.net`, plus the two other `TXT` records on `@`
   - Keep `A`/`AAAA` for `@` and `www` pointing to netcup for now, so the old site stays up until step 6.
3. **Switch the nameservers** at the registrar to the two Cloudflare nameservers and wait until
   Cloudflare shows the domain as active. Send a test e-mail to and from `info@` afterwards.
4. **Database (done 2026-12-04).** `lisa-berger-booking` exists in the practice account with
   jurisdiction `eu`, its id is in `env.production.d1_databases`, and both migrations are applied
   (`npm run db:migrate:production` for future ones). It starts with the default therapy forms and
   rules; prices, e-mail texts, the weekly template and slots are set in the dashboard after going live.
5. **Secrets:** the dashboard password with `npm run set-password -- production`; `SESSION_SECRET`
   with `openssl rand -base64 48 | npx wrangler secret put SESSION_SECRET --env production` (it must be
   at least 32 characters); `SMTP_USER` and `SMTP_PASSWORD` (netcup mailbox `termine@`) with
   `npm run set-mail -- production`.
6. **Deploy:** `npm run deploy:production`. Two things had to be done by hand in the dashboard first:
   open "Workers & Pages" once (creates the account's `workers.dev` name, needed for the scheduled
   jobs) and delete the `A`/`AAAA` records of `@` and `www` (a custom domain cannot take over
   existing records). From this moment the new site is live; other resolvers follow within a day.
7. **Check the live site:** home page without the test badge, one real booking with your own address
   (confirmation e-mail, calendar file, manage link, cancellation), dashboard login, calendar feed.
8. **Afterwards:**
   - Remove the `a` from the SPF record (it would now authorise Cloudflare's addresses).
   - Switch off the GitHub deployment of the netcup web space.
   - If the domain moved to a different Cloudflare account: create a Web Analytics site there and
     replace the beacon token at the end of `index.html`.
   - Approve the Datenschutzerklärung text and make sure the processing agreements are in place
     (Cloudflare DPA, netcup AV-Vertrag).
   - Delete the old Firebase project `lisa-berger-webpage` and the `booking-dev` branch if unused.
