/* @meta {
  "vc": {
    "status": {"type": "text", "access": "rc", "config": {"name": "Boiler status", "persisted": false, "default_value": "Starting", "max_len": 100, "meta": {"ui": {"view": "label"}}}},
    "plan": {"type": "text", "access": "rc", "config": {"name": "Boiler plan", "persisted": false, "default_value": "", "max_len": 200, "meta": {"ui": {"view": "label"}}}},
    "boost": {"type": "boolean", "config": {"name": "Boost", "persisted": false, "default_value": false, "meta": {"ui": {"view": "toggle", "titles": ["Off", "On"]}}}},
    "enabled": {"type": "boolean", "config": {"name": "Scheduler enabled", "persisted": true, "default_value": true, "meta": {"ui": {"view": "toggle", "titles": ["Off", "On"]}}}},
    "hours": {"type": "number", "config": {"name": "Heating hours per day", "persisted": true, "default_value": 6, "min": 1, "max": 12, "meta": {"ui": {"view": "field", "step": 1, "unit": "h"}}}},
    "boostMinutes": {"type": "number", "config": {"name": "Boost duration", "persisted": true, "default_value": 60, "min": 5, "max": 240, "meta": {"ui": {"view": "field", "step": 5, "unit": "min"}}}},
    "nightStart": {"type": "number", "config": {"name": "Fallback night start hour", "persisted": true, "default_value": 2, "min": 0, "max": 23, "meta": {"ui": {"view": "field", "step": 1, "unit": "h"}}}},
    "dayStart": {"type": "number", "config": {"name": "Fallback afternoon start hour", "persisted": true, "default_value": 12, "min": 0, "max": 23, "meta": {"ui": {"view": "field", "step": 1, "unit": "h"}}}},
    "group": {"type": "group", "config": {"name": "Boiler scheduler"}, "members": ["@status", "@plan", "@boost", "@enabled", "@hours", "@boostMinutes", "@nightStart", "@dayStart"]}
  }
} */
// Boiler scheduler: runs a relay during the cheapest ENTSO-E day-ahead hours
// of each Belgian (Europe/Brussels) calendar day, with a fixed fallback schedule.
// The ENTSO-E security token is read from KVS key "entsoe_token"; see README.md.
// The @meta block above makes the firmware create the virtual components that
// show status and settings in the web UI. They are removed with the script.

var CONFIG = {
  switchId: 0,
  fallbackSwitchId: 1,
  boostInputId: 0,
  // Defaults, used when the virtual components are not available.
  boostMinutes: 60,
  hoursPerDay: 6,
  // Belgian local time. The night block gets the larger half of hoursPerDay.
  fallbackNightStartHour: 2,
  fallbackDayStartHour: 12,
  biddingZone: "10YBE----------2",
  apiUrl: "https://web-api.tp.entsoe.eu/api",
  // Day-ahead prices are normally published around 13:00 Belgian time.
  fetchAfterLocalMinutes: 13 * 60 + 15,
  retryIntervalSec: 30 * 60,
  httpTimeoutSec: 30,
  tickIntervalMs: 15 * 1000,
  tokenKey: "entsoe_token",
  plansKey: "boiler_plans",
  boostKey: "boiler_boost_until"
};

var plans = [];
var fetchInFlight = false;
var nextFetchAt = 0;
var switchInFlight = [false, false];
var boostUntil = 0;
var boostSaveInFlight = false;
var lastDesired = null;
var lastFallback = null;
var timeWarned = false;
var switchWarned = [false, false];
var tokenWarned = false;
var started = false;
var vc = {};
var vcText = {};

// ---------- Virtual components (settings and status) ----------

var VC_ROLES = ["status", "plan", "boost", "enabled", "hours", "boostMinutes", "nightStart", "dayStart"];

