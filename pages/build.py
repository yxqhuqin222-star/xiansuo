"""Build GitHub Pages assets, including optional local snapshots."""
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

from add_trend_page import add_trend_page

root = Path(__file__).resolve().parent.parent
output = root / 'site-dist'
if output.exists():
    raise SystemExit('site-dist 已存在，请先移走该目录，避免覆盖文件')
output.mkdir()
runtime = output / 'runtime'
runtime.mkdir()
(output / 'python').mkdir()
for name in ('pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'):
    shutil.copy2(root / 'node_modules' / 'pyodide' / name, runtime / name)
lock = json.loads((runtime / 'pyodide-lock.json').read_text())['packages']['sqlite3']
url = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/' + lock['file_name']
with urllib.request.urlopen(url, timeout=60) as response:
    sqlite = response.read()
if hashlib.sha256(sqlite).hexdigest() != lock['sha256']:
    raise SystemExit('sqlite3 组件校验失败')
(runtime / lock['file_name']).write_bytes(sqlite)
with tempfile.TemporaryDirectory() as temp:
    subprocess.run([sys.executable, '-m', 'pip', 'download', '--disable-pip-version-check', '--only-binary=:all:', '--dest', temp, 'openpyxl==3.1.5', 'et_xmlfile==2.0.0'], check=True)
    for prefix, destination in [('openpyxl-', 'openpyxl.whl'), ('et_xmlfile-', 'et_xmlfile.whl')]:
        wheels = list(Path(temp).glob(prefix + '*.whl'))
        if len(wheels) != 1:
            raise SystemExit(f'无法定位 {prefix} 组件')
        shutil.copy2(wheels[0], runtime / destination)
for name in ('app.py', 'data_layer.py', 'anomaly.py'):
    shutil.copy2(root / name, output / 'python' / name)
shutil.copy2(root / 'pages/backend.py', output / 'python/backend.py')
for name in ('worker.js', 'client.js'):
    shutil.copy2(root / 'pages' / name, output / name)
for name in ('style.css', 'app.js', 'rate-monitor.js', 'xlsx-lite.js', 'favicon.ico'):
    shutil.copy2(root / 'web' / name, output / name)
shutil.copytree(root / 'web/fonts', output / 'fonts')
for name in ('ui.js', 'ui.css'):
    shutil.copy2(root / 'web/dist' / name, output / name)


def read_html(name, scripts):
    html = (root / 'web' / name).read_text()
    for asset in ('favicon.ico', 'style.css', 'ui.css', 'ui.js', *scripts):
        html = html.replace('"/' + asset + '"', '"./' + asset + '"')
    return html.replace('本地数据看板', '公开数据快照')


html = read_html('index.html', ('app.js', 'xlsx-lite.js'))
html = html.replace(
    '<!-- local module link -->',
    '<a class="secondary-button module-link" href="./rate-monitor.html">转率异常监控</a>',
)
html = html.replace('<script src="./app.js" defer></script>', '<script src="./client.js" defer></script><script src="./app.js" defer></script>')
html = html.replace('>更新数据</button>', '>刷新数据</button>')
(output / 'index.html').write_text(html)

rate_html = read_html('rate-monitor.html', ('rate-monitor.js', 'xlsx-lite.js'))
rate_html = rate_html.replace('<body>', '<body data-snapshot="./snapshot/rate-monitor.json">')
rate_html = rate_html.replace('href="/"', 'href="./"')
upload_start = rate_html.index('    <section class="filters" aria-labelledby="upload-title">')
upload_end = rate_html.index('    </section>', upload_start) + len('    </section>')
rate_html = rate_html[:upload_start] + rate_html[upload_end:]
rate_html = rate_html.replace(
    '<h1>转率异常监控</h1>',
    '<h1>转率异常监控</h1><p class="monitor-note" id="rate-snapshot-range"></p>',
)
rate_html = rate_html.replace('正在读取已导入数据…', '正在读取公开快照…')
(output / 'rate-monitor.html').write_text(rate_html)

js = (output / 'app.js').read_text()
js = js.replace('const form=document', 'const dashboardFetch=window.dashboardFetch;\nconst form=document', 1).replace("fetch('/api/", "dashboardFetch('/api/")
js = js.replace('loading||exporting||loadFailed', 'loading||exporting||loadFailed||!window.pagesDataReady')
js = js.replace('正在读取两份底表…', '正在加载公开数据…')
(output / 'app.js').write_text(js)
trend_snapshot = root / 'data/rate-trend.json'
if trend_snapshot.is_file():
    add_trend_page(output, trend_snapshot)
(output / '.nojekyll').write_text('')
print('Pages artifact built:', output)
