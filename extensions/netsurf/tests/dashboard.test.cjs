const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function harness(reply = async () => ({status: "ready", message: "可以尝试签到"}), initial = {}) {
  const elements = new Map();
  function element(tag = "div") {
    return {tagName: tag.toUpperCase(), set id(value) { elements.set(value, this); }, textContent: "", value: "", disabled: false, checked: false, hidden: false, dataset: {}, children: [], attributes: {}, handlers: {}, click() {}, addEventListener(type, callback) { this.handlers[type] = callback; }, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; }, append(...children) { this.children.push(...children); }, replaceChildren() { this.children = []; }};
  }
  const getElement = id => { if (!elements.has(id)) elements.set(id, element(["open", "inspect", "run", "save-site", "backup", "restore"].includes(id) ? "button" : "div")); return elements.get(id); };
  const timers = new Map();
  const requests = [];
  let nextTimer = 0;
  let closed = false;
  let changed;
  const context = vm.createContext({
    Date,
    URL,
    document: {getElementById: getElement, createElement: element, querySelectorAll: selector => [...elements.values()].filter(item => selector === "button" ? item.tagName === "BUTTON" : selector === "input[type=checkbox]" ? item.type === "checkbox" || item === elements.get("auto") : false)},
    window: {location: {hash: "#overview"}, addEventListener() {}, close: () => { closed = true; }},
    setTimeout: callback => { nextTimer += 1; timers.set(nextTimer, callback); return nextTimer; },
    clearTimeout: id => timers.delete(id),
    chrome: {
      runtime: {getManifest: () => ({version: "0.2.0"}), sendMessage: message => { requests.push(message); return reply(message); }},
      permissions: {request: async () => true},
      storage: {
        local: {get: async () => initial},
        onChanged: {addListener: callback => { changed = callback; }}
      }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "catalog.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "site-rules.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "sites.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "periodic.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "dashboard.js"), "utf8"), context);
  return {
    elements, requests,
    evaluate: source => vm.runInContext(source, context),
    click: id => elements.get(id).handlers.click(),
    timeout: () => [...timers.values()].forEach(callback => callback()),
    closed: () => closed,
    changes: updates => changed(Object.fromEntries(Object.entries(updates).map(([key, newValue]) => [key, {newValue}])), "local"),
    changed: result => changed({lastResult: {newValue: result}}, "local")
  };
}

test("overview sorting compares numeric values, puts missing values last and toggles direction", () => {
  const runtime = harness();
  const order = runtime.evaluate(`(() => {
    results = {
      piggo: {profile: {bonus: "2 GB"}},
      "audiences.me": {profile: {bonus: "12 MB"}},
      "52pt.site": {profile: {bonus: "—"}}
    };
    const selected = [sites.get("piggo"), sites.get("audiences.me"), sites.get("52pt.site")];
    overviewSort.key = "bonus"; overviewSort.direction = 1;
    const ascending = sortOverviewSites(selected).map(site => site.id);
    overviewSort.direction = -1;
    const descending = sortOverviewSites(selected).map(site => site.id);
    return {ascending: ascending.join(","), descending: descending.join(",")};
  })()`);
  assert.equal(order.ascending, "piggo,audiences.me,52pt.site");
  assert.equal(order.descending, "audiences.me,piggo,52pt.site");
});

test("overview sorting supports status and update time columns", () => {
  const runtime = harness();
  const order = runtime.evaluate(`(() => {
    results = {
      piggo: {status: "error", time: "2026-11-08T01:00:00Z"},
      "audiences.me": {status: "already_done", verified: true, confirmedDay: sites.day(), time: "2026-11-08T02:00:00Z"},
      "52pt.site": {status: "ready", time: "2026-11-07T01:00:00Z"}
    };
    const selected = [sites.get("piggo"), sites.get("audiences.me"), sites.get("52pt.site")];
    overviewSort.key = "signin"; overviewSort.direction = 1;
    const status = sortOverviewSites(selected).map(site => site.id);
    overviewSort.key = "updated"; overviewSort.direction = -1;
    const updated = sortOverviewSites(selected).map(site => site.id);
    return {status: status.join(","), updated: updated.join(",")};
  })()`);
  assert.equal(order.status, "52pt.site,piggo,audiences.me");
  assert.equal(order.updated, "audiences.me,piggo,52pt.site");
});

