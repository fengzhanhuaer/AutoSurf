from pathlib import Path
import json
import shutil
import asyncio
import re

import pytest
from nexus_fixture import configure_nexus_fixture
from playwright.async_api import async_playwright, expect


@pytest.mark.asyncio
async def test_dashboard_daily_signin_and_refresh_summary(tmp_path):
    source = Path(__file__).resolve().parents[1]
    errors = []
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(channel="chromium", headless=True)
        try:
            page = await browser.new_page(viewport={"width": 1440, "height": 900})
            page.on("pageerror", lambda error: errors.append(str(error)))

            async def serve_dashboard(route):
                filename = route.request.url.rsplit("/", 1)[-1]
                if filename not in {"dashboard.html", "dashboard.css", "catalog.js", "site-rules.js", "sites.js", "dashboard.js"}:
                    await route.abort()
                    return
                await route.fulfill(path=str(source / filename))

            await page.route("http://netsurf.test/**", serve_dashboard)
            await page.add_init_script("""
                window.chrome = {
                    runtime: {getManifest: () => ({version: 'test'}), sendMessage: async () => ({results: {}})},
                    storage: {
                        onChanged: {addListener: callback => { window.storageChanged = callback; }},
                        local: {get: async () => {
                            const sites = window.NetSurfSites;
                            const refreshIds = ['52pt.site','audiences.me','et8.org','haidan.cc','hdsky.me','jpopsuki.eu','kp.m-team.cc','monikadesign.uk','nanyangpt.com','open.cd','pt.0ff.cc','pt.eastgame.org','pt.keepfrds.com','ptchdbits.co','springsunday.net','tjupt.org','u2.dmhy.org','zhuque.in'];
                            const signInIds = sites.catalog.filter(site => !refreshIds.includes(site.id)).slice(0, 41).map(site => site.id);
                            const active = [...refreshIds, ...signInIds];
                            const initial = {sites: Object.fromEntries(sites.catalog.map(site => [site.id, {enabled: active.includes(site.id), refreshOnly: refreshIds.includes(site.id)}]))};
                            signInIds.forEach((siteId, index) => { initial[sites.key('lastResult', siteId)] = {status: index < 35 ? 'already_done' : 'error', verified: true, confirmedDay: sites.day()}; });
                            refreshIds.forEach(siteId => { initial[sites.key('lastResult', siteId)] = {status: 'refreshed', verified: true, confirmedDay: sites.day(), profile: {bonus: '123'}}; });
                            return initial;
                        }}
                    }
                };
            """)
            await page.goto("http://netsurf.test/dashboard.html#maintenance")
            await expect(page.locator("#enabled-count")).to_have_text("59")
            await expect(page.locator("#completed-count")).to_have_text("35 / 41")
            await expect(page.locator("#refresh-count")).to_have_text("18 / 59")
            assert await page.locator("#overview-body tr").count() == 59
            assert await page.locator('#overview-body .status-badge', has_text="已完成").count() == 35
            assert await page.locator('#overview-body .status-badge', has_text="已刷新").count() == 18
            for width in [1440, 390]:
                await page.set_viewport_size({"width": width, "height": 900})
                bounds = await page.locator("#view-maintenance .panel-heading").evaluate("""heading => {
                    const bounds = heading.getBoundingClientRect();
                    const summary = heading.lastElementChild.getBoundingClientRect();
                    return {left: summary.left, right: summary.right, panelRight: bounds.right, width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth};
                }""")
                assert bounds["left"] >= 0 and bounds["right"] <= bounds["panelRight"] <= bounds["width"]
                assert not bounds["overflow"]
                await page.screenshot(path=str(tmp_path / f"daily-summary-{width}.png"))
            await page.evaluate("""() => storageChanged({'lastResult:audiences.me': {newValue: {status: 'error', verified: true, confirmedDay: NetSurfSites.day(), profile: {bonus: '123'}}}}, 'local')""")
            await expect(page.locator("#refresh-count")).to_have_text("17 / 59")
            await expect(page.locator("#completed-count")).to_have_text("35 / 41")
            assert errors == []
        finally:
            await browser.close()


