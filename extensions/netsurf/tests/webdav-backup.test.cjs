const assert = require("node:assert/strict");
const test = require("node:test");
const webdav = require("../webdav-backup.js");

function harness() {
  let now = new Date(2026, 10, 29, 7, 30).getTime();
  let config = null;
  let permitted = true;
  let responseCode = 201;
  let responseBody = null;
  const saved = {};
  const alarms = new Map();
  const uploads = [];
  const removals = [];
  const files = new Map();
  let listCode = 207;
  const collection = name => `<D:response><D:href>${name}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`;
  const features = {
    storage: {local: {
      get: async key => Array.isArray(key) ? {autoEnabled: true} : {[key]: structuredClone(saved[key])},
      set: async record => Object.assign(saved, structuredClone(record))
    }},
    permissions: {contains: async () => permitted},
    alarms: {create: async (name, settings) => alarms.set(name, settings.when), clear: async name => alarms.delete(name)}
  };
  const vault = {read: async () => config, save: async value => { config = value; }};
  const options = {now: () => now, snapshot: settings => ({settings, cookies: [{name: "test"}]}), fetcher: async (url, request) => {
    const path = new URL(url).pathname;
    if (request.method === "PROPFIND") {
      if (listCode !== 207) return new Response(null, {status: listCode});
      const resources = [...files].map(([name, modified]) => `<D:response><D:href>${name}</D:href><D:propstat><D:prop><D:resourcetype/><D:getlastmodified>${new Date(modified).toUTCString()}</D:getlastmodified><D:getetag>&quot;${modified}&quot;</D:getetag></D:prop></D:propstat></D:response>`);
      return new Response(`<D:multistatus xmlns:D="DAV:">${collection(path)}${resources.join("")}</D:multistatus>`, {status: 207});
    }
    if (request.method === "DELETE") {
      removals.push(path);
      files.delete(path);
      return new Response(null, {status: 204});
    }
    uploads.push({url, request});
    if (responseCode === 201) files.set(path, now);
    return new Response(responseBody, {status: responseCode});
  }};
  const start = sendNative => webdav.create(features, vault, {...options, sendNative});
  return {start, saved, alarms, uploads, files, removals, at: timestamp => { now = timestamp; }, deny: () => { permitted = false; }, respond: (status, body = null) => { responseCode = status; responseBody = body; }, denyList: () => { listCode = 403; }};
}

const settings = {url: "https://dav.example.test:8443/backup", username: "fixture-user", password: "fixture-password", auto: true, startTime: "08:00"};

test("daily plan resumes an overdue alarm once and re-arms after failure", async () => {
  const h = harness();
  const worker = h.start();
  const saved = await worker.dispatch({action: "save", config: settings});
  assert.equal(saved.nextAt, new Date(2026, 10, 29, 8).getTime());
  assert.equal(saved.config.hasPassword, true);
  assert.equal(Object.hasOwn(saved.config, "password"), false);
  assert.equal(h.uploads.length, 0);
  h.at(new Date(2026, 11, 2, 9).getTime());
  h.alarms.clear();
  const restarted = h.start();
  await restarted.resume();
  assert.equal(h.alarms.get(webdav.alarmName), new Date(2026, 11, 2, 9, 0, 1).getTime());
  h.respond(403);
  const [result] = await Promise.all([restarted.alarm(), restarted.alarm()]);
  assert.equal(result.lastResult.status, "error");
  assert.match(result.lastResult.message, /403/);
  assert.equal(h.uploads.length, 1);
  assert.equal(h.alarms.get(webdav.alarmName), new Date(2026, 11, 3, 8).getTime());
  h.deny();
  await restarted.dispatch({action: "save", config: {...settings, password: "", auto: false}});
  await restarted.alarm();
  assert.equal(h.alarms.has(webdav.alarmName), false);
  assert.equal(h.uploads.length, 1);
});

test("WebDAV retains credentials for the same account and isolates server origins", async () => {
  const h = harness();
  const worker = h.start();
  await worker.dispatch({action: "save", config: settings});
  await worker.dispatch({action: "save", config: {...settings, password: ""}});
  const result = await worker.dispatch({action: "run"});
  assert.equal(result.lastResult.status, "success");
  const {url, request} = h.uploads[0];
  assert.match(url, /^https:\/\/dav\.example\.test:8443\/backup\/netsurf-settings-.*\.json$/);
  assert.equal(request.method, "PUT");
  assert.equal(request.redirect, "error");
  assert.equal(request.credentials, "omit");
  assert.equal(request.headers.Authorization, `Basic ${Buffer.from("fixture-user:fixture-password").toString("base64")}`);
  assert.deepEqual(JSON.parse(request.body), {settings: {autoEnabled: true}, cookies: [{name: "test"}]});
  const sameServer = await worker.dispatch({action: "save", config: {...settings, url: "https://dav.example.test:8443/other", password: ""}});
  assert.equal(sameServer.config.hasPassword, true);
  const moved = await worker.dispatch({action: "save", config: {...settings, url: "https://dav.example.test/other", password: ""}});
  assert.equal(moved.config.hasPassword, false);
  h.deny();
  const denied = await worker.dispatch({action: "run"});
  assert.match(denied.lastResult.message, /权限/);
  assert.equal(h.uploads.length, 1);
});