test("sign-in and refresh retry failures are displayed independently", async () => {
  const sites = require("../sites.js");
  const day = sites.day();
  const runtime = harness(() => new Promise(() => {}), {
    schedule: {day, attempts: 4, failures: 3},
    refreshSchedule: {day, attempts: 2, failures: 1}
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.elements.get("signin-failure-count").textContent, "3");
  assert.equal(runtime.elements.get("refresh-failure-count").textContent, "1");
  assert.equal(runtime.elements.get("summary-signin-failures").textContent, "3");
  assert.equal(runtime.elements.get("summary-refresh-failures").textContent, "1");
  runtime.changes({schedule: {day, attempts: 4, failures: 4}, refreshSchedule: {day, attempts: 3, failures: 2}});
  assert.equal(runtime.elements.get("signin-failure-count").textContent, "4");
  assert.equal(runtime.elements.get("refresh-failure-count").textContent, "2");
  assert.equal(runtime.elements.get("summary-signin-failures").textContent, "4");
  assert.equal(runtime.elements.get("summary-refresh-failures").textContent, "2");
});

test("clicking shows progress immediately and cannot be overwritten by initial storage", async () => {
  const runtime = harness(() => new Promise(() => {}));
  const completed = runtime.click("inspect");
  assert.match(runtime.elements.get("status").textContent, /正在刷新并检查/);
  assert.equal(runtime.elements.get("run").disabled, true);
  await Promise.resolve();
  runtime.changed({message: "旧结果"});
  assert.match(runtime.elements.get("status").textContent, /正在刷新并检查/);
  runtime.timeout();
  await completed;
});

test("refresh-only defaults off, persists through settings and renames the row action", async () => {
  const runtime = harness(async message => message.type === "site-settings" ? {saved: true, config: {enabled: true, refreshOnly: message.config.refreshOnly}} : {status: "ready", message: "可以尝试签到"});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.elements.has("refresh-only"), false);
  for (const row of runtime.elements.get("site-list").children) assert.equal(runtime.elements.get("refresh-only-" + row.dataset.siteId).checked, ["u2.dmhy.org", "ptchdbits.co"].includes(row.dataset.siteId));
  assert.equal(runtime.elements.get("refresh-only-hdsky.me").disabled, false);
  assert.equal(runtime.elements.get("refresh-only-52pt.site").disabled, false);
  runtime.elements.get("refresh-only-piggo").checked = true;
  await runtime.elements.get("refresh-only-piggo").handlers.change();
  assert.equal(runtime.elements.get("refresh-only-piggo").checked, true);
  assert.equal(runtime.elements.get("refresh-only-audiences.me").checked, false);
  assert.equal(runtime.elements.get("refresh-only-52pt.site").disabled, false);
  assert.equal(runtime.elements.get("run").textContent, "刷新");
  assert.match(runtime.elements.get("site-toggle-status").textContent, /PigGo 仅刷新已开启/);
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.requests.at(-1))), {type: "site-settings", siteId: "piggo", config: {refreshOnly: true}});
});

test("one-click sign-in dispatches the serialized batch and cached next-class text stays unknown", async () => {
  const runtime = harness(async () => ({results: {}, skipped: 1}));
  await new Promise(resolve => setImmediate(resolve));
  await runtime.click("run-all");
  assert.equal(runtime.requests.at(-1).type, "run-all");
  runtime.changed({status: "profile_only", profile: {level: "Next class: Veteran UserAccount age (days): 822.10 / 224 (Met) D", uploaded: "4.087 TiB"}});
  assert.equal(runtime.elements.get("profile-level").textContent, "—");
  assert.equal(runtime.elements.get("profile-uploaded").textContent, "4.087 TiB");
});

test("cached fields strip rank prefixes and numeric detail links and show separate seeding points", () => {
  const runtime = harness();
  runtime.changed({status: "ready", profile: {level: "(小学)Power User", bonus: "18,142,137.0 [明细]", seedingPoints: "123.45 [明细]"}});
  assert.equal(runtime.elements.get("profile-level").textContent, "Power User");
  assert.equal(runtime.elements.get("profile-bonus").textContent, "18,142,137.0");
  assert.equal(runtime.elements.get("profile-seedingPoints").textContent, "123.45");
});

