(() => {
  const version = chrome.runtime.getManifest().version;
  const contentRevision = "2026-11-30-site-attendance-v131";
  const suppressAuto = globalThis.NetSurfReadOnlyInjection === true;
  delete globalThis.NetSurfReadOnlyInjection;
  if (globalThis.NetSurfContentStarted === contentRevision) return;
  globalThis.NetSurfContentStop?.();
  globalThis.NetSurfContentStarted = contentRevision;
  const site = globalThis.NetSurfSites?.resolve(location.href);
  if (!site && !globalThis.NetSurfPiggo.isPiggo(location.href)) return;
  const piggo = site ? globalThis.NetSurfPiggo.create(new URL(location.href).origin, site.signinPath, site.mode === "profile", site.name) : globalThis.NetSurfPiggo;
  let submitted = false;
  let loginSubmitted = false;
  let loginTask;
  let latestKey = "";
  let updateTimer;

  function diagnose(snapshot, response, status) {
    const entries = Array.from(snapshot.querySelectorAll('a[href], button, input[type="submit"], input[type="button"]')).map(element => {
      const label = (element.textContent || element.value || element.getAttribute("title") || "").trim().slice(0, 80);
      let path = "";
      let targetOrigin = "";
      let hasQuery = false;
      let hasFragment = false;
      try {
        const target = new URL(element.getAttribute("href") || element.form?.getAttribute("action") || "", response.url);
        path = target.pathname;
        targetOrigin = target.origin;
        hasQuery = Boolean(target.search);
        hasFragment = Boolean(target.hash);
      } catch {}
      return {label, path, targetOrigin, hasQuery, hasFragment, disabled: element.disabled === true, tag: element.tagName, id: element.id || "", className: typeof element.className === "string" ? element.className.slice(0, 100) : "", clickHandler: element.hasAttribute("onclick")};
    }).filter(entry => /签到|簽到|打卡|check.?in|attendance/i.test(entry.label + entry.path)).slice(0, 12);
    const profileHints = piggo.profileHints?.(snapshot) || [];
    return {path: new URL(response.url).pathname, httpStatus: response.status, accountFound: Boolean(piggo.accountLink(snapshot)), entries, status, ...(profileHints.length ? {profileHints} : {})};
  }

  async function refreshOnly() {
    const state = await chrome.storage.local.get("sites");
    return globalThis.NetSurfSites?.refreshOnlyRequired(site?.id || "piggo") || state.sites?.[site?.id || "piggo"]?.refreshOnly === true;
  }

  function wait(delay, signal) {
    return new Promise((resolve, reject) => {
      const finish = callback => { signal.removeEventListener("abort", abort); callback(); };
      const timer = setTimeout(() => finish(resolve), delay);
      const abort = () => { clearTimeout(timer); finish(() => reject(new DOMException("Aborted", "AbortError"))); };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, {once: true});
    });
  }

  async function readPage(url, signal) {
    const transient = new Set([408, 500, 502, 503, 504]);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(url, {credentials: "same-origin", cache: "no-store", signal});
        if (!transient.has(response.status) || attempt === 1) return response;
      } catch (error) {
        if (signal.aborted || attempt === 1) throw error;
      }
      await wait(500, signal);
    }
  }

  async function freshSnapshot(timeoutMs = 7000, dataOnly = false, reuseCurrentPage = false, skipDetails = false, preflight = false) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let phase = "首页";
    let requestPath = site?.homePath || "/index.php";
    let diagnostic;
    try {
      if (piggo.profileApi) {
        phase = "账号接口";
        requestPath = "";
        const snapshot = await globalThis.NetSurfProfileApi.read(piggo.origin, piggo.profileApi, controller.signal, globalThis, {dataOnly});
        const status = dataOnly && snapshot.profile && ["profile_only", "ready", "already_done", "unknown"].includes(snapshot.status) ? "refreshed" : snapshot.status;
        return {...piggo.result(status, location.href), ...snapshot, status};
      }
      if (globalThis.NetSurfRules?.get(location.origin)?.renderedHome || globalThis.NetSurfRules?.get(location.origin)?.renderedCalendar && document.querySelector('#app, .user-strip')) {
        // The SPA's HTML response is only a shell, even when its document status is 404.
        const rule = globalThis.NetSurfRules?.get(location.origin);
        const onAttendancePage = rule?.renderedAttendancePath && rule.renderedAttendancePath === location.pathname && !location.search && !location.hash;
        let inspection, canReadAttendancePage;
        let revealAfter = 0;
        while (true) {
          if (globalThis.NetSurfRules?.get(location.origin)?.renderedHome && Date.now() >= revealAfter && !document.querySelector('.usermenu__drop')) {
            const trigger = document.querySelector('button.usermenu__trigger[aria-expanded="false"]');
            if (trigger && piggo.visible(trigger)) { trigger.click(); revealAfter = Date.now() + 1000; }
          }
          inspection = piggo.inspect(document, location.href);
          canReadAttendancePage = !dataOnly && onAttendancePage && Boolean(document.querySelector("main") && document.querySelector("button.usermenu__trigger"));
          if (canReadAttendancePage || Object.values(piggo.profile(document)).some(Boolean) && (dataOnly || inspection.status !== "unknown") || ["blocked", "debugging", "login_required", "manual_required"].includes(inspection.status)) break;
          await wait(200, controller.signal);
        }
        const profile = piggo.profile(document);
        const diagnostic = diagnose(document, {url: location.href, status: 200}, inspection.status);
        if (dataOnly && !skipDetails && rule?.ownAccountPattern) {
          // Let the official lazy menu finish mounting its own profile link.
          await wait(0, controller.signal);
          let accountUrl = piggo.accountLink(document);
          const linkBudget = Math.min(8000, Math.max(0, (timeoutMs - (Date.now() - startedAt) - 500) / 2));
          const linkDeadline = Date.now() + linkBudget;
          while (!accountUrl && !document.querySelector('.usermenu__drop') && Date.now() < linkDeadline) {
            const trigger = document.querySelector('button.usermenu__trigger');
            if (trigger?.getAttribute('aria-expanded') === 'false' && piggo.visible(trigger)) trigger.click();
            await wait(100, controller.signal);
            accountUrl = piggo.accountLink(document);
          }
          if (accountUrl && rule.ownAccountPattern.test(new URL(accountUrl).pathname)) {
            const detailController = new AbortController();
            const abort = () => detailController.abort();
            controller.signal.addEventListener("abort", abort, {once: true});
            if (controller.signal.aborted) abort();
            const detailTimeout = setTimeout(abort, Math.min(3000, Math.max(1, timeoutMs - (Date.now() - startedAt) - 500)));
            const detail = {label: "账号资料", path: new URL(accountUrl).pathname};
            diagnostic.auxiliary = [detail];
            try {
              const response = await fetch(accountUrl, {credentials: "same-origin", cache: "no-store", redirect: "error", signal: detailController.signal});
              detail.httpStatus = response.status;
              if (response.ok && response.url === accountUrl) {
                const accountDocument = new DOMParser().parseFromString(await response.text(), "text/html");
                accountDocument.querySelectorAll("script, style").forEach(element => element.remove());
                const titleStatus = piggo.classify({url: accountUrl, text: accountDocument.title});
                detail.status = titleStatus === "unknown" ? piggo.inspect(accountDocument, accountUrl).status : titleStatus;
                if (!["blocked", "debugging", "login_required", "manual_required"].includes(detail.status)) {
                  const fields = piggo.profile(accountDocument, true);
                  for (const [field, value] of Object.entries(fields)) if (value) profile[field] = value;
                }
              }
            } catch (error) {
              detail.error = error.name === "AbortError" ? "读取超时，保留首页字段" : "请求失败，保留首页字段";
            } finally {
              clearTimeout(detailTimeout);
              controller.signal.removeEventListener("abort", abort);
            }
          }
        }
        if (!dataOnly && rule?.renderedHome && ["ready", "already_done", "pending", "error", "unknown"].includes(inspection.status) && (canReadAttendancePage || Object.values(profile).some(Boolean))) {
          // The official frontend can retain an old calendar and even show a
          // failure after the server has recorded today's attendance. Check its
          // read-only status before any submission and during confirmation.
          const statusUrl = new URL("/api/v1/attendance", location.origin).href;
          const day = new Date().toDateString();
          const statusController = new AbortController();
          const abort = () => statusController.abort();
          controller.signal.addEventListener("abort", abort, {once: true});
          if (controller.signal.aborted) abort();
          const statusTimeout = setTimeout(abort, 4000);
          try {
            const response = await fetch(statusUrl, {credentials: "same-origin", cache: "no-store", redirect: "error", signal: statusController.signal});
            const body = response.ok && response.url === statusUrl && /application\/json/i.test(response.headers.get("content-type") || "") ? await response.json() : null;
            if (day !== new Date().toDateString() || body?.code !== 0 || typeof body.data?.checked_today !== "boolean") throw new Error("Invalid attendance status");
            if (body.data.checked_today) inspection = {status: "already_done", message: "官网当日签到状态已确认完成"};
            else if (inspection.status === "already_done") inspection = {status: "unknown", message: "官网当日签到状态与日历不一致，已停止提交"};
            else if (inspection.status === "unknown") inspection = {status: "unknown", message: "官网确认今日未签到，当前页面未识别到签到控件"};
          } catch {
            inspection = {status: "unknown", message: "未能核验官网当日签到状态，已停止提交；账号资料仍可刷新"};
          } finally {
            clearTimeout(statusTimeout);
            controller.signal.removeEventListener("abort", abort);
          }
        }
        const refreshed = dataOnly && Object.values(profile).some(Boolean) && !["blocked", "debugging", "login_required"].includes(inspection.status);
        const status = refreshed ? "refreshed" : inspection.status;
        return {...piggo.result(status, location.href), ...(!refreshed && inspection.message ? {message: inspection.message} : {}), profile, diagnostic: {...diagnostic, status}};
      }
      const navigationStatus = Number(globalThis.performance?.getEntriesByType?.("navigation")?.[0]?.responseStatus);
      const currentUrl = new URL(location.href);
      const onHomepage = currentUrl.pathname === new URL(site?.homePath || "/index.php", piggo.origin).pathname || !currentUrl.search && !currentUrl.hash && piggo.homePaths.includes(currentUrl.pathname);
      const loadedRecently = preflight && piggo.reuseRecentPage && onHomepage && Date.now() - Number(globalThis.performance?.timeOrigin || 0) <= 5 * 60 * 1000;
      const navigationSucceeded = !Number.isFinite(navigationStatus) || navigationStatus === 0 || navigationStatus >= 200 && navigationStatus < 400;
      const reuseLoadedPage = !globalThis.NetSurfRules?.get(location.origin)?.modalAttendance && (reuseCurrentPage || loadedRecently) && piggo.isPiggo(location.href) && navigationSucceeded && Object.values(piggo.profile(document)).some(Boolean);
      const response = reuseLoadedPage
        ? {url: location.href, status: 200, ok: true}
        : await readPage(`${piggo.origin}${site?.homePath || "/index.php"}`, controller.signal);
      if (!piggo.isPiggo(response.url)) return piggo.result("error", location.href);
      const snapshot = reuseLoadedPage
        ? document.cloneNode(true)
        : new DOMParser().parseFromString(await response.text(), "text/html");
      snapshot.querySelectorAll("script, style").forEach(element => element.remove());
      const inspection = piggo.inspect(snapshot, response.url);
      const {status} = inspection;
      diagnostic = diagnose(snapshot, response, status);
      if (!["unknown", "ready", "already_done", "success", "profile_only"].includes(status) && !(dataOnly && ["manual_required", "ambiguous"].includes(status))) return {...piggo.result(status, response.url), ...(inspection.message ? {message: inspection.message} : {}), diagnostic};
      if (response.status === 468 || response.status === 403) return {...piggo.result("blocked", response.url), diagnostic};
      if (response.status === 401) return {...piggo.result("login_required", response.url), diagnostic};
      if (!response.ok) return {...piggo.result("error", response.url), diagnostic, message: `首页返回 HTTP ${response.status}`};
      async function optionalPage(url, label) {
        const optionalController = new AbortController();
        const abort = () => optionalController.abort();
        controller.signal.addEventListener("abort", abort, {once: true});
        if (controller.signal.aborted) abort();
        const detail = {label, path: new URL(url).pathname};
        diagnostic.auxiliary ||= [];
        diagnostic.auxiliary.push(detail);
        try {
          const pageResponse = await readPage(url, optionalController.signal);
          detail.httpStatus = pageResponse.status;
          const pageHtml = await pageResponse.text();
          return {response: pageResponse, html: pageHtml};
        } catch (error) {
          detail.error = error.name === "AbortError" ? "读取超时，保留已有字段" : "请求失败，保留已有字段";
          return null;
        } finally {
          controller.signal.removeEventListener("abort", abort);
        }
      }
      const profile = piggo.profile(snapshot, new URL(response.url).pathname === globalThis.NetSurfRules?.get(location.origin)?.ownAccountPath);
      let classUrl = piggo.classLink(snapshot);
      const accountUrl = piggo.accountLink(snapshot);
      if (!skipDetails && accountUrl && accountUrl !== response.url && Object.values(profile).some(value => !value)) {
        try {
          const accountPage = await optionalPage(accountUrl, "账号资料");
          if (accountPage?.response) Object.assign(diagnostic.auxiliary.at(-1), {sameUrl: accountPage.response.url === accountUrl, finalPath: new URL(accountPage.response.url).pathname});
          if (accountPage?.response.ok && accountPage.response.url === accountUrl) {
            const accountDocument = new DOMParser().parseFromString(accountPage.html, "text/html");
            const accountStatus = piggo.inspect(accountDocument, accountUrl).status;
            diagnostic.auxiliary.at(-1).status = accountStatus;
            if (!["blocked", "debugging", "login_required", "manual_required"].includes(accountStatus)) {
              const accountProfile = piggo.profile(accountDocument, true);
              for (const [field, value] of Object.entries(accountProfile)) if (value && (!piggo.detailFillOnly || !profile[field])) profile[field] = value;
              diagnostic.auxiliary.at(-1).profileHints = piggo.profileHints?.(accountDocument) || [];
              classUrl = piggo.classLink(accountDocument, true) || classUrl;
            }
          }
        } catch {}
      }
      if (!skipDetails && !profile.level && classUrl) {
        try {
          const target = new URL(classUrl);
          target.hash = "";
          const classPage = await optionalPage(target.href, "等级详情");
          if (classPage?.response.ok && classPage.response.url === target.href) {
            const classDocument = new DOMParser().parseFromString(classPage.html, "text/html");
            const classStatus = piggo.inspect(classDocument, target.href).status;
            if (!["blocked", "debugging", "login_required", "manual_required"].includes(classStatus)) profile.level = piggo.classLevel(classDocument, classUrl);
          }
        } catch {}
      }
      if (dataOnly) {
        const refreshed = Object.values(profile).some(Boolean);
        return {...piggo.result(refreshed ? "refreshed" : "unknown", response.url), profile, diagnostic, ...(!refreshed ? {message: "页面可访问，但未读取到当前账号数据"} : {})};
      }
      if (site?.id === "hdsky.me") {
        phase = "HDSky 签到状态";
        requestPath = "/showup.php";
        diagnostic.auxiliary ||= [];
        const check = {label: phase, path: requestPath};
        diagnostic.auxiliary.push(check);
        const signed = await globalThis.NetSurfHdsky.readStatus(response.url, async (url, options) => {
          const result = await fetch(url, options);
          check.httpStatus = result.status;
          return result;
        }, controller.signal);
        check.checkedIn = signed;
        if (signed) return {...piggo.result("already_done", response.url), message: "HDSky 状态接口已确认当前账号今日签到完成", profile, diagnostic: {...diagnostic, status: "already_done"}};
        const liveStatus = globalThis.NetSurfHdsky.inspect(document, location.href, piggo.visible)?.status;
        if ([status, liveStatus].some(value => ["already_done", "success"].includes(value))) return {...piggo.result("unknown", response.url), message: "HDSky 状态接口尚未确认今日签到完成，已停止提交", profile, diagnostic: {...diagnostic, status: "unknown"}};
      }
      if (site?.id === "open.cd" && accountUrl && !["already_done", "success"].includes(status)) {
        phase = "OpenCD 签到日志";
        requestPath = "/plugin_sign-in.php";
        const day = globalThis.NetSurfSites.day();
        diagnostic.auxiliary ||= [];
        const check = {label: phase, path: requestPath};
        diagnostic.auxiliary.push(check);
        const signed = await globalThis.NetSurfOpenCd.readStatus(response.url, accountUrl, async () => {
          const result = await chrome.runtime.sendMessage({type: "opencd-read-log", timeoutMs: Math.max(1, timeoutMs - (Date.now() - startedAt))});
          if (!result || result.accepted === false) throw new Error("native_opencd_log_denied");
          check.httpStatus = result.status;
          return {ok: result.ok, url: result.url, json: async () => result.data};
        }, controller.signal);
        check.checkedIn = signed;
        if (globalThis.NetSurfSites.day() !== day) throw new Error("opencd_day_changed");
        if (signed) return {...piggo.result("already_done", response.url), message: "OpenCD 签到日志已确认当前账号今日完成", profile, diagnostic: {...diagnostic, status: "already_done"}};
      }
      const protectAttendance = globalThis.NetSurfRules?.get(location.origin)?.protectAttendanceForm && skipDetails && (await chrome.storage.local.get(`operation:${site.id}`))[`operation:${site.id}`]?.awaitingConfirmation === true;
      if (piggo.statusPath && !protectAttendance) {
        phase = "签到状态";
        requestPath = piggo.statusPath;
        const statusUrl = `${piggo.origin}${piggo.statusPath}`;
        const statusResponse = await readPage(statusUrl, controller.signal);
        if (!piggo.isPiggo(statusResponse.url)) return {...piggo.result("error", location.href), profile};
        const statusDocument = new DOMParser().parseFromString(await statusResponse.text(), "text/html");
        statusDocument.querySelectorAll("script, style").forEach(element => element.remove());
        let attendanceStatus = piggo.inspect(statusDocument, statusResponse.url).status;
        if (statusResponse.status === 468 || statusResponse.status === 403) attendanceStatus = "blocked";
        else if (statusResponse.status === 401) attendanceStatus = "login_required";
        else if (!statusResponse.ok || statusResponse.url !== statusUrl && !["blocked", "debugging", "login_required"].includes(attendanceStatus)) attendanceStatus = "error";
        return {...piggo.result(attendanceStatus, statusResponse.url), profile, diagnostic: diagnose(statusDocument, statusResponse, attendanceStatus)};
      }
      return {...piggo.result(status, response.url), profile, diagnostic};
    } catch (error) {
      const failures = {
        opencd_log_csrf_rejected: "OpenCD 签到日志请求被原站来源校验拒绝",
        invalid_opencd_log_response: "OpenCD 签到日志接口返回异常状态或重定向",
        invalid_opencd_log_json: "OpenCD 签到日志接口未返回有效 JSON",
        invalid_opencd_log_result: "OpenCD 签到日志接口数据结构异常"
      };
      return {...piggo.result("error", location.href), message: error.name === "AbortError" ? `${phase}请求超时` : failures[error.message] || `${phase}请求失败，请检查站点网络或访问权限`, diagnostic: {...diagnostic, phase, path: requestPath.split(/[?#]/)[0], elapsedMs: Date.now() - startedAt, error: error.name === "AbortError" ? "timeout" : failures[error.message] ? error.message : "request_failed"}};
    } finally {
      clearTimeout(timeout);
    }
  }

  async function publish() {
    const inspection = piggo.inspect(document, location.href);
    // HXPT's rendered calendar is an entry hint. Only a fresh official status
    // response may confirm it, including when the old DOM remains after an error.
    const status = globalThis.NetSurfRules?.get(location.origin)?.renderedHome && ["success", "already_done"].includes(inspection.status) ? "pending" : inspection.status;
    const key = `${location.pathname}:${status}:${inspection.challengePending === true}`;
    if (key === latestKey) return;
    latestKey = key;
    await chrome.runtime.sendMessage({type: "observed", result: {...piggo.result(status, location.href), ...(inspection.challengePending ? {challengePending: true} : {}), ...(inspection.message ? {message: inspection.message} : {})}});
  }

  async function signin(timeoutMs, continuation = false, operationId) {
    const rule = globalThis.NetSurfRules?.get(location.origin);
    const continuationPath = rule?.renderedAttendancePath || site?.signinPath;
    if (continuation && (!piggo.continueAttendanceForm || location.pathname !== continuationPath)) return piggo.result("unknown", location.href);
    if (submitted) return piggo.result("pending", location.href);
    submitted = true;
    const fresh = continuation && !rule?.renderedAttendancePath ? piggo.result(piggo.inspect(document, location.href).status, location.href) : await freshSnapshot(timeoutMs, false, false, true, true);
    if (fresh.status !== "ready") {
      submitted = false;
      return fresh;
    }
    if (await refreshOnly()) {
      submitted = false;
      return fresh;
    }
    const imageAdapter = {hdsky: globalThis.NetSurfHdsky, opencd: globalThis.NetSurfOpenCd, ptsbao: globalThis.NetSurfPtsbao}[globalThis.NetSurfRules?.get(location.origin)?.imageCaptcha];
    if (imageAdapter) {
      const {attempted, ...result} = await imageAdapter.signin(document, location.href, piggo.visible, operationId, timeoutMs, message => chrome.runtime.sendMessage(message));
      submitted = attempted;
      return {...piggo.result(result.status, location.href), ...result};
    }
    const sliderAdapter = {freefarm: globalThis.NetSurfFreeFarm, pt52: globalThis.NetSurfPt52}[globalThis.NetSurfRules?.get(location.origin)?.sliderCaptcha];
    if (sliderAdapter && new URL(location.href).pathname === site.signinPath) {
      const {attempted, ...result} = await sliderAdapter.signin(document, location.href, piggo.visible, operationId, timeoutMs, message => chrome.runtime.sendMessage(message));
      submitted = attempted;
      return {...piggo.result(result.status, location.href), ...result};
    }
    if (["rousi", "sunny"].includes(piggo.profileApi)) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs || 7000);
      await chrome.runtime.sendMessage({type: "observed", result: piggo.result("pending", location.href)});
      try {
        const result = await globalThis.NetSurfProfileApi.signIn(piggo.origin, piggo.profileApi, controller.signal, globalThis, async () => !await refreshOnly());
        return {...piggo.result(result.status, location.href), ...result};
      } finally { clearTimeout(timeout); }
    }
    let control = piggo.action(document, location.href, true);
    if (!control && piggo.revealAttendanceSelector) {
      const reveal = document.querySelector(piggo.revealAttendanceSelector);
      if (reveal && piggo.visible(reveal)) {
        reveal.click();
        control = piggo.action(document, location.href, true);
      }
    }
    if (!control) {
      const links = Array.from(document.querySelectorAll('a[href]'))
        .filter(piggo.visible)
        .filter(element => piggo.safeAttendanceLink(element.getAttribute("href"), location.href));
      control = links.length === 1 ? links[0] : links.length > 1 ? "ambiguous" : null;
    }
    if (!control || control === "ambiguous" || continuation && control.tagName === "A") {
      submitted = false;
      return piggo.result(control === "ambiguous" ? "ambiguous" : "unknown", location.href);
    }
    const pending = piggo.result("pending", location.href);
    await chrome.runtime.sendMessage({type: "observed", result: pending});
    if (await refreshOnly()) {
      submitted = false;
      await chrome.runtime.sendMessage({type: "observed", result: fresh});
      return fresh;
    }
    if (piggo.nativeAttendanceNavigation && control.tagName === "A") {
      const target = new URL(control.getAttribute("href"), location.href);
      const entryAlias = globalThis.NetSurfRules?.get(location.origin)?.attendanceEntryAliases?.includes(target.pathname);
      const permit = await chrome.runtime.sendMessage({type: "navigate-attendance", operationId, url: entryAlias ? new URL(site.signinPath, location.origin).href : target.href});
      return permit?.accepted ? pending : {...piggo.result("error", location.href), message: "签到导航许可已失效，未再次跳转"};
    }
    if (piggo.continueAttendanceForm || globalThis.NetSurfRules?.get(location.origin)?.modalAttendance) {
      const permit = await chrome.runtime.sendMessage({type: "submission-stage", operationId, stage: control.tagName === "A" ? "entry" : "submitted"});
      if (!permit?.accepted) {
        submitted = false;
        return {...piggo.result("error", location.href), message: "签到提交许可已失效，未再次点击"};
      }
      if ((globalThis.NetSurfRules?.get(location.origin)?.modalAttendance || globalThis.NetSurfRules?.get(location.origin)?.renderedCalendar || globalThis.NetSurfRules?.get(location.origin)?.renderedHome) && (await refreshOnly() || piggo.action(document, location.href, true) !== control || continuation && location.pathname !== continuationPath)) {
        submitted = false;
        return {...piggo.result("error", location.href), message: "签到控件或设置已变化，未再次点击"};
      }
    }
    control.click();
    return pending;
  }

  function fillLoginInput(input, value) {
    input.value = value;
    input.dispatchEvent(new Event("input", {bubbles: true}));
    input.dispatchEvent(new Event("change", {bubbles: true}));
  }

  async function browserLogin(attemptId, timeoutMs, useSavedCredential) {
    if (!site || !globalThis.NetSurfRules?.get(location.origin)?.browserLogin) return {status: "login_required"};
    if (loginSubmitted) return {status: "login_required", message: "已尝试登录一次，请在网页确认结果"};
    const deadline = Date.now() + Math.max(0, Math.min(Number(timeoutMs) || 0, 8000));
    while (Date.now() < deadline) {
      const inspection = piggo.inspect(document, location.href);
      if (["blocked", "debugging"].includes(inspection.status)) return piggo.result(inspection.status, location.href);
      if (inspection.status !== "login_required") return {status: "login_required", message: "登录页面已变化，请重新检查账号状态"};
      const login = piggo.browserLoginForm(document, location.href);
      if (login?.manual) return {status: "manual_required", message: "PigGo 登录需要验证码或额外验证，请在网页中处理"};
      const exactPage = location.href === `${location.origin}${location.pathname}`;
      if (login && (useSavedCredential ? exactPage : login.filled && login.valid)) {
        const loginURL = location.href;
        const permit = await chrome.runtime.sendMessage({type: "browser-login-permit", attemptId});
        if (!permit?.accepted) {
          const reasons = {
            page: "PigGo 登录页面已变化，请打开原站后刷新",
            deadline: "PigGo 页面加载后解锁时间已用完，请增加站点超时时间后刷新",
            settings: "PigGo 站点配置或访问权限已变化，请检查站点设置",
            credential: "PigGo 已保存的密码已更新或无法读取，请重新保存密码后刷新"
          };
          return {status: "login_required", message: reasons[permit?.reason] || "登录许可已失效，请重新检查"};
        }
        const key = globalThis.NetSurfSites.key("browserLoginAttempt", site.id);
        const settings = await chrome.storage.local.get(["sites", "autoEnabled", key]);
        const attempt = settings[key];
        if (attempt?.attemptId !== attemptId || attempt.phase !== "submitted" || settings.sites?.[site.id]?.enabled === false || attempt.automatic && !settings.autoEnabled) return {status: "login_required", message: "登录设置已变化，请重新检查"};
        const sameForm = current => location.href === loginURL && current && !current.manual &&
          current.form === login.form && current.control === login.control && current.password === login.password && current.username === login.username;
        const current = piggo.browserLoginForm(document, location.href);
        if (Date.now() >= deadline || piggo.inspect(document, location.href).status !== "login_required" || !sameForm(current)) return {status: "login_required", message: "登录表单已变化，请在网页中处理"};
        const credential = permit.credential;
        if (useSavedCredential && (!credential?.password || !current.locked && !credential.username)) return {status: "login_required", message: "已保存的登录信息不可用，请在站点设置检查"};
        if (credential && current.locked && credential.username && current.username.value.trim().toLowerCase() !== credential.username.toLowerCase()) {
          return {status: "login_required", message: "PigGo 锁定页账号与已保存的用户名不同，请在原站解锁"};
        }
        loginSubmitted = true;
        if (current.locked) {
          // StepUp uses a Vue submit handler and defaults to GET in its markup.
          // Let the official handler run, but never allow a native GET fallback.
          current.form.addEventListener('submit', event => event.preventDefault(), {capture: true});
        }
        if (credential) {
          if (!current.locked) fillLoginInput(current.username, credential.username);
          if (!sameForm(piggo.browserLoginForm(document, location.href))) return {status: "login_required", message: "登录表单已变化，请在网页中处理"};
          fillLoginInput(current.password, credential.password);
        } else if (current.locked) {
          current.password.dispatchEvent(new Event('input', {bubbles: true}));
          current.password.dispatchEvent(new Event('change', {bubbles: true}));
        }
        const ready = piggo.browserLoginForm(document, location.href);
        if (Date.now() >= deadline || !sameForm(ready) || !ready.filled || !ready.valid) {
          if (credential && current.password.value === credential.password) current.password.value = "";
          return {status: "login_required", message: "表单无法提交，请在网页中处理"};
        }
        current.control.click();
        return {status: "login_submitted"};
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(200, Math.max(1, deadline - Date.now()))));
    }
    if (useSavedCredential) return {status: "login_required", message: "未找到可安全提交的 PigGo 登录表单，请在原站处理"};
    if (location.pathname === "/locked") {
      return {...piggo.result("login_required", location.href), message: "PigGo 页面已锁定，Chrome 未提供可提交的自动填充，请在原站解锁后刷新"};
    }
    return {status: "login_required", message: "未取得可用的 Chrome 自动填充登录表单，请打开 PigGo 完成登录"};
  }

  function messageListener(message, sender, respond) {
    if (sender.id !== chrome.runtime.id) return;
    if (message.type === "netsurf-inspect") {
      if (message.fresh) {
        refreshOnly().then(readOnly => freshSnapshot(message.timeoutMs, message.dataOnly === true || readOnly, message.reuseCurrentPage === true, message.skipDetails === true && !readOnly, message.preflight === true && !readOnly)).then(result => respond({...result, contentVersion: version, contentRevision})).catch(() => respond(piggo.result("error", location.href)));
        return true;
      }
      const inspection = piggo.inspect(document, location.href);
      const status = globalThis.NetSurfRules?.get(location.origin)?.renderedHome && ["success", "already_done"].includes(inspection.status) ? "pending" : inspection.status;
      respond({...piggo.result(status, location.href), ...(inspection.pageUnavailable ? {pageUnavailable: true} : {}), ...(inspection.challengePending ? {challengePending: true} : {}), ...(inspection.message ? {message: inspection.message} : {}), ...(status === "login_required" && piggo.browserLoginPath?.(document, location.href) ? {browserLoginPath: piggo.browserLoginPath(document, location.href)} : {}), contentVersion: version, contentRevision, pageReady: document.readyState !== "loading", hasProfile: Object.values(piggo.profile(document)).some(Boolean), ...(globalThis.NetSurfRules?.get(location.origin)?.renderedHome ? {canReadRenderedHome: Boolean(document.querySelector('button.usermenu__trigger'))} : {})});
    } else if (message.type === "netsurf-browser-login") {
      if (!loginTask) loginTask = browserLogin(message.attemptId, message.timeoutMs, message.useSavedCredential === true).finally(() => { loginTask = null; });
      loginTask.then(respond).catch(() => respond({status: "login_required", message: "登录操作未确认，请在网页中处理"}));
      return true;
    } else if (message.type === "netsurf-signin") {
      signin(message.timeoutMs, message.continuation === true, message.operationId).then(respond).catch(() => respond(piggo.result("error", location.href)));
      return true;
    }
  }
  chrome.runtime.onMessage.addListener(messageListener);

  publish().catch(() => {});
  const observer = new MutationObserver(() => {
    clearTimeout(updateTimer);
    updateTimer = setTimeout(() => publish().catch(() => {}), 300);
  });
  observer.observe(document.documentElement, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["style", "class", "hidden", "disabled"]});
  globalThis.NetSurfContentStop = () => {
    chrome.runtime.onMessage.removeListener(messageListener);
    observer.disconnect();
    clearTimeout(updateTimer);
  };
  if (!suppressAuto) {
    (async () => {
      const {taskTab} = await chrome.storage.session?.get("taskTab") || {};
      if (taskTab?.purpose !== "refresh" || taskTab.siteId !== site?.id) await chrome.runtime.sendMessage({type: "auto"});
    })().catch(() => {});
  }
})();
