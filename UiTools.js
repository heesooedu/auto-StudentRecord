// 생기부 도우미의 '도구' 화면(공통문구 · 행발 추천 · 수동추가 · 채점)용 서버 함수
// 생성 로직은 Code.js의 기존 함수를 그대로 쓰고, 여기서는 화면 입출력만 다룬다.

const MANUAL_IMPORT_ROW_LIMIT = 2000;
const MANUAL_ROW_LIMIT = 500;

// --- 공통문구 -------------------------------------------------------------

function uiGetCommonPhrases() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES.commonPhrases);
  if (!sh) return { prompt: '', sourceText: '', count: 10, phrases: [] };

  const input = sh.getRange(2, 1, 1, 4).getValues()[0];
  const count = Number(input[3] || 0);
  const total = getCommonPhraseTotal_();
  const rowCount = Math.max(sh.getLastRow() - 2, total, count, 0);
  const phrases = [];
  let pending = 0;

  if (rowCount > 0) {
    const range = sh.getRange(3, 2, rowCount, 1);
    const values = range.getValues();
    const notes = range.getNotes();
    // countPendingCommonPhrases_와 같은 값: 만들 개수 안에서 아직 빈 칸
    pending = values.slice(0, total).filter(r => !String(r[0] || '').trim()).length;

    values.forEach((r, i) => {
      const text = String(r[0] || '').trim();
      const note = String(notes[i][0] || '').trim();
      if (!text && !note) return;
      // 중복검사 메모는 화면에서 따로 표시하므로 오류 메모만 넘긴다.
      phrases.push({ row: i + 3, text, error: text ? '' : note });
    });
  }

  return {
    prompt: String(input[0] || ''),
    sourceText: String(input[1] || ''),
    count: count || 10,
    phrases,
    pending,
  };
}

// 멈춘 공통문구를 지우지 않고 빈 칸만 이어서 만든다.
function uiResumeCommonPhrases() {
  requireCurrentAiApiKey_();
  const result = runWithCollectedUi_(() => startAutoCommonPhraseTrigger_());
  return Object.assign(result, { status: uiGetStatus(), data: uiGetCommonPhrases() });
}

function uiStartCommonPhrases(input) {
  requireCurrentAiApiKey_();
  const prompt = String((input && input.prompt) || '').trim();
  const sourceText = String((input && input.sourceText) || '').trim();
  const count = Number(input && input.count);

  if (!prompt) throw new Error('어떤 문구를 만들지 지시사항을 입력하세요.');
  if (!sourceText) throw new Error('바탕이 되는 문구를 입력하세요.');
  if (!Number.isInteger(count) || count < 1 || count > 200) throw new Error('만들 개수는 1~200 사이의 숫자로 입력하세요.');

  const sh = ensureCommonPhraseSheet_();
  sh.getRange(2, 1, 1, 2).setValues([[prompt, sourceText]]);
  sh.getRange(2, 4).setValue(count);
  SpreadsheetApp.flush();

  const result = runWithCollectedUi_(() => generateCommonPhrases());
  return Object.assign(result, { status: uiGetStatus(), data: uiGetCommonPhrases() });
}

function uiUpdateCommonPhrase(row, expected, text) {
  return withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.commonPhrases);
    row = Number(row);
    if (row < 3 || row > sh.getLastRow()) throw new Error('수정할 문구를 찾을 수 없습니다. 새로고침해 주세요.');

    const cell = sh.getRange(row, 2);
    if (String(cell.getValue() || '').trim() !== String(expected || '').trim()) {
      throw new Error('시트 내용이 바뀌어 저장하지 못했습니다. 새로고침한 뒤 다시 시도해 주세요.');
    }

    const value = String(text || '').trim();
    cell.setValue(value);
    sh.getRange(row, 3).setFormula(`=IF(B${row}="","",2*LENB(B${row})-LEN(B${row}))`);

    return { row, text: value };
  });
}

// 문구 하나를 지우고 아래 문구를 한 칸씩 올린다. 바이트 수식도 함께 올라간다.
function uiDeleteCommonPhrase(row, expected) {
  withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.commonPhrases);
    row = Number(row);
    if (row < 3 || row > sh.getLastRow()) throw new Error('지울 문구를 찾을 수 없습니다. 새로고침해 주세요.');
    if (String(sh.getRange(row, 2).getValue() || '').trim() !== String(expected || '').trim()) {
      throw new Error('시트 내용이 바뀌어 지우지 못했습니다. 새로고침한 뒤 다시 시도해 주세요.');
    }
    sh.getRange(row, 2, 1, 2).deleteCells(SpreadsheetApp.Dimension.ROWS);
    // 지운 만큼 만들 개수도 줄여야 아래로 생긴 빈 칸을 남은 작업으로 세지 않는다.
    const run = getCommonPhraseRun_();
    if (run && Number(run.total || 0) >= row - 2) {
      run.total = Number(run.total) - 1;
      saveCommonPhraseRun_(run);
    }
  });

  return uiGetCommonPhrases();
}

function uiClearCommonPhrases() {
  withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.commonPhrases);
    const rows = sh.getLastRow() - 2;
    if (rows > 0) {
      const range = sh.getRange(3, 2, rows, 2);
      range.clearContent();
      range.clearNote();
    }
    const run = getCommonPhraseRun_();
    if (run) {
      run.total = 0;
      saveCommonPhraseRun_(run);
    }
  });

  return uiGetCommonPhrases();
}

// --- 행발 추천 ------------------------------------------------------------

const BEHAVIOR_INPUT_FIELDS = ['studentName', 'selectedTraits', 'customTraits', 'positiveObservation', 'improvementNeeded', 'growthEvidence'];

function uiListBehaviorRows() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES.behaviorRecommendations);
  const result = { traits: BEHAVIOR_TRAIT_KEYWORDS, negativeTraits: BEHAVIOR_NEGATIVE_TRAIT_KEYWORDS, rows: [] };
  if (!sh) return result;

  const h = headerMap_(sh);
  // 시트 드롭다운에 아직 없는 기본 특성도 고를 수 있게 뒤에 붙인다(저장할 때 '목록에 없는 특성' 칸으로 간다).
  const sheetTraits = behaviorTraitOptions_(sh, h);
  result.traits = sheetTraits.concat(BEHAVIOR_TRAIT_KEYWORDS.filter(t => !sheetTraits.includes(t)));
  if (sh.getLastRow() < 2) return result;

  const lastRow = sh.getLastRow();
  const lastCol = Math.max(sh.getLastColumn(), BEHAVIOR_RECOMMENDATION_HEADERS.length);
  const values = sh.getRange(2, 1, lastRow - 1, lastCol).getValues();
  const notes = h.recommendedRecord ? sh.getRange(2, h.recommendedRecord, lastRow - 1, 1).getNotes() : [];

  values.forEach((r, i) => {
    const item = { row: i + 2 };
    BEHAVIOR_RECOMMENDATION_HEADERS.forEach(field => {
      item[field] = h[field] ? toClientValue_(r[h[field] - 1]) : '';
    });
    item.note = notes[i] ? String(notes[i][0] || '') : '';

    const hasAny = BEHAVIOR_INPUT_FIELDS.some(field => String(item[field] || '').trim() !== '') || String(item.recommendedRecord || '').trim() !== '';
    if (hasAny) result.rows.push(item);
  });

  return result;
}