test("failed refresh keeps the last successful profile update time visible", () => {
  const runtime = harness();
  const profileTime = "2026-10-14T01:00:00.000Z";
  runtime.changed({status: "error", time: "2026-10-15T02:00:00.000Z", profileTime, profile: {level: "Insane User", uploaded: "4.087 TiB"}});
  assert.equal(runtime.elements.get("profile-level").textContent, "Insane User");
  assert.equal(runtime.elements.get("checked").textContent, new Date(profileTime).toLocaleString("zh-CN", {month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}));
});

test("PigGo lock has a clear action and leaves confirmed sign-in visible", async () => {
  const runtime = harness(async () => ({opened: true}));
  await new Promise(resolve => setImmediate(resolve));
  const time = new Date().toISOString();
  const signinState = {status: "already_done", verified: true, time};
  runtime.changed({signinState, refreshState: {status: "error", requiresUnlock: true, message: "请在原站解锁", time}});
  assert.equal(runtime.elements.get("site-status").textContent, "已完成");
  assert.equal(runtime.elements.get("refresh-status").textContent, "需解锁");
  assert.equal(runtime.elements.get("open").textContent, "去解锁");
  await runtime.click("open");
  assert.equal(runtime.requests.at(-1).unlock, true);
  runtime.changed({signinState, refreshState: {status: "success", time}, profile: {bonus: "123"}});
  assert.equal(runtime.elements.get("refresh-status").textContent, "已刷新");
  assert.equal(runtime.elements.get("open").textContent, "打开");
});

test("only running confirmation is pending and a terminal confirmation failure is explicit", () => {
  const runtime = harness(() => new Promise(() => {}));
  runtime.changed({status: "pending", message: "正在核验"});
  assert.equal(runtime.elements.get("site-status").textContent, "核验中");
  runtime.changed({status: "error", confirmationFailed: true, message: "签到核验失败：核验超时"});
  assert.equal(runtime.elements.get("site-status").textContent, "签到失败");
  assert.equal(runtime.elements.get("site-status").attributes.title, "签到核验失败：核验超时");
  assert.equal(runtime.elements.get("site-status").dataset.tone, "warning");
  assert.doesNotMatch(runtime.elements.get("completed-count").textContent, /^1 /);
});

test("refresh-only shows today's refresh without claiming a sign-in and keeps old fields on failure", async () => {
  const runtime = harness(() => new Promise(() => {}), {sites: {piggo: {enabled: true, refreshOnly: true}}});
  await new Promise(resolve => setImmediate(resolve));
  runtime.changed({status: "refreshed", verified: true, time: new Date().toISOString(), profile: {level: "User", bonus: "123"}});
  assert.equal(runtime.elements.get("refresh-status").textContent, "已刷新");
  assert.equal(runtime.elements.get("completed-count").textContent, "0 / 0");
  assert.equal(runtime.elements.get("refresh-count").textContent, "1 / 1");
  runtime.changed({status: "ready", verified: true, time: "2000-01-01T00:00:00.000Z", profile: {level: "User", bonus: "123"}});
  assert.equal(runtime.elements.get("refresh-status").textContent, "待刷新");
  assert.equal(runtime.elements.get("refresh-count").textContent, "— / 1");
});

