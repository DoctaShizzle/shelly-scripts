// Unit tests for script.js. Run from the repository root with:
//   node --test "scripts/boiler-dynamic-scheduler/tests/*.test.js"
// The Shelly runtime (Shelly.call, KVS, Switch, HTTP, Timer) is mocked.

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "script.js"), "utf8");

const utc = (iso) => Date.parse(iso) / 1000;

function loadScript(opts) {
  const env = {
    now: opts.now,
    kvs: Object.assign({}, opts.kvs || {}),
    output: opts.output === undefined ? false : opts.output,
    switchSets: [],
    indicatorOutput: opts.indicatorOutput || false,
    indicatorSets: [],
    logs: [],
    timers: [],
    oneShots: [],
    statusHandlers: [],
    eventHandlers: [],
    boostWrites: [],
    urls: [],
    vc: {},
    http: opts.http || (() => assert.fail("unexpected HTTP request"))
  };
  const vcDefaults = Object.assign({
    status: "Starting", plan: "", boost: false, enabled: true,
    hours: 6, boostMinutes: 60, nightStart: 2, dayStart: 12
  }, opts.vc || {});
  Object.keys(vcDefaults).forEach((role) => {
    env.vc[role] = { value: vcDefaults[role], listeners: [], writes: [] };
  });
  // Managed components as the firmware reports them; opts.vcCreated limits
  // which roles exist (firmware 2.2.0 created only part of the declaration).
  const roleKeys = {
    st: "text:200", pl: "text:201", bo: "boolean:200", en: "boolean:201",
    hr: "number:200", bm: "number:201", ns: "number:202", ds: "number:203", grp: "group:200"
  };
  const roleNames = {
    st: "status", pl: "plan", bo: "boost", en: "enabled",
    hr: "hours", bm: "boostMinutes", ns: "nightStart", ds: "dayStart"
  };
  const created = opts.vcCreated || Object.keys(roleKeys);
  env.groupSets = [];
  env.handleRequests = [];
  const components = () => [{ key: "switch:0", attrs: {} }].concat(created.map((role) => ({
    key: roleKeys[role],
    status: { value: role === "grp" ? [] : env.vc[roleNames[role]].value },
    attrs: { owner: "script:1", role }
  })), [{ key: "number:204", attrs: { owner: "script:2", role: "hr" } }]);
  const handle = (role) => {
    const c = env.vc[role];
    return {
      getValue: () => c.value,
      setValue: (v) => { c.value = v; c.writes.push(v); },
      on: (event, cb) => { assert.strictEqual(event, "change"); c.listeners.push(cb); return c.listeners.length; }
    };
  };
  const ctx = {
    print: (...a) => env.logs.push(a.join(" ")),
    Timer: {
      set: (ms, repeat, cb) => {
        if (!repeat) { env.oneShots.push(ms); cb(); return 0; }
        env.timers.push(cb);
        return env.timers.length;
      }
    },
    Script: opts.noVc ? undefined : {
      getVcHandle: (role) => {
        env.handleRequests.push(role);
        if (!created.includes(role)) throw new Error("device crash: handle for uncreated role " + role);
        return handle(roleNames[role]);
      }
    },
    Shelly: {
      getCurrentScriptId: () => 1,
      getComponentStatus: (type, id) => {
        if (type === "sys") return { unixtime: env.now };
        if (type === "switch" && id === 0) return { output: env.output };
        if (type === "switch" && id === 1) return { output: env.indicatorOutput };
        return null;
      },
      addStatusHandler: (h) => env.statusHandlers.push(h),
      addEventHandler: (h) => env.eventHandlers.push(h),
      call: (method, params, cb) => {
        if (method === "KVS.Get") {
          if (params.key in env.kvs) cb({ value: env.kvs[params.key] }, 0, "");
          else cb(null, -105, "not found");
        } else if (method === "KVS.Set") {
          if (params.key === "boiler_boost_until" && opts.deferBoostWrites) {
            env.boostWrites.push(() => {
              env.kvs[params.key] = params.value;
              cb({}, 0, "");
            });
            return;
          }
          if (params.key === "boiler_boost_until" && opts.boostSaveError) {
            cb(null, -114, "unavailable");
            return;
          }
          env.kvs[params.key] = params.value;
          cb({}, 0, "");
        } else if (method === "Switch.Set") {
          if (opts.switchErrorId === params.id) {
            cb(null, -114, "unavailable");
            return;
          }
          if (params.id === 0) {
            env.switchSets.push(params.on);
            env.output = params.on;
          } else if (params.id === 1) {
            env.indicatorSets.push(params.on);
            env.indicatorOutput = params.on;
          } else assert.fail("unexpected switch id");
          cb({}, 0, "");
          env.statusHandlers.forEach((h) => h({ component: "switch:" + params.id, delta: { output: params.on } }));
        } else if (method === "HTTP.GET") {
          env.urls.push(params.url);
          env.http(params, cb);
        } else if (method === "Shelly.GetComponents") {
          assert.strictEqual(params.dynamic_only, true);
          assert.deepStrictEqual(Array.from(params.include), ["status"]);
          const all = components();
          const offset = params.offset || 0;
          cb({ components: all.slice(offset, offset + 5), offset, total: all.length }, 0, "");
        } else if (method === "Group.Set") {
          env.groupSets.push(params);
          cb(null, 0, "");
        } else {
          assert.fail("unexpected RPC " + method);
        }
      }
    }
  };
  vm.createContext(ctx);
  // The device runtime has no Array.prototype.sort.
  vm.runInContext("delete Array.prototype.sort;", ctx);
  vm.runInContext(SOURCE, ctx);
  env.fn = ctx;
  env.tick = () => env.timers[0]();
  env.press = (id = 0, event = "btn_down") => {
    env.eventHandlers.forEach((h) => h({ component: "input:" + id, info: { event } }));
  };
  env.setOutputExternally = (on) => {
    env.output = on;
    env.statusHandlers.forEach((h) => h({ component: "switch:0", delta: { output: on } }));
  };
  // Simulates a user changing a virtual component in the web UI.
  env.userSets = (role, value) => {
    const c = env.vc[role];
    c.value = value;
    c.listeners.forEach((cb) => cb({ source: "ws", value: value }));
  };
  return env;
}

