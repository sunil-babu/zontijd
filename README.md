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

Variables:

| Name | Example | What |
|---|---|---|
| `LAT`, `LON` | `52.09`, `5.12` | Rough location (2 decimals is enough) |
| `KWP` | `4.5` | Total panel power in kWp |
| `TILT` | `35` | Panel angle, 0 = flat |
| `AZIMUTH` | `0` | 0 = south, -90 = east, 90 = west |
| `SUPPLIER_MARKUP` | `0.02` | Vandebron markup per kWh, excl. VAT |
| `WASHER_KWH`, `DRYER_KWH` | `1.0`, `2.5` | Energy per run |
| `EV_KWH`, `EV_HOURS` | `30`, `4` | Typical charge and how long it takes |
| `EV_FROM`, `EV_UNTIL` | `0`, `24` | Hours the car is usually home |

Then go to **Actions → ZonTijd daily → Run workflow** to test.

## How it decides

Each slot's cost = grid kWh × all-in price + own-solar kWh × what that solar would
have earned if exported. Until 31 Dec 2026 net metering (saldering) makes solar
timing almost neutral; from 1 Jan 2027 using your own solar matters much more, and
the script switches automatically (`NET_METERING=auto`).