test("59 enabled sites split 35 confirmed sign-ins from 18 refresh-only results", async () => {
  const sites = require("../sites.js");
  const refreshIds = ["52pt.site", "audiences.me", "et8.org", "haidan.cc", "hdsky.me", "jpopsuki.eu", "kp.m-team.cc", "monikadesign.uk", "nanyangpt.com", "open.cd", "pt.0ff.cc", "pt.eastgame.org", "pt.keepfrds.com", "ptchdbits.co", "springsunday.net", "tjupt.org", "u2.dmhy.org", "zhuque.in"];
  const signInIds = sites.catalog.filter(site => !refreshIds.includes(site.id)).slice(0, 41).map(site => site.id);
  const active = [...refreshIds, ...signInIds];
  const initial = {sites: Object.fromEntries(sites.catalog.map(site => [site.id, {enabled: active.includes(site.id), refreshOnly: refreshIds.includes(site.id)}]))};
  for (const [index, siteId] of signInIds.entries()) initial[sites.key("lastResult", siteId)] = {status: index < 35 ? "already_done" : "error", verified: true, confirmedDay: sites.day()};
  for (const siteId of refreshIds) initial[sites.key("lastResult", siteId)] = {status: "refreshed", verified: true, confirmedDay: sites.day(), profile: {bonus: "123"}};
  const runtime = harness(() => new Promise(() => {}), initial);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.elements.get("enabled-count").textContent, "59");
  assert.equal(runtime.elements.get("completed-count").textContent, "35 / 41");
  assert.equal(runtime.elements.get("refresh-count").textContent, "18 / 59");
  assert.equal(runtime.elements.get("refresh-summary").hidden, false);
  runtime.changes({[sites.key("lastResult", signInIds[0])]: {status: "refreshed", verified: true, confirmedDay: sites.day(), profile: {bonus: "123"}}});
  assert.equal(runtime.elements.get("completed-count").textContent, "34 / 41");
  assert.equal(runtime.elements.get("refresh-count").textContent, "19 / 59");
});