function loadVcHandles() {
  var missing = [];
  for (var i = 0; i < VC_ROLES.length; i++) {
    var h = null;
    try {
      if (typeof Script !== "undefined" && Script && typeof Script.getVcHandle === "function") {
        h = Script.getVcHandle(VC_ROLES[i]);
      }
    } catch (e) {
      h = null;
    }
    if (h) vc[VC_ROLES[i]] = h;
    else missing.push(VC_ROLES[i]);
  }
  if (missing.length > 0) {
    print("Virtual components unavailable (" + missing.join(", ") + "); using CONFIG defaults for those settings");
  }
}

function vcValue(role) {
  if (!vc[role]) return undefined;
  try {
    return vc[role].getValue();
  } catch (e) {
    return undefined;
  }
}

function vcSet(role, value) {
  if (!vc[role]) return;
  try {
    vc[role].setValue(value);
  } catch (e) {
    print("Could not update virtual component '" + role + "'");
  }
}

function setVcText(role, text) {
  if (vcText[role] === text) return;
  vcText[role] = text;
  vcSet(role, text);
}

function numberSetting(role, fallback, min, max) {
  var v = vcValue(role);
  if (typeof v !== "number" || !isFinite(v)) v = fallback;
  v = Math.round(v);
  return v < min ? min : (v > max ? max : v);
}

function settings() {
  return {
    enabled: vcValue("enabled") !== false,
    hours: numberSetting("hours", CONFIG.hoursPerDay, 1, 12),
    boostSec: numberSetting("boostMinutes", CONFIG.boostMinutes, 5, 240) * 60,
    nightStart: numberSetting("nightStart", CONFIG.fallbackNightStartHour, 0, 23),
    dayStart: numberSetting("dayStart", CONFIG.fallbackDayStartHour, 0, 23)
  };
}

// Identifies the settings a plan was made with, so a stale future plan can be redone.
function planSettingsKey(s) {
  return s.hours + "|" + s.nightStart + "|" + s.dayStart;
}

// ---------- Europe/Brussels calendar helpers (UTC seconds) ----------

function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  var era = Math.floor(y / 400);
  var yoe = y - era * 400;
  var mp = (m + 9) % 12;
  var doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  var doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z) {
  z += 719468;
  var era = Math.floor(z / 146097);
  var doe = z - era * 146097;
  var yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  var doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  var mp = Math.floor((5 * doy + 2) / 153);
  var d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  var m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m: m, d: d };
}

// EU summer time switches at 01:00 UTC on the last Sunday of March and October.
function dstSwitchUtc(year, month) {
  var lastDay = daysFromCivil(year, month + 1, 1) - 1;
  var weekday = (lastDay + 4) % 7;
  return (lastDay - weekday) * 86400 + 3600;
}

function brusselsOffset(t) {
  var y = civilFromDays(Math.floor(t / 86400)).y;
  return t >= dstSwitchUtc(y, 3) && t < dstSwitchUtc(y, 10) ? 7200 : 3600;
}

function localDayNumber(t) {
  return Math.floor((t + brusselsOffset(t)) / 86400);
}

function localMinutes(t) {
  var local = t + brusselsOffset(t);
  return Math.floor((local - Math.floor(local / 86400) * 86400) / 60);
}

function dayStartUtc(dayNum) {
  return dayNum * 86400 - brusselsOffset(dayNum * 86400 - 3600);
}

function hoursInDay(dayNum) {
  return Math.round((dayStartUtc(dayNum + 1) - dayStartUtc(dayNum)) / 3600);
}

function dayKey(dayNum) {
  var c = civilFromDays(dayNum);
  return c.y * 10000 + c.m * 100 + c.d;
}

function pad2(n) {
  return n < 10 ? "0" + n : "" + n;
}

function entsoeTime(t) {
  var c = civilFromDays(Math.floor(t / 86400));
  var sec = t - Math.floor(t / 86400) * 86400;
  return "" + c.y + pad2(c.m) + pad2(c.d) + pad2(Math.floor(sec / 3600)) + pad2(Math.floor((sec % 3600) / 60));
}

