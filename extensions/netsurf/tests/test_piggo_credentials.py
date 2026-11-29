import json
from pathlib import Path
import shutil
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.async_api import async_playwright, expect


SOURCE = Path(__file__).resolve().parents[1]
USERNAME = "netsurf-fixture-account"
PASSWORD = "netsurf-fixture-password"
ACCOUNT = '<div class="user-strip">饲料: 123 上传量: 2 TB 下载量: 1 TB</div>'


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["locked", "login", "unsafe-submit", "challenge"])
async def test_saved_piggo_credentials_are_local_and_used_only_on_supported_forms(tmp_path, scenario):
    extension = tmp_path / "extension"
    shutil.copytree(SOURCE, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    manifest_path = extension / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["permissions"].append("cookies")
    manifest["host_permissions"] = ["http://*/*", "https://*/*"]
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    profile = tmp_path / "profile"
    locked = scenario != "login"
    sign_in_path = "/locked" if locked else "/login"
    logged_in = False
    submissions = []

    async def respond(route):
        nonlocal logged_in
        request = route.request
        url = urlsplit(request.url)
        assert url.hostname == "piggo.me" and not url.query
        if url.path == "/":
            page = ACCOUNT if logged_in else f'<script>location.replace("{sign_in_path}")</script>'
        elif url.path in ("/takelogin.php", "/fixture-unlock"):
            submissions.append((url.path, request.method))
            assert request.method == "POST"
            assert parse_qs(request.post_data or "") == {"username": [USERNAME], "password": [PASSWORD]}
            logged_in = True
            page = "<script>location.replace('/')</script>" if not locked else "ok"
        elif locked:
            assert url.path == "/locked"
            page = f'''<div id="app"><h1 id="idle-lock-title">页面已锁定</h1>
                <form class="step-up"><input class="username-a11y" name="username" type="text" autocomplete="username" value="{USERNAME}" readonly hidden>
                <input type="password" name="password" autocomplete="current-password webauthn" required>
                {'<input name="captcha" placeholder="验证码">' if scenario == 'challenge' else ''}
                <button type="submit" {'formmethod="get"' if scenario == 'unsafe-submit' else ''}>解锁</button></form></div>
                <script>
                const form = document.querySelector('form');
                let password = '';
                form.elements.password.addEventListener('input', e => password = e.target.value);
                form.addEventListener('submit', async event => {{
                    event.preventDefault();
                    await fetch('/fixture-unlock', {{method:'POST',body:new URLSearchParams({{username:form.elements.username.value,password}})}});
                    history.replaceState({{}}, '', '/');
                    document.querySelector('#app').innerHTML = {json.dumps(ACCOUNT)};
                }});
                </script>'''
        else:
            assert url.path == "/login"
            page = '''<form method="post" action="/takelogin.php">
                <input name="username" autocomplete="username" required>
                <input type="password" name="password" autocomplete="current-password" required>
                <button type="submit">登录</button></form>'''
        await route.fulfill(content_type="text/html; charset=utf-8", body=page)

    async with async_playwright() as playwright:
        async def open_login_settings(page):
            dialog = page.get_by_role("dialog", name="PigGo 登录设置")
            await expect(dialog).to_be_hidden()
            await page.locator("#site-search").fill("PigGo")
            await page.locator('#site-list tr[data-site-id="piggo"]').get_by_role("button", name="登录设置").click()
            await expect(dialog).to_be_visible()

        async def launch():
            context = await playwright.chromium.launch_persistent_context(
                str(profile), channel="chromium", headless=True,
                args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
            )
            await context.route("https://**/*", respond)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker")
            page = await context.new_page()
            await page.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#site-settings")
            return context, worker, page

        context, worker, page = await launch()
        try:
            await worker.evaluate("""async () => {
                await chrome.storage.local.set({autoEnabled:false,scheduleConfig:{timeout:5},
                    sites:Object.fromEntries(sites.catalog.map(site=>[site.id,{enabled:site.id==='piggo'}])),
                    verifiedDay:today(),lastResult:{status:'already_done',verified:true,confirmedDay:today(),
                        signinState:{status:'already_done',verified:true,confirmedDay:today()},profile:{bonus:'100'}}});
                await reschedule();
            }""")
            await open_login_settings(page)
            await expect(page.locator("#piggo-credential-state")).to_have_text("未保存密码")
            if scenario == "locked":
                await page.locator("#piggo-login-password").fill(PASSWORD)
                await page.keyboard.press("Escape")
                await open_login_settings(page)
                await expect(page.locator("#piggo-login-password")).to_have_value("")
            if scenario == "login":
                await page.locator("#piggo-login-username").fill(USERNAME)
            await page.locator("#piggo-login-password").fill(PASSWORD)
            await page.locator("#piggo-credential-save").click()
            await expect(page.locator("#piggo-credential-state")).to_have_text("已保存密码")
            await expect(page.locator("#piggo-login-password")).to_have_value("")
            assert not submissions
            disk = await worker.evaluate("""async () => {
                const database = await new Promise((ok, fail) => {
                    const request = indexedDB.open('netsurf-piggo-credentials', 1);
                    request.onsuccess = () => ok(request.result);
                    request.onerror = () => fail(request.error);
                });
                const record = await new Promise((ok, fail) => {
                    const request = database.transaction('credentials').objectStore('credentials').get('piggo.me');
                    request.onsuccess = () => ok(request.result);
                    request.onerror = () => fail(request.error);
                });
                database.close();
                return {exportable:record.key.extractable, algorithm:record.key.algorithm.name,
                    keys:Object.keys(record), ciphertext:new TextDecoder().decode(record.ciphertext)};
            }""")
            assert disk["algorithm"] == "AES-GCM" and not disk["exportable"]
            assert "password" not in disk["keys"] and "username" not in disk["keys"]
            assert PASSWORD not in disk["ciphertext"]
        finally:
            await context.close()

        context, worker, page = await launch()
        try:
            await open_login_settings(page)
            await expect(page.locator("#piggo-credential-state")).to_have_text("已保存密码")
            await expect(page.locator("#piggo-login-username")).to_have_value("")
            await expect(page.locator("#piggo-login-password")).to_have_value("")
            stored = await worker.evaluate("async () => JSON.stringify(await chrome.storage.local.get(null))")
            exported = await page.evaluate("async () => JSON.stringify(await chrome.runtime.sendMessage({type:'backup'}))")
            assert '"format":"netsurf-backup"' in exported
            for secret in (USERNAME, PASSWORD):
                assert secret not in stored
            credentials = json.loads(exported)["backup"]["siteCredentials"]["piggo"]
            assert credentials == {"username": USERNAME if scenario == "login" else "", "password": PASSWORD}
            denied = await worker.evaluate("""async () => handle({type:'piggo-credentials',action:'remove'},
                {id:chrome.runtime.id,url:'https://piggo.me/locked',tab:{id:99},frameId:0})""")
            assert "error" in denied
            if scenario == "locked":
                # A previous sign-in can remain pending after switching the site to refresh-only.
                await worker.evaluate("""async () => {
                    const configured = (await chrome.storage.local.get('sites')).sites;
                    await chrome.storage.local.set({sites:{...configured,piggo:{enabled:true,refreshOnly:true}},
                        operation:{day:today(),phase:'submitted',awaitingConfirmation:true}});
                }""")
                result = await page.evaluate("() => chrome.runtime.sendMessage({type:'run',siteId:'piggo'})")
                assert await worker.evaluate("async () => (await chrome.storage.local.get('operation')).operation.awaitingConfirmation")
            else:
                result = await worker.evaluate("async () => inspectSite('piggo',true)")
            success = scenario in ("locked", "login")
            assert result["refreshState"]["status"] == ("success" if success else "error")
            assert result["signinState"]["status"] == "already_done"
            assert result["profile"]["bonus"] == ("123" if success else "100")
            assert submissions == ([("/fixture-unlock" if locked else "/takelogin.php", "POST")] if success else [])
            await page.locator("#piggo-credential-remove").click()
            await expect(page.locator("#piggo-credential-state")).to_have_text("未保存密码")
            await page.reload()
            await open_login_settings(page)
            await expect(page.locator("#piggo-credential-state")).to_have_text("未保存密码")
            await expect(page.locator("#piggo-credential-remove")).to_be_disabled()
        finally:
            await context.close()