test("profile-mode sites use refresh totals even without the refresh-only setting", async () => {
  const runtime = harness(() => new Promise(() => {}), {sites: {piggo: {enabled: false}, "jpopsuki.eu": {enabled: true}}, "lastResult:jpopsuki.eu": {status: "profile_only", verified: true, time: new Date().toISOString(), profile: {ratio: "221.51"}}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.elements.get("completed-count").textContent, "0 / 0");
  assert.equal(runtime.elements.get("refresh-count").textContent, "1 / 1");
  assert.equal(runtime.elements.get("refresh-status-jpopsuki.eu").textContent, "已刷新");
});

test("refresh totals reject failed, stale, unverified and missing account data", async () => {
  const runtime = harness(() => new Promise(() => {}), {sites: {piggo: {enabled: true, refreshOnly: true}}});
  await new Promise(resolve => setImmediate(resolve));
  const current = {status: "refreshed", verified: true, time: new Date().toISOString(), profile: {bonus: "123"}};
  for (const invalid of [{status: "error"}, {status: "blocked"}, {status: "pending"}, {verified: false}, {time: "2000-01-01T00:00:00.000Z"}, {profile: {}}, {profile: {level: "Next class: Veteran User"}}]) {
    runtime.changed({...current, ...invalid});
    assert.doesNotMatch(runtime.elements.get("refresh-count").textContent, /^1 /);
    assert.notEqual(runtime.elements.get("refresh-status").textContent, "已刷新");
  }
  runtime.changed({...current, status: "ready"});
  assert.equal(runtime.elements.get("refresh-count").textContent, "1 / 1");
  assert.equal(runtime.elements.get("refresh-status").textContent, "已刷新");
});

test("summary denominators follow refresh-only and enabled switches", async () => {
  const runtime = harness(() => new Promise(() => {}));
  await new Promise(resolve => setImmediate(resolve));
  runtime.changed({status: "already_done", verified: true, time: new Date().toISOString(), profile: {bonus: "123"}});
  assert.equal(runtime.elements.get("completed-count").textContent, "1 / 1");
  assert.equal(runtime.elements.get("refresh-summary").hidden, false);
  runtime.changes({sites: {piggo: {enabled: true, refreshOnly: true}}});
  assert.equal(runtime.elements.get("completed-count").textContent, "0 / 0");
  assert.equal(runtime.elements.get("refresh-count").textContent, "1 / 1");
  assert.equal(runtime.elements.get("refresh-status").textContent, "已刷新");
  runtime.changes({sites: {piggo: {enabled: false}}});
  assert.equal(runtime.elements.get("enabled-count").textContent, "0");
  assert.equal(runtime.elements.get("completed-count").textContent, "0 / 0");
  assert.equal(runtime.elements.get("refresh-count").textContent, "0 / 0");
  assert.equal(runtime.elements.get("refresh-summary").hidden, false);
});

test("a recovered verified day displays completion without inventing a check time", async () => {
  const runtime = harness();
  const now = new Date();
  const confirmedDay = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  runtime.changed({status: "already_done", verified: true, confirmedDay});
  assert.equal(runtime.elements.get("site-status").textContent, "已完成");
  assert.equal(runtime.elements.get("checked").textContent, "—");
  runtime.changed({status: "already_done", verified: true, confirmedDay: "2026-01-01"});
  assert.equal(runtime.elements.get("site-status").textContent, "待核验");
});

test("saved results display immediately during a slow initial inspection", async () => {
  const runtime = harness(() => new Promise(() => {}), {lastResult: {status: "already_done", verified: true, time: new Date().toISOString()}});
  await Promise.resolve();
  assert.equal(runtime.elements.get("site-status").textContent, "已完成");
  assert.equal(runtime.elements.get("inspect").disabled, true);
  runtime.changed({status: "blocked", verified: true, time: new Date().toISOString()});
  assert.equal(runtime.elements.get("site-status").textContent, "需验证");
  assert.match(runtime.elements.get("status").textContent, /正在刷新并检查/);
  runtime.timeout();
});

test("initial storage cannot overwrite a newer result received from a running task", async () => {
  const runtime = harness(() => new Promise(() => {}), {lastResult: {status: "ready"}});
  runtime.changed({status: "already_done", verified: true, time: new Date().toISOString()});
  await Promise.resolve();
  assert.equal(runtime.elements.get("site-status").textContent, "已完成");
  runtime.timeout();
});

test("unanswered messages time out with visible feedback and restore buttons", async () => {
  const runtime = harness(() => new Promise(() => {}));
  const completed = runtime.click("run");
  runtime.timeout();
  await completed;
  assert.match(runtime.elements.get("status").textContent, /通信失败或超时/);
  for (const id of ["open", "inspect", "run", "auto"]) assert.equal(runtime.elements.get(id).disabled, false);
});

test("empty responses leave the dashboard open with an error", async () => {
  const runtime = harness(async () => null);
  await runtime.click("open");
  assert.equal(runtime.closed(), false);
  assert.match(runtime.elements.get("status").textContent, /通信失败或超时/);
});

test("opening PigGo keeps the dashboard open", async () => {
  const runtime = harness(async () => ({opened: true}));
  await runtime.click("open");
  assert.equal(runtime.closed(), false);
});

test("button actions display the returned page status", async () => {
  for (const type of ["inspect", "run"]) {
    const runtime = harness(async () => ({status: "debugging", message: "雷池提示当前环境正在被调试"}));
    await runtime.click(type);
    assert.equal(runtime.requests[0].type, type === "inspect" ? "inspect-all" : type);
    assert.match(runtime.elements.get("status").textContent, /正在被调试/);
  }
});

test("rapid repeated clicks do not dispatch duplicate operations", async () => {
  const runtime = harness(() => new Promise(() => {}));
  const completed = runtime.click("run");
  await runtime.click("run");
  assert.equal(runtime.requests.length, 1);
  runtime.timeout();
  await completed;
});

test("opening the dashboard queries fresh status rather than displaying a cached completion", async () => {
  const runtime = harness(async () => ({status: "ready", message: "可以尝试签到"}), {lastResult: {message: "今日已签到"}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.requests[0].type, "inspect");
  assert.equal(runtime.elements.get("status").textContent, "可以尝试签到");
});

test("today's summary counts only verified current-day completion", async () => {
  for (const result of [
    {status: "already_done", message: "今日已签到", verified: false, time: new Date().toISOString()},
    {status: "already_done", message: "今日已签到", verified: true, time: "2000-01-01T00:00:00.000Z"}
  ]) {
    const runtime = harness(async () => result);
    await runtime.click("inspect");
    assert.equal(runtime.elements.get("completed-count").textContent, "— / 1");
    assert.equal(runtime.elements.get("site-status").textContent, "待核验");
  }
  const runtime = harness(async () => ({status: "already_done", message: "今日已签到", verified: true, time: new Date().toISOString()}));
  await runtime.click("inspect");
  assert.equal(runtime.elements.get("completed-count").textContent, "1 / 1");
});

test("failed settings restore the switch and show a dedicated message", async () => {
  const runtime = harness(async message => message.type === "settings" ? null : {status: "ready", message: "可以尝试签到"}, {autoEnabled: false});
  await new Promise(resolve => setImmediate(resolve));
  runtime.elements.get("auto").checked = true;
  await runtime.elements.get("auto").handlers.change();
  assert.equal(runtime.elements.get("auto").checked, false);
  assert.match(runtime.elements.get("settings-status").textContent, /设置保存失败.*通信失败/);
  assert.equal(runtime.elements.get("status").textContent, "可以尝试签到");
});

test("a delayed initial preference cannot overwrite a setting already saved", async () => {
  let resolveInitial;
  const initial = new Promise(resolve => { resolveInitial = resolve; });
  const runtime = harness(async () => ({enabled: true}), initial);
  runtime.elements.get("auto").checked = true;
  await runtime.elements.get("auto").handlers.change();
  resolveInitial({autoEnabled: false, activity: []});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.elements.get("auto").checked, true);
  assert.equal(runtime.elements.get("auto-mode").textContent, "已开启");
});

test("disabled sites disappear from the overview without dispatching an inspection", async () => {
  const runtime = harness(async () => null, {sites: {piggo: {enabled: false}}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.requests.length, 0);
  assert.equal(runtime.elements.get("overview-body").children.length, 0);
  assert.equal(runtime.elements.get("overview-empty").hidden, false);
  assert.equal(runtime.elements.get("completed-count").textContent, "0 / 0");
});

test("overview renders account fields as text and leaves missing values unknown", async () => {
  const runtime = harness(async () => ({status: "ready", message: "可以尝试签到", profile: {level: "Power User", bonus: "1234.50", uploaded: "2 TiB", downloaded: "1 TiB"}}));
  await runtime.click("inspect");
  assert.equal(runtime.elements.get("profile-level").textContent, "Power User");
  assert.equal(runtime.elements.get("profile-bonus").textContent, "1234.50");
  assert.equal(runtime.elements.get("profile-ratio").textContent, "—");
});

test("overview row refresh requests only that site's background inspection without signing in", async () => {
  const runtime = harness(async () => ({status: "ready", time: new Date().toISOString()}));
  await new Promise(resolve => setImmediate(resolve));
  const actions = runtime.elements.get("overview-body").children[0].children.at(-1).children[0];
  assert.deepEqual(actions.children.map(button => button.textContent), ["打开", "刷新", "签到"]);
  await runtime.click("refresh");
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.requests.at(-1))), {type: "inspect", siteId: "piggo", background: true});
  await runtime.click("refresh");
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.requests.at(-1))), {type: "inspect", siteId: "piggo", background: true});
  assert.equal(runtime.requests.some(message => message.type === "run" || message.type === "run-all"), false);
});

