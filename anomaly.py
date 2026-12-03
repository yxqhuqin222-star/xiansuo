"""Import daily batch counts and compare the four outbound rates."""
import sqlite3
from collections import defaultdict
from contextlib import closing
from datetime import date, timedelta
from decimal import Decimal
from fractions import Fraction
from io import BytesIO

from openpyxl import load_workbook

from data_layer import ImportErrorDetail, clean, number, parse_date

DIMENSIONS = ('日期', '学部', '年级', '外呼池', '流量期次', '批次')
COUNTS = ('全量线索', 'AI接通数', '人工接通数', '例子数')
METRICS = {
    'AI接通率': (1, 0),
    '接通转化率': (3, 1),
    '转接率': (2, 1),
    '转接转化率': (3, 2),
}
COMPARISONS = {'昨天': 1, '上周同星期': 7}
PERIOD_ALIASES = ('流量期次_学部', '流量期次')
# 无表头底表的固定列序：日期、学部、年级、外呼池、流量期次、批次、全量线索、AI接通数、人工接通数、例子数
RAW_COLUMNS = (0, 1, 2, 3, 4, 5, 11, 13, 15, 18)
BATCH_SCHEMA = '''CREATE TABLE IF NOT EXISTS daily_batches (
    day TEXT NOT NULL, period TEXT NOT NULL DEFAULT '', batch TEXT NOT NULL,
    leads INTEGER NOT NULL, ai INTEGER NOT NULL, human INTEGER NOT NULL, examples INTEGER NOT NULL,
    PRIMARY KEY (day, period, batch)
)'''
POOL_SCHEMA = '''CREATE TABLE IF NOT EXISTS daily_pool_batches (
    day TEXT NOT NULL, period TEXT NOT NULL DEFAULT '', pool TEXT NOT NULL, batch TEXT NOT NULL,
    leads INTEGER NOT NULL, ai INTEGER NOT NULL, human INTEGER NOT NULL, examples INTEGER NOT NULL,
    PRIMARY KEY (day, period, pool, batch)
)'''


def _is_date(value):
    try:
        return parse_date(value) is not None
    except ImportErrorDetail:
        return False


def _header_columns(header):
    required = ('日期', '学部', '年级', '外呼池', '批次')
    for field in required:
        if header.count(field) != 1:
            raise ImportErrorDetail(f'表头缺少或重复字段「{field}」')
    for field in COUNTS:
        if header.count(field) != 1:
            raise ImportErrorDetail(f'表头缺少或重复字段「{field}」')
    period = None
    for alias in PERIOD_ALIASES:
        if header.count(alias) > 1:
            raise ImportErrorDetail(f'表头重复字段「{alias}」')
        if alias in header:
            period = header.index(alias)
            break
    positions = [header.index('日期'), header.index('学部'), header.index('年级'),
                 header.index('外呼池'), period, header.index('批次')]
    positions.extend(header.index(field) for field in COUNTS)
    return positions