// Builds an Energy-Charts /price response with one price per slot from startIso.
function priceJson(startIso, resSec, prices) {
  const t0 = utc(startIso);
  return JSON.stringify({
    license_info: "CC BY 4.0 (creativecommons.org/licenses/by/4.0) from Bundesnetzagentur | SMARD.de",
    unix_seconds: prices.map((_, i) => t0 + i * resSec),
    price: prices,
    unit: "EUR / MWh",
    deprecated: false
  });
}

// Prices for 2026-12-07 in 15-minute resolution; cheapest hours are 1, 3, 5, 10, 22, 23.
function dec7Json() {
  const hourly = Array.from({ length: 24 }, (_, h) => 100 + h);
  [1, 3, 5, 10, 22, 23].forEach((h, i) => { hourly[h] = 10 + i; });
  const quarters = [];
  hourly.forEach((p) => quarters.push(p - 1, p + 1, p, p));
  return priceJson("2026-12-06T23:00:00Z", 900, quarters);
}

const okResponse = (body) => (params, cb) => cb({ code: 200, body: body }, 0, "");
const apiDown = (params, cb) => cb(null, -114, "unavailable");

test("Belgian calendar days handle normal and DST days", () => {
  const { fn } = loadScript({ now: utc("2026-12-06T12:00:00Z") });
  const normal = fn.localDayNumber(utc("2026-12-06T12:00:00Z"));
  assert.strictEqual(fn.hoursInDay(normal), 24);
  assert.strictEqual(fn.dayKey(normal), 20261206);
  assert.strictEqual(fn.dayStartUtc(normal), utc("2026-12-05T23:00:00Z"));
  assert.strictEqual(fn.dayKey(fn.localDayNumber(utc("2026-12-05T23:30:00Z"))), 20261206);

  const spring = fn.localDayNumber(utc("2026-03-29T10:00:00Z"));
  assert.strictEqual(fn.hoursInDay(spring), 23);
  assert.strictEqual(fn.dayStartUtc(spring), utc("2026-03-28T23:00:00Z"));

  const autumn = fn.localDayNumber(utc("2026-10-25T10:00:00Z"));
  assert.strictEqual(fn.hoursInDay(autumn), 25);
  assert.strictEqual(fn.dayStartUtc(autumn), utc("2026-10-24T22:00:00Z"));

  // Exact EU switch instants across cached years, and New Year in both directions.
  const offsets = [
    ["2027-03-28T00:59:59Z", 3600], ["2027-03-28T01:00:00Z", 7200],
    ["2027-10-31T00:59:59Z", 7200], ["2027-10-31T01:00:00Z", 3600],
    ["2026-03-29T01:00:00Z", 7200], ["2025-12-31T23:30:00Z", 3600],
    ["2026-12-31T23:30:00Z", 3600], ["2028-01-01T00:30:00Z", 3600]
  ];
  for (const [iso, offset] of offsets) assert.strictEqual(fn.brusselsOffset(utc(iso)), offset, iso);
  assert.strictEqual(fn.dayKey(fn.localDayNumber(utc("2026-12-31T23:30:00Z"))), 20270101);
});