test("refresh-only rows keep a single refresh action", async () => {
  const runtime = harness(async () => ({status: "ready"}), {sites: {piggo: {enabled: true, refreshOnly: true}}});
  await new Promise(resolve => setImmediate(resolve));
  const actions = runtime.elements.get("overview-body").children[0].children.at(-1).children[0];
  assert.deepEqual(actions.children.map(button => button.textContent), ["打开", "刷新"]);
});

test("the site diagnostic action explicitly requests attendance verification", async () => {
  const runtime = harness(async () => ({status: "ready", time: new Date().toISOString()}));
  await new Promise(resolve => setImmediate(resolve));
  await runtime.click("inspect-piggo");
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.requests.at(-1))), {type: "inspect", siteId: "piggo", background: true, verifySignin: true});
});

test("PT navigation places resource search immediately after overview", () => {
  const runtime = harness();
  const links = runtime.elements.get("secondary-nav").children;
  assert.deepEqual(links.map(link => link.textContent), ["概览", "资源搜索", "站点维护", "站点设置"]);
  assert.deepEqual(links.map(link => link.href), ["#overview", "#resources", "#maintenance", "#site-settings"]);
});

test("default and unknown URLs open the overall Dashboard, retaining PT deep links", () => {
  const runtime = harness();
  for (const hash of ["", "#dashboard", "#missing"]) {
    runtime.evaluate(`window.location.hash=${JSON.stringify(hash)};navigate()`);
    assert.equal(runtime.elements.get("view-dashboard").hidden, false);
    assert.equal(runtime.elements.get("view-overview").hidden, true);
    assert.equal(runtime.elements.get("page-title").textContent, "Dashboard");
    assert.equal(runtime.elements.get("run-all").hidden, true);
  }
  runtime.evaluate("window.location.hash='#resources';navigate()");
  assert.equal(runtime.elements.get("view-resources").hidden, false);
  assert.equal(runtime.elements.get("view-dashboard").hidden, true);
});

