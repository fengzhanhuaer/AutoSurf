import base64
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
from threading import Thread
from time import time
from xml.sax.saxutils import escape

import pytest
from playwright.async_api import async_playwright, expect


@pytest.fixture
def dav_server():
    requests = []
    files = {"/backup/other.json": time()}
    deleted = []
    directories = {"/backup/", "/redirect/", "/dav/", "/read-only/"}
    created = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_PUT(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            requests.append((self.path, dict(self.headers), json.loads(body)))
            denied = self.path.startswith("/read-only/")
            self.send_response(403 if denied else 307 if self.path.startswith("/redirect/") else 204 if self.path in files else 201)
            if self.path.startswith("/redirect/"):
                self.send_header("Location", "/unexpected")
            elif not denied:
                files[self.path] = time()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_PROPFIND(self):
            depth = self.headers["Depth"]
            assert depth in ("0", "1")
            self.rfile.read(int(self.headers["Content-Length"]))
            if self.path == "/unauthenticated/":
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Basic realm="fixture"')
                self.end_headers()
                return
            if self.path not in directories:
                self.send_response(404)
                self.end_headers()
                return
            resources = [f"<D:response><D:href>{escape(self.path)}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>"]
            for path, modified in files.items():
                if depth == "1" and path.startswith(self.path):
                    resources.append(f"<D:response><D:href>{escape(path)}</D:href><D:propstat><D:prop><D:resourcetype/><D:getlastmodified>{formatdate(modified, usegmt=True)}</D:getlastmodified></D:prop></D:propstat></D:response>")
            payload = ('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">' + "".join(resources) + "</D:multistatus>").encode()
            self.send_response(207)
            self.send_header("Content-Type", "application/xml")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_MKCOL(self):
            assert self.path == "/dav/NetSurf/"
            created.append(self.path)
            directories.add(self.path)
            self.send_response(201)
            self.end_headers()

        def do_DELETE(self):
            deleted.append(self.path)
            files.pop(self.path)
            self.send_response(204)
            self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", requests, files, deleted, created
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@pytest.mark.asyncio
async def test_webdav_configuration_and_backups_in_chromium(tmp_path, dav_server):
    origin, uploads, files, deleted, created = dav_server
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    manifest_path = extension / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["http://*/*", "https://*/*"]
    manifest["permissions"].append("cookies")
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker")
            await worker.evaluate("""async () => {
                await chrome.storage.local.set({autoEnabled:false,sites:{piggo:{enabled:false}},periodicTasks:{nodeseek:{enabled:false}}});
                await piggoCredentials.save('test-piggo-account', 'test-piggo-password');
            }""")
            await context.add_cookies([{"name": "fixture-cookie", "value": "test-cookie-value", "url": origin}])
            partition = await worker.evaluate("""async () => {
                const topLevelSite = 'chrome://new-tab-page';
                const cookie = await chrome.cookies.set({
                    url: 'https://fixture-webdav.test/', name: 'partitioned-fixture',
                    value: 'partitioned-test-value', secure: true,
                    partitionKey: {topLevelSite, hasCrossSiteAncestor: true}
                });
                return cookie.partitionKey;
            }""")
            assert partition["topLevelSite"] == "chrome://new-tab-page"
            page = await context.new_page()
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            await page.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html#automation")
            await expect(page.locator("#webdav-run")).to_be_disabled()
            await expect(page.locator("#webdav-auto")).not_to_be_checked()
            await expect(page.locator("#webdav-max-files")).to_have_value("10")
            assert await worker.evaluate("async () => !await chrome.alarms.get(NetSurfWebdav.alarmName)")
            assert not uploads

            await page.locator("#webdav-url").fill(origin + "/backup")
            await page.locator("#webdav-username").fill("fixture-dav")
            await page.locator("#webdav-password").fill("fixture-dav-secret")
            await page.locator("#webdav-time").fill("07:50")
            await page.locator("#webdav-max-files").fill("2")
            await page.locator("#webdav-auto").check()
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("设置已保存")
            await expect(page.locator("#webdav-plan")).to_contain_text("下次备份")
            assert await worker.evaluate("async () => Boolean(await chrome.alarms.get(NetSurfWebdav.alarmName))")
            assert not uploads

            await page.reload()
            await expect(page.locator("#webdav-url")).to_have_value(origin + "/backup/")
            await expect(page.locator("#webdav-time")).to_have_value("07:50")
            await expect(page.locator("#webdav-max-files")).to_have_value("2")
            await expect(page.locator("#webdav-password")).to_have_value("")
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("备份成功")
            assert len(uploads) == 1
            path, headers, document = uploads[0]
            assert path.startswith("/backup/netsurf-settings-") and path.endswith(".json")
            assert headers["Authorization"] == "Basic " + base64.b64encode(b"fixture-dav:fixture-dav-secret").decode()
            assert "Cookie" not in headers
            assert document["cookieScope"] == "all-sites"
            assert any(cookie["name"] == "fixture-cookie" and cookie["value"] == "test-cookie-value" for cookie in document["cookies"])
            assert next(cookie for cookie in document["cookies"] if cookie["name"] == "partitioned-fixture")["partitionKey"] == partition
            assert document["siteCredentials"]["piggo"]["password"] == "test-piggo-password"
            assert document["settings"]["periodicTasks"]["nodeseek"]["enabled"] is False
            assert document["settings"]["sites"]["piggo"]["enabled"] is False
            assert "fixture-dav-secret" not in json.dumps(document)
            assert await worker.evaluate("data => NetSurfBackup.validate(data).settings.sites.piggo.enabled === false", document)

            await worker.evaluate("""async () => {
                const key = NetSurfWebdav.stateKey;
                const saved = (await chrome.storage.local.get(key))[key];
                await chrome.storage.local.set({[key]: {...saved, nextAt: Date.now() - 1000}});
                await chrome.alarms.create(NetSurfWebdav.alarmName, {when: Date.now() + 600});
            }""")
            await expect(page.locator("#webdav-last")).not_to_contain_text(path.split("/")[-1], timeout=35000)
            await expect(page.locator("#webdav-last")).to_contain_text("备份成功")
            assert len(uploads) == 2
            assert uploads[1][0] != path
            assert await worker.evaluate("async () => (await chrome.alarms.get(NetSurfWebdav.alarmName)).scheduledTime > Date.now()")

            original_files = set(files)
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("备份成功")
            assert len(uploads) == 3 and set(files) == original_files
            assert uploads[2][1]["If-Match"] == "*"

            await page.locator("#webdav-auto").uncheck()
            await page.locator("#webdav-max-files").fill("1")
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-plan")).to_have_text("自动备份已关闭")
            assert await worker.evaluate("async () => !await chrome.alarms.get(NetSurfWebdav.alarmName)")
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-last")).to_contain_text("目录内 1 份备份")
            assert len(deleted) == 1 and deleted[0].startswith("/backup/netsurf-settings-")
            assert len(files) == 2 and "/backup/other.json" in files

            await page.locator("#webdav-url").fill(origin + "/redirect/")
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("设置已保存")
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-feedback")).to_contain_text("跳转")
            assert len(uploads) == 5 and uploads[-1][0].startswith("/redirect/")
            assert "fixture-dav-secret" not in await worker.evaluate("async () => JSON.stringify(await chrome.storage.local.get(null))")

            await page.locator("#webdav-url").fill(origin + "/not-webdav/folder/")
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("设置已保存")
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-feedback")).to_contain_text("无法访问 WebDAV 父目录（HTTP 404）")
            assert not created and len(uploads) == 5

            await page.locator("#webdav-url").fill(origin + "/unauthenticated/")
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("设置已保存")
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-feedback")).to_contain_text("认证未通过（HTTP 401）")
            assert len(uploads) == 5

            await page.locator("#webdav-url").fill(origin + "/read-only/")
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("设置已保存")
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-feedback")).to_contain_text("目录可读，但服务器拒绝写入备份文件（HTTP 403）")
            assert len(uploads) == 6

            await page.locator("#webdav-url").fill(origin + "/dav/NetSurf/")
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("设置已保存")
            await page.locator("#webdav-run").click()
            await expect(page.locator("#webdav-feedback")).to_have_text("备份成功")
            assert created == ["/dav/NetSurf/"] and len(uploads) == 7
            complete = uploads[-1][2]
            assert complete["format"] == "netsurf-backup"
            assert complete["siteCredentials"]["piggo"] == {"username": "test-piggo-account", "password": "test-piggo-password"}
            assert "fixture-dav-secret" not in json.dumps(complete)

            await page.locator("#webdav-auto").check()
            await page.locator("#webdav-save").click()
            await expect(page.locator("#webdav-plan")).to_contain_text("下次备份")
            await worker.evaluate("async () => reschedule()")
            assert await worker.evaluate("async () => Boolean(await chrome.alarms.get(NetSurfWebdav.alarmName))")

            await context.clear_cookies()
            await worker.evaluate("() => piggoCredentials.remove()")
            archive = tmp_path / "complete.json"
            archive.write_text(json.dumps(complete), encoding="utf-8")
            await page.locator("#restore-file").set_input_files(archive)
            await expect(page.locator("#backup-status")).to_contain_text("1 个站点密码已恢复")
            assert await worker.evaluate("""async () => {
                const record = await piggoCredentials.summary();
                return (await piggoCredentials.read(record.id)).password === 'test-piggo-password';
            }""")
            assert any(cookie["name"] == "fixture-cookie" and cookie["value"] == "test-cookie-value" for cookie in await context.cookies())
            restored = await worker.evaluate("""async () =>
                (await chrome.cookies.getAll({partitionKey:{}})).find(cookie => cookie.name === 'partitioned-fixture')
            """)
            assert restored["partitionKey"] == partition
            assert restored["value"] == "partitioned-test-value"
            assert await worker.evaluate("async () => Boolean(await chrome.alarms.get(NetSurfWebdav.alarmName))")
            assert not errors
        finally:
            await context.close()