test("fallback plans six elapsed hours around 02:00 and 12:00, including DST days", () => {
  const { fn } = loadScript({ now: utc("2026-12-06T12:00:00Z") });
  const normal = fn.localDayNumber(utc("2026-12-06T12:00:00Z"));
  assert.strictEqual(fn.formatHours(normal, fn.fallbackHours(normal)), "02:00 03:00 04:00 12:00 13:00 14:00");

  const spring = fn.localDayNumber(utc("2026-03-29T10:00:00Z"));
  assert.strictEqual(fn.formatHours(spring, fn.fallbackHours(spring)), "03:00 04:00 05:00 12:00 13:00 14:00");

  const autumn = fn.localDayNumber(utc("2026-10-25T10:00:00Z"));
  assert.deepStrictEqual(Array.from(fn.fallbackHours(autumn)), [2, 3, 4, 13, 14, 15]);
  assert.strictEqual(fn.formatHours(autumn, fn.fallbackHours(autumn)), "02:00 02:00 03:00 12:00 13:00 14:00");
});

test("parses 15-minute prices into hourly averages and picks the cheapest hours", () => {
  const { fn } = loadScript({ now: utc("2026-03-28T12:00:00Z") });
  const spring = fn.localDayNumber(utc("2026-03-29T10:00:00Z"));
  const quarters = [];
  for (let h = 0; h < 23; h++) for (let k = 0; k < 4; k++) quarters.push(h < 6 ? 50 : 80);
  quarters[40] = 1;
  const prices = fn.hourlyPrices(priceJson("2026-03-28T23:00:00Z", 900, quarters), spring);
  assert.strictEqual(prices.length, 23);
  assert.strictEqual(prices[0], 50);
  assert.strictEqual(prices[10], (1 + 80 * 3) / 4);
  assert.strictEqual(prices[22], 80);
  assert.deepStrictEqual(Array.from(fn.cheapestHours(prices, 6)), [0, 1, 2, 3, 4, 5]);

  // The 25-hour autumn day, with a slot of the next day included and ignored.
  const autumn = fn.localDayNumber(utc("2026-10-25T10:00:00Z"));
  const long = fn.hourlyPrices(priceJson("2026-10-24T22:00:00Z", 3600, Array(25).fill(3).concat([999])), autumn);
  assert.strictEqual(long.length, 25);
  assert.ok(long.every((p) => p === 3));
});

test("selects non-consecutive cheapest hours and breaks ties by earliest hour", () => {
  const { fn } = loadScript({ now: utc("2026-12-06T12:00:00Z") });
  const prices = Array(24).fill(50);
  [20, 2, 9, 15].forEach((h) => { prices[h] = 10; });
  assert.deepStrictEqual(Array.from(fn.cheapestHours(prices, 6)), [0, 1, 2, 9, 15, 20]);
});