test("home reuses independent PT totals and counts only enabled daily jobs completed today", async () => {
  const sites = require("../sites.js");
  const runtime = harness(async () => ({results: {}}), {
    periodicTasks: {nodeseek: {enabled: true}, invitesfun: {enabled: false}},
    periodicState: {nodeseek: {completedDay: "2000-1-1", lastResult: {status: "success"}}, invitesfun: {completedDay: sites.day()}},
    schedule: {day: sites.day(), failures: 2}, refreshSchedule: {day: sites.day(), failures: 1}
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.elements.get("home-periodic").textContent, "0 / 1");
  assert.equal(runtime.elements.get("home-periodic-summary").textContent, "已启用 1 / 2 个任务");
  for (const [target, source] of [["home-signin", "summary-signin"], ["home-refresh", "summary-refresh"], ["home-sites", "summary-enabled"]]) assert.equal(runtime.elements.get(target).textContent, runtime.elements.get(source).textContent);
  assert.equal(runtime.elements.get("home-signin-failures").textContent, "2");
  assert.equal(runtime.elements.get("home-refresh-failures").textContent, "1");
  runtime.changes({periodicState: {nodeseek: {completedDay: sites.day()}}});
  assert.equal(runtime.elements.get("home-periodic").textContent, "1 / 1");
  runtime.changes({periodicTasks: {nodeseek: {enabled: false}}});
  assert.equal(runtime.elements.get("home-periodic").textContent, "0 / 0");
});

test("PT pages separate summary, maintenance actions and settings and retain the old settings URL", () => {
  const runtime = harness();
  assert.equal(runtime.elements.get("view-overview").hidden, false);
  assert.equal(runtime.elements.get("view-maintenance").hidden, true);
  assert.equal(runtime.elements.get("inspect").hidden, true);
  runtime.evaluate("window.location.hash='#maintenance';navigate()");
  assert.equal(runtime.elements.get("view-overview").hidden, true);
  assert.equal(runtime.elements.get("view-maintenance").hidden, false);
  assert.equal(runtime.elements.get("run-all").hidden, false);
  runtime.evaluate("window.location.hash='#sites';navigate()");
  assert.equal(runtime.elements.get("page-title").textContent, "站点设置");
  assert.equal(runtime.elements.get("view-site-settings").hidden, false);
  assert.equal(runtime.elements.get("view-maintenance").hidden, true);
  assert.equal(runtime.elements.get("feedback-region").hidden, true);
});

test("background observations cannot overwrite unsaved site settings", async () => {
  const runtime = harness();
  await new Promise(resolve => setImmediate(resolve));
  runtime.elements.get("start-time").value = "11:45";
  runtime.elements.get("site-form").handlers.input();
  runtime.changed({status: "ready", message: "新的检查", verified: true, time: new Date().toISOString()});
  assert.equal(runtime.elements.get("start-time").value, "11:45");
});

test("the full catalog is searchable and shares one schedule form", async () => {
  const runtime = harness(async message => message.type === "schedule-settings" ? {saved: true, scheduleConfig: message.config} : {status: "ready", message: "可以尝试签到"});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.elements.get("site-list").children.length, 64);
  runtime.elements.get("site-search").value = "Audiences";
  runtime.elements.get("site-search").handlers.input();
  assert.equal(runtime.elements.get("site-list").children.length, 1);
  for (const [id, value] of [["start-time", "09:15"], ["retry-interval", "90"], ["retry-count", "2"], ["timeout", "15"]]) runtime.elements.get(id).value = value;
  await runtime.elements.get("site-form").handlers.submit({preventDefault() {}});
  const saved = runtime.requests.find(message => message.type === "schedule-settings");
  assert.equal(saved.siteId, undefined);
  assert.equal(saved.config.startTime, "09:15");
  assert.equal(runtime.elements.get("site-settings-status").textContent, "签到设置已保存，所有站点共用");
});