def read_counts(content):
    try:
        workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
    except Exception as exc:
        raise ImportErrorDetail('无法读取 Excel 文件，请上传 .xlsx 文件') from exc
    try:
        if 'Sheet1' not in workbook.sheetnames:
            raise ImportErrorDetail('找不到 Sheet1 工作表')
        sheet = workbook['Sheet1']
        sheet.reset_dimensions()
        rows = iter(sheet.values)
        first = next(rows, ())
        header = [clean(value) for value in first]
        if '日期' in header:
            indexes = _header_columns(header)
            data_rows = enumerate(rows, 2)
        else:
            if not first or len(first) <= max(RAW_COLUMNS) or not _is_date(first[0]):
                raise ImportErrorDetail('表头缺少或重复字段「日期」')
            indexes = list(RAW_COLUMNS)
            data_rows = enumerate((first, *rows), 1)
        seen = set()
        totals = defaultdict(lambda: defaultdict(lambda: [0] * len(COUNTS)))
        for row_number, row in data_rows:
            values = [row[index] if index is not None and index < len(row) else None for index in indexes]
            if all(clean(value) is None for value in values):
                continue
            try:
                day = parse_date(values[0])
                dimensions = (day, clean(values[1]), clean(values[2]), clean(values[3]),
                              clean(values[4]) or '', clean(values[5]))
                if any(value is None for value in dimensions):
                    raise ImportErrorDetail('日期、学部、年级、外呼池和批次均须填写')
                if dimensions in seen:
                    raise ImportErrorDetail('日期、学部、年级、外呼池、流量期次和批次组合重复')
                seen.add(dimensions)
                counts = []
                for field, value in zip(COUNTS, values[len(DIMENSIONS):]):
                    parsed = number(value, field)
                    count = Decimal(parsed) if parsed is not None else None
                    if count is None or count < 0 or count > 2**53 - 1 or count != count.to_integral_value():
                        raise ImportErrorDetail(f'「{field}」须为有效的非负整数')
                    counts.append(int(count))
                if any(current > previous for previous, current in zip(counts, counts[1:])):
                    raise ImportErrorDetail('计数须满足全量线索 ≥ AI接通数 ≥ 人工接通数 ≥ 例子数')
            except ImportErrorDetail as exc:
                raise ImportErrorDetail(f'第 {row_number} 行，{exc}') from exc
            key = (dimensions[4], dimensions[3], dimensions[5])
            pool_counts = totals[day][key]
            for index, count in enumerate(counts):
                pool_counts[index] += count
        if not totals:
            raise ImportErrorDetail('工作表没有数据行')
        return {day: {key: tuple(counts) for key, counts in batches.items()}
                for day, batches in totals.items()}
    finally:
        workbook.close()


def batch_totals(pool_batches):
    totals = defaultdict(lambda: [0] * len(COUNTS))
    for (period, _, batch), counts in pool_batches.items():
        for index, count in enumerate(counts):
            totals[period, batch][index] += count
    return {key: tuple(counts) for key, counts in totals.items()}


def _columns(db, table):
    return [row[1] for row in db.execute(f'PRAGMA table_info("{table}")')]


def _needs_migration(db, table, expected):
    rows = list(db.execute(f'PRAGMA table_info("{table}")'))
    if not rows:
        return False
    names = [row[1] for row in rows]
    primary = [row[1] for row in sorted((row for row in rows if row[5]), key=lambda row: row[5])]
    return 'period' not in names or primary != expected


def _ensure_schema(db):
    if _needs_migration(db, 'daily_batches', ['day', 'period', 'batch']):
        has_period = 'period' in _columns(db, 'daily_batches')
        period = "period" if has_period else "''"
        db.execute('ALTER TABLE daily_batches RENAME TO daily_batches_legacy')
        db.execute(BATCH_SCHEMA)
        db.execute('INSERT INTO daily_batches (day, period, batch, leads, ai, human, examples) '
                   f'SELECT day, {period}, batch, leads, ai, human, examples FROM daily_batches_legacy')
        db.execute('DROP TABLE daily_batches_legacy')
    else:
        db.execute(BATCH_SCHEMA)
    if _needs_migration(db, 'daily_pool_batches', ['day', 'period', 'pool', 'batch']):
        has_period = 'period' in _columns(db, 'daily_pool_batches')
        period = "period" if has_period else "''"
        db.execute('ALTER TABLE daily_pool_batches RENAME TO daily_pool_batches_legacy')
        db.execute(POOL_SCHEMA)
        db.execute('INSERT INTO daily_pool_batches (day, period, pool, batch, leads, ai, human, examples) '
                   f'SELECT day, {period}, pool, batch, leads, ai, human, examples FROM daily_pool_batches_legacy')
        db.execute('DROP TABLE daily_pool_batches_legacy')
    else:
        db.execute(POOL_SCHEMA)


def _legacy_day(saved, saved_pools):
    return bool(saved) and all(period == '' for period, _ in saved) and all(
        key[0] == '' for key in saved_pools)