test("WebDAV accepts explicit ports and rejects embedded credentials and ambiguous addresses", () => {
  assert.equal(webdav.directory("http://127.0.0.1:8080/NetSurf").href, "http://127.0.0.1:8080/NetSurf/");
  assert.equal(webdav.directory("https://dav.example.test:9443/folder/").port, "9443");
  for (const input of ["https://user:pass@webdav.test/path", "https://webdav.test/path?key=1", "https://webdav.test/path#fragment", "file:///backup", "webdav.test/path"]) {
    assert.throws(() => webdav.directory(input));
  }
});

test("retention rotates at the cap and only removes excess NetSurf backups after a successful write", async () => {
  const h = harness();
  const worker = h.start();
  const first = "/backup/netsurf-settings-2026-11-25T07-00-00-000Z-aaaaaaaa.json";
  const second = "/backup/netsurf-settings-2026-11-26T07-00-00-000Z-bbbbbbbb.json";
  const nested = "/backup/archive/netsurf-settings-2026-11-24T07-00-00-000Z-cccccccc.json";
  const unrelated = "/backup/notes.json";
  h.files.set(first, Date.UTC(2026, 10, 25));
  h.files.set(second, Date.UTC(2026, 10, 26));
  h.files.set(nested, Date.UTC(2026, 10, 24));
  h.files.set(unrelated, Date.UTC(2026, 10, 24));
  await worker.dispatch({action: "save", config: {...settings, maxFiles: 2}});
  assert.equal((await worker.dispatch({action: "run"})).lastResult.count, 2);
  assert.equal(new URL(h.uploads[0].url).pathname, first);
  assert.equal(h.uploads[0].request.headers["If-Match"], `"${Date.UTC(2026, 10, 25)}"`);
  assert.equal(h.files.size, 4);
  await worker.dispatch({action: "save", config: {...settings, maxFiles: 1}});
  h.respond(500);
  assert.equal((await worker.dispatch({action: "run"})).lastResult.status, "error");
  assert.deepEqual(h.removals, []);
  h.respond(201);
  assert.equal((await worker.dispatch({action: "run"})).lastResult.count, 1);
  assert.equal(new URL(h.uploads[2].url).pathname, second);
  assert.deepEqual(h.removals, [first]);
  assert.ok(h.files.has(unrelated) && h.files.has(nested) && h.files.has(second));
});

test("a server that refuses to list the directory does not receive an upload", async () => {
  const h = harness();
  const worker = h.start();
  await worker.dispatch({action: "save", config: settings});
  h.denyList();
  const result = await worker.dispatch({action: "run"});
  assert.match(result.lastResult.message, /无法读取目录/);
  assert.equal(h.uploads.length, 0);
});

test("WebDAV reports a server cross-site write rejection without retrying or rotating backups", async () => {
  const h = harness();
  const worker = h.start();
  await worker.dispatch({action: "save", config: settings});
  h.respond(403, JSON.stringify({error: "不允许跨站操作", internal: "fixture-detail"}));
  const result = await worker.dispatch({action: "run"});
  assert.equal(result.lastResult.status, "error");
  assert.match(result.lastResult.message, /拒绝跨站写入.*HTTP 403/);
  assert.doesNotMatch(result.lastResult.message, /fixture-detail/);
  assert.equal(h.uploads.length, 1);
  assert.deepEqual(h.removals, []);
});

test("the installed desktop client writes the configured backup with its normal conditions", async () => {
  const h = harness();
  const messages = [];
  const worker = h.start(async data => { messages.push(data); return {status: 201}; });
  await worker.dispatch({action: "save", config: settings});
  const result = await worker.dispatch({action: "run"});
  assert.equal(result.lastResult.status, "success");
  assert.equal(h.uploads.length, 0);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0], {
    Directory: "https://dav.example.test:8443/backup/",
    Filename: result.lastResult.filename,
    Method: "PUT",
    Username: "fixture-user",
    Password: "fixture-password",
    IfNoneMatch: "*",
    Body: JSON.stringify({settings: {autoEnabled: true}, cookies: [{name: "test"}]}, null, 2)
  });
});

test("direct uploads remain available without a desktop client, and an ambiguous client failure is not retried", async () => {
  const h = harness();
  const absent = h.start(async () => { throw new Error("Specified native messaging host not found."); });
  await absent.dispatch({action: "save", config: settings});
  assert.equal((await absent.dispatch({action: "run"})).lastResult.status, "success");
  assert.equal(h.uploads.length, 1);
  const uncertain = h.start(async () => { throw new Error("Native host has exited."); });
  assert.equal((await uncertain.dispatch({action: "run"})).lastResult.status, "error");
  assert.equal(h.uploads.length, 1);
});
