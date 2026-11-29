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
              const values={autoEnabled:false,sites:Object.fromEntries(sites.catalog.map(site=>[site.id,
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
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            await page.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html")
            await expect(page).to_have_title("NetSurf · PT站点")
            if flow == "overview":
                await expect(page.locator(".overview-table th")).to_have_count(11)
                await expect(page.locator("#overview-body tr")).to_have_count(2)
                await expect(page.locator('[id="site-status-hdarea.club"]')).to_have_text("签到失败")
                await expect(page.locator('[id="refresh-status-hdarea.club"]')).to_have_text("已刷新")
                await expect(page.locator("#refresh-count")).to_have_text("2 / 2")
                await expect(page.locator("#signin-failure-count")).to_have_text("2")
                await expect(page.locator("#refresh-failure-count")).to_have_text("0")
                sort = page.locator('th[data-sort-key="bonus"] button')
                await sort.click()
                assert await page.locator("#overview-body tr").first.get_attribute("data-site-id") == "hdarea.club"
                await sort.click()
                assert await page.locator("#overview-body tr").first.get_attribute("data-site-id") == "audiences.me"
                await page.get_by_role("link", name="定时任务", exact=True).click()
                await expect(page.locator("#view-periodic")).to_be_visible()
                await page.get_by_role("link", name="PT站点", exact=True).click()
                await expect(page.locator("#overview-body tr")).to_have_count(2)
            else:
                await page.get_by_role("link", name="站点管理", exact=True).click()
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
