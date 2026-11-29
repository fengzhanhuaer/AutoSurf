const assert = require("node:assert/strict");
const test = require("node:test");
const search = require("../resource-search.js");
const sites = require("../sites.js");

test("query encoding and detail links preserve only safe resource identifiers", () => {
  const site = sites.get("hdarea.club");
  const url = new URL(search.searchURL(site, "电影 & 1080p"));
  assert.equal(url.origin, site.origin);
  assert.equal(url.searchParams.get("search"), "电影 & 1080p");
  assert.equal(search.detailURL(site, "/details.php?id=42&passkey=secret#fragment"), `${site.origin}/details.php?id=42`);
  for (const value of ["https://outside.test/details.php?id=42", "javascript:alert(1)", "/attendance.php?id=42", "/details.php?id=x", "https://user:password@hdarea.club/details.php?id=42"]) assert.equal(search.detailURL(site, value), null);
  assert.throws(() => search.searchURL(sites.get("piggo"), "movie"), /尚未适配/);
  assert.throws(() => search.searchURL(site, " "), /关键词/);
  assert.equal(new URL(search.searchURL(sites.get("jpopsuki.eu"), "test")).searchParams.get("searchstr"), "test");
});

test("numeric normalization uses binary sizes and preserves missing peer counts", () => {
  assert.equal(search.bytes("1.5 GiB"), 1.5 * 1024 ** 3);
  assert.equal(search.bytes("1,024 MB"), 1024 ** 3);
  assert.equal(search.bytes("40 B"), 40);
  assert.equal(search.bytes("unknown"), null);
  assert.equal(search.quantity("1,234"), 1234);
  assert.equal(search.quantity("0"), 0);
  assert.equal(search.quantity("—"), null);
});

test("JPopSuki requests its documented AJAX endpoint while keeping the visible search page", () => {
  const site = sites.get("jpopsuki.eu");
  const query = "音乐 & Live";
  const request = new URL(search.requestURL(site, query));
  assert.equal(request.pathname, "/ajax.php");
  assert.deepEqual(Object.fromEntries(request.searchParams), {section: "torrents", action: "advanced", disablegrouping: "1", torrentname: query});
  assert.equal(new URL(search.searchURL(site, query)).pathname, "/torrents.php");
  assert.equal(new URL(search.searchURL(sites.get("1ptba.com"), "tt1234567")).searchParams.get("search_area"), "4");
});

test("Gazelle detail URLs distinguish torrents from download actions", () => {
  const site = sites.get("jpopsuki.eu");
  assert.equal(search.detailURL(site, "/torrents.php?torrentid=45&passkey=private"), site.origin + "/torrents.php?torrentid=45");
  assert.equal(search.detailURL(site, "/torrents.php?id=23&torrentid=45"), site.origin + "/torrents.php?id=23&torrentid=45");
  for (const value of ["/torrents.php?action=download&id=45", "/torrents.php?torrentid=bad", "https://other.test/torrents.php?torrentid=45"]) assert.equal(search.detailURL(site, value), null);
});

test("permission failures remain per site and never issue requests", async () => {
  const records = [];
  await search.run([sites.get("hdarea.club"), sites.get("audiences.me")], "test", {permitted: async () => false, fetcher: () => { assert.fail("request without permission"); }, onUpdate: (site, record) => records.push([site.id, record])});
  assert.equal(records.filter(([, record]) => record.status === "error").length, 2);
  assert.match(records.at(-1)[1].message, /未授权/);
});

test("search limits concurrency and cancellation stops queued sites", async () => {
  const controller = new AbortController(); let calls = 0;
  const records = [];
  await search.run(sites.catalog.filter(site => search.engine(site)).slice(0, 6), "test", {
    signal: controller.signal,
    fetcher: (url, options) => new Promise((resolve, reject) => {
      calls++;
      assert.equal(options.method, "GET"); assert.equal(options.credentials, "include");
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), {once: true});
      if (calls === 3) controller.abort();
    }), onUpdate: (site, record) => records.push(record)
  });
  assert.equal(calls, 3);
  assert.equal(records.filter(record => record.status === "cancelled").length, 3);
});

test("timeouts and authentication errors are not reported as empty successes", async () => {
  const records = [];
  await search.run([sites.get("hdarea.club")], "test", {timeout: 10,
    fetcher: (url, {signal}) => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    onUpdate: (site, record) => records.push(record)
  });
  assert.match(records.at(-1).message, /超时/);
  await search.run([sites.get("hdarea.club")], "test", {fetcher: async () => ({ok: false, status: 401}), onUpdate: (site, record) => records.push(record)});
  assert.equal(records.at(-1).status, "error"); assert.match(records.at(-1).message, /登录/);
});