function parseIsoUtc(s) {
  // ENTSO-E format: YYYY-MM-DDTHH:MMZ
  if (typeof s !== "string" || s.length < 17) return null;
  var y = parseInt(s.substring(0, 4), 10);
  var mo = parseInt(s.substring(5, 7), 10);
  var d = parseInt(s.substring(8, 10), 10);
  var h = parseInt(s.substring(11, 13), 10);
  var mi = parseInt(s.substring(14, 16), 10);
  if (isNaN(y) || isNaN(mo) || isNaN(d) || isNaN(h) || isNaN(mi)) return null;
  return daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60;
}

// ---------- Planning ----------

function fallbackHours(dayNum, s) {
  if (!s) s = settings();
  var start = dayStartUtc(dayNum);
  var n = hoursInDay(dayNum);
  var blocks = [
    { startHour: s.nightStart, hours: Math.ceil(s.hours / 2) },
    { startHour: s.dayStart, hours: Math.floor(s.hours / 2) }
  ];
  var out = [];
  for (var b = 0; b < blocks.length; b++) {
    var block = blocks[b];
    var i = 0;
    // On the spring DST day 02:00 does not exist, so start at the next local hour.
    while (i < n - 1 && Math.floor(localMinutes(start + i * 3600) / 60) < block.startHour) i++;
    // Overlapping blocks continue past already planned hours; the end of the day wraps to its start.
    var added = 0;
    for (var k = 0; added < block.hours && k < n; k++) {
      var idx = (i + k) % n;
      if (out.indexOf(idx) < 0) {
        out.push(idx);
        added++;
      }
    }
  }
  out.sort(function (a, b) { return a - b; });
  return out;
}

function cheapestHours(prices, count) {
  var chosen = [];
  for (var c = 0; c < count && c < prices.length; c++) {
    var best = -1;
    for (var i = 0; i < prices.length; i++) {
      if (chosen.indexOf(i) < 0 && (best < 0 || prices[i] < prices[best])) best = i;
    }
    chosen.push(best);
  }
  chosen.sort(function (a, b) { return a - b; });
  return chosen;
}

function tagValue(xml, tag, from, to) {
  var open = "<" + tag + ">";
  var i = xml.indexOf(open, from);
  if (i < 0 || i >= to) return null;
  var j = xml.indexOf("</" + tag + ">", i);
  if (j < 0 || j > to) return null;
  return xml.substring(i + open.length, j);
}

function resolutionSeconds(r) {
  if (r === "PT15M") return 900;
  if (r === "PT30M") return 1800;
  if (r === "PT60M") return 3600;
  return 0;
}

function addPrice(acc, periodStart, res, fromPos, toPos, price) {
  for (var p = fromPos; p <= toPos; p++) {
    var hour = Math.floor((periodStart + (p - 1) * res - acc.start) / 3600);
    if (hour >= 0 && hour < acc.sum.length) {
      acc.sum[hour] += price * res;
      acc.dur[hour] += res;
    }
  }
}

// Returns the average price for each hour of the local day, or null if incomplete.
function hourlyPrices(xml, dayNum) {
  if (typeof xml !== "string" || xml.indexOf("Publication_MarketDocument") < 0) return null;
  var n = hoursInDay(dayNum);
  var acc = { start: dayStartUtc(dayNum), sum: [], dur: [] };
  for (var h = 0; h < n; h++) {
    acc.sum.push(0);
    acc.dur.push(0);
  }
  var pos = 0;
  while (true) {
    var p = xml.indexOf("<Period>", pos);
    if (p < 0) break;
    var pe = xml.indexOf("</Period>", p);
    if (pe < 0) return null;
    var tStart = parseIsoUtc(tagValue(xml, "start", p, pe));
    var tEnd = parseIsoUtc(tagValue(xml, "end", p, pe));
    var res = resolutionSeconds(tagValue(xml, "resolution", p, pe));
    if (tStart === null || tEnd === null || res === 0 || tEnd <= tStart) return null;
    var count = Math.round((tEnd - tStart) / res);
    var q = p;
    var prevPos = 0;
    var prevPrice = null;
    while (true) {
      var pt = xml.indexOf("<Point>", q);
      if (pt < 0 || pt > pe) break;
      var ptEnd = xml.indexOf("</Point>", pt);
      if (ptEnd < 0 || ptEnd > pe) return null;
      var position = parseInt(tagValue(xml, "position", pt, ptEnd), 10);
      var price = parseFloat(tagValue(xml, "price.amount", pt, ptEnd));
      if (isNaN(position) || isNaN(price) || position <= prevPos || position > count) return null;
      // A03 curves omit positions whose price equals the previous one.
      if (prevPrice !== null) addPrice(acc, tStart, res, prevPos, position - 1, prevPrice);
      prevPos = position;
      prevPrice = price;
      q = ptEnd;
    }
    if (prevPrice !== null) addPrice(acc, tStart, res, prevPos, count, prevPrice);
    pos = pe;
  }
  var prices = [];
  for (var i = 0; i < n; i++) {
    if (acc.dur[i] < 3600) return null;
    prices.push(acc.sum[i] / acc.dur[i]);
  }
  return prices;
}

