const dayMs = 86_400_000;
const filterKeys = ['departments', 'grades', 'pools'];
const form = document.querySelector('#trend-filters');
const selects = filterKeys.map(key => document.querySelector('#trend-' + key));
const monthSelect = document.querySelector('#trend-months');
const colors = {'小学': '#2667a7', '初中': '#18734f', '高中': '#8251a2'};
const percent = value => value == null ? '—' : (value * 100).toFixed(2) + '%';
const smallSampleLimit = 500;
const spikeRate = 0.05;
const fontFamily = '"PingFang SC",-apple-system,BlinkMacSystemFont,"Hiragino Sans GB","Microsoft YaHei",sans-serif';
const granularityNames = {day: '日', week: '周', month: '月'};

const selection = select => new Set(Array.from(select.selectedOptions, option => Number(option.value)));

function aggregate(snapshot, days) {
  const choices = selects.map(selection);
  const positions = new Map(days.map(({offset}, index) => [offset, index]));
  const departments = snapshot.departments.map((name, index) => ({
    name, color: colors[name], picked: !choices[0].size || choices[0].has(index),
    totals: Array(days.length).fill(null),
  }));
  for (const [offset, department, grade, pool, connected, examples] of snapshot.rows) {
    const day = positions.get(offset);
    if (day === undefined || !departments[department].picked || (choices[1].size && !choices[1].has(grade)) ||
        (choices[2].size && !choices[2].has(pool))) continue;
    const total = departments[department].totals[day] ??= [0, 0];
    total[0] += connected;
    total[1] += examples;
  }
  return departments.filter(item => item.picked);
}

function weekStart(date) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7));
  return value.toISOString().slice(0, 10);
}

const dayLabel = date => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;

function bucketize(days, granularity) {
  if (granularity === 'day') {
    return days.map(({date}, index) => ({
      start: index, end: index, dayOffsets: [index], label: dayLabel(date),
    }));
  }
  const groups = new Map();
  days.forEach(({date}, index) => {
    const key = granularity === 'month' ? date.slice(0, 7) : weekStart(date);
    let group = groups.get(key);
    if (!group) {
      group = {key, start: index, end: index, dayOffsets: []};
      groups.set(key, group);
    }
    group.end = index;
    group.dayOffsets.push(index);
  });
  return [...groups.values()].map(({start, end, dayOffsets}) => {
    const first = days[start].date, last = days[end].date;
    const label = granularity === 'month' ? `${Number(first.slice(5, 7))}月`
      : start === end ? dayLabel(first) : `${dayLabel(first)}–${dayLabel(last)}`;
    return {start, end, dayOffsets, label};
  });
}

function bucketizeSeries(departments, buckets) {
  let outliers = 0;
  const series = departments.map(item => ({
    name: item.name,
    color: item.color,
    cells: buckets.map(({dayOffsets}) => {
      let connected = 0, examples = 0, seen = false;
      for (const day of dayOffsets) {
        const total = item.totals[day];
        if (!total) continue;
        seen = true;
        connected += total[0];
        examples += total[1];
      }
      if (!seen || connected === 0) return null;
      const rate = examples / connected;
      if (connected < smallSampleLimit && rate >= spikeRate) {
        outliers++;
        return {connected, examples, rate: null, excluded: true};
      }
      return {connected, examples, rate};
    }),
  }));
  return {series, outliers};
}

function weightedMean(cells) {
  let connected = 0, examples = 0;
  for (const cell of cells) {
    if (!cell || cell.rate == null) continue;
    connected += cell.connected;
    examples += cell.examples;
  }
  return connected ? examples / connected : null;
}

function surface(canvas, width, height) {
  const ratio = Math.min(4, Math.max(2, window.devicePixelRatio * (window.visualViewport?.scale ?? 1)));
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  const context = canvas.getContext('2d');
  context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
  context.clearRect(0, 0, width, height);
  context.lineWidth = 1;
  context.lineCap = context.lineJoin = 'round';
  return context;
}

function axisLabel(text, top) {
  const label = document.createElement('span');
  label.textContent = text;
  label.style.top = top + 'px';
  return label;
}

function line(context, x1, y1, x2, y2) {
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.stroke();
}

function tickStep(max) {
  if (!(max > 0)) return 0.005;
  const target = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 2.5, 5, 10].map(unit => unit * magnitude).find(step => step >= target) ?? magnitude * 10;
}