test("rejects incomplete, gapped and malformed price responses", () => {
  const { fn } = loadScript({ now: utc("2026-03-28T12:00:00Z") });
  const spring = fn.localDayNumber(utc("2026-03-29T10:00:00Z"));
  const start = "2026-03-28T23:00:00Z";
  assert.strictEqual(fn.hourlyPrices(priceJson(start, 3600, Array(23).fill(7)), spring).length, 23);
  assert.strictEqual(fn.hourlyPrices(priceJson(start, 3600, Array(13).fill(7)), spring), null, "partial day");
  const withNull = Array(92).fill(7);
  withNull[50] = null;
  assert.strictEqual(fn.hourlyPrices(priceJson(start, 900, withNull), spring), null, "unpublished slot");
  const gap = JSON.parse(priceJson(start, 900, Array(92).fill(7)));
  gap.unix_seconds.splice(30, 1);
  gap.price.splice(30, 1);
  assert.strictEqual(fn.hourlyPrices(JSON.stringify(gap), spring), null, "missing slot");
  const mismatch = JSON.parse(priceJson(start, 900, Array(92).fill(7)));
  mismatch.price.pop();
  assert.strictEqual(fn.hourlyPrices(JSON.stringify(mismatch), spring), null, "length mismatch");
  assert.strictEqual(fn.hourlyPrices(priceJson(start, 600, Array(138).fill(7)), spring), null, "unsupported resolution");
  assert.strictEqual(fn.hourlyPrices('{"unix_seconds":[1,2', spring), null);
  assert.strictEqual(fn.hourlyPrices("null", spring), null);
  assert.strictEqual(fn.hourlyPrices('{"price":"7"}', spring), null);
  assert.strictEqual(fn.hourlyPrices("", spring), null);
});

test("first start locks today's fallback, fetches tomorrow and enforces the relay", () => {
  const env = loadScript({
    now: utc("2026-12-06T12:30:00Z"),
    http: okResponse(dec7Json())
  });
  assert.deepStrictEqual(env.switchSets, [true]);
  assert.strictEqual(env.urls.length, 1);
  assert.strictEqual(env.urls[0], "https://api.energy-charts.info/price?bzn=BE&start=" +
    utc("2026-12-06T23:00:00Z") + "&end=" + (utc("2026-12-07T23:00:00Z") - 1));
  assert.deepStrictEqual(JSON.parse(env.kvs.boiler_plans), [
    { d: 20261206, s: "f", h: [2, 3, 4, 12, 13, 14], c: "6|2|12" },
    { d: 20261207, s: "e", h: [1, 3, 5, 10, 22, 23], c: "6|2|12" }
  ]);
  assert.ok(env.logs.some((l) => l.includes("Price plan for 20261207: 01:00 03:00 05:00 10:00 22:00 23:00")));

  env.setOutputExternally(false);
  assert.strictEqual(env.output, true, "manual override is reverted");

  env.now += 3600;
  env.tick();
  assert.strictEqual(env.urls.length, 1, "no refetch once tomorrow is planned");
});

test("does not fetch before publication time", () => {
  const env = loadScript({ now: utc("2026-12-06T12:00:00Z") });
  assert.strictEqual(env.urls.length, 0);
});

test("stored price plan survives restart while API is down; retries are rate limited", () => {
  const kvs = {
    boiler_plans: JSON.stringify([{ d: 20261207, s: "e", h: [1, 3, 5, 10, 22, 23] }])
  };
  const env = loadScript({
    now: utc("2026-12-07T02:10:00Z"),
    kvs: kvs,
    http: (params, cb) => cb(null, -114, "unavailable")
  });
  assert.deepStrictEqual(env.switchSets, [true]);
  env.now = utc("2026-12-07T03:10:00Z");
  env.tick();
  assert.strictEqual(env.output, false);

  env.now = utc("2026-12-07T12:30:00Z");
  env.tick();
  assert.strictEqual(env.urls.length, 1);
  assert.ok(env.logs.some((l) => l.includes("Price fetch failed")));
  env.now += 600;
  env.tick();
  assert.strictEqual(env.urls.length, 1, "waits for the retry interval");
  env.now += 1300;
  env.tick();
  assert.strictEqual(env.urls.length, 2);

  env.now = utc("2026-12-07T23:05:00Z");
  env.tick();
  const stored = JSON.parse(env.kvs.boiler_plans);
  assert.deepStrictEqual(stored.map((p) => [p.d, p.s]), [[20261208, "f"]], "fallback locked and old plans pruned");
});