@pytest.mark.asyncio
async def test_zhimeng_refresh_then_signin_updates_electricity_and_completion(tmp_path):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    manifest_path = extension / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["https://zmpt.cc/*", "https://www.zmpt.cc/*"]
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    signed = False
    attendance_requests = 0
    errors = []
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def route_page(route):
                nonlocal signed, attendance_requests
                from urllib.parse import urlsplit

                target = urlsplit(route.request.url)
                if target.path == "/attendance.php":
                    attendance_requests += 1
                    signed = True
                    body = "签到成功，本次签到获得 100 电力值"
                else:
                    label = "[签到已得100]" if signed else "[签到得电力]"
                    body = f'''<div id="info_block">
                      用户等级: Elite User 电力值: 987.6 做种积分: 1,646,531.5
                      上传量: 16.332 TB 下载量: 294.79 GB 分享率: 56.731
                      <a href="/userdetails.php?id=42">fixture</a>
                      <a class="faqlink" href="/attendance.php">{label}</a>
                    </div>'''
                await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=f"<html><body>{body}</body></html>")

            await context.route("https://zmpt.cc/**", route_page)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await worker.evaluate("""async () => {
                await chrome.storage.local.set({
                  autoEnabled: false,
                  sites: Object.fromEntries(sites.catalog.map(site => [site.id, {enabled: site.id === 'zmpt.cc'}])),
                  scheduleConfig: {timeout: 8}
                });
                await reschedule();
            }""")
            site_page = await context.new_page()
            await site_page.goto("https://zmpt.cc/index.php")
            dashboard = await context.new_page()
            dashboard.on("pageerror", lambda error: errors.append(str(error)))
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#maintenance")
            await expect(dashboard.locator('[id="row-zmpt.cc"]')).to_be_visible()
            await dashboard.locator('[id="refresh-zmpt.cc"]').click()
            await expect(dashboard.locator('[id="refresh-zmpt.cc"]')).to_be_enabled(timeout=15000)
            await expect(dashboard.locator('[id="site-status-zmpt.cc"]')).to_have_text("待签到")
            await expect(dashboard.locator('[id="profile-level-zmpt.cc"]')).to_have_text("Elite User")
            await expect(dashboard.locator('[id="profile-bonus-zmpt.cc"]')).to_have_text("987.6")
            await expect(dashboard.locator('[id="profile-seedingPoints-zmpt.cc"]')).to_have_text("1,646,531.5")
            assert attendance_requests == 0
            await dashboard.locator('[id="run-zmpt.cc"]').click()
            await expect(dashboard.locator('[id="run-zmpt.cc"]')).to_be_enabled(timeout=15000)
            await expect(dashboard.locator('[id="site-status-zmpt.cc"]')).to_have_text("已完成")
            assert attendance_requests == 1
            assert errors == []
            screenshot = tmp_path / "zhimeng-refresh-signin.png"
            await dashboard.screenshot(path=str(screenshot), full_page=False)
            print(f"QA screenshot: {screenshot}")
        finally:
            await context.close()