function percentile(values, share) {
  const list = values.filter(value => value != null).sort((left, right) => left - right);
  if (!list.length) return null;
  const position = (list.length - 1) * share;
  const low = Math.floor(position), high = Math.ceil(position);
  return list[low] + (list[high] - list[low]) * (position - low);
}

function domainFor(values, means) {
  let low = percentile(values, 0.05) ?? 0;
  let high = percentile(values, 0.95) ?? (low || 0.01);
  low = Math.min(low, ...means);
  high = Math.max(high, ...means);
  if (!(high > low)) {
    const pad = Math.max(high * 0.2, 0.0005);
    low = Math.max(0, low - pad);
    high += pad;
  }
  const pad = (high - low) * 0.18;
  low = Math.max(0, low - pad);
  high += pad;
  const step = tickStep(high - low);
  low = Math.max(0, Math.floor(low / step) * step);
  high = Math.ceil(high / step) * step;
  if ((high - low) / step < 2) high = low + 2 * step;
  return {low, high, step};
}

function legendItem(tag, label, color) {
  const item = document.createElement(tag);
  const mark = document.createElement('span');
  mark.className = 'trend-legend-line';
  if (color) mark.style.backgroundColor = color;
  item.append(mark, label);
  return item;
}

function makeChart(root) {
  const plot = document.createElement('div');
  plot.className = 'trend-plot';
  const axis = document.createElement('div');
  axis.className = 'trend-y-axis rate-trend-y-labels';
  axis.setAttribute('aria-hidden', 'true');
  const scroller = document.createElement('div');
  scroller.className = 'trend-scroll';
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'group');
  const graph = document.createElement('canvas');
  graph.setAttribute('aria-hidden', 'true');
  const months = document.createElement('div');
  months.className = 'rate-trend-month-labels';
  months.setAttribute('aria-hidden', 'true');
  const tooltip = document.createElement('div');
  tooltip.className = 'trend-tooltip';
  tooltip.hidden = true;
  const live = document.createElement('div');
  live.className = 'trend-live';
  live.setAttribute('aria-live', 'polite');
  const legend = document.createElement('div');
  legend.className = 'trend-legend';
  const holidayKey = legendItem('span', '节假日');
  holidayKey.className = 'trend-holiday-key';
  const clippedKey = document.createElement('span');
  clippedKey.textContent = '▲ / ▼ 超出纵轴范围';
  const empty = document.createElement('p');
  empty.className = 'trend-empty';
  empty.textContent = '当前筛选条件下没有可展示的数据。';
  scroller.append(graph, months, tooltip);
  plot.append(axis, scroller);
  root.append(plot, legend, empty, live);

  const padding = 12, panelHeight = 124, plotTop = 30, plotBottom = 106, gutter = 22;
  const hidden = new Set();
  let width = 720, spacing = 1, active = null;
  let days = [], buckets = [], series = [], holidayBands = [], monthStarts = [];
  let sharedAxis = false;
  const center = bucket => padding + (bucket.start + bucket.end + 1) / 2 * spacing;

  function draw() {
    if (plot.hidden) return;
    width = Math.max(720, scroller.clientWidth);
    spacing = (width - 2 * padding) / Math.max(1, days.length);
    const height = series.length * panelHeight + gutter;
    const context = surface(graph, width, height);
    axis.style.height = height - gutter + 'px';
    const shown = series.filter(item => !hidden.has(item.name));
    const common = sharedAxis ? domainFor(
      shown.flatMap(item => item.cells.map(cell => cell?.rate)),
      shown.map(item => item.mean),
    ) : null;
    const domains = series.map(item => common ?? domainFor(item.cells.map(cell => cell?.rate), [item.mean]));
    let hasClippedPoint = false;
    const labels = [];

    series.forEach((item, index) => {
      const base = index * panelHeight;
      const top = base + plotTop, bottom = base + plotBottom;
      const domain = domains[index];
      const y = value => bottom - (value - domain.low) / (domain.high - domain.low) * (bottom - top);
      const dimmed = hidden.has(item.name);

      context.fillStyle = '#f9e5e0';
      for (const {start, end} of holidayBands) {
        context.fillRect(padding + start * spacing, top, (end - start + 1) * spacing, bottom - top);
      }

      for (let value = domain.low; value <= domain.high + domain.step * 1e-6; value += domain.step) {
        const position = Math.round(y(value)) + 0.5;
        context.strokeStyle = value <= domain.low + 1e-9 ? '#cdd2ca' : '#e9ebe4';
        line(context, 0, position, width - padding, position);
        labels.push(axisLabel(percent(value), position));
      }

      context.strokeStyle = '#e3e5dd';
      monthStarts.forEach(start => {
        const skipped = start > 0 && days[start].offset - days[start - 1].offset !== 1;
        if (skipped) context.setLineDash([4, 3]);
        const x = padding + start * spacing;
        line(context, x, top, x, bottom);
        if (skipped) context.setLineDash([]);
      });

      context.fillStyle = dimmed ? '#9aa39b' : item.color;
      context.beginPath();
      context.arc(padding + 4, base + 16, 3.5, 0, Math.PI * 2);
      context.fill();
      context.font = `600 12.5px ${fontFamily}`;
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      context.fillText(item.name, padding + 13, base + 16);

      const mean = dimmed ? null : item.mean;
      if (mean != null) {
        const meanY = y(mean);
        context.save();
        context.globalAlpha = 0.35;
        context.strokeStyle = item.color;
        context.lineWidth = 1;
        context.setLineDash([3, 3]);
        line(context, padding, meanY, width - padding, meanY);
        context.restore();
        context.font = `12px ${fontFamily}`;
        context.fillStyle = '#6e786f';
        context.textAlign = 'right';
        context.fillText(`均值 ${percent(mean)}`, width - padding, base + 16);
      }

      if (dimmed) return;
      const clamp = value => Math.min(domain.high, Math.max(domain.low, value));
      context.strokeStyle = context.fillStyle = item.color;
      context.lineWidth = 2;
      context.setLineDash([]);
      context.beginPath();
      let previous = null;
      item.cells.forEach((cell, position) => {
        if (cell?.rate == null) return;
        const x = center(buckets[position]), yValue = y(clamp(cell.rate));
        if (previous !== null && position === previous + 1 &&
            days[buckets[position].start].offset === days[buckets[previous].end].offset + 1) context.lineTo(x, yValue);
        else context.moveTo(x, yValue);
        previous = position;
      });
      context.stroke();

      item.cells.forEach((cell, position) => {
        if (cell?.rate == null) return;
        const x = center(buckets[position]);
        if (cell.rate > domain.high) {
          hasClippedPoint = true;
          context.beginPath();
          context.moveTo(x, top - 1);
          context.lineTo(x - 3.5, top + 5);
          context.lineTo(x + 3.5, top + 5);
          context.closePath();
          context.fill();
        } else if (cell.rate < domain.low) {
          hasClippedPoint = true;
          context.beginPath();
          context.moveTo(x, bottom + 1);
          context.lineTo(x - 3.5, bottom - 5);
          context.lineTo(x + 3.5, bottom - 5);
          context.closePath();
          context.fill();
        } else if (buckets.length <= 60) {
          context.beginPath();
          context.arc(x, y(cell.rate), 2, 0, Math.PI * 2);
          context.fill();
        }
      });
    });

    clippedKey.hidden = !hasClippedPoint;
    axis.replaceChildren(...labels);
    const monthTop = series.length * panelHeight + 6;
    months.replaceChildren(...monthStarts.map((start, index) => {
      const end = monthStarts[index + 1] ?? days.length;
      const label = axisLabel(days[start].month + '月', monthTop);
      label.style.left = padding + (start + end) / 2 * spacing + 'px';
      return label;
    }));

    if (active !== null) {
      const x = center(buckets[active]);
      context.strokeStyle = '#6e786f';
      context.lineWidth = 1;
      context.setLineDash([]);
      series.forEach((item, index) => {
        if (hidden.has(item.name)) return;
        const base = index * panelHeight;
        line(context, x, base + plotTop, x, base + plotBottom);
        if (item.cells[active]?.rate != null) {
          const domain = domains[index];
          const top = base + plotTop, bottom = base + plotBottom;
          const y = value => bottom - (value - domain.low) / (domain.high - domain.low) * (bottom - top);
          context.fillStyle = item.color;
          context.beginPath();
          context.arc(x, y(Math.min(domain.high, Math.max(domain.low, item.cells[active].rate))), 3.2, 0, Math.PI * 2);
          context.fill();
        }
      });
    }
  }

  function showBucket(index, keyboard = false) {
    if (active !== index) {
      active = index;
      draw();
    }
    const bucket = buckets[index];
    const title = document.createElement('strong');
    const holidays = [...new Set(bucket.dayOffsets.map(day => days[day].holiday).filter(Boolean))];
    title.textContent = [bucket.label, ...holidays].join(' · ');
    const lines = series.filter(item => !hidden.has(item.name)).map(item => {
      const row = document.createElement('div');
      const name = document.createElement('span');
      const value = document.createElement('span');
      name.textContent = item.name;
      value.textContent = percent(item.cells[index]?.rate);
      row.append(name, value);
      return row;
    });
    tooltip.replaceChildren(title, ...lines);
    tooltip.hidden = false;
    const pin = center(bucket);
    if (keyboard && (pin < scroller.scrollLeft || pin > scroller.scrollLeft + scroller.clientWidth - 16)) {
      scroller.scrollLeft = pin - scroller.clientWidth / 2;
    }
    positionTooltip();
    if (keyboard) live.textContent = [title.textContent, ...lines.map(row => Array.from(row.children, cell => cell.textContent).join(' '))].join('，');
  }

  function positionTooltip() {
    if (active === null) return;
    const pin = center(buckets[active]);
    const left = scroller.scrollLeft;
    const right = left + scroller.clientWidth;
    if (pin < left || pin > right) {
      clearBucket();
      return;
    }
    const tipWidth = tooltip.offsetWidth;
    const preferred = pin + tipWidth + 8 < right ? pin + 8 : pin - tipWidth - 8;
    tooltip.style.left = Math.max(left, Math.min(preferred, right - tipWidth)) + 'px';
    tooltip.style.top = '6px';
  }

  function clearBucket() {
    if (active === null) return;
    active = null;
    tooltip.hidden = true;
    draw();
  }

  const nearest = position => {
    let best = 0, distance = Infinity;
    buckets.forEach((bucket, index) => {
      const delta = Math.abs(center(bucket) - position);
      if (delta < distance) {
        distance = delta;
        best = index;
      }
    });
    return best;
  };
  const fromPointer = event => {
    const position = event.clientX - graph.getBoundingClientRect().left;
    showBucket(nearest(position));
  };
  graph.addEventListener('pointermove', event => { if (event.pointerType === 'mouse') fromPointer(event); });
  graph.addEventListener('click', fromPointer);
  scroller.addEventListener('pointerleave', clearBucket);
  scroller.addEventListener('scroll', positionTooltip);
  scroller.addEventListener('blur', clearBucket);
  scroller.addEventListener('keydown', event => {
    if (event.key === 'Escape') clearBucket();
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const firstVisible = nearest(scroller.scrollLeft + 1);
    const next = active === null ? firstVisible : active + (event.key === 'ArrowLeft' ? -1 : 1);
    showBucket(Math.max(0, Math.min(buckets.length - 1, next)), true);
  });
  new ResizeObserver(draw).observe(plot, {box: 'device-pixel-content-box'});
  function watchResolution() {
    // The pixel density can change while the plot retains the same CSS dimensions.
    const resolution = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    resolution.addEventListener('change', () => {
      watchResolution();
      draw();
    }, {once: true});
  }
  watchResolution();
  window.addEventListener('resize', draw);
  window.visualViewport?.addEventListener('resize', draw);

  return ({days: nextDays, departments, granularity: nextGranularity, shared}) => {
    days = nextDays;
    sharedAxis = shared;
    buckets = bucketize(days, nextGranularity);
    monthStarts = days.flatMap(({date}, index) => index === 0 || date.endsWith('-01') ? [index] : []);
    holidayBands = [];
    days.forEach(({holiday}, day) => {
      if (!holiday) return;
      if (day > 0 && holiday === days[day - 1].holiday && days[day - 1].offset === days[day].offset - 1) {
        holidayBands.at(-1).end = day;
      } else {
        holidayBands.push({start: day, end: day});
      }
    });
    const result = bucketizeSeries(departments, buckets);
    series = result.series.map(item => ({...item, mean: weightedMean(item.cells)}))
      .filter(item => item.mean != null);
    empty.hidden = Boolean(series.length);
    plot.hidden = legend.hidden = !series.length;
    active = null;
    tooltip.hidden = true;
    scroller.setAttribute('aria-label', `接通转率按${granularityNames[nextGranularity]}展示，共 ${buckets.length} 个周期。使用左右方向键查看数据`);
    legend.replaceChildren(...series.map(({name, color}) => {
      const button = legendItem('button', name, color);
      button.type = 'button';
      const sync = () => button.setAttribute('aria-pressed', String(!hidden.has(name)));
      button.addEventListener('click', () => {
        if (hidden.has(name)) hidden.delete(name);
        else hidden.add(name);
        sync();
        clearBucket();
        draw();
      });
      sync();
      return button;
    }), holidayKey, clippedKey);
    draw();
    return {
      outliers: result.outliers,
      rows: buckets.flatMap((bucket, index) => series.flatMap(({name, cells}) => {
        const cell = cells[index];
        if (!cell || cell.rate == null) return [];
        return [[bucket.label, days[bucket.start].date, days[bucket.end].date,
          name, cell.connected, cell.examples, [cell.rate, '0.00%']]];
      })),
    };
  };
}

