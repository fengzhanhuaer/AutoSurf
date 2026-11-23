from pathlib import Path
import json
import shutil
from urllib.parse import urlsplit

import pytest
from playwright.async_api import async_playwright


@pytest.mark.asyncio
async def test_sunny_details_refresh_preserves_display_units_and_confirmed_attendance(tmp_path):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["https://*/*"]
    (extension / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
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
                assert request.method == "GET" and "attendance" not in path
                if path == "/api/auth/session":
                    await route.fulfill(json={"data": {"accessToken": "fixture-session"}})
                elif path == "/api/v1/user/details/info":
                    await route.fulfill(json={"data": {
                        "id": 42, "class": 1, "title": "", "uploaded": "7.10 GB",
                        "downloaded": "0.00 KB", "seed_bonus": 288929.25,
                        "seed_points": 38740.5, "ratio": 0,
                    }})
                else:
                    await route.fulfill(content_type="text/html", body="<h1>个人信息</h1>")

            await context.route("https://sunnypt.top/**", respond)
            await context.route("https://api.sunnypt.top/**", respond)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker")
            await worker.evaluate("""async () => {
                await chrome.storage.local.set({autoEnabled:false,
                  sites:Object.fromEntries(sites.catalog.map(s=>[s.id,{enabled:s.id==='sunnypt.top'}]))});
                await reschedule();
            }""")
            existing = await context.new_page()
            await existing.goto("https://sunnypt.top/user/details")
            await worker.evaluate("async () => await actionQueue")
            before = await worker.evaluate("""async () => {
                const result={status:'already_done',confirmedDay:sites.day(),
                  signinState:{status:'already_done',time:new Date().toISOString()}};
                await chrome.storage.local.set({[sites.key('lastResult','sunnypt.top')]:result});
                return result;
            }""")
            result = await worker.evaluate("async () => await inspectSite('sunnypt.top',true)")
            assert result["refreshState"]["status"] == "success", result
            assert result["profile"] == {
                "level": "海贼新人", "uploaded": "7.10 GB", "downloaded": "0.00 KB",
                "bonus": "288929.25", "seedingPoints": "38740.5", "ratio": "0",
            }
            assert result["signinState"] == before["signinState"]
            assert result["confirmedDay"] == before["confirmedDay"]
            assert existing.url == "https://sunnypt.top/user/details"
            assert ("GET", "/api/v1/user/details/info") in requests
            assert all(method == "GET" and "attendance" not in path for method, path in requests)
            assert "fixture-session" not in json.dumps(result)
        finally:
            await context.close()