test("handles HTTP errors, unpublished days and malformed responses without crashing", () => {
  const http500 = loadScript({
    now: utc("2026-12-06T12:30:00Z"),
    output: true,
    http: (params, cb) => cb({ code: 500, body: "" }, 0, "")
  });
  assert.ok(http500.logs.some((l) => l.includes("HTTP 500)")));

  const unpublished = loadScript({
    now: utc("2026-12-06T12:30:00Z"),
    output: true,
    http: (params, cb) => cb({ code: 404, body: "no content available" }, 0, "")
  });
  assert.ok(unpublished.logs.some((l) => l.includes("HTTP 404, not published yet")));
  assert.strictEqual(unpublished.output, true, "today's plan keeps running");

  const malformed = loadScript({
    now: utc("2026-12-06T12:30:00Z"),
    output: true,
    http: okResponse('{"unix_seconds":[1796684400,')
  });
  assert.ok(malformed.logs.some((l) => l.includes("no complete price data")));
  assert.strictEqual(JSON.parse(malformed.kvs.boiler_plans).length, 1);
});

test("leaves the relay unchanged until time is synchronized", () => {
  const env = loadScript({ now: null, output: true });
  assert.deepStrictEqual(env.switchSets, []);
  assert.ok(env.logs.some((l) => l.includes("Waiting for time sync")));
});

test("ignores corrupt stored plans", () => {
  const env = loadScript({ now: utc("2026-12-06T12:30:00Z"), kvs: { boiler_plans: "{not json" }, http: apiDown });
  assert.ok(env.logs.some((l) => l.includes("Ignoring unreadable stored plans")));
  assert.strictEqual(JSON.parse(env.kvs.boiler_plans)[0].s, "f");
});

test("button boosts outside the schedule for one hour and resets on another press", () => {
  const env = loadScript({ now: utc("2026-12-06T08:00:00Z") });
  assert.strictEqual(env.output, false);
  const plan = env.kvs.boiler_plans;
  env.press(1);
  env.press(0, "btn_up");
  env.press(0, "single_push");
  assert.strictEqual(env.output, false);
  env.press();
  assert.strictEqual(env.output, true);
  assert.strictEqual(env.kvs.boiler_boost_until, env.now + 3600);
  env.setOutputExternally(false);
  assert.strictEqual(env.output, true);
  env.now += 1800;
  env.press();
  env.now += 3599;
  env.tick();
  assert.strictEqual(env.output, true);
  env.now += 1;
  env.tick();
  assert.strictEqual(env.output, false);
  assert.strictEqual(env.kvs.boiler_boost_until, 0);
  assert.strictEqual(env.kvs.boiler_plans, plan);
});

test("boost overlaps scheduled heating without reducing or extending the daily plan", () => {
  const env = loadScript({ now: utc("2026-12-06T03:30:00Z") }); // 04:30 local
  env.press();
  env.now += 1800; // schedule ends at 05:00 local
  env.tick();
  assert.strictEqual(env.output, true);
  env.now += 1800;
  env.tick();
  assert.strictEqual(env.output, false);

  const beforeSchedule = loadScript({ now: utc("2026-12-06T00:30:00Z") });
  beforeSchedule.press();
  beforeSchedule.now += 3600; // boost expires inside the night schedule
  beforeSchedule.tick();
  assert.strictEqual(beforeSchedule.output, true);
});

test("boost resumes after restart and can cross midnight", () => {
  const env = loadScript({ now: utc("2026-12-06T22:30:00Z"), http: apiDown });
  env.press();
  const restarted = loadScript({
    now: env.now + 2400, kvs: env.kvs
  });
  assert.strictEqual(restarted.output, true);
  assert.strictEqual(JSON.parse(restarted.kvs.boiler_plans)[0].d, 20261207);
  restarted.now += 1200;
  restarted.tick();
  assert.strictEqual(restarted.output, false);
  const expired = loadScript({ now: restarted.now, kvs: env.kvs });
  assert.strictEqual(expired.output, false);
  assert.strictEqual(expired.kvs.boiler_boost_until, 0);
});

test("boost rejects unsynchronized time and invalid persisted expiry", () => {
  const env = loadScript({ now: null });
  env.press();
  assert.strictEqual(env.output, false);
  assert.ok(env.logs.some((l) => l.includes("Boost rejected")));
  const corrupt = loadScript({
    now: utc("2026-12-06T08:00:00Z"),
    kvs: { boiler_boost_until: "invalid" }
  });
  assert.strictEqual(corrupt.output, false);
  assert.ok(corrupt.logs.some((l) => l.includes("invalid stored boost")));
});