test("automatic and site switches remain usable while an inspection is waiting", async () => {
  const runtime = harness(async message => {
    if (message.type === "inspect") return new Promise(() => {});
    if (message.type === "settings") return {enabled: message.enabled};
    if (message.type === "site-settings") return {saved: true, config: {enabled: message.config.enabled}};
  });
  const pending = runtime.click("refresh");
  const interactive = runtime.elements.get("auto").disabled;
  runtime.elements.get("auto").checked = true;
  await runtime.elements.get("auto").handlers.change();
  runtime.elements.get("enabled-audiences.me").checked = true;
  await runtime.elements.get("enabled-audiences.me").handlers.change();
  const saved = runtime.elements.get("auto").checked;
  const siteEnabled = runtime.elements.get("enabled-audiences.me").checked;
  runtime.timeout();
  await pending;
  assert.equal(interactive, false);
  assert.equal(saved, true);
  assert.equal(siteEnabled, true);
  assert.equal(runtime.elements.get("auto").checked, true);
});

test("a saved switch remains on when the scheduler reports a separate failure", async () => {
  const runtime = harness(async () => ({enabled: true, warning: "签到计划更新失败：fixture"}));
  runtime.elements.get("auto").checked = true;
  await runtime.elements.get("auto").handlers.change();
  assert.equal(runtime.elements.get("auto").checked, true);
  assert.match(runtime.elements.get("settings-status").textContent, /已保存.*已开启.*签到计划更新失败/);
});

test("an incompatible worker response explains that the extension needs reloading", async () => {
  const runtime = harness(async () => ({status: "error", message: "legacy fixture"}));
  runtime.elements.get("auto").checked = true;
  await runtime.elements.get("auto").handlers.change();
  assert.match(runtime.elements.get("settings-status").textContent, /后台设置响应不兼容.*扩展管理页重新加载/);
});


test("sign-in and refresh outcomes and progress are independent", async () => {
  const runtime = harness(() => new Promise(() => {}));
  const time = new Date().toISOString();
  runtime.changed({status:"already_done",verified:true,time,refreshError:"首页超时",profile:{bonus:"123"}});
  assert.equal(runtime.elements.get("site-status").textContent,"已完成");
  assert.equal(runtime.elements.get("refresh-status").textContent,"刷新失败");
  runtime.changed({status:"error",confirmationFailed:true,time,refreshState:{status:"success",time}});
  assert.equal(runtime.elements.get("site-status").textContent,"签到失败");
  assert.equal(runtime.elements.get("refresh-status").textContent,"已刷新");
  const pending = runtime.click("refresh");
  assert.equal(runtime.elements.get("site-status").textContent,"签到失败");
  assert.equal(runtime.elements.get("refresh-status").textContent,"刷新中");
  runtime.timeout();
  await pending;
  runtime.changed({status:"refreshed",verified:true,time,signinState:{status:"success",verified:true,time:"2000-01-01"},refreshState:{status:"success",time:"2000-01-01"}});
  assert.equal(runtime.elements.get("site-status").textContent,"待核验");
  assert.equal(runtime.elements.get("refresh-status").textContent,"待刷新");
});

test("explicit profile refresh reports its new outcome instead of a stale sign-in or timeout message", async () => {
  for (const refreshStatus of ["success", "error"]) {
    const time = new Date().toISOString();
    const message = refreshStatus === "success" ? "账号数据已刷新" : "资料刷新失败：站点返回 HTTP 502";
    const runtime = harness(async () => ({status:"already_done",message:"今日已签到；旧首页请求超时",time,
      signinState:{status:"success",verified:true,time},refreshState:{status:refreshStatus,message,time}}));
    await new Promise(resolve => setImmediate(resolve));
    await runtime.click("refresh");
    assert.equal(runtime.elements.get("status").textContent,message);
    assert.equal(runtime.elements.get("site-status").textContent,"已完成");
    assert.equal(runtime.elements.get("refresh-status").textContent,refreshStatus === "success" ? "已刷新" : "刷新失败");
  }
});
