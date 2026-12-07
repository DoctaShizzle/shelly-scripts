# Algorithm and design decisions

This document explains how the script decides when the boiler may heat, and
why it works this way. For installation and daily use, see
[installation.md](installation.md) and [operation.md](operation.md).

## Overview

Every Belgian calendar day (midnight to midnight, Europe/Brussels) gets exactly
one **plan**: a list of hours in which O1 is on. A plan is either:

- a **price plan** (`s: "e"`): the cheapest hours of that day according to the
  day-ahead market, or
- a **fallback plan** (`s: "f"`): a fixed schedule, used when no price plan
  exists when the day starts.

Plans are stored in KVS (`boiler_plans`) so they survive restarts. A boost
(button or panel toggle) can turn O1 on in addition to the plan, but never
changes the plan.

```text
13:15 ─► fetch tomorrow's prices ─┬─ complete ─► store price plan for tomorrow
         (retry every 30 min)     └─ failed ───► retry; nothing stored
00:00 ─► does today have a plan? ─┬─ yes ──────► use it
                                  └─ no ───────► lock the fallback plan for today
every 15 s ─► O1 = boost active OR (enabled AND current hour in today's plan)
              O2 = enabled AND today's plan is a fallback plan
```

## Price data source

### Decision

Prices come from the [Energy-Charts API](https://api.energy-charts.info/) by
Fraunhofer ISE:

```text
https://api.energy-charts.info/price?bzn=BE&start=<unix>&end=<unix>
```

The API needs no account or token. The script requests one Belgian day:
`start` is local midnight in UTC seconds, and `end` is one second before the
next local midnight, because `end` is inclusive.

The data is licensed under CC BY 4.0; the response attributes it to
Bundesnetzagentur | SMARD.de. These are the same EPEX day-ahead prices that
ENTSO-E publishes: in a comparison for one day in December 2026, all 96
quarter-hour prices for Belgium were identical in both sources.

### Why not ENTSO-E

The first version used the ENTSO-E Transparency Platform (document type A44).
On the target device, it ran out of memory: the script stopped with
`out_of_memory`, and the device appears to have rebooted at the same time.

Measured on a Shelly Pro 2, firmware 2.2.0. All scripts on the device share one
memory pool of about 25.2 KB.

| Measurement | Result |
|-------------|--------|
| ENTSO-E response for one day | 14,786 bytes of XML (96 quarter-hour prices) |
| ENTSO-E fetch only, in an otherwise empty script | 22,050 bytes peak |
| ENTSO-E fetch plus a minimal parse | 23,870 bytes peak |
| Scheduler without a fetch | about 9.2 KB in use, 13.7 KB peak at startup |

The fetch alone used nearly the whole pool, so it can't run inside or next to
the scheduler.

The response could not be made smaller:

- The ENTSO-E guide ([Response Time Period 3](https://transparencyplatform.zendesk.com/hc/en-us/articles/12786736668180))
  states that energy prices (article 12.1.D) are always returned for whole
  days, whatever `periodStart` and `periodEnd` are. Tests confirmed this:
  shorter periods still returned the full day.
- The optional parameters in the
  [API documentation](https://documenter.getpostman.com/view/7009892/2s93JtP3F6)
  don't help. `offset` pages through time series, and there is only one per
  day. `curveType=A01` lists every slot, which is larger than the default A03.
  `classificationSequence_AttributeInstanceComponent.position` selects a series,
  not a time range.
- A compressed (gzip) response is available, but the device can't decompress it.
- HTTP range requests are ignored.

Two other options were rejected:

- **Two scripts taking turns**: the scheduler stops, a separate script fetches
  and stores the plan, then restarts the scheduler. With about 1.3 KB left at
  the peak, any extra allocation or firmware change could crash it. A crash at
  that moment leaves the relay in its last state.
- **A relay service** (for example Home Assistant fetching ENTSO-E and passing
  the result on): this works, but adds a second system to install and keep running.

### Energy-Charts measurements

| Measurement | Result |
|-------------|--------|
| Response for one day | 1,877 bytes of JSON |
| Fetch plus `JSON.parse`, in an otherwise empty script | 9,758 bytes peak |
| Scheduler including the fetch | 20,440 bytes peak; 9.2 KB in use and 16.0 KB free afterward |

That leaves about 4.8 KB free at the peak with no other scripts running.
Other scripts on the same device reduce this headroom. Measure again if you
add one (see [operation.md](operation.md#memory)).

### Trade-offs

- Energy-Charts is a free service without a service-level agreement. When it is
  unavailable, the existing plan continues and the next day may fall back to
  the fixed schedule.
- It answers `HTTP 404` (`no content available`) until the day's prices are
  published, and may answer `HTTP 429` when called too often. The script makes
  at most one request every 30 minutes.
- If the response format changes, the strict validation rejects it and the
  fallback is used. The response's `deprecated` field announces planned changes.

## Fetching and validating prices

1. From 13:15 Belgian time, if tomorrow has no plan, the script requests
   tomorrow's prices. Day-ahead prices are normally published around 13:00.
2. If the request fails, the response is not `HTTP 200`, or the data is
   incomplete, the script logs `Price fetch failed (...)` and tries again
   30 minutes later. It keeps retrying until midnight.
3. The response is parsed with `JSON.parse`. Malformed JSON is rejected.
4. `unix_seconds` and `price` must be arrays of equal length. The first two
   timestamps set the slot length, which must be 15, 30 or 60 minutes. Every
   following timestamp must be exactly one slot later. A gap, duplicate or
   unsorted timestamp rejects the whole response.
5. Every price must be a number. A `null` price means that slot isn't
   published, so the response is rejected.
6. Slots outside the requested day are ignored. Each remaining slot adds its
   price to the local hour it falls in.
7. Every hour of the day must be fully covered: 4 quarter-hours, 2 half-hours
   or 1 hour. The hourly price is the average of its slots.

A plan is stored only when all checks pass. Incomplete data never produces a
partial plan.

## Choosing the cheapest hours

The script picks the **Heating hours per day** cheapest hours (default 6),
repeating this:

1. Find the hour with the lowest average price that is not chosen yet. On a tie,
   the earlier hour wins.
2. Add it to the plan.

The hours don't need to be consecutive. The list is then sorted by time, so
the console and panel show it in order.

Hours are counted as **elapsed hours since local midnight**, not clock hours.
This keeps the number of hours correct on daylight-saving days:

- On the last Sunday of March the day has 23 hours and 02:00 doesn't exist.
- On the last Sunday of October the day has 25 hours and 02:00 occurs twice.

The script calculates Belgian time itself (EU rules: summer time from 01:00 UTC
on the last Sunday of March to 01:00 UTC on the last Sunday of October).
The device only needs correct UTC time from NTP.

## Fallback schedule

When a day starts without a price plan, the script locks a fixed plan for the
whole day. It is never replaced by a price plan later that day, so the day
keeps its number of heating hours.

The daily hours are split over two blocks:

- The **night block** starts at **Night start hour** (default 02:00) and gets
  the larger half. With 6 hours, that is 3; with 7, it is 4.
- The **afternoon block** starts at **Afternoon start hour** (default 12:00)
  and gets the rest.

If a start hour doesn't exist (02:00 on the spring DST day), the block starts at
the next hour that does. If the blocks overlap, the second one continues after
the hours already taken. A block that runs past midnight continues at the start
of the same day.

While a fallback plan is active, O2 (the fallback light) is on all day.

## Plan lifecycle

- **Today's plan never changes.** Changing settings, restarting the script or a
  failed fetch doesn't affect it.
- **Tomorrow's plan is made again when the settings change.** Each plan stores
  the settings it was made with (`c`, for example `6|2|12`). If tomorrow's plan
  has other settings, it is discarded and fetched again, or the fallback is
  used at midnight.
- **Old plans are removed** when a new plan is stored. Only today and later are
  kept.

## Control loop

Every 15 seconds, and immediately after a relevant event (button press, panel
change, output change by someone else, new plan), the script calculates the
desired state:

- **O1 (boiler)** is on when a boost is active, or when the scheduler is
  enabled and the current elapsed hour is in today's plan.
- **O2 (fallback light)** is on when the scheduler is enabled and today's plan
  is a fallback plan.

If an output differs from the desired state, the script switches it. This also
reverts manual changes. Until the device has valid time, the outputs are left
unchanged.

A boost sets an end time: now plus **Boost duration**. A new boost while one is
running sets a new end time instead of adding time. The end time is stored in
KVS (`boiler_boost_until`), so a restart continues only the remaining time.
