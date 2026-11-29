from pathlib import Path
import json
import shutil

import pytest
from playwright.async_api import async_playwright, expect


@pytest.mark.asyncio
@pytest.mark.parametrize("flow", ["overview", "settings"])
async def test_current_dashboard_contract(tmp_path, flow):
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
            await worker.evaluate("async () => await actionQueue")
            await worker.evaluate("""async flow => {
              const time=new Date().toISOString();const day=today();
              const values={autoEnabled:false,periodicTasks:{nodeseek:{enabled:true}},periodicState:{nodeseek:{completedDay:day}},sites:Object.fromEntries(sites.catalog.map(site=>[site.id,
                {enabled:flow==='overview'&&['hdarea.club','audiences.me'].includes(site.id)}]))};
              for(const [id,bonus] of [['hdarea.club','2'],['audiences.me','10']]) {
                values[sites.key('lastResult',id)]={status:'error',confirmationFailed:true,time,
                  signinState:{status:'error',confirmationFailed:true,time},
                  refreshState:{status:'success',time},profile:{level:'Power User',bonus,uploaded:'1 TB'}};
                values[sites.key('schedule',id)]={day,attempts:1,failures:1};
                values[sites.key('refreshSchedule',id)]={day,attempts:1,failures:0};
              }
              await chrome.storage.local.set(values);await reschedule();
            }""", flow)
            page = await context.new_page()
            await page.set_viewport_size({"width":1440, "height":1000})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            await page.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html")
            await expect(page).to_have_title("NetSurf")
            await expect(page.locator(".sidebar nav .nav-link")).to_have_text(["Dashboard", "PT站点", "定时任务", "设置"])
            await expect(page.locator("#secondary-nav a")).to_have_text(["Dashboard"])
            await expect(page.locator("#view-dashboard")).to_be_visible()
            await expect(page.locator("#view-overview")).to_be_hidden()
            await expect(page.locator("#home-periodic")).to_have_text("1 / 1")
            await expect(page.locator("#view-maintenance")).to_be_hidden()
            await expect(page.locator("#inspect")).to_be_hidden()
            async def capture(name):
                for width in (1440,390):
                    await page.set_viewport_size({"width":width,"height":1000})
                    assert not await page.evaluate("document.documentElement.scrollWidth > innerWidth")
                    await page.screenshot(path=str(tmp_path / f"{name}-{width}.png"), full_page=True)
                await page.set_viewport_size({"width":1440,"height":1000})
            await capture("dashboard")
            await worker.evaluate("async () => await chrome.storage.local.set({periodicState:{}})")
            await expect(page.locator("#home-periodic")).to_have_text("0 / 1")
            if flow == "overview":
                await expect(page.locator("#home-sites")).to_have_text("2 / 64")
                await expect(page.locator("#home-refresh")).to_have_text("2 / 2")
                await expect(page.locator("#home-signin-failures")).to_have_text("2")
                await expect(page.locator("#home-refresh-failures")).to_have_text("0")
            await page.get_by_role("link", name="PT站点", exact=True).click()
            await expect(page.locator("#secondary-nav a")).to_have_text(["概览", "资源搜索", "站点维护", "站点设置"])
            await expect(page.locator("#view-overview")).to_be_visible()
            if flow == "overview":
                await expect(page.locator("#summary-enabled")).to_have_text("2 / 64")
                await expect(page.locator("#summary-refresh")).to_have_text("2 / 2")
                await expect(page.locator("#summary-signin-failures")).to_have_text("2")
                await capture("overview")
                await page.get_by_role("link", name="站点维护", exact=True).click()
                await expect(page.locator("#view-maintenance")).to_be_visible()
                await expect(page.locator("#view-overview")).to_be_hidden()
                await expect(page.locator("#inspect")).to_be_visible()
                await expect(page.locator(".overview-table th")).to_have_count(11)
                await expect(page.locator("#overview-body tr")).to_have_count(2)
                await expect(page.locator('[id="site-status-hdarea.club"]')).to_have_text("签到失败")
                await expect(page.locator('[id="refresh-status-hdarea.club"]')).to_have_text("已刷新")
                await expect(page.locator("#refresh-count")).to_have_text("2 / 2")
                await expect(page.locator("#signin-failure-count")).to_have_text("2")
                await expect(page.locator("#refresh-failure-count")).to_have_text("0")
                await capture("maintenance")
                sort = page.locator('th[data-sort-key="bonus"] button')
                await sort.click()
                assert await page.locator("#overview-body tr").first.get_attribute("data-site-id") == "hdarea.club"
                await sort.click()
                assert await page.locator("#overview-body tr").first.get_attribute("data-site-id") == "audiences.me"
                await page.get_by_role("link", name="定时任务", exact=True).click()
                await expect(page.locator("#view-periodic")).to_be_visible()
                await page.get_by_role("link", name="PT站点", exact=True).click()
                await expect(page.locator("#view-overview")).to_be_visible()
                await page.get_by_role("link", name="站点维护", exact=True).click()
                await expect(page.locator("#overview-body tr")).to_have_count(2)
                await page.locator('.brand').click()
                await expect(page.locator("#view-dashboard")).to_be_visible()
                await expect(page.locator("#home-refresh")).to_have_text("2 / 2")
            else:
                await page.get_by_role("link", name="站点设置", exact=True).click()
                await expect(page.locator("#view-site-settings")).to_be_visible()
                await capture("site-settings")
                setting = page.locator('[id="refresh-only-audiences.me"]')
                await expect(setting).not_to_be_checked()
                await setting.check()
                await expect(setting).to_be_checked()
                await page.reload()
                await expect(setting).to_be_checked()
                assert await worker.evaluate("async () => (await readState('audiences.me')).sites['audiences.me'].refreshOnly")
            assert not errors
            assert not any(tab.url.startswith("https://") for tab in context.pages)
        finally:
            await context.close()