// 시트의 드롭다운 목록을 그대로 쓴다. 드롭다운이 없으면 기본 목록을 쓴다.
function behaviorTraitOptions_(sh, h) {
  if (!h.selectedTraits) return BEHAVIOR_TRAIT_KEYWORDS;
  const rule = sh.getRange(2, h.selectedTraits).getDataValidation();
  if (!rule || rule.getCriteriaType() !== SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) return BEHAVIOR_TRAIT_KEYWORDS;
  const options = (rule.getCriteriaValues()[0] || []).map(v => String(v || '').trim()).filter(Boolean);
  return options.length ? options : BEHAVIOR_TRAIT_KEYWORDS;
}

function uiAddBehaviorStudents(names) {
  const list = (names || []).map(n => String(n || '').trim()).filter(Boolean);
  if (list.length === 0) throw new Error('추가할 학생 이름을 입력하세요.');

  withDocumentLock_(() => {
    const sh = ensureBehaviorRecommendationSheet_();
    const h = headerMap_(sh);
    const startRow = Math.max(sh.getLastRow(), 1) + 1;
    sh.getRange(startRow, h.studentName, list.length, 1).setValues(list.map(n => [sheetSafeText_(n)]));
  });

  styleBehaviorRecommendationSheet_();
  log_('uiAddBehaviorStudents', 'OK', `행발문구추천 시트에 ${list.length}명 추가`);
  return uiListBehaviorRows();
}

function uiSaveBehaviorRow(row, expectedName, data) {
  return withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.behaviorRecommendations);
    const h = assertBehaviorRow_(sh, row, expectedName);
    const values = Object.assign({}, data);
    // 쓰기 전에 행을 읽어 두고, 쓴 칸만 바꿔 돌려준다. 쓴 뒤에 다시 읽으면 시트 반영(flush)을 기다려야 해서 느리다.
    const saved = readBehaviorRow_(sh, h, row, true);

    // 드롭다운에 없는 특성은 '목록에 없는 특성' 칸으로 옮긴다.
    if (values.selectedTraits !== undefined) {
      const allowed = behaviorTraitOptions_(sh, h);
      const picked = String(values.selectedTraits || '').split(',').map(t => t.trim()).filter(Boolean);
      const extra = picked.filter(t => !allowed.includes(t));
      values.selectedTraits = picked.filter(t => allowed.includes(t)).join(', ');
      if (extra.length) {
        const custom = String(values.customTraits !== undefined ? values.customTraits : sh.getRange(row, h.customTraits).getValue() || '')
          .split(',').map(t => t.trim()).filter(Boolean);
        values.customTraits = custom.concat(extra.filter(t => !custom.includes(t))).join(', ');
      }
    }

    const fields = BEHAVIOR_INPUT_FIELDS.filter(field => values[field] !== undefined && h[field]);
    const cols = fields.map(field => h[field]);
    const first = Math.min.apply(null, cols);
    const contiguous = fields.length > 0 && Math.max.apply(null, cols) - first + 1 === fields.length;

    try {
      if (contiguous) {
        // 입력 열이 붙어 있으면 한 번에 쓴다(칸마다 쓰면 느리다).
        const rowValues = [];
        fields.forEach(field => { rowValues[h[field] - first] = sheetSafeText_(String(values[field]).trim()); });
        sh.getRange(row, first, 1, fields.length).setValues([rowValues]);
      } else {
        fields.forEach(field => sh.getRange(row, h[field]).setValue(sheetSafeText_(String(values[field]).trim())));
      }
    } catch (err) {
      if (String(values.selectedTraits || '').includes(',')) {
        throw new Error('특성 칸 드롭다운이 여러 개 선택을 허용하지 않아요. 시트의 selectedTraits 열 → 데이터 확인에서 "여러 항목 선택 허용"을 켜거나, 특성을 하나만 골라 주세요.');
      }
      throw err;
    }

    fields.forEach(field => { saved[field] = String(values[field]).trim(); });
    return saved;
  });
}

function uiUpdateBehaviorRecord(row, expectedName, text) {
  return withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.behaviorRecommendations);
    const h = assertBehaviorRow_(sh, row, expectedName);
    const value = String(text || '').trim();

    sh.getRange(row, h.recommendedRecord).setValue(sheetSafeText_(value));
    applyNeisByteFormulas_(sh, h.recommendedRecord, h.byteCount, row, 1);

    return readBehaviorRow_(sh, h, row);
  });
}

// 결과를 지우면 다음 [추천 문구 만들기] 때 다시 만든다.
function uiResetBehaviorResult(row, expectedName) {
  return withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.behaviorRecommendations);
    const h = assertBehaviorRow_(sh, row, expectedName);

    sh.getRange(row, h.recommendedRecord, 1, 3).clearContent();
    sh.getRange(row, h.recommendedRecord).clearNote();

    return readBehaviorRow_(sh, h, row);
  });
}

function uiDeleteBehaviorRow(row, expectedName) {
  withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.behaviorRecommendations);
    assertBehaviorRow_(sh, row, expectedName);
    sh.deleteRow(row);
  });

  return uiListBehaviorRows();
}

// 입력한 특성·관찰 내용은 두고 추천 문구만 모두 지운다.
function uiClearBehaviorResults() {
  withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.behaviorRecommendations);
    const h = headerMap_(sh);
    const rows = sh.getLastRow() - 1;
    if (rows < 1 || !h.recommendedRecord) return;

    const range = sh.getRange(2, h.recommendedRecord, rows, 3);
    range.clearContent();
    range.clearNote();
  });

  return uiListBehaviorRows();
}

function uiDeleteAllBehaviorRows() {
  withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.behaviorRecommendations);
    deleteRowsFrom_(sh, 2);
  });

  return uiListBehaviorRows();
}

function uiStartBehavior() {
  requireCurrentAiApiKey_();
  const result = runWithCollectedUi_(() => generateBehaviorRecommendationsCore_());
  return Object.assign(result, { status: uiGetStatus(), data: uiListBehaviorRows() });
}

function assertBehaviorRow_(sh, row, expectedName) {
  const h = headerMap_(sh);
  const missing = BEHAVIOR_RECOMMENDATION_HEADERS.filter(header => !h[header]);
  if (missing.length) throw new Error(`행발문구추천 시트에 필요한 열이 없습니다: ${missing.join(', ')}`);

  row = Number(row);
  if (row < 2 || row > sh.getLastRow()) throw new Error('학생 행을 찾을 수 없습니다. 새로고침해 주세요.');

  const name = String(sh.getRange(row, h.studentName).getValue() || '').trim();
  if (name !== String(expectedName || '').trim()) {
    throw new Error('시트 내용이 바뀌어 저장하지 못했습니다. 새로고침한 뒤 다시 시도해 주세요.');
  }

  return h;
}