@pytest.mark.asyncio
async def test_single_site_signin_opens_and_closes_its_background_page(tmp_path):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    manifest_path = extension / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["https://audiences.me/*", "https://www.audiences.me/*"]
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    attendance_requests = 0
    errors = []
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def route_page(route):
                from urllib.parse import urlsplit

                nonlocal attendance_requests
                target = urlsplit(route.request.url)
                if target.path == "/attendance.php":
                    attendance_requests += 1
                    body = "今日已签到"
                else:
                    body = '<div id="info_block">用户等级: User 爆米花系统: 100 上传量: 2 TiB 下载量: 1 TiB</div><a href="/attendance.php">签到</a>'
                await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=f"<html><body>{body}</body></html>")

            await context.route("https://audiences.me/**", route_page)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await worker.evaluate("""async () => {
                await chrome.storage.local.set({
                  autoEnabled: false,
                  sites: Object.fromEntries(sites.catalog.map(site => [site.id, {enabled: site.id === 'audiences.me'}])),
                  scheduleConfig: {timeout: 8},
                  'lastResult:audiences.me': {siteId:'audiences.me',status:'no_tab',message:'先打开 Audiences 并登录',profile:{level:'User'}}
                });
                await reschedule();
            }""")
            dashboard = await context.new_page()
            dashboard.on("pageerror", lambda error: errors.append(str(error)))
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#maintenance")
            await expect(dashboard.locator('[id="site-status-audiences.me"]')).to_have_text("未打开")
            pages = set(context.pages)
            await dashboard.locator('[id="run-audiences.me"]').click()
            await expect(dashboard.locator('[id="site-status-audiences.me"]')).to_have_text("签到中")
            await expect(dashboard.locator('[id="run-audiences.me"]')).to_be_enabled(timeout=15000)
            await expect(dashboard.locator('[id="site-status-audiences.me"]')).to_have_text("已完成")
            assert attendance_requests == 1
            assert set(context.pages) == pages
            assert errors == []
        finally:
            await context.close()


@pytest.mark.asyncio
async def test_shared_schedule_and_independent_sites_in_chromium(tmp_path):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    manifest_path = extension / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["host_permissions"].extend(["https://audiences.me/*", "https://www.audiences.me/*"])
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    signed = {"piggo.me": False, "audiences.me": False}
    submissions = []
    errors = []
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def route_page(route):
                from urllib.parse import urlsplit

                url = urlsplit(route.request.url)
                host = url.hostname
                if url.path == "/attendance.php":
                    submissions.append(host)
                    signed[host] = True
                    body = "今日已签到"
                else:
                    body = '<a href="/attendance.php">[签到已得130]</a>' if signed[host] else '<a href="/attendance.php">[签到]</a>'
                profile = f'<div id="info_block">魔力值: {200 if host == "audiences.me" else 100} 上传量: 2 TiB 下载量: 1 TiB</div>'
                await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=f'<html><meta charset="utf-8"><body>{profile}{body}</body></html>')

            await context.route("https://piggo.me/**", route_page)
            await context.route("https://audiences.me/**", route_page)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            piggo_page = context.pages[0]
            await piggo_page.goto("https://piggo.me/")
            other_page = await context.new_page()
            await other_page.goto("https://audiences.me/")
            dashboard = await context.new_page()
            dashboard.on("pageerror", lambda error: errors.append(str(error)))
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#sites")
            await expect(dashboard.locator("#save-site")).to_be_enabled()
            await expect(dashboard.locator("#site-list tr")).to_have_count(64)
            await dashboard.locator("#start-time").fill("00:00")
            await dashboard.locator("#retry-interval").fill("90")
            await dashboard.locator("#timeout").fill("15")
            await dashboard.locator("#save-site").click()
            await expect(dashboard.locator("#site-settings-status")).to_have_text("签到设置已保存，所有站点共用")
            await dashboard.locator('[id="enabled-audiences.me"]').check()
            await expect(dashboard.locator("#site-toggle-status")).to_have_text("Audiences 已启用")
            registered = await worker.evaluate("async () => await chrome.scripting.getRegisteredContentScripts({ids: ['netsurf-pt']})")
            assert set(registered[0]["matches"]) == {"https://audiences.me/*", "https://www.audiences.me/*"}
            await dashboard.locator('#secondary-nav a[href="#maintenance"]').click()
            await dashboard.locator("#inspect").click()
            await expect(dashboard.locator("#overview-body tr")).to_have_count(2)
            await expect(dashboard.locator("#inspect")).to_be_enabled(timeout=20000)
            stored_profiles = await worker.evaluate("async () => await chrome.storage.local.get(['lastResult', 'lastResult:audiences.me'])")
            assert stored_profiles["lastResult:audiences.me"]["profile"]["bonus"] == "200", stored_profiles
            await expect(dashboard.locator('[id="profile-bonus-audiences.me"]')).to_have_text("200")
            await expect(dashboard.locator("#profile-bonus")).to_have_text("100")
            await expect(dashboard.locator('[id="site-status-audiences.me"]')).to_have_text("待签到")
            await dashboard.locator('[id="run-audiences.me"]').click()
            await other_page.wait_for_url("https://audiences.me/attendance.php")
            await expect(dashboard.locator('[id="site-status-audiences.me"]')).to_have_text("已完成")
            await expect(dashboard.locator("#site-status")).to_have_text("待签到")
            await dashboard.locator('[id="run-audiences.me"]').click()
            await expect(dashboard.locator("#inspect")).to_be_enabled()
            assert submissions == ["audiences.me"]
            stored = await worker.evaluate("async () => await chrome.storage.local.get(['verifiedDay', 'verifiedDay:audiences.me', 'scheduleConfig'])")
            assert "verifiedDay:audiences.me" in stored
            assert not stored.get("verifiedDay")
            assert stored["scheduleConfig"]["timeout"] == 15
            await dashboard.locator('#secondary-nav a[href="#site-settings"]').click()
            await dashboard.locator('[id="enabled-audiences.me"]').uncheck()
            await expect(dashboard.locator("#site-toggle-status")).to_have_text("Audiences 已停用")
            assert await worker.evaluate("async () => (await chrome.scripting.getRegisteredContentScripts({ids: ['netsurf-pt']})).length") == 0
            await dashboard.locator('#secondary-nav a[href="#maintenance"]').click()
            await expect(dashboard.locator("#overview-body tr")).to_have_count(1)
            assert errors == []
        finally:
            await context.close()


