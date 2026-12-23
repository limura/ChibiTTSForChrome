"""標準音声を含む Chrome Web Store 用 ZIP を生成する。"""

import argparse
import json
import os
import posixpath
from urllib.parse import urlsplit
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile
from zipfile import ZIP_STORED, ZipFile, ZipInfo


COMMON_FILES = (
    "manifest.json", "background.js", "contentScript.js", "options.html", "options.js",
    "chibiManagementTransport.mjs", "chibiOptions.mjs",
    *[f"_locales/{locale}/messages.json" for locale in ("en", "ja", "zh_CN", "zh_TW")],
)

PRODUCT_FILES = {
    "TabSpeech": (
        "popup.html", "popup.js", "speechSynthesis.html", "speechSynthesis.js",
        *[f"icon/TabSpeechIcon{size}.png" for size in (16, 19, 48, 128)],
    ),
    "CaptionSpeaker": (
        "chibiOffscreen.html", "chibiOffscreen.mjs",
        *[f"icon/Icon{size}.png" for size in (16, 19, 24, 32, 48, 128)],
        *[f"icon/IconDark{size}.png" for size in (19, 24, 32)],
    ),
}

CHIBI_FILES = (
    "index.html", "index.mjs", "style.css", "transport.mjs", "LICENSE.txt",
    "THIRD_PARTY_NOTICES.txt", "runtime/LICENSE", "lexibit-enabled.mjs", "catalog-config.mjs",
    *[f"src/{module}.mjs" for module in (
        "gguf", "import-model", "model-store", "options-panel",
        "playback", "resolve-voice", "synthesis-worker", "speech-recovery", "text-chunks", "catalog", "catalog-panel", "voice-options",
    )],
    *[f"runtime/js/{module}" for module in (
        "catalog.mjs", "fetch.mjs", "frontend.js", "layer1.mjs", "load.mjs", "tts.mjs", "yomi.mjs",
    )],
    *[f"runtime/dist/{model}/web/{variant}/chibi_{model}{suffix}"
      for model in ("tts", "yomi") for variant in ("simd", "relaxed")
      for suffix in (".js", "_bg.wasm")],
    "models/chibi-tts/chibi-runtime/chibi-tts-int4.gguf",
    "models/chibi-yomi/chibi-runtime/chibi-yomi-int4.gguf",
    "models/chibi-yomi/words.tsv",
)


def make_zip(repo, output_directory):
    products = [name for name in PRODUCT_FILES if (repo / name / "manifest.json").is_file()]
    if len(products) != 1:
        raise ValueError("TabSpeech または CaptionSpeaker のリポジトリを指定してください。")
    product = products[0]
    extension = repo / product
    manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8-sig"))
    version = manifest["version"]
    if manifest["name"] != product or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2}", version):
        raise ValueError("manifest.json の拡張名またはバージョンを確認してください。")

    builder = Path(__file__).with_name("build.mjs")
    subprocess.run(["node", str(builder), "--" + product.lower(), str(extension)], check=True)
    paths = {name: extension / name for name in (*COMMON_FILES, *PRODUCT_FILES[product])}
    paths.update({f"chibi/{name}": extension / "chibi" / name for name in CHIBI_FILES})
    paths.update({
        f"chibi/{name}": extension / "chibi" / name
        for name in (
            "src/lexibit-data.mjs", "src/lexibit-store.mjs",
            "src/lexibit-reader.mjs", "src/lexibit-options.mjs",
            "lexibit/lexibit.mjs", "lexibit/bridge.mjs", "lexibit/lexibit.wasm",
            "lexibit/LICENSE", "lexibit/NOTICE.txt", "lexibit/ATTRIBUTION.txt",
        )
    })
    paths["LICENSE.txt"] = repo / "LICENSE.txt"
    # 公開カタログは CORS に対応しているため、Chromeの必須ホスト権限を増やさない。
    test_url = os.environ.get("CHIBI_CATALOG_TEST_URL")
    if test_url:
        host_permissions = manifest.setdefault("host_permissions", [])
        parsed = urlsplit(test_url)
        # build.mjs has already validated this override as a private LAN endpoint.
        test_permission = f"{parsed.scheme}://{parsed.hostname}/*"
        if test_permission not in host_permissions:
            host_permissions.append(test_permission)
    for source in paths.values():
        if not source.is_file():
            raise FileNotFoundError(f"配布に必要なファイルがありません: {source}")

    # 共通chibi資材のローカルESモジュール参照が欠落すると実機で読み込みに失敗する。
    imports = re.compile(r'''(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)["'](\.{1,2}/[^"']+)["']''')
    for name, source in paths.items():
        if source.suffix not in (".js", ".mjs"):
            continue
        for relative in imports.findall(source.read_text(encoding="utf-8")):
            target_module = posixpath.normpath(posixpath.join(posixpath.dirname(name), relative))
            if target_module.startswith("chibi/") and not target_module.startswith("chibi/safari/") and target_module.endswith((".js", ".mjs")) and target_module not in paths:
                raise FileNotFoundError(f"配布物にモジュールがありません: {name} -> {target_module}")

    output_directory.mkdir(parents=True, exist_ok=True)
    target = output_directory / f"{product}-{version}.zip"
    with NamedTemporaryFile(dir=output_directory, suffix=".zip.tmp", delete=False) as stream:
        temporary = Path(stream.name)
    try:
        with ZipFile(temporary, "w") as archive:
            for name, source in sorted(paths.items()):
                data = (json.dumps(manifest, ensure_ascii=False, indent=2)+"\n").encode("utf-8") if name == "manifest.json" else source.read_bytes()
                if source.suffix not in {".gguf", ".wasm", ".png", ".tsv"}:
                    data = data.replace(b"\r\n", b"\n")
                # 日時・属性・順序を固定し、圧縮ライブラリの差も避ける。
                entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, data, compress_type=ZIP_STORED)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path)
    parser.add_argument("--output", type=Path, help="省略時は拡張のリポジトリ直下に作成")
    args = parser.parse_args()
    repository = args.repository.resolve()
    print(make_zip(repository, args.output or repository))
