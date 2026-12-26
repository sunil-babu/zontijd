# ZonTijd

A free daily message telling you when to run the washer, dryer and EV charger,
based on Dutch day-ahead prices (Vandebron dynamic contract) and your solar forecast.

Runs once a day on GitHub Actions (free tier), at about 14:30 Dutch time.
It only sends advice; it never switches anything.

## Example

```
⚡ ZonTijd for Tuesday 01 Dec
👕 Washer: 13:00–15:00 (100% solar, saves ~€0.31 vs worst time)
🌀 Dryer: 15:00–17:00 (saves ~€0.36 vs worst time)
🚗 EV charging: 01:00–05:00 (saves ~€4.44 vs worst time)
🚫 Avoid: 08:00, 18:00, 19:00
Cheapest hour 13:00 at €0.17/kWh, priciest €0.30/kWh (all-in estimate)
```

## Setup

In the GitHub repository: **Settings → Secrets and variables → Actions**.

Secrets (pick one channel or both):

| Name | What |
|---|---|
| `NTFY_TOPIC` | A long random topic name, subscribed to in the free ntfy phone app |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | From @BotFather and your chat with the bot |
| `EMAIL` | Your email address, for email alerts (see below) |
| `MAIL_TOKEN` | From `sh setup_mail.sh`, for email alerts |

Variables:

| Name | Example | What |
|---|---|---|
| `LAT`, `LON` | `52.09`, `5.12` | Rough location (2 decimals is enough) |
| `KWP` | `4.5` | Total panel power in kWp |
| `TILT` | `35` | Panel angle, 0 = flat |
| `AZIMUTH` | `0` | 0 = south, -90 = east, 90 = west |
| `SUPPLIER_MARKUP` | `0.0124` | Supplier fee per kWh bought, excl. VAT (Vandebron dynamic inkoopvergoeding) |
| `WASHER_KWH`, `DRYER_KWH` | `1.0`, `2.5` | Energy per run |
| `EV_KWH`, `EV_HOURS` | `30`, `4` | Typical charge and how long it takes |
| `EV_FROM`, `EV_UNTIL` | `0`, `24` | Hours the car is usually home |

Then go to **Actions → ZonTijd daily → Run workflow** to test.

### Email alerts next to ntfy