@pytest.mark.asyncio
async def test_switch_clicks_save_during_slow_initial_inspection(tmp_path):
    extension = tmp_path / "extension"
    shutil.copytree(Path(__file__).resolve().parents[1], extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    checking = asyncio.Event()
    release = asyncio.Event()
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def route_page(route):
                if route.request.url.endswith("/index.php"):
                    checking.set()
                    await release.wait()
                await route.fulfill(status=200, content_type="text/html; charset=utf-8", body='<html><meta charset="utf-8"><body>fixture without sign-in controls</body></html>')

            await context.route("https://piggo.me/**", route_page)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await context.pages[0].goto("https://piggo.me/")
            await worker.evaluate("""async () => {
                for (let attempt = 0; attempt < 40; attempt += 1) {
                    if ((await chrome.storage.local.get('lastResult')).lastResult) break;
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                await chrome.storage.local.set({lastResult: {status: 'already_done', verified: true, time: new Date().toISOString()}});
            }""")
            dashboard = await context.new_page()
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#automation")
            await asyncio.wait_for(checking.wait(), timeout=5)
            await dashboard.locator('[data-group="pt"]').click()
            await expect(dashboard.locator("#site-status")).to_have_text("已完成")
            await expect(dashboard.locator("#inspect")).to_be_disabled()
            await dashboard.locator('[data-group="settings"]').click()
            await expect(dashboard.locator("#auto")).to_be_enabled()
            await dashboard.locator("#auto").click(position={"x": 8, "y": 12})
            await expect(dashboard.locator("#settings-status")).to_have_text("已保存：自动签到已开启")
            await expect(dashboard.locator("#auto")).to_be_checked()
            assert await worker.evaluate("async () => (await chrome.storage.local.get('autoEnabled')).autoEnabled") is True
            await dashboard.reload()
            await expect(dashboard.locator("#auto")).to_be_checked()
            await expect(dashboard.locator("#auto-mode")).to_have_text("已开启")
            await dashboard.locator('[data-group="pt"]').click()
            await expect(dashboard.locator("#site-status")).to_have_text("已完成")
            await dashboard.locator('[data-group="settings"]').click()
            await dashboard.locator("#auto").click()
            await expect(dashboard.locator("#settings-status")).to_have_text("已保存：自动签到已关闭")
            await dashboard.locator('[data-group="pt"]').click()
            await dashboard.locator('#secondary-nav a[href="#site-settings"]').click()
            await expect(dashboard.locator("#site-enabled")).to_be_enabled()
            await dashboard.locator("#site-enabled").click()
            await expect(dashboard.locator("#site-toggle-status")).to_have_text("PigGo 已停用")
            await dashboard.locator("#site-enabled").click(position={"x": 8, "y": 12})
            await expect(dashboard.locator("#site-toggle-status")).to_have_text("PigGo 已启用")
            await dashboard.reload()
            await expect(dashboard.locator("#site-enabled")).to_be_checked()
            await dashboard.evaluate("chrome.permissions.request = async () => false")
            await dashboard.locator("#site-search").fill("Audiences")
            await dashboard.locator('[id="enabled-audiences.me"]').click()
            await expect(dashboard.locator("#site-toggle-status")).to_have_text("未授权站点访问，启用已取消")
            await expect(dashboard.locator('[id="enabled-audiences.me"]')).not_to_be_checked()
            feedback = await dashboard.locator("#site-toggle-status").bounding_box()
            row = await dashboard.locator("#site-list tr").bounding_box()
            assert feedback["y"] < row["y"]
        finally:
            release.set()
            await context.close()


@pytest.mark.asyncio
async def test_cookie_backup_restore_with_pregranted_permission(tmp_path):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    manifest_path = extension / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["permissions"].append("cookies")
    manifest["optional_permissions"] = []
    manifest["host_permissions"].extend(manifest["optional_host_permissions"])
    manifest["optional_host_permissions"] = []
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"], accept_downloads=True,
        )
        try:
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await context.add_cookies([
                {"name": "netsurf-fixture", "value": "fixture-only", "url": "https://piggo.me/", "httpOnly": True, "secure": True, "sameSite": "Lax"},
                {"name": "ordinary", "value": "other-site-only", "domain": ".ordinary.test", "path": "/account", "httpOnly": True, "secure": True, "sameSite": "Strict"},
                {"name": "local", "value": "http-only", "url": "http://localhost/", "httpOnly": False, "secure": False, "sameSite": "Lax"},
            ])
            await worker.evaluate("async () => await chrome.cookies.set({url: 'https://cdn.ordinary.test/', name: 'partitioned', value: 'partition-fixture', secure: true, httpOnly: true, sameSite: 'no_restriction', partitionKey: {topLevelSite: 'https://parent.test', hasCrossSiteAncestor: true}})")
            non_web_partitions = {
                "extension-partition": worker.url.rsplit("/", 1)[0],
                "chrome-partition": "chrome://new-tab-page",
                "file-partition": "file://",
            }
            for name, top_level_site in non_web_partitions.items():
                saved = await worker.evaluate("""async ([name, topLevelSite]) => chrome.cookies.set({
                    url: 'https://cdn.ordinary.test/', name, value: 'synthetic', secure: true,
                    partitionKey: {topLevelSite, hasCrossSiteAncestor: true}
                })""", [name, top_level_site])
                assert saved["partitionKey"]["topLevelSite"] == top_level_site
            dashboard = context.pages[0]
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#automation")
            await expect(dashboard.locator("#backup")).to_be_enabled()
            async with dashboard.expect_download() as downloaded:
                await dashboard.locator("#backup").click()
            download = await downloaded.value
            file_path = await download.path()
            document = json.loads(Path(file_path).read_text(encoding="utf-8"))
            assert document["format"] == "netsurf-backup"
            assert len(document["cookies"]) == 7
            by_name = {cookie["name"]: cookie for cookie in document["cookies"]}
            assert by_name["netsurf-fixture"]["httpOnly"] is True
            assert by_name["netsurf-fixture"]["value"] == "fixture-only"
            assert by_name["partitioned"]["partitionKey"]["topLevelSite"] == "https://parent.test"
            for name, top_level_site in non_web_partitions.items():
                assert by_name[name]["partitionKey"]["topLevelSite"] == top_level_site
            assert by_name["ordinary"]["domain"] == ".ordinary.test"
            assert by_name["local"]["secure"] is False
            assert document["cookieScope"] == "all-sites"
            assert len(document["settings"]["sites"]) == 64
            assert "operation" not in document["settings"]
            await context.clear_cookies()
            document["settings"]["sites"]["piggo"]["enabled"] = False
            document["settings"]["scheduleConfig"]["timeout"] = 45
            await dashboard.locator("#restore-file").set_input_files({"name": "fixture-backup.json", "mimeType": "application/json", "buffer": json.dumps(document).encode()})
            await expect(dashboard.locator("#backup-status")).to_contain_text("还原完成：7 条 Cookie 已恢复")
            restored_all = await worker.evaluate("async () => await chrome.cookies.getAll({partitionKey: {}})")
            assert len(restored_all) == 7
            for original in document["cookies"]:
                restored_cookie = next(cookie for cookie in restored_all if cookie["name"] == original["name"])
                for field in ["domain", "path", "value", "secure", "httpOnly", "sameSite", "hostOnly", "session", "partitionKey"]:
                    assert restored_cookie.get(field) == original.get(field)
            restored = await context.cookies("https://piggo.me/")
            assert restored[0]["value"] == "fixture-only"
            assert restored[0]["httpOnly"] is True
            assert restored[0]["sameSite"] == "Lax"
            await dashboard.locator('[data-group="pt"]').click()
            await expect(dashboard.locator("#piggo-row")).to_be_hidden()
            await dashboard.locator('#secondary-nav a[href="#site-settings"]').click()
            await expect(dashboard.locator("#timeout")).to_have_value("45")
            await dashboard.locator('[data-group="settings"]').click()
            invalid = {**document, "version": 99}
            await dashboard.locator("#restore-file").set_input_files({"name": "invalid.json", "mimeType": "application/json", "buffer": json.dumps(invalid).encode()})
            await expect(dashboard.locator("#backup-status")).to_have_text("不是受支持的 NetSurf 备份文件")
        finally:
            await context.close()