// skipFlush: 아직 아무것도 쓰지 않았으면 반영을 기다릴 필요가 없다.
function readBehaviorRow_(sh, h, row, skipFlush) {
  if (!skipFlush) SpreadsheetApp.flush();
  const lastCol = Math.max(sh.getLastColumn(), BEHAVIOR_RECOMMENDATION_HEADERS.length);
  const values = sh.getRange(row, 1, 1, lastCol).getValues()[0];
  const item = { row };

  BEHAVIOR_RECOMMENDATION_HEADERS.forEach(field => {
    item[field] = toClientValue_(values[h[field] - 1]);
  });
  item.note = String(sh.getRange(row, h.recommendedRecord).getNote() || '');

  return item;
}

// --- 수동추가 -------------------------------------------------------------

function getManualData_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(MANUAL_SHEET_NAME);
  if (!sh) return { exists: false };

  const config = getConfigMap_();
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const headerValues = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const headers = headerValues.map((name, i) => ({
    col: i + 1,
    letter: colToA1_(i + 1),
    name: String(name || '').trim(),
  }));

  let manualConfig = null;
  let configError = '';
  try {
    manualConfig = getManualRecordConfig_(config);
  } catch (err) {
    configError = String(err.message || err);
  }

  const result = {
    exists: true,
    headers,
    configured: !!manualConfig,
    configError,
    startRow: manualConfig ? manualConfig.startRow : Math.max(Number(config.MANUAL_START_ROW || 2), 1),
    inputCols: manualConfig ? manualConfig.inputCols : [],
    outputCol: manualConfig ? manualConfig.outputCol : 0,
    rows: [],
    pendingCount: 0,
    errorCount: 0,
    handledCount: 0,
    truncated: false,
  };

  if (!manualConfig) return result;

  const lastRow = sh.getLastRow();
  if (lastRow < manualConfig.startRow) return result;

  const rowCount = lastRow - manualConfig.startRow + 1;
  const readCols = Math.max(lastCol, manualConfig.byteCol);
  const fullHeaders = readCols === lastCol ? headerValues : sh.getRange(1, 1, 1, readCols).getValues()[0];
  const values = sh.getRange(manualConfig.startRow, 1, rowCount, readCols).getValues();
  const notes = sh.getRange(manualConfig.startRow, manualConfig.outputCol, rowCount, 1).getNotes();
  // 입력·출력 열이 아닌 앞쪽 열(번호, 이름 등)을 행 구분용으로 보여준다.
  const labelCols = [];
  for (let col = 1; col <= readCols && labelCols.length < 2; col++) {
    if (!manualConfig.inputCols.includes(col) && col !== manualConfig.outputCol && col !== manualConfig.byteCol) labelCols.push(col);
  }

  values.forEach((r, i) => {
    const input = buildManualInputFromRowValues_(r, fullHeaders, manualConfig.inputCols);
    const output = String(rowValueAt_(r, manualConfig.outputCol) || '').trim();
    const note = String(notes[i][0] || '').trim();
    const status = manualRowStatus_(input, output, note);
    if (status === '대기') result.pendingCount++;
    if (status === '오류') result.errorCount++;
    if (output || note) result.handledCount++;
    if (i >= MANUAL_ROW_LIMIT || (!input && !output)) return;
    result.rows.push({
      row: manualConfig.startRow + i,
      label: labelCols.map(col => String(rowValueAt_(r, col) || '').trim()).filter(Boolean).join(' '),
      input,
      output,
      note,
      status,
    });
  });

  result.truncated = lastRow - manualConfig.startRow + 1 > MANUAL_ROW_LIMIT;
  return result;
}

// 화면에서 읽은 CSV로 '수동추가' 시트를 새로 만든다. 맨 오른쪽에 생기부·바이트 열을 붙인다.
// 이미 있는 시트는 지우지 않고 이름을 바꿔 백업해 둔다.
function uiImportManualCsv(data) {
  const headers = ((data && data.headers) || []).map(h => String(h || '').trim());
  const rows = ((data && data.rows) || []).map(r => headers.map((_, i) => String((r || [])[i] == null ? '' : r[i])));
  const inputCols = ((data && data.inputCols) || []).map(Number).filter(n => n >= 1 && n <= headers.length);

  if (headers.length === 0 || headers.every(h => !h)) throw new Error('CSV 첫 줄에 열 이름이 없습니다.');
  if (rows.length === 0) throw new Error('CSV에 데이터 행이 없습니다.');
  if (rows.length > MANUAL_IMPORT_ROW_LIMIT) throw new Error(`한 번에 ${MANUAL_IMPORT_ROW_LIMIT}행까지 올릴 수 있습니다.`);
  if (inputCols.length === 0) throw new Error('AI에게 보낼 열을 하나 이상 고르세요.');

  const overwrite = !!(data && data.overwrite);
  const outputCol = headers.length + 1;
  let overwritten = false;
  const backupName = withDocumentLock_(() => {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const old = ss.getSheetByName(MANUAL_SHEET_NAME);
    const index = old ? old.getIndex() - 1 : ss.getNumSheets();
    let backup = '';
    if (old && overwrite) {
      if ((PropertiesService.getUserProperties().getProperty(AUTO_MANUAL_RECORD_TRIGGER_PROPERTY) || 'OFF') === 'ON') {
        throw new Error('수동추가 생기부를 만드는 중이라 시트를 덮어쓸 수 없습니다. 끝난 뒤 다시 시도하세요.');
      }
      ss.deleteSheet(old);
      overwritten = true;
    } else if (old) {
      backup = `${MANUAL_SHEET_NAME}_백업_${Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'MMdd_HHmmss')}`;
      old.setName(backup);
    }

    const sh = ss.insertSheet(MANUAL_SHEET_NAME, index);
    hideNewWorkSheet_(sh);
    const width = headers.length + 2;
    if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
    if (sh.getMaxRows() < rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows());

    // 학번 앞자리 0 등이 사라지지 않게 원본 열은 텍스트로 둔다.
    sh.getRange(1, 1, rows.length + 1, headers.length).setNumberFormat('@');
    sh.getRange(1, 1, 1, width)
      .setValues([headers.concat(['생기부', '바이트']).map(sheetSafeText_)])
      .setFontWeight('bold')
      .setBackground('#eaf4ff');
    sh.getRange(1, outputCol, 1, 2).setBackground('#fff2cc');
    sh.getRange(2, 1, rows.length, headers.length).setValues(rows.map(r => r.map(sheetSafeText_)));
    sh.setFrozenRows(1);
    inputCols.forEach(col => sh.setColumnWidth(col, 360));
    sh.setColumnWidth(outputCol, 420);
    sh.getRange(2, 1, rows.length, width).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP).setVerticalAlignment('top');
    return backup;
  });

  markNewManualSet_(data && data.title);
  writeConfigValues_({
    MANUAL_START_ROW: '2',
    MANUAL_INPUT_COLS: inputCols.map(colToA1_).join(','),
    MANUAL_OUTPUT_COL: colToA1_(outputCol),
  });

  log_('uiImportManualCsv', 'OK', `CSV ${rows.length}행으로 수동추가 시트 생성 (입력 ${inputCols.map(colToA1_).join(',')}, 출력 ${colToA1_(outputCol)})${backupName ? `, 기존 시트는 ${backupName}` : ''}${overwritten ? ', 기존 시트 덮어씀' : ''}`);
  return Object.assign(uiGetManual(), { imported: rows.length, backupName, overwritten });
}

