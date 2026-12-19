var c="tb-deepseek-key",m="https://api.deepseek.com/chat/completions";function _(){try{return localStorage.getItem(c)||null}catch{return null}}function S(t){try{return t?localStorage.setItem(c,t):localStorage.removeItem(c),!0}catch{return!1}}var x=t=>t.length>4?t.slice(-4):"****";async function p(t,s,e=45e3){try{let n=await fetch(m,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${s}`},body:t,signal:AbortSignal.timeout(e),credentials:"omit",referrerPolicy:"no-referrer"});return[n.status,await n.text()]}catch(n){return[n?.name==="TimeoutError"?-1:0,""]}}async function j(t){if(!t)return[!1,"There is no key saved yet."];let s=JSON.stringify({model:"deepseek-chat",messages:[{role:"user",content:"Reply with the word: ready"}],max_tokens:4,stream:!1}),[e]=await p(s,t,2e4);return e>=200&&e<300?[!0,"The key works. DeepSeek answered normally."]:e===401||e===403?[!1,"DeepSeek did not accept that key. Check you copied all of it, with no spaces at either end."]:e===402?[!1,"The key is valid, but the DeepSeek account has no credit left."]:e===429?[!1,"The key looks fine, but DeepSeek is busy right now. Try again in a minute."]:e===0?[!1,"DeepSeek could not be reached. This is usually the internet connection."]:e===-1?[!1,"DeepSeek took too long to answer."]:[!1,`DeepSeek returned an error (${e}).`]}var g=new URL("../vendor/pyodide/",import.meta.url).href,w={"app/keychain.py":`"""Stand-in on the author site: nothing is kept in a keychain."""
def available():
    return False
def load(account):
    return None
def save(account, secret):
    return False
def delete(account):
    return None
forget = delete
def hint(account):
    return ""
ACCOUNT_GITHUB = ACCOUNT_DEEPSEEK = ""
`},b=`
import base64, json, types, urllib.error, urllib.request
from app import session as S, console as C, llm

_sess = None
_net = {"key": None, "answers": {}, "pending": []}

class _Answer:
    def __init__(self, text):
        self._b = text.encode("utf-8")
    def __enter__(self):
        return self
    def __exit__(self, *a):
        return False
    def read(self, n=-1):
        return self._b if n is None or n < 0 else self._b[:n]

def _urlopen(req, timeout=None):
    body = req.data.decode("utf-8")
    got = _net["answers"].get(body)
    if got is None:
        _net["pending"].append(body)
        raise urllib.error.URLError("asked for in the browser")
    status, text = got
    if status == 0:
        raise urllib.error.URLError("offline")
    if status < 0:
        raise TimeoutError()
    if status >= 400:
        raise urllib.error.HTTPError(req.full_url, status, "", None, None)
    return _Answer(text)

llm.urllib = types.SimpleNamespace(error=urllib.error, request=types.SimpleNamespace(Request=urllib.request.Request, urlopen=_urlopen))
llm.load_key = lambda: _net["key"]

def analyse(snap_json, blobs_json, chapter, options_json, key, answers_json, collect):
    global _sess
    _net.update(key=key or None, answers={b: tuple(a) for b, a in json.loads(answers_json)}, pending=[])
    snap = json.loads(snap_json)
    store = {sha: base64.b64decode(b) for sha, b in json.loads(blobs_json).items()}
    def blob(sha):
        if sha not in store:
            raise KeyError("A file of the book could not be read just now.")
        return store[sha]
    _sess = S.DraftsSession(types.SimpleNamespace(), snap, blob)
    _sess.load_chapter(chapter)
    warnings, _, _ = _sess.preflight()
    findings, notes = _sess.run_analyses(json.loads(options_json))
    if collect and _net["pending"]:
        return json.dumps({"pending": list(dict.fromkeys(_net["pending"]))})
    return json.dumps({"findings": findings, "notes": notes, "warnings": warnings,
                       "glossary_path": _sess.glossary_path,
                       "concept_source": _sess.concept_source,
                       "concept_pages": len(_sess.pages)})

def changes(accepted_json, expand_json):
    preview, files = _sess.changes(json.loads(accepted_json), json.loads(expand_json))
    return json.dumps({"preview": preview,
                       "files": {p: b.decode("utf-8") for p, b in files.items()}})

def plan_suggestion(text, path, suggestion):
    plan = C.plan_in_text(text, path, suggestion)
    new_text, why = C.change_text(plan) if plan["can_apply"] else (None, plan["reason"])
    plan.pop("text", None)
    return json.dumps({**plan, "new_text": new_text, "why": why})
`,u=null;function f(t=()=>{}){return u??=(async()=>{t("Getting the checker ready. The first time takes a little while\u2026");let{loadPyodide:s}=await import(`${g}pyodide.mjs`),e=await s({indexURL:g}),n=await fetch(new URL("../py/manifest.json",import.meta.url)).then(r=>{if(!r.ok)throw new Error("The checker's files are missing from this site.");return r.json()});e.FS.mkdirTree("/converter/app"),await Promise.all(n.files.map(async r=>{let o=await fetch(new URL(`../py/${r}`,import.meta.url)).then(i=>{if(!i.ok)throw new Error(`The checker's file ${r} is missing from this site.`);return i.text()});e.FS.writeFile(`/converter/${r}`,o)}));for(let[r,o]of Object.entries(w))e.FS.writeFile(`/converter/${r}`,o);return e.FS.writeFile("/converter/webglue.py",b),await e.runPythonAsync("import sys; sys.path.insert(0, '/converter'); import webglue"),{py:e,glue:e.pyimport("webglue"),manifest:n}})().catch(s=>{throw u=null,s.userMessage??="The checker couldn't be started in this browser. Reload the page and try again.",s}),u}var k=t=>{let s="";for(let e=0;e<t.length;e+=32768)s+=String.fromCharCode(...t.subarray(e,e+32768));return btoa(s)};async function E(t,s,e,n,r=()=>{}){let{glue:o}=await f(r),i=JSON.stringify(Object.fromEntries(Object.entries(s).map(([l,a])=>[l,k(a)]))),d=n.use_deepseek||n.analyses.includes("format")?_():null,h=new Map;for(let l of[!0,!1]){let a=JSON.parse(o.analyse(JSON.stringify(t),i,e,JSON.stringify(n),d,JSON.stringify([...h]),l));if(!a.pending)return a;r("Asking DeepSeek. This can take up to a minute\u2026"),await Promise.all(a.pending.map(async y=>h.set(y,await p(y,d))))}}async function O(t,s){let{glue:e}=await f();return JSON.parse(e.changes(JSON.stringify(t),JSON.stringify(s)))}async function D(t,s,e,n){let{glue:r}=await f(n);return JSON.parse(r.plan_suggestion(t,s,e))}export{_ as a,S as b,x as c,j as d,f as e,E as f,O as g,D as h};