@pytest.mark.asyncio
async def test_update_handler_refreshes_existing_dashboard_and_preserves_settings(tmp_path):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            await context.route("https://fixture.test/**", lambda route: route.fulfill(status=200, content_type="text/html", body="<html><body>fixture</body></html>"))
            ordinary = context.pages[0]
            await ordinary.goto("https://fixture.test/")
            await ordinary.evaluate("window.fixtureKeep = 'unchanged'")
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await worker.evaluate("async () => await chrome.storage.local.set({autoEnabled: false, sites: {piggo: {enabled: false}}, scheduleConfig: {startTime: '10:15', retryInterval: 90, retryCount: 2, timeout: 15}})")
            dashboard = await context.new_page()
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#sites")
            await expect(dashboard.locator("#version")).to_have_text("v" + json.loads((source / "manifest.json").read_text(encoding="utf-8"))["version"])
            await dashboard.evaluate("window.fixtureBeforeReload = true; document.getElementById('version').textContent = 'v0.2.0'")
            await worker.evaluate("async () => await installed({reason: 'update'})")
            await expect(dashboard.locator("#version")).to_have_text("v" + json.loads((source / "manifest.json").read_text(encoding="utf-8"))["version"], timeout=15000)
            assert await dashboard.evaluate("window.fixtureBeforeReload === undefined")
            assert dashboard.url.endswith("#sites")
            await expect(dashboard.locator("#start-time")).to_have_value("10:15")
            await expect(dashboard.locator("#site-enabled")).not_to_be_checked()
            assert await ordinary.evaluate("window.fixtureKeep") == "unchanged"
            await dashboard.locator('[data-group="settings"]').click()
            await dashboard.locator("#auto").click()
            await expect(dashboard.locator("#settings-status")).to_have_text("已保存：自动签到已开启")
            await dashboard.reload()
            await expect(dashboard.locator("#auto")).to_be_checked()
        finally:
            await context.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("captcha,foreign_form", [(False, False), (True, False), (False, True)])