// ---------- Plan storage ----------

function findPlan(key) {
  for (var i = 0; i < plans.length; i++) {
    if (plans[i].d === key) return plans[i];
  }
  return null;
}

function savePlans() {
  Shelly.call("KVS.Set", { key: CONFIG.plansKey, value: JSON.stringify(plans) }, function (r, ec, em) {
    if (ec !== 0) print("Could not save plans to KVS:", ec, em);
  });
}

function addPlan(plan, todayKey) {
  if (findPlan(plan.d)) return false;
  var kept = [];
  for (var i = 0; i < plans.length; i++) {
    if (plans[i].d >= todayKey) kept.push(plans[i]);
  }
  kept.push(plan);
  plans = kept;
  savePlans();
  return true;
}

function formatHours(dayNum, hours) {
  var start = dayStartUtc(dayNum);
  var parts = [];
  for (var i = 0; i < hours.length; i++) {
    parts.push(pad2(Math.floor(localMinutes(start + hours[i] * 3600) / 60)) + ":00");
  }
  return parts.join(" ");
}

function localClock(t) {
  var m = localMinutes(t);
  return pad2(Math.floor(m / 60)) + ":" + pad2(m % 60);
}

// Drops future plans made with other settings; today's plan is never changed.
function dropStalePlans(todayKey, settingsKey) {
  var kept = [];
  var dropped = [];
  for (var i = 0; i < plans.length; i++) {
    var p = plans[i];
    if (p.d > todayKey && typeof p.c === "string" && p.c !== settingsKey) dropped.push(p.d);
    else kept.push(p);
  }
  if (dropped.length === 0) return;
  plans = kept;
  nextFetchAt = 0;
  savePlans();
  print("Settings changed; re-planning", dropped.join(", "));
}

// ---------- ENTSO-E fetch ----------

function scheduleRetry(now, reason) {
  nextFetchAt = now + CONFIG.retryIntervalSec;
  print("Price fetch failed (" + reason + "); retrying in", CONFIG.retryIntervalSec / 60, "min");
}

function fetchPlan(dayNum, now) {
  fetchInFlight = true;
  Shelly.call("KVS.Get", { key: CONFIG.tokenKey }, function (kv, ec) {
    var token = ec === 0 && kv && typeof kv.value === "string" ? kv.value : "";
    if (token === "") {
      fetchInFlight = false;
      nextFetchAt = now + CONFIG.retryIntervalSec;
      if (!tokenWarned) print("No ENTSO-E token in KVS key '" + CONFIG.tokenKey + "'; using fallback schedule");
      tokenWarned = true;
      return;
    }
    tokenWarned = false;
    var url = CONFIG.apiUrl + "?securityToken=" + token +
      "&documentType=A44&contract_MarketAgreement.type=A01" +
      "&in_Domain=" + CONFIG.biddingZone + "&out_Domain=" + CONFIG.biddingZone +
      "&periodStart=" + entsoeTime(dayStartUtc(dayNum)) + "&periodEnd=" + entsoeTime(dayStartUtc(dayNum + 1));
    Shelly.call("HTTP.GET", { url: url, timeout: CONFIG.httpTimeoutSec }, function (res, hec, hem) {
      fetchInFlight = false;
      if (hec !== 0 || !res) {
        scheduleRetry(now, "error " + hec + " " + hem);
        return;
      }
      if (res.code !== 200) {
        scheduleRetry(now, "HTTP " + res.code);
        return;
      }
      var prices = null;
      try {
        var body = typeof res.body === "string" ? res.body : (typeof res.body_b64 === "string" ? atob(res.body_b64) : "");
        res = null;
        prices = hourlyPrices(body, dayNum);
        body = null;
      } catch (e) {
        prices = null;
      }
      if (!prices) {
        scheduleRetry(now, "no complete price data");
        return;
      }
      var s = settings();
      var plan = { d: dayKey(dayNum), s: "e", h: cheapestHours(prices, s.hours), c: planSettingsKey(s) };
      if (addPlan(plan, dayKey(localDayNumber(now)))) {
        print("Price plan for", plan.d + ":", formatHours(dayNum, plan.h));
      }
    });
  });
}

