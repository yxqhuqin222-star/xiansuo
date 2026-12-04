const byId = id => document.getElementById(id);
const filterForm = byId('rate-filters');
const filters = Object.fromEntries(
  ['date', 'baseline', 'metric', 'pool', 'period', 'batch'].map(key => [key, byId('rate-' + key)])
);
const resetButton = byId('rate-reset');
const uploadForm = byId('rate-upload');
const snapshotUrl = document.body.dataset.snapshot;
const snapshotRange = byId('rate-snapshot-range');
const exportButton = byId('rate-export');
const exportError = byId('rate-export-error');
let filteredRows = [];
let snapshotRequest;
const states = {
  empty: byId('rate-empty'),
  results: byId('rate-results'),
  error: byId('rate-error'),
  upload: byId('rate-upload-status'),
  uploadError: byId('rate-upload-error'),
};
const pageSize = 50;
const defaultMetric = '接通转化率';
const reportsByDate = new Map();
let dates = [];
let reports = [];
let loading = false;
let page = 1;
let reportRequest = 0;

async function request(url, options) {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败，请重试');
  return result;
}

async function getReport(day) {
  if (!snapshotUrl) {
    const query = day ? '?' + new URLSearchParams({date: day}) : '';
    return request('/api/rate-monitor' + query);
  }
  snapshotRequest ??= request(snapshotUrl, {cache: 'no-cache'}).catch(() => {
    snapshotRequest = undefined;
    throw new Error('无法读取公开快照，请刷新页面重试。');
  });
  const {dates, reports} = await snapshotRequest;
  const report = reports[day || dates[0]];
  if (!report) throw new Error('所选日期没有已发布的数据。');
  return {...report, dates};
}

const comparisonLabel = label => label === '上周同星期' ? '上周' : label;

function selectedValues(key) {
  return Array.from(filters[key].selectedOptions, option => option.value);
}

function refillSelect(key, values, selected = selectedValues(key), label = value => value) {
  const choices = new Set(selected);
  filters[key].replaceChildren(...values.map(value => new Option(label(value), value, false, choices.has(value))));
}

function combinedValues(items, values) {
  return [...new Set(items.flatMap(values))];
}

async function loadReports(preferredDay) {
  const requestId = ++reportRequest;
  loading = true;
  exportButton.disabled = true;
  exportError.textContent = '';
  states.error.textContent = '';
  byId('rate-list-status').textContent = '正在读取所选日期…';
  for (const id of ['rate-table', 'rate-pages', 'rate-coverage']) byId(id).hidden = true;
  try {
    if (!dates.length || preferredDay) {
      const initial = await getReport(preferredDay);
      if (requestId !== reportRequest) return;
      dates = initial.dates;
      if (snapshotRange) {
        snapshotRange.textContent = dates.length === 1 ? '数据日期 ' + dates[0] :
          '数据日期 ' + dates.at(-1) + ' 至 ' + dates[0];
      }
      states.results.hidden = !initial.date;
      states.empty.hidden = Boolean(initial.date);
      resetButton.hidden = !initial.date;
      if (!initial.date) {
        states.empty.textContent = '上传 Excel 后查看分析结果。';
        return;
      }
      reportsByDate.clear();
      reportsByDate.set(initial.date, initial);
      refillSelect('date', dates, [initial.date]);
      if (!filters.metric.options.length) refillSelect('metric', initial.metrics, [defaultMetric]);
    }

    const selected = selectedValues('date');
    const target = selected.length ? selected : dates;
    for (let offset = 0; offset < target.length; offset += 4) {
      await Promise.all(target.slice(offset, offset + 4).map(async day => {
        if (reportsByDate.has(day)) return;
        const result = await getReport(day);
        if (requestId === reportRequest) reportsByDate.set(day, result);
      }));
      if (requestId !== reportRequest) return;
    }
    reports = target.map(day => reportsByDate.get(day));
    const selectedBaselines = selectedValues('baseline');
    refillSelect('baseline', combinedValues(reports, report => report.comparisons.map(item => item.label)),
      selectedBaselines.length ? selectedBaselines : ['昨天'], comparisonLabel);
    refillSelect('pool', combinedValues(reports, report => report.pools).sort());
    refillSelect('period', combinedValues(reports, report => report.periods).sort());
    refillSelect('batch', combinedValues(reports, report => report.batch_names).sort());
    loading = false;
    showFirstPage();
  } catch (error) {
    if (requestId !== reportRequest) return;
    states.empty.hidden = true;
    states.error.textContent = error.message;
    byId('rate-list-status').textContent = '';
  } finally {
    if (requestId === reportRequest) loading = false;
  }
}

