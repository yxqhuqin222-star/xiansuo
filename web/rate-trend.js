const dayMs = 86_400_000;
const filterKeys = ['departments', 'grades', 'pools'];
const form = document.querySelector('#trend-filters');
const selects = filterKeys.map(key => document.querySelector('#trend-' + key));
const monthSelect = document.querySelector('#trend-months');
const colors = {'小学': '#2667a7', '初中': '#18734f', '高中': '#8251a2'};
const holidayColor = '#b42318';
const percent = value => value == null ? '—' : (value * 100).toFixed(2) + '%';
const connectionRate = total => total?.[0] > 0 ? total[1] / total[0] : null;
const smallSampleLimit = 500;
const spikeRate = 0.05;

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

function axisLabel(text, top, left) {
  const label = document.createElement('span');
  label.textContent = text;
  label.style.top = top + 'px';
  if (left !== undefined) label.style.left = left + 'px';
  return label;
}

function line(context, x1, y1, x2, y2) {
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.stroke();
}

function tickStep(max) {
  const target = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 2.5, 5, 10].map(unit => unit * magnitude).find(step => step >= target);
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
  scroller.setAttribute('aria-label', '接通转率日趋势。使用左右方向键查看每日数据');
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
  const empty = document.createElement('p');
  empty.className = 'trend-empty';
  empty.textContent = '当前筛选条件下没有可展示的数据。';
  scroller.append(graph, months, tooltip);
  plot.append(axis, scroller);
  root.append(plot, legend, empty, live);

  const height = 236, top = 14, bottom = 205, padding = 12;
  const hidden = new Set();
  let width = 720, spacing = 1, activeDay = null, series = [];
  let days = [], monthStarts = [], holidayBands = [];
  const x = day => padding + (day + 0.5) * spacing;
  const consecutive = (left, right) => days[right]?.offset - days[left]?.offset === 1;

  function draw() {
    if (plot.hidden) return;
    width = Math.max(720, scroller.clientWidth);
    spacing = (width - 2 * padding) / days.length;
    const context = surface(graph, width, height);
    const shown = series.filter(item => !hidden.has(item.name));
    const max = Math.max(0, ...series.flatMap(item => item.values));
    const step = tickStep(max || 0.01);
    const limit = Math.max(1, Math.ceil(max / step - 1e-10));
    const y = value => bottom - value * (bottom - top) / (limit * step);
    for (const {start, end} of holidayBands) {
      context.fillStyle = '#f9e5e0';
      context.fillRect(x(start - 0.5), top, (end - start + 1) * spacing, bottom - top);
    }

    context.strokeStyle = '#e3e5dd';
    const ticks = [];
    for (let tick = 0; tick <= limit; tick++) {
      const rate = tick * step;
      line(context, 0, y(rate), width - padding, y(rate));
      ticks.push(axisLabel(percent(rate), y(rate)));
    }
    axis.replaceChildren(...ticks);
    months.replaceChildren(...monthStarts.map((start, index) => {
      const end = monthStarts[index + 1] ?? days.length;
      const skipped = start > 0 && !consecutive(start - 1, start);
      context.strokeStyle = skipped ? '#b0b7af' : '#e3e5dd';
      if (skipped) context.setLineDash([4, 3]);
      line(context, x(start - 0.5), top, x(start - 0.5), bottom);
      if (skipped) context.setLineDash([]);
      return axisLabel(days[start].month + '月', bottom + 16, x((start + end - 1) / 2));
    }));
    function drawSeries(item, color, holiday = false) {
      const {values, dash} = item;
      context.strokeStyle = context.fillStyle = color;
      context.lineWidth = holiday ? 2.4 : 2;
      context.setLineDash(holiday ? dash : []);
      context.beginPath();
      const joinsPrevious = day => values[day - 1] != null && consecutive(day - 1, day);
      for (let day = 0; day < values.length; day++) {
        const rate = values[day];
        if (rate == null) continue;
        if (joinsPrevious(day)) context.lineTo(x(day), y(rate));
        else context.moveTo(x(day), y(rate));
      }
      context.stroke();
      for (let day = 0; day < values.length; day++) {
        if (values[day] == null || joinsPrevious(day) ||
            (values[day + 1] != null && joinsPrevious(day + 1))) continue;
        context.beginPath();
        context.arc(x(day), y(values[day]), 2, 0, Math.PI * 2);
        context.fill();
      }
    }
    for (const item of shown) drawSeries(item, item.color);
    context.save();
    context.beginPath();
    for (const {start, end} of holidayBands) {
      context.rect(x(start - 0.5), top - 3, (end - start + 1) * spacing, bottom - top + 6);
    }
    context.clip();
    for (const item of shown) drawSeries(item, holidayColor, true);
    context.restore();
    context.setLineDash([]);
    if (activeDay !== null) {
      context.lineWidth = 1;
      context.strokeStyle = '#6e786f';
      line(context, x(activeDay), top, x(activeDay), bottom);
      for (const item of shown) {
        const value = item.values[activeDay];
        if (value == null) continue;
        context.fillStyle = item.color;
        context.beginPath();
        context.arc(x(activeDay), y(value), 3.2, 0, Math.PI * 2);
        context.fill();
      }
    }
  }

  function showDay(index, keyboard = false) {
    if (activeDay !== index) {
      activeDay = index;
      draw();
    }
    const {date, holiday} = days[index];
    const title = document.createElement('strong');
    title.textContent = date + (holiday ? ' · ' + holiday : '');
    const lines = series.filter(item => !hidden.has(item.name)).map(item => {
      const row = document.createElement('div');
      const name = document.createElement('span');
      const value = document.createElement('span');
      name.textContent = item.name;
      value.textContent = percent(item.values[index]);
      row.append(name, value);
      return row;
    });
    tooltip.replaceChildren(title, ...lines);
    tooltip.hidden = false;
    const pin = x(index);
    if (keyboard && (pin < scroller.scrollLeft || pin > scroller.scrollLeft + scroller.clientWidth - 16)) {
      scroller.scrollLeft = pin - scroller.clientWidth / 2;
    }
    positionTooltip();
    if (keyboard) live.textContent = [title.textContent, ...lines.map(row => Array.from(row.children, cell => cell.textContent).join(' '))].join('，');
  }

  function positionTooltip() {
    if (activeDay === null) return;
    const pin = x(activeDay);
    const left = scroller.scrollLeft;
    const right = left + scroller.clientWidth;
    if (pin < left || pin > right) {
      clearDay();
      return;
    }
    const tipWidth = tooltip.offsetWidth;
    const preferred = pin + tipWidth + 8 < right ? pin + 8 : pin - tipWidth - 8;
    tooltip.style.left = Math.max(left, Math.min(preferred, right - tipWidth)) + 'px';
    tooltip.style.top = '18px';
  }

  function clearDay() {
    if (activeDay === null) return;
    activeDay = null;
    tooltip.hidden = true;
    draw();
  }

  const fromPointer = event => {
    const position = event.clientX - graph.getBoundingClientRect().left;
    showDay(Math.max(0, Math.min(days.length - 1, Math.floor((position - padding) / spacing))));
  };
  graph.addEventListener('pointermove', event => { if (event.pointerType === 'mouse') fromPointer(event); });
  graph.addEventListener('click', fromPointer);
  scroller.addEventListener('pointerleave', clearDay);
  scroller.addEventListener('scroll', positionTooltip);
  scroller.addEventListener('blur', clearDay);
  scroller.addEventListener('keydown', event => {
    if (event.key === 'Escape') clearDay();
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const firstVisible = Math.max(0, Math.floor(scroller.scrollLeft / spacing));
    const next = activeDay === null ? firstVisible : activeDay + (event.key === 'ArrowLeft' ? -1 : 1);
    showDay(Math.max(0, Math.min(days.length - 1, next)), true);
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

  return (selectedDays, departments) => {
    days = selectedDays;
    monthStarts = days.flatMap(({date}, index) => date.endsWith('-01') ? [index] : []);
    holidayBands = [];
    days.forEach(({holiday}, day) => {
      if (!holiday) return;
      if (day > 0 && holiday === days[day - 1].holiday && consecutive(day - 1, day)) {
        holidayBands.at(-1).end = day;
      } else {
        holidayBands.push({start: day, end: day});
      }
    });
    const dashPatterns = {'小学': [], '初中': [4, 2], '高中': [2, 2]};
    series = departments.map(({name, color, totals}) => ({
      name, color, dash: dashPatterns[name],
      values: totals.map(connectionRate),
    })).filter(item => item.values.some(value => value !== null));
    empty.hidden = Boolean(series.length);
    plot.hidden = legend.hidden = !series.length;
    activeDay = null;
    tooltip.hidden = true;
    legend.replaceChildren(...series.map(({name, color}) => {
      const button = legendItem('button', name, color);
      button.type = 'button';
      const sync = () => button.setAttribute('aria-pressed', String(!hidden.has(name)));
      button.addEventListener('click', () => {
        if (hidden.has(name)) hidden.delete(name);
        else hidden.add(name);
        sync();
        clearDay();
        draw();
      });
      sync();
      return button;
    }), holidayKey);
    draw();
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
    const exportButton = document.querySelector('#trend-export');
    const exportError = document.querySelector('#trend-export-error');
    const outlierStatus = document.querySelector('#trend-outlier-status');
    let exportRows = [];
    exportButton.addEventListener('click', () => {
      exportError.textContent = '';
      try {
        const headers = ['日期', '学部', '接通线索量', '例子量', '接通转率'];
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
      let outlierCount = 0;
      for (const {totals} of departments) {
        totals.forEach((total, index) => {
          if (total && total[0] < smallSampleLimit && connectionRate(total) >= spikeRate) {
            totals[index] = null;
            outlierCount++;
          }
        });
      }
      outlierStatus.textContent = outlierCount
        ? `已隐藏 ${outlierCount} 个小样本异常点（接通线索量少于 ${smallSampleLimit} 且转率达到 ${spikeRate * 100}%），导出同步排除。`
        : '';
      outlierStatus.hidden = !outlierCount;
      connected(selectedDays, departments);
      exportRows = selectedDays.flatMap(({date}, index) => departments.flatMap(({name, totals}) => {
        const total = totals[index];
        return total ? [[date, name, ...total, [connectionRate(total), '0.00%']]] : [];
      }));
      exportButton.disabled = !exportRows.length;
      exportError.textContent = '';
    };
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
