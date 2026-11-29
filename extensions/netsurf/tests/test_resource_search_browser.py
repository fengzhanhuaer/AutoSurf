import asyncio
import html
import json
from pathlib import Path
import shutil

import pytest
from playwright.async_api import async_playwright, expect


def nexus(rows):
    return '<table class="torrents"><tr><td>类型</td><td>名称</td><td>大小</td><td><img class="seeders"></td><td>Leechers</td><td>完成</td></tr>' + ''.join(
        f'<tr><td>电影</td><td><table class="torrentname"><tr><td><a href="/details.php?id={id}&amp;passkey=private" title="{html.escape(title, quote=True)}">{html.escape(title)}</a></td></tr></table></td><td>{size}</td><td>{seeds}</td><td>2</td><td>30</td></tr>'
        for id, title, size, seeds in rows
    ) + '</table>'


@pytest.mark.asyncio
async def test_resource_search_merge_errors_cancel_and_readonly(tmp_path):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["https://*/*"]
    (extension / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker")
            await worker.evaluate("async () => {await actionQueue; await chrome.storage.local.set({autoEnabled:false,sites:Object.fromEntries(sites.catalog.map(s=>[s.id,{enabled:['hdarea.club','audiences.me','piggo'].includes(s.id)}]))});await reschedule();}")
            requests = []
            phase = "success"

            async def respond(route):
                requests.append(route.request)
                if phase == "slow":
                    await asyncio.sleep(1)
                if phase == "partial" and "audiences.me" in route.request.url:
                    await route.fulfill(status=401, body="login")
                    return
                if phase == "empty":
                    await route.fulfill(content_type="text/html; charset=utf-8", body='<div id="info_block"><a href="/userdetails.php?id=42">fixture</a></div><form action="torrents.php"><input name="search"></form><h2>没有找到符合条件的种子</h2>')
                    return
                rows = [(1, "Size Matters <img src=x onerror=alert(1)>", "1 GB", 3), (2, "Movie Two", "4 GB", 7)] if "hdarea.club" in route.request.url else [(3, "Movie Three", "2 GB", 9)]
                await route.fulfill(status=200, content_type="text/html", body=nexus(rows))

            await context.route("https://**/*", respond)
            page = await context.new_page()
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            await page.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html")
            await page.get_by_role("link", name="搜索资源", exact=True).click()
            await expect(page.locator("#view-resources")).to_be_visible()
            assert await page.locator("details#resource-site-progress").count() == 1
            assert not await page.locator("#resource-site-progress").evaluate("node => node.open")
            await expect(page.get_by_role("columnheader", name="标题", exact=True)).to_be_visible()
            await expect(page.locator("#resource-site-list input")).to_have_count(2)
            await expect(page.locator("#resource-unsupported")).to_contain_text("PigGo")
            assert not requests
            await page.locator("#resource-keyword").fill("电影 & 1080p")
            await page.locator("#resource-submit").click()
            await expect(page.locator("#resource-progress")).to_have_text("搜索完成：成功 2，失败 0，未完成 0")
            await expect(page.locator("#resource-results tr")).to_have_count(3)
            results_top = await page.locator(".search-results").evaluate("node => node.getBoundingClientRect().top")
            await page.locator("#resource-site-statuses").evaluate("""node => {
                const row = node.firstElementChild;
                for (let i = node.children.length; i < 49; i++) node.append(row.cloneNode(true));
            }""")
            assert await page.locator(".search-results").evaluate("node => node.getBoundingClientRect().top") == results_top
            assert results_top < 650
            await page.locator("#resource-site-progress summary").click()
            await expect(page.locator("#resource-site-statuses")).to_be_visible()
            assert await page.locator(".search-results").evaluate("node => node.getBoundingClientRect().top") == results_top
            await page.locator("#resource-site-progress summary").click()
            await expect(page.locator("#resource-results tr").first).to_contain_text("Movie Three")
            links = await page.locator("#resource-results a").evaluate_all("links=>links.map(a=>a.href)")
            assert all("passkey" not in url for url in links)
            assert await page.locator("#resource-results img").count() == 0
            assert all(request.method == "GET" and "/torrents.php?" in request.url for request in requests)
            assert all("search=" in request.url for request in requests)
            await page.locator('[data-resource-sort="sizeBytes"]').click()
            await expect(page.locator("#resource-results tr").first).to_contain_text("Size Matters")
            await page.locator("#resource-keyword").fill("")
            await page.locator("#resource-filter").fill("Movie Three")
            await expect(page.locator("#resource-results tr")).to_have_count(1)
            assert "search=" in await page.locator("#resource-site-statuses a").first.get_attribute("href")
            await page.locator("#resource-filter").fill("")
            for width in (1440, 390):
                await page.set_viewport_size({"width": width, "height": 1000})
                assert not await page.evaluate("document.documentElement.scrollWidth>innerWidth")
                await page.screenshot(path=str(tmp_path / f"resource-search-{width}.png"), full_page=True)
            await page.set_viewport_size({"width": 1440, "height": 1000})
            await page.locator("#resource-keyword").fill("test")
            phase = "partial"
            await page.locator("#resource-submit").click()
            await expect(page.locator("#resource-progress")).to_have_text("搜索完成：成功 1，失败 1，未完成 0")
            await expect(page.locator("#resource-results tr")).to_have_count(2)
            await expect(page.locator("#resource-site-statuses")).to_contain_text("请先在原站登录")
            phase = "empty"
            await page.locator("#resource-submit").click()
            await expect(page.locator("#resource-progress")).to_have_text("搜索完成：成功 2，失败 0，未完成 0")
            await expect(page.locator("#resource-results tr")).to_have_count(0)
            await expect(page.locator("#resource-site-statuses .status-badge")).to_have_text(["无结果", "无结果"])
            await expect(page.locator("#resource-empty")).to_contain_text("没有找到匹配资源")
            phase = "slow"
            await page.locator("#resource-submit").click()
            await expect(page.locator("#resource-cancel")).to_be_visible()
            await page.locator("#resource-cancel").click()
            await expect(page.locator("#resource-progress")).to_contain_text("搜索已停止")
            await expect(page.locator("#resource-submit")).to_be_enabled()
            await page.locator(".search-site-picker summary").click()
            await page.locator("#resource-select-none").click()
            await page.locator("#resource-submit").click()
            await expect(page.locator("#resource-progress")).to_have_text("请至少选择一个已适配站点")
            await page.locator("#resource-select-all").click()
            await expect(page.locator("#resource-selection-count")).to_have_text("已选 2 个")
            parser = await page.evaluate("""() => {
              const site = NetSurfSites.get('hdarea.club');
              const parse = html => {try{return NetSurfResourceSearch.parse(site,html)}catch(e){return e.message}};
              return {empty:parse('<table class="torrents"><tr><td>名称</td><td>大小</td></tr><tr><td>没有找到匹配种子</td></tr></table>'),
                unknown:parse('<div id="app"></div>'), login:parse('<input type="password">'),
                waf:parse('<h1>Just a moment</h1>'),
                gazelle:NetSurfResourceSearch.parse(NetSurfSites.get('jpopsuki.eu'),'<table id="torrent_table"><tr><th>Name</th><th>Size</th><th>Seeders</th></tr><tr><td><a href="/torrents.php?id=23&amp;torrentid=45">Music</a></td><td>500 MB</td><td>8</td></tr></table>')};
            }""")
            assert parser["empty"] == []
            assert "未识别" in parser["unknown"]
            assert "登录" in parser["login"]
            assert "安全验证" in parser["waf"]
            assert parser["gazelle"][0]["seeders"] == 8
            assert parser["gazelle"][0]["url"] == "https://jpopsuki.eu/torrents.php?id=23&torrentid=45"
            assert not errors
            assert not any(tab.url.startswith("https://") for tab in context.pages)
        finally:
            await context.unroute_all(behavior="wait")
            await context.close()
