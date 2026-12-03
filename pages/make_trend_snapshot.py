"""Pack the fields used by the 2026 rate trend into a static snapshot."""
import argparse
import json
from collections import defaultdict
from datetime import date
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parents[1]
START, END = date(2026, 1, 1), date(2026, 11, 30)
DEPARTMENTS = ('小学', '初中', '高中')
GRADES = ('一年级', '二年级', '三年级', '四年级', '五年级', '六年级',
          '初一', '初二', '初三', '高一', '高二', '高三')
COLUMNS = ('统计日期', '学部', '年级', '外呼池id', '接通线索量', '例子量', '总转化PV')

# 国办发明电〔2025〕7号，起止日期均包含在放假区间内。
HOLIDAYS = (
    ('元旦', '2026-01-01', '2026-01-03'),
    ('春节', '2026-02-15', '2026-02-23'),
    ('清明节', '2026-04-04', '2026-04-06'),
    ('劳动节', '2026-05-01', '2026-05-05'),
    ('端午节', '2026-06-19', '2026-06-21'),
    ('中秋节', '2026-09-25', '2026-09-27'),
    ('国庆节', '2026-10-01', '2026-10-07'),
)


def snapshot(source):
    book = load_workbook(source, read_only=True, data_only=True)
    totals = defaultdict(lambda: [0, 0, 0])
    try:
        table = iter(book['sheet'].values)
        headers = [str(value or '').strip() for value in next(table, ())]
        if any(headers.count(column) != 1 for column in COLUMNS):
            raise ValueError('底表缺少所需列或列名重复')
        columns = [headers.index(column) for column in COLUMNS]
        for number, row in enumerate(table, 2):
            day, department, grade, pool, *counts = [
                str(row[index]).strip() if row[index] is not None else '' for index in columns
            ]
            if department not in DEPARTMENTS or grade not in GRADES or not pool.isdecimal():
                continue
            try:
                day = date.fromisoformat(day)
                values = [int(value) for value in counts]
                if not START <= day <= END or min(values) < 0:
                    raise ValueError
            except ValueError as error:
                raise ValueError(f'底表第 {number} 行的日期或指标无效') from error
            total = totals[((day - START).days, department, grade, pool)]
            for index, value in enumerate(values):
                total[index] += value
    finally:
        book.close()

    if not totals:
        raise ValueError('底表没有符合范围的记录')
    departments = [item for item in DEPARTMENTS if any(key[1] == item for key in totals)]
    grades = [item for item in GRADES if any(key[2] == item for key in totals)]
    pools = sorted({key[3] for key in totals}, key=int)
    return {
        'start': START.isoformat(),
        'end': END.isoformat(),
        'departments': departments,
        'grades': grades,
        'pools': pools,
        'holidays': HOLIDAYS,
        'rows': [
            [offset, departments.index(dept), grades.index(grade), pools.index(pool), *values]
            for (offset, dept, grade, pool), values in sorted(totals.items())
        ],
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT / 'data/rate-trend.json')
    args = parser.parse_args()
    data = snapshot(args.source)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'{len(data["rows"])} 组数据 → {args.output}')
