from pathlib import Path
import asyncio
import json
import shutil
from urllib.parse import urlsplit

import pytest
from playwright.async_api import async_playwright


ORIGIN = "https://www.hxpt.org"
HEADER = '''<div class="usermenu"><button class="usermenu__trigger" aria-expanded="true">菜单</button>
  <div class="usermenu__drop"><div class="usermenu__name-row">
  <a class="usermenu__name" href="/users/42">fixture</a><span class="sticker">Extreme User</span></div>
  <div class="usermenu__subline"><span>魔力：182,940</span></div>
  <div class="usermenu__stats"><a class="userstat"><span>分享率</span><strong>INF</strong></a>
  <a class="userstat"><span>上传量</span><strong>8.7 TB</strong></a>
  <a class="userstat"><span>下载量</span><strong>23.4 GB</strong></a></div>
  <nav class="usermenu__links"><a href="/my">个人中心</a></nav></div></div>'''
DETAILS = '''<div class="up-hero"><span class="up-hero__class">Extreme User</span></div>
  <div class="up-progress"><span>上传量</span><span>100% · 8900.51 GB / 1536.00 GB</span></div>
  <div class="up-grid"><article class="up-card">
    <div class="up-row"><div class="up-row__label"><i>↑</i><span>上传量</span></div><div class="up-row__value">8900.51 GB</div></div>
    <div class="up-row"><div class="up-row__label"><i>↓</i><span>下载量</span></div><div class="up-row__value">23.39 GB</div></div>
    <div class="up-row"><div class="up-row__label"><i>≈</i><span>分享率</span></div><div class="up-row__value">380.48</div></div>
    <div class="up-row"><div class="up-row__label"><i>≈</i><span>实际分享率</span></div><div class="up-row__value">0.99</div></div>
    <div class="up-row"><div class="up-row__label"><i>✦</i><span>魔力值</span></div><div class="up-row__value">182,941</div></div>
  </article></div><p>全站上传量：999 PB 魔力值：99999999</p>'''


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["success", "lazy_menu", "late_menu", "redirect", "challenge", "timeout", "foreign_link", "ambiguous"])
async def test_hxpt_own_detail_refresh_is_scoped_and_preserves_attendance(tmp_path, mode):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["https://*/*"]
    (extension / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    header = HEADER
    if mode == "foreign_link":
        header = header.replace('href="/users/42"', 'href="https://evil.test/users/42"')
    if mode == "ambiguous":
        header = header.replace('<span class="sticker">', '<a class="usermenu__name" href="/users/43">other</a><span class="sticker">')
    requests = []
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def respond(route):
                request = route.request
                path = urlsplit(request.url).path
                requests.append((request.method, path))
                assert request.method == "GET" and path in ["/", "/users/42", "/users/99"]
                if path == "/users/42" and mode == "redirect":
                    await route.fulfill(status=302, headers={"Location": ORIGIN + "/users/43"})
                    return
                if path == "/users/42" and mode == "timeout":
                    await asyncio.sleep(5)
                body = header if path == "/" else header + DETAILS
                if path == "/" and mode in ["lazy_menu", "late_menu"]:
                    body = '''<div class="usermenu"><button class="usermenu__trigger" aria-expanded="false">菜单</button></div>
                    <div class="mhome-hero"><dl class="mhome-hero__spark"><div><dt>魔力</dt><dd>182,940</dd></div></dl>
                    <dl class="mhome-hero__stats"><div><dt>上传</dt><dd>8.7 TB</dd></div>
                    <div><dt>下载</dt><dd>23.4 GB</dd></div><div><dt>分享率</dt><dd>INF</dd></div></dl></div>'''
                    body += '<script>setTimeout(()=>{document.querySelector(".usermenu__trigger").onclick=()=>{document.querySelector(".usermenu").outerHTML=' + json.dumps(HEADER) + ';}},800)</script>'
                    if mode == "late_menu":
                        body = body.replace('<button class="usermenu__trigger" aria-expanded="false">菜单</button>', '')
                        body = body[:body.index('<script>')] + '<script>setTimeout(()=>{document.querySelector(".usermenu").outerHTML=' + json.dumps(HEADER) + ';},2500)</script>'
                if path == "/users/42" and mode == "challenge":
                    body = '<title>Just a moment...</title><h1>Checking your browser</h1>' + DETAILS
                await route.fulfill(content_type="text/html; charset=utf-8", body=body)

            await context.route(ORIGIN + "/**", respond)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker")
            await worker.evaluate("""async () => {
                await chrome.storage.local.set({autoEnabled:false,scheduleConfig:{timeout:5},
                  sites:Object.fromEntries(sites.catalog.map(s=>[s.id,{enabled:s.id==='hxpt.org'}]))});
                await reschedule();
            }""")
            if mode in ("success", "lazy_menu", "late_menu"):
                await worker.evaluate("async () => {await chrome.storage.local.set({scheduleConfig:{timeout:15}})}")
            other = await context.new_page()
            await other.goto(ORIGIN + "/users/99")
            await worker.evaluate("async () => await actionQueue")
            before = await worker.evaluate("""async () => {
                const value={status:'already_done',confirmedDay:sites.day(),
                  signinState:{status:'already_done',time:new Date().toISOString()},profile:{seedingPoints:'99,448.5'}};
                await chrome.storage.local.set({'lastResult:hxpt.org':value});return value;
            }""")
            result = await worker.evaluate("async () => await inspectSite('hxpt.org',true)")
            assert result["refreshState"]["status"] == "success", result
            assert result["signinState"] == before["signinState"]
            assert result["confirmedDay"] == before["confirmedDay"]
            assert result["profile"]["seedingPoints"] == "99,448.5"
            assert other.url == ORIGIN + "/users/99"
            expected = {"uploaded":"8900.51 GB", "downloaded":"23.39 GB", "ratio":"380.48", "bonus":"182,941"} if mode in ["success", "lazy_menu", "late_menu"] else {
                "uploaded":"8.7 TB", "downloaded":"23.4 GB", "ratio":"INF", "bonus":"182,940"}
            for field, value in expected.items():
                assert result["profile"][field] == value, result
            if mode in ["foreign_link", "ambiguous"]:
                assert ("GET", "/users/42") not in requests
            else:
                assert requests.count(("GET", "/users/42")) == 1
            assert requests.count(("GET", "/users/99")) == 1
        finally:
            await context.unroute_all(behavior="wait")
            await context.close()
