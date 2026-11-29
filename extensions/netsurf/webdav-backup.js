(function (root) {
  const alarmName = "netsurf-webdav-backup";
  const stateKey = "webdavBackupState";
  const defaults = {url: "", username: "", auto: false, startTime: "08:00", maxFiles: 10};
  const snapshotKeys = ["autoEnabled", "sites", "scheduleConfig", "periodicTasks"];
  const backupFilename = /^netsurf-settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}\.json$/;
  const directoryProperties = '<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getlastmodified/><D:getetag/></D:prop></D:propfind>';

  function directory(value) {
    let parsed;
    try { parsed = new URL(typeof value === "string" ? value.trim() : ""); }
    catch { throw new Error("请输入完整的 WebDAV 目录地址"); }
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.href.includes("?") || parsed.href.includes("#") || parsed.href.length > 2048) {
      throw new Error("WebDAV 地址须为 HTTP 或 HTTPS 目录，账号和密码请单独填写");
    }
    if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
    return parsed;
  }

  function permissions() { return {permissions: ["cookies"], origins: ["http://*/*", "https://*/*"]}; }

  function nextDaily(startTime, now = Date.now()) {
    const [hours, minutes] = startTime.split(":").map(Number);
    const next = new Date(now);
    next.setHours(hours, minutes, 0, 0);
    if (next.getTime() <= now) {
      next.setDate(next.getDate() + 1);
      next.setHours(hours, minutes, 0, 0);
    }
    return next.getTime();
  }

  function parseConfig(input, previous) {
    const url = directory(input?.url).href;
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const password = input.password;
    if (username.length > 256 || /[:\u0000-\u001f\u007f]/.test(username) || typeof password !== "string" || password.length > 1024 || /[\u0000-\u001f\u007f]/.test(password)) {
      throw new Error("WebDAV 账号或密码格式无效");
    }
    if (!username && password) throw new Error("请填写 WebDAV 用户名");
    if (typeof input.auto !== "boolean" || typeof input.startTime !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.startTime)) {
      throw new Error("请选择有效的每日备份时间");
    }
    const maxFiles = input.maxFiles ?? previous?.maxFiles ?? defaults.maxFiles;
    if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 100) throw new Error("最多保留须为 1 至 100 份");
    const sameAccount = previous?.url && new URL(url).origin === new URL(previous.url).origin && username === previous.username;
    const retainedPassword = sameAccount ? previous.password : "";
    const loginPassword = username ? password || retainedPassword : "";
    return {url, username, password: loginPassword, auto: input.auto, startTime: input.startTime, maxFiles, completeBackupReady: true, id: root.crypto.randomUUID()};
  }

  function authorization({username, password}) {
    const encoded = new TextEncoder().encode(`${username}:${password}`);
    return "Basic " + btoa(String.fromCharCode(...encoded));
  }

  function httpFailure(status) {
    if (status === 404 || status === 409) return `WebDAV 目录不存在（HTTP ${status}）`;
    if (status === 405) return "WebDAV 目录不支持上传（HTTP 405）";
    if (status === 412) return "WebDAV 备份文件已变化，请重新备份（HTTP 412）";
    if (status === 507) return "WebDAV 可用空间不足（HTTP 507）";
    return `WebDAV 上传失败（HTTP ${status}）`;
  }

  function authenticationFailure(response, config) {
    const challenge = response.headers.get("WWW-Authenticate") || "";
    if (!/(?:^|,\s*)Basic\b/i.test(challenge) && /(?:^|,\s*)(?:Digest|Bearer|NTLM|Negotiate)\b/i.test(challenge)) {
      return "WebDAV 服务器未提供 Basic 认证（HTTP 401），请使用支持 Basic 认证的入口";
    }
    if (!config.username || !config.password) return "WebDAV 要求认证（HTTP 401），请填写用户名和密码或应用密码后保存";
    return "WebDAV 认证未通过（HTTP 401），请核对用户名和密码，或使用服务器的应用密码";
  }

  async function readWebdavText(response, maxBytes = 4 * 1024 * 1024) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("WebDAV 未返回目录清单");
    const decoder = new TextDecoder();
    let size = 0;
    let xml = "";
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) return xml + decoder.decode();
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new Error("WebDAV 目录清单过大，请使用单独的备份目录");
        }
        xml += decoder.decode(value, {stream: true});
      }
    } finally { reader.releaseLock(); }
  }

  // Read the DAV properties used by rotation without interpreting a DTD or XML entities from the server.
  function xmlProperty(xml, name) {
    const tag = `(?:[\\w.-]+:)?${name}`;
    const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?\\/>|<(${tag})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/\\1\\s*>`));
    return match ? (match[2] ?? "").trim() : null;
  }

  function xmlText(value) {
    const entities = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'"};
    return value?.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (_, entity) => {
      if (entity[0] !== "#") return entities[entity];
      const code = entity[1] === "x" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
  }

  function listOwnedFiles(xml, url) {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("WebDAV 目录清单格式无效");
    const clean = xml.replace(/<!--[^]*?-->/g, "").replace(/^\s*<\?xml\s[^]*?\?>/, "").trim();
    const document = clean.match(/^<((?:[\w.-]+:)?multistatus)(?:\s[^>]*)?>([^]*)<\/\1\s*>$/);
    if (!document) throw new Error("WebDAV 未返回有效的目录清单");
    const destination = new URL(url);
    const parent = decodeURIComponent(destination.pathname);
    const owned = new Map();
    let foundDirectory = false;
    for (const [, , entry] of document[2].matchAll(/<((?:[\w.-]+:)?response)(?:\s[^>]*)?>([^]*?)<\/\1\s*>/g)) {
      const href = xmlText(xmlProperty(entry, "href"));
      if (!href || /[<>]/.test(href)) continue;
      let resource, path;
      try { resource = new URL(href, destination); path = decodeURIComponent(resource.pathname); }
      catch { continue; }
      if (resource.origin !== destination.origin || resource.username || resource.password || resource.search || resource.hash) continue;
      const type = xmlProperty(entry, "resourcetype");
      const collection = /<(?:[\w.-]+:)?collection\b/.test(type || "");
      if ((path === parent || path + "/" === parent) && collection) foundDirectory = true;
      if (!path.startsWith(parent) || collection) continue;
      const filename = path.slice(parent.length);
      if (!backupFilename.test(filename)) continue;
      if (type === null) throw new Error("WebDAV 未返回备份文件类型，无法安全轮换");
      const modified = Date.parse(xmlText(xmlProperty(entry, "getlastmodified")) || "");
      const etag = xmlText(xmlProperty(entry, "getetag")) || "";
      owned.set(filename, {filename, modified, match: /^"[^"\x00-\x1f\x7f]*"$/.test(etag) ? etag : "*"});
    }
    if (!foundDirectory) throw new Error("WebDAV 清单未确认目标目录，备份已停止");
    return [...owned.values()];
  }

  function create(chrome, vault, {now = Date.now, fetcher = (...args) => root.fetch(...args), snapshot, sendNative} = {}) {
    let queue = Promise.resolve();
    function serialize(action) {
      const result = queue.then(action);
      queue = result.catch(() => {});
      return result;
    }

    async function read() {
      const config = await vault.read();
      const stored = (await chrome.storage.local.get(stateKey))[stateKey];
      return {config, state: config && stored?.configId === config.id ? stored : null};
    }

    function view(config, state) {
      const {url, username, auto, startTime, maxFiles = defaults.maxFiles} = config || defaults;
      return {config: {url, username, auto, startTime, maxFiles, hasPassword: Boolean(config?.password), needsAuthorization: Boolean(config && !config.completeBackupReady)}, nextAt: auto ? state?.nextAt ?? null : null, lastResult: state?.lastResult ?? null};
    }

    function store(state) { return chrome.storage.local.set({[stateKey]: state}); }

    function arm(config, state) {
      if (!config?.auto) return chrome.alarms.clear(alarmName);
      return chrome.alarms.create(alarmName, {when: Math.max(now() + 1000, state.nextAt)});
    }

    async function resume() {
      const {config, state} = await read();
      if (!config) return;
      const current = {...state, configId: config.id};
      if (current.lastResult?.status === "running") {
        current.lastResult = {...current.lastResult, status: "error", message: "上次备份中断，请重新备份"};
      }
      if (config.auto && !Number.isFinite(current.nextAt)) current.nextAt = nextDaily(config.startTime, now());
      if (!state || current.nextAt !== state.nextAt || current.lastResult !== state.lastResult) await store(current);
      await arm(config, current);
    }

    async function save(input) {
      const {config: previous, state} = await read();
      const config = parseConfig(input, previous);
      if (config.auto && !await chrome.permissions.contains(permissions())) throw new Error("未授权完整备份所需的访问权限");
      const sameDestination = previous?.url === config.url && previous.username === config.username;
      const keepSchedule = config.auto && sameDestination && previous.auto && previous.startTime === config.startTime && Number.isFinite(state?.nextAt);
      const saved = {configId: config.id, nextAt: config.auto ? keepSchedule ? state.nextAt : nextDaily(config.startTime, now()) : null, lastResult: sameDestination ? state?.lastResult ?? null : null};
      await vault.save(config);
      await store(saved);
      await arm(config, saved);
      return view(config, saved);
    }

    async function upload(config, timestamp) {
      if (!await chrome.permissions.contains(permissions())) throw new Error("WebDAV 或 Cookie 访问权限已撤销，请重新授权");
      const authentication = config.username ? {Authorization: authorization(config)} : {};
      const workDeadline = AbortSignal.timeout(45000);
      async function request(url, options) {
        const signal = AbortSignal.any([workDeadline, AbortSignal.timeout(20000)]);
        try {
          return await fetcher(url, {...options, headers: {...options.headers, ...authentication}, credentials: "omit", redirect: "error", cache: "no-store", signal});
        } catch {
          throw new Error(signal.aborted ? "WebDAV 请求超时" : "无法连接 WebDAV，或服务器要求跳转，请检查目录地址");
        }
      }
      let nativeAvailable = Boolean(sendNative);
      async function write(filename, options) {
        const url = filename ? new URL(filename, config.url).href : config.url;
        if (!nativeAvailable) return request(url, options);
        if (workDeadline.aborted) throw new Error("WebDAV 请求超时");
        const headers = options.headers || {};
        let reply;
        try {
          reply = await sendNative({
            Directory: config.url, Method: options.method, Filename: filename,
            Username: config.username, Password: config.password,
            ...(headers["If-Match"] ? {IfMatch: headers["If-Match"]} : {}),
            ...(headers["If-None-Match"] ? {IfNoneMatch: headers["If-None-Match"]} : {}),
            ...(options.body ? {Body: options.body} : {})
          });
        } catch (error) {
          if (!/specified native messaging host (?:not found|is forbidden)/i.test(error.message)) {
            throw new Error("本机 WebDAV 客户端未确认写入结果");
          }
          nativeAvailable = false;
          return request(url, options);
        }
        if (reply?.error === "timeout") throw new Error("本机 WebDAV 请求超时");
        if (!Number.isInteger(reply?.status) || reply.status < 200 || reply.status > 599) throw new Error("本机 WebDAV 客户端请求失败");
        if (reply.status >= 300 && reply.status < 400) throw new Error("WebDAV 服务器要求跳转，请检查目录地址");
        return new Response(null, {status: reply.status, headers: {
          "Content-Type": reply.contentType || "", "WWW-Authenticate": reply.authentication || ""
        }});
      }
      const list = async (url, depth) => {
        const response = await request(url, {method: "PROPFIND", headers: {Depth: depth, "Content-Type": "application/xml; charset=utf-8"}, body: directoryProperties});
        if (response.status === 401) throw new Error(authenticationFailure(response, config));
        return response;
      };
      let listing = await list(config.url, "1");
      if (listing.status === 404) {
        const parent = new URL("..", config.url).href;
        if (parent === config.url) throw new Error("WebDAV 入口返回 HTTP 404，请填写服务器提供的 WebDAV 目录地址");
        const parentListing = await list(parent, "0");
        if (parentListing.status !== 207) throw new Error(`备份目录不存在（HTTP 404），且无法访问 WebDAV 父目录（HTTP ${parentListing.status}）`);
        listOwnedFiles(await readWebdavText(parentListing), parent);
        const created = await write("", {method: "MKCOL"});
        if (created.status === 401) throw new Error(authenticationFailure(created, config));
        if (![201, 405].includes(created.status)) throw new Error(`无法创建 WebDAV 备份目录（HTTP ${created.status}）`);
        listing = await list(config.url, "1");
      }
      if (!listing.ok) throw new Error(`无法读取目录以限制备份数量（HTTP ${listing.status}）`);
      if (listing.status !== 207) throw new Error("WebDAV 未返回可用于限制备份数量的目录清单");
      const files = listOwnedFiles(await readWebdavText(listing), config.url);
      const maxFiles = config.maxFiles ?? defaults.maxFiles;
      const rotate = files.length >= maxFiles;
      if (rotate && files.some(file => !Number.isFinite(file.modified))) throw new Error("WebDAV 未返回备份文件的修改时间，无法轮换");
      const ordered = files.sort((a, b) => a.modified - b.modified || a.filename.localeCompare(b.filename));
      const filename = rotate ? ordered[0].filename : `netsurf-settings-${new Date(timestamp).toISOString().replace(/[:.]/g, "-")}-${root.crypto.randomUUID().slice(0, 8)}.json`;
      const condition = rotate ? {"If-Match": ordered[0].match} : {"If-None-Match": "*"};
      const settings = await chrome.storage.local.get(snapshotKeys);
      const document = await snapshot(settings);
      const response = await write(filename, {
        method: "PUT", headers: {"Content-Type": "application/json; charset=utf-8", ...condition}, body: JSON.stringify(document, null, 2)
      });
      if (response.status === 401) throw new Error(authenticationFailure(response, config));
      if (response.status === 403) {
        const detail = await readWebdavText(response, 4096).catch(() => "");
        if (detail.includes("不允许跨站操作")) throw new Error("WebDAV 服务器拒绝跨站写入（HTTP 403），请使用允许浏览器扩展写入的 WebDAV 入口");
        throw new Error("WebDAV 目录可读，但服务器拒绝写入备份文件（HTTP 403），请检查目录或共享账号的写入权限");
      }
      if (!response.ok) throw new Error(httpFailure(response.status));
      if (![200, 201, 204].includes(response.status) || response.headers.get("Content-Type")?.includes("text/html")) {
        throw new Error("WebDAV 未确认写入备份文件，请检查目录地址");
      }
      let count = files.length + (rotate ? 0 : 1);
      const excess = rotate ? ordered.slice(1, files.length - maxFiles + 1) : [];
      for (const oldest of excess) {
        try {
          const deleted = await write(oldest.filename, {method: "DELETE", headers: {"If-Match": oldest.match}});
          if (![200, 204, 404].includes(deleted.status)) throw new Error(`HTTP ${deleted.status}`);
          count -= 1;
        } catch (error) {
          return {filename, count, status: "warning", message: `备份成功，旧文件清理未完成（${error.message}）`};
        }
      }
      return {filename, count, status: "success", message: "备份成功"};
    }

    async function run(automatic) {
      const {config, state} = await read();
      if (!config) {
        if (!automatic) throw new Error("请先保存 WebDAV 设置");
        return;
      }
      const timestamp = now();
      if (automatic && (!config.auto || !Number.isFinite(state?.nextAt) || state.nextAt > timestamp)) return;
      const current = {...state, configId: config.id};
      if (automatic) current.nextAt = nextDaily(config.startTime, timestamp);
      current.lastResult = {status: "running", time: timestamp, message: "正在上传"};
      await store(current);
      if (automatic) await arm(config, current);
      try {
        if (automatic && !config.completeBackupReady) throw new Error("请重新保存一次 WebDAV 设置，授权默认包含 Cookie 和站点密码的备份");
        const outcome = await upload(config, timestamp);
        if (!automatic && !config.completeBackupReady) {
          config.completeBackupReady = true;
          await vault.save(config);
        }
        current.lastResult = {...outcome, time: now()};
      } catch (error) {
        current.lastResult = {status: "error", time: now(), message: error.message || "WebDAV 备份失败"};
      }
      await store(current);
      return view(config, current);
    }

    async function dispatch(message) {
      if (message.action === "status") {
        const {config, state} = await read();
        return view(config, state);
      }
      if (message.action === "save") return save(message.config);
      if (message.action === "run") return run(false);
      throw new Error("未知 WebDAV 操作");
    }

    return {dispatch: message => serialize(() => dispatch(message)), resume: () => serialize(resume), alarm: () => serialize(() => run(true))};
  }

  const api = {alarmName, stateKey, directory, permissions, nextDaily, create};
  root.NetSurfWebdav = api;
  if (typeof module !== "undefined") module.exports = api;
})(globalThis);