test("O2 indicates today's fallback even outside heating and during a boost", () => {
  const env = loadScript({ now: utc("2026-12-06T08:00:00Z") });
  assert.strictEqual(env.output, false);
  assert.strictEqual(env.indicatorOutput, true);
  env.press();
  assert.strictEqual(env.indicatorOutput, true);
  const priced = loadScript({
    now: utc("2026-12-06T08:00:00Z"), indicatorOutput: true,
    kvs: { boiler_plans: JSON.stringify([{ d: 20261206, s: "e", h: [1, 3, 5, 10, 22, 23] }]) }
  });
  assert.strictEqual(priced.indicatorOutput, false);
  priced.press();
  assert.strictEqual(priced.output, true);
  assert.strictEqual(priced.indicatorOutput, false);
});

test("indicator failures do not block boiler control", () => {
  const env = loadScript({ now: utc("2026-12-06T01:00:00Z"), switchErrorId: 1 });
  assert.strictEqual(env.output, true);
  assert.ok(env.logs.some((l) => l.includes("failed for switch:1")));
});

test("rapid presses serialize persistence so the newest boost expiry is saved", () => {
  const env = loadScript({
    now: utc("2026-12-06T08:00:00Z"), deferBoostWrites: true
  });
  env.press();
  env.now += 10;
  env.press();
  env.now += 10;
  env.press();
  assert.strictEqual(env.boostWrites.length, 1);
  env.boostWrites.shift()();
  assert.strictEqual(env.boostWrites.length, 1);
  env.boostWrites.shift()();
  assert.strictEqual(env.kvs.boiler_boost_until, env.now + 3600);
});

test("boost persistence failures are logged but do not prevent live boost or expiry", () => {
  const env = loadScript({
    now: utc("2026-12-06T08:00:00Z"), boostSaveError: true
  });
  env.press();
  assert.strictEqual(env.output, true);
  assert.ok(env.logs.some((l) => l.includes("Could not save boost expiry")));
  env.now += 3600;
  env.tick();
  assert.strictEqual(env.output, false);
});

test("virtual components show status, plans and boost state", () => {
  const env = loadScript({ now: utc("2026-12-06T08:00:00Z") }); // 09:00 local
  assert.strictEqual(env.vc.status.value, "Boiler OFF - fallback plan");
  assert.strictEqual(env.vc.plan.value,
    "Today (fallback): 02:00 03:00 04:00 12:00 13:00 14:00 | Tomorrow: not planned yet");
  env.press();
  assert.strictEqual(env.vc.status.value, "Boiler ON - boost until 10:00");
  assert.strictEqual(env.vc.boost.value, true);
  env.now += 3600;
  env.tick();
  assert.strictEqual(env.vc.boost.value, false);
  assert.strictEqual(env.vc.status.value, "Boiler OFF - fallback plan");
  const writes = env.vc.status.writes.length;
  env.tick();
  assert.strictEqual(env.vc.status.writes.length, writes, "unchanged status is not rewritten");
});

test("web UI boost toggle starts and cancels a boost with the configured duration", () => {
  const env = loadScript({ now: utc("2026-12-06T08:00:00Z"), vc: { boostMinutes: 30 } });
  env.userSets("boost", true);
  assert.strictEqual(env.output, true);
  assert.strictEqual(env.kvs.boiler_boost_until, env.now + 1800);
  env.userSets("boost", true);
  assert.strictEqual(env.kvs.boiler_boost_until, env.now + 1800, "echo of own write is ignored");
  env.userSets("boost", false);
  assert.strictEqual(env.output, false);
  assert.strictEqual(env.kvs.boiler_boost_until, 0);
  assert.ok(env.logs.some((l) => l.includes("cancelled from web UI")));
});

test("web UI boost is rejected and reset before time sync", () => {
  const env = loadScript({ now: null });
  env.userSets("boost", true);
  assert.strictEqual(env.output, false);
  assert.strictEqual(env.vc.boost.value, false);
  assert.strictEqual(env.vc.status.value, "Waiting for time sync");
});

