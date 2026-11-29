import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
from zipfile import ZipFile

import pytest
from playwright.async_api import async_playwright, expect


ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("package_netsurf", ROOT / "scripts" / "package-netsurf.py")
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)


def test_release_contains_only_runtime_and_keeps_models_licenses_and_checksums(tmp_path):
    source = tmp_path / "extension"
    shutil.copytree(ROOT / "extensions" / "netsurf", source, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    (source / "diagnostic.js").write_text("private diagnostic", encoding="utf-8")
    (source / "cookies.json").write_text("private cookies", encoding="utf-8")
    first = packager.package(source, tmp_path / "first")
    second = packager.package(source, tmp_path / "second")
    assert first.read_bytes() == second.read_bytes()
    with ZipFile(first) as archive:
        assert archive.testzip() is None
        assert set(archive.namelist()) == {f"netsurf/{name}" for name in packager.RUNTIME_FILES}
        for name in packager.RUNTIME_FILES:
            assert archive.read(f"netsurf/{name}") == (source / name).read_bytes()
    digest = hashlib.sha256(first.read_bytes()).hexdigest()
    assert (first.parent / "SHA256SUMS.txt").read_text().strip() == f"{digest}  {first.name}"


def test_release_rejects_wrong_tag_and_missing_model(tmp_path):
    source = tmp_path / "extension"
    shutil.copytree(ROOT / "extensions" / "netsurf", source, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    with pytest.raises(ValueError, match="tag"):
        packager.package(source, tmp_path / "dist", "netsurf-v0.0.0")
    (source / "vendor" / "ocr" / "common_old.onnx").unlink()
    with pytest.raises(ValueError, match="common_old.onnx"):
        packager.package(source, tmp_path / "dist")
    assert not (tmp_path / "dist").exists()


@pytest.mark.asyncio
async def test_release_archive_loads_as_an_extension(tmp_path):
    archive = packager.package(ROOT / "extensions" / "netsurf", tmp_path / "dist")
    with ZipFile(archive) as bundle:
        bundle.extractall(tmp_path / "unpacked")
    extension = tmp_path / "unpacked" / "netsurf"
    manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            str(tmp_path / "browser-profile"), channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else await context.wait_for_event("serviceworker")
            loaded = await worker.evaluate("""() => ({version:chrome.runtime.getManifest().version,
              sites:sites.catalog.length, captcha:typeof NetSurfCaptchaBackground.create,
              periodic:typeof NetSurfPeriodicBackground.create})""")
            assert loaded == {"version":manifest["version"], "sites":64, "captcha":"function", "periodic":"function"}
            page = await context.new_page()
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            await page.goto(f"chrome-extension://{worker.url.split('/')[2]}/dashboard.html")
            await page.wait_for_function("document.getElementById('page-title').textContent === 'Dashboard'")
            assert await page.evaluate("typeof NetSurfResourceSearch.parse") == "function"
            await page.get_by_role("link", name="搜索资源", exact=True).click()
            await expect(page.locator("#view-resources")).to_be_visible()
            assert not errors
        finally:
            await context.close()
