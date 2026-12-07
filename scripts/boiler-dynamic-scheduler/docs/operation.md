# Operation and troubleshooting

## Console messages

| Message | Meaning |
|---------|---------|
| `Price plan for YYYYMMDD: ...` | Tomorrow's cheapest hours were stored |
| `Fallback plan for YYYYMMDD: ...` | No price plan existed when the day started; the fixed schedule is locked for that day |
| `Boiler ON/OFF (price plan/fallback plan)` | Planned relay state changed |
| `Boiler ON (boost until HH:MM)` | Heating is enabled by a boost |
| `Boiler OFF (scheduler disabled)` | **Scheduler enabled** is off; only boosts can turn O1 on |
| `Boiler boost started/reset from button/web UI; ends at HH:MM` | Boost expiry set from the latest press or toggle |
| `Boiler boost cancelled from web UI` | The **Boost** toggle was turned off |
| `Boiler boost expired; resuming daily schedule` | Boost ended; scheduled heating can still keep O1 on |
| `Scheduler enabled/disabled from web UI` | The **Scheduler enabled** toggle changed |
| `Settings changed; re-planning YYYYMMDD` | Hours or fallback start hours changed; tomorrow's plan was discarded and is made again |
| `Fallback indicator ON/OFF` | Desired O2 indication state changed |
| `Virtual components unavailable (...)` | The panel could not be found; CONFIG defaults are used for the listed settings |
| `Could not update virtual component '...'` | Writing a status value to the panel failed; control continues |
| `Could not save boost expiry to KVS` | Boost works in memory; restart persistence is not guaranteed |
| `Price fetch failed (...); retrying in 30 min` | The price request failed, the prices are not published yet, or the data was incomplete |
| `Waiting for time sync; output left unchanged` | No valid time yet |
| `switch:N not found` | Wrong output configuration or unavailable component |

ON/OFF messages describe the desired state, not proof of successful switching.
Check the output status in the UI; `Switch.Set failed for switch:N` reports
command failures.

During DST changes, the listed clock times can repeat or skip an hour. For
example, `02:00 02:00 03:00` on the October change day means three elapsed
hours.

## Inspect stored plans

The **Boiler plan** panel shows today's and tomorrow's hours. For the raw data,
open **Advanced → KVS** and look at `boiler_plans`, or open
`http://192.168.0.48/rpc/KVS.Get?key="boiler_plans"`. The value looks like:

```json
[{"d":20261206,"s":"f","h":[2,3,4,12,13,14],"c":"6|2|12"},{"d":20261207,"s":"e","h":[1,3,5,10,22,23],"c":"6|2|12"}]
```

`d` is the Belgian date, `s` is the source (`e` = price plan, `f` = fallback), and
`h` contains elapsed-hour indexes from local midnight. On normal days, these
match clock hours. `c` records the settings used (hours per day, night start,
afternoon start); a future plan with other settings is discarded and made again.

To force a new plan for **tomorrow**, delete `boiler_plans` and restart the
script. This also locks today to the fallback.

## Fetch failures

| Error | Likely cause |
|-------|--------------|
| `HTTP 404, not published yet` | Tomorrow's prices are not published yet (normally around 13:00) |
| `HTTP 429` | Too many requests to Energy-Charts; the script retries in 30 minutes |
| `no complete price data` | The response is malformed, has a gap or `null` price, or doesn't cover every hour of the day |
| `error -104` | Timeout; check internet access and DNS |
| `error -108` / `-14` | Response too large for the device |
| `error -114` | Network, DNS or TLS failure |

