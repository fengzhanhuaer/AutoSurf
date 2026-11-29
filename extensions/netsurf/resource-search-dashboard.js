(function () {
  const search = globalThis.NetSurfResourceSearch;
  const sites = globalThis.NetSurfSites;
  const el = id => document.getElementById(id);
  const node = (tag, text) => { const item = document.createElement(tag); if (text !== undefined) item.textContent = text; return item; };
  let configured = sites.settings();
  let selected = new Set();
  let records = new Map();
  let controller = null;
  let sort = {key: "seeders", direction: -1};
  let initialized = false;
  let loadRevision = 0;
  let planned = [];
  let lastKeyword = "";
  function picker() {
    el("resource-site-list").replaceChildren();
    const enabled = sites.catalog.filter(site => configured.sites[site.id].enabled);
    const available = enabled.filter(site => search.engine(site));
    selected = new Set(available.filter(site => !initialized || selected.has(site.id)).map(site => site.id));
    initialized = true;
    for (const site of available) {
      const label = node("label"); const input = node("input");
      input.type = "checkbox"; input.checked = selected.has(site.id); input.disabled = !!controller; input.dataset.siteId = site.id;
      input.addEventListener("change", () => { if (input.checked) selected.add(site.id); else selected.delete(site.id); selectionCount(); });
      label.append(input, node("span", site.name)); el("resource-site-list").append(label);
    }
    const unsupported = enabled.filter(site => !search.engine(site));
    el("resource-unsupported").textContent = !enabled.length ? "尚无启用站点，请先在站点设置中启用。" : unsupported.length ? `暂未适配聚合搜索：${unsupported.map(site => site.name).join("、")}。可通过站点维护打开原站搜索。` : "使用当前浏览器登录，仅搜索所选站点的第一页。";
    selectionCount();
  }
  function selectionCount() { el("resource-selection-count").textContent = `已选 ${selected.size} 个`; }
  function controls() {
    el("resource-submit").disabled = !!controller;
    el("resource-keyword").disabled = !!controller;
    el("resource-cancel").hidden = !controller;
    for (const item of el("resource-site-list").querySelectorAll("input")) item.disabled = !!controller;
    for (const id of ["resource-select-all", "resource-select-none"]) el(id).disabled = !!controller;
  }
  function render() {
    const items = [...records.values()].flatMap(record => record.items);
    const filter = el("resource-filter").value.trim().toLocaleLowerCase();
    const visible = items.filter(item => `${item.title} ${item.siteName}`.toLocaleLowerCase().includes(filter));
    visible.sort((a, b) => {
      const left = a[sort.key], right = b[sort.key];
      if (left === null || left === undefined) return right === null || right === undefined ? a.url.localeCompare(b.url) : 1;
      if (right === null || right === undefined) return -1;
      return (typeof left === "number" ? left - right : String(left).localeCompare(String(right), "zh-CN", {numeric: true})) * sort.direction || a.url.localeCompare(b.url);
    });
    el("resource-results").replaceChildren();
    for (const item of visible) {
      const row = node("tr"); const title = node("td"); const link = node("a", item.title);
      link.href = item.url; link.target = "_blank"; link.rel = "noopener noreferrer"; title.append(link);
      row.append(node("td", item.siteName), title, ...[item.size || "—", item.seeders ?? "—", item.leechers ?? "—", item.snatched ?? "—"].map(value => node("td", String(value))));
      el("resource-results").append(row);
    }
    el("resource-result-count").textContent = filter ? `显示 ${visible.length} / 共 ${items.length} 条` : `共 ${items.length} 条`;
    el("resource-empty").hidden = visible.length > 0;
    const allEmpty = planned.length > 0 && records.size === planned.length && [...records.values()].every(record => record.status === "success" && record.items.length === 0);
    el("resource-empty").textContent = controller ? "正在搜索，结果将陆续显示…" : items.length ? "没有符合筛选条件的资源" : allEmpty ? "没有找到匹配资源，请尝试其他关键词" : records.size ? "未取得资源，请展开各站搜索进度查看原因" : "输入关键词并搜索，结果会显示在这里";
    el("resource-site-statuses").replaceChildren();
    for (const site of planned) {
      const record = records.get(site.id); const line = node("div"); line.className = "search-site-result";
      const empty = record?.status === "success" && !record.items.length;
      const badge = node("span", record?.status === "success" ? empty ? "无结果" : "完成" : record?.status === "error" ? "失败" : record?.status === "cancelled" ? "已停止" : record?.status === "running" ? "搜索中" : controller ? "排队中" : "未执行");
      badge.className = "status-badge"; badge.dataset.tone = record?.status === "success" && !empty ? "success" : record?.status === "error" ? "warning" : "neutral";
      const link = node("a", "站内搜索"); link.href = search.searchURL(site, lastKeyword); link.target = "_blank"; link.rel = "noopener noreferrer";
      line.append(node("strong", site.name), badge, node("span", record?.message || ""), link); el("resource-site-statuses").append(line);
    }
    for (const button of document.querySelectorAll("[data-resource-sort]")) button.closest("th").setAttribute("aria-sort", button.dataset.resourceSort === sort.key ? sort.direction === 1 ? "ascending" : "descending" : "none");
  }
  el("resource-search-form").addEventListener("submit", async event => {
    event.preventDefault(); if (controller) return;
    const keyword = el("resource-keyword").value.trim();
    const targets = sites.catalog.filter(site => selected.has(site.id) && configured.sites[site.id].enabled && search.engine(site));
    if (!keyword || !targets.length) { el("resource-progress").textContent = !keyword ? "请输入关键词" : "请至少选择一个已适配站点"; return; }
    planned = targets;
    lastKeyword = keyword;
    records = new Map(); el("resource-filter").value = "";
    controller = new AbortController(); controls(); render();
    el("resource-progress").textContent = `正在搜索 ${planned.length} 个站点…`;
    try {
      await search.run(planned, keyword, {signal: controller.signal, timeout: configured.scheduleConfig.timeout * 1000,
        permitted: site => chrome.permissions.contains({origins: sites.origins(site)}),
        onUpdate: (site, record) => { records.set(site.id, record); render(); const done = [...records.values()].filter(item => item.status !== "running").length; el("resource-progress").textContent = `已处理 ${done} / ${planned.length} 个站点`; }});
      const cancelled = controller.signal.aborted;
      const successful = [...records.values()].filter(item => item.status === "success").length;
      const failed = [...records.values()].filter(item => item.status === "error").length;
      el("resource-progress").textContent = `${cancelled ? "搜索已停止" : "搜索完成"}：成功 ${successful}，失败 ${failed}，未完成 ${planned.length - successful - failed}`;
    } catch { el("resource-progress").textContent = "搜索中断，请重试"; }
    finally { controller = null; controls(); picker(); render(); }
  });
  el("resource-cancel").addEventListener("click", () => { controller?.abort(); });
  el("resource-select-all").addEventListener("click", () => { if (controller) return; selected = new Set(sites.catalog.filter(site => configured.sites[site.id].enabled && search.engine(site)).map(site => site.id)); picker(); });
  el("resource-select-none").addEventListener("click", () => { if (controller) return; selected.clear(); picker(); });
  el("resource-filter").addEventListener("input", render);
  for (const button of document.querySelectorAll("[data-resource-sort]")) button.addEventListener("click", () => { sort = {key: button.dataset.resourceSort, direction: sort.key === button.dataset.resourceSort ? -sort.direction : 1}; render(); });
  async function load() {
    const revision = ++loadRevision;
    try { const saved = await chrome.storage.local.get(["sites", "scheduleConfig"]); if (revision !== loadRevision) return; configured = sites.settings(saved); if (!controller) picker(); }
    catch { el("resource-progress").textContent = "无法读取搜索站点设置，请重新加载插件"; }
  }
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && (changes.sites || changes.scheduleConfig)) { controller?.abort(); void load(); } });
  void load();
})();