test("disabling the scheduler turns both outputs off but still allows boost", () => {
  const env = loadScript({ now: utc("2026-12-06T01:30:00Z") }); // 02:30 local, fallback hour
  assert.strictEqual(env.output, true);
  assert.strictEqual(env.indicatorOutput, true);
  env.userSets("enabled", false);
  assert.strictEqual(env.output, false);
  assert.strictEqual(env.indicatorOutput, false);
  assert.strictEqual(env.vc.status.value, "Boiler OFF - scheduler disabled");
  env.press();
  assert.strictEqual(env.output, true);
  env.userSets("enabled", true);
  env.now += 3600;
  env.tick();
  assert.strictEqual(env.output, true, "schedule resumes after re-enabling");
});

test("fallback uses configured hours and start times, splitting and skipping overlaps", () => {
  const env = loadScript({
    now: utc("2026-12-06T08:00:00Z"), vc: { hours: 5, nightStart: 22, dayStart: 23 }
  });
  const day = env.fn.localDayNumber(env.now);
  // Night gets 3 hours (22, 23, wrapping to 00); afternoon gets 2, skipping 23 and 00.
  assert.strictEqual(env.fn.formatHours(day, env.fn.fallbackHours(day)), "00:00 01:00 02:00 22:00 23:00");
  const odd = loadScript({ now: utc("2026-12-06T08:00:00Z"), vc: { hours: 7.4, nightStart: 1 } });
  const oddDay = odd.fn.localDayNumber(odd.now);
  assert.strictEqual(odd.fn.formatHours(oddDay, odd.fn.fallbackHours(oddDay)), "01:00 02:00 03:00 04:00 12:00 13:00 14:00");
});

test("changed settings re-plan tomorrow but never today", () => {
  const env = loadScript({
    now: utc("2026-12-06T12:30:00Z"),
    http: okResponse(dec7Json())
  });
  assert.strictEqual(env.urls.length, 1);
  env.vc.hours.value = 4;
  env.tick();
  assert.strictEqual(env.urls.length, 2, "tomorrow is fetched again");
  assert.deepStrictEqual(JSON.parse(env.kvs.boiler_plans), [
    { d: 20261206, s: "f", h: [2, 3, 4, 12, 13, 14], c: "6|2|12" },
    { d: 20261207, s: "e", h: [1, 3, 5, 10], c: "4|2|12" }
  ]);
  assert.ok(env.logs.some((l) => l.includes("re-planning 20261207")));
  env.tick();
  assert.strictEqual(env.urls.length, 2);
});

test("works with CONFIG defaults when virtual components are unavailable", () => {
  const env = loadScript({ now: utc("2026-12-06T01:30:00Z"), noVc: true });
  assert.strictEqual(env.output, true);
  assert.ok(env.logs.some((l) => l.includes("Virtual components unavailable")));
  env.press();
  assert.strictEqual(env.kvs.boiler_boost_until, env.now + 3600);
});

test("fills the group with its members and requests handles only for created roles", () => {
  const env = loadScript({ now: utc("2026-12-06T08:00:00Z") });
  assert.strictEqual(env.oneShots[0], 10, "startup continues from a fresh timer");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(env.groupSets)), [{ id: 200, value: [
    "text:200", "text:201", "boolean:200", "boolean:201",
    "number:200", "number:201", "number:202", "number:203"
  ] }]);
  // Only the first five roles exist, as seen on firmware 2.2.0.
  const partial = loadScript({
    now: utc("2026-12-06T08:00:00Z"), vcCreated: ["st", "pl", "bo", "en", "hr"], vc: { hours: 4 }
  });
  assert.deepStrictEqual(partial.handleRequests, ["st", "pl", "bo", "en", "hr"]);
  assert.ok(partial.logs.some((l) => l.includes("unavailable (boostMinutes, nightStart, dayStart)")));
  assert.strictEqual(partial.vc.status.value, "Boiler OFF - fallback plan");
  assert.strictEqual(partial.vc.plan.value,
    "Today (fallback): 02:00 03:00 12:00 13:00 | Tomorrow: not planned yet");
  assert.deepStrictEqual(partial.groupSets, []);
});
