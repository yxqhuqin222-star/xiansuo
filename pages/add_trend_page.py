"""Install the trend page and its snapshot into a Pages checkout or build."""
import argparse
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MONITOR_LINK = '<a class="secondary-button module-link" href="./rate-monitor.html">转率异常监控</a>'
TREND_LINK = '<a class="secondary-button module-link" href="./rate-trend.html">转率趋势</a>'


def add_trend_page(output, snapshot):
    index = output / 'index.html'
    home = index.read_text()
    if MONITOR_LINK not in home:
        raise ValueError('Pages 首页缺少转率异常监控入口')

    html = (ROOT / 'web/rate-trend.html').read_text()
    for asset in ('favicon.ico', 'ui.css', 'style.css', 'rate-trend.css', 'ui.js', 'rate-trend.js', 'xlsx-lite.js'):
        html = html.replace(f'"/{asset}"', f'"./{asset}"')
    html = html.replace('href="/"', 'href="./"')
    html = html.replace('本地数据看板', '公开数据快照')
    html = html.replace('"/rate-trend.json"', '"./snapshot/rate-trend.json"')
    (output / 'snapshot').mkdir(exist_ok=True)
    shutil.copy2(snapshot, output / 'snapshot/rate-trend.json')
    for asset in ('rate-trend.css', 'rate-trend.js', 'xlsx-lite.js'):
        shutil.copy2(ROOT / 'web' / asset, output / asset)
    (output / 'rate-trend.html').write_text(html)
    if TREND_LINK not in home:
        index.write_text(home.replace(MONITOR_LINK, MONITOR_LINK + '\n    ' + TREND_LINK, 1))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--snapshot', type=Path, default=ROOT / 'data/rate-trend.json')
    args = parser.parse_args()
    add_trend_page(args.output, args.snapshot)
