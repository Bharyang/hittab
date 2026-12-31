# mac-crashes.py: says why HitTab crashed on this Mac, from the reports the system keeps. It leaves out who signed the app.
import glob, json, os, sys

crashes = 0
folders = [os.path.expanduser("~/Library/Logs/DiagnosticReports"), "/Library/Logs/DiagnosticReports"]
for path in sorted(p for folder in folders for p in glob.glob(folder + "/*.ips")):
    head, _, body = open(path, errors="replace").read().partition("\n")
    if "hittab" not in body.lower():
        continue
    crashes += 1
    head, report = json.loads(head), json.loads(body)
    print("CRASH", report.get("procName"), head.get("app_version"), "started", report.get("procLaunch"), "crashed", report.get("captureTime"))
    print("  path", report.get("procPath"), "parent", report.get("parentProc"))
    print("  exception", json.dumps(report.get("exception")), "ended", json.dumps(report.get("termination")))
    print("  said", json.dumps(report.get("asi")), json.dumps(report.get("ktriageinfo")))
    images = report.get("usedImages", [])
    threads = sorted(report.get("threads", []), key=lambda thread: not thread.get("triggered"))
    if report.get("lastExceptionBacktrace"):
        threads.insert(0, {"name": "raised here", "triggered": True, "frames": report["lastExceptionBacktrace"]})
    for thread in threads:
        print("  thread", thread.get("name"), thread.get("queue"), "CRASHED" if thread.get("triggered") else "")
        for frame in thread.get("frames", [])[:70 if thread.get("triggered") else 8]:
            image = images[frame["imageIndex"]].get("name") if frame.get("imageIndex", -1) < len(images) else None
            print("   ", image, hex(frame.get("imageOffset", 0)), frame.get("symbol"), frame.get("symbolLocation"))
print("crashes:", crashes)
sys.exit(1 if crashes else 0)
