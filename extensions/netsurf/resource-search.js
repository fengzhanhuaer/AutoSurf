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
    if (schema === "nexus") { url.searchParams.set("search_area", /^tt\d{7,9}$/i.test(query) ? "4" : "0"); url.searchParams.set("notnewword", "1"); }
    return url.href;
  }
  function requestURL(site, keyword) {
    const page = searchURL(site, keyword);
    if (site.id !== "jpopsuki.eu") return page;
    const url = new URL("/ajax.php", site.origin);
    for (const [key, value] of Object.entries({section: "torrents", action: "advanced", disablegrouping: "1", torrentname: String(keyword).trim()})) url.searchParams.set(key, value);
    return url.href;
  }
  function detailURL(site, value) {
    try {
      const url = new URL(value, site.origin);
      if (url.protocol !== "https:" || url.port || url.username || url.password || !site.hosts.includes(url.hostname)) return null;
      const gazelle = engine(site) === "gazelle";
      const expected = gazelle ? "/torrents.php" : "/details.php";
      const id = url.searchParams.get("id");
      const torrent = url.searchParams.get("torrentid");
      if (url.pathname !== expected || gazelle && url.searchParams.has("action") || !/^\d+$/.test(id || "") && !(gazelle && id === null && /^\d+$/.test(torrent || ""))) return null;
      const safe = new URL(expected, site.origin);
      if (id !== null) safe.searchParams.set("id", id);
      if (gazelle && /^\d+$/.test(torrent || "")) safe.searchParams.set("torrentid", torrent);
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
  function explicitEmpty(doc, site, recognized) {
    const hidden = '[hidden], [aria-hidden="true"], [style*="display: none"], [style*="display:none"]';
    const message = /^(?:(?:对不起|對不起|抱歉|sorry)[，,!！:：]?\s*)?(?:(?:没有|沒有|未)(?:找到|搜索到|搜尋到)[^。.!！？]{0,100}(?:种子|種子|资源|資源|结果|結果)|(?:没有|沒有|暂无|暫無)(?:(?:符合(?:搜索|搜尋)?条件|符合條件|匹配|相关|相關|可用)的|任何)?(?:种子|種子|资源|資源|结果|結果)|no (?:torrents|results|matches|records)(?: (?:were )?found)?|nothing found)(?:[。.!！,，：:\s]|$)/i;
    const marked = [...doc.querySelectorAll("h1, h2, h3, p, td, div, strong")].some(node => {
      const text = node.textContent.trim().replace(/\s+/g, " ");
      return text.length <= 240 && !node.closest(hidden) && message.test(text);
    });
    if (!marked) return false;
    if (recognized) return true;
    const account = [...doc.querySelectorAll('#info_block a[href], #userinfo a[href], #userinfo_stats a[href]')].some(link => {
      try { const url = new URL(link.getAttribute("href"), site.origin); return url.origin === site.origin && ["/userdetails.php", "/user.php"].includes(url.pathname) && /^\d+$/.test(url.searchParams.get("id") || ""); } catch { return false; }
    });
    const form = [...doc.forms].some(form => {
      try { const url = new URL(form.getAttribute("action") || "/torrents.php", site.origin); return url.origin === site.origin && url.pathname === "/torrents.php" && (form.getAttribute("method") || "get").toLowerCase() === "get" && form.querySelector('input[name="search"], input[name="searchstr"], input[name="torrentname"]'); } catch { return false; }
    });
    return account && form;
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
        if (site.id === "52pt.site" && ![...row.querySelectorAll('a[href]')].some(link => {
          try { const target = new URL(link.getAttribute("href"), site.origin); return target.protocol === "https:" && !target.port && !target.username && !target.password && site.hosts.includes(target.hostname) && target.pathname === "/download.php" && candidates.some(item => new URL(item.url).searchParams.get("id") === target.searchParams.get("id")); } catch { return false; }
        })) continue;
        recognized = true;
        const {link, url} = candidates.find(item => item.link.getAttribute("title")) || candidates[0];
        const title = (link.getAttribute("title") || link.textContent).trim().replace(/\s+/g, " ").slice(0, 500);
        const size = cells[columns.size]?.textContent.trim() || cells.map(cell => cell.textContent.trim()).find(value => bytes(value) !== null) || "";
        const field = name => quantity(cells[columns[name]]?.textContent);
        if (title && !items.has(url)) items.set(url, {siteId: site.id, siteName: site.name, title, url, size, sizeBytes: bytes(size), seeders: field("seeders"), leechers: field("leechers"), snatched: field("snatched")});
      }
    }
    if (!items.size && explicitEmpty(doc, site, recognized || tables.length > 0)) return [];
    if (!recognized) throw new Error("未识别到资源列表，站点可能尚未加载或需要单独适配");
    if (!items.size) throw new Error("资源列表为空但缺少明确的无结果提示");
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
          const response = await fetcher(requestURL(site, keyword), {method: "GET", credentials: "include", signal: controller.signal, redirect: "follow", cache: "no-store"});
          if (signal?.aborted || controller.signal.aborted) throw new Error("中断");
          if (response.status === 401) throw new Error("请先在原站登录");
          if (response.status === 403) throw new Error("访问受限（HTTP 403），请打开原站检查");
          if (response.status === 429) throw new Error("请求过于频繁（HTTP 429），请稍后重试");
          if (response.status === 468) throw new Error("站点安全验证（HTTP 468），请在原站完成验证");
          if (!response.ok) throw new Error(`请求失败（HTTP ${response.status}）`);
          if (response.url) {
            const url = new URL(response.url);
            if (url.protocol !== "https:" || !site.hosts.includes(url.hostname)) throw new Error("站点跳转到未适配地址");
            if (/login|signin|auth/i.test(url.pathname)) throw new Error("请先在原站登录");
          }
          const html = await response.text();
          if (signal?.aborted || controller.signal.aborted) throw new Error("中断");
          const items = parse(site, html);
          onUpdate(site, {status: "success", message: items.length ? `${items.length} 条（第一页，最多 200 条）` : "无匹配结果（搜索完成）", items});
        } catch (error) {
          onUpdate(site, {status: signal?.aborted ? "cancelled" : "error", message: signal?.aborted ? "已停止" : controller.signal.aborted ? "请求超时，请检查原站或增加站点超时设置" : error.message || "请求失败", items: []});
        } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
      }
    }
    await Promise.all(Array.from({length: Math.min(3, selected.length)}, worker));
  }
  const api = {engine, searchURL, requestURL, detailURL, quantity, bytes, parse, run};
  root.NetSurfResourceSearch = api;
  if (typeof module !== "undefined") module.exports = api;
})(globalThis);