The script requests one Belgian day at a time from
`https://api.energy-charts.info/price?bzn=BE&start=...&end=...`. You can open
that address in a browser to see what the device receives. A plan is saved
only when every hour of that day has a price. See
[algorithm.md](algorithm.md#fetching-and-validating-prices) for the checks.

## Memory

All scripts on the device share one memory pool of about 25 KB. Measured on a
Pro 2 with firmware 2.2.0 and no other scripts:

| Moment | Memory used by the script |
|--------|---------------------------|
| Running, between fetches | about 9.2 KB |
| Highest point (during the price fetch) | about 20.4 KB |

Check the current values with
`http://192.168.0.48/rpc/Script.GetStatus?id=1`: `mem_used`, `mem_peak` (highest
since the script started) and `mem_free` (free for all scripts). If you run
other scripts, restart this one after 13:15 so it fetches prices, then check
that `mem_free` stays above a few KB. If a script stops with `out_of_memory`,
the relays keep their last state.

## Operator checks

Perform these checks before enabling **Run on startup**:

1. **Expected event**: during a planned hour, the relay turns on within 15
   seconds; outside planned hours, it turns off.
2. **Manual override**: toggle the relay in the web UI. The script restores the
   planned state immediately.
3. **Restart**: stop and start the script. The console shouldn't print a new
   plan for an existing day, and the relay state should remain correct.
4. **API failure**: after 13:15 and before tomorrow's plan is stored,
   temporarily disconnect the internet (for example, unplug the router's
   internet cable) and restart the script. The console should report
   `Price fetch failed (error ...)` and retry 30 minutes later, while today's
   plan continues. Reconnect afterward; the next retry stores the price plan.
5. **Reboot**: once auto-start is enabled, reboot the device and confirm the
   relay returns to the planned state after time sync.
6. **Boost**: outside scheduled hours press the first button. O1 should turn on
   immediately, remain on for the boost duration (default one hour), then return to the schedule within
   15 seconds. A second press should reset the expiry, not add another hour.
   Press during a scheduled hour and verify the schedule is not changed.
7. **Boost restart**: restart during a boost and confirm only its remaining time
   resumes. Check an expired persisted boost does not start a new hour.
8. **Indicator**: O2 stays on all day with a fallback plan, even when O1 is off
   or boosting. With a stored price plan O2 stays off, even if tomorrow's API
   fetch fails. A manual O2 change is reverted.
9. **Panel**: the **Boiler scheduler** group shows **Boiler status** and
   **Boiler plan** matching the console. Turn **Boost** on: O1 turns on and the
   status shows `boost until HH:MM`. Turn it off: the boost is cancelled. Press
   the physical button: the **Boost** toggle turns on.
10. **Scheduler enabled**: during a planned hour, turn it off. O1 and O2 turn
    off within seconds and the status shows `scheduler disabled`. Turn it back
    on and the plan resumes.
11. **Settings**: after tomorrow's plan appears (after 13:15), change
    **Heating hours per day** to 4. Within 15 seconds the console shows
    `Settings changed; re-planning ...`, followed by a new price plan with 4
    hours; today's hours stay the same. Set it back to 6 afterward.

## Settings and reporting

### Settings

Everyday settings are virtual components that the device creates from the
`@meta` block at the top of [script.js](../script.js) when the script starts
([managed virtual components](https://shelly-api-docs.shelly.cloud/gen2/Scripts/APIs/Virtual#managed-virtual-components),
firmware 2.0.0+, group membership 2.2.0+). They appear as the **Boiler
scheduler** group on the home page and under **Components**. They belong to the
script: deleting the script deletes them. The script uses 9 of the device's 10
virtual component slots.

| Component | Role in `@meta` | Range | Takes effect |
|-----------|-----------------|-------|--------------|
| Scheduler enabled | `en` | on/off | Immediately |
| Heating hours per day | `hr` | 1–12 | Tomorrow's plan; today is never changed |
| Boost duration | `bm` | 5–240 min | Next boost |
| Night start hour | `ns` | 0–23 | Tomorrow's plan; start of the night fallback block |
| Afternoon start hour | `ds` | 0–23 | Tomorrow's plan; start of the afternoon fallback block |

The read-only **Boiler status** (`st`), **Boiler plan** (`pl`) and **Boost**
(`bo`) components and the **Boiler scheduler** group (`grp`) complete the
panel. The script fills the group at startup.

Values are persisted on the device and kept when the script is updated. The
script rounds non-integer values and clamps them to the ranges above. If the
components are missing, the matching `CONFIG` defaults are used. Hours and
start hours are read on every tick; a change is detected within 15 seconds.

Wiring-related settings (output and input IDs, bidding zone, KVS keys, fetch
time) remain in `CONFIG`; change them only by editing the script. Input type and
detachment are device settings (see [installation](installation.md)), not script
settings. The script uses no credentials. Anyone on the network who can open
the device web page can change the settings, so protect the device with a
password under **Settings → Authentication**.

### Reporting

- **Panel**: **Boiler status** shows the current state and reason; **Boiler
  plan** shows today's and tomorrow's hours and their source; **Boost** shows
  whether a boost is running. Status values are not persisted (no flash wear)
  and are written only when they change. They are also available through RPC
  (`Text.GetStatus`, `Boolean.GetStatus`) and integrations such as Home
  Assistant, and generate `text.change` / `boolean.change` events for webhooks.
- **Console**: the script logs plans, state changes, boosts, settings changes
  and errors. Console logs are not a durable history.
- **O2 light**: physical fallback indication.

Not implemented, but possible later: a custom local page via
[HTTPServer.registerEndpoint](https://shelly-api-docs.shelly.cloud/gen2/Scripts/APIs/HTTPServer),
[MQTT.publish](https://shelly-api-docs.shelly.cloud/gen2/Scripts/APIs/MQTT)
to a broker, or [Shelly.emitEvent](https://shelly-api-docs.shelly.cloud/gen2/Scripts/APIs/Shelly)
for integrations.
## Recovery

To keep the boiler off temporarily, turn **Scheduler enabled** off; boosts still
work. To cancel a boost, turn **Boost** off.

To run the boiler manually, stop the script first; while it runs, it reverts
manual changes. The relay keeps its last state when the script stops.
A stopped script cannot cancel a persisted boost: delete `boiler_boost_until`
under **Advanced → KVS** before restarting, or turn **Boost** off after
restarting. Both outputs retain their last states while the script is stopped,
and the panel stops updating.
