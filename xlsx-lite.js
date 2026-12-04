/* Single-sheet Excel exports for dashboards that also run as static pages. */
(() => {
  const encoder = new TextEncoder();
  const contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const sheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const officeRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageNamespace = 'http://schemas.openxmlformats.org/package/2006';
  const escapes = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'};
  const xml = value => String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/[&<>"]/g, char => escapes[char]);

  function filename(title, now = new Date()) {
    const parts = [now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes()];
    const stamp = now.getFullYear() + parts.map(value => String(value).padStart(2, '0')).join('');
    return title + '_' + stamp + '.xlsx';
  }

  function save(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const crcTable = Array.from({length: 256}, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value;
  });

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  }

  // OOXML files use ZIP. The stored method keeps the writer small and synchronous.
  function zip(files) {
    const local = [];
    const directory = [];
    let offset = 0;
    let directorySize = 0;
    for (const [path, source] of Object.entries(files)) {
      const name = encoder.encode(path);
      const data = encoder.encode(source);
      const crc = crc32(data);
      const header = new DataView(new ArrayBuffer(30));
      header.setUint32(0, 0x04034b50, true);
      header.setUint16(4, 20, true);
      header.setUint16(12, 33, true); // DOS date 1980-01-01
      header.setUint32(14, crc, true);
      header.setUint32(18, data.length, true);
      header.setUint32(22, data.length, true);
      header.setUint16(26, name.length, true);

      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      new Uint8Array(entry.buffer).set(new Uint8Array(header.buffer, 4, 26), 6);
      entry.setUint32(42, offset, true);

      local.push(header.buffer, name, data);
      directory.push(entry.buffer, name);
      offset += header.byteLength + name.length + data.length;
      directorySize += entry.byteLength + name.length;
    }

    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, directory.length / 2, true);
    end.setUint16(10, directory.length / 2, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...local, ...directory, end.buffer], {type: contentType + 'sheet'});
  }

  const formats = ['0.0%', '0.00%', '0.00', '[>=0.0001]0.00%;[<0]-0.00%;"<0.01%"'];
  const styles = `<styleSheet xmlns="${sheetNamespace}">
    <numFmts count="${formats.length}">${formats.map((format, index) =>
      `<numFmt numFmtId="${164 + index}" formatCode="${xml(format)}"/>`).join('')}</numFmts>
    <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
    <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
    <borders count="1"><border/></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${formats.length + 2}">
      <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
      <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
      ${formats.map((_, index) =>
        `<xf numFmtId="${164 + index}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('')}
    </cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;

  function cell(address, value, format) {
    if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return '';
    if (typeof value === 'number') {
      const index = formats.indexOf(format);
      const style = index === -1 ? 0 : index + 2;
      return `<c r="${address}" s="${style}"><v>${value}</v></c>`;
    }
    return `<c r="${address}" s="${format === 'header' ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  }

  function columnName(index) {
    let name = '';
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + (n - 1) % 26) + name;
    }
    return name;
  }

  function worksheet(headers, rows) {
    const columns = headers.map((_, index) => columnName(index));
    const widths = headers.map(header => Math.max(12, header.length * 2 + 2));
    function writeRow(values, index) {
      const entries = values.map((value, col) => {
        const [content, format] = Array.isArray(value) ? value : [value];
        if (typeof content === 'string') {
          widths[col] = Math.min(48, Math.max(widths[col], content.replace(/[^\x00-\xff]/g, '..').length + 2));
        }
        return cell(columns[col] + index, content, format);
      });
      return `<row r="${index}">${entries.join('')}</row>`;
    }

    const header = writeRow(headers.map(title => [title, 'header']), 1);
    const body = rows.map((row, index) => writeRow(row, index + 2)).join('');
    const cols = widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('');
    return `<worksheet xmlns="${sheetNamespace}">
      <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <cols>${cols}</cols><sheetData>${header}${body}</sheetData>
    </worksheet>`;
  }

  function download(title, headers, rows) {
    const name = filename(title);
    const workbook = zip({
      '[Content_Types].xml': `<Types xmlns="${packageNamespace}/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="${contentType}sheet.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${contentType}worksheet+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="${contentType}styles+xml"/>
      </Types>`,
      '_rels/.rels': `<Relationships xmlns="${packageNamespace}/relationships">
        <Relationship Id="rId1" Type="${officeRelationships}/officeDocument" Target="xl/workbook.xml"/>
      </Relationships>`,
      'xl/workbook.xml': `<workbook xmlns="${sheetNamespace}" xmlns:r="${officeRelationships}">
        <bookViews><workbookView/></bookViews>
        <sheets><sheet name="${xml(title)}" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageNamespace}/relationships">
        <Relationship Id="rId1" Type="${officeRelationships}/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="${officeRelationships}/styles" Target="styles.xml"/>
      </Relationships>`,
      'xl/worksheets/sheet1.xml': worksheet(headers, rows),
      'xl/styles.xml': styles,
    });
    save(workbook, name);
  }

  window.dashboardExcel = {filename, save, download};
})();
