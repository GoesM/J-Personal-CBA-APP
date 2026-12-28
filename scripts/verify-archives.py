"""Inspect installers without executing their contents or extracting arbitrary paths."""
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

dest, version, win, linux, apk = sys.argv[1:]

def require(test, message):
    if not test:
        raise ValueError(message)

def safe(names):
    for name in names:
        p = PurePosixPath(name.replace("\\", "/"))
        require(not p.is_absolute() and ".." not in p.parts, "Unsafe member")
        require(p.suffix not in {".jks",".keystore",".key",".dpapi",".p12",".pfx",".sqlite3"}, "Private file")
        require(not {"generations","backups","ai-chats","ai-settings.json","ai-usage.jsonl","storage-location.json"}.intersection(p.parts), "Personal file")

with zipfile.ZipFile(win) as z:
    safe(z.namelist())
    require("J人-记账APP.exe" in z.namelist(), "Missing Windows executable")
    Path(dest, "win.asar").write_bytes(z.read("resources/app.asar"))
    require(z.testzip() is None, "Invalid Windows archive")

with tarfile.open(linux, "r:gz") as t:
    safe(t.getnames())
    prefix = "J-Personal-CBA-" + version + "-linux-x64/"
    for name in ("j-personal-cba","chrome-sandbox","chrome_crashpad_handler"):
        require(t.getmember(prefix+name).mode & 0o111, "Missing Linux execute bit")
    Path(dest, "linux.asar").write_bytes(t.extractfile(prefix+"resources/app.asar").read())

with zipfile.ZipFile(apk) as z:
    safe(z.namelist())
    require(z.testzip() is None and "classes.dex" in z.namelist(), "Invalid APK")
    require(version.encode() in z.read("assets/src/bridge.js"), "APK version mismatch")
    require(b"agent-bundle.js" in z.read("assets/src/index.html"), "Missing AI bundle")
    for f in Path("src").glob("*"):
        if f.suffix in {".css",".js"} and not f.name.startswith("android-ai"):
            require(z.read("assets/"+f.as_posix()) == f.read_bytes(), "Stale Android resource: "+f.name)