function uiSaveManualSetup(setup) {
  const startRow = Number(setup && setup.startRow);
  const inputCols = ((setup && setup.inputCols) || []).map(Number).filter(n => n > 0);
  const outputCol = Number(setup && setup.outputCol);

  if (!Number.isInteger(startRow) || startRow < 2) throw new Error('시작 행은 2 이상의 숫자로 입력하세요.');
  if (inputCols.length === 0) throw new Error('AI에게 보낼 열을 하나 이상 고르세요.');
  if (!outputCol) throw new Error('생기부를 적을 열을 고르세요.');

  const patch = {
    MANUAL_START_ROW: String(startRow),
    MANUAL_INPUT_COLS: inputCols.map(colToA1_).join(','),
    MANUAL_OUTPUT_COL: colToA1_(outputCol),
  };

  // 기존 검사 로직으로 열 구성이 올바른지 먼저 확인한다.
  getManualRecordConfig_(patch);

  writeConfigValues_(patch);
  log_('uiSaveManualSetup', 'OK', `수동추가 열 설정: 입력 ${patch.MANUAL_INPUT_COLS}, 출력 ${patch.MANUAL_OUTPUT_COL}, 시작 ${startRow}행`);

  return uiGetManual();
}

function uiAddManualRow(valuesByCol) {
  withDocumentLock_(() => {
    const sh = getSheet_(MANUAL_SHEET_NAME);
    const cols = Object.keys(valuesByCol || {}).map(Number).filter(n => n > 0);
    if (cols.length === 0 || cols.every(col => !String(valuesByCol[col] || '').trim())) {
      throw new Error('추가할 내용을 입력하세요.');
    }

    const width = Math.max.apply(null, cols);
    const rowValues = [];
    for (let col = 1; col <= width; col++) rowValues.push(String(valuesByCol[col] || '').trim());

    const config = getManualRecordConfig_(getConfigMap_());
    const row = Math.max(sh.getLastRow() + 1, config.startRow);
    sh.getRange(row, 1, 1, width).setValues([rowValues.map(sheetSafeText_)]);
  });

  return uiGetManual();
}

function uiUpdateManualOutput(row, expectedInput, text) {
  return withDocumentLock_(() => {
    const ctx = assertManualRow_(row, expectedInput);
    const value = String(text || '').trim();

    ctx.sh.getRange(row, ctx.config.outputCol).setValue(sheetSafeText_(value));
    setManualByteFormula_(ctx.sh, row, ctx.config.outputCol);

    return { row: Number(row), output: value, data: uiGetManual() };
  });
}

// 결과와 메모를 지우면 다음 [생기부 만들기] 때 다시 만든다.
function uiResetManualOutput(row, expectedInput) {
  return withDocumentLock_(() => {
    const ctx = assertManualRow_(row, expectedInput);
    const cell = ctx.sh.getRange(row, ctx.config.outputCol);
    cell.clearContent();
    cell.clearNote();
    ctx.sh.getRange(row, ctx.config.byteCol).clearContent();

    return { row: Number(row), output: '', note: '', data: uiGetManual() };
  });
}

function uiDeleteManualRow(row, expectedInput) {
  withDocumentLock_(() => {
    const ctx = assertManualRow_(row, expectedInput);
    if (ctx.sh.getMaxRows() - ctx.sh.getFrozenRows() > 1) {
      ctx.sh.deleteRow(Number(row));
    } else {
      ctx.sh.getRange(Number(row), 1, 1, ctx.sh.getMaxColumns()).clearContent().clearNote();
    }
  });

  return uiGetManual();
}

// 원본 데이터는 두고 생기부 열과 바이트 열, 메모만 모두 지운다.
// 수동추가를 처음 상태로 되돌린다. '수동추가' 시트와 '수동추가_백업_…' 시트를 모두 지운다. 프롬프트는 그대로 둔다.
function uiResetManualAll() {
  const deleted = withDocumentLock_(() => {
    if ((PropertiesService.getUserProperties().getProperty(AUTO_MANUAL_RECORD_TRIGGER_PROPERTY) || 'OFF') === 'ON') {
      throw new Error('수동추가 생기부를 만드는 중이라 초기화할 수 없습니다. 끝난 뒤 다시 시도하세요.');
    }
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const targets = ss.getSheets().filter(sh => {
      const name = sh.getName();
      return name === MANUAL_SHEET_NAME || name.indexOf(`${MANUAL_SHEET_NAME}_백업_`) === 0;
    });
    if (targets.length >= ss.getSheets().length) throw new Error('스프레드시트에 시트가 하나는 남아 있어야 해서 지울 수 없습니다.');
    const names = targets.map(sh => sh.getName());
    targets.forEach(sh => ss.deleteSheet(sh));
    PropertiesService.getDocumentProperties().deleteProperty(MANUAL_FORM_URL_PROPERTY);
    clearManualSet_();
    return names;
  });
  log_('uiResetManualAll', 'OK', `수동추가 초기화: ${deleted.length ? deleted.join(', ') : '지울 시트 없음'}`);
  return Object.assign(uiGetManual(), { deletedSheets: deleted });
}

function uiClearManualOutputs() {
  withDocumentLock_(() => {
    const sh = getSheet_(MANUAL_SHEET_NAME);
    const config = getManualRecordConfig_(getConfigMap_());
    const rows = sh.getLastRow() - config.startRow + 1;
    if (rows < 1) return;

    const output = sh.getRange(config.startRow, config.outputCol, rows, 1);
    output.clearContent();
    output.clearNote();
    sh.getRange(config.startRow, config.byteCol, rows, 1).clearContent();
  });

  return uiGetManual();
}

function uiStartManual(options) {
  requireCurrentAiApiKey_();
  // 오류 메모가 있는 행은 만들기 대상에서 빠지므로, 메모를 지워 다시 만든다.
  if (options && options.retryErrors) {
    withDocumentLock_(() => {
      const sh = getSheet_(MANUAL_SHEET_NAME);
      const config = getManualRecordConfig_(getConfigMap_());
      const lastRow = sh.getLastRow();
      if (lastRow < config.startRow) return;
      const range = sh.getRange(config.startRow, config.outputCol, lastRow - config.startRow + 1, 1);
      const values = range.getValues();
      const notes = range.getNotes();
      notes.forEach((n, i) => {
        if (!String(values[i][0] || '').trim() && /^\[수동추가 오류\]/.test(String(n[0] || '').trim())) {
          sh.getRange(config.startRow + i, config.outputCol).clearNote();
        }
      });
    });
  }
  const result = runWithCollectedUi_(() => generateManualAddedRecords());
  return Object.assign(result, { status: uiGetStatus(), data: uiGetManual() });
}

