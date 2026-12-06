/* @meta {"vc":{"st":{"type":"text","access":"rc","config":{"name":"Boiler status","meta":{"ui":{"view":"label"}}}},"pl":{"type":"text","access":"rc","config":{"name":"Boiler plan","meta":{"ui":{"view":"label"}}}},"bo":{"type":"boolean","config":{"name":"Boost"}},"en":{"type":"boolean","config":{"name":"Scheduler enabled","persisted":true,"default_value":true}},"hr":{"type":"number","config":{"name":"Heating hours per day","persisted":true,"default_value":6,"min":1,"max":12,"meta":{"ui":{"unit":"h"}}}},"bm":{"type":"number","config":{"name":"Boost duration","persisted":true,"default_value":60,"min":5,"max":240,"meta":{"ui":{"step":5,"unit":"min"}}}},"ns":{"type":"number","config":{"name":"Night start hour","persisted":true,"default_value":2,"min":0,"max":23}},"ds":{"type":"number","config":{"name":"Afternoon start hour","persisted":true,"default_value":12,"min":0,"max":23}},"grp":{"type":"group","config":{"name":"Boiler scheduler"}}}} */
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

// Internal setting name -> role in the @meta header. Firmware 2.2.0 was seen to
// process only about the first 1 KB of @meta, so the header is kept compact,
// and group members are set at runtime instead of with "members".
var VC_ROLES = [
  ["status", "st"], ["plan", "pl"], ["boost", "bo"], ["enabled", "en"],
  ["hours", "hr"], ["boostMinutes", "bm"], ["nightStart", "ns"], ["dayStart", "ds"]
];
var VC_GROUP_ROLE = "grp";

function vcMissing(names) {
  print("Virtual components unavailable (" + names.join(", ") + "); using CONFIG defaults for those settings");
}

function allVcNames() {
  var names = [];
  for (var i = 0; i < VC_ROLES.length; i++) names.push(VC_ROLES[i][0]);
  return names;
}

// Reads this script's managed components, page by page, as {role: component}.
function readOwnVcs(owner, offset, found, done) {
  Shelly.call("Shelly.GetComponents", { dynamic_only: true, include: ["status"], offset: offset }, function (res, ec) {
    if (ec !== 0 || !res || !res.components) {
      print("Could not list virtual components:", ec);
      done(found);
      return;
    }
    for (var i = 0; i < res.components.length; i++) {
      var c = res.components[i];
      if (c && c.attrs && c.attrs.owner === owner && typeof c.attrs.role === "string") {
        found[c.attrs.role] = c;
      }
    }
    var next = offset + res.components.length;
    if (res.components.length > 0 && typeof res.total === "number" && next < res.total) {
      readOwnVcs(owner, next, found, done);
    } else {
      done(found);
    }
  });
}