async def test_haitang_two_stage_form_is_submitted_once(tmp_path, captcha, foreign_form):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    manifest_path = extension / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["https://*/*"]
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    requests = []
    errors = []
    entered = asyncio.Event()
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def route_page(route):
                from urllib.parse import urlsplit

                target = urlsplit(route.request.url)
                requests.append((target.hostname, target.path, route.request.method))
                if target.path == "/attendance.php" and route.request.method == "POST":
                    body = '<p id="result">处理中</p><script>setTimeout(() => document.getElementById("result").textContent="签到成功，本次签到获得 10 魔力值", 800)</script>'
                elif target.path == "/attendance.php":
                    entered.set()
                    action = "https://evil.test/attendance.php" if foreign_form else "/attendance.php"
                    field = '<input name="imagestring" placeholder="验证码">' if captcha else ""
                    body = f'<form method="post" action="{action}">{field}<input type="submit" value="立即签到（第 1 天，可获得 10 魔力值）"></form><button onclick="throw new Error(\'calendar must not click\')">补签</button>'
                else:
                    if target.path == "/index.php" and entered.is_set() and not route.request.is_navigation_request():
                        await asyncio.sleep(6)
                    body = '<div id="info_block"><a href="/userdetails.php?id=42">fixture</a>用户等级: User 魔力值: 123 上传量: 1 TB 下载量: 1 GB</div><a href="/attendance.php">签到</a>'
                try:
                    await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=f'<html><meta charset="utf-8"><body>{body}</body></html>')
                except Exception:
                    pass

            await context.route("https://**/*", route_page)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await worker.evaluate("""async () => {
                await chrome.storage.local.set({autoEnabled: false, sites: Object.fromEntries(sites.catalog.map(site => [site.id, {enabled: site.id === 'htpt.cc'}])), scheduleConfig: {timeout: 5}});
                await reschedule();
            }""")
            original = await context.new_page()
            await original.goto("https://www.htpt.cc/messages.php")
            dashboard = await context.new_page()
            dashboard.on("pageerror", lambda error: errors.append(str(error)))
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#maintenance")
            button = dashboard.locator('[id="run-htpt.cc"]')
            await expect(button).to_be_enabled(timeout=15000)
            requests.clear()
            await button.click()
            await expect(button).to_be_enabled(timeout=15000)
            expected = "需处理" if captcha else "签到失败" if foreign_form else "已完成"
            await expect(dashboard.locator('[id="site-status-htpt.cc"]')).to_have_text(expected)
            assert requests.count(("www.htpt.cc", "/attendance.php", "GET")) == 1
            assert requests.count(("www.htpt.cc", "/attendance.php", "POST")) == (0 if captcha or foreign_form else 1)
            assert all(host != "evil.test" for host, path, method in requests)
            stored = await worker.evaluate("async () => await readState('htpt.cc')")
            if not captcha and not foreign_form:
                assert stored["operation"]["phase"] == "submitted"
                assert stored["operation"]["awaitingConfirmation"] is False
            assert original.url == "https://www.htpt.cc/messages.php"
            assert len(context.pages) == 3
            assert errors == []
        finally:
            await context.unroute_all(behavior="wait")
            await context.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("verification_unavailable", [False, True])
