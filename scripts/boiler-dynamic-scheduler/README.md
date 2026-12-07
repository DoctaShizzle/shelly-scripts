# Boiler dynamic scheduler

Plans 6 hours (adjustable) for an electric warm-water boiler on every Belgian
calendar day, using the cheapest day-ahead market hours from the
[Energy-Charts API](https://api.energy-charts.info/). The selected hours do not
need to be consecutive. No account or API token is needed.

If no validated price plan exists for a day, the script runs a fixed fallback
schedule: by default **02:00–05:00 and 12:00–15:00** Belgian time.

A **Boiler scheduler** panel on the device home page shows the status and plan
and holds the settings and a boost toggle.

| Item | Value |
|------|-------|
| Target device | Shelly Pro 2: O1 (`switch:0`) boiler, O2 (`switch:1`) fallback light, first input (`input:0`) boost button |
| Firmware | 2.2.0 or newer (managed virtual components with group membership). Tested on a Pro 2 with 2.2.0 |
| Market | Belgium, day-ahead prices for bidding zone `BE` (data: Bundesnetzagentur \| SMARD.de, CC BY 4.0, via Energy-Charts) |
| Time zone | Europe/Brussels, computed by the script; the device needs only NTP time |
| Effect | Controls both outputs and overrides manual output changes; input button and panel toggle start extra heating; creates 9 virtual components; makes one HTTPS request per day (more when retrying) |

## Behavior

- **Daily plan**: each Belgian calendar day (midnight to midnight) gets one
  plan of 6 elapsed hours (the **Heating hours per day** setting). This
  includes the 23- and 25-hour DST days.
- **Price plan**: after 13:15 local time, the script fetches tomorrow's
  day-ahead prices, averages them per hour (15-minute prices are supported),
  and stores the cheapest hours in KVS. Ties go to the earlier hour. See
  [Algorithm and design decisions](docs/algorithm.md) for the details and for
  why Energy-Charts is used instead of ENTSO-E.
- **API failure**: an API failure does not invalidate an existing plan. Fetches
  are retried every 30 minutes until the end of the day. If tomorrow still has
  no price plan at midnight, the fixed fallback is locked for that whole day.
  A day never switches plans midway, so the daily plan keeps its hour count.
  Outages, late installation, relay errors and boiler protections can reduce
  actual heating time; the script does not catch up missed hours.
- **Boost button**: a press on `input:0` (`btn_down`, button mode) or turning
  on the **Boost** toggle immediately enables O1 for the boost duration
  (default one hour). Each further press resets the expiry to one boost
  duration from the latest press. Turning the toggle off cancels the boost. The
  normal plan is unchanged; heating is enabled when either the schedule or boost
  is active. Overlap is not added back later. Expiry is enforced on the next
  tick, within 15 seconds.
- **Fallback light**: O2 is on throughout a day with a fallback plan, including
  outside heating hours and during boosts. It is off for a price-plan day.
  Tomorrow's fetch failure alone does not turn it on today.
- **Scheduler enabled**: when turned off in the panel, O1 and O2 stay off
  except during a boost. Planning continues, so turning it back on resumes the
  current plan immediately.
- **Settings**: hours per day (1–12) and the two fallback start hours never
  change today's plan. A plan for tomorrow made with other settings is discarded
  and planned again (new price fetch, or fallback at midnight). Boost duration
  applies to the next boost. See [Settings](docs/operation.md#settings).
- **Enforcement**: every 15 seconds, and immediately after any relay change, the
  relay is set to the planned state. Manual changes from the app, web UI or a
  wired input are reverted, except for the supported boost button.
- **Restart**: plans are stored in KVS (`boiler_plans`) and reloaded at startup.
  On first installation, the current day uses the fallback.
  Boost expiry is stored separately in `boiler_boost_until`: restarts resume
  only the remaining time, including across midnight. Expired boosts are cleared.
  If saving fails, the boost still runs in memory and a warning is logged;
  reboot recovery cannot then be guaranteed.
- **No time sync**: both outputs are left unchanged until the device has valid
  time. Button presses are rejected and logged until then. Persisted expiry uses
  UTC time, so clock corrections can alter the remaining duration.

The boiler thermostat and protection devices remain in charge. A scheduled hour
only allows heating; it doesn't force the boiler to heat.

## Documentation

- [Installation](docs/installation.md): step-by-step beginner guide covering
  wiring, output and input setup in the web UI, creating, running and
  auto-starting the script, the panel, and uninstalling
- [Operation and troubleshooting](docs/operation.md): console messages, stored
  plans, fetch errors, memory, operator checks, settings and reporting
- [Algorithm and design decisions](docs/algorithm.md): how plans are made,
  validated and enforced, and why the price source was chosen

## Usage, verification and recovery

After installation the script runs unattended. Use the **Boiler scheduler**
panel on the device home page to see the status and plan, start or cancel a
boost, disable the schedule or change settings. The device console shows the
daily `Price plan` or `Fallback plan` line and the `Boiler ON/OFF` transitions.
Before enabling **Run on startup**, complete the
[operator checks](docs/operation.md#operator-checks): planned on/off,
manual-override reversal, restart, API failure, reboot, boost, panel and
settings.

To keep the boiler off, turn **Scheduler enabled** off. To operate the boiler
manually, stop the script; the relay keeps its last state.
For removal, see [Uninstall](docs/installation.md#uninstall).

## Unit tests

Prerequisite: Node.js 22 or later; no packages are needed. From the repository
root:

```powershell
node --test "scripts\boiler-dynamic-scheduler\tests\*.test.js"
```

The tests mock the Shelly APIs and Energy-Charts responses. They cover DST
days, 15-minute and hourly prices, cheapest-hour selection, fallback locking,
persistence across restarts, retry limits, unpublished days (HTTP 404),
malformed, gapped and incomplete responses,
time-sync waits, override reversal, button and toggle boosts,
expiry/restart/overlap, fallback indication, panel status updates, the enable
toggle, configurable fallback blocks, re-planning after settings changes and
operation without virtual components. They don't prove compatibility with the
device firmware; use the operator checks for that.

### Firmware limits found on a Pro 2 with 2.2.0

Keep these in mind when editing the script. The tests emulate the handle crash,
`Group.Set` and the missing `sort`, but not the size or stack limits:

- The firmware reads only about the first 1 KB of the `@meta` block and ignores
  the rest. Roles past that point are not created, and requesting a handle for
  such a role reboots the device. The block uses short role names to stay under
  the limit. Before requesting handles, the script checks with
  `Shelly.GetComponents` which of its roles exist.
- Group members can't be declared in `@meta` within that size, so the script
  sets them with `Group.Set` at startup.
- The script stack is small: about six nested calls with nested expressions
  overflow it. Keep call chains shallow and expressions flat, and run `tick`
  from a fresh timer (`requestTick`) when a callback triggers it.
- `Array.prototype.sort` does not exist; use `sortNumbers`.
- All scripts share about 25 KB of memory. The scheduler peaks at about
  20.4 KB while it fetches prices. A larger response (such as ENTSO-E's
  15 KB XML) makes the script stop with `out_of_memory`. See
  [algorithm.md](docs/algorithm.md#price-data-source).

## Configuration

Everyday settings are edited in the panel; see
[Settings](docs/operation.md#settings). Wiring and service settings are in
`CONFIG` at the top of [script.js](script.js), below the `@meta` block. The
`boostMinutes`, `hoursPerDay` and fallback start values are only used when the
panel is unavailable.

| Key | Default | Meaning |
|-----|---------|---------|
| `switchId` | `0` | Relay that switches the boiler (`0` = O1, `1` = O2) |
| `fallbackSwitchId` | `1` | O2 fallback indicator; must differ from `switchId` |
| `boostInputId` | `0` | First physical input, configured as an enabled momentary button |
| `boostMinutes` | `60` | Default boost duration |
| `hoursPerDay` | `6` | Default hours planned per day |
| `fallbackNightStartHour` / `fallbackDayStartHour` | `2` / `12` | Default fallback block starts; the night block gets the larger half |
| `biddingZone` | `BE` | Energy-Charts bidding zone (Belgium) |
| `apiUrl` | `https://api.energy-charts.info/price` | Price API endpoint |
| `fetchAfterLocalMinutes` | `13:15` | Earliest time to fetch tomorrow's prices |
| `retryIntervalSec` | `1800` | Delay between failed fetches |
| `plansKey` | `boiler_plans` | KVS key for stored plans |
| `boostKey` | `boiler_boost_until` | Persistent UTC boost expiry |

The script stores no credentials. Price data: Bundesnetzagentur | SMARD.de,
licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
retrieved through Energy-Charts (Fraunhofer ISE).