// ---------- Control loop ----------

function saveBoost() {
  if (boostSaveInFlight) return;
  boostSaveInFlight = true;
  var expiry = boostUntil;
  Shelly.call("KVS.Set", { key: CONFIG.boostKey, value: expiry }, function (r, ec) {
    boostSaveInFlight = false;
    if (ec !== 0) print("Could not save boost expiry to KVS:", ec);
    if (boostUntil !== expiry) saveBoost();
  });
}

function currentTime() {
  var now = Shelly.getComponentStatus("sys").unixtime;
  return typeof now === "number" && now >= 1600000000 ? now : null;
}

function startBoost(source) {
  var now = currentTime();
  if (now === null) {
    print("Boost rejected: waiting for time sync");
    vcSet("boost", false);
    return;
  }
  boostUntil = now + settings().boostSec;
  print("Boiler boost started/reset from " + source + "; ends at " + localClock(boostUntil));
  saveBoost();
  tick();
}

function cancelBoost(source) {
  if (boostUntil === 0) return;
  boostUntil = 0;
  print("Boiler boost cancelled from " + source);
  saveBoost();
  tick();
}

function handleBoost(ev) {
  if (!ev || ev.component !== "input:" + CONFIG.boostInputId ||
      !ev.info || ev.info.event !== "btn_down") return;
  startBoost("button");
}

// The script also writes this value, so only act when it disagrees with the boost state.
function handleBoostToggle(ev) {
  if (!ev || typeof ev.value !== "boolean") return;
  var now = currentTime();
  var active = now !== null && now < boostUntil;
  if (ev.value && !active) startBoost("web UI");
  else if (!ev.value && active) cancelBoost("web UI");
}

function setSwitch(id, desired) {
  var st = Shelly.getComponentStatus("switch", id);
  if (!st || typeof st.output !== "boolean") {
    if (!switchWarned[id]) print("switch:" + id + " not found; check output configuration");
    switchWarned[id] = true;
    return;
  }
  switchWarned[id] = false;
  if (st.output === desired || switchInFlight[id]) return;
  switchInFlight[id] = true;
  Shelly.call("Switch.Set", { id: id, on: desired }, function (r, ec, em) {
    switchInFlight[id] = false;
    if (ec !== 0) print("Switch.Set failed for switch:" + id + ":", ec, em);
  });
}

function planText(label, dayNum, plan) {
  if (!plan) return label + ": not planned yet";
  return label + " (" + (plan.s === "e" ? "price" : "fallback") + "): " + formatHours(dayNum, plan.h);
}

