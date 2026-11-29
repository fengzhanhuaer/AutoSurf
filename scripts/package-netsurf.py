"""Build a reproducible NetSurf runtime ZIP without local data or tests."""

import argparse
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


RUNTIME_FILES = (
    "README.md", "manifest.json", "background.js", "backup.js", "captcha-background.js",
    "catalog.js", "content.js", "credential-store.js", "dashboard.css", "dashboard.html", "dashboard.js",
    "freefarm.js", "hdsky.js", "ocr-core.js", "ocr.html", "ocr.js", "opencd.js",
    "periodic-background.js", "periodic-dashboard.js", "periodic.js", "piggo.js",
    "profile-api.js", "pt52.js", "ptsbao.js", "resource-search.js", "resource-search-dashboard.js", "site-rules.js", "sites.js", "zhuque-observer.js",
    "vendor/ocr/LICENSE-ddddocr", "vendor/ocr/LICENSE-onnxruntime", "vendor/ocr/README.md",
    "vendor/ocr/ThirdPartyNotices.txt", "vendor/ocr/charset.json", "vendor/ocr/common_old.onnx",
    "vendor/ocr/ort-wasm-simd-threaded.mjs", "vendor/ocr/ort-wasm-simd-threaded.wasm",
    "vendor/ocr/ort.wasm.min.js",
    "webdav-backup.js", "webdav-dashboard.js",
    "native/install-webdav-host.ps1", "native/WebDavHost.cs",
)


def package(source: Path, output: Path, tag: str | None = None) -> Path:
    source = source.resolve()
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    if not re.fullmatch(r"\d+(?:\.\d+){1,3}", version):
        raise ValueError("Invalid extension version")
    if tag is not None and tag != f"netsurf-v{version}":
        raise ValueError("Release tag does not match manifest version")
    for name in RUNTIME_FILES:
        path = source / name
        if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(source):
            raise ValueError(f"Missing or unsafe runtime file: {name}")
    references = [manifest["background"]["service_worker"]]
    references += [name for script in manifest.get("content_scripts", []) for name in script.get("js", []) + script.get("css", [])]
    for name in references:
        if name not in RUNTIME_FILES:
            raise ValueError(f"Manifest runtime file is not packaged: {name}")
    output = output.resolve()
    if output.is_relative_to(source):
        raise ValueError("Package output must be outside the extension directory")
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f"netsurf-{version}.zip"
    with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as bundle:
        for name in sorted(RUNTIME_FILES):
            info = ZipInfo(f"netsurf/{name}", date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, (source / name).read_bytes())
    with archive.open("rb") as archive_file:
        digest = hashlib.file_digest(archive_file, "sha256").hexdigest()
    (output / "SHA256SUMS.txt").write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
    return archive


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("dist"))
    parser.add_argument("--tag")
    args = parser.parse_args()
    print(package(Path(__file__).resolve().parents[1] / "extensions" / "netsurf", args.output, args.tag))
