"""Local fake-LMS preview for a staged SCORM package.

Serves the package directory and exposes /preview — a harness page that
installs both SCORM APIs (1.2 `API` and 2004 `API_1484_11`) in the parent
window, loads the course in an iframe, logs every SCORM call, and persists CMI
data in localStorage so suspend/resume can be tested across reloads.

Usage:
    python preview.py <package-dir> [--port 8765] [--no-browser]
"""
import argparse
import functools
import http.server
import os
import webbrowser

HARNESS = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>SCORM Preview</title>
<style>
 body{margin:0;font-family:Consolas,monospace;display:flex;flex-direction:column;height:100vh}
 #bar{background:#222;color:#eee;padding:8px 14px;font-size:13px;display:flex;gap:14px;align-items:center}
 #bar b{color:#f66}
 #bar button{font:inherit;padding:3px 10px;cursor:pointer}
 #frame{flex:1;border:0;width:100%}
 #log{height:200px;overflow-y:auto;background:#111;color:#8f8;font-size:11px;
      padding:6px 10px;white-space:pre-wrap;border-top:2px solid #444}
 .err{color:#f88}.st{color:#8cf}
</style></head><body>
<div id="bar"><b>SCORM PREVIEW</b><span id="ver"></span>
 <button onclick="dumpCmi()">Dump CMI</button>
 <button onclick="resetAttempt()">Reset attempt</button>
 <span style="flex:1"></span><span>data persists in localStorage &rarr; reload to test resume</span>
</div>
<iframe id="frame" src="index.html"></iframe>
<div id="log"></div>
<script>
var KEY="scorm-preview-cmi";
var cmi=JSON.parse(localStorage.getItem(KEY)||"{}");
var initialized=false;
function logLine(cls,msg){
  var d=document.getElementById("log");
  var e=document.createElement("div");e.className=cls;e.textContent=msg;
  d.appendChild(e);d.scrollTop=d.scrollHeight;
}
function persist(){localStorage.setItem(KEY,JSON.stringify(cmi));}
function entryValue(k){ // resume if a suspend exists
  return cmi["cmi.suspend_data"]?(k==="1.2"?"resume":"resume"):(k==="1.2"?"ab-initio":"ab-initio");
}
function defaults(el){
  if(el==="cmi.core.entry"||el==="cmi.entry")return entryValue();
  if(el==="cmi.core.lesson_status")return "not attempted";
  if(el==="cmi.completion_status")return "unknown";
  if(el==="cmi.success_status")return "unknown";
  if(el==="cmi.core.student_name"||el==="cmi.learner_name")return "Learner, Test";
  if(el==="cmi.core.student_id"||el==="cmi.learner_id")return "TEST001";
  return "";
}
function makeApi(prefix,names){
  var api={};
  api[names.init]=function(){initialized=true;logLine("st",prefix+" Initialize");return "true";};
  api[names.term]=function(){initialized=false;persist();logLine("st",prefix+" Terminate");return "true";};
  api[names.get]=function(el){var v=(el in cmi)?cmi[el]:defaults(el);
    logLine("",prefix+" Get "+el+" -> "+JSON.stringify(v));return v;};
  api[names.set]=function(el,val){cmi[el]=String(val);
    logLine("",prefix+" Set "+el+" = "+JSON.stringify(String(val)));return "true";};
  api[names.commit]=function(){persist();logLine("st",prefix+" Commit (saved)");return "true";};
  api[names.err]=function(){return "0";};
  api[names.errStr]=function(){return "No error";};
  api[names.diag]=function(){return "";};
  return api;
}
window.API=makeApi("1.2",{init:"LMSInitialize",term:"LMSFinish",get:"LMSGetValue",
  set:"LMSSetValue",commit:"LMSCommit",err:"LMSGetLastError",
  errStr:"LMSGetErrorString",diag:"LMSGetDiagnostic"});
window.API_1484_11=makeApi("2004",{init:"Initialize",term:"Terminate",get:"GetValue",
  set:"SetValue",commit:"Commit",err:"GetLastError",
  errStr:"GetErrorString",diag:"GetDiagnostic"});
function dumpCmi(){logLine("st","CMI STATE:\\n"+JSON.stringify(cmi,null,2));}
function resetAttempt(){cmi={};persist();logLine("err","Attempt reset - reload the page.");}
document.getElementById("ver").textContent="both APIs installed (API + API_1484_11)";
</script></body></html>
"""


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.rstrip("/") == "/preview":
            body = HARNESS.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            super().do_GET()

    def log_message(self, fmt, *args):
        pass  # keep the console readable


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("package_dir")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    pkg = os.path.abspath(args.package_dir)
    if not os.path.isfile(os.path.join(pkg, "index.html")):
        raise SystemExit(f"No index.html in {pkg} — point me at the staged package dir.")
    handler = functools.partial(Handler, directory=pkg)
    url = f"http://localhost:{args.port}/preview"
    print(f"Serving {pkg}\nPreview at {url}  (Ctrl+C to stop)")
    if not args.no_browser:
        webbrowser.open(url)
    http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler).serve_forever()


if __name__ == "__main__":
    main()
