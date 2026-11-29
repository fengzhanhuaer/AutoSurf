(function (root) {
  // Modern applications require separate API adapters; do not guess their endpoints.
  const custom = new Set(["hdcity.city", "hxpt.org", "kp.m-team.cc", "monikadesign.uk", "nanyangpt.com", "piggo", "rousi.pro", "sunnypt.top", "totheglory.im", "zhuque.in"]);
  function engine(site) { return custom.has(site.id) ? null : site.id === "jpopsuki.eu" ? "gazelle" : site.homePath === "/index.php" ? "nexus" : null; }
  function searchURL(site, keyword) {
    const schema = engine(site);
    const query = String(keyword).trim();
    if (!schema) throw new Error("该站新版搜索尚未适配");
    if (!query || query.length > 160) throw new Error("请输入 1–160 字的关键词");
    const url = new URL("/torrents.php", site.origin);
    url.searchParams.set(schema === "gazelle" ? "searchstr" : "search", query);
    if (schema === "nexus") { url.searchParams.set("search_area", "0"); url.searchParams.set("notnewword", "1"); }
    return url.href;
  }
  function detailURL(site, value) {
    try {
      const url = new URL(value, site.origin);
      if (url.protocol !== "https:" || url.port || url.username || url.password || !site.hosts.includes(url.hostname)) return null;
      const expected = engine(site) === "gazelle" ? "/torrents.php" : "/details.php";
      const id = url.searchParams.get("id");
      if (url.pathname !== expected || !/^\d+$/.test(id || "")) return null;
      const safe = new URL(expected, site.origin); safe.searchParams.set("id", id);
      const torrent = url.searchParams.get("torrentid");
      if (engine(site) === "gazelle" && /^\d+$/.test(torrent || "")) safe.searchParams.set("torrentid", torrent);
      return safe.href;
    } catch { return null; }
  }
  function quantity(value) {
    const text = String(value || "").replace(/[,\s]/g, "");
    return /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
  }
  function bytes(value) {
    const match = String(value || "").replace(/,/g, "").match(/^\s*(\d+(?:\.\d+)?)\s*([KMGTPE]?)(?:i?B)\s*$/i);
    return match ? Number(match[1]) * 1024 ** " KMGTPE".indexOf(match[2].toUpperCase() || " ") : null;
  }
  function parse(site, html, Parser = root.DOMParser) {
    const doc = new Parser().parseFromString(html, "text/html");
    const text = doc.body?.textContent || "";
    if (doc.querySelector('input[type="password"]') || /请先登录|登录后搜索|not logged in/i.test(text)) throw new Error("请先在原站登录");
    if (/Just a moment|Checking your browser|验证您是真人|雷池\s*WAF|安全验证中/i.test(text) || doc.querySelector('iframe[src*="challenges.cloudflare.com"], #challenge-form')) throw new Error("请在原站完成安全验证");
    const tables = [...doc.querySelectorAll("table.torrents, table.torrent_table, #torrent_table")];
    const items = new Map();
    let recognized = false;
    for (const table of tables) {
      let columns = {};
      for (const row of table.rows) {
        if (row.closest("table") !== table) continue;
        const cells = [...row.cells];
        const candidates = [...row.querySelectorAll('a[href]')].map(link => ({link, url: detailURL(site, link.getAttribute("href"))})).filter(item => item.url && (item.link.getAttribute("title") || item.link.textContent.trim()));
        const names = cells.map(cell => [cell.textContent, ...[...cell.querySelectorAll("img")].map(img => `${img.alt} ${img.title} ${img.className}`)].join(" ").trim());
        const sizeIndex = names.findIndex(name => /大小|体积|\bsize\b/i.test(name));
        if (sizeIndex >= 0 && !candidates.length) {
          columns = {size: sizeIndex, seeders: names.findIndex(name => /做种|种子数|\bseeders?\b/i.test(name)), leechers: names.findIndex(name => /下载数|下载中|吸血|\bleechers?\b/i.test(name)), snatched: names.findIndex(name => /完成|\bsnatched\b/i.test(name))};
          recognized = true;
          continue;
        }
        if (!candidates.length) continue;
        recognized = true;
        const {link, url} = candidates.find(item => item.link.getAttribute("title")) || candidates[0];
        const title = (link.getAttribute("title") || link.textContent).trim().replace(/\s+/g, " ").slice(0, 500);
        const size = cells[columns.size]?.textContent.trim() || cells.map(cell => cell.textContent.trim()).find(value => bytes(value) !== null) || "";
        const field = name => quantity(cells[columns[name]]?.textContent);
        if (title && !items.has(url)) items.set(url, {siteId: site.id, siteName: site.name, title, url, size, sizeBytes: bytes(size), seeders: field("seeders"), leechers: field("leechers"), snatched: field("snatched")});
      }
    }
    if (!recognized) throw new Error("未识别到资源列表，站点可能尚未加载或需要单独适配");
    if (!items.size && !/没有(?:找到|符合|搜索)|暂无|无匹配|没有种子|nothing found|no (?:torrents|results|matches)/i.test(text)) throw new Error("资源列表为空但缺少明确的无结果提示");
    return [...items.values()].slice(0, 200);
  }
  async function run(selected, keyword, {signal, fetcher = root.fetch.bind(root), permitted = async () => true, timeout = 30000, onUpdate = () => {}} = {}) {
    let index = 0;
    async function worker() {
      while (index < selected.length && !signal?.aborted) {
        const site = selected[index++];
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener("abort", abort, {once: true});
        const timer = setTimeout(abort, timeout);
        onUpdate(site, {status: "running", message: "搜索中…", items: []});
        try {
          if (!await permitted(site)) throw new Error("未授权站点访问，请在站点设置中重新启用该站");
          if (signal?.aborted || controller.signal.aborted) throw new Error("中断");
          const response = await fetcher(searchURL(site, keyword), {method: "GET", credentials: "include", signal: controller.signal, redirect: "follow", cache: "no-store"});
          if (signal?.aborted || controller.signal.aborted) throw new Error("中断");
          if (response.status === 401) throw new Error("请先在原站登录");
          if ([403, 429, 468].includes(response.status)) throw new Error("访问受限，请打开原站检查");
          if (!response.ok) throw new Error(`请求失败（HTTP ${response.status}）`);
          if (response.url) {
            const url = new URL(response.url);
            if (url.protocol !== "https:" || !site.hosts.includes(url.hostname)) throw new Error("站点跳转到未适配地址");
            if (/login|signin|auth/i.test(url.pathname)) throw new Error("请先在原站登录");
          }
          const html = await response.text();
          if (signal?.aborted || controller.signal.aborted) throw new Error("中断");
          const items = parse(site, html);
          onUpdate(site, {status: "success", message: `${items.length} 条（第一页，最多 200 条）`, items});
        } catch (error) {
          onUpdate(site, {status: signal?.aborted ? "cancelled" : "error", message: signal?.aborted ? "已停止" : controller.signal.aborted ? "请求超时，请检查原站或增加站点超时设置" : error.message || "请求失败", items: []});
        } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
      }
    }
    await Promise.all(Array.from({length: Math.min(3, selected.length)}, worker));
  }
  const api = {engine, searchURL, detailURL, quantity, bytes, parse, run};
  root.NetSurfResourceSearch = api;
  if (typeof module !== "undefined") module.exports = api;
})(globalThis);
