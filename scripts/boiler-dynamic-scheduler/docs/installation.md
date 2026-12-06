# Installation

This guide assumes you have never used Shelly scripts before. It uses only the
device's own web page in a browser; no programming tools are needed. Follow the
steps in order and don't skip the checks.

Throughout this guide, `192.168.0.48` is the address of the Shelly Pro 2. If your
device has another address, use that instead.

## What you will end up with

- Output 1 (O1) switches the boiler during the 6 cheapest hours of each day,
  or during a fixed fallback schedule when no prices are available.
- Output 2 (O2) switches a light that is on all day when the fallback schedule
  is in use.
- A press on the button wired to input 1 gives one extra hour of heating.
- A **Boiler scheduler** panel on the device's home page shows what the script
  is doing and lets you change its settings.

## 1. Check the prerequisites

| Requirement | How to check |
|-------------|--------------|
| Shelly Pro 2 with firmware **2.2.0 or newer** | Open `http://192.168.0.48/`. The line at the bottom of the page shows the firmware, for example `Shelly Pro 2 EC6260905A8C| 2.2.0| ...` |
| A computer on the same network as the Shelly | The page above opens |
| Device has internet access and the correct time | The date and time at the bottom of the page are correct |
| Boiler, light and button are wired | See step 2 |
| An ENTSO-E API token | See step 3; registration can take a few working days |

The script needs firmware 2.2.0 or newer because it lets the device create the
settings and status panel automatically. On older firmware the script will not
start. Update the firmware under **Settings → Firmware** first.

## 2. Electrical prerequisites

Have this done or checked by a qualified electrician.

- Check that the boiler load is within the Pro 2 relay rating. If not, let O1
  drive a suitably rated contactor that switches the boiler.
- Keep the boiler's own thermostat and safety cut-out in the circuit. The script
  only *allows* the boiler to heat; the thermostat still decides.
- Wire the boiler (or its contactor) to **O1** and the fallback light to **O2**.
- Wire a momentary push button (one that springs back) to the first input,
  marked **SW1** or **I1** on the device. In the web page and the API, this is
  called **Input (0)**: Shelly counts from 0.

## 3. Get an ENTSO-E security token

The day-ahead prices come from the ENTSO-E Transparency Platform. You need a
free account and a personal token (a long code that works like a password).