// 화면을 연 뒤 행이 바뀌었을 수 있으므로, AI 입력 내용이 같을 때만 쓴다.
function assertManualRow_(row, expectedInput) {
  const sh = getSheet_(MANUAL_SHEET_NAME);
  const config = getManualRecordConfig_(getConfigMap_());
  row = Number(row);

  if (row < config.startRow || row > sh.getLastRow()) throw new Error('행을 찾을 수 없습니다. 새로고침해 주세요.');

  const readCols = Math.max(sh.getLastColumn(), config.byteCol);
  const headers = sh.getRange(1, 1, 1, readCols).getValues()[0];
  const values = sh.getRange(row, 1, 1, readCols).getValues()[0];

  if (buildManualInputFromRowValues_(values, headers, config.inputCols) !== String(expectedInput || '')) {
    throw new Error('시트 내용이 바뀌어 저장하지 못했습니다. 새로고침한 뒤 다시 시도해 주세요.');
  }

  return { sh, config };
}

// --- 공용 -----------------------------------------------------------------

// 시트에는 고정되지 않은 행이 하나는 남아 있어야 해서, 모두 지울 때는 마지막 한 행을 비워 둔다.
function deleteRowsFrom_(sh, startRow) {
  const lastRow = sh.getLastRow();
  if (lastRow < startRow) return;

  const count = lastRow - startRow + 1;
  if (sh.getMaxRows() - sh.getFrozenRows() > count) {
    sh.deleteRows(startRow, count);
  } else {
    if (count > 1) sh.deleteRows(startRow + 1, count - 1);
    sh.getRange(startRow, 1, 1, sh.getMaxColumns()).clearContent().clearNote();
  }
}

function withDocumentLock_(fn) {
  const lock = LockService.getDocumentLock();
  lock.waitLock(10000);

  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// --- 채점 -----------------------------------------------------------------

function listGradingSubmissions_() {
  return readSheetRecords_(SHEET_NAMES.submissions, [
    'submissionKey', 'studentNo', 'studentName', 'courseId', 'courseWorkId', 'courseName', 'assignmentTitle',
    'state', 'late', 'textChars', 'maxPoints', 'assignmentDescription',
  ], 'submissionKey');
}

function listGradingResults_() {
  return readSheetRecords_(SHEET_NAMES.gradingResults, [
    'submissionKey', 'gradeStatus', 'score', 'maxScore', 'reason', 'caution', 'teacherChecked', 'gradedAt', 'model',
  ], 'submissionKey');
}

// --- 채점: 수동추가 자료 ------------------------------------------------------
// '수동추가' 시트(파일·설문·손글씨 추출로 만든 것)의 행도 과제 하나로 보고 채점한다.
// 과제 키는 'manual|<묶음 id>'다. 시트를 새로 만들 때마다 묶음 id가 바뀌어, 예전 자료의 채점 결과와 섞이지 않는다.
// 학생 키는 학번·이름(없으면 앞쪽 열 값)으로 만들어 행을 지우거나 끼워 넣어도 결과가 다른 학생에게 붙지 않는다.
const MANUAL_GRADING_COURSE_ID = 'manual';
const MANUAL_SET_ID_PROPERTY = 'MANUAL_SET_ID';
const MANUAL_SET_TITLE_PROPERTY = 'MANUAL_SET_TITLE';

function isManualGradingKey_(key) {
  return String(key || '').indexOf(`${MANUAL_GRADING_COURSE_ID}|`) === 0;
}

function markNewManualSet_(title) {
  const props = PropertiesService.getDocumentProperties();
  props.setProperty(MANUAL_SET_ID_PROPERTY, Date.now().toString(36));
  props.setProperty(MANUAL_SET_TITLE_PROPERTY, String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80) || '수동추가 자료');
}

function clearManualSet_() {
  const props = PropertiesService.getDocumentProperties();
  props.deleteProperty(MANUAL_SET_ID_PROPERTY);
  props.deleteProperty(MANUAL_SET_TITLE_PROPERTY);
}

// 수동추가 시트가 없으면 null, 열 설정이 안 되어 있으면 submissions 없이 사유(error)를 돌려준다.
function manualGradingSource_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(MANUAL_SHEET_NAME);
  if (!sh) return null;

  const props = PropertiesService.getDocumentProperties();
  const setId = props.getProperty(MANUAL_SET_ID_PROPERTY) || 'sheet';
  const assignment = {
    key: `${MANUAL_GRADING_COURSE_ID}|${setId}`,
    courseId: MANUAL_GRADING_COURSE_ID,
    courseWorkId: setId,
    courseName: '수동추가',
    assignmentTitle: props.getProperty(MANUAL_SET_TITLE_PROPERTY) || '수동추가 자료',
  };

  let config;
  try {
    config = getManualRecordConfig_(getConfigMap_());
  } catch (err) {
    return { assignment, submissions: [], error: String(err.message || err) };
  }

  const lastRow = sh.getLastRow();
  if (lastRow < config.startRow) return { assignment, submissions: [] };

  const lastCol = Math.max(sh.getLastColumn(), Math.max.apply(null, config.inputCols));
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(v => String(v || '').trim());
  const range = sh.getRange(config.startRow, 1, lastRow - config.startRow + 1, lastCol);
  const values = range.getValues();
  const shown = range.getDisplayValues();

  const isDataCol = col => !config.inputCols.includes(col) && col !== config.outputCol && col !== config.byteCol;
  const findCol = re => headers.findIndex((name, i) => isDataCol(i + 1) && re.test(name)) + 1;
  const noCol = findCol(/학번|^번호$|출석\s*번호/);
  const nameCol = findCol(/이름|성명/);
  const hasStudentCols = !!(noCol || nameCol);
  // 학번·이름 열이 없으면(설문 등) 앞쪽 열 두 개(타임스탬프 등)로 행을 구분한다.
  const labelCols = hasStudentCols ? [noCol, nameCol].filter(Boolean) : [];
  for (let col = 1; !hasStudentCols && col <= lastCol && labelCols.length < 2; col++) {
    if (isDataCol(col) && headers[col - 1]) labelCols.push(col);
  }

  const seen = {};
  const submissions = [];
  values.forEach((r, i) => {
    const row = config.startRow + i;
    const text = buildManualInputFromRowValues_(r, headers, config.inputCols);
    const cell = col => (col ? String(shown[i][col - 1] || '').trim() : '');
    const labels = labelCols.map(cell);
    if (!text && labels.every(v => !v)) return;

    let id = labels.some(Boolean) ? labels.join('/').replace(/\|/g, '/') : `${row}행`;
    seen[id] = (seen[id] || 0) + 1;
    if (seen[id] > 1) id += `#${seen[id]}`;

    submissions.push({
      submissionKey: `${assignment.key}|${id}`,
      studentNo: hasStudentCols ? cell(noCol) : (labels.filter(Boolean).join(' ') || `${row}행`),
      studentName: hasStudentCols ? cell(nameCol) : '',
      email: '',
      courseId: assignment.courseId,
      courseWorkId: assignment.courseWorkId,
      courseName: assignment.courseName,
      assignmentTitle: assignment.assignmentTitle,
      state: '',
      late: '',
      textChars: text.length,
      maxPoints: '',
      assignmentDescription: '',
      extractedText: text,
      row,
    });
  });

  return { assignment, submissions };
}

