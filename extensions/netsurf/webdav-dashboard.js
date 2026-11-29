(function () {
  const element = id => document.getElementById(`webdav-${id}`);
  const fields = ["url", "username", "password", "auto", "time", "max-files"];
  const settings = globalThis.NetSurfWebdav;
  let busy = false;
  let dirty = false;
  let configured = false;
  const timestamp = time => new Date(time).toLocaleString("zh-CN", {hour12: false});

  function controls() {
    for (const field of fields) element(field).disabled = busy;
    element("save").disabled = busy;
    element("run").disabled = busy || dirty || !configured;
    element("http-note").hidden = !/^http:\/\//i.test(element("url").value.trim());
  }

  function renderStatus({nextAt, lastResult}) {
    element("plan").textContent = nextAt ? `下次备份 ${timestamp(nextAt)}` : configured ? "自动备份已关闭" : "未配置";
    const count = Number.isInteger(lastResult?.count) ? ` · 目录内 ${lastResult.count} 份备份` : "";
    const detail = lastResult?.filename ? ` · ${lastResult.filename}${count}` : "";
    element("last").textContent = lastResult ? `${timestamp(lastResult.time)} · ${lastResult.message}${detail}` : "尚无 WebDAV 备份记录";
  }

  function apply(result) {
    const {config} = result;
    configured = Boolean(config.url);
    if (!dirty) {
      element("url").value = config.url;
      element("username").value = config.username;
      element("password").value = "";
      element("password").placeholder = config.hasPassword ? "留空保留当前服务器和账号的密码" : "输入 WebDAV 密码或应用密码";
      element("password-status").textContent = config.hasPassword ? "已保存密码" : "未保存密码";
      element("auto").checked = config.auto;
      element("time").value = config.startTime;
      element("max-files").value = config.maxFiles;
    }
    renderStatus(result);
  }

  async function perform(action) {
    if (busy) return;
    busy = true;
    controls();
    element("feedback").textContent = action === "run" ? "正在上传…" : "";
    try {
      const request = {type: "webdav-backup", action};
      if (action === "save") {
        const url = settings.directory(element("url").value).href;
        const auto = element("auto").checked;
        if (auto && !await chrome.permissions.request(settings.permissions())) throw new Error("未授予完整备份所需的访问权限");
        request.config = {
          url, username: element("username").value, password: element("password").value,
          auto, startTime: element("time").value, maxFiles: element("max-files").valueAsNumber
        };
      }
      if (action === "run" && !await chrome.permissions.request(settings.permissions())) {
        throw new Error("未授予完整备份所需的访问权限");
      }
      const response = await chrome.runtime.sendMessage(request);
      if (!response?.config) throw new Error(response?.error || "无法读取 WebDAV 设置");
      if (action === "save") dirty = false;
      apply(response);
      if (action === "save") element("feedback").textContent = "设置已保存";
      if (action === "run") element("feedback").textContent = response.lastResult.message;
      if (action === "status" && response.config.needsAuthorization) element("feedback").textContent = "请保存一次设置，授权完整备份";
    } catch (error) {
      element("feedback").textContent = error.message;
    } finally {
      busy = false;
      controls();
    }
  }

  element("form").addEventListener("input", () => {
    dirty = true;
    controls();
  });
  element("form").addEventListener("submit", event => {
    event.preventDefault();
    void perform("save");
  });
  element("run").addEventListener("click", () => void perform("run"));

  function load() {
    if (window.location.hash === "#automation") void perform("status");
  }
  window.addEventListener("hashchange", load);
  chrome.storage.onChanged.addListener((changes, area) => {
    const record = changes[settings.stateKey]?.newValue;
    if (area === "local" && configured && record) renderStatus(record);
  });
  load();
})();
