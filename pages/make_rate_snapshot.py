"""Export the public fields of the local rate monitor."""
import argparse
import json
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from anomaly import compare


def make_snapshot(database):
    with tempfile.TemporaryDirectory() as directory:
        copy = Path(directory) / 'rates.sqlite3'
        with (
            closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as source,
            closing(sqlite3.connect(copy)) as backup,
        ):
            source.backup(backup)
        latest = compare(copy, '')
        dates = latest['dates']
        if not dates:
            raise ValueError('本地没有可发布的转率异常监控数据')
        reports = {}
        for day in dates:
            report = latest if day == latest['date'] else compare(copy, day)
            published = {field: report[field] for field in (
                'date', 'metrics', 'pools', 'periods', 'batch_names', 'comparisons',
            )}
            published['declines'] = []
            for row in report['declines']:
                item = {field: row[field] for field in (
                    'batch', 'pool', 'period', 'date', 'metric', 'comparison', 'drop', 'relative_drop',
                )}
                for field in ('current', 'baseline'):
                    numerator, denominator = row[field]
                    item[field + '_pct'] = numerator * 100 / denominator
                published['declines'].append(item)
            published['rate_rows'] = []
            for row in report['rate_rows']:
                item = {field: row[field] for field in (
                    'batch', 'pool', 'period', 'date', 'metric', 'comparison', 'drop', 'relative_drop',
                )}
                for field in ('current', 'baseline'):
                    numerator, denominator = row[field]
                    item[field + '_pct'] = numerator * 100 / denominator
                published['rate_rows'].append(item)
            reports[day] = published
    return {'dates': dates, 'reports': reports}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--confirm-public', action='store_true')
    parser.add_argument('--database', type=Path, default=ROOT / 'data/rate-monitor.sqlite3')
    parser.add_argument('--output', type=Path, default=ROOT / 'site-dist/snapshot/rate-monitor.json')
    args = parser.parse_args()
    if not args.confirm_public:
        parser.error('此操作生成公开数据，必须明确指定 --confirm-public')
    if not args.database.is_file():
        parser.error('本地转率异常监控数据库不存在，请先上传底表')
    snapshot = make_snapshot(args.database)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x', encoding='utf-8') as file:
        json.dump(snapshot, file, ensure_ascii=False, separators=(',', ':'))
    print('转率异常监控公开快照已生成，包含', len(snapshot['dates']), '天')


if __name__ == '__main__':
    main()