// 클래스룸 제출물(수집을 마친 과제만)과 수동추가 자료를 함께 돌려준다.
function gradingSubmissions_(manualSource) {
  const listed = listedAssignmentKeys_();
  const classroom = listGradingSubmissions_().filter(s => listed.has(`${s.courseId}|${s.courseWorkId}`));
  const manual = manualSource === undefined ? manualGradingSource_() : manualSource;
  return classroom.concat(manual ? manual.submissions : []);
}

// 수집한 제출물이 있는 과제와 학생별 채점 상태를 돌려준다. 제출물 원문은 보내지 않는다.
function uiGetGrading() {
  const rubrics = getGradingRubricMap_();
  const resultByKey = {};
  listGradingResults_().forEach(r => { resultByKey[String(r.submissionKey)] = r; });

  const manual = manualGradingSource_();
  const assignments = new Map();
  const addAssignment = (assignmentKey, s) => {
    if (assignments.has(assignmentKey)) return;
    const rubric = rubrics[assignmentKey] || {};
    assignments.set(assignmentKey, {
      key: assignmentKey,
      courseName: s.courseName,
      assignmentTitle: s.assignmentTitle,
      maxPoints: s.maxPoints || '',
      description: s.assignmentDescription || '',
      maxScore: rubric.maxScore || '',
      rubric: rubric.rubric || '',
      mode: rubric.mode || '자동',
      manual: isManualGradingKey_(assignmentKey),
    });
  };

  const rows = gradingSubmissions_(manual).map(s => {
    const assignmentKey = `${s.courseId}|${s.courseWorkId}`;
    const result = resultByKey[String(s.submissionKey)] || {};
    addAssignment(assignmentKey, s);

    return {
      key: String(s.submissionKey),
      assignmentKey,
      row: result.row || 0,
      studentNo: s.studentNo,
      studentName: s.studentName,
      state: s.state,
      late: s.late,
      textChars: s.textChars,
      gradeStatus: result.gradeStatus || '',
      score: result.score === undefined ? '' : result.score,
      maxScore: result.maxScore === undefined ? '' : result.maxScore,
      reason: result.reason || '',
      caution: result.caution || '',
      teacherChecked: isChecked_(result.teacherChecked),
      gradedAt: result.gradedAt || '',
    };
  });

  // 수동추가 시트가 있으면 아직 행이 없어도 과제로 보여 줘야 기준을 미리 적을 수 있다.
  if (manual && !manual.error) addAssignment(manual.assignment.key, manual.assignment);

  return {
    assignments: Array.from(assignments.values()),
    rows,
    manual: manual
      ? { exists: true, key: manual.assignment.key, title: manual.assignment.assignmentTitle, count: manual.submissions.length, error: manual.error || '' }
      : { exists: false },
  };
}

// assignmentKeys는 과제 키 하나 또는 여러 개다. 여러 반 과제를 묶어 채점할 때 같은 기준을 과제마다 저장한다.
// mode: '자동' | '가점식' | '감점식'
function uiSaveGradingRubric(assignmentKeys, maxScore, rubric, mode) {
  const max = normalizeGradingMaxScore_(maxScore);
  const gradingMode = normalizeGradingMode_(mode);
  const text = String(rubric || '').trim();
  const keys = Array.from(new Set([].concat(assignmentKeys || []).map(String).filter(Boolean)));

  if (!max) throw new Error('만점은 0보다 큰 숫자로 적어 주세요.');
  if (!text) throw new Error('채점 기준을 입력해 주세요.');
  if (!keys.length) throw new Error('과제를 찾을 수 없습니다. 새로고침해 주세요.');

  const manual = manualGradingSource_();
  const submissions = listGradingSubmissions_().concat(manual ? [manual.assignment] : []);
  const savedAt = new Date();
  const rows = keys.map(key => {
    const submission = submissions.find(s => `${s.courseId}|${s.courseWorkId}` === key);
    if (!submission) throw new Error('과제를 찾을 수 없습니다. 새로고침해 주세요.');
    return [key, submission.courseName, submission.assignmentTitle, max, sheetSafeText_(text), savedAt, gradingMode];
  });

  withDocumentLock_(() => {
    ensureGradingSheets_();
    upsertByKey_(SHEET_NAMES.gradingRubrics, 'assignmentKey', rows);
  });

  if (rows.length > 1) log_('uiSaveGradingRubric', 'OK', `과제 ${rows.length}개에 같은 채점 기준 저장`);
  return uiGetGrading();
}

function uiQueueGrades(submissionKeys) {
  const keySet = new Set((submissionKeys || []).map(String));
  if (keySet.size === 0) throw new Error('채점할 제출물을 선택하세요.');

  return withDocumentLock_(() => {
    ensureGradingSheets_();

    const submissions = gradingSubmissions_().filter(s => keySet.has(String(s.submissionKey)));
    if (submissions.length === 0) throw new Error('선택한 제출물을 찾지 못했습니다. 새로고침해 주세요.');

    const rubrics = getGradingRubricMap_();
    if (submissions.some(s => !isGradingRubricReady_(rubrics[`${s.courseId}|${s.courseWorkId}`]))) {
      throw new Error('채점 기준과 만점을 먼저 저장해 주세요.');
    }

    const resultByKey = {};
    listGradingResults_().forEach(r => { resultByKey[String(r.submissionKey)] = r; });

    // 확인한 점수를 다시 채점하면 확인을 풀고, 초안에 넘긴 점수도 거둔다.
    const teacherGradeUpdates = [];
    const rows = submissions.map(s => {
      const key = String(s.submissionKey);
      const before = resultByKey[key];

      if (before && isChecked_(before.teacherChecked)) {
        teacherGradeUpdates.push({ key, next: '', previous: formatGradingTeacherGrade_(before.score, before.maxScore) });
      }

      return [key, s.studentNo, s.studentName, s.courseId, s.courseWorkId, s.courseName, s.assignmentTitle,
        '대기', '', '', '', '', false, '', '', ''];
    });

    upsertByKey_(SHEET_NAMES.gradingResults, 'submissionKey', rows);
    updateTeacherGrades_(teacherGradeUpdates);

    log_('uiQueueGrades', 'OK', `${rows.length}개 제출물을 채점 대기로 표시`);
    return { queued: rows.length };
  });
}