def save_counts(path, totals):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        _ensure_schema(db)
        added = []
        replaced = []
        existing = []
        backfilled = []
        for day, pool_batches in sorted(totals.items()):
            batches = batch_totals(pool_batches)
            saved = batches_on(db, day)
            saved_pools = pool_batches_on(db, day)
            if _legacy_day(saved, saved_pools) and any(period for period, _ in batches):
                if (_collapse_periods(saved, 1) != _collapse_periods(batches, 1) or
                        (saved_pools and _collapse_periods(saved_pools, 2) != _collapse_periods(pool_batches, 2))):
                    raise ImportErrorDetail(f'{day} 已有不同数据，请检查文件中的日期和计数')
                db.execute('DELETE FROM daily_batches WHERE day = ?', (day,))
                db.execute('DELETE FROM daily_pool_batches WHERE day = ?', (day,))
                replaced.append(day)
                saved, saved_pools = {}, {}
            elif saved:
                if saved != batches or (saved_pools and saved_pools != pool_batches):
                    raise ImportErrorDetail(f'{day} 已有不同数据，请检查文件中的日期和计数')
                if saved_pools:
                    existing.append(day)
                    continue
                backfilled.append(day)
            else:
                added.append(day)
            if not saved:
                db.executemany('INSERT INTO daily_batches VALUES (?, ?, ?, ?, ?, ?, ?)',
                               ((day, period, batch, *counts)
                                for (period, batch), counts in batches.items()))
            db.executemany('INSERT INTO daily_pool_batches VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                           ((day, period, pool, batch, *counts)
                            for (period, pool, batch), counts in pool_batches.items()))
    return {'added': added, 'replaced': replaced, 'existing': existing,
            'backfilled': backfilled, 'date': max(totals)}


def batches_on(db, day):
    return {row[:2]: row[2:] for row in db.execute(
        'SELECT period, batch, leads, ai, human, examples FROM daily_batches WHERE day = ?', (day,))}


def pool_batches_on(db, day):
    return {row[:3]: row[3:] for row in db.execute(
        'SELECT period, pool, batch, leads, ai, human, examples FROM daily_pool_batches WHERE day = ?', (day,))}


def _read_batches(db, day):
    if 'period' in _columns(db, 'daily_batches'):
        return batches_on(db, day)
    return {('', row[0]): row[1:] for row in db.execute(
        'SELECT batch, leads, ai, human, examples FROM daily_batches WHERE day = ?', (day,))}


def _read_pool_batches(db, day):
    if 'period' in _columns(db, 'daily_pool_batches'):
        return pool_batches_on(db, day)
    return {('', row[0], row[1]): row[2:] for row in db.execute(
        'SELECT pool, batch, leads, ai, human, examples FROM daily_pool_batches WHERE day = ?', (day,))}


def _collapse_periods(items, width):
    totals = defaultdict(lambda: [0] * len(COUNTS))
    for key, counts in items.items():
        short = ('', key[1], key[2]) if width == 2 else ('', None, key[1])
        for index, count in enumerate(counts):
            totals[short][index] += count
    return {key: tuple(counts) for key, counts in totals.items()}


def _all_legacy(groups):
    return bool(groups) and all(key[0] == '' for group in groups.values() for key in group)


def comparison_stats(current, reference, label, declines, rate_rows, day):
    comparable = dict.fromkeys(METRICS, 0)
    matched = current.keys() & reference.keys()
    for key in sorted(matched, key=lambda item: tuple('' if value is None else value for value in item)):
        period, pool, batch = key
        now, past = current[key], reference[key]
        for metric, (num, den) in METRICS.items():
            if not now[den] or not past[den]:
                continue
            comparable[metric] += 1
            current_rate = Fraction(now[num], now[den])
            baseline_rate = Fraction(past[num], past[den])
            drop = (baseline_rate - current_rate) * 100
            row = {
                'batch': batch, 'pool': pool or '', 'period': period or '', 'date': day,
                'metric': metric, 'comparison': label,
                'current': [now[num], now[den]], 'baseline': [past[num], past[den]],
                'drop': float(drop),
                'relative_drop': float((baseline_rate - current_rate) / baseline_rate)
                if baseline_rate else None,
            }
            rate_rows.append((drop, row))
            if drop > 0:
                declines.append((drop, row))
    return {'current': len(current), 'batches': len(reference),
            'matched': len(matched), 'comparable': comparable}