async function start() {
  const status = document.querySelector('#trend-status');
  try {
    const response = await fetch(document.body.dataset.snapshot);
    if (!response.ok) throw new Error('快照不可用');
    const snapshot = await response.json();
    const startDate = Date.parse(snapshot.start);
    const offset = day => (Date.parse(day) - startDate) / dayMs;
    const holidays = snapshot.holidays.map(([name, start, end]) => ({name, start: offset(start), end: offset(end)}));
    const days = Array.from({length: offset(snapshot.end) + 1}, (_, day) => {
      const date = new Date(startDate + day * dayMs).toISOString().slice(0, 10);
      const holiday = holidays.find(({start, end}) => start <= day && day <= end)?.name;
      return {date, offset: day, month: Number(date.slice(5, 7)), holiday};
    });
    const months = [...new Set(days.map(({month}) => month))];
    monthSelect.replaceChildren(...months.map(month => new Option(month + '月', month, true, true)));
    selects.forEach((select, index) => {
      select.replaceChildren(...snapshot[filterKeys[index]].map((name, id) => new Option(name, id, true, true)));
    });
    document.querySelector('#trend-results').hidden = false;
    const connected = makeChart(document.querySelector('#connected-trend'));
    const period = document.querySelector('#trend-period');
    const granularityButtons = [...document.querySelectorAll('[data-granularity]')];
    const sharedAxis = document.querySelector('#trend-shared-axis');
    const exportButton = document.querySelector('#trend-export');
    const exportError = document.querySelector('#trend-export-error');
    const outlierStatus = document.querySelector('#trend-outlier-status');
    let granularity = 'week';
    let exportRows = [];
    exportButton.addEventListener('click', () => {
      exportError.textContent = '';
      try {
        const headers = ['周期', '开始日期', '结束日期', '学部', '接通线索量', '例子量', '接通转率'];
        window.dashboardExcel.download(document.title, headers, exportRows);
      } catch (error) {
        exportError.textContent = '导出失败，请重试。';
        console.error(error);
      }
    });
    const render = () => {
      const chosen = selection(monthSelect);
      const selectedDays = chosen.size ? days.filter(({month}) => chosen.has(month)) : days;
      const departments = aggregate(snapshot, selectedDays);
      const result = connected({days: selectedDays, departments, granularity, shared: sharedAxis.checked});
      const outlierCount = result.outliers;
      outlierStatus.textContent = outlierCount
        ? `已隐藏 ${outlierCount} 个小样本异常点（按当前粒度汇总后接通线索量少于 ${smallSampleLimit} 且转率达到 ${spikeRate * 100}%），导出同步排除。`
        : '';
      outlierStatus.hidden = !outlierCount;
      exportRows = result.rows;
      exportButton.disabled = !exportRows.length;
      exportError.textContent = '';
      const list = chosen.size ? [...chosen].sort((left, right) => left - right) : months;
      const span = list.length === months.length ? `${months[0]}–${months.at(-1)} 月` : list.map(month => month + ' 月').join('、');
      period.textContent = `${snapshot.start.slice(0, 4)} 年 ${span} · 按${granularityNames[granularity]}`;
      granularityButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.granularity === granularity)));
    };
    granularityButtons.forEach(button => {
      button.addEventListener('click', () => {
        if (granularity === button.dataset.granularity) return;
        granularity = button.dataset.granularity;
        render();
      });
    });
    sharedAxis.addEventListener('change', render);
    form.addEventListener('change', render);
    form.addEventListener('reset', () => setTimeout(render, 0));
    render();
    status.hidden = true;
  } catch (error) {
    document.querySelector('#trend-results').hidden = true;
    status.classList.add('error');
    status.textContent = '转率趋势数据读取失败，请刷新页面重试。';
    console.error(error);
  }
}

start();