function sameList(a, b) {
  if (!a || a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function setGroupMembers(group, members) {
  var current = group.status ? group.status.value : null;
  if (members.length === 0 || sameList(current, members)) return;
  var id = Number(group.key.split(":")[1]);
  Shelly.call("Group.Set", { id: id, value: members }, function (res, ec, msg) {
    if (ec !== 0) print("Could not fill the Boiler scheduler group:", ec, msg);
  });
}

// Handles are requested only for roles that exist: on firmware 2.2.0,
// Script.getVcHandle() for a declared but uncreated role crashed the device.
function loadVcHandles(done) {
  if (typeof Script === "undefined" || !Script || typeof Script.getVcHandle !== "function" ||
      typeof Shelly.getCurrentScriptId !== "function") {
    vcMissing(allVcNames());
    done();
    return;
  }
  readOwnVcs("script:" + Shelly.getCurrentScriptId(), 0, {}, function (found) {
    var missing = [];
    var members = [];
    for (var i = 0; i < VC_ROLES.length; i++) {
      var name = VC_ROLES[i][0];
      var role = VC_ROLES[i][1];
      var h = null;
      if (found[role]) {
        try {
          h = Script.getVcHandle(role);
        } catch (e) {
          h = null;
        }
      }
      if (h) {
        vc[name] = h;
        members.push(found[role].key);
      } else {
        missing.push(name);
      }
    }
    if (missing.length > 0) vcMissing(missing);
    if (found[VC_GROUP_ROLE]) setGroupMembers(found[VC_GROUP_ROLE], members);
    // Continue from a timer: the device's JS stack is too small to run the
    // first tick inside this RPC callback.
    Timer.set(10, false, done);
  });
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
// The firmware's script stack is small: keep call chains shallow and expressions flat.

function daysFromCivil(y, m, d) {
  if (m <= 2) y -= 1;
  var era = Math.floor(y / 400);
  var yoe = y - era * 400;
  var mp = (m + 9) % 12;
  var a = 153 * mp + 2;
  var doy = Math.floor(a / 5) + d - 1;
  var doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z) {
  z += 719468;
  var era = Math.floor(z / 146097);
  var doe = z - era * 146097;
  var a = doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096);
  var yoe = Math.floor(a / 365);
  var doy = doe - 365 * yoe - Math.floor(yoe / 4) + Math.floor(yoe / 100);
  var b = 5 * doy + 2;
  var mp = Math.floor(b / 153);
  var c = 153 * mp + 2;
  var d = doy - Math.floor(c / 5) + 1;
  var m = mp < 10 ? mp + 3 : mp - 9;
  var y = yoe + era * 400;
  if (m <= 2) y += 1;
  return { y: y, m: m, d: d };
}

var dstYear = 0;
var dstOn = 0;
var dstOff = 0;

// EU summer time runs from 01:00 UTC on the last Sunday of March to that of October.
function cacheDst(y) {
  var marchEnd = daysFromCivil(y, 4, 1) - 1;
  var octoberEnd = marchEnd + 214;
  dstOn = (marchEnd - (marchEnd + 4) % 7) * 86400 + 3600;
  dstOff = (octoberEnd - (octoberEnd + 4) % 7) * 86400 + 3600;
  dstYear = y;
}

function brusselsOffset(t) {
  // An approximate year is enough: it is only off near New Year, far from either switch.
  var y = 1970 + Math.floor(t / 31556952);
  if (y !== dstYear) cacheDst(y);
  if (t >= dstOn && t < dstOff) return 7200;
  return 3600;
}

function localDayNumber(t) {
  var local = t + brusselsOffset(t);
  return Math.floor(local / 86400);
}

function localMinutes(t) {
  var local = t + brusselsOffset(t);
  var sec = local - Math.floor(local / 86400) * 86400;
  return Math.floor(sec / 60);
}

function dayStartUtc(dayNum) {
  var offset = brusselsOffset(dayNum * 86400 - 3600);
  return dayNum * 86400 - offset;
}

function hoursInDay(dayNum) {
  var start = dayStartUtc(dayNum);
  var end = dayStartUtc(dayNum + 1);
  return Math.round((end - start) / 3600);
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
    while (i < n - 1) {
      var minutes = localMinutes(start + i * 3600);
      if (minutes >= block.startHour * 60) break;
      i++;
    }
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
  sortNumbers(out);
  return out;
}

// The device runtime has no Array.prototype.sort; lists here hold at most 25 numbers.
function sortNumbers(list) {
  for (var i = 1; i < list.length; i++) {
    var v = list[i];
    var j = i - 1;
    while (j >= 0 && list[j] > v) {
      list[j + 1] = list[j];
      j--;
    }
    list[j + 1] = v;
  }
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
  sortNumbers(chosen);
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
    var m = localMinutes(start + hours[i] * 3600);
    parts.push(pad2(Math.floor(m / 60)) + ":00");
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
    var periodStart = entsoeTime(dayStartUtc(dayNum));
    var periodEnd = entsoeTime(dayStartUtc(dayNum + 1));
    var url = CONFIG.apiUrl + "?securityToken=" + token +
      "&documentType=A44&contract_MarketAgreement.type=A01" +
      "&in_Domain=" + CONFIG.biddingZone + "&out_Domain=" + CONFIG.biddingZone +
      "&periodStart=" + periodStart + "&periodEnd=" + periodEnd;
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
      var todayKey = dayKey(localDayNumber(now));
      if (addPlan(plan, todayKey)) {
        print("Price plan for", plan.d + ":", formatHours(dayNum, plan.h));
        requestTick();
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
  requestTick();
}

function cancelBoost(source) {
  if (boostUntil === 0) return;
  boostUntil = 0;
  print("Boiler boost cancelled from " + source);
  saveBoost();
  requestTick();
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

  if (fetchInFlight || now < nextFetchAt) return;
  if (findPlan(dayKey(today + 1))) return;
  var minutes = localMinutes(now);
  if (minutes >= CONFIG.fetchAfterLocalMinutes) fetchPlan(today + 1, now);
}

var tickPending = false;

// Callbacks run tick from a fresh timer so its call chain starts on an empty stack.
function requestTick() {
  if (tickPending) return;
  tickPending = true;
  if (Timer.set(10, false, runRequestedTick) === null) tickPending = false;
}

function runRequestedTick() {
  tickPending = false;
  tick();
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
  loadVcHandles(startWithHandles);
}

function startWithHandles() {
  if (vc.boost) vc.boost.on("change", handleBoostToggle);
  if (vc.enabled) {
    vc.enabled.on("change", function (ev) {
      if (ev && typeof ev.value === "boolean") {
        print("Scheduler", ev.value ? "enabled" : "disabled", "from web UI");
        requestTick();
      }
    });
  }
  Shelly.addEventHandler(handleBoost);
  Shelly.addStatusHandler(function (ev) {
    // Re-apply the schedule immediately when the output is changed outside the script.
    if (ev && (ev.component === "switch:" + CONFIG.switchId ||
        ev.component === "switch:" + CONFIG.fallbackSwitchId) &&
        ev.delta && typeof ev.delta.output === "boolean") requestTick();
  });
  Timer.set(CONFIG.tickIntervalMs, true, tick);
  requestTick();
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
