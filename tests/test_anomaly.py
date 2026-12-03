import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from anomaly import COUNTS, DIMENSIONS, compare, read_counts, save_counts
from pages.make_rate_snapshot import make_snapshot
from test_data_layer import book


class RateMonitorTests(unittest.TestCase):
    def test_public_snapshot_keeps_rank_without_source_counts(self):
        with tempfile.TemporaryDirectory() as directory:
            db = Path(directory) / 'rates.sqlite3'
            save_counts(db, {
                '2026-12-01': {('寒4期', '甲', 'act_A'): (100, 50, 10, 3)},
                '2026-12-02': {('寒4期', '甲', 'act_A'): (100, 50, 10, 1)},
            })
            snapshot = make_snapshot(db)

        self.assertEqual(snapshot['dates'], ['2026-12-02', '2026-12-01'])
        self.assertEqual(snapshot['reports']['2026-12-01']['declines'], [])
        report = snapshot['reports']['2026-12-02']
        self.assertEqual(report['batch_names'], ['act_A'])
        item = next(row for row in report['declines'] if row['metric'] == '接通转化率')
        self.assertEqual((item['current_pct'], item['baseline_pct'], item['drop']), (2, 6, 4))
        rate_item = next(row for row in report['rate_rows'] if row['metric'] == '接通转化率')
        self.assertEqual((rate_item['current_pct'], rate_item['baseline_pct'], rate_item['drop']), (2, 6, 4))
        self.assertEqual(set(item), {
            'batch', 'pool', 'period', 'date', 'metric', 'comparison',
            'drop', 'relative_drop', 'current_pct', 'baseline_pct',
        })
        self.assertEqual(set(rate_item), set(item))

    def test_rate_rows_include_equal_and_increased_rates_without_marking_them_as_declines(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'rates.sqlite3'
            save_counts(path, {
                '2026-12-01': {
                    ('寒4期', '甲', 'same'): (100, 50, 25, 10),
                    ('寒4期', '甲', 'up'): (100, 50, 25, 10),
                    ('寒4期', '甲', 'down'): (100, 50, 25, 10),
                },
                '2026-12-02': {
                    ('寒4期', '甲', 'same'): (100, 50, 25, 10),
                    ('寒4期', '甲', 'up'): (100, 60, 30, 12),
                    ('寒4期', '甲', 'down'): (100, 40, 20, 8),
                },
            })
            report = compare(path, '')

        rows = [row for row in report['rate_rows']
                if row['comparison'] == '昨天' and row['metric'] == 'AI接通率']
        self.assertEqual({row['batch'] for row in rows}, {'same', 'up', 'down'})
        self.assertEqual({row['batch'] for row in report['declines'] if row['metric'] == 'AI接通率'}, {'down'})
        self.assertEqual({row['batch']: row['drop'] for row in rows}, {'same': 0, 'up': -10, 'down': 10})

    def test_compares_same_pool_and_batch_using_totals_across_departments(self):
        rows = [
            ['20261125', '小学', '一年级', '甲', '寒4期', 'A', 100, 60, 30, 18],
            ['20261201', '小学', '一年级', '甲', '寒4期', 'A', 100, 50, 25, 10],
            ['20261201', '小学', '一年级', '甲', '寒4期', 'B', 100, 15, 4, 0],
            ['20261202', '小学', '一年级', '甲', '寒4期', 'A', 90, 30, 10, 2],
            ['20261202', '初中', '七年级', '甲', '寒4期', 'A', 10, 10, 2, 1],
            ['20261202', '初中', '七年级', '乙', '寒4期', 'A', 100, 90, 80, 70],
            ['20261202', '初中', '七年级', '乙', '寒4期', 'C', 100, 10, 1, 0],
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'rates.sqlite3'
            columns = [*DIMENSIONS, *COUNTS]
            save_counts(path, read_counts(book(columns, rows[:3])))
            save_counts(path, read_counts(book(columns, rows[3:])))
            report = compare(path, '')
            self.assertEqual(report['date'], '2026-12-02')
            self.assertEqual(report['pools'], ['乙', '甲'])
            self.assertEqual([item['date'] for item in report['comparisons']], ['2026-12-01', '2026-11-25'])
            self.assertEqual([item['matched'] for item in report['comparisons']], [1, 1])
            self.assertEqual(len(report['declines']), 8)
            self.assertEqual({item['batch'] for item in report['declines']}, {'A'})
            self.assertEqual({item['pool'] for item in report['declines']}, {'甲'})
            self.assertEqual(report['comparisons'][0]['by_pool']['乙']['matched'], 0)
            self.assertEqual(report['comparisons'][0]['by_pool']['甲']['comparable']['接通转化率'], 1)
            self.assertEqual([item['drop'] for item in report['declines']],
                             sorted([item['drop'] for item in report['declines']], reverse=True))
            rates = {item['metric']: item for item in report['declines'] if item['comparison'] == '昨天'}
            self.assertEqual(rates['AI接通率']['current'], [40, 100])
            self.assertEqual(rates['接通转化率']['current'], [3, 40])
            self.assertEqual(rates['转接率']['current'], [12, 40])
            self.assertEqual(rates['转接转化率']['current'], [3, 12])

    def test_same_day_retry_conflict_and_missing_baseline(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'rates.sqlite3'
            first = {'2026-12-02': {('', '甲', 'A'): (100, 0, 0, 0)}}
            self.assertEqual(save_counts(path, first)['added'], ['2026-12-02'])
            self.assertEqual(save_counts(path, first)['existing'], ['2026-12-02'])
            with self.assertRaisesRegex(ValueError, '已有不同数据'):
                save_counts(path, {
                    '2026-11-25': first['2026-12-02'], '2026-12-02': {('', '甲', 'A'): (120, 0, 0, 0)},
                })
            with self.assertRaisesRegex(ValueError, '已有不同数据'):
                save_counts(path, {'2026-12-02': {('', '乙', 'A'): (100, 0, 0, 0)}})
            self.assertEqual(compare(path, '')['dates'], ['2026-12-02'])
            save_counts(path, {'2026-12-03': first['2026-12-02']})
            report = compare(path, '')
            self.assertEqual(report['declines'], [])
            self.assertEqual(list(report['comparisons'][0]['comparable'].values()), [1, 0, 0, 0])
            self.assertEqual(report['comparisons'][1]['batches'], 0)

    def test_backfills_legacy_dates_only_when_batch_totals_match(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'rates.sqlite3'
            with closing(sqlite3.connect(path)) as db, db:
                db.execute('''CREATE TABLE daily_batches (
                    day TEXT, batch TEXT, leads INTEGER, ai INTEGER, human INTEGER, examples INTEGER,
                    PRIMARY KEY (day, batch)
                )''')
                db.executemany('INSERT INTO daily_batches VALUES (?, ?, ?, ?, ?, ?)', [
                    ('2026-12-01', 'A', 100, 50, 25, 10),
                    ('2026-12-02', 'A', 100, 50, 25, 5),
                ])

            baseline = {'2026-12-01': {('', '甲', 'A'): (100, 50, 25, 10)}}
            current = {'2026-12-02': {('', '甲', 'A'): (100, 50, 25, 5)}}
            self.assertEqual(compare(path, '')['declines'][0]['pool'], '')
            self.assertEqual(save_counts(path, current)['backfilled'], ['2026-12-02'])
            self.assertEqual(compare(path, '')['comparisons'][0]['by_pool'], {})
            self.assertEqual(compare(path, '')['declines'][0]['pool'], '')
            with self.assertRaisesRegex(ValueError, '已有不同数据'):
                save_counts(path, {'2026-12-01': {('', '甲', 'A'): (100, 50, 25, 9)}})
            self.assertEqual(compare(path, '')['comparisons'][0]['by_pool'], {})
            self.assertEqual(save_counts(path, baseline)['backfilled'], ['2026-12-01'])
            report = compare(path, '')
            self.assertEqual(report['pools'], ['甲'])
            self.assertEqual({item['pool'] for item in report['declines']}, {'甲'})
            self.assertEqual(report['comparisons'][0]['by_pool']['甲']['matched'], 1)
            self.assertEqual(save_counts(path, current)['existing'], ['2026-12-02'])

    def test_reads_named_period_and_replaces_matching_legacy_totals(self):
        columns = ['日期', '学部', '年级', '外呼池', '流量期次', '批次', '流量期次_学部', *COUNTS]
        prefix = ['20261201', '小学', '一年级', '甲', '其它期次', 'act_A']
        rows = [prefix + ['寒4期', 60, 30, 15, 6], prefix + ['寒5期', 40, 20, 10, 4]]
        totals = read_counts(book(columns, rows))
        day = '2026-12-01'
        self.assertEqual(set(totals[day]), {('寒4期', '甲', 'act_A'), ('寒5期', '甲', 'act_A')})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'rates.sqlite3'
            save_counts(path, {day: {('', '甲', 'act_A'): (100, 50, 25, 10)}})
            with self.assertRaisesRegex(ValueError, '已有不同数据'):
                save_counts(path, {day: {('寒4期', '甲', 'act_A'): (100, 50, 25, 9)}})
            self.assertEqual(compare(path, '')['periods'], [])
            self.assertEqual(save_counts(path, totals)['replaced'], [day])
            self.assertEqual(save_counts(path, totals)['existing'], [day])
            save_counts(path, {'2026-12-02': {
                ('寒4期', '甲', 'act_A'): (60, 30, 15, 3),
                ('寒5期', '甲', 'act_A'): (40, 20, 10, 6),
            }})
            report = compare(path, '')
            self.assertEqual(report['periods'], ['寒4期', '寒5期'])
            self.assertEqual(report['batch_names'], ['act_A'])
            declines = [row for row in report['declines'] if row['metric'] == '接通转化率']
            self.assertEqual([(row['date'], row['period']) for row in declines], [('2026-12-02', '寒4期')])

    def test_rejects_missing_counts_and_duplicate_source_rows(self):
        row = ['20261202', '小学', '一年级', '甲', '寒4期', 'A', 10, 6, 3, 1]
        columns = [*DIMENSIONS, *COUNTS]
        with self.assertRaisesRegex(ValueError, '缺少或重复字段'):
            read_counts(book(columns[:-1], [row[:-1]]))
        with self.assertRaisesRegex(ValueError, '组合重复'):
            read_counts(book(columns, [row, row]))