function coverageText(item, coverage, pools, metrics) {
  const prefix = comparisonLabel(item.label) + '（' + item.date + '）';
  if (!item.batches) return prefix + ' · 待导入';
  if (!coverage) return prefix + ' · 缺少外呼池明细';
  if (!coverage.batches) return prefix + ' · 基准无所选外呼池';
  const allPools = !pools.length && Object.keys(item.by_pool).length > 0;
  const groups = allPools || pools.length > 1;
  const scope = groups ? ' 组批次组合' : ' 个批次组合';
  const detail = Object.keys(item.by_pool).length ? '' : '（批次汇总）';
  const parts = metrics.map(metric => metric + ' ' + coverage.comparable[metric] + (groups ? ' 组' : ' 个'));
  return prefix + ' · ' + coverage.matched + '/' + coverage.current + scope + '匹配' + detail +
    ' · 可比较 ' + parts.join('、');
}

function selectedCoverage(item, pools, metrics) {
  if (!pools.length) return item;
  if (!Object.keys(item.by_pool).length) return null;
  const stats = pools.map(pool => item.by_pool[pool]).filter(Boolean);
  const sum = values => values.reduce((total, value) => total + value, 0);
  return {
    current: sum(stats.map(pool => pool.current)),
    batches: sum(stats.map(pool => pool.batches)),
    matched: sum(stats.map(pool => pool.matched)),
    comparable: Object.fromEntries(metrics.map(metric => [metric, sum(stats.map(pool => pool.comparable[metric]))])),
  };
}

function rateCell(row, percent, metric) {
  const digits = metric === '接通转化率' ? 2 : 1;
  row.insertCell().textContent = percent.toFixed(digits) + '%';
}

function percent([numerator, denominator]) {
  return numerator * 100 / denominator;
}

function renderRank() {
  if (loading || !reports.length || states.error.textContent) return;
  const [baselines, pickedMetrics, pools, periods, batches] =
    ['baseline', 'metric', 'pool', 'period', 'batch'].map(selectedValues);
  const metrics = pickedMetrics.length ? pickedMetrics : reports[0].metrics;
  const matches = (values, value) => !values.length || values.includes(value);
  const batchSet = new Set(batches);
  const rows = reports.flatMap(report => report.rate_rows ?? report.declines).filter(row =>
    matches(baselines, row.comparison) && metrics.includes(row.metric) &&
    matches(pools, row.pool) && matches(periods, row.period) &&
    (!batchSet.size || batchSet.has(row.batch)));
  rows.sort((left, right) => right.drop - left.drop);
  filteredRows = rows;
  exportButton.disabled = !rows.length;
  exportError.textContent = '';

  const coverageList = byId('rate-coverage');
  let hasComparable = false;
  const coverage = [];
  if (!periods.length && !batches.length) {
    for (const {date, comparisons} of reports) {
      for (const item of comparisons.filter(item => matches(baselines, item.label))) {
        const stats = selectedCoverage(item, pools, metrics);
        const line = document.createElement('li');
        line.textContent = (reports.length > 1 ? date + ' · ' : '') + coverageText(item, stats, pools, metrics);
        hasComparable ||= Boolean(stats && metrics.some(metric => stats.comparable[metric] > 0));
        coverage.push(line);
      }
    }
  }
  coverageList.replaceChildren(...coverage);
  coverageList.hidden = !coverage.length;
  const declineCount = rows.filter(row => row.drop > 0).length;
  byId('rate-list-status').textContent = declineCount ? declineCount + ' 项下降' :
    rows.length ? '当前筛选下没有下降记录。' :
      (hasComparable || periods.length || batches.length) ? '当前筛选下没有可比较记录。' : '当前范围没有可比较记录。';

  const tbody = byId('rate-rows');
  tbody.replaceChildren();
  for (const item of rows.slice((page - 1) * pageSize, page * pageSize)) {
    const row = tbody.insertRow();
    for (const text of [item.batch, item.pool || '—', item.period || '—', item.metric, comparisonLabel(item.comparison), item.date]) {
      row.insertCell().textContent = text;
    }
    rateCell(row, item.current_pct ?? percent(item.current), item.metric);
    rateCell(row, item.baseline_pct ?? percent(item.baseline), item.metric);
    const dropCell = row.insertCell();
    dropCell.classList.toggle('rate-decline', item.drop > 0);
    dropCell.textContent = Math.abs(item.drop) < 0.01
      ? (item.drop < 0 ? '-' : '') + '<0.01' : item.drop.toFixed(2);
    row.insertCell().textContent = item.relative_drop == null ? '—' :
      Math.abs(item.relative_drop) < 0.0001
        ? (item.relative_drop < 0 ? '-' : '') + '<0.01%'
        : (item.relative_drop * 100).toFixed(2) + '%';
  }
  byId('rate-table').hidden = !rows.length;
  const pages = Math.ceil(rows.length / pageSize);
  byId('rate-pages').hidden = pages <= 1;
  byId('rate-page').textContent = page + ' / ' + pages;
  byId('rate-prev').disabled = page <= 1;
  byId('rate-next').disabled = page >= pages;
}