function uiStartGrades() {
  requireCurrentAiApiKey_();
  // 실행이 끊겨 '생성중'으로 남은 제출물도 이어서 채점한다.
  if (PropertiesService.getUserProperties().getProperty(AUTO_GRADING_TRIGGER_PROPERTY) !== 'ON') {
    withDocumentLock_(() => resetStatusValues_(SHEET_NAMES.gradingResults, 'gradeStatus', ['생성중'], '대기'));
  }

  const result = runWithCollectedUi_(() => startAutoGradingTrigger_());
  return Object.assign(result, { status: uiGetStatus(), data: uiGetGrading() });
}

// 점수·이유 수정과 [확인함]을 저장한다. 확인한 점수만 teacherGrade로 넘어간다.
function uiUpdateGrade(row, key, patch) {
  return withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.gradingResults);
    const h = headerMap_(sh);
    row = Number(row);

    if (row < 2 || row > sh.getLastRow()) throw new Error('수정할 행을 찾을 수 없습니다. 새로고침해 주세요.');

    const values = sh.getRange(row, 1, 1, sh.getLastColumn()).getValues()[0];
    if (String(rowValueAt_(values, h.submissionKey)) !== String(key)) {
      throw new Error('시트 내용이 바뀌어 저장하지 못했습니다. 새로고침한 뒤 다시 시도해 주세요.');
    }

    const maxScore = normalizeGradingMaxScore_(rowValueAt_(values, h.maxScore));
    const beforeScore = rowValueAt_(values, h.score);
    const beforeChecked = isChecked_(rowValueAt_(values, h.teacherChecked));
    if (!maxScore) throw new Error('채점이 끝난 제출물만 수정할 수 있습니다.');

    const fields = {};
    let score = beforeScore;

    if (patch && patch.score !== undefined) {
      score = readGradingScore_(patch.score, maxScore);
      if (score === null) throw new Error(`점수는 0~${maxScore} 사이의 숫자로 적어 주세요.`);
      fields.score = score;
    }

    if (patch && patch.reason !== undefined) fields.reason = String(patch.reason);

    const checked = patch && patch.teacherChecked !== undefined ? !!patch.teacherChecked : beforeChecked;
    fields.teacherChecked = checked;

    Object.keys(fields).forEach(field => {
      sh.getRange(row, h[field]).setValue(sheetSafeText_(fields[field]));
    });

    if (checked || beforeChecked) {
      updateTeacherGrades_([{
        key,
        next: checked ? formatGradingTeacherGrade_(score, maxScore) : '',
        previous: beforeChecked ? formatGradingTeacherGrade_(beforeScore, maxScore) : '',
      }]);
    }

    SpreadsheetApp.flush();

    return {
      score,
      reason: fields.reason !== undefined ? fields.reason : String(rowValueAt_(values, h.reason) || ''),
      teacherChecked: checked,
    };
  });
}

// items: [{row, key}] — 행 번호가 바뀌었을 수 있으므로 같은 행의 키가 일치할 때만 지운다.
function uiDeleteGrades(items) {
  const targets = (items || []).map(it => ({ row: Number(it.row), key: String(it.key) }));
  if (targets.length === 0) throw new Error('지울 항목을 선택하세요.');

  const deleted = withDocumentLock_(() => {
    const sh = getSheet_(SHEET_NAMES.gradingResults);
    const h = headerMap_(sh);
    const lastRow = sh.getLastRow();
    const lastCol = sh.getLastColumn();
    const values = sh.getRange(1, 1, lastRow, lastCol).getValues();

    const valid = targets.every(t => t.row >= 2 && t.row <= lastRow &&
      String(rowValueAt_(values[t.row - 1], h.submissionKey)) === t.key);
    if (!valid) throw new Error('시트 내용이 바뀌어 지우지 못했습니다. 새로고침한 뒤 다시 시도해 주세요.');

    const teacherGradeUpdates = targets
      .filter(t => isChecked_(rowValueAt_(values[t.row - 1], h.teacherChecked)))
      .map(t => ({
        key: t.key,
        next: '',
        previous: formatGradingTeacherGrade_(rowValueAt_(values[t.row - 1], h.score), rowValueAt_(values[t.row - 1], h.maxScore)),
      }));

    const rows = targets.map(t => t.row);
    deleteSheetRows_(sh, rows, lastCol);

    updateTeacherGrades_(teacherGradeUpdates);
    SpreadsheetApp.flush();
    return new Set(rows).size;
  });

  log_('uiDeleteGrades', 'OK', `채점 결과 ${deleted}개 삭제`);
  return { deleted, data: uiGetGrading() };
}

// assignmentKeys를 주면 그 과제(화면에서 고른 과제·묶음)의 결과만 받는다.
function exportGradingResults_(assignmentKeys) {
  const columns = [['studentNo', '번호'], ['studentName', '이름'], ['courseName', '수업'], ['assignmentTitle', '과제'],
    ['score', '점수'], ['maxScore', '만점'], ['reason', '이유'], ['caution', '확인할 점'],
    ['teacherChecked', '확인함'], ['gradeStatus', '상태'], ['gradedAt', '채점 시각']];
  const allowed = new Set(listedAssignmentKeys_());
  const manual = manualGradingSource_();
  if (manual) allowed.add(manual.assignment.key);
  const chosen = [].concat(assignmentKeys || []).map(String).filter(key => allowed.has(key));
  const keys = chosen.length ? new Set(chosen) : allowed;
  // 과제로 거르려면 submissionKey도 읽어야 한다(필드 목록에 없으면 레코드에 담기지 않는다).
  const records = readSheetRecords_(SHEET_NAMES.gradingResults, columns.map(c => c[0]).concat('submissionKey'), 'submissionKey')
    .filter(r => isSubmissionFromIncludedAssignment_(r.submissionKey, keys));
  const titles = Array.from(new Set(records.map(r => String(r.assignmentTitle || '').trim()).filter(Boolean)));

  return {
    fileName: titles.length === 1 ? `채점결과_${titles[0].replace(/[\\/:*?"<>|\[\]]/g, ' ').slice(0, 40).trim()}` : '채점결과',
    headers: columns.map(c => c[1]),
    rows: records.map(r => columns.map(c => c[0] === 'teacherChecked' ? (isChecked_(r[c[0]]) ? 'O' : '') : r[c[0]])),
  };
}

function uiGetManual() {
  return Object.assign(getManualData_(), {
    formUrl: PropertiesService.getDocumentProperties().getProperty(MANUAL_FORM_URL_PROPERTY) || '',
  });
}

// --- 구글 설문 응답 시트 링크로 가져오기 ----------------------------------------
// 시트 권한(spreadsheets.currentonly)으로는 다른 시트를 열 수 없어서, 이미 있는 drive.readonly 권한으로
// Drive API에서 엑셀 파일로 받아 화면에 넘긴다. 화면은 파일을 올렸을 때와 똑같이 읽는다.
const MANUAL_FORM_URL_PROPERTY = 'MANUAL_FORM_URL';
const DRIVE_EXPORT_LIMIT = 10 * 1024 * 1024;