def grouped_by_pool(batches):
    pools = defaultdict(dict)
    for key, counts in batches.items():
        pools[key[1]][key] = counts
    return pools


def compare(path, requested):
    if not path.exists():
        return {'dates': [], 'metrics': list(METRICS), 'pools': [], 'periods': [], 'batch_names': []}
    with closing(sqlite3.connect(f'{path.as_uri()}?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        dates = [row[0] for row in db.execute('SELECT DISTINCT day FROM daily_batches ORDER BY day DESC')]
        if not dates:
            return {'dates': [], 'metrics': list(METRICS), 'pools': [], 'periods': [], 'batch_names': []}
        selected = date.fromisoformat(requested or dates[0])
        day = selected.isoformat()
        if day not in dates:
            raise ValueError('所选日期没有已导入的数据')
        baselines = {label: (selected - timedelta(days=days)).isoformat()
                     for label, days in COMPARISONS.items()}
        has_pool_table = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'daily_pool_batches'"
        ).fetchone()
        pool_batches = {key: _read_pool_batches(db, key) for key in (day, *baselines.values())} if has_pool_table else {}
        current = _read_batches(db, day)
        current_pools = grouped_by_pool(pool_batches.get(day, {}))
        pools = sorted(current_pools)
        comparisons = []
        declines = []
        rate_rows = []
        for label, baseline in baselines.items():
            current_pools = grouped_by_pool(pool_batches.get(day, {}))
            reference_pools = grouped_by_pool(pool_batches.get(baseline, {}))
            if current_pools and reference_pools and _all_legacy(reference_pools) and not _all_legacy(current_pools):
                current_pools = grouped_by_pool(_collapse_periods(pool_batches.get(day, {}), 2))
                reference_pools = grouped_by_pool(_collapse_periods(pool_batches.get(baseline, {}), 2))
            by_pool = {}
            if current_pools and reference_pools:
                for pool in sorted(current_pools.keys() | reference_pools.keys()):
                    by_pool[pool] = comparison_stats(current_pools.get(pool, {}), reference_pools.get(pool, {}),
                                                     label, declines, rate_rows, day)
                stats = {
                    field: sum(item[field] for item in by_pool.values()) for field in ('current', 'batches', 'matched')
                }
                stats['comparable'] = {
                    metric: sum(item['comparable'][metric] for item in by_pool.values()) for metric in METRICS
                }
            else:
                reference = _read_batches(db, baseline)
                legacy_reference = bool(reference) and all(period == '' for period, _ in reference)
                legacy_current = bool(current) and all(period == '' for period, _ in current)
                if legacy_reference and not legacy_current:
                    now = _collapse_periods(current, 1)
                    past = _collapse_periods(reference, 1)
                else:
                    now = {(period, None, batch): counts for (period, batch), counts in current.items()}
                    past = {(period, None, batch): counts for (period, batch), counts in reference.items()}
                stats = comparison_stats(now, past, label, declines, rate_rows, day)
            comparisons.append({'label': label, 'date': baseline, 'by_pool': by_pool, **stats})
    declines.sort(key=lambda record: record[0], reverse=True)
    rate_rows.sort(key=lambda record: record[0], reverse=True)
    return {'dates': dates, 'date': day, 'metrics': list(METRICS), 'batches': len(current),
            'pools': pools,
            'periods': sorted({period for period, _ in current if period}),
            'batch_names': sorted({batch for _, batch in current}),
            'comparisons': comparisons, 'declines': [row for _, row in declines],
            'rate_rows': [row for _, row in rate_rows]}