Every household picks how messages arrive: `ALERTS` = `ntfy`, `email` or `both` (variable, in a
friend's JSON file, or in `~/.zontijd-env` on the phone). Non-technical people pick email: nothing to
install. The website asks it in the setup form (`/setup/`) and on My Plus.

- Email gets the daily plan, reminders, weekly/monthly reports, battery/upgrade/switch checks and Plus
  alerts. Instant alerts (spare sun now, car, appliances, free power) always go to ntfy: a mail is too late.
- One-time, on the phone: `sh ~/zontijd/setup_mail.sh` (Cloudflare token + Resend key, after the Resend
  domain zontijd.nl is verified). It puts email on the Plus Worker, even before Plus is for sale, and
  prints `MAIL_API` (variable) and `MAIL_TOKEN` (secret) to add in zontijd-vrienden (and here).
- Every mail ends with a one-click unsubscribe link (also the mail app's own "unsubscribe" button).
  Unsubscribed addresses are kept as a hash only and never mailed again.
- Self-hosted copies without the ZonTijd Worker: secrets `RESEND_KEY` + `MAIL_FROM` (own Resend account).
- Resend's free plan sends 100 mails a day / 3,000 a month: roughly 90 friends on the daily plan.
- Nothing set = no email; ntfy works as before. Code: `mail.py`, Worker routes `/api/mail` and `/u`.

## How it decides

Each slot's cost = grid kWh × all-in price + own-solar kWh × what that solar would
have earned if exported. Until 31 Dec 2026 net metering (saldering) makes solar
timing almost neutral; from 1 Jan 2027 using your own solar matters much more, and
the script switches automatically (`NET_METERING=auto`). See "After net metering" below.

## Phase 2: live solar alerts (runs at home)

`live_surplus.py` reads your HomeWizard P1 meter every 30 seconds and sends an
ntfy alert when you've been exporting solar for 5 minutes: from 1 kW it suggests
the washer, from 3 kW the car or dryer. It waits 90 minutes between alerts.

It also spots the car charging (more than 6 kW from the grid for 5 minutes). If a
cheaper 4-hour block is coming up that saves at least €1, it tells you once per
charging session, so you can pause it in the Zaptec app.

### Zaptec (optional, better car alerts)

Run `sh ~/zontijd/setup_zaptec.sh` in Termux and type your Zaptec login. The
password is typed on the phone only and stored in `~/.zontijd-zaptec`, readable only
by Termux. ZonTijd then reads the charger status every 2 minutes and tells you when the car is plugged in, when charging starts at an
expensive time, when it's finished, and at 21:00 if the car isn't plugged in yet.

### Smart EV charging (pause at expensive times)

With Zaptec connected, `smart_charge.py` can pause charging when the car is plugged
in at an expensive time and resume it at the cheapest block that still finishes
before the morning (`READY_BY`, default 07:00). From 2027 (no more net metering) it
also resumes when you're sending lots of solar to the grid.

It starts in **dry run**: it tells you what it *would* do but never touches the
charger. Switch modes in Termux at any time (no restart needed):

```bash
sh ~/zontijd/ev.sh dry     # tell me, don't touch (default)
sh ~/zontijd/ev.sh on      # really pause and resume
sh ~/zontijd/ev.sh off     # leave the charger alone
sh ~/zontijd/ev.sh status
```

It only pauses a charge in its first 15 minutes, and only when the price then is at
least 3 cents/kWh above a cheaper block coming up (`EV_MIN_PRICE_GAP`). On the fixed
rates that means plug-ins from 06:00 to 12:00 and 16:00 to 01:00 get paused, while
charges started from 12:00 to 16:00 or 01:00 to 06:00 run untouched, also past 16:00.
A morning plug-in resumes at 12:00 rather than waiting for the night.

Safety: it only pauses while the car is actually charging; it always resumes by
`READY_BY − EV_HOURS − 1 h`; it resumes at once if prices can't be loaded or you
switch to off; if you tap Resume in the Zaptec app it leaves that charge alone; and
it sends at most one command per 15 minutes. If the phone stops while the car is
paused, the car stays paused, so tap Resume in the Zaptec app if you don't get a
"Charging resumed" message. Settings are listed at the top of `smart_charge.py`.

1. In the **HomeWizard Energy** app: Settings → Meters → your P1 meter → turn on
   **Local API**, and note its IP address (e.g. `192.168.1.50`). Giving it a fixed
   IP in your router helps.
2. **On an old Android phone** (free, recommended if you have one):
   - Install **Termux** and **Termux:Boot** from F-Droid (the Play Store version of Termux is outdated).
   - Android settings → Apps → Termux → Battery → **Unrestricted**. Do the same for Termux:Boot, and open Termux:Boot once.
   - Keep the phone on the charger on Wi-Fi. On Samsung, turn on Battery → **Protect battery** (stops at 85%) so the battery stays healthy.
   - In Termux:

```bash
pkg install -y python git
git clone https://github.com/sunil-babu/zontijd.git ~/zontijd
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/zontijd.sh <<'SH'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
export P1_HOST=192.168.1.50
export NTFY_TOPIC=your-ntfy-topic
cd ~/zontijd && git pull -q
python live_surplus.py >> ~/zontijd-live.log 2>&1
SH
chmod +x ~/.termux/boot/zontijd.sh
~/.termux/boot/zontijd.sh &   # start now; it also starts by itself after a reboot
```

   Check it with `tail -f ~/zontijd-live.log`.

3. Or on a Raspberry Pi (Raspberry Pi OS Lite is fine), or any always-on Linux box:

```bash
git clone https://github.com/sunil-babu/zontijd.git ~/zontijd
sudo tee /etc/systemd/system/zontijd-live.service >/dev/null <<'UNIT'
[Unit]
Description=ZonTijd live solar alerts
After=network-online.target
Wants=network-online.target

[Service]
User=pi
Environment=P1_HOST=192.168.1.50
Environment=NTFY_TOPIC=your-ntfy-topic
ExecStart=/usr/bin/python3 /home/pi/zontijd/live_surplus.py
Restart=always
RestartSec=30

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now zontijd-live
journalctl -u zontijd-live -f   # watch it work
```

Replace `pi`, the IP and the topic with your own. To test on any computer first:
`P1_HOST=192.168.1.50 NTFY_TOPIC=your-topic python3 live_surplus.py`

### Other chargers: Alfen, Wallbox, Peblar, ABB and more (OCPP, fully local)

Most chargers speak **OCPP**, an open standard. Normally the charger talks OCPP to a company's
cloud. Point it at the phone instead and ZonTijd gets the same car alerts and smart charging
as with Zaptec, without any cloud: the data stays in your home. Supports OCPP 1.6J and 2.0.1,
one charger.

1. In Termux: `sh ~/zontijd/setup_ocpp.sh`. It shows the URL to use, for example
   `ws://192.168.1.217:9000/`, and waits until the charger connects.
2. Set that URL as the OCPP / back office URL in the charger's installer app or web page.
   Choose OCPP 1.6 JSON, security profile 0 (no TLS). The charger adds its own ID to the end.
   - **Alfen Eve**: MyEve app (or ACE Service Installer), Advanced, Back Office, manual settings.
   - **Wallbox**: myWallbox app, the charger, Settings, OCPP. Leave the password empty.
   - **Peblar**: the charger's web page, Settings, OCPP / back office.
   - **ABB Terra AC**: TerraConfig app, OCPP settings. On ABB, keep "automatic measurand
     detection" off on older firmware.
   - Others (Schneider, Autel, EN+, Etrel, ...): look for "OCPP", "central system",
     "back office" or "supervision URL" in the installer settings.
3. Give the phone a fixed IP in your router, otherwise the charger loses it.

Pause and resume work with a 0 A charging profile, so the charging session stays open (no RFID
card needed). Every pause ends by itself at the last safe moment to start charging, so even if
the phone dies, a charger that honours this starts charging in time. To charge right now, run
`sh ~/zontijd/ev.sh off`. Optional in `~/.zontijd-env`: `OCPP_PASSWORD` (if the charger
supports a back office password), `OCPP_PORT` (9000), `OCPP_ID` (only accept this charger).
The charger's own cloud app may stop working while it talks to the phone.
Back to Zaptec: `sh ~/zontijd/setup_ocpp.sh zaptec`.

Not yet: **Easee** and **Tesla Wall Connector**. They only work through their own cloud.

### Home Connect appliances (Bosch, Siemens, Neff, Gaggenau)

ZonTijd can watch Wi-Fi appliances that use the Home Connect app. It only reads; it never
starts or changes anything.

- **Dishwasher:** load it and press Remote Start. ZonTijd then sends the cheapest start time
  in the next 16 hours (also counting tomorrow's solar from the daily plan) and the delay to
  set, or says that starting now is fine.
- **Run log:** every program (dishwasher, oven, ...) goes to `~/zontijd-appliances.csv` with
  an energy estimate from the P1 meter: the jump in your home's power while it ran. Runs
  while the car charges get no estimate. After 3 runs the dishwasher advice uses your own
  measured kWh.
- **Alarms:** fridge/freezer door open, freezer too warm, salt or rinse aid nearly empty.
- **Weekly summary:** runs per appliance, and a "Biggest users" line (car, laundry,
  dishwasher, always-on use such as the fridge and standby, from the quietest night hour).

The daily message also gets a 🍽️ Dishwasher line (repository variables `DISH_KWH`,
`DISH_HOURS`; `DISHWASHER=off` to leave it out).

Setup (once):
1. In the Home Connect app, check every appliance shows a status, not "Offline". Turn on
   Remote Start on the dishwasher.
2. Make a free account at developer.home-connect.com with the **same email** as your
   Home Connect app (or set that email as "Home Connect User Account for Testing").
3. Applications, Register Application: any name, OAuth Flow **Device Flow**. Copy the Client ID
   (and Client Secret if shown).
4. On the phone: `sh ~/zontijd/setup_homeconnect.sh`, paste the ID, open the link it shows,
   log in and approve.

Home Connect allows 1000 requests a day; ZonTijd uses one live connection, so a handful.
Fridges don't report their power, so they count in "always-on".

### Gas, boiler and floor heating

ZonTijd only reads these; it never changes a temperature or setting.

- **Gas (no setup):** the HomeWizard P1 already passes on your gas meter. The phone logs it every
  hour (`~/zontijd-gas.csv`). The weekly summary gets a 🔥 Gas line (m³, cost, and the change vs
  last week, also corrected for the weather), and the dashboard a "Gas and heating" section.
  Your gas contract shows on the dashboard. Change it in `~/.zontijd-env` on the phone: `GAS_PRICE=1.264886` (€/m³ incl. tax), `GAS_FIXED=362.45` (€ a year) and `GAS_UNTIL=2027-01-31`.
- **Remeha boiler (Remeha Home app):** `sh ~/zontijd/setup_heating.sh` and type the app's email
  and password (kept only on the phone in `~/.zontijd-remeha`). Every 5 minutes it logs room
  temperature, setpoint, outside temperature, water pressure and hot water; once a day the
  boiler's own split of gas into heating and hot water. Alerts: water pressure below 1.0 bar
  (`BOILER_MIN_BAR`), a boiler fault, boiler offline for an hour. Baxi and De Dietrich apps use
  the same login system: answer `baxi` or `dedietrich` when it asks for the brand. This is the
  app's own (unofficial) cloud API, the same one the Home Assistant integration uses.
- **Magnum MRC floor heating (electric, Tuya inside):** read locally on home Wi-Fi: floor
  temperature, setpoint, mode and whether it heats. With its power in watts, ZonTijd counts its
  kWh and cost and whether it heats in the priciest hours. It needs the thermostat's Tuya
  Device ID and local key once:
  1. Move the thermostat from the MAGNUM Heat app to the **Smart Life** app (remove it in the
     Magnum app, add it in Smart Life). Magnum's app is a Tuya app, so it works the same.
  2. Make a free account at iot.tuya.com, create a Cloud project (data center Central Europe),
     and under Devices, Link App Account, scan the QR code with Smart Life.
  3. In Termux: `pip install tinytuya`, then `python -m tinytuya wizard` and paste the project's
     Access ID and Secret. It prints the Device ID and local key.
  4. `sh ~/zontijd/setup_floor.sh` and paste the Device ID, the thermostat's IP (in your router or
     Smart Life, device info) and the local key. Give it a fixed IP in the router.

Test by hand: `cd ~/zontijd && python heating.py` (and `python heating.py floor` for the raw
thermostat data). `sh ~/zontijd/check.sh` shows a line for gas, boiler and floor heating.

### Device vault (warranty and service reminders)

**No phone needed:** anyone can use the same vault on the website at
[zontijd.nl/apparaten/](https://zontijd.nl/apparaten/) (`web/apparaten/`). It runs in the
visitor's browser only (IndexedDB, no account, no server): tap what you have, add brand, date and
photos, and download one calendar file (.ics) with every warranty end and service date. The backup
zip has the same layout as the phone's "Download everything", so either side can open the other's.
The rules in `web/apparaten/vault.js` mirror `vault.py`; `tests/test_vault_web.py` checks they agree.

A list of every device in the house with brand, model, serial number, install and purchase date,
warranty end, manual, invoice, type-plate photo and service history. ZonTijd sends a reminder
90 and 30 days before a warranty ends, and 30 days before upkeep is due: boiler service every year,
ventilation unit (WTW) new filters every 6 months and a full service every 2 years. Log what was done
on the device card; the next date counts from it. Each device has a **Service sheet for an installer**:
one page with the model, serial, warranty, upkeep plan and history, to print or save as PDF.

- Open `http://<phone>:8765/vault` on your home Wi-Fi (or tap Devices on the trends page).
- Tap **Fill in from my systems**: Enphase (gateway + microinverters with serials and install date),
  Home Connect (dishwasher, fridge), Zaptec, Remeha and the HomeWizard P1 fill in by themselves.
- Add the rest by hand with a photo of the type plate and the invoice. The purchase date starts
  the warranty clock.
- Warranty years are estimates (`CATEGORIES` and `BRAND_WARRANTY` in `vault.py`) unless you type
  your own from the invoice or warranty papers.

Everything stays on the phone (`~/zontijd-vault.json` and `~/zontijd-vault/`). It is never uploaded,
not to GitHub and not to the online page. **Download everything (zip)** is your backup, and what you
give the next owner when you move. **Delete the whole vault** removes it all.

### House-sitter card (one page for whoever watches your home)

[zontijd.nl/oppaskaart/](https://zontijd.nl/oppaskaart/) (`web/oppaskaart/`): who to call, where the taps and fuse box
are, what to do when something fails, and the devices ticked from the website vault. Free, no account, works without a
vault too. Print it, save it as a PDF or image, or share it from the phone.

- `sitter.js` decides what is on the card and where every line goes (tested in node); the page, the print and the image all
  draw that same layout. Text never goes below 11 pt: when it doesn't fit on one A4, the page says which part is too long.
- There are no fields for an alarm code, Wi-Fi password, key or holiday dates; the card has empty lines to fill in by hand.
  Serial numbers, prices and papers never reach the card, and the address is off unless switched on.
- It is kept with the vault (`web/apparaten/store.js`, same IndexedDB, its own `sitter` entry), so it is in the zip backup
  and in the encrypted cloud backup. The page itself sends nothing: the card goes to the cloud when `/apparaten/` opens.
  When two copies differ, the newest card wins (`mergeVault()`).

### House check (a yearly self-check with a certificate)

[zontijd.nl/huischeck/](https://zontijd.nl/huischeck/) (`web/huischeck/`): twelve things to look at in about 15 minutes, one
per screen, and a card to share. It is a self-check, so every version says "Not an official inspection", and nothing on it
may look like a seal, stamp or quality mark. Free, no account.

- `checks.js` has the items (each with its source and the day it was checked), the results and what the vault suggests;
  `certificate.js` makes the picture and the A4 for a buyer. Both run in node (`tests/test_huischeck.py`). `yearOf()` moves to
  next year on 1 November; make `og.jpg` again then (`tools/huischeck_og.js`), because the example on it shows the year.
- The answers are kept per year with the vault (its own `checks` entry, at most 10 years), so next year shows what was open.
  The picture and the message never get an address, a name or an open item. The buyer's page is also an optional extra page in
  the house passport.
- The yearly email (vault field `house.homecheck_mail`, kind `homecheck`, Plus) sends only the date, under the id `00000000`
  that no device can get. The page offers it only when the backup Worker's `/config` lists the kind: deploy
  `backup_worker.js` before the website.

### House passport (selling the house)

One printable page about the house's technology, for the estate agent and the buyer: every device
with brand, model, serial, install date and warranty end, the upkeep due in the next 12 months,
the service history, which papers are on file, and a year of energy (solar produced, grid in and
out, gas, cost at current rates). Dutch by default, English with `?lang=en`; prices you paid only
with `?prices=1`.

- **With the phone:** open `http://<phone>:8765/vault/pack` (or tap **House passport** on the vault
  page) and press **Print or save as PDF**. Devices come from the vault, energy from the phone's own
  solar, meter and gas logs (a measured year, or a clearly marked estimate from fewer days).
- **Without the phone (anyone):** [zontijd.nl/huispaspoort/](https://zontijd.nl/huispaspoort/). Fill in
  the house, three numbers from the yearly bill and the devices, then save as PDF. It is kept in the
  browser only; "Keep as a file" saves a JSON in the vault's format, so it can move to a phone later.

Neither version uploads anything. Hand over the vault zip (invoices, manuals, photos) with the keys.

### Cloud backup for the website vault (optional, end-to-end encrypted)

On [zontijd.nl/apparaten/](https://zontijd.nl/apparaten/) and `/huispaspoort/` visitors can turn on a
cloud backup, so a cleared browser or a dead laptop loses nothing and phone and laptop stay in step.

- **Login:** a 6-digit code by email (Resend). No password. The email address is not stored: the
  account is an HMAC of it with a secret pepper that only the Worker has.
- **Encryption:** the browser encrypts every object (AES-256-GCM, key from a 24-character recovery
  code made in the browser) before upload. The code never leaves the browser, so ZonTijd can't read the
  backup. On a second device: log in with the same email and type the recovery code.
- **Storage:** Worker `zontijd-backup` (`backup_worker.js`) with a Cloudflare D1 database in the **EU
  jurisdiction**, free plan. 50 MB per account, 15 MB per file (bigger files stay in the browser only).
  D1's free plan holds 500 MB per database: about 100 typical homes. Beyond that, Workers Paid
  ($5/month) gives 10 GB, or set `QUOTA_MB` lower.
- **Sync:** one encrypted list (`m-vault`, `m-pack`) plus one encrypted object per photo or paper.
  Devices merge by id; a removed device stays removed everywhere. "Delete everything in the cloud"
  removes the account at once; untouched accounts go after 3 years (daily clean-up).

**Turn it on (once):**

1. Resend: [resend.com](https://resend.com) > Domains > Add `zontijd.nl`, put the DNS records it shows
   in TransIP (DNS tab), wait for "Verified". Then API Keys > Create (Sending access).
2. Cloudflare: My Profile > API Tokens > Create > template **Edit Cloudflare Workers**, then add the row
   **Account > D1 > Edit**.
3. On the phone: `cd ~/zontijd && git pull && sh setup_backup.sh` and paste both keys.
4. GitHub: Settings > Secrets and variables > Actions > Variables > `BACKUP_API` = the address it prints.
   Run the **Demo page** workflow once. The "Cloud backup" card then shows on both pages.

Run `setup_backup.sh` again after a `git pull` that changes `backup_worker.js`; everyone keeps their backup.

## Monthly overview

The phone logs your P1 meter's import and export totals every hour
(`~/zontijd-meter.csv`). On the 1st of each month at 09:00 it sends last month's
overview: grid kWh and cost, solar sent back, car charging (with Zaptec), and how
much your timing saved compared with using power evenly over the day.

See the month so far at any time in Termux: `cd ~/zontijd && python monthly.py`

The overview also counts what you really did with the tips. At 21:30 the phone asks
"Did you do laundry today?" with three buttons (at tip time / other time / none); one tap
is enough. Car charging is checked automatically from Zaptec's charging times. Only
laundry done at the tip time and the car's actual charging hours count towards
"Saved by following tips". Change the time with `FEEDBACK_AT=22:00`, or `off` to stop asking.

## Weekly summary and trends page

Every Monday after 09:00 the phone sends last week's summary, compared with the week
before:

```
📅 ZonTijd week 2 (11–17 Jan)
🔌 From the grid: 79 kWh ≈ €21.14 (↓ 8% vs last week 👍)
☀️ Sent back: 24 kWh ≈ €2.83
💶 Net energy cost ≈ €18.32
🌙 28% of grid power in the cheapest hours, 27% in the priciest
📈 Biggest day: Saturday (12 kWh, €3.16)
🚗 Car: 1 charge, 25 kWh ≈ €6.02 (€0.241/kWh)
✅ Saved by following tips ≈ €0.75
📈 Trends: http://192.168.1.x:8765 (home Wi-Fi)
```

Tapping it opens a trends page that the phone serves on your home Wi-Fi: last week at a
glance, grid cost and energy per week (8 weeks), the last 14 days, the hours of the day
you use most grid power (with the usual priciest hours shaded), and a table. It works on
any phone or laptop on the same Wi-Fi, and fills in as the meter log grows.

The page lives on the phone rather than GitHub Pages on purpose: the repository is
public, and your usage data stays at home. Turn it off with `DASHBOARD_PORT=off`.

By hand in Termux: `python weekly.py --dry` (last week, not sent) or
`python dashboard.py` (writes `~/zontijd-dashboard.html`).

### Open the trends page from anywhere (Cloudflare, free)

Out of the house, the page can be online too, behind a password. It uses Cloudflare's
free plan: no domain to buy and no payment card. The phone uploads the finished page every
15 minutes to a small Cloudflare Worker at `https://zontijd.<name>.workers.dev`, which
shows it only after your password (and then remembers that browser for 180 days). Anyone
else sees a login form, nothing more. The password never leaves the phone; Cloudflare
only gets a salted hash.

1. Sign up free at dash.cloudflare.com (email + password is enough).
2. Make an API token: profile icon > **My Profile** > **API Tokens** > **Create Token** >
   **Edit Cloudflare Workers** > Use template. Pick your account under Account Resources and
   **All zones** under Zone Resources, then **Continue to summary** > **Create Token**. Copy it.
3. In Termux: `sh ~/zontijd/setup_cloud.sh`, paste the token, choose a password.

It prints your address; the weekly notification then links there instead of the home
Wi-Fi address. `python cloud.py status` shows the address and last upload, and
`python cloud.py push` uploads right now. Run the setup again to change the password
(that logs out every browser). The token is stored only on the phone, in `~/.zontijd-cloud`.

### Your real page on GitHub Pages, locked with a password (free)

Open your own dashboard from any phone or laptop at
**https://zontijd.nl/live/**, no app needed. The repository is public, so
the phone encrypts the page (AES-256) before it leaves; GitHub only ever sees scrambled
data, and the browser unlocks it with your password. Nothing is committed to the repository.
The phone sends a fresh page every 30 minutes (`LIVE_EVERY_MIN`), and it is online about two
minutes later.

1. Make a GitHub token: github.com > your photo > **Settings** > **Developer settings** >
   **Personal access tokens** > **Fine-grained tokens** > **Generate new token**. Name it
   ZonTijd, expiry 1 year, **Only select repositories** > zontijd, then under Repository
   permissions set **Actions** to **Read and write**. Generate and copy it.
2. In Termux, one line at a time:
   `cd ~/zontijd && git pull -q`
   `sh setup_live.sh`
   Paste the token and choose a password.

Pick a long password (for example four random words): anyone can download the scrambled
file and try guesses. "Remember on this device" keeps the unlock key in that browser only.
`python live.py push` sends right away, `python live.py status` shows the last send. To
change the password, run the setup again.

### Easiest way to open your own page from anywhere: Tailscale (free)

Tailscale links your own devices in a private network, so the phone's page works on your
other phone or laptop anywhere, and nobody else can reach it. No code, no domain.

1. Install the **Tailscale** app from the Play Store on the S22 and on the phone or laptop
   you want to look from. Sign in on both with the same account (Google is fine).
2. On the S22: Android Settings > Apps > Tailscale > Battery > **Unrestricted**, so it stays on.
3. Open `http://<S22 name>:8765` from your other device. The S22's name (or its 100.x
   address) is shown in the Tailscale app.

### Show friends a demo (GitHub Pages, made-up numbers)

`demo.py` draws the same dashboard for an imaginary home: solar, an electric car, gas
heating, all invented. GitHub builds it on every change and each Monday and publishes it at
**https://zontijd.nl/demo/**. Nothing from your meter is in it, so it's safe
to share. `python demo.py` writes it to `site/demo/index.html` to look at locally.
The pictures shown with a shared link to the demo and the start page are `web/assets/share/*.jpg`
(`node tools/share_og.js <local site>`).

### Own domain (zontijd.nl)

The site is GitHub Pages with the custom domain `zontijd.nl`. DNS at TransIP:
`A` records for `@` → 185.199.108.153, .109.153, .110.153, .111.153; `AAAA` for `@` →
2606:50c0:8000::153 … 8003::153; `CNAME` `www` → `sunil-babu.github.io.`. Then
Settings → Pages → Custom domain `zontijd.nl`, and tick **Enforce HTTPS** once offered
(`/live/` needs HTTPS to unlock). Old `sunil-babu.github.io/zontijd/...` links redirect.
No CNAME file is needed because Pages is deployed by a workflow. `ZONTIJD_SITE` on the
phone overrides the address used by the dashboard top bar and `live.py`.

## After net metering (from 1 Jan 2027)

The salderingsregeling ends on 1 January 2027, in one step. After that a kWh you send
back no longer cancels out a kWh you buy:

- **Buying** still costs the full rate with energy tax and VAT (about €0.25–0.30).
- **Sending back** earns only a feed-in price. On a dynamic contract that is the market
  price at that hour minus the supplier's fee (Vandebron: €0.02133 incl. VAT), often a few
  cents on sunny afternoons and sometimes below zero. On a
  fixed or variable contract suppliers must pay at least 50% of the bare supply rate
  (excluding taxes) until 2030. Many suppliers also charge terugleverkosten per kWh.

So a kWh of your own solar used at home is worth several times more than one exported.
ZonTijd adapts by itself:

- **Daily plan:** values sent-back solar at the feed-in price, so washer, dryer and car move
  towards sunny hours, and adds a line such as
  `☀️ Own solar 11:00–16:00: every kWh you use then instead of sending it back saves ~€0.24`.
  At negative prices it warns that exporting costs money.
- **Live alerts:** "sending 2.1 kW back" now also says what using it saves right now.
- **Smart charging:** also resumes the car on surplus solar (already in `smart_charge.py`).
- **Weekly and monthly summary:** `♻️ Own solar used at home: 38% of 96 kWh, 22% of what the
  house used` and `💡 Using the 60 kWh you sent back yourself would have saved ≈ €13.80`.
  In December 2026 the second line already shows what it would be worth from 1 January.
- **Trends page:** a "Your solar at home" section (used at home vs sent back per week) and
  "Would a home battery pay off?" with savings and payback for 5 and 10 kWh.
- **Heads-up:** one message in the second half of December with your yearly export and a
  battery estimate, and one on 1 January when the new rules start.

Feed-in settings (GitHub variables, and on the phone if you want the same there):

| Name | Default | What |
|---|---|---|
| `FEED_IN` | market price (dynamic), 50% of the bare rate (fixed) | Your supplier's feed-in payment per kWh, if it states one |
| `FEED_IN_FEE` | `0.01763` | Dynamic contract fee off the hourly sell price, excl. VAT (Vandebron verkoopvergoeding) |
| `FEED_IN_COST` | `0` | Terugleverkosten per kWh you send back. Check your supplier's 2027 rates. |

### Connect Enphase (to see how much solar you use yourself)

The P1 meter only sees what goes in and out, not what the panels make. In Termux:

```bash
sh ~/zontijd/setup_enphase.sh
```

It asks for the gateway's IP address (in the Enphase app or your router), your Enlighten
login (the Enphase app login, kept only on the phone in `~/.zontijd-enphase`) and your yearly
solar in kWh. The phone then reads the gateway on your home Wi-Fi every hour. Newer gateways
need a token; ZonTijd gets it from Enphase with your login and renews it when it expires.

Without Enphase, ZonTijd estimates production from Open-Meteo sunshine data if `LAT`, `LON`
and `KWP` are set on the phone, and still shows what your exported kWh would have saved.

### Panel fault check (any brand that reports per panel)

The phone reads every panel every 15 minutes in daylight and checks each evening at 22:00.
It compares panels with each other, so clouds and the season never set it off, and each panel
with its own normal share, so a panel that is always a bit shaded doesn't either. You get
"🔧 Panel 7 (serial …1234) has produced 22% less than normal for 3 days" or "produced nothing
today". It needs 2 weeks of history before it judges "less than normal".

Enphase works by itself once `setup_enphase.sh` has run. For other systems add to `~/.zontijd-env`:

| System | Lines |
|---|---|
| Hoymiles with OpenDTU | `PANEL_SOURCE=opendtu` and `PANEL_HOST=<ip>` |
| Hoymiles with AhoyDTU | `PANEL_SOURCE=ahoy` and `PANEL_HOST=<ip>` |
| APsystems EZ1 (local API on) | `PANEL_SOURCE=apsystems` and `PANEL_HOST=<ip1>,<ip2>` |
| Anything in Home Assistant (SolarEdge optimizers, SMA/Huawei/GoodWe/Growatt strings, Tigo) | `PANEL_SOURCE=homeassistant`, `HA_URL=http://<ip>:8123`, `HA_TOKEN=<long-lived token>`, `PANEL_SENSORS=sensor.a,sensor.b,...` |
| Your own script | `PANEL_SOURCE=url` and `PANEL_URL=` a page returning `{"Panel 1": 231, ...}` |

Test with `python ~/zontijd/panels.py`. Options: `PANEL_NAMES=<serial>=Chimney,...`,
`PANEL_DROP=20` (% below normal), `PANEL_CHECK=off`.

### Warranty claim helper

When the panel check finds a weak or silent panel, the message opens `http://<phone>:8765/claim`
(home Wi-Fi): a ready email to your installer (NL or EN) with the microinverter's serial number,
install date and warranty from the device vault, the loss in %, an estimate of the kWh lost, and
the proof (a chart and table of that panel against the middle panel on the same roof, so it isn't
the weather). Buttons: open in your mail app, copy, save the proof as PDF; `/claim/panels.csv`
holds every panel's kWh per day. Any other vault device has a claim page too: say what is wrong
and since when. Nothing is sent until you press send in your own mail app, and nothing leaves the
phone. Put the installer's email in the device's Seller field (e.g. `Zon BV, info@zonbv.nl`).
Enphase replacements go through the installer (an RMA), and the email asks for that.

A device that is too old for a claim gets a goodwill email instead (more than 2 years past the lifespan
table for its price; without a price or a table 10 years, solar panels 25). The legal guarantee
counts from the purchase date; the install date is listed separately.

### Maintenance package

Three parts around the device vault. The first step is free, the follow-up is in Plus.

| Part | Free | Plus |
|---|---|---|
| On time (`/apparaten/`) | Calendar reminders, service email | The same reminders by email |
| Broken? What now? (`/garantie/`) | Check, claim email, the rule when the shop says no, repair or replace, calendar file | The full replies to the shop, an email if you hear nothing after 14 days |
| With your street (`/apparaten/`) | Message for the neighbours, group price request | A yearly email, 60 days before the service, to ask again |

**With your street.** From 60 days before a service, a device card shows "Ask your street too": a WhatsApp message
(`streetMessage()` in `web/apparaten/vault.js`) and, once you fill in how many homes join, the service email turns into
a group request (`booking()` with `you.homes` of 2 or more; `booking.py` writes the same text). Neighbours
answer in their own group; the number of homes and the brands are not stored.

**Email reminders.** The two new ones are switched on per device (vault fields `claim_check`, a date, and
`street_yearly`, `"1"`) and go into the list that `backup_worker.js` mails from (kinds `claim` and `street`, timing in
`STEPS`). Deploy that Worker (`sh setup_backup.sh`) before the website: an older one mails them at the wrong moment.

**What breaks first?** The `#eerst` section of `/apparaten/` ("Wat gaat er eerst stuk?") estimates when replacing is due
from age and average lifespan: `lifespan.js` has the table (years, source, link, check date) and the sums,
`eerst.js` the text. Free shows the first device in full and how many others follow within 5 years; Plus shows all of
them, a table per year, an amount to set aside a month (cost divided by the months left, at least 12) and a printable plan. It is a fair-use lock in
the page. The email 6 months ahead (vault field `replace_mail`, kind `replace`) needs the new `backup_worker.js`: its
`/config` lists the `kinds` it can write, and the page offers the email only when `replace` is among them. Deploy it before the website.
Recheck the sources once a year; heat pump and battery years must match `loonhet.py` and `battery.py` (a test checks this).

**Broken? What now?** For everyone, without a phone setup: https://zontijd.nl/garantie/ ("Kapot? Wat nu?" / "Broken? What
now?"). Six fields give an outcome (claim, ask for goodwill, repair or replace), then the same email,
the rule for when the shop says no (the full reply is in Plus, a fair-use lock in the page, like `/rekening/`), a 14-day calendar reminder, and a repair-or-replace sum that
includes electricity at the visitor's own rate from the contract check. Nothing is sent or stored; links from
the device vault carry their details after a `#`, which browsers don't send to the server.

- Rules, texts and the lifespan table (`LIFESPAN`, trade guideline of November 2014) live in
  `web/garantie/advice.js`; `claim.js` is only the page. `claims.py` has a copy of the table for large
  appliances and the same goodwill rule, and `tests/test_garantie_web.py` checks that they match.
- After checking the rules and links again, update `CHECKED` in `advice.js`: it is the date on the page.

### Free-power alerts

On a dynamic contract the daily plan names hours when power is free (all-in price at or
below `FREE_BELOW`, default €0.00) or the market price is negative, and the phone sends
"🆓 Power is free from 13:00 to 15:00, use it now" 15 minutes before (`FREE_LEAD`). From
2027 it also warns when sending solar back costs money. Before the dynamic contract starts,
the plan only shows negative market hours as a preview. `FREE_ALERTS=off` stops the phone alerts.

### Battery check: would a home battery pay off, and which one?

On the 1st of every month from 1 January 2027, the phone sends a battery check for the month
before (the first one, on 1 Jan, uses December as if net metering had already ended):

```
🔋 Battery check for January 2027
Based on 31 days of your meter data (14 kWh sent back), with net metering gone.
Saved last month with a battery (fixed rates / dynamic prices):
• HomeWizard Plug-In Battery (€1,095): €1.70 / €4.40 → ≈ €155/yr, pays back in ~7 yr
• Marstek Venus E 3.0 (€1,150): €1.60 / €9.30 → ≈ €220/yr, pays back in ~5 yr
• Enphase IQ Battery 5P (installed) (€5,426): €2.20 / €14.30 → ≈ €250/yr, pays back in ~21 yr
...
👉 Best fit: ...
```

Each battery is replayed hour by hour on your real P1 data: it stores solar you would send
back and uses it when the house draws from the grid, and (like the smart modes of these
batteries) charges from the grid in the day's cheapest hours when the price gap covers the
losses. "Fixed rates" uses your current Vandebron day/night rates without net metering;
"dynamic prices" uses that month's real hourly prices with Vandebron's dynamic fees. The yearly
figure uses your own months plus a typical Dutch solar year for the rest, so it gets better
every month; winter months say little, spring and summer are the real test.

Compared: HomeWizard Plug-In Battery (1 and 2 units), Marstek Venus E 3.0 (plug-in), Sessy
5 and 10 kWh and Enphase IQ Battery 5P (installed). Prices were checked in December 2026, incl. VAT,
installed ones incl. standard installation; change one with e.g. `BATTERY_PRICE_HOMEWIZARD=995`
(keys: `homewizard`, `homewizard2`, `marstek`, `sessy`, `enphase`, `sessy10`). The same table
is on the trends page, and `python battery.py 2026-12` prints a check by hand.
`BATTERY_CHECK=off` stops the monthly message.

| Name | Default | What |
|---|---|---|
| `EVENING_MARKET`, `NIGHT_MARKET`, `MIDDAY_MARKET` | `0.13`, `0.08`, `0.04` | Typical market prices (€/kWh excl. tax) for months without data |
| `SOLAR_KWH_YEAR` | from setup, else `KWP` × 900 | Yearly solar production |

It's a guide, not a quote: battery prices, energy tax and your supplier's feed-in terms all
change the answer.

### Loont het? Do upgrades pay off after subsidy?

Once a quarter (from 10:00, the first one as soon as a week of gas readings is in) the phone
sends a check of a hybrid heat pump, an all-electric heat pump, roof / cavity wall / floor
insulation, HR++ glass, the best battery from the battery check, and a few more solar panels:
price, ISDE subsidy, saving per year on your own gas and power, and payback time. Until
31 Dec 2026 it also says how much heat-pump subsidy you keep by buying before the 2027 cut
(€225 → €120 per kW).

Gas per year comes from the P1 gas log (scaled with normal heating degree days), or from
`YEAR_GAS_M3`. Subsidy amounts live in the `SUBSIDIES` table at the top of `loonhet.py`, one
block per year; override any with `ISDE_<KEY>` (e.g. `ISDE_HP_PER_KW=120`) and any price with
`COST_<KEY>` (e.g. `COST_HYBRID=5200`). `python loonhet.py` prints it by hand; `LOONHET=off`
stops it.

| Name | Default | What |
|---|---|---|
| `YEAR_GAS_M3` | from the P1 log | Gas per year, if the phone has no gas log yet |
| `HOUSE_M2` | `120` | Living area; sizes insulation areas and costs |
| `INSULATED` | (none) | What you already have: `roof,wall,floor,glass` |
| `GAS_PRICE` | `1.264886` | € per m³ incl. taxes |
| `ELEC_PRICE` | 2027 winter import price | € per kWh a heat pump pays |
| `HYBRID_KW`, `HYBRID_SHARE` | `4`, `0.6` | Hybrid size and share of heating it takes over |
| `HEATPUMP_KW` | `6` | All-electric size |
| `EXTRA_KWP` | `1.6` | Extra solar to test (0 = skip) |

Rough averages, not a quote: insulation savings assume an uninsulated starting point, so set
`INSULATED` for what you have.

### Switch check: would another supplier be cheaper for you?

`overstap.py` prices your own year (the phone's hourly P1 log, so your real timings for the car,
laundry and sun; a typical year for months not logged yet; gas from the P1 log or `YEAR_GAS_M3`)
with the published offers of about 25 contracts: fixed, variable and dynamic, from Vandebron,
Vattenfall, Eneco, Essent, Greenchoice, Budget Thuis, Zonneplan, Frank, Tibber, ANWB and more.
2027 rules (no net metering), so each supplier's feed-in terms count. Includes gas and fixed fees;
grid costs and the energy tax refund are the same everywhere and left out.

The phone sends it once after updating, on 10 January (in time for a new contract on 1 February)
and on 1 April, July and October. By hand: `python overstap.py`.

Settings (optional, in `~/.zontijd-env`): `MY_OFFER` (your contract in the table, default
`vandebron_d`), `YEAR_IMPORT_KWH` / `YEAR_EXPORT_KWH` (scale to your annual bill), `MARKET_AVG`
(average day-ahead price for months without real prices, default €0.12), `GAS_DYN_BASE`,
`SWITCH_CHECK=off`.

Update `OFFERS` at the top of `overstap.py` every few months; the date is in `CHECKED`. The
website check (`/check/`) uses the same table, so the update reaches it on the next deploy.

### The 2027 report (paid, /rapport/)

A one-off report at https://zontijd.nl/rapport/ (also the home page). The buyer drops in a year of
their own meter data (CSV: a P1 reader's 15-minute export, for example HomeWizard's, Home
Assistant, or a supplier's hourly export). Their browser replays every hour under the 2027 rules
with real day-ahead prices and shows: what the end of net metering costs, the cheapest of the
~25 offers in `overstap.py`, whether a battery from `battery.py` pays off and which size, and the
3 habits worth most. Nothing is uploaded. Files: `web/rapport/` (page + `report.js`),
`web/rapport_prices.py` (hourly prices, written at deploy), `web/rapport_pay.py` (payment settings).

Before you upload, the page shows a free preview (what 2027 costs you). The full report opens after
paying. Until a payment link is set, the page keeps the free **Reserve** button (€9.99).

**Payments go through [Creem](https://www.creem.io)**, the merchant of record: Creem (Armitage Labs
OÜ, Estonia) is the seller on the receipt, collects the payment (iDEAL, card, Apple/Google Pay), pays
the VAT and handles refunds. Fee: 3.9% + $0.40 a sale, so about €9.25 of each €9.99. Payouts on the
1st and 15th, from €50, cost €7 or 1% (whichever is higher). To switch payments on:

1. Sign up at creem.io, finish the store and payout setup. Switch on "Test mode" to try first.
2. Creem > Developers > API keys: copy the key (test mode: starts with `creem_test_`).
3. On the S22 or any computer with Python: `cd ~/zontijd && git pull && sh setup_report.sh`
   It makes the product "ZonTijd 2027-rapport" (€9.99 incl. VAT) that returns to
   `https://zontijd.nl/rapport/?paid=<word>`, and prints the two GitHub settings:
   variable `REPORT_LINK` and secret `REPORT_KEY` (Settings > Secrets and variables > Actions).
   Creem replaces the return address's own `?paid=` with its own details (`checkout_id`,
   `order_id`, `product_id`, `signature`), so the page unlocks on a return for the report's product
   (taken from `REPORT_LINK`). `REPORT_KEY` is then only needed for codes you give friends.
4. Run the "Demo page" workflow (or push to main) to publish. Test with card 4111 1111 1111 1111,
   then run `sh setup_report.sh` again with the live key for the real link.

**Launch offer** (`web/launch.json`: 30% off until 31 Jan 2027). The setup scripts make Creem discount
codes `RAPPORT30` (report), `PLUS30` (subscriptions, first 12 months) and `JAAR30` (year passes) that
end on that date; the pages show the launch price with its end date and add the code to the buy
links. After the date nothing shows. To change it, edit `web/launch.json` and run the setup scripts
again. Keep it honest: a real end date, no "was" price.

By hand instead: in Creem make a one-time €9.99 product (tax inclusive) with success URL
`https://zontijd.nl/rapport/?paid=<your word>`, put its product link in `REPORT_LINK` and the word in
`REPORT_KEY` (several words, comma separated, is fine: one for friends). A Stripe or Mollie payment
link with the same return address also still works.

Withdrawal right (digital content): before paying, the buyer must tick that they want the report
straight away and that the 14-day right of withdrawal ends when they open it. Back from paying,
the report opens only on "Open my report"; until then "Cancel my purchase" opens a
short form. It goes through the Plus Worker (`POST /api/report/withdraw`): you get an email with the
details, the buyer a confirmation with date and time. If the Worker can't be reached (or is older than
this form: run `sh setup_plus.sh` again), the page offers a ready-made email instead. Refund such a cancellation within 14 days (Creem > Transactions > the payment >
Refund). The product description repeats the waiver, so it is on the checkout page.

The unlock is an honesty lock: the report runs in the buyer's browser, so someone handy could get
round it. For €9.99 that is fine. Refunds (less than €50 a year found) go by email to
hallo@zontijd.nl; refund in the Creem dashboard.

### Films on the site

**One answer everywhere:** the contract, battery and heat pump sums of `/contract/`, `/rapport/` and `/check/` all come from
`web/rapport/report.js` (`home()`); `tests/test_same_answer.py` opens the pages with the same bill and compares them.
On `/check/` the headline answer is free; the full list for the home is part of Plus.

**Business details:** `BUSINESS` in `web/assets/zt.js` holds the registered trade name and the 8-digit KVK number, for the footer
and `/voorwaarden/`. Both empty = nothing shows. No home address: this repository is public.

**Bubbles in the house** (start page): four dots, one bubble at a time. The amount in the first one is worked out at every
publish by `tools/example_saving.js`, from the example on `/contract/`; never type it. `tests/test_bubbles.py` compares both pages
and checks that a bubble never covers the house.

`web/assets/video/` holds two films with sound, each wide and tall: `demo` (70 seconds, NL/EN, on `/contract/`) and
`makelaars` (41 seconds, Dutch, on [/makelaars/](https://zontijd.nl/makelaars/), the page to send to estate agents; it is
not in the menu). They are filmed from the real pages with made-up data, see `tools/film/README.md`. Film them again when
a page or price in them changes, and when Plus Live opens. `web/assets/film.js` plays them.

### Energy year card, house score and today's tip (free, in the browser)

- `/jaar/`: three bill numbers become a card to share (`web/jaar/card.js` draws it) with "homes like yours" below it.
  The averages are CBS table 81528NED (per kind of home), typed into `BENCH` in `web/assets/engage.js`: **update them
  once a year**. The link preview picture is `web/jaar/og.jpg` (`node tools/jaar_og.js <local site>`).
  With your own meter it fills itself in: the trends page on the phone or Pi has a "Make my card" button (`yearcard.py`),
  and `/jaar/` reads a CSV of meter data. The button puts the yearly totals behind the `#` of the link, which a browser
  never sends to a website. Fewer than 330 days of readings = an estimate, and the card says from how many days. Set
  `YEAR_IMPORT_KWH`, `YEAR_EXPORT_KWH` and `YEAR_GAS_M3` from your bill to use those until the log covers a year.
- `/contract/`: the "money leaking" counter counts from 1 January, starting in 2027.
- `/apparaten/`: the house score (0-100) counts what is recorded and on time. It is not an energy label.
- `/vandaag/`: one tip a day, a weekly streak (3 tips a week) and monthly badges corrected for the season. Hourly
  prices come from `web/day_prices.py`, run by `pages.yml` every afternoon; without them the page uses a typical day and says so.

All sums are in `web/assets/engage.js` (`tests/test_engage.py`). Nothing the visitor fills in is sent anywhere.

### Bill Guard / Rekeningwacht (`/rekening/`)

- Monthly check: last year's usage and/or this year's (typed, from a bill, or from a meter photo) gives the expected
  yearly bill, the extra to pay or money back, and the monthly payment that fits. Netting counts up to 31 December 2026.
- Yearly bill check: prices, feed-in costs, readings and advance payments on the bill next to the contract and the meter.
- Free: the first check (it can be redone for 7 days) and whether the yearly bill is off, and by how much. Plus: every
  month, a reminder every four weeks (`guard_alerts` in `plus_cloud.py`), the line-by-line table and the letter.
- Sums in `web/assets/guard.js` (`tests/test_guard.py`). **Update `LAW` (energy tax) and `GRID` (grid costs) every January.**
- The browser is the only place with the readings. With Plus, the Worker keeps the outcome of the last check (`/api/guard`).

## Free daily tips: self sign-up (no GitHub for the user)

Anyone can sign up on zontijd.nl/setup/ ("Email me the tips"): they confirm their address by the link in
an email, then get tomorrow's plan every afternoon. They pause, change or delete it on zontijd.nl/tips/.
- Stored by the ZonTijd Worker (plus_worker.js) in a D1 database `zontijd-free` in Cloudflare's EU
  jurisdiction: email, language, questionnaire answers, location rounded to 0.1° (about 10 km). Unconfirmed sign-ups go after 7 days. Max 6 sign-ups per IP per hour.
- The daily run in zontijd-vrienden (template code) reads them with the same MAIL_API + MAIL_TOKEN
  and sends through the same email route (unsubscribe link in every mail). FREE_SIGNUPS=off skips them.
- Solar is fetched once per area (0.1°) for 1 kWp and scaled; Open-Meteo takes over when
  Forecast.Solar's free hourly limit says no.

Switch on (once, after `setup_mail.sh`):
1. `sh ~/zontijd/setup_free.sh` (makes the EU database, puts the newest Worker live with FREE=on; the
   saved Cloudflare token needs "D1 Edit", like the one for setup_backup.sh).
2. In this repo: Settings > Secrets and variables > Actions > Variables: `MAIL_API` = the Worker URL.
3. Actions > Demo page > Run workflow. /setup/ then offers "Email me the tips" and the menu shows it.

Switch off: `sh ~/zontijd/setup_free.sh off`. Sign-up and sending stop; data stays.
Limit: Resend's free plan sends 100 emails a day (3,000 a month), so around 90 daily users.

## Plus alerts (subsidies, contract, battery, rules)

The phone reruns the upgrade, battery and switch checks on your own data every day at 10:00
(`plus.py`) and only messages you when something moved enough to matter: a payback a year
shorter, a subsidy €100 higher, a battery €150 cheaper, a contract that saves €75+ a year, or a tax
or fee change worth €10+ a year. The first day you get one "Plus alerts are on" message. On the 1st
the monthly report ends with "🧾 ZonTijd saved you €X", set against the planned Plus price.

The **ZonTijd watch** workflow (`watch.py`, daily) reads the rvo.nl ISDE pages, the energy tax pages
and the feed-in fee tables, and sends one message plus an "Update the tables" issue when their
amounts change. Add your gemeente's scheme page as the repository variable `GEMEENTE_URLS`.

The phone pulls new code at 04:00 and restarts itself when there is any (`AUTO_UPDATE=off` to stop).
Switch the alerts off with `PLUS_ALERTS=off` in `~/.zontijd-env`.

## Selling Plus and Plus Live (self-service)

Customers sign up, get their alerts, stop, withdraw and delete their data themselves. Nothing to do
per customer. All free to run: Cloudflare Workers + KV (free plan), GitHub Actions, ntfy.

| Piece | What it does |
|---|---|
| `/plus/` | One price with a button that waits for the Worker: open = on sale, off = "nog niet te koop", no answer = "Kopen lukt nu even niet". Then the table Gratis of Plus and closed folds. Creem product links; Stripe Payment Links still work. One year paid once (`plus_once`, also iDEAL, no renewal) is the main button; the monthly subscription is in a fold. The yearly subscription is no longer offered. Guarantee on the one-off year (terms, `#garantie`): claims come by email within 180 days; refund in the Creem dashboard, then Plus ends. Test mode: only with `?test` in the address. |
| `/plus/mijn/` | My Plus: personal link, ntfy topic + test message, stop, withdraw (14 days, full refund), payment portal, delete data. |
| `/rapport/` | With a Plus link on the device: "Add Plus alerts" sends a year summary (average sunny/grey day per month, gas, contract). |
| `/plus/meter/` | Plus Live: what it is, prices and buying (on sale from 1 March 2027, `LIVE_FROM` in `web/assets/plus.js`, `buy()`). `/plus/` keeps one line about it at `#live`. |
| `/plus/live/` | Plus Live guide: old Android phone and Raspberry Pi, separate steps, troubleshooting. |
| `plus_worker.js` | Cloudflare Worker: Creem (or Stripe) webhooks (signature checked), personal links (stored hashed), summaries, buttons. Deletes everything when a subscription or year pass ends. |
| `creem_setup.py` | Makes the Creem products and links (Plus) or the report product + link (`setup_report.sh`). Safe to run again. |
| `plus_cloud.py` + `plus.yml` | Daily 10:05: reruns the Plus checks (`plus.py`) per subscriber and sends alerts; 1st-of-month receipt. Logs counts only. |
| `start.sh`, `setup_home.py`, `licence.py`, `find_reader.py` | Plus Live home device: one setup command, finds the P1 reader, checks the subscription once a day. No `PLUS_LINK` = own/friends install, no check. |

**Open it (once).** On the S22 (or any computer with Python):

```
cd ~/zontijd
git pull
sh setup_plus.sh
```

It asks a Cloudflare API token ("Edit Cloudflare Workers" template), a Creem API key
(`creem_test_...` first; a Stripe `sk_test_`/`sk_live_` key also works) and optionally a Resend key
(emails the personal link; free plan, needs DNS records for zontijd.nl at TransIP). With Creem it
creates six products: subscriptions `plus_month` €2.99, `plus_year` €29, `live_month` €4.99,
`live_year` €49 (card, Apple/Google Pay; Creem allows iDEAL only for one-time payments), and year
passes `plus_once` €29 and `live_once` €49 (one-time, iDEAL, end after 365 days by themselves). All
return to `/plus/mijn/`. It then shows the webhook address (`.../creem`): add it in Creem >
Developers > Webhooks and paste the signing secret back. Optionally give your own ntfy topic: Creem's
API only refunds whole payments, so when a renewed yearly plan is stopped early you get a message to
refund the unused months by hand. It deploys the Worker `zontijd-plus` and prints two things for
GitHub (Settings > Secrets and variables > Actions): variable `PLUS_API` and secret `PLUS_JOB_TOKEN`.
Then run the "Demo page" workflow once. Try it with card 4111 1111 1111 1111 on
`zontijd.nl/plus/?test`. To go live, run `sh setup_plus.sh` again with the live key (and add the
webhook again in live mode).
Past a few hundred subscribers, add a paid ntfy token as secret `PLUS_NTFY_TOKEN`.

In Creem, once: set the store's support email to hallo@zontijd.nl (My Plus's "Payment and
invoices" opens Creem's customer portal).

## Gift years of Plus (codes and a printed card)

One code = one ordinary one-time Plus year that somebody else gives, for example an estate agent to people who just
bought a home. Not for sale: you make the codes yourself.

| Piece | What it does |
|---|---|
| `/cadeau/` | Activate a code (the QR code opens `/cadeau/#CODE`; the part after `#` never reaches a server). Not in the menu, `noindex`. |
| `/cadeau/kaart/` | Print page: A4 landscape, double-sided, flip on the short edge, folded to A5. Every code is checked first. Linked from nowhere. |
| `gift.py` | `make`, `list`, `show`, `void`. Uses `~/.zontijd-plus`; on another computer set `PLUS_API` and `PLUS_JOB_TOKEN`. |
| `setup_gift.sh on` / `off` | Tables in the sign-ups database (D1), the newest Worker, switch `GIFT`. Leaves the free tips switch alone. Off: running gift years carry on. |

```
python gift.py make --count 3 --from "Makelaar X"
python gift.py list
python gift.py show <batch>
python gift.py void <batch>
```

- Codes are valid for 2 years, to the end of that month (`GIFT_VALID_YEARS` in `plus_worker.js`). The database keeps only
  hashes. The codes are recalculated from `gift_key` in `~/.zontijd-plus`: **keep a copy of that line and never change it**,
  or lost cards can't be reprinted. Setup refuses to make a new key when codes exist.
- A one-time year gets 365 days on top. With a subscription or Plus Live the code is not used and stays valid.
- 20 wrong codes an hour per internet address; right ones don't count, so a whole batch prints in one go.
- The daily Plus job deletes codes one year after their last valid day.

**Going live: Worker first, then the website** (merging publishes the website). On the S22, before merging:

```
cd ~/zontijd
git fetch origin claude/project-thread-pbflnj
git checkout FETCH_HEAD
sh setup_gift.sh on
git checkout main
```

Then merge, wait for the "Demo page" workflow, and try one code before you print cards.

## Straatdeal: neighbours who share one contractor

`/straatdeal/`: neighbours who want the same job (solar panels, gutters, windows) join a group and pay the group price. ZonTijd only brings them and the contractor together. **Switched off** until `setup_straatdeal.sh`; without it the page says that it isn't there yet, and nothing links to it.

| File | What |
| --- | --- |
| `plus_worker.js`, "Straatdeal" | Offers, groups and homes in the sign-ups database (D1, EU). `STREET` = `test`, `on` or off. |
| `straatdeal.py` | Your side: `add`, `list`, `date`, `export`, `done`, `close`. Same address and token as `gift.py`. |
| `setup_straatdeal.sh test` / `on` / `off` | Tables, the newest Worker and the switch. Asks for a token with D1 Edit. |
| `plus.yml` | The daily run: closes the answering time, sends waiting mails, deletes old data. |

A home counts only after its email address is confirmed, and one address counts once. A group belongs to a street, not to a postcode: two sides of one street often have different ones, so neighbours join with the link of the first.

```
sh setup_straatdeal.sh test                      # then open zontijd.nl/straatdeal/?test
python straatdeal.py add                         # only what the contractor agreed to in writing
python straatdeal.py list
python straatdeal.py date <street> 2027-03-12 --time "09:00-13:00"
python straatdeal.py export <street>             # after the answering time; only homes that said yes
python straatdeal.py done <street> --homes 5
```

People get 5 days to say yes. Afterwards the daily run looks at who said yes. Same price or lower: it goes ahead, and everyone gets a mail. Fewer homes and a higher price: everyone is asked again, and no yes counts for the new price. Too few: the date is off and the group waits. A group without enough homes stops after 60 days. Names and addresses go 60 days after the job or after stopping, unconfirmed sign-ups after 7 days.

Neighbours are asked through WhatsApp, Nextdoor or a printed note (two A5 on one A4, with a QR code). The links to `/straatdeal/` on `/alles/` and `/apparaten/` have `data-street-on` and only show when the switch is `on`.

The terms and the privacy statement tell about it (`#straatdeal`, English `#straatdeal-en`). Changing a period in `plus_worker.js` means changing it there too. To stop, first run `close` for each offer, so people get a mail; then `off`.

## Open P1 readers (SlimmeLezer+, ESPHome, Tasmota)

Instead of a HomeWizard P1 meter you can use any open P1 reader. Put one line in `~/.zontijd-env`:
- `P1_TYPE=esphome` for an ESPHome reader such as the SlimmeLezer+ (needs `web_server:` in its YAML;
  other sensor names via `ESPHOME_IDS`), with its IP as the P1 address;
- `P1_TYPE=dsmr` for a raw DSMR telegram over TCP (`ip:port`, default port 8088).
Test with `python p1.py <address>`.

## Check that everything works

On the phone, in Termux: `sh ~/zontijd/check.sh`

It prints ✅ / ❌ for the live script, its log, the P1 meter, Enphase, Zaptec or the OCPP charger, smart charging, Home Connect,
prices, ntfy and the phone's heartbeat, the dashboard, the last GitHub daily run, and whether
the phone's code is up to date. It only reads; it changes nothing.

## Health alerts

You get a ping when something stops, instead of silence:

- **Daily run failed:** straight away, with a link to the log.
- **No plan sent today:** checked around 16:00 (for when GitHub skips a run).
- **Phone offline:** the S22 checks in every 30 minutes; if it goes quiet for over an
  hour you get one alert, and one when it's back. A crash of the script restarts it by itself.
- **P1 meter unreachable** for 30 minutes (sent by the phone).

This uses a hidden ntfy topic, `<your topic>-sys`, that you don't need to subscribe to.
The hourly check also keeps GitHub from switching off the schedules after 60 days without commits.

## The 1 Feb 2027 switch to dynamic prices

ZonTijd uses the fixed Vandebron rates until `DYNAMIC_FROM` (default 2027-02-01), then
day-ahead prices. To be sure it works on the day:

- **Every Monday** a quiet check fetches real dynamic prices and pings you only if that
  fails. In the last two weeks before the switch it sends one "all good".
- **Test it now:** Actions → ZonTijd daily → Run workflow → tick
  "Send a test plan on dynamic prices". Your real plan is unchanged.
- Tests (`python -m unittest discover -s tests`) cover 31 Jan, 1 Feb and the two-day
  window that spans both, and run on every push.