function driveFetch_(path) {
  return UrlFetchApp.fetch(`https://www.googleapis.com/drive/v3/${path}`, {
    method: 'get',
    muteHttpExceptions: true,
    headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}` },
  });
}

function driveError_(res) {
  const code = res.getResponseCode();
  if (code === 403 || code === 404) {
    return new Error('이 계정으로 열 수 없는 시트예요. 시트 주인에게 이 계정으로 공유를 받은 뒤 다시 넣어 주세요.');
  }
  return new Error(`시트를 가져오지 못했어요. (Drive 오류 ${code}) 잠시 뒤 다시 시도해 주세요.`);
}

function uiFetchSheetFromUrl(url) {
  const text = String(url || '').trim();
  if (!text) throw new Error('구글 설문 응답 시트의 링크를 넣어 주세요.');
  if (/docs\.google\.com\/forms\/|forms\.gle\//.test(text)) {
    throw new Error('설문지 링크가 아니라 응답 시트 링크가 필요해요. 설문지 편집 화면의 [응답] 탭에서 [스프레드시트에서 보기]를 눌러 열린 시트의 주소를 넣어 주세요.');
  }
  const m = text.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/) || text.match(/[?&]id=([a-zA-Z0-9_-]{20,})/) || text.match(/\/file\/d\/([a-zA-Z0-9_-]{20,})/);
  if (!m) throw new Error('구글 시트 링크가 아니에요. 응답 시트를 연 뒤 주소창의 주소(docs.google.com/spreadsheets/d/… 로 시작)를 그대로 붙여 넣어 주세요.');
  const id = m[1];

  const metaRes = driveFetch_(`files/${id}?fields=name,mimeType,size&supportsAllDrives=true`);
  if (metaRes.getResponseCode() !== 200) throw driveError_(metaRes);
  const meta = JSON.parse(metaRes.getContentText());

  let res;
  let kind = 'xlsx';
  if (meta.mimeType === 'application/vnd.google-apps.spreadsheet') {
    res = driveFetch_(`files/${id}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}`);
  } else if (/spreadsheetml|ms-excel/.test(meta.mimeType)) {
    res = driveFetch_(`files/${id}?alt=media&supportsAllDrives=true`);
  } else if (/csv|tab-separated|text\/plain/.test(meta.mimeType)) {
    res = driveFetch_(`files/${id}?alt=media&supportsAllDrives=true`);
    kind = 'csv';
  } else {
    throw new Error(`'${meta.name}'은 시트 파일이 아니에요. 구글 시트 링크를 넣어 주세요.`);
  }
  if (res.getResponseCode() !== 200) {
    if (res.getResponseCode() === 403 && /exportSizeLimitExceeded/.test(res.getContentText())) {
      throw new Error('시트가 너무 커서 가져올 수 없어요. 필요한 시트만 남긴 사본을 만들어 그 링크를 넣거나, 파일로 내려받아 올려 주세요.');
    }
    throw driveError_(res);
  }
  const bytes = res.getContent();
  if (bytes.length > DRIVE_EXPORT_LIMIT) throw new Error('시트가 너무 커서 가져올 수 없어요. 파일로 내려받아 올려 주세요.');

  PropertiesService.getDocumentProperties().setProperty(MANUAL_FORM_URL_PROPERTY, text);
  log_('uiFetchSheetFromUrl', 'OK', `링크로 '${meta.name}' 시트를 가져옴`);
  return { name: meta.name, kind, base64: Utilities.base64Encode(bytes) };
}

// 링크로 다시 가져온 응답 중 '수동추가' 시트에 없는 행만 뒤에 붙인다.
// 타임스탬프 열이 있으면 타임스탬프로, 없으면 모든 열 값을 이어서 같은 행인지 본다.
function uiAppendManualRows(data) {
  const headers = ((data && data.headers) || []).map(h => String(h || '').trim());
  const rows = ((data && data.rows) || []).map(r => headers.map((_, i) => String((r || [])[i] == null ? '' : r[i])));
  if (!headers.length || !rows.length) throw new Error('가져온 시트에 데이터 행이 없어요.');
  if ((PropertiesService.getUserProperties().getProperty(AUTO_MANUAL_RECORD_TRIGGER_PROPERTY) || 'OFF') === 'ON') {
    throw new Error('수동추가 생기부를 만드는 중이라 행을 붙일 수 없어요. 끝난 뒤 다시 시도해 주세요.');
  }

  const added = withDocumentLock_(() => {
    const sh = getSheet_(MANUAL_SHEET_NAME);
    const config = getManualRecordConfig_(getConfigMap_());
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const existing = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
    const named = headers.map((h, i) => ({ h, i })).filter(x => x.h);
    const cols = named.map(x => existing.indexOf(x.h) + 1);
    const missing = named.filter((_, k) => cols[k] < 1).map(x => x.h);
    if (missing.length) {
      throw new Error(`지금 '수동추가' 시트에 ${missing.join('·')} 열이 없어 이어 붙일 수 없어요. 설문 문항이 바뀌었다면 [이 내용으로 시트 만들기]로 새로 만들어 주세요.`);
    }

    const tsAt = named.findIndex(x => /^(타임스탬프|timestamp)$/i.test(x.h));
    const keyOf = values => (tsAt >= 0 ? [values[tsAt]] : values).map(v => String(v == null ? '' : v).trim()).join('\u0001');
    const lastRow = sh.getLastRow();
    const seen = {};
    if (lastRow >= config.startRow) {
      const width = Math.max.apply(null, cols);
      const old = sh.getRange(config.startRow, 1, lastRow - config.startRow + 1, width).getDisplayValues();
      old.forEach(r => { seen[keyOf(cols.map(c => r[c - 1]))] = true; });
    }

    const fresh = rows
      .map(r => named.map(x => r[x.i]))
      .filter(v => v.some(x => String(x).trim()))
      .filter(v => {
        const key = keyOf(v);
        if (seen[key]) return false;
        seen[key] = true;
        return true;
      });
    if (!fresh.length) return 0;

    const width = Math.max.apply(null, cols);
    const block = fresh.map(v => {
      const line = Array(width).fill('');
      cols.forEach((col, k) => { line[col - 1] = v[k]; });
      return line;
    });
    const start = Math.max(lastRow + 1, config.startRow);
    sh.getRange(start, 1, block.length, width).setNumberFormat('@').setValues(block.map(r => r.map(sheetSafeText_)));
    sh.getRange(start, 1, block.length, Math.max(sh.getLastColumn(), width)).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP).setVerticalAlignment('top');
    return block.length;
  });

  log_('uiAppendManualRows', 'OK', `설문 새 응답 ${added}행을 수동추가 시트 뒤에 붙임`);
  return Object.assign(uiGetManual(), { appended: added });
}
