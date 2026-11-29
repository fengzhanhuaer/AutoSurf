from pathlib import Path
import json
import shutil
from urllib.parse import urlsplit

import pytest
from playwright.async_api import async_playwright


@pytest.mark.asyncio
@pytest.mark.parametrize("account", ["own", "ambiguous", "external", "redirect", "missing"])
async def test_hdarea_own_profile_refresh(tmp_path, account):
    source = Path(__file__).resolve().parents[1]
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("tests", "__pycache__", "hdarea-diagnostic*"))
    manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))
    manifest["host_permissions"] = ["https://*/*"]
    (extension / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    link = '<a href="userdetails.php?id=42">fixture</a>'
    if account == "ambiguous":
        link += '<a href="userdetails.php?id=99">other</a>'
    elif account == "external":
        link = '<a href="https://other.invalid/userdetails.php?id=42">other</a>'
    header = f'''<meta charset="utf-8"><table><tr><td class="bottom12"><span class="medium">
      欢迎回来, <span class="nowrap">{link}</span> <span id="sign_in_done">[已签到]</span>
      分享率：1,007.406 上传量：17.279 TB 下载量：17.56 GB
      </span></td></tr></table><a href="userdetails.php?id=99">forum user</a>
      <p>如果您确系正常做种，怀疑因客户端异常配置或网络故障产生误判，请前往本站官方申诉通道。</p>'''
    details = header + '''<table><tr><td>传输</td><td><table>
      <tr><td><strong>分享率</strong>: 1,007.405（实际分享率：9.123）</td></tr>
      <tr><td><strong>上传量</strong>: 17.279 TB</td><td><strong>下载量</strong>: 17.56 GB</td></tr>
      <tr><td>实际上传量: 1 TB</td><td>实际下载量: 2 GB</td></tr></table></td></tr>
      <tr><td>等级</td><td><img alt="Power User" title="Power User"></td></tr>
      <tr><td>魔力值</td><td>11495617.5</td></tr></table>'''
    requests = []
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            async def respond(route):
                request = route.request
                url = urlsplit(request.url)
                requests.append((request.method, url.path, url.query))
                assert request.method == "GET" and url.path in ("/index.php", "/userdetails.php", "/login.php")
                if url.path == "/userdetails.php":
                    assert url.query == "id=42"
                    if account == "redirect":
                        await route.fulfill(status=302, headers={"location": "/login.php"})
                        return
                page = details if url.path == "/userdetails.php" and account != "missing" else header
                if url.path == "/login.php":
                    page = '<form><input type="password"></form><p>请先登录</p>'
                await route.fulfill(content_type="text/html; charset=utf-8", body=page)

            await context.route("https://hdarea.club/**", respond)
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker")
            await worker.evaluate('''async () => {
                await chrome.storage.local.set({autoEnabled:false, scheduleConfig:{timeout:20},
                  sites:Object.fromEntries(sites.catalog.map(s=>[s.id,{enabled:s.id==='hdarea.club'}])),
                  'verifiedDay:hdarea.club':today(),
                  'lastResult:hdarea.club':{status:'already_done',verified:true,confirmedDay:today(),
                    signinState:{status:'already_done',verified:true,confirmedDay:today()},profile:{seedingPoints:'123.4'}}});
                await reschedule();
            }''')
            await worker.evaluate("async () => await actionQueue")
            result = await worker.evaluate("async () => await inspectSite('hdarea.club',true)")
            assert result["refreshState"]["status"] == "success", result
            assert result["signinState"]["status"] == "already_done"
            assert result["profile"]["seedingPoints"] == "123.4"
            assert result["profile"]["uploaded"] == "17.279 TB"
            assert result["profile"]["downloaded"] == "17.56 GB"
            if account == "own":
                assert result["profile"]["level"] == "Power User"
                assert result["profile"]["bonus"] == "11495617.5"
                assert result["profile"]["ratio"] == "1,007.405"
            else:
                assert not result["profile"]["level"]
                assert not result["profile"]["bonus"]
                assert result["profile"]["ratio"] == "1,007.406"
            detail_requests = [r for r in requests if r[1] == "/userdetails.php"]
            assert bool(detail_requests) == (account not in ("ambiguous", "external"))
            assert all(r[0] == "GET" for r in requests)
            assert len(context.pages) == 1
        finally:
            await context.close()
