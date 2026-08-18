/* ══════════════════════════════════════════════════════════════════════
   qlens/shop_diagnosis.js — 🩺 샵 진단 (v5.13.89 신설)

   사이드패널 전용 새 최상위 탭. QSM에서 내려받은 엑셀/CSV 4종을 업로드하면
   로컬(브라우저)에서만 파싱·분석해서 매출구조/SKU활용도/트래픽전환/마진 4가지를
   진단한다. 서버 전송 없음 — SheetJS(libs/xlsx.full.min.js, 로컬 번들)로 브라우저
   안에서만 읽는다.

   ⚠️ 자동 주간 분석은 만들지 않는다 — MV3 서비스워커는 브라우저가 꺼져 있으면
   백그라운드 실행이 안 된다. 대신 background/service_worker.js에 주간 알림
   (chrome.notifications)만 띄우고, 클릭하면 이 탭이 열리는 정도로 그친다.
   실제 분석은 사용자가 파일을 올릴 때만 실행된다.

   ── 입력 파일 4종 (실제 QSM 다운로드 샘플로 헤더 확정) ──────────────
   ① Transaction (거래) xlsx, 시트 'data', 13열:
      시작일,종료일,월,상품번호,판매자상품코드,상품명,브랜드명,
      거래금액,거래취소금액,취소분반영 거래금액,거래상품수량,취소상품수량,취소분반영 거래상품수량
   ② CVR(트래픽) xlsx, 시트 'data', 59열: 위 7열(시작일~브랜드명 동일) +
      유입채널(PV) 51열 + 합계(총페이지뷰)
   ③ ItemInfo(상품정보) xlsx, 시트 1번째, 50열. 1행=영문헤더(정본으로 사용),
      2행=한글라벨, 3행=필수/선택, 4행=가이드문구 — 실데이터는 5행부터.
   ④ 마진 CSV (📦 상품관리 시트 내보내기), 34열. 상태(idx22) 공란 행은
      시트 꼬리 여백이라 스킵.
   ══════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  const SD = root.SD = root.SD || {};
  SD.STORAGE_KEY = 'shopDiagSnapshots';
  SD.MAX_SNAPSHOTS = 20;

  // ── 업로드 파일 슬롯 정의 ──────────────────────────────────────────
  const FILE_SLOTS = [
    { key: 'tx',   label: '① 거래(Transaction) 엑셀', accept: '.xlsx,.xls', kind: 'xlsx' },
    { key: 'cvr',  label: '② 트래픽(CVR) 엑셀',        accept: '.xlsx,.xls', kind: 'xlsx' },
    { key: 'item', label: '③ 상품정보(ItemInfo) 엑셀',  accept: '.xlsx,.xls', kind: 'xlsx' },
    { key: 'margin', label: '④ 마진계산 CSV (상품관리 시트 내보내기)', accept: '.csv', kind: 'csv' },
  ];

  // 파싱된 원본 데이터 보관
  const _data = { tx: null, cvr: null, item: null, margin: null };

  /* ── 숫자/날짜 파싱 유틸 ── */
  // "₩9,800" / "9,800" / "-₩1,234" / "(1,234)" / 25.8(number) 전부 안전 파싱
  function _num(v) {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    let s = String(v).trim();
    if (!s) return 0;
    const neg = /^\(.*\)$/.test(s) || s.indexOf('-') >= 0;
    s = s.replace(/[₩¥,%()]/g, '').replace(/kg/gi, '').replace(/[^0-9.]/g, '');
    const n = parseFloat(s);
    if (!isFinite(n)) return 0;
    return neg && n > 0 ? -Math.abs(n) : n;
  }
  // 'YYYY-MM-DD' / 'YYYY/MM/DD HH:mm' 등 → Date | null
  function _parseDate(v) {
    if (!v) return null;
    if (v instanceof Date && !isNaN(v)) return v;
    let s = String(v).trim();
    if (!s) return null;
    s = s.split(/\s+/)[0].replace(/\//g, '-');
    const d = new Date(s + 'T00:00:00');
    return isNaN(d) ? null : d;
  }
  function _fmtDate(d) {
    if (!d) return '-';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function _daysBetween(a, b) {
    if (!a || !b) return null;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }
  function _fmtWon(n) { return '₩' + Math.round(n || 0).toLocaleString(); }
  // ★ Transaction/CVR의 거래금액은 큐텐재팬 판매통화인 ¥(엔화)다 — 마진 CSV의 ₩ 환산 필드와 혼동 금지.
  function _fmtYen(n) { return '¥' + Math.round(n || 0).toLocaleString(); }
  function _fmtPct(n) { return (n === null || n === undefined || !isFinite(n)) ? '—' : n.toFixed(1) + '%'; }

  /* ── xlsx/csv 읽기 ── */
  function _readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('파일 읽기 실패'));
      r.readAsArrayBuffer(file);
    });
  }
  async function _readXlsxRows(file) {
    if (typeof XLSX === 'undefined') throw new Error('xlsx 라이브러리(libs/xlsx.full.min.js)가 로드되지 않았습니다');
    const buf = await _readFileAsArrayBuffer(file);
    const wb = XLSX.read(buf, { type: 'array' });
    const sheetName = wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    // header:1 → 원본 2차원 배열 그대로. raw:false → 서식 적용된 표시값(날짜/통화 문자열)으로 통일해 파싱 모호성을 없앤다.
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
    return { sheetName, rows };
  }
  // 간단 RFC4180 CSV 파서 — 따옴표/콤마/CRLF 대응 (item_manager.js _parseSettlementCSV와 같은 방식, 이 파일은 독립 모듈이라 자체 보유)
  function _parseCsv(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);   // BOM 제거
    const rows = [];
    let row = [], field = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i], next = text[i + 1];
      if (inQuotes) {
        if (c === '"' && next === '"') { field += '"'; i++; }
        else if (c === '"') { inQuotes = false; }
        else { field += c; }
      } else {
        if (c === '"') inQuotes = true;
        else if (c === ',') { row.push(field); field = ''; }
        else if (c === '\r') { /* skip */ }
        else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
        else { field += c; }
      }
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.length > 1 || (r.length === 1 && r[0] !== ''));
  }

  /* ── ① Transaction 파싱 ── */
  const TX_HEADER = ['시작일', '종료일', '월', '상품번호', '판매자상품코드', '상품명', '브랜드명',
    '거래금액', '거래취소금액', '취소분반영 거래금액', '거래상품수량', '취소상품수량', '취소분반영 거래상품수량'];
  function _parseTx(rows) {
    const header = rows[0] || [];
    const idx = TX_HEADER.map(h => header.indexOf(h));
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !r[idx[3]]) continue;   // 상품번호 없으면 스킵
      out.push({
        periodStart: _parseDate(r[idx[0]]), periodEnd: _parseDate(r[idx[1]]),
        month: r[idx[2]], itemCode: String(r[idx[3]]).trim(),
        sellerCode: r[idx[4]] || '', name: r[idx[5]] || '', brand: r[idx[6]] || '',
        amountGross: _num(r[idx[7]]), amountCancel: _num(r[idx[8]]), amountNet: _num(r[idx[9]]),
        qtyGross: _num(r[idx[10]]), qtyCancel: _num(r[idx[11]]), qtyNet: _num(r[idx[12]]),
      });
    }
    return out;
  }

  /* ── ② CVR 파싱 ── */
  const CVR_BASE = ['시작일', '종료일', '월', '상품번호', '판매자상품코드', '상품명', '브랜드명'];
  function _parseCvr(rows) {
    const header = rows[0] || [];
    const idxBase = CVR_BASE.map(h => header.indexOf(h));
    const idxSelfHome    = header.indexOf('유입채널(PV) : 홈(메인페이지)_전체');
    const idxMegaDiscount = header.indexOf('유입채널(PV) : 홈(메인페이지)_메가할인');
    const idxMegapon      = header.indexOf('유입채널(PV) : 홈(메인페이지)_메가포');
    const idxPromoAll     = header.indexOf('유입채널(PV) : 프로모션페이지_전체');
    const idxExternalAll  = header.indexOf('유입채널(PV) : 외부유입_전체');
    const idxDirectUrl    = header.indexOf('유입채널(PV) : URL직접입력');
    const idxEtc          = header.indexOf('유입채널(PV) : 기타');
    const idxTotal        = header.indexOf('유입채널(PV) : 합계(총페이지뷰)');
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !r[idxBase[3]]) continue;
      const pv = _num(r[idxTotal]);
      const pvExternal = _num(r[idxExternalAll]);
      const pvDirect = _num(r[idxDirectUrl]);
      const pvEtc = _num(r[idxEtc]);
      const pvSelf = Math.max(0, pv - pvExternal - pvDirect - pvEtc);
      const pvEvent = _num(r[idxMegaDiscount]) + _num(r[idxMegapon]) + _num(r[idxPromoAll]);
      out.push({
        periodStart: _parseDate(r[idxBase[0]]), periodEnd: _parseDate(r[idxBase[1]]),
        itemCode: String(r[idxBase[3]]).trim(),
        pv, pvSelf, pvExternal, pvDirect, pvEtc, pvEvent,
      });
    }
    return out;
  }

  /* ── ③ ItemInfo 파싱 — 영문 헤더(1행) 정본, 실데이터는 numeric item_number로 판별해 메타행 스킵 ── */
  const ITEMINFO_FIELDS = { itemCode: 'item_number', status: 'item_status_Y/N/D', startDate: 'start_date',
    name: 'item_name', priceYen: 'price_yen', qty: 'quantity', weightKg: 'item_weight', keywords: 'search_keyword' };
  function _parseItemInfo(rows) {
    const header = rows[0] || [];
    const idx = {};
    Object.keys(ITEMINFO_FIELDS).forEach(k => { idx[k] = header.indexOf(ITEMINFO_FIELDS[k]); });
    const out = [];
    const seen = new Set();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const codeRaw = r[idx.itemCode];
      // 메타 행(필수입력/선택입력/가이드문구 등) 스킵 — item_number가 순수 숫자일 때만 실데이터로 인정
      if (!codeRaw || !/^\d+$/.test(String(codeRaw).trim())) continue;
      const itemCode = String(codeRaw).trim();
      if (seen.has(itemCode)) continue;   // 중복 방지(내보내기 중복행 대비)
      seen.add(itemCode);
      out.push({
        itemCode, status: (r[idx.status] || '').trim(), startDate: _parseDate(r[idx.startDate]),
        name: r[idx.name] || '', priceYen: _num(r[idx.priceYen]), qty: _num(r[idx.qty]),
        weightKg: _num(r[idx.weightKg]), keywords: r[idx.keywords] || '',
      });
    }
    return out;
  }

  /* ── ④ 마진 CSV 파싱 ── */
  const MARGIN_HEADER = ['ItemCode', '브랜드명', '한국어 상품명', '일본어 상품명', '소싱처', '소싱처URL',
    '소싱가(₩)', '무게(kg)', '배대지비용(₩)', '배송사', '목표마진율(%)', '수수료+포장(₩)', '총원가(₩)',
    '현재QSM가(¥)', '고객배송비(¥)', '평상시가(¥)', '메가포가(¥)', '메가와리가(¥)', '판매가원환산(₩)',
    '총비용(₩)', '이익(₩)', '실제마진율(%)', '상태', '메모', '마지막업데이트', '상품종류', '구성품수',
    '브랜드코드', '수수료율(%)', '등록일시', '실측배송비(₩)', '실측배송비 확인일', '실측포장비(₩)', '실측포장비 확인일'];
  function _parseMargin(csvRows) {
    const header = csvRows[0] || [];
    const idxCode = header.indexOf('ItemCode');
    const idxStatus = header.indexOf('상태');
    const idxWeight = header.indexOf('무게(kg)');
    const idxProfit = header.indexOf('이익(₩)');
    const idxMarginPct = header.indexOf('실제마진율(%)');
    const idxKrTitle = header.indexOf('한국어 상품명');
    const idxCarrier = header.indexOf('배송사');
    const out = [];
    for (let i = 1; i < csvRows.length; i++) {
      const r = csvRows[i];
      if (!r || !r[idxCode] || !String(r[idxCode]).trim()) continue;
      if (idxStatus >= 0 && !String(r[idxStatus] || '').trim()) continue;   // 상태 공란 = 시트 꼬리 여백, 스킵
      out.push({
        itemCode: String(r[idxCode]).trim(),
        name: r[idxKrTitle] || '',
        weightKg: _num(r[idxWeight]),
        profitKrw: _num(r[idxProfit]),
        marginPct: _num(r[idxMarginPct]),
        status: (r[idxStatus] || '').trim(),
        carrier: r[idxCarrier] || '',
      });
    }
    return out;
  }

  /* ══════════════════════════════════════════════════════
     팩트 테이블 결합 — Transaction × CVR (상품번호+시작일 키)
  ══════════════════════════════════════════════════════ */
  function _buildFacts() {
    const cvrMap = new Map();
    (_data.cvr || []).forEach(c => {
      const key = c.itemCode + '|' + _fmtDate(c.periodStart);
      cvrMap.set(key, c);
    });
    return (_data.tx || []).map(t => {
      const c = cvrMap.get(t.itemCode + '|' + _fmtDate(t.periodStart)) || {};
      return {
        itemCode: t.itemCode, name: t.name, brand: t.brand,
        periodStart: t.periodStart, periodEnd: t.periodEnd,
        revenue: t.amountNet, qty: t.qtyNet,
        pv: c.pv || 0, pvSelf: c.pvSelf || 0, pvEvent: c.pvEvent || 0,
      };
    });
  }

  /* ── 모드별 기간 필터 ── */
  function _distinctPeriods(facts) {
    const map = new Map();
    facts.forEach(f => { if (f.periodEnd) map.set(_fmtDate(f.periodEnd), f.periodEnd); });
    return Array.from(map.values()).sort((a, b) => b - a);   // 최신 먼저
  }
  function _selectByMode(facts, mode, eventDateStr) {
    if (mode === 'all' || !facts.length) return { current: facts, prev: null, label: '전체기간' };
    const periods = _distinctPeriods(facts);
    if (mode === 'last1') {
      const latest = periods[0];
      const cur = facts.filter(f => f.periodEnd && _fmtDate(f.periodEnd) === _fmtDate(latest));
      return { current: cur, prev: null, label: `최근 1기간 (~${_fmtDate(latest)})` };
    }
    if (mode === 'last2') {
      const latest = periods[0], before = periods[1];
      const cur = facts.filter(f => f.periodEnd && _fmtDate(f.periodEnd) === _fmtDate(latest));
      const prev = before ? facts.filter(f => f.periodEnd && _fmtDate(f.periodEnd) === _fmtDate(before)) : null;
      return { current: cur, prev, label: `최근기간(~${_fmtDate(latest)}) vs 직전기간(~${before ? _fmtDate(before) : '없음'})` };
    }
    if (mode === 'event') {
      const eventDate = eventDateStr ? _parseDate(eventDateStr) : null;
      if (!eventDate) return { current: facts, prev: null, label: '전체기간 (이벤트 종료일 미입력)' };
      const inEvent = f => f.periodStart && f.periodEnd && f.periodStart <= eventDate && eventDate <= f.periodEnd;
      const cur = facts.filter(inEvent);
      const prev = facts.filter(f => !inEvent(f));
      return { current: cur.length ? cur : facts, prev: cur.length ? prev : null,
        label: cur.length ? `이벤트기간(종료일 ${_fmtDate(eventDate)} 포함) vs 평상시기간` : '이벤트기간에 해당하는 데이터 없음 — 전체기간으로 표시' };
    }
    return { current: facts, prev: null, label: '전체기간' };
  }

  /* ══════════════════════════════════════════════════════
     분석 모듈 4종
  ══════════════════════════════════════════════════════ */

  // ① 매출구조 — Pareto + 이벤트 의존도
  function analyzeRevenueStructure(facts) {
    const byItem = new Map();
    facts.forEach(f => {
      const e = byItem.get(f.itemCode) || { itemCode: f.itemCode, name: f.name, revenue: 0, qty: 0, pv: 0, pvEvent: 0 };
      e.revenue += f.revenue; e.qty += f.qty; e.pv += f.pv; e.pvEvent += f.pvEvent;
      if (f.name) e.name = f.name;
      byItem.set(f.itemCode, e);
    });
    const list = Array.from(byItem.values()).filter(x => x.revenue > 0).sort((a, b) => b.revenue - a.revenue);
    const totalRevenue = list.reduce((s, x) => s + x.revenue, 0);
    let cum = 0, paretoCount = 0;
    for (const x of list) {
      cum += x.revenue; paretoCount++;
      if (totalRevenue > 0 && cum / totalRevenue >= 0.8) break;
    }
    const eventDependent = list
      .map(x => ({ ...x, eventRatio: x.pv > 0 ? x.pvEvent / x.pv : 0 }))
      .filter(x => x.eventRatio >= 0.5 && x.pv >= 10)
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 15);
    return {
      totalRevenue, totalProducts: list.length, paretoCount,
      paretoPct: list.length ? Math.round((paretoCount / list.length) * 1000) / 10 : 0,
      top10: list.slice(0, 10),
      eventDependent,
    };
  }

  // ② SKU 활용도 — 게시일 버킷 + 무판매 후보. ★ 항상 전체(mode 무관) Transaction 범위로 판매여부 판정
  function analyzeSkuUtilization(itemInfoRows, allFacts) {
    const soldSet = new Set();
    allFacts.forEach(f => { if (f.revenue > 0) soldSet.add(f.itemCode); });
    const today = new Date();
    const buckets = [
      { label: '30일 미만', min: 0, max: 30, total: 0, unsold: 0 },
      { label: '30~90일', min: 30, max: 90, total: 0, unsold: 0 },
      { label: '90~180일', min: 90, max: 180, total: 0, unsold: 0 },
      { label: '180~365일', min: 180, max: 365, total: 0, unsold: 0 },
      { label: '365일 이상', min: 365, max: Infinity, total: 0, unsold: 0 },
    ];
    const longUnsold = [];
    itemInfoRows.forEach(it => {
      if (!it.startDate) return;
      const days = _daysBetween(it.startDate, today);
      if (days === null || days < 0) return;
      const b = buckets.find(bk => days >= bk.min && days < bk.max);
      if (!b) return;
      b.total++;
      const isActive = it.status === 'Y';
      const sold = soldSet.has(it.itemCode);
      if (isActive && !sold) {
        b.unsold++;
        if (b.label === '365일 이상') longUnsold.push({ itemCode: it.itemCode, name: it.name, days });
      }
    });
    longUnsold.sort((a, b) => b.days - a.days);
    return { buckets, longUnsold: longUnsold.slice(0, 30), totalListed: itemInfoRows.length, totalSoldEver: soldSet.size };
  }

  // ③ 트래픽전환 — 집계 CVR(합산/합산, 개별 평균 아님) + PV 쏠림 + 자체노출 비중
  function analyzeTrafficConversion(facts) {
    const byItem = new Map();
    facts.forEach(f => {
      const e = byItem.get(f.itemCode) || { itemCode: f.itemCode, name: f.name, pv: 0, pvSelf: 0, qty: 0 };
      e.pv += f.pv; e.pvSelf += f.pvSelf; e.qty += f.qty;
      if (f.name) e.name = f.name;
      byItem.set(f.itemCode, e);
    });
    const list = Array.from(byItem.values());
    const totalPv = list.reduce((s, x) => s + x.pv, 0);
    const totalSelfPv = list.reduce((s, x) => s + x.pvSelf, 0);
    const totalQty = list.reduce((s, x) => s + x.qty, 0);
    const sortedByPv = list.slice().sort((a, b) => b.pv - a.pv);
    const top10Pv = sortedByPv.slice(0, 10).reduce((s, x) => s + x.pv, 0);
    const highTrafficNoConv = sortedByPv.filter(x => x.pv >= 50 && x.qty === 0).slice(0, 20);
    return {
      aggCvrPct: totalPv > 0 ? Math.round((totalQty / totalPv) * 1000) / 10 : null,
      totalPv, selfChannelPct: totalPv > 0 ? Math.round((totalSelfPv / totalPv) * 1000) / 10 : null,
      top10PvSharePct: totalPv > 0 ? Math.round((top10Pv / totalPv) * 1000) / 10 : null,
      top10: sortedByPv.slice(0, 10),
      highTrafficNoConv,
    };
  }

  // ④ 마진/가격 — 매출가중 평균마진 + 저마진/역마진 + 중량 리스크
  function analyzeMarginPricing(marginRows, facts) {
    const revByItem = new Map();
    facts.forEach(f => { revByItem.set(f.itemCode, (revByItem.get(f.itemCode) || 0) + f.revenue); });
    const valid = marginRows.filter(m => m.status);
    let wSum = 0, wRevSum = 0, simpleSum = 0, simpleCount = 0;
    valid.forEach(m => {
      simpleSum += m.marginPct; simpleCount++;
      const rev = revByItem.get(m.itemCode) || 0;
      if (rev > 0) { wSum += m.marginPct * rev; wRevSum += rev; }
    });
    const lowMargin = valid
      .map(m => ({ ...m, revenue: revByItem.get(m.itemCode) || 0 }))
      .filter(m => m.marginPct < 20)
      .sort((a, b) => (b.revenue - a.revenue) || (a.marginPct - b.marginPct))
      .slice(0, 30);
    const negativeCount = valid.filter(m => m.marginPct < 0).length;
    const heavyCount = valid.filter(m => m.weightKg >= 1.1).length;
    return {
      totalValid: valid.length,
      weightedMarginPct: wRevSum > 0 ? Math.round((wSum / wRevSum) * 10) / 10 : null,
      simpleAvgMarginPct: simpleCount > 0 ? Math.round((simpleSum / simpleCount) * 10) / 10 : null,
      lowMargin, negativeCount,
      heavyRatioPct: valid.length ? Math.round((heavyCount / valid.length) * 1000) / 10 : 0,
      heavyCount,
    };
  }

  /* ══════════════════════════════════════════════════════
     실행 — 전체 파이프라인
  ══════════════════════════════════════════════════════ */
  let _lastReport = null;

  function runDiagnosis() {
    if (!_data.tx || !_data.cvr || !_data.item || !_data.margin) {
      toast('4개 파일을 모두 업로드해야 진단할 수 있습니다', 'err');
      return;
    }
    const mode = document.querySelector('.sd-mode.active')?.dataset.mode || 'all';
    const eventDateStr = document.getElementById('sdEventDate')?.value || '';
    const allFacts = _buildFacts();
    const sel = _selectByMode(allFacts, mode, eventDateStr);

    const curReport = {
      revenue: analyzeRevenueStructure(sel.current),
      sku: analyzeSkuUtilization(_data.item, allFacts),
      traffic: analyzeTrafficConversion(sel.current),
      margin: analyzeMarginPricing(_data.margin, sel.current),
    };
    let prevReport = null;
    if (sel.prev && sel.prev.length) {
      prevReport = {
        revenue: analyzeRevenueStructure(sel.prev),
        traffic: analyzeTrafficConversion(sel.prev),
        margin: analyzeMarginPricing(_data.margin, sel.prev),
      };
    }

    _lastReport = { mode, label: sel.label, ts: new Date().toISOString(), current: curReport, prev: prevReport };
    renderReport(_lastReport);
    saveSnapshot(_lastReport);
    document.getElementById('btnSdExportMd').disabled = false;
    document.getElementById('btnSdExportXlsx').disabled = false;
  }

  /* ══════════════════════════════════════════════════════
     렌더링
  ══════════════════════════════════════════════════════ */
  function _deltaBadge(cur, prev, higherIsBetter = true) {
    if (cur === null || cur === undefined || prev === null || prev === undefined || !isFinite(prev)) return '';
    const diff = cur - prev;
    if (Math.abs(diff) < 0.05) return '<span style="color:var(--text3);font-size:10px">(변동없음)</span>';
    const good = higherIsBetter ? diff > 0 : diff < 0;
    const color = good ? 'var(--green)' : 'var(--red)';
    const arrow = diff > 0 ? '▲' : '▼';
    return `<span style="color:${color};font-size:10px;font-weight:700">${arrow}${Math.abs(diff).toFixed(1)}</span>`;
  }

  function _card(title, valueHtml, subHtml) {
    return `<div style="background:var(--bg2);border:1px solid var(--border);border-radius:10px;padding:10px 12px;flex:1;min-width:120px">
      <div style="font-size:10px;color:var(--text2);margin-bottom:4px">${title}</div>
      <div style="font-size:17px;font-weight:800;color:var(--text)">${valueHtml}</div>
      ${subHtml ? `<div style="font-size:10px;color:var(--text3);margin-top:2px">${subHtml}</div>` : ''}
    </div>`;
  }

  function _table(headers, rows) {
    if (!rows.length) return `<div style="font-size:11px;color:var(--text3);padding:8px 0">해당 없음</div>`;
    const thead = headers.map(h => `<th style="text-align:left;padding:4px 8px;font-size:10px;color:var(--text2);border-bottom:1px solid var(--border)">${h}</th>`).join('');
    const trs = rows.map(r => `<tr>${r.map(c => `<td style="padding:4px 8px;font-size:11px;border-bottom:1px solid var(--border)">${c}</td>`).join('')}</tr>`).join('');
    return `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><thead><tr>${thead}</tr></thead><tbody>${trs}</tbody></table></div>`;
  }

  function _collapsible(title, innerHtml) {
    return `<details style="margin-top:8px"><summary style="cursor:pointer;font-size:11px;color:var(--text2);font-weight:700">${title}</summary><div style="margin-top:6px">${innerHtml}</div></details>`;
  }

  function renderReport(report) {
    const c = report.current, p = report.prev;
    const el = document.getElementById('sdResults');
    if (!el) return;

    const sections = [];

    // 헤더
    sections.push(`<div style="font-size:11px;color:var(--text2);margin-bottom:10px">진단 범위: <b>${report.label}</b> · 실행 시각 ${new Date(report.ts).toLocaleString('ko-KR')}</div>`);

    // ① 매출구조
    sections.push(`<div class="sec-title" style="margin-top:14px"><h2 style="font-size:13px">📈 ① 매출구조</h2></div>`);
    sections.push(`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
      ${_card('순매출 합계', _fmtYen(c.revenue.totalRevenue), p ? _deltaBadge(c.revenue.totalRevenue, p.revenue.totalRevenue) : '')}
      ${_card('매출 발생 SKU', c.revenue.totalProducts + '개', '')}
      ${_card('매출 80%를 차지하는 SKU', c.revenue.paretoCount + '개 (' + c.revenue.paretoPct + '%)', '나머지 SKU는 매출 20%만 기여')}
      ${_card('이벤트 의존 SKU', c.revenue.eventDependent.length + '개', 'PV 절반 이상이 메가/프로모션 채널')}
    </div>`);
    sections.push(_collapsible('매출 상위 10 SKU', _table(
      ['상품코드', '상품명', '순매출', '순판매수량'],
      c.revenue.top10.map(x => [x.itemCode, (x.name || '').slice(0, 30), _fmtYen(x.revenue), x.qty])
    )));
    if (c.revenue.eventDependent.length) {
      sections.push(_collapsible('⚠️ 이벤트 의존 SKU (평상시 노출 부족 위험)', _table(
        ['상품코드', '상품명', '순매출', '이벤트채널 PV비중'],
        c.revenue.eventDependent.map(x => [x.itemCode, (x.name || '').slice(0, 30), _fmtYen(x.revenue), _fmtPct(x.eventRatio * 100)])
      )));
    }

    // ② SKU 활용도
    sections.push(`<div class="sec-title" style="margin-top:16px"><h2 style="font-size:13px">📦 ② SKU 활용도</h2></div>`);
    sections.push(`<div style="font-size:10px;color:var(--text3);margin-bottom:6px">※ 이 섹션은 선택한 진단범위와 무관하게 업로드한 거래 데이터 전체 기간 기준입니다 (게시일 대비 판매여부는 짧은 기간으로 보면 오판하기 쉬움)</div>`);
    sections.push(_table(
      ['게시 경과', '전체 SKU', '무판매 SKU(판매중 한정)', '무판매 비율'],
      c.sku.buckets.map(b => [b.label, b.total, b.unsold, b.total ? _fmtPct(b.unsold / b.total * 100) : '—'])
    ));
    if (c.sku.longUnsold.length) {
      sections.push(_collapsible(`🗑️ 365일 이상 게시했지만 한 번도 안 팔린 SKU (${c.sku.longUnsold.length}개, 정리 후보)`, _table(
        ['상품코드', '상품명', '게시경과일'],
        c.sku.longUnsold.map(x => [x.itemCode, (x.name || '').slice(0, 30), x.days + '일'])
      )));
    }

    // ③ 트래픽전환
    sections.push(`<div class="sec-title" style="margin-top:16px"><h2 style="font-size:13px">🚦 ③ 트래픽전환</h2></div>`);
    sections.push(`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
      ${_card('집계 CVR (합산기준)', _fmtPct(c.traffic.aggCvrPct), p ? _deltaBadge(c.traffic.aggCvrPct, p.traffic.aggCvrPct) : '판매수량÷PV, 개별상품 단순평균 아님')}
      ${_card('큐텐 자체노출 채널 비중', _fmtPct(c.traffic.selfChannelPct), '외부유입/URL직접입력 제외')}
      ${_card('PV 상위 10 SKU 쏠림도', _fmtPct(c.traffic.top10PvSharePct), '')}
    </div>`);
    if (c.traffic.highTrafficNoConv.length) {
      sections.push(_collapsible(`⚠️ 트래픽은 있는데 전환 0건 (${c.traffic.highTrafficNoConv.length}개, 상세페이지/가격 점검 후보)`, _table(
        ['상품코드', '상품명', 'PV'],
        c.traffic.highTrafficNoConv.map(x => [x.itemCode, (x.name || '').slice(0, 30), x.pv])
      )));
    }

    // ④ 마진/가격
    sections.push(`<div class="sec-title" style="margin-top:16px"><h2 style="font-size:13px">💰 ④ 마진/가격</h2></div>`);
    sections.push(`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
      ${_card('매출가중 평균마진율', _fmtPct(c.margin.weightedMarginPct), p ? _deltaBadge(c.margin.weightedMarginPct, p.margin.weightedMarginPct) : '매출 큰 상품에 더 큰 가중치')}
      ${_card('단순 평균마진율', _fmtPct(c.margin.simpleAvgMarginPct), '')}
      ${_card('역마진(마이너스) 상품', c.margin.negativeCount + '개', '')}
      ${_card('1.1kg 이상 상품 비율', _fmtPct(c.margin.heavyRatioPct), c.margin.heavyCount + '개 — 배대지 구간 상승 위험군')}
    </div>`);
    if (c.margin.lowMargin.length) {
      sections.push(_collapsible(`⚠️ 마진율 20% 미만 (매출 큰 순, ${c.margin.lowMargin.length}개)`, _table(
        ['상품코드', '상품명', '마진율', '해당기간 매출'],
        c.margin.lowMargin.map(x => [x.itemCode, (x.name || '').slice(0, 30), _fmtPct(x.marginPct), _fmtYen(x.revenue)])
      )));
    }

    // 🤖 AI 분석·조언 — 별도 컨테이너로 붙여서 위 숫자 리포트는 즉시 보이고 AI 응답만 비동기로 채운다
    sections.push(`<div class="sec-title" style="margin-top:16px"><h2 style="font-size:13px">🤖 AI 분석 & 조언</h2>
      <button class="btn btn-ghost btn-xs" id="btnSdAiRetry" style="display:none">🔄 다시 분석</button></div>`);
    sections.push(`<div id="sdAiBox" style="background:var(--bg3);border:1px solid var(--border);border-radius:10px;padding:12px;font-size:12px;line-height:1.6;color:var(--text)">
      <span style="color:var(--text3)">분석 준비 중...</span>
    </div>`);

    el.innerHTML = sections.join('\n');

    document.getElementById('btnSdAiRetry')?.addEventListener('click', () => runAiAdvice(report));
    runAiAdvice(report);
  }

  /* ══════════════════════════════════════════════════════
     🤖 AI 분석 & 조언 — popup.js의 callAI/decryptKey를 그대로 재사용 (사본 만들지 않음)
     ★ 진단 숫자 자체(매출/마진/CVR 등)는 이미 위에서 코드로 확정 계산했다. AI는 그 숫자를
       "다시 계산"하지 않고 해석·우선순위 조언만 한다 — AI가 숫자를 지어내 마진 수치가
       코드 계산값과 어긋나는 일이 없도록 프롬프트에서 명확히 역할을 분리한다.
  ══════════════════════════════════════════════════════ */
  function _escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function _buildAiPrompt(report) {
    const c = report.current;
    const topRev = c.revenue.top10.slice(0, 5).map(x => `${(x.name || x.itemCode).slice(0, 25)}(¥${Math.round(x.revenue).toLocaleString()})`).join(', ');
    const lowMarginNames = c.margin.lowMargin.slice(0, 5).map(x => `${(x.name || x.itemCode).slice(0, 25)}(${x.marginPct}%)`).join(', ');
    const unsoldNames = c.sku.longUnsold.slice(0, 5).map(x => `${(x.name || x.itemCode).slice(0, 25)}(${x.days}일)`).join(', ');
    const noConvNames = c.traffic.highTrafficNoConv.slice(0, 5).map(x => `${(x.name || x.itemCode).slice(0, 25)}(PV${x.pv})`).join(', ');

    return `당신은 큐텐재팬(Qoo10 Japan)에서 한국 화장품/생활용품을 파는 셀러의 데이터 분석 파트너입니다.
아래는 이미 코드로 정확히 계산이 끝난 진단 결과입니다. 숫자를 다시 계산하거나 새로운 수치를 지어내지 말고,
주어진 숫자만 근거로 "① 이 데이터를 어떻게 읽으면 되는지 쉬운 설명"과 "② 우선순위가 높은 순서로 실행 조언 3~5개"를
한국어로, 존댓말로, 과장 없이 담백하게 작성하세요. 마크다운 헤더(#)나 굵게(**) 없이 자연스러운 문단과 줄바꿈만 쓰세요.

[진단 범위] ${report.label}

[매출구조]
- 순매출 합계 ¥${Math.round(c.revenue.totalRevenue).toLocaleString()} / 매출 발생 SKU ${c.revenue.totalProducts}개
- 매출 80%를 차지하는 SKU: ${c.revenue.paretoCount}개 (전체의 ${c.revenue.paretoPct}%)
- 이벤트(메가/프로모션) 의존 SKU ${c.revenue.eventDependent.length}개
- 매출 상위: ${topRev || '(데이터 없음)'}

[SKU 활용도] (전체 거래기간 기준, 진단범위와 무관)
${c.sku.buckets.map(b => `- ${b.label}: 전체 ${b.total} / 무판매 ${b.unsold} (${b.total ? Math.round(b.unsold / b.total * 100) : 0}%)`).join('\n')}
- 365일 이상 게시 & 무판매(정리 후보): ${c.sku.longUnsold.length}개 — 예: ${unsoldNames || '없음'}

[트래픽전환]
- 집계 CVR(합산 판매수÷합산PV) ${_fmtPct(c.traffic.aggCvrPct)}
- 큐텐 자체노출 채널 비중 ${_fmtPct(c.traffic.selfChannelPct)} (나머지는 외부유입/직접URL)
- PV 상위 10 SKU가 전체 PV의 ${_fmtPct(c.traffic.top10PvSharePct)} 차지
- 트래픽 있는데 전환 0건: ${c.traffic.highTrafficNoConv.length}개 — 예: ${noConvNames || '없음'}

[마진/가격]
- 매출가중 평균마진율 ${_fmtPct(c.margin.weightedMarginPct)} (단순평균 ${_fmtPct(c.margin.simpleAvgMarginPct)})
- 역마진(마이너스) 상품 ${c.margin.negativeCount}개
- 1.1kg 이상 상품 비율 ${_fmtPct(c.margin.heavyRatioPct)} (배대지 구간상승 위험군)
- 마진 20% 미만 ${c.margin.lowMargin.length}개 — 예: ${lowMarginNames || '없음'}

800자 내외로 작성하세요.`;
  }

  async function runAiAdvice(report) {
    const box = document.getElementById('sdAiBox');
    const retryBtn = document.getElementById('btnSdAiRetry');
    if (!box) return;
    box.innerHTML = `<span style="color:var(--text3)">🤖 AI가 데이터를 읽는 중...</span>`;
    if (retryBtn) retryBtn.style.display = 'none';

    if (typeof chrome === 'undefined' || !chrome.storage) { box.innerHTML = `<span style="color:var(--text3)">AI 분석을 쓸 수 없는 환경입니다</span>`; return; }
    if (typeof callAI !== 'function' || typeof decryptKey !== 'function') {
      box.innerHTML = `<span style="color:var(--text3)">AI 모듈(popup.js)이 아직 로드되지 않았습니다 — 잠시 후 [🔄 다시 분석]을 눌러주세요</span>`;
      if (retryBtn) retryBtn.style.display = '';
      return;
    }

    chrome.storage.local.get(
      ['default_ai', 'dpApiKey_gemini', 'dpApiKey_gemini_paid', 'dpApiKey_groq', 'dpApiKey_claude', 'dpApiKey_chatgpt', 'dpApiKey_openrouter'],
      async (d) => {
        const preferAi = d.default_ai || 'gemini';
        const order = [preferAi, 'gemini', 'groq', 'claude', 'chatgpt', 'openrouter'].filter((v, i, a) => a.indexOf(v) === i);
        const ai = order.find(a => d[`dpApiKey_${a}`]);
        if (!ai) {
          box.innerHTML = `<span style="color:var(--text3)">AI API 키가 설정되지 않았습니다. ⚙️ 설정 페이지에서 API 키를 등록하면 자동으로 데이터 해석·조언을 받을 수 있습니다.</span>`;
          return;
        }
        const key = decryptKey(d[`dpApiKey_${ai}`]);
        if (!key) { box.innerHTML = `<span style="color:var(--text3)">저장된 API 키를 읽지 못했습니다 — 설정 페이지에서 다시 등록해주세요.</span>`; return; }

        try {
          const text = await callAI(_buildAiPrompt(report), key, ai, 900);
          if (!text) throw new Error('빈 응답');
          const html = text.split(/\n{2,}/).map(p => `<p style="margin:0 0 8px">${_escapeHtml(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
          box.innerHTML = html || `<span style="color:var(--text3)">AI가 빈 응답을 반환했습니다</span>`;
        } catch (e) {
          console.error('[SD] AI 분석 실패:', e);
          box.innerHTML = `<span style="color:var(--red)">AI 분석 실패: ${_escapeHtml(e.message)}</span>`;
        } finally {
          if (retryBtn) retryBtn.style.display = '';
        }
      }
    );
  }

  /* ══════════════════════════════════════════════════════
     스냅샷 히스토리 (chrome.storage.local)
  ══════════════════════════════════════════════════════ */
  function _summaryOf(report) {
    const c = report.current;
    return {
      ts: report.ts, mode: report.mode, label: report.label,
      totalRevenue: c.revenue.totalRevenue,
      weightedMarginPct: c.margin.weightedMarginPct,
      aggCvrPct: c.traffic.aggCvrPct,
      selfChannelPct: c.traffic.selfChannelPct,
      negativeCount: c.margin.negativeCount,
      lowMarginCount: c.margin.lowMargin.length,
      longUnsoldCount: c.sku.longUnsold.length,
    };
  }
  function saveSnapshot(report) {
    if (typeof chrome === 'undefined' || !chrome.storage) return;
    chrome.storage.local.get([SD.STORAGE_KEY], d => {
      const list = (d && d[SD.STORAGE_KEY]) || [];
      list.push(_summaryOf(report));
      while (list.length > SD.MAX_SNAPSHOTS) list.shift();
      chrome.storage.local.set({ [SD.STORAGE_KEY]: list }, () => {
        if (chrome.runtime.lastError) console.warn('[SD] 스냅샷 저장 실패:', chrome.runtime.lastError.message);
        renderHistory();
      });
    });
  }
  function renderHistory() {
    const el = document.getElementById('sdHistoryList');
    if (!el || typeof chrome === 'undefined' || !chrome.storage) return;
    chrome.storage.local.get([SD.STORAGE_KEY], d => {
      const list = ((d && d[SD.STORAGE_KEY]) || []).slice().reverse();
      if (!list.length) { el.innerHTML = `<div style="font-size:11px;color:var(--text3)">저장된 진단 기록이 없습니다</div>`; return; }
      el.innerHTML = list.map((s, i) => {
        const prev = list[i + 1];
        return `<div style="background:var(--bg3);border:1px solid var(--border);border-radius:8px;padding:8px 10px;font-size:11px">
          <div style="display:flex;justify-content:space-between;color:var(--text2)">
            <span>${new Date(s.ts).toLocaleString('ko-KR')}</span><span>${s.label}</span>
          </div>
          <div style="margin-top:4px;display:flex;gap:12px;flex-wrap:wrap">
            <span>매출 ${_fmtYen(s.totalRevenue)} ${prev ? _deltaBadge(s.totalRevenue, prev.totalRevenue) : ''}</span>
            <span>가중마진 ${_fmtPct(s.weightedMarginPct)} ${prev ? _deltaBadge(s.weightedMarginPct, prev.weightedMarginPct) : ''}</span>
            <span>CVR ${_fmtPct(s.aggCvrPct)} ${prev ? _deltaBadge(s.aggCvrPct, prev.aggCvrPct) : ''}</span>
            <span>역마진 ${s.negativeCount}개 ${prev ? _deltaBadge(s.negativeCount, prev.negativeCount, false) : ''}</span>
          </div>
        </div>`;
      }).join('');
    });
  }

  /* ══════════════════════════════════════════════════════
     내보내기 — 마크다운 / 엑셀
  ══════════════════════════════════════════════════════ */
  function _downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function exportMarkdown() {
    if (!_lastReport) return;
    const c = _lastReport.current;
    const lines = [];
    lines.push(`# 샵 진단 리포트`);
    lines.push(``);
    lines.push(`- 진단 범위: ${_lastReport.label}`);
    lines.push(`- 실행 시각: ${new Date(_lastReport.ts).toLocaleString('ko-KR')}`);
    lines.push(``);
    lines.push(`## ① 매출구조`);
    lines.push(`- 순매출 합계: ${_fmtYen(c.revenue.totalRevenue)}`);
    lines.push(`- 매출 발생 SKU: ${c.revenue.totalProducts}개`);
    lines.push(`- 매출 80%를 차지하는 SKU: ${c.revenue.paretoCount}개 (${c.revenue.paretoPct}%)`);
    lines.push(`- 이벤트 의존 SKU: ${c.revenue.eventDependent.length}개`);
    lines.push(``);
    lines.push(`## ② SKU 활용도`);
    c.sku.buckets.forEach(b => lines.push(`- ${b.label}: 전체 ${b.total} / 무판매 ${b.unsold} (${b.total ? (b.unsold / b.total * 100).toFixed(1) : 0}%)`));
    lines.push(`- 365일 이상 무판매(정리 후보): ${c.sku.longUnsold.length}개`);
    lines.push(``);
    lines.push(`## ③ 트래픽전환`);
    lines.push(`- 집계 CVR: ${_fmtPct(c.traffic.aggCvrPct)}`);
    lines.push(`- 큐텐 자체노출 채널 비중: ${_fmtPct(c.traffic.selfChannelPct)}`);
    lines.push(`- PV 상위 10 SKU 쏠림도: ${_fmtPct(c.traffic.top10PvSharePct)}`);
    lines.push(`- 트래픽 있으나 전환 0건: ${c.traffic.highTrafficNoConv.length}개`);
    lines.push(``);
    lines.push(`## ④ 마진/가격`);
    lines.push(`- 매출가중 평균마진율: ${_fmtPct(c.margin.weightedMarginPct)}`);
    lines.push(`- 단순 평균마진율: ${_fmtPct(c.margin.simpleAvgMarginPct)}`);
    lines.push(`- 역마진 상품: ${c.margin.negativeCount}개`);
    lines.push(`- 1.1kg 이상 상품 비율: ${_fmtPct(c.margin.heavyRatioPct)} (${c.margin.heavyCount}개)`);
    lines.push(`- 마진율 20% 미만: ${c.margin.lowMargin.length}개`);
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    _downloadBlob(blob, `샵진단_${_fmtDate(new Date())}.md`);
  }

  function exportXlsx() {
    if (!_lastReport || typeof XLSX === 'undefined') return;
    const c = _lastReport.current;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
      { 항목: '진단범위', 값: _lastReport.label },
      { 항목: '순매출합계(¥)', 값: c.revenue.totalRevenue },
      { 항목: '매출80%SKU수', 값: c.revenue.paretoCount },
      { 항목: '집계CVR(%)', 값: c.traffic.aggCvrPct },
      { 항목: '자체노출비중(%)', 값: c.traffic.selfChannelPct },
      { 항목: '매출가중평균마진율(%)', 값: c.margin.weightedMarginPct },
      { 항목: '역마진상품수', 값: c.margin.negativeCount },
      { 항목: '1.1kg이상비율(%)', 값: c.margin.heavyRatioPct },
    ]), '요약');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(c.revenue.top10.map(x => ({ 상품코드: x.itemCode, 상품명: x.name, '순매출(¥)': x.revenue, 순판매수량: x.qty }))), '매출상위10');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(c.sku.longUnsold.map(x => ({ 상품코드: x.itemCode, 상품명: x.name, 게시경과일: x.days }))), 'SKU_365일무판매');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(c.traffic.highTrafficNoConv.map(x => ({ 상품코드: x.itemCode, 상품명: x.name, PV: x.pv }))), '트래픽있으나무전환');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(c.margin.lowMargin.map(x => ({ 상품코드: x.itemCode, 상품명: x.name, '마진율(%)': x.marginPct, '매출(¥)': x.revenue }))), '저마진상품');
    XLSX.writeFile(wb, `샵진단_${_fmtDate(new Date())}.xlsx`);
  }

  /* ══════════════════════════════════════════════════════
     UI 바인딩
  ══════════════════════════════════════════════════════ */
  function _slotRowHtml(slot) {
    return `<div style="display:flex;align-items:center;gap:8px;background:var(--bg3);border:1px solid var(--border);border-radius:8px;padding:8px 10px">
      <span style="flex:0 0 auto;font-size:11px;color:var(--text2);min-width:170px">${slot.label}</span>
      <button class="btn btn-ghost btn-sm" data-sd-pick="${slot.key}" type="button">파일 선택</button>
      <span id="sdStatus_${slot.key}" style="font-size:10px;color:var(--text3);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">선택 안 됨</span>
      <input type="file" id="sdInput_${slot.key}" accept="${slot.accept}" style="display:none">
    </div>`;
  }

  function _refreshRunButton() {
    const ready = FILE_SLOTS.every(s => _data[s.key]);
    const btn = document.getElementById('btnSdRun');
    if (btn) btn.disabled = !ready;
  }

  async function _handleFilePicked(slotKey, file) {
    const statusEl = document.getElementById('sdStatus_' + slotKey);
    if (!file) return;
    try {
      if (statusEl) { statusEl.textContent = '읽는 중...'; statusEl.style.color = 'var(--text3)'; }
      const slot = FILE_SLOTS.find(s => s.key === slotKey);
      if (slot.kind === 'xlsx') {
        const { rows } = await _readXlsxRows(file);
        if (slotKey === 'tx') _data.tx = _parseTx(rows);
        else if (slotKey === 'cvr') _data.cvr = _parseCvr(rows);
        else if (slotKey === 'item') _data.item = _parseItemInfo(rows);
        const n = slotKey === 'tx' ? _data.tx.length : slotKey === 'cvr' ? _data.cvr.length : _data.item.length;
        if (statusEl) { statusEl.textContent = `✅ ${file.name} (${n.toLocaleString()}행)`; statusEl.style.color = 'var(--green)'; }
      } else {
        const text = await file.text();
        const csvRows = _parseCsv(text);
        _data.margin = _parseMargin(csvRows);
        if (statusEl) { statusEl.textContent = `✅ ${file.name} (${_data.margin.length.toLocaleString()}행)`; statusEl.style.color = 'var(--green)'; }
      }
    } catch (e) {
      console.error('[SD] 파일 파싱 실패:', slotKey, e);
      if (statusEl) { statusEl.textContent = `❌ 파싱 실패: ${e.message}`; statusEl.style.color = 'var(--red)'; }
      toast(`파일 파싱 실패 (${slotKey}): ${e.message}`, 'err');
    }
    _refreshRunButton();
  }

  let _bound = false;
  function initShopDiagPanel() {
    const listEl = document.getElementById('sdFileList');
    if (listEl && !listEl.dataset.built) {
      listEl.innerHTML = FILE_SLOTS.map(_slotRowHtml).join('');
      listEl.dataset.built = '1';
    }
    renderHistory();
    // 리마인더 토글 현재 상태 로드
    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.local.get(['shopDiagReminderOn'], d => {
        const cb = document.getElementById('sdReminderToggle');
        if (cb) cb.checked = !!(d && d.shopDiagReminderOn);
      });
    }
    if (_bound) return;
    _bound = true;

    document.getElementById('sdFileList')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-sd-pick]');
      if (!btn) return;
      document.getElementById('sdInput_' + btn.dataset.sdPick)?.click();
    });
    FILE_SLOTS.forEach(slot => {
      document.addEventListener('change', e => {
        if (e.target && e.target.id === 'sdInput_' + slot.key) {
          _handleFilePicked(slot.key, e.target.files && e.target.files[0]);
        }
      });
    });

    document.getElementById('sdModeBar')?.addEventListener('click', e => {
      const btn = e.target.closest('.sd-mode');
      if (!btn) return;
      document.querySelectorAll('.sd-mode').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const evRow = document.getElementById('sdEventDateRow');
      if (evRow) evRow.style.display = btn.dataset.mode === 'event' ? 'flex' : 'none';
    });

    document.getElementById('btnSdRun')?.addEventListener('click', runDiagnosis);
    document.getElementById('btnSdExportMd')?.addEventListener('click', exportMarkdown);
    document.getElementById('btnSdExportXlsx')?.addEventListener('click', exportXlsx);

    document.getElementById('sdReminderToggle')?.addEventListener('change', e => {
      const on = e.target.checked;
      chrome.storage?.local.set({ shopDiagReminderOn: on });
      chrome.runtime?.sendMessage({ type: 'SD_REMINDER_CONFIG', enabled: on }, () => {
        if (chrome.runtime.lastError) console.warn('[SD] 리마인더 토글 메시지 실패:', chrome.runtime.lastError.message);
      });
    });
  }

  root.initShopDiagPanel = initShopDiagPanel;

  // 알림 클릭으로 sidepanel.html#shopdiag 로 열렸을 때 자동으로 샵진단 탭 전환
  document.addEventListener('DOMContentLoaded', () => {
    if (location.hash === '#shopdiag' && typeof switchTab === 'function') {
      setTimeout(() => switchTab('shopdiag'), 50);
    }
  });

})(typeof window !== 'undefined' ? window : this);
