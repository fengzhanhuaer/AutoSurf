# NetSurf

使用当前 Chrome 登录状态的浏览器插件，提供 PT 站点签到、账号数据刷新、NodeSeek / InvitesFun 每日任务，以及设置与 Cookie 备份还原。

仓库仅保留插件源码、测试、打包工具和 GitHub 发布流程。插件运行不需要 Python、后台服务、数据库或独立浏览器。

## 安装

1. 从 [GitHub Releases](https://github.com/fengzhanhuaer/AutoSurf/releases) 下载 `netsurf-版本号.zip`。
2. 解压到固定目录，找到包含 `manifest.json` 的 `netsurf` 文件夹。
3. 在 Chrome 打开 `chrome://extensions/`，开启开发者模式，选择“加载已解压的扩展程序”，选中该文件夹。
4. 点击工具栏中的 NetSurf，启用需要的站点并授权。网站账号使用当前浏览器的登录状态。

需要 Chrome 130 或更新版本。验证码、登录和站点维护等异常会显示具体原因；签到与刷新状态、统计和重试预算分别保存。

## 更新

下载新版 ZIP，将 `netsurf` 文件夹内的文件覆盖到原扩展目录，然后在 `chrome://extensions/` 点击 NetSurf 的“重新加载”。保持原目录和已安装扩展，保留 Chrome 中已有的设置和记录。更新前可在插件设置中备份。

当前通过 GitHub 分发解压版；浏览器不会自动从 GitHub 安装更新。完整功能与站点说明见 [插件文档](extensions/netsurf/README.md)。

## 开发和测试

插件源码位于 `extensions/netsurf/`，无需前端构建。保留此目录结构，已有本地加载路径可继续使用。

测试环境：Python 3.13、Node.js 22。

```powershell
python -m pip install -r requirements-dev.txt
python -m playwright install chromium
node --test extensions/netsurf/tests/*.test.cjs
python -m pytest -q
```

浏览器回归使用独立测试配置及模拟站点，不需要真实账号。验证码模型及其许可证位于 `extensions/netsurf/vendor/ocr/`，插件本地推理所需文件必须保留。

## 打包和发布

```powershell
python scripts/package-netsurf.py --output dist
```

输出运行文件白名单组成的 `dist/netsurf-版本号.zip` 和 `SHA256SUMS.txt`。发布包不包含测试、开发脚本、诊断页面、Cookie、本机配置或旧服务代码。

修改插件后同步 `manifest.json` 的版本、内容脚本修订号及文档，测试通过后提交。推送与 manifest 版本相同的标签会触发 GitHub Actions 测试、打包及 Release 发布，例如：

```powershell
git tag netsurf-v0.4.111
git push origin netsurf-v0.4.111
```

标签版本与插件版本不一致会停止发布。推送 main 和拉取请求也运行完整插件测试并生成打包产物。