async def test_piggo_native_navigation_does_not_repeat_or_hide_verification(tmp_path, verification_unavailable):
    extension = tmp_path / "extension"
    shutil.copytree(Path(__file__).resolve().parents[1], extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    requests = []
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def route_page(route):
                from urllib.parse import urlsplit

                target = urlsplit(route.request.url)
                requests.append((target.path, route.request.method))
                if target.path == "/attendance.php":
                    body = "无法连接人机验证服务" if verification_unavailable else "签到成功，本次签到获得 10 魔力"
                else:
                    body = '<div id="info_block"><a href="/userdetails.php?id=42">fixture</a>用户等级: User 魔力值: 123 上传量: 1 TB 下载量: 1 GB</div><a href="/attendance.php">[签到得魔力]</a><script>document.addEventListener("click", event => {if(event.target.closest("a[href*=attendance]")) {event.preventDefault(); throw new Error("must use native navigation");}})</script>'
                await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=f'<html><meta charset="utf-8"><body>{body}</body></html>')

            await context.route("https://piggo.me/**", route_page)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await worker.evaluate("async () => { await chrome.storage.local.set({autoEnabled:false,scheduleConfig:{timeout:5}}); await reschedule(); }")
            original = await context.new_page()
            errors = []
            original.on("pageerror", lambda error: errors.append(str(error)))
            await original.goto("https://piggo.me/index.php")
            dashboard = await context.new_page()
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#maintenance")
            button = dashboard.locator("#run")
            await expect(button).to_be_enabled(timeout=15000)
            await button.click()
            await expect(button).to_be_enabled(timeout=15000)
            await expect(dashboard.locator("#site-status")).to_have_text("需验证" if verification_unavailable else "已完成")
            assert requests.count(("/attendance.php", "GET")) == 1
            state = await worker.evaluate("async () => await readState()")
            assert state["operation"]["phase"] == "submitted"
            assert bool(state.get("verifiedDay")) is not verification_unavailable
            if verification_unavailable:
                await expect(dashboard.locator("#site-status")).to_have_attribute("title", re.compile("无法连接人机验证服务"))
            await button.click()
            await expect(button).to_be_enabled(timeout=15000)
            assert requests.count(("/attendance.php", "GET")) == 1
            assert original.url == "https://piggo.me/attendance.php"
            assert errors == []
        finally:
            await context.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("site_id", ["htpt.cc", "hxpt.org"])