1. Register at the [ENTSO-E Transparency Platform](https://transparency.entsoe.eu/)
   and confirm your email address.
2. Send an email to `transparency@entsoe.eu` with the subject
   **Restful API access**. In the body, write the email address of your account.
3. Wait for the confirmation. This can take a few working days.
4. Log in, open **My Account Settings** and click **Generate a new token**.
   Copy the token.

Treat the token like a password: don't post it in chats, forums or Git.

You can install and test the script before you have a token. It then uses the
fallback schedule and prints `No ENTSO-E token` in the console.

## 4. Open the device web page

1. On the computer, open a browser and go to `http://192.168.0.48/`.
2. The **Home** page shows two output cards and two input cards. The left menu
   contains **Home**, **Actions**, **Schedules**, **Settings**, **Scripts**,
   **Components** and **Advanced**. Click **Advanced** to show **KVS**.
   On some firmware versions **Scripts** is also listed under **Advanced**.

If the page asks for a password, device authentication is enabled; log in with
the password you set.

## 5. Configure output 1 (boiler) and the boost button

By default, each input directly switches its output. The script must be in sole
control of the boiler, so the input is disconnected from the output
("detached") and the first input is made a push button.

1. On **Home**, click the first output card. On your device it is named
   **Shelly Pro 2 Test**. The **Output settings** page opens.
   You can also go directly to `http://192.168.0.48/#/switch/0/settings`.
2. Click **Input/Output settings**.
3. Make these choices:

   | Setting | Choose | Why |
   |---------|--------|-----|
   | **Select input mode for Input (0)** | **Button** | The boost button is a momentary push button |
   | **Set output type** | **Detached - Input is separated/not changing state of the output/relay** | The button must not toggle the boiler directly; the script handles it |
   | **Action on power on** | **Turn OFF** | After a power failure, the boiler stays off until the script has restarted and checked the time (normally less than a minute) |

4. Click **Save** under these settings.
5. Back on **Output settings**, click **Timers** and make sure **Auto on** and
   **Auto off** are both disabled. Save if you changed anything.
6. Optionally, click **Name** and rename the output to `Boiler`.
7. Make sure **Lock inputs** is disabled. When locked, the device ignores the
   boost button.

## 6. Configure output 2 (fallback light)

1. Go back to **Home**, click the second output card (**Output (1)**), or go
   directly to `http://192.168.0.48/#/switch/1/settings`.
2. Click **Input/Output settings**.
3. Set **Set output type** to **Detached** and **Action on power on** to
   **Turn OFF**. Leave the input mode of Input (1) as it is.
4. Click **Save**.
5. Under **Timers**, make sure **Auto on** and **Auto off** are disabled.
6. Optionally, rename the output to `Fallback light`.

## 7. Remove conflicting automations

Nothing else may switch O1 or O2, or the script and the other automation will
fight each other.

1. Click **Schedules** in the left menu. Delete or disable any schedule that
   switches an output. A schedule that only runs `Shelly.Update` (automatic
   firmware updates) can stay.
2. Click **Actions** and remove actions that switch O1 or O2.
3. Also check the Shelly Smart Control app or cloud scenes, if you use them.

## 8. Store the ENTSO-E token on the device

The token is stored in the device's Key-Value Store (KVS), not in the script,
so it never ends up in this repository.

1. In the left menu, click **Advanced → KVS**.
2. Click the **+** button (**Add new KVS item**).
3. In **Key**, type exactly: `entsoe_token`
4. Leave **Format as JSON** unchecked.
5. In **Value**, paste the token. Make sure there are no spaces or line breaks
   before or after it; the page warns that invisible characters count too.
6. Click **Create**. The list now shows one item, `entsoe_token`.

Anyone who can open the device web page can read KVS values. Protect the device
with a password under **Settings → Authentication** once the installation works.

Skip this step if you don't have a token yet. The script then uses the fallback
schedule, and you can add the token later without restarting the script.
Alternatively, create the item now with a placeholder value such as
`REPLACE_WITH_ENTSOE_TOKEN`. The script then prints
`Price fetch failed (HTTP 401)` after 13:15 and keeps using the fallback.

To replace the value later: open **Advanced → KVS**, click the
`entsoe_token` card, select the old value in **Value** (**Ctrl+A**), paste the
real token, and click **Save**. The card footer shows the length; a real
token is 36 characters long. The script uses the new token at its next fetch
attempt (within 30 minutes after 13:15); no restart is needed.

## 9. Create the script

1. Open [script.js](../script.js) and copy **all** of its contents. On GitHub,
   click **Raw**, press **Ctrl+A** and then **Ctrl+C**. The first line must
   start with `/* @meta {`: the device reads this block to create the panel.
2. On the device page, click **Scripts** in the left menu, then
   **Create script**.
3. In **Script name**, enter `boiler-dynamic-scheduler`.
4. Click in the editor (the large area with line number `1`), select
   everything that is already there (**Ctrl+A**), and paste with **Ctrl+V**.
   Nothing may come before the `/* @meta {` line.
5. Click the save button: the floppy-disk icon next to **Run** at the top of
   the editor (or press **Alt+S**). The address bar changes to
   `#/script/1`: the script is saved but not running yet.
6. Do **not** enable **Run on startup** yet; you will do that after testing.
   On the **Scripts** page, the script card shows `Stopped!` and a
   **Run on startup** switch that must stay off for now.

## 10. Start the script and watch the console

1. On the **Scripts** page, click the script card to open it, then click
   **Run** at the top of the editor. The **Console** is below the editor;
   keep **Only script logs** checked.
2. Within a few seconds you should see lines like these (times and hours depend
   on the date and current time):

   ```text
   Fallback plan for 20261206: 02:00 03:00 04:00 12:00 13:00 14:00
   Boiler OFF (fallback plan)
   Fallback indicator ON
   ```

   On the first day the script always uses the fallback, because there are no
   prices yet. O2 (the light) is therefore on today.
3. After 13:15 Belgian time, the script fetches tomorrow's prices. Expect:

   ```text
   Price plan for 20261207: 01:00 03:00 05:00 10:00 22:00 23:00
   ```

   From tomorrow on, the price plan is used and the light is off.

If **Run** shows an error that begins with `vc:`, the device could not create
the panel; see [Troubleshooting](#troubleshooting).

## 11. Find the panel on the home page

Starting the script creates a group of virtual components called
**Boiler scheduler**. Open **Home** (or **Components** in the left menu) to see
it:

| Name | Type | What it does |
|------|------|--------------|
| **Boiler status** | read-only text | Current state, for example `Boiler ON - price plan`, `Boiler OFF - fallback plan`, `Boiler ON - boost until 15:30` or `Boiler OFF - scheduler disabled` |
| **Boiler plan** | read-only text | Hours planned for today and tomorrow, and whether they come from prices or the fallback |
| **Boost** | toggle | Turn on to start a boost; turn off to cancel it. Also turns on when the physical button is pressed |
| **Scheduler enabled** | toggle | Turn off to keep the boiler and light off (boosts still work). Turn on to resume the plan immediately |
| **Heating hours per day** | number, 1–12 h | Hours planned per day (default 6) |
| **Boost duration** | number, 5–240 min | Length of a boost (default 60) |
| **Night start hour** | number, 0–23 | Start of the night fallback block (default 2 = 02:00) |
| **Afternoon start hour** | number, 0–23 | Start of the afternoon fallback block (default 12 = 12:00) |

The panel appears only while the script has run at least once. If it is
missing, check that the script shows **Stop** (it is running) under **Scripts**
and that the console has no error.

How settings take effect:

- **Hours per day** and the **night/afternoon start hours** never change today's
  plan. If tomorrow is already planned, tomorrow is planned again with the new
  settings: prices are fetched again, or the fallback is used if they are not
  available by midnight.
- **Boost duration** applies to the next boost.
- **Scheduler enabled** applies immediately.
- Settings are stored on the device and survive restarts and script updates.

The fallback schedule splits the daily hours over two blocks. The night block
gets the larger half: 6 hours gives 3 + 3; 7 hours gives 4 at night and 3 in
the afternoon. If the blocks overlap, the second block continues after the
first. If a block runs past midnight, it continues at the start of the same day.

## 12. Test before enabling auto-start

Do all [operator checks](operation.md#operator-checks). They take about
an hour in total, mostly waiting.

## 13. Enable Run on startup

When all checks have passed, go to **Scripts** and enable
**Run on startup** for `boiler-dynamic-scheduler`. Then do the reboot check:
**Settings → Reboot device → Reboot**, wait about a minute and confirm that the console
and the panel come back and O1 matches the plan.

## Updating the script later

1. Open the script under **Scripts** and click **Stop** (shown instead of
   **Run** while the script runs).
2. Replace the editor contents with the new `script.js` (**Ctrl+A**, paste).
3. Click the save icon (**Alt+S**), then **Run**.

Don't delete the script to update it: deleting it also deletes the panel and
your settings. KVS keys (`entsoe_token`, `boiler_plans`, `boiler_boost_until`)
are kept either way.

## Troubleshooting

| Problem | Cause and fix |
|---------|---------------|
| **Run** reports an error starting with `vc:` | The panel could not be created. The firmware is older than 2.2.0, the `/* @meta` block is not at the very top of the script, or the device already has 10 virtual components. Update the firmware, paste the script again, or delete unused components under **Components** |
| The console prints `Virtual components unavailable` | The script runs with the defaults from `CONFIG`; the panel is missing. Check the firmware version |
| The device reboots when you click **Run**, or the panel has fewer than 9 items | The `@meta` block was changed and became too long; firmware 2.2.0 ignores everything after about the first 1 KB. Paste the original `script.js` again |
| `Too much recursion - the stack is about to overflow` or `Function "sort" not found` | An edited script uses deeper calls or JavaScript features than the device supports. Paste the original `script.js` again |
| `No ENTSO-E token in KVS key 'entsoe_token'` | Step 8 was skipped or the key name is misspelled |
| `Price fetch failed (HTTP 401)` | The token is wrong or API access was not yet granted. Delete the KVS item and create it again |
| `Waiting for time sync` | The device has no internet or time yet; check the network and **Settings → Location and time** |
| The button does nothing | Input (0) is not set to **Button**, **Lock inputs** is enabled, or the script is stopped |
| The boiler switches by itself at the wrong time | Another schedule, action or app scene also switches O1 (step 7) |

See [operation.md](operation.md) for all console messages and further checks.

## Uninstall

1. Go to **Scripts**, disable **Run on startup**, open the script and click
   **Stop**.
2. Delete the script. This also removes the **Boiler scheduler** panel and its
   settings.
3. Under **Advanced → KVS**, delete `entsoe_token`, `boiler_plans` and
   `boiler_boost_until`.
4. If you want the inputs to switch the outputs directly again, set
   **Set output type** back to **Toggle** (and Input (0) back to **Switch**) on
   both outputs' **Input/Output settings** pages.