function tick() {
  var now = currentTime();
  if (now === null) {
    if (!timeWarned) print("Waiting for time sync; output left unchanged");
    timeWarned = true;
    setVcText("status", "Waiting for time sync");
    if (vcValue("boost") === true) vcSet("boost", false);
    return;
  }
  timeWarned = false;

  var s = settings();
  var settingsKey = planSettingsKey(s);
  var today = localDayNumber(now);
  var todayKey = dayKey(today);
  dropStalePlans(todayKey, settingsKey);
  var plan = findPlan(todayKey);
  if (!plan) {
    // No validated price plan for today: lock the fixed schedule for the whole day.
    plan = { d: todayKey, s: "f", h: fallbackHours(today, s), c: settingsKey };
    addPlan(plan, todayKey);
    print("Fallback plan for", todayKey + ":", formatHours(today, plan.h));
  }

  var hour = Math.floor((now - dayStartUtc(today)) / 3600);
  if (boostUntil > 0 && now >= boostUntil) {
    boostUntil = 0;
    print("Boiler boost expired; resuming daily schedule");
    saveBoost();
  }
  var boosting = now < boostUntil;
  var desired = boosting || (s.enabled && plan.h.indexOf(hour) >= 0);
  var fallback = s.enabled && plan.s === "f";
  var reason = boosting ? "boost until " + localClock(boostUntil) :
    (!s.enabled ? "scheduler disabled" : (fallback ? "fallback plan" : "price plan"));
  if (desired !== lastDesired) {
    print("Boiler", desired ? "ON" : "OFF", "(" + reason + ")");
    lastDesired = desired;
  }
  if (fallback !== lastFallback) {
    print("Fallback indicator", fallback ? "ON" : "OFF");
    lastFallback = fallback;
  }
  setSwitch(CONFIG.switchId, desired);
  setSwitch(CONFIG.fallbackSwitchId, fallback);

  setVcText("status", "Boiler " + (desired ? "ON" : "OFF") + " - " + reason);
  setVcText("plan", planText("Today", today, plan) + " | " +
    planText("Tomorrow", today + 1, findPlan(dayKey(today + 1))));
  if (vcValue("boost") !== boosting) vcSet("boost", boosting);

  if (!fetchInFlight && !findPlan(dayKey(today + 1)) &&
      localMinutes(now) >= CONFIG.fetchAfterLocalMinutes && now >= nextFetchAt) {
    fetchPlan(today + 1, now);
  }
}

function isValidPlan(p) {
  if (!p || typeof p.d !== "number" || (p.s !== "e" && p.s !== "f") || !p.h || typeof p.h.length !== "number") return false;
  if (p.c !== undefined && typeof p.c !== "string") return false;
  for (var i = 0; i < p.h.length; i++) {
    if (typeof p.h[i] !== "number") return false;
  }
  return true;
}

function start() {
  if (started) return;
  started = true;
  loadVcHandles();
  if (vc.boost) vc.boost.on("change", handleBoostToggle);
  if (vc.enabled) {
    vc.enabled.on("change", function (ev) {
      if (ev && typeof ev.value === "boolean") {
        print("Scheduler", ev.value ? "enabled" : "disabled", "from web UI");
        tick();
      }
    });
  }
  Shelly.addEventHandler(handleBoost);
  Shelly.addStatusHandler(function (ev) {
    // Re-apply the schedule immediately when the output is changed outside the script.
    if (ev && (ev.component === "switch:" + CONFIG.switchId ||
        ev.component === "switch:" + CONFIG.fallbackSwitchId) &&
        ev.delta && typeof ev.delta.output === "boolean") tick();
  });
  Timer.set(CONFIG.tickIntervalMs, true, tick);
  tick();
}

Shelly.call("KVS.Get", { key: CONFIG.plansKey }, function (kv, ec) {
  if (ec === 0 && kv && typeof kv.value === "string") {
    try {
      var stored = JSON.parse(kv.value);
      for (var i = 0; stored && i < stored.length; i++) {
        if (isValidPlan(stored[i])) plans.push(stored[i]);
      }
    } catch (e) {
      print("Ignoring unreadable stored plans");
    }
  }
  Shelly.call("KVS.Get", { key: CONFIG.boostKey }, function (boost, bec) {
    if (bec === 0) {
      if (boost && typeof boost.value === "number" &&
          isFinite(boost.value) && boost.value >= 0) {
        boostUntil = boost.value;
      } else {
        print("Ignoring invalid stored boost expiry");
      }
    } else if (bec !== -105) {
      print("Could not load boost expiry from KVS:", bec);
    }
    start();
  });
});