exportButton.addEventListener('click', () => {
  exportError.textContent = '';
  try {
    const headers = Array.from(byId('rate-table').querySelectorAll('th'),
      heading => heading.textContent.replace(/\s*↓$/, ''));
    const rows = filteredRows.map(item => {
      const rateFormat = item.metric === defaultMetric ? '0.00%' : '0.0%';
      const current = item.current_pct ?? percent(item.current);
      const baseline = item.baseline_pct ?? percent(item.baseline);
      return [
        item.batch, item.pool, item.period, item.metric, comparisonLabel(item.comparison), item.date,
        [current / 100, rateFormat], [baseline / 100, rateFormat],
        [item.drop, '0.00'], [item.relative_drop, '0.00%'],
      ];
    });
    window.dashboardExcel.download(document.title, headers, rows);
  } catch (error) {
    exportError.textContent = '导出失败，请重试。';
    console.error(error);
  }
});

function showFirstPage() {
  page = 1;
  renderRank();
}

filterForm.addEventListener('submit', event => event.preventDefault());
filters.date.addEventListener('change', () => loadReports());
for (const key of ['baseline', 'metric', 'pool', 'period', 'batch']) {
  filters[key].addEventListener('change', showFirstPage);
}
resetButton.addEventListener('click', () => {
  filterForm.reset();
  for (const option of filters.date.options) option.selected = option.value === dates[0];
  for (const option of filters.metric.options) option.selected = option.value === defaultMetric;
  loadReports();
});
byId('rate-prev').addEventListener('click', () => { page--; renderRank(); });
byId('rate-next').addEventListener('click', () => { page++; renderRank(); });

uploadForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const file = byId('rate-file').files[0];
  if (!file) return;
  const submit = uploadForm.querySelector('button');
  submit.disabled = true;
  states.uploadError.textContent = '';
  states.upload.textContent = '正在读取 Excel…';
  try {
    const result = await request('/api/rate-monitor', {
      method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: file,
    });
    const updates = [];
    if (result.added.length) updates.push('已导入 ' + result.added.length + ' 天数据');
    if (result.replaced.length) updates.push('已补齐 ' + result.replaced.length + ' 天流量期次');
    if (result.backfilled.length) updates.push('已补齐 ' + result.backfilled.length + ' 天外呼池明细');
    states.upload.textContent = updates.length ? updates.join('，') + '。' : '这些日期的数据已导入。';
    uploadForm.reset();
    await loadReports(result.date);
  } catch (error) {
    states.upload.textContent = '';
    states.uploadError.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

loadReports();