async def test_confirmed_completion_survives_closed_result_page_and_restart(tmp_path, site_id):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    configure_nexus_fixture(extension)
    requests = []
    errors = []
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def reject_request(route):
                requests.append(route.request.url)
                await route.abort()

            await context.route("https://**/*", reject_request)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker", timeout=10000)
            await worker.evaluate("""async siteId => {
                const configured = Object.fromEntries(sites.catalog.map(site => [site.id, {enabled: site.id === siteId}]));
                await chrome.storage.local.set({autoEnabled: false, sites: configured});
                await save({status: 'already_done', time: new Date().toISOString(), profile: {bonus: '123'}}, 999, true, siteId);
            }""", site_id)
            dashboard = await context.new_page()
            dashboard.on("pageerror", lambda error: errors.append(str(error)))
            await dashboard.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#maintenance")
            status = dashboard.locator(f'[id="site-status-{site_id}"]')
            await expect(status).to_have_text("已完成")
            await expect(dashboard.locator("#completed-count")).to_have_text("1 / 1")
            await worker.evaluate("""async siteId => {
                await save({status: 'error', message: '页面通信失败', time: new Date().toISOString(), profile: {bonus: '999'}}, 999, false, siteId);
            }""", site_id)
            await expect(status).to_have_text("已完成")
            await expect(status).to_have_attribute("title", re.compile("今日已签到.*页面通信失败"))
            await expect(dashboard.locator("#completed-count")).to_have_text("1 / 1")
            stored = await worker.evaluate("async siteId => await readState(siteId)", site_id)
            assert stored["lastResult"]["profile"]["bonus"] == "123"
            assert stored["lastResult"]["refreshError"] == "页面通信失败"
            await worker.evaluate("""async siteId => {
                const state = await readState(siteId);
                await chrome.storage.local.set({[sites.key('lastResult', siteId)]: {...state.lastResult, status: 'error', verified: false}});
                await installed({reason: 'update'});
            }""", site_id)
            await expect(status).to_have_text("已完成")
            await expect(dashboard.locator("#completed-count")).to_have_text("1 / 1")
            restored = await worker.evaluate("async siteId => await readState(siteId)", site_id)
            assert restored["lastResult"]["verified"] is True
            assert restored["lastResult"]["profileTime"] == stored["lastResult"]["profileTime"]
            assert requests == []
            assert errors == []
        finally:
            await context.close()
