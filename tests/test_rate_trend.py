"""Regression tests for the trend snapshot and the Pages entry."""
import json
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

from pages.add_trend_page import MONITOR_LINK, TREND_LINK, add_trend_page
from pages.make_trend_snapshot import COLUMNS, snapshot


class RateTrendTests(unittest.TestCase):
    def test_snapshot_retains_filter_grain_and_omits_dirty_rows(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp) / 'source.xlsx'
            book = Workbook()
            book.remove(book.active)
            sheet = book.create_sheet('sheet')
            sheet.append([column + ' ' for column in COLUMNS])
            sheet.append(['2026-01-03', '小学', '一年级', '18', 10, 3])
            sheet.append(['2026-01-03', '小学', '一年级', '18', 20, 4])
            sheet.append(['2026-01-03', '小学', '一年级', '36', 0, 0])
            sheet.append(['2026-01-03', '其他', '一年级', '18', 20, 4])
            sheet.append(['2026-01-03', '小学', 'NULL', '18', 20, 4])
            book.save(source)
            book.close()
            result = snapshot(source)
        self.assertEqual(result['departments'], ['小学'])
        self.assertEqual(result['grades'], ['一年级'])
        self.assertEqual(result['pools'], ['18', '36'])
        self.assertEqual(result['rows'], [[2, 0, 0, 0, 30, 7], [2, 0, 0, 1, 0, 0]])
        self.assertEqual(result['end'], '2026-11-30')
        self.assertIn(('国庆节', '2026-10-01', '2026-10-07'), result['holidays'])

    def test_pages_adds_snapshot_and_one_peer_link(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            index = output / 'index.html'
            index.write_text(MONITOR_LINK)
            source = output / 'source.json'
            source.write_text('{"rows":[]}')
            add_trend_page(output, source)
            add_trend_page(output, source)
            self.assertEqual(index.read_text().count(TREND_LINK), 1)
            html = (output / 'rate-trend.html').read_text()
            self.assertIn('href="./"', html)
            self.assertIn('id="trend-months" multiple', html)
            self.assertNotIn('pv-trend', html)
            self.assertIn('src="./rate-trend.js"', html)
            self.assertIn('data-snapshot="./snapshot/rate-trend.json"', html)
            self.assertEqual(json.loads((output / 'snapshot/rate-trend.json').read_text()), {'rows': []})
