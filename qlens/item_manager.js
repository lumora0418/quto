'use strict';
/**
 * QLens — dashboard/item_manager.js  v1.9.32  (Qooto Unified)
 *
 * v1.9.32 변경사항 (통합버전 UX 고도화):
 *  - [A] 표준 소싱코드 신설: generateSourceCode(brand,url) → p.sourceCode ([브랜드]_[플랫폼]_[상품ID]).
 *        한국어 상품명(p.sellerCode)은 절대 미변경 (데이터 파괴 방지). 소싱처 셀에 코드 노출.
 *  - [B] 배선 직결: openUrlEditModal/applyCsvImport/loadFromSheet에서 sourceUrl·sourcePrice 즉시 바인딩.
 *  - [Bug③] 시트 병합 후 stale basePrice 강제 재계산 → 마진율 새로고침 없이 즉시 갱신.
 *  - 상세수정 내부 직결: 외부 확장 메시지/ID 폐기 → 부모(큐토) applyPendingUpdateRequest 직결 (iframe) / storage 스테이징(독립탭).
 *  - 상세수정 버튼 이벤트 위임(tbody 1회 부착) → 재렌더 후에도 유실 없음.
 *  - UI: 상단 탭 3대 그룹화(상품등록|판매운영|아이템발굴)+세로 구분선, 잉여 탭(저장목록/상품수정) 제거, '상품 가격관리' 헤더 삭제.
 *
 * 기능 흐름:
 *  1. 상품 불러오기: QSM API + seller.qoo10.jp 스크래핑으로 상품/가격 수집
 *  2. 시트 불러오기: 기존 Google Sheets의 📦 상품관리 시트에서 소싱처/마진 데이터 머지
 *  3. 인라인 편집: 소싱처 URL, 소싱가(₩), 배송비(¥), 마진율 — 3초 후 시트 자동저장
 *  4. 자동 계산:   소싱가 → 평상시가(¥) → 메가포/메가와리 자동 계산
 *  5. QSM 적용:    ItemsOrder.SetGoodsPriceQty (가격/수량/종료일)
 *                  ItemsBasic.EditGoodsStatus (1=거래대기/2=거래가능/3=거래폐지)
 *  6. 시트 저장:   📦 상품관리 시트로 백업 (양방향 동기화)
 *
 * v1.8.0 변경사항:
 *  - 배송비 단위: ₩(원화) → ¥(엔화)로 전면 통일 (SHIP_RATES 포함)
 *  - 이벤트 모드(메가포/메가와리) 실제 마진율 계산 함수 추가 (calcEventMarginPct)
 *  - 품절/단종/재입고 처리 API: ItemsBasic.EditGoodsStatus (Status 1/2/3)
 *  - 가격+수량+종료일 직접 수정: ItemsOrder.SetGoodsPriceQty
 *  - 인라인 수정 후 3초 debounce 자동 시트 저장 (양방향 동기화)
 *  - 무게 기본값 0.5kg, 소싱처 URL 변경 시 소싱처 자동 감지
 *  - 시트 ↔ 렌즈 배송비 단위 자동 변환 (1000 이상 = ₩ → ¥)
 *  - saveToSheet: shipFeeJpy, marginPct, megaponPriceJpy, megawariPriceJpy 포함
 */

/* ── 암호화 ── */
const DP_KEY = 'Q10AutoSecKey2024';
function safeB64Decode(s) { try { return decodeURIComponent(escape(atob(s))); } catch { return ''; } }
function decryptKey(enc) {
  if (!enc) return '';
  const raw = safeB64Decode(enc);
  let r = '';
  for (let i = 0; i < raw.length; i++)
    r += String.fromCharCode(raw.charCodeAt(i) ^ DP_KEY.charCodeAt(i % DP_KEY.length));
  return r;
}

/* ── 유틸 ── */
const storageGet = k => new Promise(r => chrome.storage.local.get(k, r));
const storageSet = o => new Promise(r => chrome.storage.local.set(o, r));
// ★ v5.13.106: 45초 안전 타임아웃 — 서비스워커가 응답 없이 죽거나 fetch가 스톨되면
//   이 Promise가 영원히 pending으로 남아 화면 전체(전체 동기화 등)가 멈춰 보였다.
//   SW 쪽 fetch에도 30초 타임아웃을 넣었지만, SW 자체가 재시작되는 경우까지 대비한 이중 안전망.
const sendBg = msg => new Promise(r => {
  let settled = false;
  const done = v => { if (!settled) { settled = true; r(v); } };
  const to = setTimeout(() => done({ ok: false, error: '백그라운드 응답 타임아웃(45초)' }), 45000);
  try {
    chrome.runtime.sendMessage(msg, res => {
      clearTimeout(to);
      if (chrome.runtime.lastError) done({ ok: false, error: chrome.runtime.lastError.message });
      else done(res || { ok: false, error: '응답 없음' });
    });
  } catch (e) {
    clearTimeout(to);
    done({ ok: false, error: e.message });
  }
});
const fmtP = n => (n && n > 0) ? '¥' + n.toLocaleString('ja-JP') : '-';
const fmtW = n => (n && n > 0) ? '₩' + n.toLocaleString('ko-KR') : '-';

// ★ QSM 응답에서 재고수량 추출 (엔드포인트마다 필드명이 달라 후보를 순서대로 탐색)
function _pickQty(o) {
  if (!o) return null;
  for (const k of ['ItemQty', 'Qty', 'SellableQty', 'ItemSellableQty', 'StockQty', 'GoodsQty']) {
    const v = o[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      const n = parseInt(String(v).replace(/[^\d-]/g, ''), 10);
      if (!isNaN(n)) return n;
    }
  }
  return null;
}

// ★ v5.13.68 — QSM 응답에서 "Status"가 들어간 필드를 전부 원문 그대로 수집 (진단용)
// 재고(Qty)는 반영됐는데 QSM 화면엔 "판매종료"로 뜨는 사건 조사용 — 정확한 필드명/값을
// 아직 모르므로 후보 하나로 단정하지 않고 매칭되는 걸 전부 사장님께 보여준다.
function _pickStatusFields(o) {
  if (!o) return {};
  const out = {};
  for (const k of Object.keys(o)) {
    if (/status|expire|end.?date|sale.?date/i.test(k)) out[k] = o[k];
  }
  return out;
}

let _toastT;
function toast(msg, type = '') {
  const el = document.getElementById('toast');
  el.textContent = msg; el.className = 'toast show ' + type;
  clearTimeout(_toastT); _toastT = setTimeout(() => el.classList.remove('show'), 3000);
}
function showOv(title, sub = '', pct = 0) {
  document.getElementById('ovTitle').textContent = title;
  document.getElementById('ovSub').textContent   = sub;
  document.getElementById('ovBar').style.width   = pct + '%';
  document.getElementById('overlay').classList.add('show');
}
function setOv(sub, pct) {
  document.getElementById('ovSub').textContent = sub;
  document.getElementById('ovBar').style.width = pct + '%';
}
const hideOv = () => document.getElementById('overlay').classList.remove('show');

function log(msg, type = '') {
  const el = document.getElementById('resultLog');
  el.classList.add('show');
  const line = document.createElement('div');
  line.className = type === 'ok' ? 'log-ok' : type === 'err' ? 'log-err' : type === 'warn' ? 'log-warn' : '';
  line.textContent = new Date().toLocaleTimeString('ko-KR') + '  ' + msg;
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}

// ✨ [UI④] AI 다이렉트 호출 뼈대 — 설정(chrome.storage.local)에 저장된 default_ai 키로 즉시 생성.
//   popup.js callAI와 동일한 엔드포인트/모델 규약을 미러링 (Claude / ChatGPT / Gemini).
async function _callAiDirect(prompt, maxTokens = 4000) {
  const cfg = await new Promise(r => chrome.storage.local.get(
    ['default_ai', 'dpApiKey_gemini', 'dpApiKey_gemini_paid', 'dpApiKey_groq', 'dpApiKey_claude', 'dpApiKey_chatgpt'], r));
  const chosen = cfg.default_ai || 'gemini';
  const enc = cfg['dpApiKey_' + chosen];
  if (!enc) throw new Error(`${chosen} API 키가 설정에 없습니다 (설정 → AI 키 입력)`);
  const apiKey = decryptKey(enc);
  if (!apiKey) throw new Error(`${chosen} 키 복호화 실패`);
  const ai = chosen === 'gemini_paid' ? 'gemini' : chosen;

  if (ai === 'claude') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: maxTokens, thinking: { type: 'disabled' }, messages: [{ role: 'user', content: prompt }] }),
    });
    const d = await res.json();
    if (d.error) throw new Error(`Claude ${res.status}: ${d.error.message}`);
    return (d.content?.[0]?.text || '').trim();
  }
  if (ai === 'chatgpt') {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({ model: 'gpt-4o-mini', max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
    });
    const d = await res.json();
    if (d.error) throw new Error(`ChatGPT ${res.status}: ${d.error.message}`);
    return (d.choices?.[0]?.message?.content || '').trim();
  }
  // 기본: Gemini (무료 tier flash-lite)
  const model = 'gemini-2.5-flash-lite';
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
  });
  const d = await res.json();
  if (d.error) throw new Error(`Gemini ${res.status}: ${d.error.message}`);
  return (d.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
}

/* ── QSM 인증 ── */
let _certKey = null, _certTs = 0;
const CERT_TTL = 4 * 60 * 60 * 1000;

async function getCertKey(force = false) {
  if (!force && _certKey && Date.now() - _certTs < CERT_TTL) return _certKey;
  // ★ v4.7 통합: 큐토 마스터 QSM 키(qsmApiKey/qsmUserId/qsmPassword + 캐시 qsmCertKey)를 최우선 공유.
  //   레거시 lensQsm* 키는 폴백. → 큐토에 QSM 계정이 등록돼 있으면 큐렌즈도 별도 인증 없이 즉시 동작.
  const d = await storageGet([
    'qsmApiKey', 'qsmUserId', 'qsmPassword', 'qsmCertKey', 'qsmCertKeyTime',
    'lensQsmApiKey', 'lensQsmUserId', 'lensQsmPassword'
  ]);
  // 큐토가 이미 발급해 캐시한 인증서가 유효하면 재인증 없이 즉시 재사용 (양쪽 공유)
  if (!force && d.qsmCertKey && d.qsmCertKeyTime && (Date.now() - d.qsmCertKeyTime < CERT_TTL)) {
    _certKey = d.qsmCertKey; _certTs = d.qsmCertKeyTime;
    return _certKey;
  }
  const apiKeyRaw = d.qsmApiKey || d.lensQsmApiKey;
  const userId    = d.qsmUserId || d.lensQsmUserId;
  const pwRaw     = d.qsmPassword || d.lensQsmPassword;
  if (!apiKeyRaw || !userId || !pwRaw) {
    throw new Error('설정에서 QSM API 키를 입력해주세요 (큐토 설정의 QSM 계정이 공유됩니다)');
  }
  const apiKey = decryptKey(apiKeyRaw) || apiKeyRaw;
  const pw     = decryptKey(pwRaw) || pwRaw;
  const res = await sendBg({ type: 'QSM_CREATE_CERT', apiKey, userId, password: pw });
  if (!res || !res.ok) throw new Error('인증서 발급 실패: ' + (res?.error || ''));
  _certKey = res.certKey; _certTs = Date.now();
  // 큐토 캐시 키에도 기록 → 큐토/큐렌즈 인증서 공유 (재발급 최소화)
  try { await storageSet({ qsmCertKey: res.certKey, qsmCertKeyTime: Date.now() }); } catch (e) {}
  return _certKey;
}
async function qsmCall(method, params = {}, ver = '1.0') {
  let ck = await getCertKey();
  let res = await sendBg({ type: 'QSM_API_CALL', method, certKey: ck, params, version: ver });
  if (!res.ok && (res.code === -110 || res.code === -130)) {
    ck = await getCertKey(true);
    res = await sendBg({ type: 'QSM_API_CALL', method, certKey: ck, params, version: ver });
  }
  return res;
}

/* ── executeScript 헬퍼 ── */
async function scrapeTab(targetUrl, fn) {
  // 이미 열린 QSM 탭 탐색
  const tabs = await chrome.tabs.query({
    url: ['https://qsm.qoo10.jp/*','https://seller.qoo10.jp/*']
  });
  let tabId;
  let openedNewTab = false;

  if (tabs.length > 0) {
    const key = new URL(targetUrl).pathname.split('/').pop();
    tabId = (tabs.find(t => t.url?.includes(key)) || tabs[0]).id;
  } else {
    const tab = await chrome.tabs.create({ url: targetUrl, active: false });
    tabId = tab.id;
    openedNewTab = true;
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('로드 타임아웃')), 12000);
      const cb = (id, info) => {
        if (id !== tabId || info.status !== 'complete') return;
        clearTimeout(t); chrome.tabs.onUpdated.removeListener(cb);
        setTimeout(res, 2000);
      };
      chrome.tabs.onUpdated.addListener(cb);
    });
  }

  try {
    // ★ 에러 페이지 감지 (もう一度ご確認ください / 404 등)
    const pageCheck = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const body = document.body?.innerText || '';
        const title = document.title || '';
        const isError = body.includes('もう一度ご確認') || body.includes('ページが見つかりません')
                     || title.includes('404') || title.includes('エラー')
                     || body.includes('Cannot access') || body.includes('ログイン');
        return { isError, title, bodyLen: body.length };
      }
    });
    const chk = pageCheck?.[0]?.result;
    if (chk?.isError) {
      throw new Error(`페이지 로드 실패: "${chk.title}" — seller.qoo10.jp 로그인 상태를 확인하세요`);
    }

    const results = await chrome.scripting.executeScript({ target: { tabId }, func: fn });
    return results?.[0]?.result;
  } finally {
    // ★ 새로 열었던 탭은 반드시 닫기 (에러 시도 포함)
    if (openedNewTab) {
      chrome.tabs.remove(tabId, () => {
        if (chrome.runtime.lastError) { /* 이미 닫혔으면 무시 */ }
      });
    }
  }
}

/* ══════════════════════════════════════════════════════
   가격 계산
   - 평상시가: 소싱가 → 환율 환산 → 배송비(¥) + 마진 → 큐텐가
   - 메가포/메가와리: 평상시가 → 행사 공식으로 인상가 역산
   ★ 배송비(shipFee)는 엔화(¥) 단위로 통일
      소싱가(sourcePrice)는 원화(₩) 단위
══════════════════════════════════════════════════════ */
function getRates() {
  return {
    // ★ 환율·수수료율은 **시트가 정본**(Config!B2 / B3). 확장은 QC 캐시에서 읽기만 한다.
    //   화면 입력칸은 읽기 전용 표시용이다 — 여기서 손으로 바꿀 수 있게 두면 시트와 갈라져
    //   큐렌즈 마진과 시트 마진이 안 맞는다(유류할증에서 겪은 이중출처 문제와 같다).
    exchangeRate:       QC.exchangeRate(),
    qFeeRate:           QC.feeRatePct(),
    // ★ 배송비 수수료율(Config!B11) — 상품 요율과 **다른 값**. 상품별 오버라이드는 없다
    //   (실측상 카테고리·외부광고와 무관하게 10.0% 고정이었다).
    shipFeeRate:        QC.shipFeeRatePct(),
    // ★ v5.13.111: "기본 배송비 ¥" 입력칸 삭제 (사장님 요청) — 항상 0.
    //   이 값이 0이 아니면 상품 I열이 빈 경우 무게×요율표 계산을 가로막았다(과소계상 원인).
    //   이제 I열이 비면 calcShipFromWeight(무게, 배송사)로 정확히 산출된다.
    shipFeeJpy:         0,
    marginRate:         +document.getElementById('rMarginRate').value         || 10,   // ★ 평상시 기본 마진율 10%
    megaponRate:        +document.getElementById('rMegaponRate').value        || 9.5,  // ★ 메가포 셀러부담 9.5% 고정
    // ★ v5.13.112: "고객 할인율" 입력칸 삭제 — 큐텐이 정하는 고정값(20%)이라 정본 상수에서 읽는다.
    //   계산에는 계속 쓰인다: 고객결제 = P×(1−이 값), Qoo10보상금 = P×(이 값 − 셀러부담률), 시스템이용료 기준액.
    megawariRate:       (typeof QM !== 'undefined' && QM.MEGA_DEFAULTS) ? QM.MEGA_DEFAULTS.megawariRate : 20,
    megawariEventFee:   +document.getElementById('rMegawariEventFee').value   || 13,
    megawariSellerRate: +document.getElementById('rMegawariSellerRate').value || 10,
    // ★ v5.13.109: 메가할인 시스템 이용료(구매자 결제액 %) — 화면 입력칸 없이 정본 상수만 사용
    megawariSysFeePct:  (typeof QM !== 'undefined' && QM.MEGA_DEFAULTS) ? QM.MEGA_DEFAULTS.megawariSysFeePct : 1,
  };
}

/* ★ 요율 입력칸 → chrome.storage(calcSettings) 저장 (디바운스)
   예전엔 요율 입력칸에 'input' 리스너가 renderTable()만 걸려 있고 **저장 코드가 없었다.**
   그래서 큐렌즈에서 값을 쳐도 그 세션에서만 쓰이고 어디에도 안 남았다.

   ★ 환율(Config!B2)·수수료율(Config!B3)은 **여기서 저장하지 않는다.** 시트가 정본이고
     확장은 읽기만 한다. 저장하면 확장 값과 시트 값이 갈라져 마진이 안 맞는다.
   ★ calcSettings는 큐토(popup)와 **공유하는 키**다. 통째로 덮어쓰면 큐토가 저장한
     국내배송비·포장비 등이 날아간다 → 반드시 기존 값에 merge. */
/* ★ 시트 정본 요율(환율·수수료율)을 입력칸에 반영 + 읽기 전용 고정.
   QC 캐시가 갱신될 때마다 다시 부른다. */
function renderCanonRateFields() {
  const ex  = document.getElementById('rExchangeRate');
  const fee = document.getElementById('rQFeeRate');
  const live = QC.ready();

  if (ex) {
    ex.value = QC.exchangeRate();
    ex.readOnly = true;
    ex.title = live
      ? `시트 Config!B2 정본 (${QC.exchangeRate()}). 바꾸려면 시트에서 고치고 [🔄 유류할증 갱신]을 누르세요.`
      : `시트를 아직 못 읽어 코드 정본(${QM.DEFAULTS.exchangeRate})으로 표시 중. [🔄 유류할증 갱신]을 누르세요.`;
    ex.style.opacity = live ? '' : '.6';
  }
  if (fee) {
    fee.value = QC.feeRatePct();
    fee.readOnly = true;
    fee.title = live
      ? `시트 Config!B3 정본 (${QC.feeRatePct()}%). 바꾸려면 시트에서 고치고 [🔄 유류할증 갱신]을 누르세요.`
      : `시트를 아직 못 읽어 코드 정본(${QM.DEFAULTS.feeRatePct}%)으로 표시 중.`;
    fee.style.opacity = live ? '' : '.6';
  }
  // 메가포 카드의 수수료 표시도 동기화
  const feeP = document.getElementById('rQFeeRateP');
  if (feeP) feeP.value = QC.feeRatePct();
}

let _saveRatesTimer = null;
function saveRatesToStorage() {
  clearTimeout(_saveRatesTimer);
  _saveRatesTimer = setTimeout(async () => {
    const r = getRates();
    const cur = (await storageGet(['calcSettings'])).calcSettings || {};
    const next = Object.assign({}, cur, {
      // ★ v5.13.111: shipFeeJpy(기본 배송비 ¥) 저장 제거 — 입력칸 삭제됨.
      //   기존 저장값이 남아 있어도 읽지 않으므로 무해하지만, 여기서 0으로 덮어 잔재를 정리한다.
      shipFeeJpy:         0,
      marginRate:         r.marginRate,
      megaponRate:        r.megaponRate,
      // ★ v5.13.112: megawariRate는 정본 상수(20) — 입력칸 삭제됨. 옛 값이 남지 않도록 상수로 덮어쓴다.
      megawariRate:       r.megawariRate,
      megawariEventFee:   r.megawariEventFee,
      megawariSellerRate: r.megawariSellerRate,
    });
    await storageSet({ calcSettings: next });
    _calcCosts = next;                       // ★ v1.9.32: costInputs()는 더 이상 안 읽음(QC로 전환).
                                              //   팝업(popup.js) 프리필용으로만 calcSettings를 유지.
    log(`요율 저장됨 (목표마진 ${r.marginRate}%) · 환율/수수료/포장·배송비는 시트 정본`, 'ok');
  }, 600);
}

// ★ 배대지비용 ₩ → ¥ 환산. 시트 I열·CSV "국제배송비_원"은 **항상 원화로 확정**이다.
//   예전엔 "값이 1000 이상이면 원화" 라고 **크기로 통화를 추측**했는데, 공식 요율표엔
//   KSE 2.5kg=1,090¥ · 20kg=4,820¥ 처럼 1000 넘는 정상 엔화 요금이 많아서 멀쩡한 엔화가
//   원화로 오인돼 1/9.5로 뭉개졌다. 단위가 확정된 자리에서는 추측하지 않는다.
function shipKrwToJpy(krw) {
  const v = +krw || 0;
  if (!(v > 0)) return 0;
  return Math.round(v / QM.DEFAULTS.costRate);
}

// 배대지 ¥ → ₩ (원가 환율). 설정 UI의 환율은 **매출** 환율이므로 여기 쓰면 안 된다.
function shipJpyToKrw(jpy) {
  const v = +jpy || 0;
  return v > 0 ? Math.round(v * QM.DEFAULTS.costRate) : 0;
}

// ★ v1.9.29: 상품별 수수료율(it.qFeeRate)이 있으면 그 값으로 r을 오버라이드, 없으면 전역 r 그대로
//   marginRate가 상품별로 동작하는 것과 동일한 패턴. 정산 CSV 매핑/수동 입력으로 it.qFeeRate 설정됨.
function rateFor(it, r) {
  return (it && +it.qFeeRate > 0) ? { ...r, qFeeRate: +it.qFeeRate } : r;
}

// ★ 2026-07-26: 배송사(J열)로 포장 방식 분기 — 사장님 확인: KSE/MIR REG(직접포장 후 배대지
//   발송)는 포장비+국내배송비, 캐리투제이(포장·국내배송까지 대행)는 포장대행비만.
//   단일 함수로 둬야 나중에 배대지가 늘어도 여기 한 곳만 고치면 된다 — 흩어놓지 말 것.
function usePackAgentFor(carrier) {
  return /캐리투제이/.test(String(carrier || ''));
}

// ★ v1.9.32: 정본 비용 기준값 — 시트 Config!B8/B12/B13/B14가 정본(QC 캐시로 조회).
//   예전엔 chrome.storage(calcSettings)에서 읽었는데, GAS 시트 수식(M/T열)은 다른 저장소
//   (Config!B8 또는 하드코딩 상수)를 써서 큐렌즈 화면과 시트 저장 총원가가 이중출처로 갈렸다
//   (실측: 격차 정확히 고정 ₩ — 수출신고비는 시트 수식에서 아예 누락돼 있었다). 이제 셋 다
//   QC(common/ship_config.js)를 거쳐 시트에서만 읽는다 — calcSettings는 더 이상 안 쓴다.
let _calcCosts = null;
function costInputs() {
  return {
    domesticShipKrw:   QC.domesticShipKrw(),
    packCostKrw:       QC.packCostKrw(),
    packAgentCostKrw:  QC.packAgentCostKrw(),
    exportDeclCostKrw: QC.exportDeclCostKrw(),
  };
}

/* ── ★ 표시용 비용 카드 — 정본 QM 위임 (총비용 셀·hover 내역·툴팁 공용) ──
   예전엔 renderTable / rerenderRowCells 가 각자 계산했고 둘 다 정본과 어긋났다:
     · 포장·국내를 500₩로 박아둠 → 정본(국내배송+포장+포장대행 = 2,500₩)보다 2,000₩ 과소
     · 수수료를 "합계"에 더해서 총원가처럼 보여줌 → 정본 총원가엔 수수료가 없다
     · 부가세환급을 한쪽은 ×0.09, 다른 쪽은 ÷11 → 소싱가 수정 시 같은 셀 숫자가 바뀜
   ★ 여기서 수식을 다시 쓰지 말 것. QM.totalCostKrw / QM.vatRefundKrw 만 부른다.
   국제배송비는 ₩로 환산한 값(원가환율)을 매출환율로 되돌려 표시하므로,
   두 환율이 갈라져도 내역 합이 총원가와 항상 일치한다.

   ⚠️ QM.totalCostKrw 는 **정규화된** 입력을 받는다(모든 비용 키가 채워져 있다고 가정).
      날것의 객체를 그대로 넘기면 빠진 키(fuelSurchargeKrw 등)가 undefined라
      합계 전체가 조용히 NaN이 된다 — 개별 항목은 멀쩡히 보이는데 총원가만 NaN.
      그래서 **반드시 QM.normalize() 를 거치고, 표시 줄도 정규화된 s 에서만 뽑는다.**
      (표시용 변수와 합산용 변수를 따로 두면 언제든 다시 갈라진다) */
function costCardJpy(it, r, ri, shipFeeJpy, custShipJpy, eventPrice) {
  // ★ 정규화 — 빠진 비용 키를 QM.DEFAULTS로 채우고 전부 숫자로 강제
  const s = QM.normalize(Object.assign({}, costInputs(), {
    sourcePriceKrw: it.sourcePrice || 0,
    intlShipKrw:    shipJpyToKrw(shipFeeJpy || 0),
    custShipJpy:    custShipJpy || 0,
    exchangeRate:   r.exchangeRate,
    feeRatePct:     ri.qFeeRate,
    shipFeeRatePct: r.shipFeeRate,
    // ★ v1.9.4: 실측배송비와 같은 방식 — item_manager.js 과거 정산 소급으로 이 ItemCode의
    //   실제 포장대행비(캐리투제이)가 확인된 적 있으면 Config 고정값 대신 그 값을 쓴다.
    packAgentCostKrw: it.realPackFee > 0 ? it.realPackFee : QC.packAgentCostKrw(),
    // ★ 2026-07-26: 배송사별 포장방식 분기 (usePackAgentFor 참조)
    usePackAgent: usePackAgentFor(it.carrier),
  }));

  const ex           = s.exchangeRate;                     // 매출 환율 (표시 ¥ 환산 전용)
  const totalCostKrw = QM.totalCostKrw(s);                 // ★ 수수료 미포함 = 정본 총원가
  const vatRefKrw    = QM.vatRefundKrw(s);                 // 소싱가 × 10/110
  // 포장·국내 = 총원가 − 소싱가 − 국제배송 (나머지 전부). 정본 합산식에서 역산하므로
  // margin.js에 비용 항목이 추가돼도 내역 합이 총원가와 어긋나지 않는다.
  const packKrw      = totalCostKrw - s.sourcePriceKrw - s.intlShipKrw;
  const grossJpy     = eventPrice > 0 ? eventPrice + s.custShipJpy : 0;
  // ★ 상품가·고객배송비에 서로 다른 요율. 정본 QM.evaluate와 같은 식이어야 한다.
  const feeJpy       = grossJpy > 0
    ? Math.round(eventPrice    * s.feeRatePct     / 100)
    + Math.round(s.custShipJpy * s.shipFeeRatePct / 100)
    : 0;

  const cc = {
    srcJpy:       s.sourcePriceKrw / ex,
    shipJpy:      s.intlShipKrw / ex,
    packJpy:      packKrw / ex,
    packKrw,
    feeJpy,
    grossJpy,
    totalCostJpy: totalCostKrw / ex,
    totalCostKrw,
    vatRefJpy:    vatRefKrw / ex,
  };

  // NaN 방어 — 근본 원인은 위에서 막았지만, 새 비용 항목이 정규화를 안 타면 여기서 잡힌다.
  const bad = Object.keys(cc).filter(k => !isFinite(cc[k]));
  if (bad.length) {
    console.warn('[costCardJpy] 유효하지 않은 값:', bad.join(', '),
                 '| ItemCode:', it.code, '| 정규화 입력:', s);
    bad.forEach(k => { cc[k] = 0; });
  }
  return cc;
}

// 총비용 셀 hover 내역 HTML — 정본 카드 하나로 두 렌더 경로 공용
function costCardHtml(cc, ri) {
  const fj = n => `¥${Math.round(n).toLocaleString()}`;
  return `
    <div class="cost-row"><span class="lbl">소싱가</span><span class="val">${fj(cc.srcJpy)}</span></div>
    <div class="cost-row"><span class="lbl">국제배송</span><span class="val">${cc.shipJpy > 0 ? fj(cc.shipJpy) : '-'}</span></div>
    <div class="cost-row"><span class="lbl">포장·국내</span><span class="val">${fj(cc.packJpy)}</span></div>
    <div class="cost-row total"><span class="lbl" style="font-weight:700">총원가</span><span class="val">${fj(cc.totalCostJpy)}</span></div>
    <div class="cost-row" style="opacity:.75"><span class="lbl">수수료(${ri.qFeeRate}%)</span><span class="val">${cc.feeJpy > 0 ? '−'+fj(cc.feeJpy) : '-'}</span></div>
    <div class="cost-row" style="opacity:.75"><span class="lbl">부가세환급</span><span class="val">+${fj(cc.vatRefJpy)}</span></div>`;
}

// 총비용 셀 title 툴팁 — 위 카드와 같은 값
function costCardTooltip(cc, ri, sourcePriceKrw) {
  const fj = n => `¥${Math.round(n).toLocaleString()}`;
  return [
    `소싱가 ${fj(cc.srcJpy)} (₩${(sourcePriceKrw || 0).toLocaleString()})`,
    `국제배송 ${cc.shipJpy > 0 ? fj(cc.shipJpy) : '-'}`,
    `포장·국내 ${fj(cc.packJpy)} (₩${cc.packKrw.toLocaleString()})`,
    `── 총원가 ${fj(cc.totalCostJpy)} (₩${cc.totalCostKrw.toLocaleString()})`,
    `수수료(${ri.qFeeRate}%) −${fj(cc.feeJpy)}  ※ 매출에서 차감 (총원가 아님)`,
    `부가세환급 +${fj(cc.vatRefJpy)}`,
  ].join('\n');
}

// 소싱가(₩) + 국제배송비(¥) + 마진율 → 평상시 큐텐 추천 판매가(¥)
// ★ shipFeeJpy : 엔화 단위 (국제배송비 — QSM 셀러 부담분)
// ★ custShipJpy: 엔화 단위 (고객배송비 — 구매자 부담분, 매출에 포함)
function calcBasePrice(sourcePriceKrw, shipFeeJpy, marginRate, r, custShipJpy, realPackFeeKrw = 0, carrier = '') {
  if (!sourcePriceKrw || sourcePriceKrw <= 0) return 0;
  // ★ 정본 QM.calcMargin — 총원가 대비 마진율로 역산 (분모 = 총원가)
  //   국제배송비는 ¥ 입력이므로 시트 I열과 동일하게 ₩로 환산해 넘긴다.
  //   ★ 이 환산은 **원가환율**(costRate). 아래 exchangeRate는 **매출환율**로 별개다.
  const res = QM.calcMargin(Object.assign({}, costInputs(), {
    sourcePriceKrw:  sourcePriceKrw,
    intlShipKrw:     shipJpyToKrw(shipFeeJpy || r.shipFeeJpy || 0),
    custShipJpy:     custShipJpy || 0,
    exchangeRate:    r.exchangeRate,   // 매출 환산 전용
    feeRatePct:      r.qFeeRate,
    shipFeeRatePct:  r.shipFeeRate,    // ★ 배송비는 다른 요율 — 역산식이 이 값에 의존한다
    targetMarginPct: (marginRate || r.marginRate),
    // ★ v1.9.4: 실측 포장대행비 학습값이 있으면 Config 고정값 대신 사용
    packAgentCostKrw: realPackFeeKrw > 0 ? realPackFeeKrw : QC.packAgentCostKrw(),
    // ★ 2026-07-26: 배송사별 포장방식 분기 (usePackAgentFor 참조)
    usePackAgent: usePackAgentFor(carrier),
  }));
  return res.sellJpy;
}

function calcMegaponPrice(basePriceJpy, r) {
  if (!basePriceJpy) return 0;
  // ★ 메가포 셀러 실질부담 9.5% 고정 (쿠폰 5% + 포인트 환원 4.5%) — r.megaponRate 무시, 하드코딩
  const targetSettle = Math.floor(basePriceJpy * (1 - r.qFeeRate / 100));
  const denom = 1 - (r.qFeeRate / 100) - 0.095;
  if (denom <= 0) return basePriceJpy;
  return Math.ceil(targetSettle / denom / 10) * 10;
}

function calcMegawariPrice(basePriceJpy, r) {
  if (!basePriceJpy) return 0;
  // ★★ v5.13.110: popup.js _calcAdjustedPrice·common/margin.js와 동일한 분모(≈0.762 → 배수 ×1.14).
  //   ⚠️ 셀러부담 10%는 Q통장 별도차감이고 할인지원수수료 감면이 그걸 상계하므로 둘 다 식에 안 넣는다.
  //   과거 오답: 0.596(셀러부담 이중계상 ×1.46) / 0.862(Q통장 차감 누락 ×1.01). 근거는 margin.js 주석.
  const targetSettle = Math.floor(basePriceJpy * (1 - r.qFeeRate / 100));
  const cr    = 1 - r.megawariRate / 100;                                            // 0.8
  const qooR  = Math.max(0, r.megawariRate - r.megawariSellerRate) / 100;             // 0.1
  const feeR  = r.megawariEventFee / 100;                                             // 0.13
  const sysR  = cr * ((+r.megawariSysFeePct || QM.MEGA_DEFAULTS.megawariSysFeePct || 0) / 100); // 0.008
  const denom = cr + qooR - feeR - sysR;                                              // ≈ 0.762
  if (denom <= 0) return basePriceJpy;
  return Math.ceil(targetSettle / denom / 10) * 10;
}

// 행사가 (모드별로 선택)
function getEventPrice(item, mode, r) {
  const ri = rateFor(item, r);  // ★ 상품별 수수료율 반영
  if (mode === 'normal')   return item.basePrice || calcBasePrice(item.sourcePrice, item.shipFee, item.marginRate, ri, item.customerShipJpy, 0, item.carrier);
  if (mode === 'megapon')  return calcMegaponPrice(item.basePrice || calcBasePrice(item.sourcePrice, item.shipFee, item.marginRate, ri, item.customerShipJpy, 0, item.carrier), ri);
  if (mode === 'megawari') return calcMegawariPrice(item.basePrice || calcBasePrice(item.sourcePrice, item.shipFee, item.marginRate, ri, item.customerShipJpy, 0, item.carrier), ri);
  return 0;
}

/* ══════════════════════════════════════════════════════
   ★ 3곳(큐렌즈·큐토·GAS) 0.00%p 통일 — 정본은 common/margin.js
   확정 규칙:
     · 수수료: fee = Math.floor(판매가¥ × 표기율/100)  (¥ 단위 내림)
       ⚠️ 소비세 배수(×1.1) 금지 — 정산서 실측상 표기율이 곧 청구율.
     · 총원가: 구입가+국내배송비+포장비+포장대행비+국제배송비+유류할증료+수출신고비
     · 부가세 환급: 소싱가 × 10/110 (소싱가는 부가세 포함가)
     · 순이익: 환급 후 = 매출 − 총원가 − 수수료 + 부가세환급
       (환급 전 현금이익은 marginBeforeVatPct / profitBeforeVatKrw 로 병기)
     · 분모: 언제나 총원가
     · 표시: 마진율 소수 둘째 자리 반올림
   ★ 수식을 여기서 고치지 말 것. common/margin.js 를 고치면 3곳에 함께 반영된다.
══════════════════════════════════════════════════════ */
//  ★ 정본 위임 — 실제 수식은 common/margin.js (QM.exactMargin) 단일 소스.
//    큐토 popup.js 의 동명 함수와 반드시 동일 동작이어야 한다.
function calculateExactMargin(sellingPriceJpy, p) {
  return QM.exactMargin(sellingPriceJpy, p);
}

// ★ v1.9.29: 행사 모드 이익(¥) + 마진율(%)을 한 번에 계산 (이익/마진율 컬럼 불일치 버그 해결)
//   ★ v1.9.31: 평상시(normal)는 표준 순수함수 calculateExactMargin로 통일 (큐토·GAS와 0.00%p).
//   ★ v5.13.85: 메가포/메가와리도 QM.evaluateMega(margin.js 정본)로 통일 — 분모=총원가로
//   평상시와 동일 규칙. 예전엔 분모=매출(grossJpy)·포장비 고정 500엔짜리 별도 계산이라, 같은
//   상품·같은 가격이어도 큐토(popup.js) "행사 후 실제 마진율"과 여기(분석뷰어) 숫자가 서로
//   달랐다(사장님 지적: "시트랑 큐토의 분석뷰어의 데이터는 같은데 결과값은 다르면 안돼" →
//   "통일하자"). 메가포 셀러부담도 r.megaponRate가 아니라 9.5% 고정으로 통일 — 가격 역산
//   함수 calcMegaponPrice(위)와 이제 완전히 같은 상수를 쓴다(예전엔 이익 계산만 별도로
//   r.megaponRate를 썼던 내부 불일치가 있었음).
function calcEventEconomics(sourcePriceKrw, shipFeeJpy, custShipJpy, eventPrice, mode, r, realPackFeeKrw = 0, carrier = '') {
  if (!eventPrice || eventPrice <= 0 || !sourcePriceKrw) return { profitJpy: null, marginPct: null };

  const input = Object.assign({}, costInputs(), {
    sourcePriceKrw,
    // 배대지 ₩ = 시트 I열과 동일 계산: 국제배송비¥ × **원가환율**
    intlShipKrw:  shipJpyToKrw(shipFeeJpy || r.shipFeeJpy || 0),
    custShipJpy:  custShipJpy || 0,
    feeRatePct:   r.qFeeRate,
    shipFeeRatePct: r.shipFeeRate,
    exchangeRate: r.exchangeRate,
    // ★ v1.9.4: 실측 포장대행비 학습값이 있으면 Config 고정값 대신 사용
    packAgentCostKrw: realPackFeeKrw > 0 ? realPackFeeKrw : QC.packAgentCostKrw(),
    // ★ 2026-07-26: 배송사별 포장방식 분기 (usePackAgentFor 참조)
    usePackAgent: usePackAgentFor(carrier),
  });

  // ── 평상시: 표준 공식 (¥ 통일 / 수수료 round·요율 2종 / 부가세 제외 / 분모=판매가만) ──
  if (mode === 'normal') {
    const res = calculateExactMargin(eventPrice, input);
    return { profitJpy: res.profitJpy, marginPct: res.marginPct,
             profitBeforeVatJpy: res.profitBeforeVatJpy, marginBeforeVatPct: res.marginBeforeVatPct };
  }

  // ── 메가포/메가와리: 정본 QM.evaluateMega (분모=총원가, 부가세환급 포함) ──
  const res = QM.evaluateMega(mode, eventPrice, Object.assign({}, input, {
    megawariRate:       r.megawariRate,
    megawariEventFee:   r.megawariEventFee,
    megawariSellerRate: r.megawariSellerRate,
  }));
  return { profitJpy: res.profitJpy, marginPct: res.marginPct,
           profitBeforeVatJpy: res.profitBeforeVatJpy, marginBeforeVatPct: res.marginBeforeVatPct };
}

// 호환 wrapper — 기존 호출처(마진율만 필요)는 그대로 사용
function calcEventMarginPct(sourcePriceKrw, shipFeeJpy, custShipJpy, eventPrice, mode, r, realPackFeeKrw = 0, carrier = '') {
  return calcEventEconomics(sourcePriceKrw, shipFeeJpy, custShipJpy, eventPrice, mode, r, realPackFeeKrw, carrier).marginPct;
}

/* ══════════════════════════════════════════════════════
   상태
══════════════════════════════════════════════════════ */
let allProducts = [];         // 통합 상품 배열
let filtered    = [];
let currentMode = 'normal';
let page        = 1;
const PER_PAGE  = 30;
let _checked    = new Set();
let _dirty      = new Set();  // 미저장 변경된 상품 코드들
let _deliveryGroups = [];     // ★ v1.9.29: QSM 셀러 배송 그룹 목록 (고객배송비 드롭다운용)
let _sourcingTabId = null;    // ★ v5.13.1: 소싱처 "↗열기" 재사용 탭 — 클릭마다 새 탭 대신 이 탭을 갱신
// ★ v1.9.29: 로컬 캐시 저장 — _dirty도 함께 영속화 (새로고침/확장 리로드 시 변경분 유지 → 저장+QSM반영 가능)
function _saveLocalCache() {
  // ★ 기획세트 구성품 목록(_bundlesMap)도 함께 캐시 — 캐시 복원 시 목록이 사라지지 않게
  return storageSet({ lensItemManagerCache: { ts: Date.now(), items: allProducts, dirty: [..._dirty], bundles: _bundlesMap } });
}
let _webhookUrl = null;
let _autoSaveTimer = null;    // ★ 양방향 동기화: 변경 후 자동저장 타이머

/* ══════════════════════════════════════════════════════
   ★ 기획세트(번들) 상태 (v1.9.11)
   - _bundlesMap: { '1154945768': [{name, url, price, weight, qty, isFree}, ...], ... }
   - _expandedBundles: Set of QSM codes currently expanded
══════════════════════════════════════════════════════ */
let _bundlesMap = {};       // 시트에서 로드한 모든 세트의 구성품 매핑
let _expandedBundles = new Set();  // 펼쳐진 세트 코드 집합
let _bundlesLoaded = false; // 한 번 로드했는지 플래그

async function loadBundlesFromSheet() {
  if (!_webhookUrl) return;
  try {
    const res = await postToWebhook('LENS_BUNDLE_LOAD');
    if (res.ok && res.bundles) {
      _bundlesMap = res.bundles;
      _bundlesLoaded = true;
      // allProducts에 itemType 동기화 (Z열 기준 + 매핑표 기준)
      allProducts.forEach(p => {
        const comps = _bundlesMap[p.code];
        if (comps && comps.length) {
          p.itemType = 'bundle';
          p.componentCount = comps.length;
          // 합계 자동 계산 (소싱가/무게가 비어있는 세트만 — 사용자가 수동 입력한 경우 덮어쓰지 않음)
          const sumPrice = comps.filter(c => !c.isFree).reduce((s,c) => s + (+c.price||0)*(+c.qty||1), 0);
          const sumWeight = comps.reduce((s,c) => s + (+c.weight||0)*(+c.qty||1), 0);
          if (!p.sourcePrice || p._bundleSyncedPrice) {
            p.sourcePrice = sumPrice;
            p._bundleSyncedPrice = true;
          }
          if (!p.weight || p._bundleSyncedWeight) {
            p.weight = +sumWeight.toFixed(2) || QM.DEFAULTS.weightKg;
            p._bundleSyncedWeight = true;
          }
        }
      });
      log(`📦 기획세트 ${res.totalCodes || 0}개 로드`, 'ok');
    }
  } catch (e) {
    console.log('[QLens] 번들 로드 스킵:', e.message);
  }
}

async function saveBundleToSheet(qsmCode, components) {
  if (!_webhookUrl) { toast('webhook 설정 필요', 'err'); return false; }
  try {
    const res = await postToWebhook('LENS_BUNDLE_SAVE', { qsmCode, components });
    if (res.ok) {
      _bundlesMap[qsmCode] = components;
      // Items 측 메타 동기화
      const p = allProducts.find(x => x.code === qsmCode);
      if (p) {
        p.itemType = components.length > 0 ? 'bundle' : 'single';
        p.componentCount = components.length;
        if (components.length > 0) {
          const sumPrice = components.filter(c => !c.isFree).reduce((s,c) => s + (+c.price||0)*(+c.qty||1), 0);
          const sumWeight = components.reduce((s,c) => s + (+c.weight||0)*(+c.qty||1), 0);
          p.sourcePrice = sumPrice;
          p.weight = +sumWeight.toFixed(2) || QM.DEFAULTS.weightKg;
          p._bundleSyncedPrice = true;
          p._bundleSyncedWeight = true;
        }
        _dirty.add(qsmCode);
      }
      _saveLocalCache().catch(() => {});  // ★ 구성품 목록을 캐시에도 반영
      return true;
    } else {
      toast('❌ 저장 실패: ' + (res.error || ''), 'err');
      return false;
    }
  } catch (e) {
    toast('❌ ' + e.message, 'err');
    return false;
  }
}

async function deleteBundleFromSheet(qsmCode) {
  if (!_webhookUrl) return false;
  const res = await postToWebhook('LENS_BUNDLE_DELETE', { qsmCode });
  if (res.ok) {
    delete _bundlesMap[qsmCode];
    const p = allProducts.find(x => x.code === qsmCode);
    if (p) { p.itemType = 'single'; p.componentCount = 0; }
    return true;
  }
  return false;
}

/* ══════════════════════════════════════════════════════
   ★ 번들 자식 행 렌더링 (펼침 시 표시)
══════════════════════════════════════════════════════ */
function renderBundleChildRows(qsmCode, components) {
  if (!components || !components.length) {
    return `<tr class="bundle-child-empty" data-parent="${qsmCode}">
      <td></td>
      <td colspan="13" style="padding:14px 20px;color:var(--text3);font-size:12px;background:rgba(31,41,55,.3)">
        <span style="margin-right:10px">📦 구성품이 없습니다</span>
        <button class="bundle-add-component" data-code="${qsmCode}" style="padding:5px 12px;border-radius:5px;background:var(--blue);border:none;color:#fff;font-size:11px;font-weight:700;cursor:pointer">+ 구성품 추가</button>
        <button class="bundle-convert-single" data-code="${qsmCode}" style="padding:5px 12px;border-radius:5px;background:transparent;border:1px solid var(--border);color:var(--text2);font-size:11px;font-weight:600;cursor:pointer;margin-left:6px">단품으로 변환</button>
      </td>
    </tr>`;
  }

  const totalPrice = components.filter(c => !c.isFree).reduce((s,c) => s + (+c.price||0)*(+c.qty||1), 0);
  const totalWeight = components.reduce((s,c) => s + (+c.weight||0)*(+c.qty||1), 0);

  const childRows = components.map((c, idx) => {
    const subtotal = (+c.price||0) * (+c.qty||1);
    const siteIcon = (c.site||'').includes('올리브영') ? '🌿'
                   : (c.site||'').includes('네이버')  ? '🟢'
                   : (c.site||'').includes('쿠팡')   ? '🛒'
                   : (c.site||'').includes('컬리')   ? '🟣'
                   : '🔗';
    return `<tr class="bundle-child-row" data-parent="${qsmCode}" data-idx="${idx}">
      <td></td>
      <td style="padding:8px 12px 8px 32px;background:rgba(31,41,55,.25)">
        <div style="font-size:9px;color:var(--text3);font-weight:700;margin-bottom:2px">└ 구성품 #${idx+1}${c.isFree?' · 증정':''}</div>
        <div style="font-size:12px;color:var(--text);font-weight:600;line-height:1.3">${c.name||'(이름 없음)'}</div>
        ${c.memo ? `<div style="font-size:10px;color:var(--text3);margin-top:2px">${c.memo}</div>` : ''}
      </td>
      <td style="background:rgba(31,41,55,.25)">
        <div style="font-size:11px">${siteIcon} ${c.site||'-'}</div>
        ${c.url ? `<a href="${c.url}" target="_blank" style="font-size:10px;color:var(--blue);text-decoration:none">↗ 원본보기</a>` : ''}
      </td>
      <td class="td-right" style="background:rgba(31,41,55,.25)">
        <div style="font-family:var(--mono);font-size:12px;font-weight:700;color:${c.isFree?'var(--text3)':'var(--text)'}">₩${Math.round(c.price||0).toLocaleString()}</div>
        ${c.qty > 1 ? `<div style="font-size:9px;color:var(--text3)">× ${c.qty} = ₩${subtotal.toLocaleString()}</div>` : ''}
        ${c.isFree ? '<div style="font-size:9px;color:var(--orange);font-weight:600">증정 (제외)</div>' : ''}
      </td>
      <td class="td-center" style="background:rgba(31,41,55,.25)">
        <div style="font-family:var(--mono);font-size:11px">${(+c.weight||0).toFixed(2)}<span style="font-size:9px;color:var(--text3)">kg</span></div>
      </td>
      <td colspan="7" style="background:rgba(31,41,55,.25);padding:8px 12px">
        <div style="display:flex;gap:6px;align-items:center;justify-content:flex-end">
          <button class="bundle-child-edit" data-code="${qsmCode}" data-idx="${idx}" style="padding:5px 10px;border-radius:5px;background:var(--bg3);border:1px solid var(--border);color:var(--text);font-size:11px;font-weight:600;cursor:pointer">✏️ 편집</button>
          <button class="bundle-child-delete" data-code="${qsmCode}" data-idx="${idx}" style="padding:5px 10px;border-radius:5px;background:transparent;border:1px solid var(--red);color:var(--red);font-size:11px;font-weight:600;cursor:pointer">🗑️</button>
        </div>
      </td>
      <td colspan="2" style="background:rgba(31,41,55,.25)"></td>
    </tr>`;
  }).join('');

  // 마지막 합계 + 추가 버튼 행
  const footerRow = `<tr class="bundle-child-footer" data-parent="${qsmCode}">
    <td></td>
    <td colspan="2" style="padding:10px 12px 12px 32px;background:rgba(31,41,55,.4);font-size:11px;color:var(--text2);font-weight:700">
      📦 ${components.length}개 구성품 · 합계
    </td>
    <td class="td-right" style="background:rgba(31,41,55,.4);padding:10px 8px">
      <div style="font-family:var(--mono);font-size:13px;font-weight:800;color:var(--green)">₩${totalPrice.toLocaleString()}</div>
      <div style="font-size:9px;color:var(--text3)">(증정 제외)</div>
    </td>
    <td class="td-center" style="background:rgba(31,41,55,.4)">
      <div style="font-family:var(--mono);font-size:12px;font-weight:700">${totalWeight.toFixed(2)}<span style="font-size:9px;color:var(--text3)">kg</span></div>
    </td>
    <td colspan="7" style="background:rgba(31,41,55,.4);padding:10px 12px">
      <div style="display:flex;gap:6px;align-items:center;justify-content:flex-end">
        <button class="bundle-add-component" data-code="${qsmCode}" style="padding:6px 14px;border-radius:5px;background:var(--blue);border:none;color:#fff;font-size:11px;font-weight:700;cursor:pointer">+ 구성품 추가</button>
        <button class="bundle-convert-single" data-code="${qsmCode}" style="padding:6px 14px;border-radius:5px;background:transparent;border:1px solid var(--border);color:var(--text2);font-size:11px;font-weight:600;cursor:pointer">단품으로 변환</button>
      </div>
    </td>
    <td colspan="2" style="background:rgba(31,41,55,.4)"></td>
  </tr>`;

  return childRows + footerRow;
}

/* ══════════════════════════════════════════════════════
   ★ 구성품 편집 모달 (추가/수정 공용)
══════════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════
   ★ 일괄 기획 전환 모달 (v1.9.12)
   - 여러 상품을 한 번에 기획세트로 변경 (기본 1개 구성품, 메인 상품 정보 자동)
   - 사용자는 각 행별로 펼쳐서 추가 구성품 입력 가능
══════════════════════════════════════════════════════ */
function openBulkBundleConvertModal(targets) {
  const modal = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = `📦 ${targets.length}개 상품을 기획세트로 전환`;
  document.getElementById('modalBody').innerHTML = `
    <div style="font-size:12px;color:var(--text2);margin-bottom:12px;padding:10px 14px;background:rgba(124,58,237,.1);border-left:3px solid #a855f7;border-radius:5px;line-height:1.6">
      💡 선택된 <strong style="color:var(--text)">${targets.length}개</strong> 상품을 일괄로 기획세트로 전환합니다.<br>
      각 상품의 기존 소싱 정보(상품명/URL/가격/무게)가 <strong style="color:#a855f7">구성품 #1</strong>로 자동 등록됩니다.<br>
      추가 구성품은 전환 완료 후 각 상품의 행을 펼쳐 입력하세요.
    </div>
    <div style="max-height:280px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:8px;background:var(--bg2)">
      ${targets.map((t, i) => `
        <div style="display:flex;align-items:center;gap:10px;padding:7px 10px;border-bottom:1px solid var(--border);font-size:12px">
          <div style="font-size:10px;color:var(--text3);min-width:30px">${i+1}.</div>
          <div style="flex:1">
            <div style="font-weight:700;color:var(--text)">${(t.sellerCode || t.name || '').slice(0,60)}</div>
            <div style="font-size:10px;color:var(--text3);font-family:var(--mono);margin-top:2px">${t.code}</div>
          </div>
          <div style="font-family:var(--mono);font-size:11px;color:var(--text2)">₩${(t.sourcePrice||0).toLocaleString()}</div>
        </div>
      `).join('')}
    </div>
    <div style="margin-top:12px;padding:10px 14px;background:var(--bg3);border-radius:6px;font-size:11.5px;color:var(--text2);line-height:1.6">
      ⚠️ 전환 후엔 각 상품이 <strong style="color:#a855f7">기획세트</strong>로 표시되며, 펼쳐서 추가 구성품을 입력할 수 있습니다.<br>
      되돌리려면 [단품으로 변환] 버튼을 사용하세요.
    </div>
  `;
  document.getElementById('modalPreview').style.display = 'none';

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#7c3aed,#a855f7)';
  okBtn.textContent = `✅ ${targets.length}개 전환`;
  modal.classList.add('show');

  okBtn.onclick = async () => {
    okBtn.disabled = true;
    let ok = 0, fail = 0;
    for (let i = 0; i < targets.length; i++) {
      const p = targets[i];
      okBtn.textContent = `⏳ ${i+1}/${targets.length} 처리 중...`;
      const components = [{
        name: p.sellerCode || p.name || p.code,
        site: p.sourcingSite || '',
        url:  p.sourceUrl || '',
        price: +p.sourcePrice || 0,
        weight: +p.weight || 0,
        qty: 1,
        isFree: false,
        memo: '메인 상품 (일괄 전환)',
      }];
      try {
        const success = await saveBundleToSheet(p.code, components);
        if (success) {
          ok++;
          _expandedBundles.add(p.code);  // 자동 펼침으로 추가 입력 유도
        } else fail++;
      } catch (e) { fail++; }
      // 부담 줄이기
      if (i % 5 === 4) await new Promise(r => setTimeout(r, 100));
    }
    okBtn.disabled = false;
    okBtn.textContent = `✅ ${targets.length}개 전환`;
    modal.classList.remove('show');
    toast(`✅ ${ok}개 전환 완료${fail ? ` (실패 ${fail})` : ''}`, fail ? 'warn' : 'ok');
    log(`📦 일괄 기획 전환: 성공 ${ok}개 / 실패 ${fail}개`, 'ok');
    renderTable(); updateSummary();
  };
  document.getElementById('modalCancel').onclick = () => modal.classList.remove('show');
}

/* ══════════════════════════════════════════════════════
   ★ 단품 → 기획세트 전환 모달 (v1.9.12)
   - 여러 구성품을 한 번에 입력 (행 추가/삭제 가능)
   - 첫 번째 구성품에 기존 상품의 소싱처/URL/가격 자동 채움
══════════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════
   ★ v1.9.19 — 소싱 URL 수정 모달 (컴팩트 컬럼화)
══════════════════════════════════════════════════════ */
function openUrlEditModal(qsmCode, currentUrl) {
  const p = allProducts.find(x => x.code === qsmCode);
  if (!p) return;

  const modal = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = '🔗 소싱 URL 수정';
  document.getElementById('modalBody').innerHTML = `
    <div style="font-size:12px;color:var(--text2);margin-bottom:12px;line-height:1.6">
      <div style="margin-bottom:6px"><strong style="color:var(--text)">${p.sellerCode || p.name || qsmCode}</strong></div>
      <div style="font-size:11px;color:var(--text3);font-family:var(--mono)">${qsmCode}</div>
    </div>
    <label style="display:block;font-size:11px;color:var(--text2);font-weight:600;margin-bottom:6px">소싱 URL</label>
    <input id="urlEditInput" type="text" value="${(currentUrl || '').replace(/"/g, '&quot;')}"
           placeholder="https://www.oliveyoung.co.kr/..."
           style="width:100%;padding:10px 12px;background:var(--bg);border:1.5px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;font-family:var(--mono)">
    <div style="margin-top:10px;padding:10px 14px;background:var(--bg3);border-radius:6px;font-size:11px;color:var(--text2);line-height:1.6">
      💡 URL 변경 시 자동으로 소싱처(올리브영/네이버/쿠팡 등)가 감지됩니다.<br>
      비워두고 저장하면 URL이 삭제됩니다.
    </div>
  `;
  document.getElementById('modalPreview').style.display = 'none';

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#1a73e8,#4f9eff)';
  okBtn.textContent = '✅ 저장';
  modal.classList.add('show');

  setTimeout(() => {
    const inp = document.getElementById('urlEditInput');
    inp?.focus();
    inp?.select();
  }, 50);

  // Enter 키로 저장
  document.getElementById('urlEditInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); okBtn.click(); }
  });

  okBtn.onclick = () => {
    const newUrl = document.getElementById('urlEditInput').value.trim();
    const oldUrl = p.sourceUrl || '';
    if (newUrl === oldUrl) { modal.classList.remove('show'); return; }
    pushUndo(qsmCode, 'sourceUrl', oldUrl, newUrl, '소싱 URL 수정');
    p.sourceUrl = newUrl;
    // 소싱처 자동 감지
    if (newUrl) {
      const host = (() => { try { return new URL(newUrl).hostname; } catch { return ''; } })().replace('www.', '');
      if (host.includes('oliveyoung'))      p.sourcingSite = '올리브영';
      else if (host.includes('naver'))      p.sourcingSite = '네이버';
      else if (host.includes('coupang'))    p.sourcingSite = '쿠팡';
      else if (host.includes('kurly'))      p.sourcingSite = '마켓컬리';
      else if (host.includes('musinsa'))    p.sourcingSite = '무신사';
      else if (host.includes('daiso'))      p.sourcingSite = '다이소';
      else if (host.includes('themedicube')) p.sourcingSite = '메디큐브';
    }
    // ★ 표준 소싱코드 재생성 — 한국어 상품명(sellerCode)은 절대 건드리지 않고 별도 필드에만 기록
    p.sourceCode = newUrl ? generateSourceCode(p.brand, newUrl) : '';
    _dirty.add(qsmCode);
    modal.classList.remove('show');
    toast(p.sourceCode ? `✅ URL 저장됨 · 소싱코드 ${p.sourceCode} (시트 저장 필요)` : '✅ URL 저장됨 (시트 저장 필요)', 'ok');
    renderTable(); updateSummary();
  };
  document.getElementById('modalCancel').onclick = () => modal.classList.remove('show');
}

// ★ 소싱페이지 ↗ — 분할 보기(Split View) 만드는 법 안내 모달
//   반환: true=소싱페이지 열기 진행 / false=취소
function showSplitGuideModal() {
  return new Promise(resolve => {
    const modal = document.getElementById('modal');
    document.getElementById('modalTitle').textContent = '🪟 소싱페이지를 큐렌즈 옆에 나란히 보기';
    document.getElementById('modalBody').innerHTML = `
      <div style="font-size:13px;line-height:1.7;color:var(--text)">
        크롬 <b>분할 보기(Split View)</b>로 한 번만 묶어두면, 이후 ↗ 버튼이
        <b>옆칸을 자동으로 갈아끼워서</b> 새 탭/창 없이 큐렌즈 옆에서 바로 확인할 수 있어요.
        <div style="margin-top:12px;padding:12px 14px;background:var(--bg3);border-radius:8px;font-size:12.5px;line-height:1.95">
          <b>방법 A — 탭 우클릭</b><br>
          잠시 후 열릴 <b>소싱 탭을 우클릭 → "새 분할 보기에 탭 추가"</b><br>
          <span style="color:var(--text3)">(또는 메뉴명이 "분할 화면" / "Split view"일 수 있어요)</span><br><br>
          <b>방법 B — 드래그</b><br>
          소싱 탭을 잡아 화면 <b>오른쪽 끝까지 드래그</b><br><br>
          → 큐렌즈와 <b>좌우로 나란히</b> 배치되면 끝! 사이드패널도 함께 떠 있어요.
        </div>
        <div style="margin-top:10px;font-size:11px;color:var(--text3)">※ 크롬 140 버전 이상에서 지원됩니다. 메뉴가 없으면 크롬을 최신으로 업데이트하세요.</div>
        <label style="display:flex;align-items:center;gap:7px;margin-top:14px;font-size:12px;color:var(--text2);cursor:pointer">
          <input type="checkbox" id="splitGuideHide"> 다시 보지 않기
        </label>
      </div>`;
    document.getElementById('modalPreview').style.display = 'none';
    const okBtn = document.getElementById('modalOk');
    okBtn.className = 'modal-btn confirm';
    okBtn.style.background = 'linear-gradient(135deg,#1a73e8,#4f9eff)';
    okBtn.textContent = '🔗 소싱페이지 열기';
    modal.classList.add('show');
    okBtn.onclick = () => {
      if (document.getElementById('splitGuideHide')?.checked) {
        chrome.storage.local.set({ lensSplitGuideHide: true });
      }
      modal.classList.remove('show');
      resolve(true);
    };
    document.getElementById('modalCancel').onclick = () => {
      modal.classList.remove('show');
      resolve(false);
    };
  });
}

// ★ v1.9.29: 상품명(한국어/일본어) 수정 모달
//   한국어 상품명 = sellerCode(시트 C열), 일본어 상품명 = name(시트 D열)
//   ★ v1.9.32: 메모(시트 X열) 인라인 입력 추가 — 기존 setMemoForSelected(일괄 기재)와
//   동일 필드(p.memo)를 공유. 저장 흐름도 동일(_dirty → saveToSheet/savePartialToSheet).
function openNameEditModal(qsmCode) {
  const p = allProducts.find(x => x.code === qsmCode);
  if (!p) return;

  const modal = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = '✏️ 브랜드·상품명·수수료 수정';
  document.getElementById('modalBody').innerHTML = `
    <div style="font-size:11px;color:var(--text3);font-family:var(--mono);margin-bottom:12px">상품코드 ${qsmCode}</div>
    <label style="display:block;font-size:11px;color:var(--text2);font-weight:600;margin-bottom:6px">🏷️ 브랜드명 <span style="color:var(--text3);font-weight:400">(시트 B열 · 일본어, 필터/검색 기준)</span></label>
    <input id="brandInput" type="text" value="${(p.brand || '').replace(/"/g, '&quot;')}"
           placeholder="例: トリデン / アヌア (큐텐 표기 브랜드명)"
           style="width:100%;padding:10px 12px;background:var(--bg);border:1.5px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;margin-bottom:14px">
    <label style="display:block;font-size:11px;color:var(--text2);font-weight:600;margin-bottom:6px">🇰🇷 한국어 상품명 <span style="color:var(--text3);font-weight:400">(시트 C열)</span></label>
    <input id="nameKoInput" type="text" value="${(p.sellerCode || '').replace(/"/g, '&quot;')}"
           placeholder="예: 토리든 다이브인 저분자 히알루론산 세럼"
           style="width:100%;padding:10px 12px;background:var(--bg);border:1.5px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;margin-bottom:14px">
    <label style="display:block;font-size:11px;color:var(--text2);font-weight:600;margin-bottom:6px">🇯🇵 일본어 상품명 <span style="color:var(--text3);font-weight:400">(시트 D열)</span></label>
    <input id="nameJaInput" type="text" value="${(p.name || '').replace(/"/g, '&quot;')}"
           placeholder="例: トリデン ダイブイン セラム"
           style="width:100%;padding:10px 12px;background:var(--bg);border:1.5px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;margin-bottom:14px">
    <label style="display:block;font-size:11px;color:var(--text2);font-weight:600;margin-bottom:6px">📊 큐텐 수수료율(%) <span style="color:var(--text3);font-weight:400">(비우면 기본 ${getRates().qFeeRate}% · 정산CSV로 자동입력 가능)</span></label>
    <input id="qFeeRateInput" type="number" step="0.1" min="0" max="30" value="${p.qFeeRate || ''}"
           placeholder="${getRates().qFeeRate}"
           style="width:100%;padding:10px 12px;background:var(--bg);border:1.5px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;margin-bottom:14px">
    <label style="display:block;font-size:11px;color:var(--text2);font-weight:600;margin-bottom:6px">📝 메모 <span style="color:var(--text3);font-weight:400">(시트 X열 · 시트·큐렌즈에만 표시, QSM 미반영)</span></label>
    <textarea id="memoInputInline" rows="2" placeholder="선택"
           style="width:100%;padding:10px 12px;background:var(--bg);border:1.5px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;resize:vertical;font-family:inherit">${(p.memo || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</textarea>
    <div style="margin-top:10px;padding:10px 14px;background:var(--bg3);border-radius:6px;font-size:11px;color:var(--text2);line-height:1.6">
      💡 저장 후 <strong>[💾 저장+QSM반영]</strong> 또는 <strong>[📤 시트에 저장]</strong>으로 시트에 반영하세요.
    </div>
  `;
  document.getElementById('modalPreview').style.display = 'none';

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#1a73e8,#4f9eff)';
  okBtn.textContent = '✅ 저장';
  modal.classList.add('show');

  setTimeout(() => { const inp = document.getElementById('brandInput'); inp?.focus(); inp?.select(); }, 50);

  okBtn.onclick = () => {
    const newBrand = document.getElementById('brandInput').value.trim();
    const newKo = document.getElementById('nameKoInput').value.trim();
    const newJa = document.getElementById('nameJaInput').value.trim();
    const feeStr = document.getElementById('qFeeRateInput').value.trim();
    const newFee = feeStr === '' ? '' : (+feeStr || '');
    const newMemo = document.getElementById('memoInputInline').value.trim();
    const oldBrand = p.brand || '';
    const oldKo = p.sellerCode || '';
    const oldJa = p.name || '';
    const oldFee = p.qFeeRate || '';
    const oldMemo = p.memo || '';
    let changed = false;
    if (newBrand !== oldBrand) { pushUndo(qsmCode, 'brand', oldBrand, newBrand, '브랜드명 수정'); p.brand = newBrand; changed = true; }
    if (newKo !== oldKo) { pushUndo(qsmCode, 'sellerCode', oldKo, newKo, '한국어 상품명 수정'); p.sellerCode = newKo; changed = true; }
    if (newJa !== oldJa) { pushUndo(qsmCode, 'name', oldJa, newJa, '일본어 상품명 수정'); p.name = newJa; changed = true; }
    if (newMemo !== oldMemo) { pushUndo(qsmCode, 'memo', oldMemo, newMemo, '메모 수정'); p.memo = newMemo; changed = true; }
    if (newFee !== oldFee) {
      pushUndo(qsmCode, 'qFeeRate', oldFee, newFee, '수수료율(%) 수정'); p.qFeeRate = newFee; changed = true;
      // ★ 수수료율은 추천가에 반영되므로 basePrice 재계산
      const r = getRates();
      p.basePrice = calcBasePrice(p.sourcePrice, p.shipFee, p.marginRate, rateFor(p, r), p.customerShipJpy, 0, p.carrier);
    }
    modal.classList.remove('show');
    if (changed) {
      _dirty.add(qsmCode);
      toast('✅ 저장됨 (시트 저장 필요)', 'ok');
      applyFilter(); updateSummary();   // ★ 브랜드/수수료 변경 시 필터·계산 갱신
    }
  };
  document.getElementById('modalCancel').onclick = () => modal.classList.remove('show');
}

function openBundleSetupModal(qsmCode) {
  const p = allProducts.find(x => x.code === qsmCode);
  if (!p) return;

  // 기존 데이터로 첫 구성품 prefill
  const initialComponents = [
    {
      name: p.sellerCode || p.name || '',
      site: p.sourcingSite || '',
      url:  p.sourceUrl || '',
      price: +p.sourcePrice || 0,
      weight: +p.weight || 0,
      qty: 1,
      isFree: false,
      memo: '메인 상품 (전환 자동 등록)',
    },
    { name:'', site:'', url:'', price:0, weight:0, qty:1, isFree:false, memo:'' },
  ];

  const modal = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = `📦 기획세트로 전환 — ${p.sellerCode || p.name || qsmCode}`;

  const renderComponentRow = (c, idx) => `
    <div class="bs-row" data-idx="${idx}" style="display:grid;grid-template-columns:30px 1.6fr 100px 1.4fr 95px 75px 55px 60px 32px;gap:6px;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)">
      <div style="font-size:11px;color:var(--text3);text-align:center;font-weight:700">#${idx+1}</div>
      <input class="bs-name inline-input" placeholder="구성품명" value="${(c.name||'').replace(/"/g,'&quot;')}" style="font-size:12px;padding:6px">
      <select class="bs-site inline-input" style="font-size:11px;padding:6px">
        <option value="">소싱처</option>
        <option ${c.site==='올리브영'?'selected':''}>올리브영</option>
        <option ${c.site==='네이버'?'selected':''}>네이버</option>
        <option ${c.site==='쿠팡'?'selected':''}>쿠팡</option>
        <option ${c.site==='컬리'?'selected':''}>컬리</option>
        <option ${c.site==='무신사'?'selected':''}>무신사</option>
        <option ${c.site==='다이소'?'selected':''}>다이소</option>
        <option ${c.site && !['올리브영','네이버','쿠팡','컬리','무신사','다이소'].includes(c.site) ? 'selected':''}>${c.site && !['올리브영','네이버','쿠팡','컬리','무신사','다이소'].includes(c.site) ? c.site : '기타'}</option>
      </select>
      <input class="bs-url inline-input" placeholder="https://..." value="${(c.url||'').replace(/"/g,'&quot;')}" style="font-size:11px;padding:6px">
      <input type="number" class="bs-price inline-input" placeholder="가격₩" value="${c.price||''}" min="0" step="100" style="font-size:11px;padding:6px;text-align:right;font-family:var(--mono)">
      <input type="number" class="bs-weight inline-input" placeholder="kg" value="${c.weight||''}" min="0" step="0.1" max="30" style="font-size:11px;padding:6px;text-align:right;font-family:var(--mono)">
      <input type="number" class="bs-qty inline-input" value="${c.qty||1}" min="1" step="1" style="font-size:11px;padding:6px;text-align:center;font-family:var(--mono)">
      <label style="display:flex;align-items:center;justify-content:center;cursor:pointer" title="증정품"><input type="checkbox" class="bs-free" ${c.isFree?'checked':''}></label>
      <button class="bs-delete" type="button" title="삭제" style="background:transparent;border:1px solid var(--border);color:var(--red);font-size:14px;cursor:pointer;border-radius:4px;padding:3px 6px">✕</button>
    </div>
  `;

  let currentComponents = initialComponents.slice();

  const renderAll = () => {
    document.getElementById('modalBody').innerHTML = `
      <div style="font-size:12px;color:var(--text2);margin-bottom:10px;padding:8px 12px;background:rgba(124,58,237,.1);border-left:3px solid #a855f7;border-radius:5px">
        💡 이 상품(<strong style="color:var(--text)">${qsmCode}</strong>)을 <strong style="color:#a855f7">기획세트</strong>로 등록합니다.<br>
        기존 소싱 정보가 <strong>구성품 #1</strong>에 자동으로 들어가 있습니다. 추가 구성품을 입력하세요.
      </div>
      <div style="display:grid;grid-template-columns:30px 1.6fr 100px 1.4fr 95px 75px 55px 60px 32px;gap:6px;padding:8px 0 4px 0;font-size:10px;color:var(--text3);font-weight:700;border-bottom:1.5px solid var(--border);text-align:center">
        <div>#</div><div style="text-align:left;padding-left:6px">구성품명</div><div>소싱처</div><div style="text-align:left;padding-left:6px">URL</div><div>가격(₩)</div><div>무게(kg)</div><div>수량</div><div>증정</div><div></div>
      </div>
      <div id="bsRows" style="max-height:340px;overflow-y:auto">
        ${currentComponents.map((c, i) => renderComponentRow(c, i)).join('')}
      </div>
      <button id="bsAddRow" type="button" style="margin-top:10px;padding:8px 14px;border-radius:6px;background:transparent;border:1px dashed var(--blue);color:var(--blue);font-size:12px;font-weight:600;cursor:pointer;width:100%">+ 구성품 행 추가</button>
      <div style="margin-top:10px;padding:8px 12px;background:var(--bg3);border-radius:6px;font-size:11px;color:var(--text2);display:flex;justify-content:space-between">
        <span>구성품: <strong id="bsCount" style="color:var(--text)">${currentComponents.length}</strong>개</span>
        <span>합계: <strong id="bsTotal" style="color:var(--green);font-family:var(--mono)">₩0</strong> · <strong id="bsTotalWeight" style="color:var(--text);font-family:var(--mono)">0kg</strong></span>
      </div>
    `;

    bindRowEvents();
    updateBsSummary();
  };

  const collectFromDOM = () => {
    const rows = document.querySelectorAll('.bs-row');
    const list = [];
    rows.forEach(row => {
      list.push({
        name:   row.querySelector('.bs-name').value.trim(),
        site:   row.querySelector('.bs-site').value,
        url:    row.querySelector('.bs-url').value.trim(),
        price:  +row.querySelector('.bs-price').value || 0,
        weight: +row.querySelector('.bs-weight').value || 0,
        qty:    +row.querySelector('.bs-qty').value || 1,
        isFree: row.querySelector('.bs-free').checked,
        memo:   '',
      });
    });
    return list;
  };

  const updateBsSummary = () => {
    const list = collectFromDOM();
    const totalPrice  = list.filter(c => !c.isFree).reduce((s,c) => s + c.price * c.qty, 0);
    const totalWeight = list.reduce((s,c) => s + c.weight * c.qty, 0);
    document.getElementById('bsCount').textContent = list.length;
    document.getElementById('bsTotal').textContent = '₩' + totalPrice.toLocaleString();
    document.getElementById('bsTotalWeight').textContent = totalWeight.toFixed(2) + 'kg';
  };

  const bindRowEvents = () => {
    document.querySelectorAll('.bs-row').forEach(row => {
      row.querySelectorAll('input, select').forEach(el => {
        el.addEventListener('input',  updateBsSummary);
        el.addEventListener('change', updateBsSummary);
      });
      row.querySelector('.bs-delete')?.addEventListener('click', () => {
        if (document.querySelectorAll('.bs-row').length <= 1) {
          toast('최소 1개 구성품이 필요합니다', 'err'); return;
        }
        // 현재 상태 수집 → 해당 행 제외 → 재렌더
        const idx = +row.dataset.idx;
        currentComponents = collectFromDOM().filter((_, i) => i !== idx);
        renderAll();
      });
    });
    document.getElementById('bsAddRow')?.addEventListener('click', () => {
      currentComponents = collectFromDOM();
      currentComponents.push({ name:'', site:'', url:'', price:0, weight:0, qty:1, isFree:false, memo:'' });
      renderAll();
    });
  };

  renderAll();
  document.getElementById('modalPreview').style.display = 'none';

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#7c3aed,#a855f7)';
  okBtn.textContent = '✅ 기획세트로 저장';
  modal.classList.add('show');

  okBtn.onclick = async () => {
    const list = collectFromDOM().filter(c => c.name); // 이름 없는 행 제외
    if (list.length < 1) {
      toast('구성품을 최소 1개 입력하세요', 'err'); return;
    }
    okBtn.disabled = true;
    okBtn.textContent = '⏳ 저장 중...';
    const ok = await saveBundleToSheet(qsmCode, list);
    okBtn.disabled = false;
    okBtn.textContent = '✅ 기획세트로 저장';
    if (ok) {
      modal.classList.remove('show');
      _expandedBundles.add(qsmCode);  // 펼침 상태 유지
      toast(`✅ ${qsmCode} 기획세트 등록 완료 (구성품 ${list.length}개)`, 'ok');
      log(`📦 ${qsmCode} 기획세트 전환: ${list.length}개 구성품`, 'ok');
      renderTable(); updateSummary();
    }
  };
  document.getElementById('modalCancel').onclick = () => modal.classList.remove('show');
}

function openBundleComponentEditor(qsmCode, idx) {
  const isNew = idx < 0;
  const comps = _bundlesMap[qsmCode] || [];
  const c = isNew ? { name:'', site:'', url:'', price:0, weight:0, qty:1, isFree:false, memo:'' } : { ...comps[idx] };
  if (!c) return;

  const modal = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = `📦 구성품 ${isNew ? '추가' : '편집'}`;
  document.getElementById('modalBody').innerHTML = `
    <div style="display:grid;grid-template-columns:auto 1fr;gap:10px 14px;align-items:center;font-size:12.5px">
      <label style="color:var(--text2);font-weight:600">구성품명</label>
      <input id="bcInpName" type="text" value="${(c.name||'').replace(/"/g,'&quot;')}" placeholder="예: 독도 토너 200ml" class="inline-input" style="padding:8px;font-size:13px;text-align:left">
      <label style="color:var(--text2);font-weight:600">소싱처</label>
      <select id="bcInpSite" class="inline-input" style="padding:8px;font-size:13px;text-align:left">
        <option value="">선택...</option>
        <option ${c.site==='올리브영'?'selected':''}>올리브영</option>
        <option ${c.site==='네이버'?'selected':''}>네이버</option>
        <option ${c.site==='쿠팡'?'selected':''}>쿠팡</option>
        <option ${c.site==='컬리'?'selected':''}>컬리</option>
        <option ${c.site==='무신사'?'selected':''}>무신사</option>
        <option ${c.site==='다이소'?'selected':''}>다이소</option>
        <option ${c.site && !['올리브영','네이버','쿠팡','컬리','무신사','다이소'].includes(c.site) ? 'selected' : ''}>${c.site && !['올리브영','네이버','쿠팡','컬리','무신사','다이소'].includes(c.site) ? c.site : '기타'}</option>
      </select>
      <label style="color:var(--text2);font-weight:600">소싱 URL</label>
      <input id="bcInpUrl" type="text" value="${(c.url||'').replace(/"/g,'&quot;')}" placeholder="https://..." class="inline-input" style="padding:8px;font-size:13px;text-align:left">
      <div style="grid-column:1/-1;background:var(--bg4);border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin:2px 0">
        <div style="font-size:11px;color:var(--text2);font-weight:600;margin-bottom:6px">🧮 묶음 나누기 계산기 (선택 — 2개·6개 묶음을 나눠 판매할 때)</div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input id="bcInpBundlePrice" type="number" min="0" step="100" placeholder="묶음 전체가격(₩)" class="inline-input" style="flex:1;min-width:110px;padding:6px;font-size:12px;text-align:right;font-family:var(--mono)">
          <input id="bcInpBundleWeight" type="number" min="0" step="0.1" placeholder="묶음 전체무게(kg)" class="inline-input" style="flex:1;min-width:110px;padding:6px;font-size:12px;text-align:right;font-family:var(--mono)">
          <span style="color:var(--text3);font-size:12px">÷</span>
          <input id="bcInpBundleCount" type="number" min="1" step="1" placeholder="묶음 수(예:6)" class="inline-input" style="width:80px;padding:6px;font-size:12px;text-align:right;font-family:var(--mono)">
          <button type="button" id="bcBtnBundleApply" class="btn btn-blue btn-xs">1개당 값 채우기</button>
        </div>
      </div>
      <label style="color:var(--text2);font-weight:600">가격(₩)</label>
      <input id="bcInpPrice" type="number" value="${c.price||0}" min="0" step="100" class="inline-input" style="padding:8px;font-size:13px;text-align:right;font-family:var(--mono)">
      <label style="color:var(--text2);font-weight:600">무게(kg)</label>
      <input id="bcInpWeight" type="number" value="${c.weight||0}" min="0" step="0.1" max="30" class="inline-input" style="padding:8px;font-size:13px;text-align:right;font-family:var(--mono)">
      <label style="color:var(--text2);font-weight:600">수량</label>
      <input id="bcInpQty" type="number" value="${c.qty||1}" min="1" step="1" class="inline-input" style="padding:8px;font-size:13px;text-align:right;font-family:var(--mono)">
      <label style="color:var(--text2);font-weight:600">증정품</label>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input id="bcInpFree" type="checkbox" ${c.isFree?'checked':''}> <span style="font-size:12px;color:var(--text2)">가격 합산에서 제외 (증정/사은품)</span></label>
      <label style="color:var(--text2);font-weight:600">메모</label>
      <input id="bcInpMemo" type="text" value="${(c.memo||'').replace(/"/g,'&quot;')}" placeholder="선택" class="inline-input" style="padding:8px;font-size:13px;text-align:left">
    </div>
  `;
  document.getElementById('modalPreview').style.display = 'none';

  document.getElementById('bcBtnBundleApply').onclick = () => {
    const bp = +document.getElementById('bcInpBundlePrice').value || 0;
    const bw = +document.getElementById('bcInpBundleWeight').value || 0;
    const n  = +document.getElementById('bcInpBundleCount').value || 0;
    if (n <= 0) { toast('묶음 수를 입력하세요 (예: 6)', 'err'); return; }
    if (bp > 0) document.getElementById('bcInpPrice').value = Math.round(bp / n);
    if (bw > 0) document.getElementById('bcInpWeight').value = +(bw / n).toFixed(3);
    document.getElementById('bcInpQty').value = 1;
    toast(`✅ 1개당 값 반영 (÷${n}) — 수량은 1로 설정됨`, 'ok');
  };

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#1a73e8,#4f9eff)';
  okBtn.textContent = isNew ? '✅ 추가' : '✅ 저장';
  modal.classList.add('show');

  okBtn.onclick = async () => {
    const newComp = {
      name:   document.getElementById('bcInpName').value.trim(),
      site:   document.getElementById('bcInpSite').value,
      url:    document.getElementById('bcInpUrl').value.trim(),
      price:  +document.getElementById('bcInpPrice').value || 0,
      weight: +document.getElementById('bcInpWeight').value || 0,
      qty:    +document.getElementById('bcInpQty').value || 1,
      isFree: document.getElementById('bcInpFree').checked,
      memo:   document.getElementById('bcInpMemo').value.trim(),
    };
    if (!newComp.name) { toast('구성품명을 입력하세요', 'err'); return; }
    const updated = comps.slice();
    if (isNew) updated.push(newComp);
    else updated[idx] = newComp;
    const ok = await saveBundleToSheet(qsmCode, updated);
    if (ok) {
      modal.classList.remove('show');
      toast(`✅ 구성품 ${isNew?'추가':'수정'} 완료`, 'ok');
      _expandedBundles.add(qsmCode);  // 펼친 상태 유지
      renderTable(); updateSummary();
    }
  };
  document.getElementById('modalCancel').onclick = () => modal.classList.remove('show');
}

/* ══════════════════════════════════════════════════════
   ★ Undo/Redo 시스템 (v1.8.9)
   - 인라인 편집 시 이전 값을 스택에 저장
   - Ctrl+Z / Cmd+Z 단축키, [↶ 되돌리기] 버튼 지원
   - 최대 50개 기록 유지 (오래된 것부터 제거)
══════════════════════════════════════════════════════ */
const UNDO_MAX = 50;
let _undoStack = [];  // [{code, field, oldValue, newValue, ts, label}]
let _redoStack = [];  // 되돌린 항목 (다시하기 가능)

function pushUndo(code, field, oldValue, newValue, label) {
  // ★ 같은 셀의 연속 편집은 마지막 항목만 갱신 (디바운스 1초)
  const last = _undoStack[_undoStack.length - 1];
  if (last && last.code === code && last.field === field && (Date.now() - last.ts) < 1000) {
    last.newValue = newValue;
    last.ts = Date.now();
  } else {
    _undoStack.push({ code, field, oldValue, newValue, ts: Date.now(), label });
    if (_undoStack.length > UNDO_MAX) _undoStack.shift();
  }
  _redoStack.length = 0;  // 새 변경 시 redo 히스토리 초기화
  updateUndoButton();
}

function applyUndo(entry) {
  const it = allProducts.find(x => x.code === entry.code);
  if (!it) return false;
  it[entry.field] = entry.oldValue;
  if (['sourcePrice','shipFee','marginRate','curPrice','weight','customerShipJpy','qFeeRate'].includes(entry.field)) {
    const r = getRates();
    it.basePrice = calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
  }
  return true;
}

function applyRedo(entry) {
  const it = allProducts.find(x => x.code === entry.code);
  if (!it) return false;
  it[entry.field] = entry.newValue;
  if (['sourcePrice','shipFee','marginRate','curPrice','weight','customerShipJpy','qFeeRate'].includes(entry.field)) {
    const r = getRates();
    it.basePrice = calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
  }
  return true;
}

function doUndo() {
  if (_undoStack.length === 0) {
    toast('되돌릴 변경사항이 없습니다', 'info');
    return;
  }
  const entry = _undoStack.pop();
  if (applyUndo(entry)) {
    _redoStack.push(entry);
    renderTable();
    updateSummary();
    updateUndoButton();
    const it = allProducts.find(x => x.code === entry.code);
    const shortName = it ? (it.brand ? it.brand + ' ' : '') + (it.name || '').slice(0, 20) : entry.code;
    const oldDisp = typeof entry.oldValue === 'number' ? entry.oldValue.toLocaleString() : entry.oldValue;
    toast(`↶ ${shortName}: ${entry.label} → ${oldDisp}`, 'ok');
  }
}

function doRedo() {
  if (_redoStack.length === 0) {
    toast('다시 적용할 항목이 없습니다', 'info');
    return;
  }
  const entry = _redoStack.pop();
  if (applyRedo(entry)) {
    _undoStack.push(entry);
    renderTable();
    updateSummary();
    updateUndoButton();
    const it = allProducts.find(x => x.code === entry.code);
    const shortName = it ? (it.brand ? it.brand + ' ' : '') + (it.name || '').slice(0, 20) : entry.code;
    const newDisp = typeof entry.newValue === 'number' ? entry.newValue.toLocaleString() : entry.newValue;
    toast(`↷ ${shortName}: ${entry.label} → ${newDisp}`, 'ok');
  }
}

function updateUndoButton() {
  const btnU = document.getElementById('btnUndo');
  const btnR = document.getElementById('btnRedo');
  if (btnU) {
    btnU.disabled = _undoStack.length === 0;
    btnU.title = _undoStack.length === 0
      ? '되돌릴 항목 없음'
      : `↶ 되돌리기 (${_undoStack.length}개) — Ctrl+Z`;
    const countEl = btnU.querySelector('.undo-count');
    if (countEl) countEl.textContent = _undoStack.length || '';
  }
  if (btnR) {
    btnR.disabled = _redoStack.length === 0;
    btnR.title = _redoStack.length === 0
      ? '다시 적용할 항목 없음'
      : `↷ 다시하기 (${_redoStack.length}개) — Ctrl+Shift+Z`;
  }
}

/* ══════════════════════════════════════════════════════
   Google Sheets 연동
══════════════════════════════════════════════════════ */
// 🔄 상세수정 — [통합버전] 외부 확장 메시지 폐기. 같은 확장 내부에서 직접 수정모드로 진입.
//   ① q10PendingUpdate를 chrome.storage에 스테이징 → ② 큐토 팝업(부모창)의 applyPendingUpdateRequest 직접 호출.
//   iframe(분석뷰어 탭)로 열린 경우: 부모의 등록탭 수정모드로 즉시 진입. 전체화면 독립탭: 요청만 저장(팝업 열 때 자동 소비).
async function requestDetailUpdate(code) {
  const it = allProducts.find(p => p.code === code);
  if (!it) return;
  if (!/^\d{9,10}$/.test(String(it.code || ''))) {
    toast('큐텐 상품번호(ItemCode)가 없는 상품은 상세수정할 수 없습니다', 'err'); return;
  }
  const payload = {
    itemCode:   it.code,
    sellerCode: it.sellerCode || it.seller || '',
    name:       it.name || it.sellerCode || '',
    ts: Date.now(),
  };
  // ① 요청 스테이징 (부모 핸들러가 소비) — 외부 확장 ID 불필요
  try {
    await new Promise((resolve, reject) => {
      chrome.storage.local.set({ q10PendingUpdate: payload }, () => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message)); else resolve();
      });
    });
  } catch (e) {
    toast('❌ 수정요청 저장 실패: ' + e.message, 'err'); return;
  }
  // ② 큐토 팝업 iframe 안에서 열린 경우 → 부모의 내부 수정모드 핸들러 직결 (동일 확장·동일 오리진)
  try {
    const parentWin = (window.parent && window.parent !== window) ? window.parent : null;
    if (parentWin && typeof parentWin.applyPendingUpdateRequest === 'function') {
      await parentWin.applyPendingUpdateRequest();   // 등록탭 수정모드 진입 + 요청 소비
      toast(`🔄 상세수정 진입: ${it.code}\n등록 탭에서 새 상세페이지를 작성 후 등록하면 이 상품에 덮어쓰기됩니다`, 'ok');
      return;
    }
  } catch (e) {
    console.warn('[Q10-Lens] 부모 직결 실패 → storage 스테이징으로 대체:', e.message);
  }
  // ③ 전체화면 독립 탭 등 부모가 없는 경우 → 요청만 저장, 큐토 팝업/사이드패널 열 때 자동 진입
  toast(`🔄 상세수정 요청 저장됨: ${it.code}\n큐토 팝업(또는 사이드패널)을 열면 수정모드로 자동 진입합니다`, 'ok');
}

async function loadWebhookUrl() {
  // ★ v4.6 통합: 큐토 전역 설정의 sheetsWebhookUrl(Qooto 통합 시스템 URL)을 1순위로 공유 → 데이터 사일로 해소.
  //   (통합 확장은 같은 chrome.storage.local을 쓰므로 큐토 설정이 곧 큐렌즈 설정)
  const local = await storageGet(['sheetsWebhookUrl', 'lensSheetsWebhookUrl']);
  const unified = local.sheetsWebhookUrl || local.lensSheetsWebhookUrl;
  if (unified) {
    _webhookUrl = unified;
    // 레거시 키 동기화(다른 구형 경로 일관성)
    if (local.lensSheetsWebhookUrl !== unified) { try { await storageSet({ lensSheetsWebhookUrl: unified }); } catch (e) {} }
    return _webhookUrl;
  }

  // Q10 Auto에 webhook URL 요청 (externally_connectable)
  const ext = await storageGet(['lensQ10AutoExtId']);
  if (ext.lensQ10AutoExtId) {
    try {
      const res = await new Promise(r =>
        chrome.runtime.sendMessage(ext.lensQ10AutoExtId, { type: 'Q10_GET_WEBHOOK_URL' }, res => {
          if (chrome.runtime.lastError) r(null);
          else r(res);
        })
      );
      if (res?.ok && res.sheetsWebhookUrl) {
        _webhookUrl = res.sheetsWebhookUrl;
        await storageSet({ lensSheetsWebhookUrl: _webhookUrl, lensSheetsId: res.sheetsId });
        return _webhookUrl;
      }
    } catch (e) {
      console.warn('[QLens] Q10 Auto webhook 가져오기 실패:', e.message);
    }
  }
  return null;
}

async function updateSheetStatus() {
  const lbl = document.getElementById('sheetLabel');
  const sub = document.getElementById('sheetSub');
  const link = document.getElementById('sheetLink');
  const btnConn = document.getElementById('btnSheetConnect');
  const ssBar  = document.getElementById('sheetStatus');

  const url = await loadWebhookUrl();
  if (url) {
    lbl.textContent  = '✅ Google Sheets 연결됨';
    sub.textContent  = 'Q10 Auto 시트의 [📦 상품관리] 탭에 자동 동기화';
    btnConn.style.display = 'none';
    ssBar.style.background = 'linear-gradient(90deg, var(--sheet-lt) 0%, var(--bg2) 100%)';
    const d = await storageGet(['lensSheetsId']);
    if (d.lensSheetsId) {
      link.href = `https://docs.google.com/spreadsheets/d/${d.lensSheetsId}/edit`;
      link.style.display = 'inline';
    }
    document.getElementById('btnSheetLoad').disabled = false;
    document.getElementById('btnSheetSave').disabled = false;
    // ★ v5.13.0: 페이지를 열 때마다(첫 동기화를 기다리지 않고) 연결된 시트명을 헤더에 표시.
    //   "🩺 시트 확인" 버튼을 없앤 대신 항상 최신 상태로 보이게 한다.
    diagnoseSheets().catch(() => {});
  } else {
    lbl.textContent = '⚠️ Google Sheets 미연결';
    sub.textContent = 'Q10 Auto의 webhook을 자동으로 가져오거나, Apps Script 설정이 필요합니다';
    btnConn.style.display = 'inline-flex';
    document.getElementById('btnSheetLoad').disabled = true;
    document.getElementById('btnSheetSave').disabled = true;
    _setHeaderSheetTag(null);
  }
}

// timeoutMs: 기본 30초. 무거운 액션(대량 재계산 등)은 호출부에서 늘린다.
//   GAS 웹앱 실행 한도는 6분이라 여기서 올려도 서버가 먼저 죽지 않는다.
//   다만 오래 걸린다는 건 대개 시트 접근이 N+1이라는 뜻 — 타임아웃부터 늘리지 말 것.
/* ⛽ 시트에서 배대지 설정 갱신 (유류할증 단가 B1 + 원가환율 F1)
   매월 1일 시트 B1을 고친 뒤 `🔄 유류할증 갱신`을 누르면 캐시를 새로 받는다.
   단가의 SSOT는 시트 하나 — 확장은 들고 있지 않고 읽어서 캐시만 한다. */
async function refreshShipConfig(silent = false) {
  const r = await QC.refresh((action) => postToWebhook(action));
  if (!r.ok) {
    log(`배대지 설정 갱신 실패: ${r.error}`, 'err');
    if (!silent) toast(`❌ 배대지 설정을 불러오지 못했습니다 — ${r.error}`);
    return r;
  }

  const c = r.config;
  // ★ **어느 시트에 붙어 있는지 먼저 찍는다.** 값보다 이게 먼저다 —
  //   GAS가 엉뚱한 시트를 보고 있으면 아래 숫자가 다 맞아도 아무 의미가 없다.
  log(`연결된 시트: ${QC.sheetLabel()}`, 'ok');
  log(`시트 정본 갱신: 유류할증 ${c.fscAirKrwPerKg}원/kg · 매출환율 ${c.exchangeRate} · 원가환율 ${c.costRate} · 수수료 ${c.feeRatePct}%`, 'ok');
  if (!silent) toast(`✅ ${c.sheetName || '시트'} · 유류할증 ${c.fscAirKrwPerKg.toLocaleString()}원/kg · 환율 ${c.exchangeRate} · 수수료 ${c.feeRatePct}%`);

  // ★ 시트가 정본이다 — 값이 코드 폴백과 달라도 "틀렸다"고 하지 않는다.
  //   경고의 쓸모는 **오타 잡기**(10.5 → 105 같은 자릿수 실수)다. QC.mismatchText가 갈라 준다.
  const misEx = QC.exchangeRateMismatch();
  if (misEx) {
    const t = QC.mismatchText('매출환율', 'Config!B2', misEx);
    log(t, t.startsWith('⚠️') ? 'err' : '');
    if (!silent) toast(t.startsWith('⚠️') ? `⚠️ 매출환율 오타 의심: 시트 ${misEx.sheet}` : `매출환율: 시트 정본 ${misEx.sheet} 적용`);
  }
  const misCost = QC.costRateMismatch();
  if (misCost) {
    const t = QC.mismatchText('원가환율', 'ShipRates!F1', misCost);
    log(t, t.startsWith('⚠️') ? 'err' : '');
    if (!silent) toast(t.startsWith('⚠️') ? `⚠️ 원가환율 오타 의심: 시트 ${misCost.sheet}` : `원가환율: 시트 정본 ${misCost.sheet} 적용`);
  }

  renderCanonRateFields();          // 입력칸에 시트 정본 반영
  if (allProducts.length) renderTable();   // 마진 재계산
  return r;
}

async function postToWebhook(action, payload = {}, timeoutMs = 30000) {
  if (!_webhookUrl) throw new Error('Google Sheets webhook 미설정');

  // service_worker 경유로 fetch (CORS/302 리다이렉트 안전 처리)
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(
      () => reject(new Error(`webhook 응답 타임아웃 (${Math.round(timeoutMs / 1000)}초)`)), timeoutMs);
    chrome.runtime.sendMessage(
      { type: 'LENS_WEBHOOK_PROXY', url: _webhookUrl, body: { action, ...payload } },
      (res) => {
        clearTimeout(timeoutId);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!res) {
          reject(new Error('응답 없음 — 확장을 새로고침 후 재시도'));
          return;
        }
        if (res._fetchError) {
          reject(new Error(res._fetchError));
          return;
        }
        resolve(res);
      }
    );
  });
}

/* ════════════════════════════════════════════════════════════
   #4 사람이 읽을 수 있는 에러 + 해결법
   ════════════════════════════════════════════════════════════ */
function friendlyError(msg = '') {
  const m = String(msg || '');
  if (/-10000|Seller Authorization|인증키|cert/i.test(m))
    return { why: 'QSM 판매자 인증키(Cert Key)가 잘못되었습니다.', how: '설정(⚙️)에서 QSM API 인증키를 다시 확인해 등록하세요.' };
  if (/-90004|-90005|expired/i.test(m))
    return { why: 'QSM 인증키가 만료되었습니다.', how: 'QSM 판매자센터에서 새 인증키를 발급받아 설정에 등록하세요.' };
  if (/-90001|API does not exist/i.test(m))
    return { why: '요청한 QSM API가 존재하지 않습니다.', how: '확장프로그램을 최신 버전으로 업데이트하세요.' };
  if (/-90002|-90003|not authorized/i.test(m))
    return { why: '이 API에 대한 권한이 없습니다.', how: 'QSM 판매자센터에서 API 사용 권한을 확인하세요.' };
  if (/webhook|시트 연결|lensSheetsWebhookUrl/i.test(m))
    return { why: 'Google Sheets가 연결되지 않았습니다.', how: '상단 [🔗 시트 연결]에 Apps Script 배포 URL(/exec)을 등록하세요.' };
  if (/Failed to fetch|NetworkError|network|timeout|시간 초과/i.test(m))
    return { why: 'Apps Script 서버에 연결하지 못했습니다.', how: '① 인터넷 연결 확인 ② Apps Script 배포가 "액세스: 모든 사용자"인지 확인 ③ /exec URL이 맞는지 확인하세요.' };
  if (/데이터 없음|데이터가 없|시트를 찾을 수 없|0개|empty/i.test(m))
    return { why: '시트에서 데이터를 찾지 못했습니다.', how: 'Apps Script를 [배포 관리 → 새 버전]으로 재배포했는지, 시트 탭 이름이 맞는지 확인하세요. (코드 저장만으로는 반영되지 않습니다)' };
  if (/SHEET_ID|openById/i.test(m))
    return { why: 'Apps Script가 가리키는 스프레드시트 ID가 잘못되었습니다.', how: 'Apps Script의 SHEET_ID 값을 현재 시트 URL의 ID로 맞추고 재배포하세요.' };
  return { why: m || '알 수 없는 오류가 발생했습니다.', how: '잠시 후 다시 시도하거나, F12 콘솔의 [QLens] 로그를 확인하세요.' };
}
function showError(title, rawMsg) {
  const f = friendlyError(rawMsg);
  log(`${title} — ${rawMsg || f.why}`, 'err');
  alert(`❌ ${title}\n\n● 원인: ${f.why}\n\n● 해결방법: ${f.how}`);
}

/* ════════════════════════════════════════════════════════════
   #1 브랜드명 조회 — GetItemDetailInfo의 BrandNo를
      CommonInfoLookup.SearchBrand 결과(M_B_NO→M_B_NM)와 매칭
   ════════════════════════════════════════════════════════════ */
function _brandKeyword(name) {
  if (!name) return '';
  let s = String(name).replace(/^\s*[\[【][^\]】]*[\]】]\s*/, '').trim();  // 앞 [태그] 제거
  const tok = (s.split(/[\s,\/·・]/)[0] || '').trim();
  return tok.length >= 2 ? tok.slice(0, 20) : '';
}
async function resolveBrandNames(silent = true) {
  const need = allProducts.filter(p => p.brandNo && !p.brand);
  if (!need.length) return 0;
  const byNo = {}, byKw = {};
  let filled = 0;
  for (let i = 0; i < need.length; i++) {
    const p = need[i];
    if (byNo[p.brandNo] !== undefined) { if (byNo[p.brandNo]) { p.brand = byNo[p.brandNo]; filled++; } continue; }
    const kw = _brandKeyword(p.seller || p.sellerCode || p.name);
    if (!kw) { byNo[p.brandNo] = ''; continue; }
    if (!silent) setOv(`브랜드명 조회 ${i + 1}/${need.length}`, 60 + (i / Math.max(need.length, 1)) * 15);
    let results = byKw[kw];
    if (!results) {
      try {
        const res = await qsmCall('CommonInfoLookup.SearchBrand', { keyword: kw });
        results = (res && res.ok && res.result) ? (Array.isArray(res.result) ? res.result : [res.result]) : [];
      } catch { results = []; }
      byKw[kw] = results;
      await new Promise(r => setTimeout(r, 50));
    }
    const hit = results.find(b => String(b.M_B_NO || '').trim() === p.brandNo);
    const nm = hit ? (hit.M_B_NM || hit.M_B_NM_EN || '') : '';
    byNo[p.brandNo] = nm;
    if (nm) { p.brand = nm; filled++; }
  }
  return filled;
}

/* ════════════════════════════════════════════════════════════
   #3 원클릭 전체 자동 동기화
      상품 불러오기 → 소싱 병합 → 브랜드 조회 → 배송비 → 요율체크 → 저장
   ════════════════════════════════════════════════════════════ */
// ★ v5.13.0: 예전엔 "🩺 시트 확인" 버튼을 눌러야만 볼 수 있었다. 이제 헤더의 QLens 로고 옆
//   #hdrSheetTag에 상시 표시한다 — 처음 동기화하거나(autoSyncAll의 diagnoseSheets 호출) 페이지
//   로드 시 시트가 연결돼 있으면(updateSheetStatus) 자동으로 채워진다. 별도 버튼 불필요.
function _setHeaderSheetTag(d) {
  const el = document.getElementById('hdrSheetTag');
  if (!el) return;
  if (d && d.ok) {
    const verOk = !!d.gasVersion;
    el.textContent = `📊 ${d.spreadsheetName}${verOk ? '' : ' · GAS 미상(재배포 필요)'}`;
    el.title = `GAS ${d.gasVersion || '미상(옛 배포)'} — 클릭: 전체 동기화 시 이 시트에 저장됩니다`;
    el.style.color = verOk ? '' : 'var(--red)';
    el.style.borderColor = verOk ? '' : 'var(--red)';
    el.style.display = 'inline-block';
  } else {
    el.style.display = 'none';
  }
}

// 웹훅이 실제로 보는 시트 상태 진단 → 콘솔/로그로 노출 (#2 원인 추적)
async function diagnoseSheets(loud = false) {
  try {
    const d = await postToWebhook('LENS_DIAG');
    if (d && d.ok) {
      const s = d.sheets || {};
      // ★ 배포 버전(gasVersion)을 함께 찍는다. 옛 배포는 이 필드가 없어 "미상"으로 뜬다 →
      //   그 자체가 "재배포 안 됨"의 신호다. (프로젝트 2개 사고를 한눈에 잡는다)
      const ver = d.gasVersion || '미상(옛 배포)';
      log(`🩺 연결된 시트 "${d.spreadsheetName}" [GAS ${ver}] — Items:${s['📦 상품관리']} / Config:${s['⚙️ 설정']} / Bundles:${s['🎁 기획세트']} / ShipRates:${s['🚚 배송비요율']}`, 'ok');
      if (loud) toast(`🩺 ${d.spreadsheetName} · GAS ${ver} · Items ${s['📦 상품관리']}행`, d.gasVersion ? 'ok' : 'err');
      _setHeaderSheetTag(d);
      return d;
    }
    // LENS_DIAG 자체가 실패 = 구버전 배포 가능성
    log('🩺 진단 실패 — Apps Script가 구버전일 수 있습니다(새 버전 재배포 필요)', 'warn');
    if (loud) toast('🩺 진단 실패 — Apps Script 재배포가 필요할 수 있습니다', 'err');
    return null;
  } catch (e) {
    if (loud) toast('🩺 진단 실패 — 웹훅 응답 없음', 'err');
    return null;
  }
}

async function autoSyncAll() {
  if (!_webhookUrl) { showError('시트가 연결되지 않았습니다', 'webhook'); return; }
  const btn = document.getElementById('btnAutoSync');
  if (btn) btn.disabled = true;
  try {
    showOv('전체 자동 동기화', '① 상품 → ② 브랜드 → ③ 배송비 → ④ 저장', 2);

    // 0) 연결 진단 — 웹훅이 메인 시트(📦 상품관리)를 보는지 확인
    const diag = await diagnoseSheets();
    if (diag && diag.ok && diag.sheets &&
        (diag.sheets['📦 상품관리'] === '시트없음')) {
      hideOv();
      alert('⚠️ 📦 상품관리 시트가 없습니다\n\n' +
        `현재 연결된 시트: "${diag.spreadsheetName}"\n\n` +
        '● 해결방법: 먼저 상단 [🔧 시트 자동 세팅]을 한 번 실행해 시트를 생성하세요.');
      if (btn) btn.disabled = false;
      return;
    }

    // ① QSM 상품 불러오기 (시트의 기존 수동값은 GAS가 보존)
    //   ⭐ 2026-07-30: QSM↔시트 드리프트가 있으면 loadProducts() 내부에서 리포트하고
    //   사용자에게 확인받는다 — [취소]하면 { aborted: true } 반환, 여기서 나머지 단계 전부 중단.
    const lp = await loadProducts();
    if (lp && lp.aborted) {
      hideOv();
      if (btn) btn.disabled = false;
      return;
    }

    // (v1.8.4: 소싱 시트 병합 단계 제거 — 사용자는 Items 시트에 직접 입력)

    // ③ 브랜드명 조회 (SearchBrand)
    try {
      setOv('브랜드명 조회 중...', 62);
      const n = await resolveBrandNames(false);
      log(`브랜드명 ${n}개 채움`, n ? 'ok' : 'warn');
    } catch (e) { log('브랜드 조회 건너뜀: ' + e.message, 'warn'); }

    // ④ 고객 배송비 동기화
    try { setOv('배송비 동기화 중...', 80); await syncCustomerShipFees(true); }
    catch (e) { log('배송비 동기화 건너뜀: ' + e.message, 'warn'); }

    // ⑤ 시트에 저장
    setOv('시트에 저장 중...', 92);
    await saveToSheet();

    // ⑥ 요율 CSV 점검 (손익의 배송비/포장비 계산에 필요)
    await checkAgencyRateCsv();

    applyFilter(); updateSummary();
    hideOv();
    toast('✅ 전체 자동 동기화 완료', 'ok');
  } catch (e) {
    hideOv();
    showError('자동 동기화 중 오류가 발생했습니다', e.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// 배대지 요율표(📋 대행요율)가 비어 있으면 업로드 안내 팝업
async function checkAgencyRateCsv() {
  try {
    const res = await postToWebhook('LENS_AGENCY_RATE_LOAD');
    const rates = (res && res.ok && Array.isArray(res.rates)) ? res.rates : [];
    if (!rates.length) {
      alert('⚠️ 배대지 요율표가 비어 있습니다\n\n' +
        '● 영향: 주문별 손익의 "배송비·포장비"가 0원으로 계산됩니다.\n\n' +
        '● 해결방법: 상단 [📋 요율 CSV] 버튼을 눌러 배대지 요율표(무게 구간별 ₩)를 업로드하세요.');
      return false;
    }
    return true;
  } catch (e) { return true; }   // 점검 실패는 막지 않음
}

async function loadFromSheet() {
  if (!_webhookUrl) { toast('시트 webhook 설정 필요', 'err'); return; }
  showOv('시트에서 불러오는 중...', '📦 상품관리 시트 조회', 30);
  try {
    const res = await postToWebhook('LENS_LOAD');
    if (!res.ok) throw new Error(res.error || '시트 조회 실패');
    const sheetItems = res.items || [];
    const r = getRates();   // ★ 병합 후 basePrice(추천판매가) 강제 재계산에 필요
    if (allProducts.length === 0) {
      allProducts = sheetItems.map(s => ({
        code: s.code,
        seller: s.seller || s.sellerCode || '',
        sellerCode: s.seller || s.sellerCode || '',
        status: STATUS_CODE[s.status] || s.status || 'S2',
        name: s.name, brand: s.brand || '',
        sourcingSite: s.sourcingSite || detectSourcingSite({ sourceUrl: s.sourceUrl }),
        sourceUrl: s.sourceUrl, sourcePrice: s.sourcePrice,
        sourceCode: s.sourceUrl ? generateSourceCode(s.brand || '', s.sourceUrl) : '',
        weight: s.weight || QM.DEFAULTS.weightKg,
        carrier: s.carrier, marginRate: s.marginRate,
        qFeeRate: (+s.qFeeRate > 0) ? +s.qFeeRate : '',   // ★ AC열 상품별 수수료율
        basePrice: s.basePrice || s.basePriceJpy || 0,
        curPrice: s.curPrice, customerShipJpy: s.customerShipJpy || 0,
        // ⭐ 2026-07-30: "큐토가 마지막으로 알던 QSM 가격" 스냅샷 — curPrice는 이후 세션 중
        //   사용자가 편집/모드전환으로 계속 바뀌는 '작업용 값'이라 드리프트 대조 기준으로 못 씀.
        //   이 값은 시트 최초 로드 시 1회만 찍고 이후 절대 안 바꿈(QSM 직접수정 감지용, §아래 _detectQsmPriceDrift).
        _qsmSyncedPrice: +s.curPrice || 0,
        memo: s.memo,
        // 시트 I열은 배대지비용(₩) — GAS가 항상 원화로 넘긴다(_lensLoadItems: shipFee = I열₩).
        shipFee: shipKrwToJpy(s.shipFee),
        // ★ v1.9.4: AE/AF·AG/AH — 실측배송비 CSV 대조로 확인된 실제 청구액(₩). 있으면 위
        // shipFee(무게×요율표 추정치)보다 우선한다. 원 단위 그대로 보관(변환은 사용처에서).
        realShipFee: +s.realShipFee || 0, realShipFeeDate: s.realShipFeeDate || '',
        realPackFee: +s.realPackFee || 0, realPackFeeDate: s.realPackFeeDate || '',
      }));
    } else {
      const map = {};
      sheetItems.forEach(s => { map[s.code] = s; });
      allProducts.forEach(p => {
        const s = map[p.code];
        if (!s) return;
        if (s.name && (p.name?.startsWith('상품코드') || !p.name)) p.name = s.name;
        // ★ 한국어 상품명(sellerCode) 명시적 매핑 — 시트 C열 우선
        if (s.sellerCode || s.seller) p.sellerCode = s.sellerCode || s.seller;
        p.brand    = s.brand    || p.brand    || '';
        p.sourceUrl   = s.sourceUrl   || p.sourceUrl   || '';   // 시트값 1순위(Override)
        p.sourcePrice = s.sourcePrice || p.sourcePrice || 0;    // 시트값 1순위(Override)
        // ★ 표준 소싱코드 재생성 — 한국어 상품명(sellerCode) 불변, URL/브랜드 기준 별도 필드
        p.sourceCode = p.sourceUrl ? generateSourceCode(p.brand, p.sourceUrl) : (p.sourceCode || '');
        // 시트 I열은 배대지비용(₩) 확정 — 판별하지 않고 정본환율로 환산한다.
        if (+s.shipFee > 0) p.shipFee = shipKrwToJpy(s.shipFee);
        p.weight      = s.weight      || p.weight      || QM.DEFAULTS.weightKg;
        p.carrier     = s.carrier     || p.carrier     || '';
        p.marginRate  = s.marginRate  || p.marginRate  || 0;
        // ★ 상품별 수수료율: 시트값 우선, 없으면 기존 화면값 유지
        if (+s.qFeeRate > 0) p.qFeeRate = +s.qFeeRate;
        p.customerShipJpy = s.customerShipJpy || p.customerShipJpy || 0;
        p.memo        = s.memo        || p.memo        || '';
        p.sourcingSite = s.sourcingSite || detectSourcingSite(p);
        if ((s.basePrice || s.basePriceJpy) && !p.basePrice) p.basePrice = s.basePrice || s.basePriceJpy;
        // ★ [Bug③ 해결] 소싱가가 갱신된 행은 stale basePrice(추천판매가)를 강제 재계산 —
        //   렌더의 `base = it.basePrice || calc(...)`가 옛 값을 재사용하던 문제 격파. (sourcePrice>0일 때만 덮어써 수동값 보존)
        if (p.sourcePrice > 0) {
          p.basePrice = calcBasePrice(p.sourcePrice, p.shipFee, p.marginRate, rateFor(p, r), p.customerShipJpy, 0, p.carrier);
          console.log(`[Q10-Merge] ItemCode: ${p.code} / 시트소싱가: ${p.sourcePrice} -> 마진 재계산 완료`);
        }
      });
    }
    applyFilter(); updateSummary();
    toast(`✅ 시트에서 ${sheetItems.length}개 로드`, 'ok');
    log(`시트 로드: ${sheetItems.length}개`, 'ok');
    // ★ v1.9.11: 번들도 함께 로드
    try { await loadBundlesFromSheet(); applyFilter(); } catch(e) {}
  } catch(e) {
    toast('❌ '+e.message, 'err');
    log('시트 로드 실패: '+e.message, 'err');
  } finally { hideOv(); }
}

/* ══════════════════════════════════════════════════════
   시트 자동 세팅 — LENS_INIT_SHEETS
   ⚙️ 설정 + 📦 상품관리 시트를 수식/서식 포함 자동 생성
══════════════════════════════════════════════════════ */
async function initSheets() {
  if (!_webhookUrl) {
    toast('먼저 Apps Script를 설정하고 webhook URL을 연결해주세요', 'err');
    document.getElementById('appsScriptModal').classList.add('show');
    return;
  }
  showOv('시트 자동 세팅 중...', '⚙️ 설정 + 📦 상품관리 생성', 30);
  try {
    const res = await postToWebhook('LENS_INIT_SHEETS');
    console.log('[QLens] LENS_INIT_SHEETS 응답:', res);

    if (!res.ok) {
      // Apps Script가 lensInitSheets 함수가 없거나 구버전인 경우
      if (res.error?.includes('lensInitSheets is not defined') ||
          res.error?.includes('Unknown action')) {
        throw new Error('Apps Script 구버전입니다. 가이드의 최신 코드를 복사해서 붙여넣고 [새 배포] 해주세요');
      }
      throw new Error(res.error || res.msg || '시트 세팅 실패');
    }

    hideOv();
    // sheets 배열이 있으면 표시, 없어도 에러 안 남
    const sheetsList = Array.isArray(res.sheets) ? res.sheets.join(', ')
                     : '⚙️ 설정, 📦 상품관리';
    toast(`✅ ${sheetsList} 세팅 완료`, 'ok');
    log(`시트 세팅 완료: ${sheetsList}`, 'ok');

    // 시트 링크 표시
    const d = await storageGet(['lensSheetsId']);
    if (d.lensSheetsId) {
      window.open(`https://docs.google.com/spreadsheets/d/${d.lensSheetsId}/edit`, '_blank');
    }
  } catch (e) {
    hideOv();
    toast('❌ ' + e.message, 'err');
    log('시트 세팅 실패: ' + e.message, 'err');
    console.error(e);
  }
}

// 📊 연결된 Google 스프레드시트를 새 탭으로 열기
async function openSpreadsheet() {
  // 1) 저장된 시트 ID가 있으면 바로 열기
  const d = await storageGet(['lensSheetsId']);
  if (d.lensSheetsId) {
    window.open(`https://docs.google.com/spreadsheets/d/${d.lensSheetsId}/edit`, '_blank');
    return;
  }
  // 2) 없으면 webhook(LENS_DIAG)으로 시트 ID 조회 후 저장+열기
  if (_webhookUrl) {
    try {
      const res = await postToWebhook('LENS_DIAG');
      const id = res?.sheetId || res?.sheetsId;
      if (id) {
        await storageSet({ lensSheetsId: id });
        window.open(`https://docs.google.com/spreadsheets/d/${id}/edit`, '_blank');
        return;
      }
    } catch (e) { /* 아래 안내로 */ }
  }
  toast('연결된 스프레드시트를 찾지 못했습니다. 설정에서 webhook 연결 후 [🔧 시트 자동 세팅]을 한 번 실행하세요.', 'err');
}

/* ★ 무게 일괄 갱신 — 옛 기본무게(0.5kg)가 박힌 행만 새 기본값(1kg)으로.
     QM.DEFAULTS.weightKg는 "무게가 없을 때"의 기본값이라, 시트에 0.5가 이미
     기록된 행은 기본값을 바꿔도 영원히 안 바뀐다. 그래서 이 갱신이 따로 필요하다.
     ★ 0.5와 정확히 일치하는 행만 건드린다 — 0.8·1.5·2.5처럼 손으로 넣은 값은 보존.
     ★ 반드시 드라이런으로 대상을 먼저 보여주고, 사용자가 확인해야 실제로 쓴다. */
const LEGACY_DEFAULT_KG = 0.5;

async function migrateLegacyWeight() {
  if (!_webhookUrl) { toast('시트가 연결되지 않았습니다', 'err'); return; }
  const toKg = QM.DEFAULTS.weightKg;

  showOv('무게 대상 확인 중...', '드라이런 (시트 변경 없음)', 30);
  let pre;
  try {
    pre = await postToWebhook('LENS_MIGRATE_WEIGHT',
      { fromKg: LEGACY_DEFAULT_KG, toKg, dryRun: true }, 60000);
    hideOv();
    if (!pre || !pre.ok) throw new Error((pre && pre.error) || '조회 실패');
  } catch (e) {
    hideOv(); toast('❌ 무게 조회 실패: ' + e.message, 'err'); return;
  }

  if (!pre.matched) {
    toast(`갱신할 행이 없습니다 (무게 ${LEGACY_DEFAULT_KG}kg인 행 0건)`, 'ok');
    return;
  }

  const keep = Object.entries(pre.others || {})
    .map(([w, n]) => `${w}kg ${n}행`).join(' · ') || '없음';

  if (!confirm(
    `무게 ${LEGACY_DEFAULT_KG}kg → ${toKg}kg 일괄 갱신\n\n` +
    `▸ 갱신 대상: ${pre.matched}행 (무게가 정확히 ${LEGACY_DEFAULT_KG}kg인 행)\n` +
    `▸ 보존됨: ${keep}\n\n` +
    `⚠️ ${LEGACY_DEFAULT_KG}kg이 "옛 기본값"이 아니라 실제로 입력한 무게라면 원가가 과대계상됩니다.\n` +
    `배대지 청구서의 실제 과금무게와 맞는지 확인하셨나요?\n\n` +
    `계속하면 무게(H열)만 바뀝니다. 배대지비용은 이후 [🧮 배대지 재계산]을 눌러야 반영됩니다.\n\n계속할까요?`
  )) { toast('취소됨 — 시트를 바꾸지 않았습니다', 'ok'); return; }

  showOv('무게 갱신 중...', `${pre.matched}행`, 60);
  try {
    const res = await postToWebhook('LENS_MIGRATE_WEIGHT',
      { fromKg: LEGACY_DEFAULT_KG, toKg, dryRun: false }, 60000);
    hideOv();
    if (!res || !res.ok) throw new Error((res && res.error) || '갱신 실패');
    toast(`✅ 무게 갱신 완료: ${res.updated}행 (${LEGACY_DEFAULT_KG} → ${toKg}kg)`, 'ok');
    log(`무게 일괄 갱신: ${res.updated}행 ${LEGACY_DEFAULT_KG}→${toKg}kg / 보존 ${keep}`, 'ok');
    log('  └ 배대지비용은 아직 옛 무게 기준입니다 — [🧮 배대지 재계산]을 실행하세요.', 'warn');
    await loadFromSheet(); applyFilter();
  } catch (e) {
    hideOv(); toast('❌ 무게 갱신 실패: ' + e.message, 'err');
    log('무게 갱신 실패: ' + e.message, 'err');
  }
}

/* ★ v1.9.31: 배대지 일괄 재계산 — 시트 I열을 무게×ShipRates 요율로 통일
   큐토 등록 시 박힌 복합비용을 무게 기준으로 덮어써 큐렌즈·시트 마진율을 일치시킴 */
//  ★ 배치 분할 호출. 시트 행번호 기준으로 RECALC_BATCH행씩 끊어 순차 호출한다.
//    한 번에 다 돌리면 클라이언트 30초 타임아웃에 걸렸다.
//    (근본 원인은 GAS가 행마다 요율표를 다시 읽던 N+1이었고 그건 GAS에서 고쳤다.
//     배치는 그 위에 얹는 안전장치 — 행이 더 늘어나도 안 터지게.)
//  ★ 멱등: I = f(무게, 배송사) 순수 계산이라 중간에 실패해도 그냥 다시 돌리면 된다.
//    이미 처리된 배치는 같은 값이 다시 쓰일 뿐 손상되지 않는다.
const RECALC_BATCH = 100;

/* 🧾 마진 수식 복구 — Items 시트의 계산 수식(L·M·P~V)을 전 행에 다시 채운다.
   프로덕션 시트에서 440행 중 381행의 마진 수식이 **빈칸**인 채로 발견됐다. 큐토가 신규 행을
   기록할 때 수식이 안 들어간 행들로 보인다. 수식이 없으면 마진율·이익·추천가가 통째로 안 뜬다.

   ★ 배치 호출. GAS의 _insertFormulas15b는 예전에 행마다 setFormula를 9번 불러
     (440행 → 약 4,000회 API 호출) 30초 웹훅 타임아웃에 걸렸다 — 배대지 재계산에서 잡았던
     N+1과 같은 함정. GAS는 컬럼별 setFormulas로 고쳤고, 여기서도 행 범위를 끊어 보낸다.
   ★ 멱등: 같은 수식이 다시 쓰일 뿐이라 몇 번 돌려도 안전하다. */
async function reapplyFormulas() {
  if (!_webhookUrl) { toast('시트가 연결되지 않았습니다 (설정에서 webhook 연결)', 'err'); return; }
  if (!confirm('Items 시트의 마진 계산 수식(수수료·총원가·추천가·이익·마진율)을 전 행에 다시 채웁니다.\n\n수식이 빠져 마진율이 빈칸인 행이 복구됩니다.\n입력값(소싱가·무게·배송사·판매가)은 건드리지 않습니다.\n\n여러 번 실행해도 안전합니다.\n\n계속할까요?')) return;

  showOv('마진 수식 복구 중...', 'Items 시트 수식 재적용', 5);
  const t0 = Date.now();
  const BATCH = 200;
  let row = 2, total = 0, done = false;

  try {
    while (!done) {
      const res = await postToWebhook('LENS_REAPPLY_FORMULAS',
        { startRow: row, endRow: row + BATCH - 1 }, 60000);
      if (!res || !res.ok) throw new Error((res && res.error) || '응답 없음');

      total += res.rows || 0;
      const last = +res.lastRow || 0;
      log(`수식 재적용 ${res.from}~${res.to}행 (${res.elapsedMs}ms)`, 'ok');

      // ★ 대량 쓰기 전 필터가 걸려 있으면 자동 해제됐음을 알린다 (필터 숨김 행 함정 방지).
      if (res.filterCleared) log('  ℹ️ 활성 필터를 해제했습니다 (숨은 행에 수식이 안 박히는 것을 방지).', 'ok');
      // ★ 자체검증: 수식을 썼는데도 M(총원가)이 빈 행 — 안전망. 정상이면 0.
      const vf = res.verify;
      if (vf && vf.emptyM > 0) {
        log(`  ⚠️ 이 배치에서 총원가 빈칸 ${vf.emptyM}행 (소싱가는 있는데 M이 빔) — 예: ${(vf.samples||[]).map(x=>x.row+'행').join(', ')}`, 'err');
      }

      if (!last || res.to >= last) { done = true; }
      else {
        row = res.to + 1;
        setOv(`마진 수식 복구 중... ${res.to}/${last}행`, Math.min(95, Math.round(res.to / last * 90)));
      }
    }
    hideOv();
    toast(`✅ 마진 수식 복구 완료 — ${total}행 (${((Date.now()-t0)/1000).toFixed(1)}초)`, 'ok');
    log(`마진 수식 복구 완료: ${total}행`, 'ok');
    await loadProducts();   // 복구된 값 다시 읽어오기
  } catch (e) {
    hideOv();
    toast('❌ 수식 복구 실패: ' + e.message, 'err');
    log('수식 복구 실패: ' + e.message + ' (다시 실행하면 이어서 처리됩니다)', 'err');
  }
}

async function recalcAllShipFee() {
  if (!_webhookUrl) { toast('시트가 연결되지 않았습니다 (설정에서 webhook 연결)', 'err'); return; }
  if (!confirm('모든 상품의 배대지비용(I열)을 무게 × ShipRates 요율표 기준으로 일괄 재계산합니다.\n\n큐토 등록 시 박힌 복합비용(포장대행·수출신고 등)이 무게 기준으로 덮어써집니다.\n무게·배송사가 없는 행은 건너뜁니다.\n\n중간에 실패해도 다시 실행하면 됩니다(같은 값이 다시 쓰일 뿐 손상 없음).\n\n계속할까요?')) return;

  showOv('배대지 재계산 중...', 'ShipRates 요율 적용', 5);
  const t0 = Date.now();

  // ★ 먼저 ShipRates 표시 수식을 코드와 맞춘다 (선편 유류할증 0 등).
  //   배대지 값 자체는 GAS가 코드로 산출하므로 이게 없어도 계산은 맞다. 다만 시트를
  //   보는 사람과 계산이 어긋나면 "왜 다르지?"로 헤매게 되므로 표시도 같이 맞춘다.
  try {
    const fx = await postToWebhook('LENS_FIX_SHIPRATES', {}, 60000);
    if (fx && fx.ok) {
      log(`ShipRates 표시 수식 동기화: ${fx.rows}행 · 선편 유류할증 잔존 ${fx.seaRowsWithSurcharge}행`,
          fx.seaRowsWithSurcharge ? 'warn' : 'ok');
    }
  } catch (e) {
    log('ShipRates 수식 동기화 건너뜀 (계산에는 영향 없음): ' + e.message, 'warn');
  }

  // 배치 누적 집계
  const acc = { updated: 0, skipped: 0, writeFailed: false,
                reasons: { NO_WEIGHT: 0, NO_CARRIER: 0, NO_RATE: 0 }, samples: [] };
  let startRow = 2, totalRows = null, batchNo = 0;

  try {
    for (;;) {
      const endRow = startRow + RECALC_BATCH - 1;
      const tb = Date.now();
      const res = await postToWebhook('LENS_RECALC_SHIPFEE', { startRow, endRow }, 60000);
      const ms = Date.now() - tb;

      if (!res || !res.ok) throw new Error((res && res.error) || '재계산 실패');

      batchNo++;
      if (totalRows == null) totalRows = res.totalRows || 0;

      acc.updated += res.updated || 0;
      acc.skipped += res.skipped || 0;
      const r = res.reasons || {};
      acc.reasons.NO_WEIGHT  += r.NO_WEIGHT  || 0;
      acc.reasons.NO_CARRIER += r.NO_CARRIER || 0;
      acc.reasons.NO_RATE    += r.NO_RATE    || 0;
      (res.samples || []).forEach(s => { if (acc.samples.length < 50) acc.samples.push(s); });

      /* ★ 배치가 **어떤 정본값으로 계산했고, 시트에 실제로 들어갔는지** 첫 배치에 한 번 찍는다.
         "440행 갱신 완료"라고 보고했는데 시트 I열은 옛날 값 그대로였던 일이 있었다.
         갱신 건수는 계산 성공 행 수일 뿐 시트 반영의 증거가 아니다. */
      if (batchNo === 1) {
        log(`  ├ 사용한 정본: 원가환율 ${res.costRate} · 유류할증 ${res.fscAirKrwPerKg}원/kg (ShipRates!F1·B1)`, 'ok');
      }
      if (res.writeVerified === false) {
        acc.writeFailed = true;
        const fm = res.firstMismatch;
        log(`  ⚠️ 시트 쓰기 검증 실패 — ${res.writeMismatched}행이 되읽기와 불일치` +
            (fm ? ` (예: ${fm.row}행 쓴값 ${fm.wrote} → 되읽음 ${fm.readBack})` : ''), 'err');
      }

      const doneRows = Math.min(res.endRow - 1, totalRows);   // 헤더 제외한 처리 행수
      log(`  배치 ${batchNo}: ${res.startRow}~${res.endRow}행 · ${res.updated}갱신/${res.skipped}skip · ${ms}ms`, 'ok');
      showOv('배대지 재계산 중...',
             `${doneRows}/${totalRows}행 처리 (배치 ${batchNo})`,
             totalRows ? Math.round((doneRows / totalRows) * 100) : 50);

      if (res.done) break;
      startRow = res.endRow + 1;

      if (batchNo > 200) throw new Error('배치 반복이 비정상적으로 많음 — 중단');
    }

    hideOv();
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (acc.writeFailed) {
      // 조용히 "완료"라고 말하지 않는다 — 시트에 안 들어간 걸 성공으로 보고하면
      // 그 틀린 마진으로 가격을 매기게 된다.
      toast('⚠️ 재계산은 됐지만 시트 반영이 확인되지 않았습니다 — 로그를 확인하세요', 'err');
    } else {
      toast(`✅ 배대지 재계산 완료: ${acc.updated}개 갱신 / ${acc.skipped}개 건너뜀`, 'ok');
    }
    log(`배대지 일괄 재계산: 총 ${totalRows}행 · ${acc.updated}개 갱신, ${acc.skipped}개 skip (배치 ${batchNo}회 · ${secs}초)`, 'ok');

    // skip은 건수만 봐선 진단이 안 된다 — 사유별로 나눠 찍는다.
    //   NO_RATE = 무게·배송사가 다 있는데도 요율 매칭 실패 → ★ 이게 0이어야 정상
    //   NO_WEIGHT / NO_CARRIER = 애초에 입력이 비어 있는 행 (정상적인 skip)
    const a = acc.reasons;
    log(`  └ skip 사유: 요율매칭실패(NO_RATE) ${a.NO_RATE} / 무게없음 ${a.NO_WEIGHT} / 배송사없음 ${a.NO_CARRIER}`,
        a.NO_RATE > 0 ? 'warn' : 'ok');
    if (a.NO_RATE > 0) {
      toast(`⚠️ 요율 매칭 실패 ${a.NO_RATE}건 — 로그에서 배송사명을 확인하세요`, 'err');
    }
    acc.samples.filter(s => s.why === 'NO_RATE').forEach(s => {
      log(`  ⚠️ ${s.row}행: 배송사 "${s.carrier}" → 정규화 "${s.norm || '(미지)'}" / ${s.weight}kg — 요율 없음`, 'warn');
    });

    await loadFromSheet(); applyFilter();   // 갱신된 I열 다시 로드 → 마진율 재계산
  } catch (e) {
    hideOv();
    toast('❌ 배대지 재계산 실패: ' + e.message, 'err');
    log(`배대지 재계산 실패 (배치 ${batchNo + 1}, ${startRow}행부터): ${e.message}`, 'err');

    // 앞선 배치는 이미 시트에 반영돼 있다. 숨기면 사용자가 절반만 바뀐 시트를 모른 채 본다.
    if (batchNo > 0) {
      log(`  └ 배치 ${batchNo}회분(${startRow - 1}행까지)은 이미 시트에 반영됨. ` +
          `멱등이라 그냥 다시 실행하면 됩니다 — 처음부터 다시 돌려도 손상 없음.`, 'warn');
      await loadFromSheet(); applyFilter();   // 부분 반영분이라도 화면에 반영
    }
  }
}

/* ★ v1.9.31: 메모 프리셋 — 자주 쓰는 안내 문구 (드롭다운). 시트·큐렌즈에만 표시(QSM 미반영) */
const MEMO_PRESETS = [
  '중복상품 다른상품으로 대체해주세요',
  '단종 — 대체상품 등록 필요',
  '프로모션 종료 — 상품구성 변경 필요',
  '품절 — 재입고 미정',
  '가격 재검토 필요',
  '상세페이지/이미지 수정 필요',
  'QA 보호 브랜드 — 등록 주의',
];

/* 메모 입력 모달 (프리셋 드롭다운 + 직접 입력). resolve(문자열) 또는 resolve(null=취소) */
function showMemoModal(count) {
  return new Promise(resolve => {
    document.getElementById('memoModalBack')?.remove();
    const back = document.createElement('div');
    back.id = 'memoModalBack';
    back.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:2147483600;display:flex;align-items:center;justify-content:center';
    const inputCss = 'width:100%;padding:9px;border-radius:8px;background:var(--bg3,#1c1c2e);color:var(--text,#eeeef5);border:1px solid var(--border,#2e2e45);font-size:13px;box-sizing:border-box;font-family:inherit';
    back.innerHTML = `
      <div style="background:var(--bg2,#14141f);border:1px solid var(--border,#2e2e45);border-radius:12px;padding:20px;width:min(480px,92vw);box-shadow:0 12px 40px rgba(0,0,0,.5)">
        <div style="font-size:15px;font-weight:700;color:var(--text,#eeeef5);margin-bottom:4px">📝 메모 일괄 기재</div>
        <div style="font-size:12px;color:var(--text2,#8888aa);margin-bottom:14px">선택한 <b>${count}개</b> 상품의 메모(X열)에 기재합니다. <b>시트·큐렌즈에만 표시</b>되며 QSM에는 반영되지 않습니다.</div>
        <select id="memoPresetSel" style="${inputCss};margin-bottom:10px">
          ${MEMO_PRESETS.map(m => `<option value="${m.replace(/"/g,'&quot;')}">${m}</option>`).join('')}
          <option value="">✏️ 직접 입력…</option>
        </select>
        <textarea id="memoText" rows="3" style="${inputCss};resize:vertical" placeholder="메모 내용 (비우면 메모가 지워집니다)">${MEMO_PRESETS[0]}</textarea>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
          <button id="memoCancel" style="padding:8px 16px;border-radius:8px;cursor:pointer;background:var(--bg4,#22223a);color:var(--text2,#8888aa);border:1px solid var(--border,#2e2e45)">취소</button>
          <button id="memoOk" style="padding:8px 16px;border-radius:8px;cursor:pointer;background:var(--blue,#3d9eff);color:#fff;border:none;font-weight:700">기재</button>
        </div>
      </div>`;
    document.body.appendChild(back);
    const selEl = back.querySelector('#memoPresetSel');
    const txtEl = back.querySelector('#memoText');
    selEl.addEventListener('change', () => { txtEl.value = selEl.value; if (!selEl.value) txtEl.focus(); });
    const close = v => { back.remove(); resolve(v); };
    back.querySelector('#memoCancel').addEventListener('click', () => close(null));
    back.querySelector('#memoOk').addEventListener('click', () => close(txtEl.value.trim()));
    back.addEventListener('click', e => { if (e.target === back) close(null); });
    setTimeout(() => txtEl.focus(), 30);
  });
}

/* ★ v1.9.31: 선택 상품 메모(X열) 일괄 기재
   QSM 동기화해도 부활하는 삭제 대신, 메모로 '중복상품 대체' 등 안내를 남김.
   메모는 시트 전용 값이라 QSM 동기화로 사라지지 않음. */
async function setMemoForSelected() {
  const sel = allProducts.filter(it => _checked.has(it.code));
  if (!sel.length) return toast('상품을 선택하세요', 'err');
  if (!_webhookUrl) { toast('시트가 연결되지 않았습니다', 'err'); return; }
  const msg = await showMemoModal(sel.length);
  if (msg === null) return;  // 취소
  sel.forEach(it => { it.memo = msg; _dirty.add(it.code); });
  renderTable();
  showOv('메모 저장 중...', `${sel.length}개`, 30);
  try {
    await saveToSheet();   // memo 포함 전체 저장 (내부에서 _dirty.clear)
    hideOv();
    toast(`✅ ${sel.length}개 메모 기재 완료`, 'ok');
    log(`메모 일괄 기재: ${sel.length}개 — "${msg.slice(0, 20)}"`, 'ok');
  } catch (e) {
    hideOv();
    toast('❌ 메모 저장 실패: ' + e.message, 'err');
    log('메모 저장 실패: ' + e.message, 'warn');
  }
}

/* ★ v1.9.31: 상품 → 시트 저장 payload 매핑 (saveToSheet / savePartialToSheet 공용) */
function _itemToSheetPayload(p, r) {
  const srcSite = p.sourcingSite || detectSourcingSite(p);
  return {
    code:        p.code,
    brand:       p.brand        || '',
    sellerCode:  p.sellerCode   || p.seller || '',
    name:        p.name         || '',
    sourcingSite: srcSite,
    sourceUrl:   p.sourceUrl    || '',
    sourcePrice: p.sourcePrice  || 0,
    weight:      p.weight       || QM.DEFAULTS.weightKg,
    // I열: 배대지비용(₩) = shipFee(¥)×환율, 비면 무게 기반 자동
    shipFee:     (() => {
      const jpy = p.shipFee > 0 ? p.shipFee : (p.weight > 0 ? calcShipFromWeight(p.weight, p.carrier) : 0);
      return shipJpyToKrw(jpy);   // 원가환율 (설정의 매출환율 아님)
    })(),
    carrier:     p.carrier      || '',
    marginRate:  p.marginRate   || '',
    qFeeRate:    (+p.qFeeRate > 0) ? +p.qFeeRate : '',
    curPrice:        p.curPrice        || 0,
    customerShipJpy: p.customerShipJpy || 0,
    status: STATUS_KR[p.status] || p.status || '판매중',
    memo:   p.memo || '',
    itemType: (p.itemType === 'bundle' || (_bundlesMap[p.code] && _bundlesMap[p.code].length > 0)) ? 'bundle' : 'single',
    componentCount: (_bundlesMap[p.code] || []).length || +p.componentCount || 0,
  };
}

/* ★ v1.9.31: 수정한 상품만 시트에 부분 저장 (전체 clear·재작성 회피 → 등록상품 많아도 빠름)
   신규 행(시트 미존재)이 섞이면 GAS가 needFull 반환 → 전체 저장으로 자동 폴백 */
async function savePartialToSheet(dirtyItems) {
  if (!_webhookUrl) { toast('시트 webhook 설정 필요', 'err'); return; }
  if (!dirtyItems.length) { _dirty.clear(); updateSummary(); return { ok: true, updated: 0 }; }
  const r = getRates();
  const items = dirtyItems.map(p => _itemToSheetPayload(p, r));
  // ⭐ 2026-07-27: 기본 30초 타임아웃이 너무 짧아 정상 처리 중인데도 "실패"로 잘못 표시되는
  // 사고가 있었음(사장님 보고 — 메가포 가격 저장 시 "webhook 응답 타임아웃"). GAS 웹앱은
  // 최대 6분까지 실행되고, 클라이언트가 타임아웃으로 포기해도 서버 쪽 저장은 대개 계속 진행돼
  // 실제로는 성공하는 경우가 많다 — 다른 무거운 액션들(LENS_FIX_SHIPRATES 등)처럼 60초로 상향.
  const res = await postToWebhook('LENS_SAVE_PARTIAL', { items }, 60000);
  if (res && res.needFull) {
    log(`부분저장: 신규 ${res.missing}건 포함 → 전체 저장으로 전환`, 'warn');
    return await saveToSheet();
  }
  if (!res || !res.ok) throw new Error((res && res.error) || '부분 저장 실패');
  _dirty.clear(); updateSummary();
  log(`부분 저장 완료: ${res.updated}개 (수정분만)`, 'ok');
  return res;
}

async function saveToSheet() {
  if (!_webhookUrl) { toast('시트 webhook 설정 필요', 'err'); return; }
  if (!allProducts.length) { toast('저장할 상품이 없습니다', 'err'); return; }
  showOv('시트에 저장 중...', `${allProducts.length}개 상품 동기화`, 30);
  try {
    const r = getRates();
    const items = allProducts.map(p => _itemToSheetPayload(p, r));
    // ⭐ 2026-07-27: 전체 저장은 부분저장보다 훨씬 무거우니(전 상품 재작성) 60초로 상향
    // (부분저장 LENS_SAVE_PARTIAL과 동일 이유 — 30초는 정상 처리 중에도 조기 실패로 표시됨)
    const res = await postToWebhook('LENS_SAVE', { items }, 60000);
    if (!res.ok) throw new Error(res.error || '시트 저장 실패');
    _dirty.clear(); updateSummary();
    toast(`✅ 시트에 ${res.saved}개 저장`, 'ok');
    log(`시트 저장: ${res.saved}개`, 'ok');
  } catch(e) {
    toast('❌ '+e.message, 'err');
    log('시트 저장 실패: '+e.message, 'err');
  } finally { hideOv(); }
}

/* ══════════════════════════════════════════════════════
   ★ 셀러 배송비 그룹 조회 (v1.9.3)
   QSM API: ItemsLookup.GetSellerDeliveryGroupInfo
   - 셀러가 등록한 모든 배송비 그룹의 ShippingNo/ShippingFee/Type 조회
   - 사용자가 그룹을 선택하면 선택된 / 모든 상품에 ShippingFee 일괄 적용
══════════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════
   ★ 상품별 고객배송비 자동 동기화 (v1.9.6)
   1단계: GetSellerDeliveryGroupInfo → {ShippingNo: ShippingFee} 매핑표 생성
   2단계: 각 상품의 ShippingNo 조회 (GetItemDetailInfo 또는 RequestFileDownload)
   3단계: 매핑표에서 배송비 찾아 customerShipJpy에 저장
   → 각 상품에 등록된 실제 배송비가 정확히 들어감
══════════════════════════════════════════════════════ */
async function syncCustomerShipFees(silent = false) {
  if (!allProducts.length) {
    if (!silent) toast('먼저 QSM 상품을 불러와주세요', 'err');
    return;
  }

  const targets = _checked.size > 0
    ? allProducts.filter(p => _checked.has(p.code))
    : allProducts;

  if (!silent) {
    if (!confirm(`${targets.length}개 상품의 고객배송비를 QSM에서 자동 조회합니다.\n\n` +
                 `각 상품의 ShippingNo를 읽어 배송비 그룹 매핑표에서 실제 배송비를 가져옵니다.\n\n` +
                 `(약 ${Math.ceil(targets.length * 0.15)}초 소요 예상)`)) return;
  }

  showOv('고객배송비 동기화', '배송비 그룹 매핑표 생성 중...', 5);
  try {
    // ── 1단계: 배송비 그룹 매핑표 ────────────────────────────
    const groupRes = await qsmCall('ItemsLookup.GetSellerDeliveryGroupInfo', {}, '1.0');
    console.log('[QLens] 📮 그룹 응답:', groupRes);
    const ro = groupRes.result ?? groupRes.data?.ResultObject ?? groupRes.full?.ResultObject;
    let groups = Array.isArray(ro) ? ro : (ro && (ro.ShippingNo !== undefined) ? [ro] : []);
    if (!groups.length) {
      hideOv();
      toast('배송비 그룹이 없습니다', 'err');
      return;
    }
    // ★ v5.13.0: 예전엔 별도 "🚚 배송비 조회" 버튼을 눌러야만 _deliveryGroups(고객배송비 드롭다운용
    //   캐시)가 채워졌다 — 동기화가 어차피 같은 API를 호출하므로 여기서도 함께 채워 버튼을 없앴다.
    _deliveryGroups = groups;
    storageSet({ lensDeliveryGroups: groups });

    // ShippingNo → {fee, type, transcName} 매핑
    const shipMap = {};
    groups.forEach(g => {
      const no = String(g.ShippingNo || '').trim();
      if (no) shipMap[no] = {
        fee: Math.round(g.ShippingFee || 0),
        type: g.ShippingType || '',
        carrier: g.transcName || '',
      };
    });
    log(`📮 배송비 그룹 매핑표 생성: ${Object.keys(shipMap).length}개`, 'ok');

    // ── 2단계: 각 상품의 ShippingNo 조회 (GetItemDetailInfo) ──
    let okN = 0, fail = 0, changed = 0;
    const undoBatch = [];

    for (let i = 0; i < targets.length; i++) {
      const it = targets[i];
      setOv(`${it.name.slice(0, 30)} (${i+1}/${targets.length})`, 10 + (i / targets.length) * 88);

      try {
        const res = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: String(it.code) }, '1.2');
        if (res.ok) {
          const d = Array.isArray(res.result) ? res.result[0] : (res.result || res.full?.ResultObject);
          if (d) {
            { const q = _pickQty(d); if (q !== null) it.qty = q; }  // ★ 재고도 함께 동기화
            // ShippingNo 또는 ShippingNo 유사 필드 추출
            const shipNo = String(
              d.ShippingNo ?? d.shippingNo ?? d.ShippingFeeNo ?? d.DeliveryGroupNo ?? d.shippingFeeCode ?? ''
            ).trim();

            if (shipNo && shipMap[shipNo]) {
              const newFee = shipMap[shipNo].fee;
              const newCarrier = shipMap[shipNo].carrier || '';
              const oldFee = it.customerShipJpy || 0;
              const oldCarrier = it.carrier || '';
              let rowChanged = false;
              if (oldFee !== newFee) {
                undoBatch.push({ code: it.code, field: 'customerShipJpy', oldValue: oldFee, newValue: newFee });
                it.customerShipJpy = newFee;
                rowChanged = true;
              }
              // ★ v1.9.14: 배송사도 함께 동기화 (KSE, MIR REG 등 QSM 실제 등록값)
              if (newCarrier && oldCarrier !== newCarrier) {
                undoBatch.push({ code: it.code, field: 'carrier', oldValue: oldCarrier, newValue: newCarrier });
                it.carrier = newCarrier;
                rowChanged = true;
              }
              if (rowChanged) {
                it.shippingNo = shipNo;  // 참고용
                _dirty.add(it.code);
                changed++;
              }
              okN++;
            } else if (shipNo) {
              fail++;
              log(`⚠️ ${it.name.slice(0,25)}: ShippingNo #${shipNo} → 매핑표에 없음`, 'warn');
            } else {
              // ShippingNo 직접 없어도 ShippingFee 필드가 있을 수 있음
              const directFee = Math.round(parseFloat(d.ShippingFee || d.shippingFee || 0) || 0);
              if (directFee >= 0 && (d.ShippingFee !== undefined || d.shippingFee !== undefined)) {
                const oldFee = it.customerShipJpy || 0;
                if (oldFee !== directFee) {
                  undoBatch.push({ code: it.code, field: 'customerShipJpy', oldValue: oldFee, newValue: directFee });
                  it.customerShipJpy = directFee;
                  _dirty.add(it.code);
                  changed++;
                }
                okN++;
              } else {
                fail++;
                if (i < 3) log(`⚠️ ${it.name.slice(0,25)}: 응답에 ShippingNo/ShippingFee 없음`, 'warn');
              }
            }
          } else {
            fail++;
          }
        } else {
          fail++;
          if (i < 3) log(`⚠️ ${it.name.slice(0,25)}: [${res.code}] ${res.msg||res.error||'실패'}`, 'warn');
        }
      } catch (e) {
        fail++;
        if (i < 3) log(`❌ ${it.name.slice(0,25)}: ${e.message}`, 'err');
      }

      // 80ms 간격 (QSM 부하 방지)
      if (i % 5 === 4) await new Promise(r => setTimeout(r, 80));
    }

    // Undo 일괄 기록 (한 번에 묶음, 필드별)
    undoBatch.forEach(u => {
      const label = u.field === 'carrier' ? '배송사 자동 동기화' : '고객배송비 자동 동기화';
      pushUndo(u.code, u.field, u.oldValue, u.newValue, label);
    });

    hideOv();
    renderTable();
    updateSummary();
    await _saveLocalCache();
    toast(`✅ 고객배송비 동기화: ${okN}개 성공 (${changed}개 변경) / ${fail}개 실패`, fail > 0 ? 'warn' : 'ok');
    log(`📮 고객배송비 동기화 완료: ${okN}/${targets.length} (변경 ${changed}개)`, 'ok');
  } catch (e) {
    hideOv();
    toast(`❌ 동기화 오류: ${e.message}`, 'err');
    log(`📮 고객배송비 동기화 오류: ${e.message}`, 'err');
  }
}

/* ══════════════════════════════════════════════════════
   가격 일괄 동기화 — ItemsLookup.RequestFileDownload (apply_type='item')
   QSM에 등록된 모든 상품의 가격/배송비를 CSV로 한 번에 받음 (하루 10회 제한)
══════════════════════════════════════════════════════ */
async function loadAllPricesViaCSV() {
  if (!allProducts.length) {
    toast('먼저 QSM 상품을 불러와주세요', 'err'); return;
  }

  showOv('가격 일괄 동기화', 'RequestFileDownload 요청 중...', 10);
  try {
    const today = new Date();
    const to    = today.toISOString().slice(0,10).replace(/-/g,'/');
    const from  = new Date(today.getTime() - 365*86400000).toISOString().slice(0,10).replace(/-/g,'/');

    const res = await qsmCall('ItemsLookup.RequestFileDownload', {
      apply_type:     'item',
      target_from_dt: from,
      target_to_dt:   to
    }, '1.0');

    if (!res.ok) {
      const m = res.msg || res.error || '';
      if (m.includes('Limit') || m.includes('초과') || res.code === -1001) {
        throw new Error('하루 10회 다운로드 한도 초과. 내일 다시 시도해주세요.');
      }
      throw new Error('CSV 요청 실패: ' + m);
    }

    const downloadUrl = res.result?.DownloadURL || res.result?.url || res.result;
    if (!downloadUrl || typeof downloadUrl !== 'string') {
      throw new Error('다운로드 URL을 받지 못했습니다');
    }

    setOv('CSV 다운로드 중...', 40);
    const csvRes = await fetch(downloadUrl);
    if (!csvRes.ok) throw new Error(`HTTP ${csvRes.status}`);
    const arrayBuf = await csvRes.arrayBuffer();

    // UTF-8/EUC-KR 자동 디코딩
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(arrayBuf); }
    catch { text = new TextDecoder('euc-kr').decode(arrayBuf); }

    setOv('CSV 파싱 중...', 70);
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) throw new Error('CSV 데이터가 비어있습니다');

    // 헤더 분석 (탭 또는 콤마 구분)
    const sep = lines[0].includes('\t') ? '\t' : ',';
    const header = lines[0].split(sep).map(h => h.trim().replace(/^"|"$/g, ''));
    console.log('[QLens] CSV 헤더:', header);
    log(`CSV 컬럼: ${header.slice(0,8).join(', ')}...`, 'ok');

    // 컬럼 자동 감지
    const findCol = (...keys) => {
      for (const k of keys) {
        const idx = header.findIndex(h => h && (h.includes(k) || h.toLowerCase().includes(k.toLowerCase())));
        if (idx >= 0) return idx;
      }
      return -1;
    };
    const codeIdx  = findCol('상품번호','ItemCode','item_code','상품코드','GoodsCode');
    const nameIdx  = findCol('상품명','ItemTitle','title','GoodsName');
    const priceIdx = findCol('판매가','price','ItemPrice','가격','금액');
    // ★ QSM CSV의 "배송비"는 고객이 내는 배송비 (customerShipJpy) — 셀러 국제배송비(shipFee) 아님
    const custShipIdx = findCol('배송비','shipping','배송료','ShippingFee');

    if (codeIdx < 0) throw new Error('상품번호 컬럼을 찾을 수 없습니다');

    // 데이터 매칭
    let matched = 0;
    const codeMap = {};
    allProducts.forEach(p => { codeMap[p.code] = p; });

    for (let i = 1; i < lines.length; i++) {
      const cells = lines[i].split(sep).map(c => c.replace(/^"|"$/g, '').trim());
      const code  = cells[codeIdx]?.replace(/[^\d]/g, '');
      if (!code) continue;
      const product = codeMap[code];
      if (!product) continue;

      if (nameIdx >= 0 && cells[nameIdx] && (!product.name || product.name.startsWith('상품코드'))) {
        product.name = cells[nameIdx];
      }
      if (priceIdx >= 0) {
        const p = parseFloat((cells[priceIdx] || '').replace(/[^\d.]/g, ''));
        if (p > 0) product.curPrice = Math.round(p);
      }
      // ★ QSM 배송비 → customerShipJpy (고객이 큐텐에서 내는 배송비, ¥단위)
      if (custShipIdx >= 0) {
        const s = parseFloat((cells[custShipIdx] || '').replace(/[^\d.]/g, ''));
        if (s >= 0) product.customerShipJpy = Math.round(s);
      }
      matched++;
    }

    await _saveLocalCache();
    applyFilter(); updateSummary();

    hideOv();
    toast(`✅ 가격 동기화: ${matched}개 업데이트`, 'ok');
    log(`CSV 매칭: ${matched}/${lines.length - 1} 행`, 'ok');
  } catch (e) {
    hideOv();
    toast('❌ ' + e.message, 'err');
    log('가격 동기화 실패: ' + e.message, 'err');
    console.error(e);
  }
}

/* ══════════════════════════════════════════════════════
   한국어 단어 유사도 (공통 2음절+ 한글 단어 수 반환)
══════════════════════════════════════════════════════ */
function koreanWordSim(a, b) {
  const getW = s => new Set((String(s||'').match(/[가-힣]{2,}/g)||[]));
  const wa = getW(a), wb = getW(b);
  let common = 0;
  wa.forEach(w => { if (wb.has(w)) common++; });
  return common;
}

/* ══════════════════════════════════════════════════════
   마진계산기ver3 자동 매칭 (무음 — 로드 시 자동 실행)
   확정 컬럼: B=1(ItemCode), D=3(브랜드), G=6(상품명),
              I=8(URL), K=10(할인판매가), N=13(고객배송비¥),
              Q=16(배송사), S=18(국제배송비₩), Y=24(마진율)
══════════════════════════════════════════════════════ */
function autoApplyMarginCalcSilent(items, rows) {
  if (!rows || rows.length < 2) return 0;

  // 자동 감지 컬럼 (확정 기본값 + 헤더 키워드 보정)
  const cols = autoDetectMarginCols(rows);
  const IDX = {
    itemCode: 1,                    // B열: QSM 상품번호
    brand:    3,                    // D열: 브랜드명
    prodName: cols.prodName ?? 6,   // G열: 상품명
    url:      cols.url      ?? 8,   // I열: 소싱처 링크
    price:    cols.price    ?? 10,  // K열: 할인판매가
    custShip: 13,                   // N열: 고객배송비_엔
    carrier:  16,                   // Q열: 배송사
    intlShip: cols.ship     ?? 18,  // S열: 국제배송비_원
    margin:   cols.margin   ?? 24,  // Y열: 마진율
  };

  // ── 매칭 맵 구성 ──────────────────────────────────────────
  const byCode = {};  // ItemCode → row (완전 매칭)
  const byUrl  = {};  // URL      → row (완전 매칭)
  const byName = [];  // { row, name } (퍼지 — 배송비 제외)

  rows.slice(1).forEach(row => {
    const mcCode = String(row[IDX.itemCode]||'').replace(/[^\d]/g,'');
    const mcUrl  = String(row[IDX.url]     ||'').trim();
    const mcName = String(row[IDX.prodName]||'').trim();
    if (mcCode) byCode[mcCode] = row;
    if (mcUrl && mcUrl.startsWith('http')) byUrl[mcUrl] = row;
    if (mcName) byName.push({ row, name: mcName });
  });

  let matched = 0;
  items.forEach(it => {
    let row = null, matchType = 0;

    // 전략 1: QSM ItemCode 완전 매칭 (가장 신뢰)
    if (byCode[it.code]) { row = byCode[it.code]; matchType = 1; }

    // 전략 2: 소싱처 URL 완전 매칭 (신뢰)
    if (!row && it.sourceUrl && byUrl[it.sourceUrl]) {
      row = byUrl[it.sourceUrl]; matchType = 2;
    }

    // 전략 3: 한글 단어 유사도 — ★임계값 3개로 상향 (배송비 미적용)
    if (!row) {
      const target = it.seller || it.name || '';
      let best = { row: null, score: 2 }; // 최소 3개 단어 일치
      byName.forEach(({ row: r, name }) => {
        const s = koreanWordSim(target, name);
        if (s > best.score) best = { row: r, score: s };
      });
      if (best.row) { row = best.row; matchType = 3; }
    }

    if (!row) return;

    // ── 데이터 파싱 ──────────────────────────────────────────
    const brand   = String(row[IDX.brand]   ||'').trim();
    const url     = String(row[IDX.url]     ||'').trim();
    const price   = parseFloat(String(row[IDX.price]   ||'').replace(/[^\d.]/g,''));
    const custShp = parseFloat(String(row[IDX.custShip]||'').replace(/[^\d.]/g,''));
    const carrier = String(row[IDX.carrier] ||'').trim();
    const intlShp = parseFloat(String(row[IDX.intlShip]||'').replace(/[^\d.]/g,''));
    const margin  = parseFloat(String(row[IDX.margin]  ||'').replace(/[^0-9.]/g,''));
    const prodName= String(row[IDX.prodName]||'').trim();

    // 모든 매칭 타입에서 적용 (틀려도 큰 영향 없는 항목들)
    if (brand && !it.brand) it.brand = brand;
    if (url && url.startsWith('http') && !it.sourceUrl) it.sourceUrl = url;
    if (price > 0 && !it.sourcePrice) it.sourcePrice = Math.round(price);
    if (margin > 0 && margin < 100 && !it.marginRate) it.marginRate = Math.round(margin * 100) / 100;
    if (carrier) it.carrier = carrier;
    if (custShp > 0) it.customerShipJpy = Math.round(custShp);
    if (it.name?.startsWith('상품코드') && prodName) it.name = prodName;

    // 배송비: CSV S열은 "국제배송비_원"(IDX.intlShip) — ₩ 확정. 내부 shipFee는 ¥.
    // 퍼지 매칭(matchType 3)도 값 자체는 같은 단위라 환산 로직은 동일하다.
    if (intlShp > 0 && !it.shipFee) it.shipFee = shipKrwToJpy(intlShp);

    matched++;
  });
  return matched;
}

/* ═══════════════════════════════════════════════════════
   마진계산기ver3 시트 가져오기 → 자동 매칭 + 미리보기
═══════════════════════════════════════════════════════ */
let _mcRows = null;     // 시트 raw rows
let _mcHeader = null;   // 헤더 행

async function loadMarginCalcSheet() {
  if (!_webhookUrl) { toast('시트 webhook 미연결', 'err'); return; }
  if (!allProducts.length) { toast('먼저 QSM 상품을 불러와주세요', 'err'); return; }

  showOv('마진계산기ver3 시트 불러오는 중...', '', 30);
  try {
    const res = await postToWebhook('LENS_LOAD_MARGIN_CALC');
    if (!res.ok) {
      if (res.error?.includes('찾을 수 없음') || res.error?.includes('없음')) {
        hideOv();
        // 친절한 안내: 마진계산기 시트가 없는 경우 (대부분의 사용자)
        const msg =
          '💡 "마진계산기ver3" 시트가 없네요!\n\n' +
          '이 기능은 기존에 마진계산기ver3 양식을 쓰던 분들이 일괄 임포트할 때만 사용합니다.\n\n' +
          '없어도 괜찮습니다. 다음 방법으로 사용하세요:\n\n' +
          '【방법 1】 Q10 Auto 사용자\n' +
          '   → Q10 Auto로 올리브영/쿠팡 스캔 → "QLens로 보내기" 클릭\n' +
          '   → 소싱가, 배송비, 브랜드가 자동으로 채워집니다\n\n' +
          '【방법 2】 직접 입력\n' +
          '   → 화면의 소싱가/배송비 입력란에 값을 입력하면 자동 계산됩니다\n\n' +
          '【방법 3】 시트에서 직접 편집\n' +
          '   → Google Sheets의 📦 상품관리 시트를 열어 행마다 입력';
        alert(msg);
        return;
      }
      throw new Error(res.error || '시트 로드 실패');
    }

    const rows = res.rows || [];
    if (rows.length < 2) throw new Error('시트가 비어있습니다');

    _mcRows = rows;
    _mcHeader = rows[0].map(c => String(c || '').trim());

    // 자동 컬럼 감지
    const detect = autoDetectMarginCols(rows);
    showMarginCalcModal(detect);
    hideOv();
  } catch (e) {
    hideOv();
    toast('❌ ' + e.message, 'err');
    log('마진계산기 로드 실패: ' + e.message, 'err');
  }
}

/* ─────────────────────────────────────────────────────────────
   자동 컬럼 감지 — 마진계산기ver3 CSV 분석(2025-05-18)으로 확정된 인덱스 기반
   confirmed defaults: code=1, url=8, price=10(할인판매가), ship=18(국제배송비), margin=24
   ───────────────────────────────────────────────────────────── */
function autoDetectMarginCols(rows) {
  const header   = rows[0].map(c => String(c || '').replace(/\s+/g,' ').trim());
  const dataRows = rows.slice(1, Math.min(rows.length, 30));
  const numCols  = header.length;

  // 1단계: CSV 분석으로 확정된 기본값
  const result = { code: 1, url: 8, price: 10, ship: 18, margin: 24 };
  const found  = {};

  // 2단계: 헤더 키워드 보정 (구체적인 키워드가 앞 = 우선순위 높음, first-match-wins)
  const KEYWORDS = {
    code:   ['상품번호', '상품코드', 'itemcode', 'goodscode'],
    url:    ['소싱처링크', '소싱처 링크', '소싱처url', '소싱처주소'],
    price:  ['할인판매가', '소싱가', '소싱금액', '구입가', '매입가'],  // '원가' 제외 (상품원가_원 충돌)
    ship:   ['국제배송비', '국제배송'],                                // '배송비' 제외 (국내배송비 충돌)
    margin: ['마진율'],                                                // '마진' 제외 (목표마진 충돌)
  };
  header.forEach((h, i) => {
    const hl = h.replace(/\s/g,'').toLowerCase();
    for (const [field, kws] of Object.entries(KEYWORDS)) {
      if (found[field]) continue;
      if (kws.some(kw => hl.includes(kw.replace(/\s/g,'').toLowerCase()))) {
        result[field] = i; found[field] = true;
      }
    }
  });

  // 3단계: 데이터 패턴 보완 (헤더에서 못 찾은 필드만)
  for (let c = 0; c < numCols; c++) {
    const samples = dataRows.map(r => String(r[c] || '').trim()).filter(v => v);
    if (!samples.length) continue;
    if (!found.code && samples.filter(v => /^11\d{8}$/.test(v.replace(/[^\d]/g,''))).length / samples.length > 0.5) {
      result.code = c; found.code = true;
    }
    if (!found.url && samples.filter(v => /^https?:\/\//.test(v)).length / samples.length > 0.3) {
      result.url = c; found.url = true;
    }
    if (!found.price && samples.filter(v => { const n = parseFloat(v.replace(/[^\d.]/g,'')); return n >= 1000 && n <= 999999; }).length / samples.length > 0.5) {
      result.price = c; found.price = true;
    }
  }

  return result;  // { code, url, price, ship, margin }
}

function showMarginCalcModal(detected) {
  const modal = document.getElementById('marginCalcModal');
  const rows = _mcRows;

  // 자동 감지 결과 표시
  const det = document.getElementById('autoDetectInfo');
  const txt = document.getElementById('autoDetectText');
  const detectedFields = [];
  if (detected.code  >= 0) detectedFields.push(`상품코드 = "${_mcHeader[detected.code]  || `(${detected.code +1}열)`}"`);
  if (detected.url   >= 0) detectedFields.push(`URL = "${_mcHeader[detected.url]   || `(${detected.url  +1}열)`}"`);
  if (detected.price >= 0) detectedFields.push(`소싱가 = "${_mcHeader[detected.price] || `(${detected.price+1}열)`}" ★할인판매가`);
  if (detected.ship  >= 0) detectedFields.push(`배송비 = "${_mcHeader[detected.ship]  || `(${detected.ship +1}열)`}" ★국제배송비`);
  if (detected.margin>= 0) detectedFields.push(`마진율 = "${_mcHeader[detected.margin]|| `(${detected.margin+1}열)`}"`);
  if (detectedFields.length) {
    det.style.display = 'block';
    txt.innerHTML = detectedFields.join(' · ');
  }

  // 컬럼 select 옵션 채우기
  const fillSelect = (selectId, selectedIdx) => {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    sel.innerHTML = '<option value="-1">— 선택 —</option>' +
      _mcHeader.map((h, i) => `<option value="${i}" ${i === selectedIdx ? 'selected' : ''}>${i+1}열: ${h || '(빈 헤더)'}</option>`).join('');
  };
  fillSelect('mcColCode',   detected.code);
  fillSelect('mcColUrl',    detected.url);
  fillSelect('mcColPrice',  detected.price);
  fillSelect('mcColShip',   detected.ship);
  fillSelect('mcColMargin', detected.margin);

  // 미리보기 테이블 (상위 5행)
  const head = document.getElementById('marginCalcHead');
  const body = document.getElementById('marginCalcBody');
  head.innerHTML = '<tr>' + _mcHeader.map((h, i) =>
    `<th style="padding:6px 8px;text-align:left;background:var(--bg2);border-bottom:1.5px solid var(--border);font-weight:700;color:var(--text2);font-size:10px;white-space:nowrap">${i+1}: ${h || '-'}</th>`
  ).join('') + '</tr>';
  body.innerHTML = rows.slice(1, 6).map(r =>
    '<tr>' + r.map(c => {
      const s = String(c || '').slice(0, 40);
      return `<td style="padding:5px 8px;border-bottom:1px solid var(--border);font-size:10px;color:var(--text);white-space:nowrap">${s || '<span style="color:var(--text3)">-</span>'}</td>`;
    }).join('') + '</tr>'
  ).join('');

  // 실시간 매칭 결과 미리보기
  const updateMatchResult = () => {
    const codeIdx = +document.getElementById('mcColCode').value;
    const urlIdx  = +document.getElementById('mcColUrl').value;
    if (codeIdx < 0 && urlIdx < 0) {
      document.getElementById('matchResult').style.display = 'none';
      return;
    }
    const codeMap = {}; allProducts.forEach(p => { codeMap[p.code] = true; });
    const urlMap  = {}; allProducts.forEach(p => { if (p.sourceUrl) urlMap[p.sourceUrl] = true; });
    let matched = 0;
    for (let i = 1; i < rows.length; i++) {
      const code = codeIdx >= 0 ? String(rows[i][codeIdx] || '').replace(/[^\d]/g, '') : '';
      const url  = urlIdx  >= 0 ? String(rows[i][urlIdx]  || '').trim() : '';
      if ((code && codeMap[code]) || (url && urlMap[url])) matched++;
    }
    const byCode = codeIdx >= 0 ? '코드' : '';
    const byUrl  = urlIdx  >= 0 ? 'URL' : '';
    const matchBy = [byCode, byUrl].filter(Boolean).join('+');
    document.getElementById('matchResult').style.display = 'block';
    document.getElementById('matchResultText').innerHTML =
      `✅ <b>${matched}개</b> 매칭 가능 (${matchBy} 기준) / 시트 ${rows.length-1}행 / QSM ${allProducts.length}개`;
  };
  document.getElementById('mcColCode').onchange = updateMatchResult;
  document.getElementById('mcColUrl').onchange  = updateMatchResult;
  updateMatchResult();

  modal.classList.add('show');
}

function applyMarginCalcMatching() {
  const codeIdx   = +document.getElementById('mcColCode').value;
  const urlIdx    = +document.getElementById('mcColUrl').value;
  const priceIdx  = +document.getElementById('mcColPrice').value;
  const shipIdx   = +document.getElementById('mcColShip').value;
  const marginIdx = +document.getElementById('mcColMargin').value;

  if (codeIdx < 0 && urlIdx < 0) {
    toast('상품코드 또는 URL 컬럼 중 하나는 선택해주세요', 'err'); return;
  }
  if (urlIdx < 0 && priceIdx < 0) {
    toast('URL 또는 소싱가 컬럼 중 하나는 선택해주세요', 'err'); return;
  }

  // 매칭 맵 구성 (코드 우선, URL 폴백)
  const codeMap = {};
  const urlMap  = {};
  allProducts.forEach(p => {
    if (p.code)      codeMap[p.code] = p;
    if (p.sourceUrl) urlMap[p.sourceUrl] = p;
  });

  let matched = 0, updated = 0, byUrl = 0;
  const r = getRates();

  for (let i = 1; i < _mcRows.length; i++) {
    const row = _mcRows[i];

    // 1) 코드로 매칭 → 2) URL로 폴백
    let product = null;
    if (codeIdx >= 0) {
      const code = String(row[codeIdx] || '').replace(/[^\d]/g, '');
      if (code) product = codeMap[code] || null;
    }
    if (!product && urlIdx >= 0) {
      const url = String(row[urlIdx] || '').trim();
      if (url) { product = urlMap[url] || null; if (product) byUrl++; }
    }
    if (!product) continue;
    matched++;

    let changed = false;

    // URL 업데이트
    if (urlIdx >= 0) {
      const url = String(row[urlIdx] || '').trim();
      if (url && url.startsWith('http')) { product.sourceUrl = url; changed = true; }
    }
    // 소싱가(₩) = 할인판매가 [열10 확정]
    if (priceIdx >= 0) {
      const p = parseFloat(String(row[priceIdx] || '').replace(/[^\d.]/g,''));
      if (p > 0) { product.sourcePrice = Math.round(p); changed = true; }
    }
    // 배송비(₩) = 국제배송비 [열18 확정]
    if (shipIdx >= 0) {
      const s = parseFloat(String(row[shipIdx] || '').replace(/[^\d.]/g,''));
      if (s > 0) { product.shipFee = Math.round(s); changed = true; }
    }
    // 마진율(%) = [열24 확정] — %문자 제거 후 숫자 파싱
    if (marginIdx >= 0) {
      const m = parseFloat(String(row[marginIdx] || '').replace(/[^0-9.]/g,''));
      if (m > 0 && m < 100) { product.marginRate = Math.round(m * 100) / 100; changed = true; }
    }

    if (changed) {
      _dirty.add(product.code);
      // 평상시가 자동 재계산
      product.basePrice = calcBasePrice(product.sourcePrice, product.shipFee, product.marginRate, rateFor(product, r), product.customerShipJpy, 0, product.carrier);
      updated++;
    }
  }

  document.getElementById('marginCalcModal').classList.remove('show');
  _saveLocalCache();
  applyFilter(); updateSummary();

  const urlNote = byUrl > 0 ? ` (URL폴백 ${byUrl}개 포함)` : '';
  toast(`✅ 매칭 ${matched}개 / 업데이트 ${updated}개${urlNote}`, 'ok');
  log(`마진계산기 매칭: ${matched}개, 업데이트: ${updated}개${urlNote}`, 'ok');
}

/* ── 상태 코드 → 한글 매핑 ── */
const STATUS_KR = { S2: '판매중', S1: '품절/대기', S0: '판매대기', S3: '단종(폐지)' };
const STATUS_CODE = { '판매중': 'S2', '일시중지': 'S1', '판매대기': 'S0', '단종': 'S3' };

/* ── 배대지 요율표 (무게 구간별 ₩) ──────────────────────────────
   CSV 마진계산기ver3 분석값 기반 (2025-05-18)
   ─────────────────────────────────────────────────────────────── */
// ★ 배대지 요율표 정본 = common/ship_rates.js (QS). 여기에 사본을 두지 않는다.
//   과거 이 자리에 있던 SHIP_RATES는 공식표와 어긋나 있었다
//   (KSE 선편 1kg을 190¥로 잡았으나 공식은 720¥ — 배대지비용을 1/4로 과소계상).
//   또 모르는 배송사를 조용히 'MIR REG' 요율로 폴백해 틀린 마진을 맞는 척 보여줬다.
//   이제 매칭 실패는 0 + 경고로 드러난다. 폴백 되살리지 말 것.

// 무게(kg) + 배송사 → 예상 국제배송비(¥ 엔화, 유류할증 포함). 산출 불가면 0.
// 실패 사유가 필요하면 shipRateOf()를 쓸 것.
// ★ 2026-08-10: 유류할증(QC.fuelSurchargeKrw)을 합산하지 않던 버그 수정.
//   시트 I열(배대지비용)은 GAS가 항상 "요금+유류할증"을 합쳐서 기록하고
//   loadFromSheet()의 shipKrwToJpy()도 그 합산값을 그대로 ¥로 되돌린다 — 즉
//   it.shipFee(¥)는 원래 "요금+유류할증 합계"를 의미하는데, 이 함수만 요금만
//   돌려주고 있어서 무게를 입력해도 유류할증이 빠진 값이 미리보기에 찍혔다.
//   QC 캐시가 없으면(fsc.ok=false) 유류할증을 0으로 조용히 깔지 않고 경고만 남기고
//   요금만 반환한다 — 이후 "🔄 유류할증 갱신" 후 다시 입력하면 정상 반영된다.
function calcShipFromWeight(weightKg, carrier) {
  const base = shipRateOf(weightKg, carrier);
  if (!base.ok) return 0;
  const fsc = (root => root.QC ? root.QC.fuelSurchargeKrw(carrier, weightKg) : { ok: false })(window);
  if (!fsc.ok) {
    if (!fsc.sea) console.warn('[calcShipFromWeight] 유류할증 미반영(캐시 없음):', fsc.reason);
    return base.jpy;
  }
  const fscJpy = fsc.amount > 0 ? Math.round(fsc.amount / QM.DEFAULTS.costRate) : 0;
  return base.jpy + fscJpy;
}

// 무게 + 배송사 → { ok, jpy, carrier, reason, ... }  (UI 경고 표시용)
function shipRateOf(weightKg, carrier) {
  return QS.rateJpy(carrier, weightKg);
}

/* ══════════════════════════════════════════════════════
   QSM 상품 불러오기
══════════════════════════════════════════════════════ */
async function loadProducts() {
  showOv('상품 불러오는 중...', 'QSM API 조회', 5);
  try {
    const items = [];
    for (const status of ['S2','S1','S0']) {
      let pg = 1, totalPg = 1;
      while (pg <= totalPg && pg <= 10) {
        const res = await qsmCall('ItemsLookup.GetAllGoodsInfo', { ItemStatus: status, Page: String(pg) });
        if (!res.ok || !res.result) break;
        totalPg = res.result.TotalPages || 1;
        (res.result.Items || []).forEach(it => items.push({
          code: it.ItemCode || '', seller: it.SellerCode || '',
          status: it.ItemStatus || status,
          name: '', brand: '', sourceUrl: '', sourcePrice: 0, shipFee: 0, marginRate: 0,
          basePrice: 0, curPrice: 0, memo: '',
          carrier: '', customerShipJpy: 0, intlShipKrw: 0,
          weight: QM.DEFAULTS.weightKg,   // 무게 미입력 기본값 — 요율표 자동 계산용
          qty: _pickQty(it),   // ★ QSM 재고수량 (없으면 null → 상세조회/배송비동기화 시 보완)
        }));
        pg++;
        setOv(`${status} ${items.length}개 (${pg-1}/${totalPg})`, 5 + items.length / 5);
      }
    }

    setOv('상품명 스크래핑 중...', 30);

    // seller.qoo10.jp 상품목록 스크래핑 (이름+가격)
    try {
      const nameMap = await scrapeTab('https://seller.qoo10.jp/ko/item/list', function scrapeItems() {
        const map = {};
        // seller.qoo10.jp/ko/item/list — 테이블 행 기반 추출
        const rows = document.querySelectorAll('table tbody tr, .item-list tr, [class*="listRow"], [class*="list-row"]');
        rows.forEach(row => {
          const text = row.innerText || '';
          const codeM = text.match(/\b(11\d{8})\b/);
          if (!codeM) return;
          const code = codeM[1];

          // 상품명: a 태그 텍스트 우선, 없으면 가장 긴 td 텍스트
          let name = '';
          const links = row.querySelectorAll('a');
          links.forEach(a => {
            const t = (a.innerText || '').trim();
            if (t.length > name.length && t.length > 3 && !/^\d/.test(t)) name = t;
          });
          if (!name) {
            const cells = Array.from(row.querySelectorAll('td'));
            const cands = cells.map(c => (c.innerText || '').trim())
              .filter(t => t.length > 3 && !/^[\d,¥₩\s]+$/.test(t));
            name = cands.sort((a, b) => b.length - a.length)[0] || '';
          }

          // 가격
          const priceEl = row.querySelector('[class*="price"],[class*="Price"],[class*="amount"],[class*="Amount"]');
          const price = parseInt((priceEl?.innerText || '').replace(/[^\d]/g, '')) || 0;

          if (name) map[code] = { name: name.slice(0, 120), price };
        });

        // 혹시 rows가 비었으면 전체 페이지 텍스트에서 11자리 코드+이름 쌍 추출
        if (!Object.keys(map).length) {
          const allLinks = document.querySelectorAll('a[href*="ItemCode"], a[href*="goodsNo"], a[href*="item_no"]');
          allLinks.forEach(a => {
            const href = a.href || '';
            const cM = href.match(/(?:ItemCode|goodsNo|item_no)[=_](\d{10,12})/i);
            if (!cM) return;
            const name = (a.innerText || a.title || '').trim();
            if (name.length > 2) map[cM[1]] = { name: name.slice(0, 120), price: 0 };
          });
        }
        return map;
      });
      if (nameMap && typeof nameMap === 'object') {
        items.forEach(it => {
          if (nameMap[it.code]) {
            if (!it.name || it.name.startsWith('상품코드')) it.name = nameMap[it.code].name;
            if (!it.curPrice && nameMap[it.code].price) it.curPrice = nameMap[it.code].price;
          }
        });
        log(`상품명 스크래핑: ${Object.keys(nameMap).length}개`, 'ok');
      }
    } catch (e) {
      // executeScript는 활성 탭에서만 작동. 백그라운드에서 호출 시 권한 에러는 정상이므로 콘솔만
      console.warn('[QLens] seller.qoo10 자동 이름 보완 스킵:', e.message);
    }

    // GetItemDetailInfo 보완 — 이름이 없거나(스크래핑 실패) 가격이 0인(스크래핑에서 가격
    // 파싱만 실패) 항목 전체, 100ms 딜레이.
    //   ⚠️ 2026-08-09 근본원인 수정: 예전엔 "이름 없는 항목"만 보완했다. 그런데 seller.qoo10.jp
    //   목록 스크래핑은 이름은 잡아내도 가격 셀렉터가 어긋나 가격만 0으로 남는 경우가 흔했고,
    //   그런 항목은 이름이 있으니 이 보완조회 대상에서 빠져 curPrice=0인 채 그대로 갔다.
    //   그 상태로 전체동기화가 끝나면(사장님이 QSM에서 직접 가격 수정 직후 전체동기화를 누른
    //   케이스에서 실제로 재현됨): ①입력칸이 빈칸+회색 placeholder로 보이고 ②아래 드리프트
    //   감지도 newPrice=0을 비교 대상에서 빼서 경고 없이 조용히 0으로 덮어써졌다.
    const unnamed = items.filter(it => !it.name || !it.curPrice);
    for (let i = 0; i < unnamed.length; i++) {
      setOv(`이름·가격 보완 ${i+1}/${unnamed.length}`, 50 + (i/Math.max(unnamed.length,1))*25);
      try {
        const res = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: unnamed[i].code }, '1.2');
        if (res.ok && res.result) {
          const d = Array.isArray(res.result) ? res.result[0] : res.result;
          if (d) {
            if (!unnamed[i].name) unnamed[i].name = d.ItemTitle || d.PromotionName || d.ModelNM || '';
            const p = parseFloat(d.ItemPrice || d.RetailPrice || 0) || 0;
            if (p > 0) unnamed[i].curPrice = p;   // 0은 "조회 실패"로 보고 기존값 보존(덮어쓰지 않음)
            unnamed[i].brand    = d.BrandName || d.BrandNM || unnamed[i].brand || '';
            { const q = _pickQty(d); if (q !== null) unnamed[i].qty = q; }  // ★ 재고 보완
            // BrandNo(브랜드 번호) 캡처 — 이름이 없으면 SearchBrand로 후속 매칭
            unnamed[i].brandNo  = String(d.BrandNo || d.BrandNM_NO || d.M_B_NO || '').trim();
          }
        }
      } catch { /* skip */ }
      if (i % 5 === 4) await new Promise(r => setTimeout(r, 80)); // 5개마다 80ms 쉼
    }

    // 아직 이름 없는 항목 → 플레이스홀더 (시트 머지 후 덮어쓸 예정)
    items.forEach(it => { if (!it.name) it.name = `상품코드 ${it.code}`; });

    // ⭐ 2026-07-30: QSM↔시트 드리프트 리포트 (사장님 제안)
    //   "전체 동기화 누르면 QSM·시트값을 비교해서 달라진 점을 팝업으로 보고하고, 확인 후 진행"
    //   이 함수는 이미 QSM에서 실제 가격/재고/상태를 긁어와(seller.qoo10.jp 스크래핑+API) 시트에
    //   덮어쓰고 있었는데, 지금까진 "달라졌다"는 사실 자체를 안 보여주고 조용히 덮어쓰기만 했음.
    //   allProducts(직전 세션·시트 상태)와 items(방금 QSM에서 새로 읽은 값)를 상품코드로 대조해
    //   가격/재고/상태(판매중지 등) 중 하나라도 다르면 리포트 후 확인받는다. [취소]하면 이번
    //   동기화 자체를 중단 — allProducts·시트 어느 쪽도 안 건드림(반쯤 반영된 상태 방지).
    const REV_STATUS = Object.fromEntries(Object.entries(STATUS_CODE).map(([k, v]) => [v, k]));
    const priorMap = new Map(allProducts.map(p => [p.code, p]));

    // ⚠️ 2026-08-09: 스크래핑도 GetItemDetailInfo도 둘 다 실패해 curPrice가 여전히 0인 항목은
    //   "QSM에 정말 가격이 없다"가 아니라 "이번 동기화에서 조회 자체가 실패했다"일 가능성이
    //   훨씬 크다(신규 미등록 상품이면 애초에 prior가 없어 여기 안 걸림). 직전 세션에 알고 있던
    //   값이 있으면 0으로 덮어쓰지 않고 보존 — 안 그러면 화면 판매가 칸이 빈칸+회색
    //   placeholder(추천가)로 보여 "가격이 사라졌다"는 오인을 만든다(사장님 실사례: QSM에서
    //   직접 가격 수정 후 전체동기화 눌렀더니 판매가가 회색으로 흐리게 보이고 안 채워짐).
    let _priceFetchFailN = 0;
    items.forEach(it => {
      if (!it.curPrice) {
        const prior = priorMap.get(it.code);
        if (prior && +prior.curPrice > 0) { it.curPrice = +prior.curPrice; _priceFetchFailN++; }
      }
    });
    if (_priceFetchFailN > 0) {
      log(`⚠️ 판매가 조회 실패 ${_priceFetchFailN}건 — 0으로 덮어쓰지 않고 직전 값 유지(QSM에서 최근 직접 수정했다면 화면에 그 값이 아직 안 보일 수 있음, 다시 동기화하거나 개별 새로고침 필요)`, 'warn');
    }

    const diffs = [];
    items.forEach(it => {
      const prior = priorMap.get(it.code);
      if (!prior) return;  // 신규 상품(직전에 없던)은 비교 대상 아님
      const priorPrice = +prior.curPrice || 0, newPrice = +it.curPrice || 0;
      const priorQty = (prior.qty === undefined || prior.qty === null || prior.qty === '') ? null : +prior.qty;
      const newQty   = (it.qty    === undefined || it.qty    === null || it.qty    === '') ? null : +it.qty;
      const priorStatus = prior.status || '', newStatus = it.status || '';
      const priceDiff  = priorPrice > 0 && newPrice > 0 && priorPrice !== newPrice;
      const qtyDiff    = priorQty !== null && newQty !== null && priorQty !== newQty;
      const statusDiff = priorStatus && newStatus && priorStatus !== newStatus;
      if (priceDiff || qtyDiff || statusDiff) {
        diffs.push({ it, priorPrice, newPrice, priorQty, newQty, priorStatus, newStatus, priceDiff, qtyDiff, statusDiff });
      }
    });
    if (diffs.length) {
      hideOv();  // 브라우저 네이티브 confirm() 뒤에 오버레이가 깔려 있으면 안 보이므로 먼저 숨김
      const lines = diffs.slice(0, 15).map(d => {
        const parts = [];
        if (d.priceDiff)  parts.push(`가격 ¥${d.priorPrice.toLocaleString()}→¥${d.newPrice.toLocaleString()}`);
        if (d.qtyDiff)    parts.push(`재고 ${d.priorQty}→${d.newQty}`);
        if (d.statusDiff) parts.push(`상태 ${REV_STATUS[d.priorStatus] || d.priorStatus}→${REV_STATUS[d.newStatus] || d.newStatus}`);
        return `• ${String(d.it.name || d.it.code).slice(0, 22)} (${d.it.code}): ${parts.join(' / ')}`;
      }).join('\n');
      const more = diffs.length > 15 ? `\n…외 ${diffs.length - 15}개` : '';
      const proceed = confirm(
        `⚠️ QSM과 시트 값이 다른 상품 ${diffs.length}개 발견\n` +
        `(QSM에서 직접 수정되었거나 주문 등으로 상태가 바뀐 것으로 보입니다)\n\n${lines}${more}\n\n` +
        `[확인] QSM의 최신 값을 그대로 반영하고 계속 진행\n[취소] 이번 동기화 중단(시트·화면 변경 없음 — QSM 확인 후 다시 시도)`
      );
      if (!proceed) {
        toast('동기화를 취소했습니다 (시트·화면 변경 없음)', 'info');
        log(`🔒 QSM↔시트 드리프트 ${diffs.length}건 발견 — 사용자가 동기화 취소`, 'warn');
        return { aborted: true, diffs };
      }
      log(`⚠️ QSM↔시트 드리프트 ${diffs.length}건 — 사용자 확인 후 QSM 최신값으로 계속 진행`, 'warn');
      showOv('QSM 최신값 반영 중...', '계속 진행', 96);
    }

    allProducts = items;
    await _saveLocalCache();

    // 마진계산기ver3 자동 매칭 (있는 경우만 — 없어도 정상)
    if (_webhookUrl) {
      setOv('마진계산기 매칭 시도 중... (선택)', 78);
      try {
        const mcRes = await postToWebhook('LENS_LOAD_MARGIN_CALC');
        if (mcRes.ok && mcRes.rows?.length > 1) {
          _mcRows   = mcRes.rows;
          _mcHeader = mcRes.rows[0].map(c => String(c||'').trim());
          const matched = autoApplyMarginCalcSilent(items, mcRes.rows);
          if (matched > 0) log(`마진계산기 자동 매칭: ${matched}개`, 'ok');
        }
        // 시트가 없거나 비어있어도 조용히 패스 (대부분 사용자에게 정상)
      } catch(e) {
        // 콘솔에만 기록
        console.log('[QLens] 마진계산기ver3 시트 없음 — 직접 입력 모드로 진행');
      }
    }

    // 시트가 연결되어 있으면 자동으로 시트 데이터 머지 + 신규 상품 자동 저장
    if (_webhookUrl) {
      setOv('시트 데이터 머지 중...', 85);
      try { await loadFromSheet(); } catch {}

      // ★ 시트에 없는 상품은 자동으로 저장 (사용자 편의)
      setOv('신규 상품 시트에 자동 저장 중...', 92);
      try {
        await saveToSheet();
        log('💡 신규 상품이 📦 상품관리 시트에 자동 저장되었습니다. 소싱가/배대지비용을 입력하면 마진이 자동 계산됩니다.', 'ok');
      } catch(e) {
        log('자동 시트 저장 실패: ' + e.message, 'warn');
      }
    }

    applyFilter(); updateSummary();
    toast(`✅ 상품 ${items.length}개 로드${_webhookUrl ? ' + 시트 동기화' : ''}`, 'ok');
    log(`총 ${items.length}개 로드 완료`, 'ok');

    // ★ v1.9.11: 기획세트 자동 로드
    if (_webhookUrl) {
      setOv('기획세트 구성품 로드 중...', 93);
      try { await loadBundlesFromSheet(); applyFilter(); } catch(e) { log('번들 로드 실패: ' + e.message, 'warn'); }
    }

    // ★ 자동 배송비 동기화 (v1.9.8) — 사용자가 버튼 안 눌러도 자동 실행
    // 단, 상품이 너무 많으면 시간이 오래 걸리니 사용자 동의 필요
    if (items.length > 0 && items.length <= 100) {
      // 100개 이하면 자동 실행 (15초 이내)
      setOv('고객배송비 자동 동기화 중...', 95);
      try { await syncCustomerShipFees(true); } catch(e) { log('배송비 자동 동기화 실패: ' + e.message, 'warn'); }
    } else if (items.length > 100) {
      // 100개 초과시 안내만 (수동 실행 권유)
      log(`💡 ${items.length}개 상품 → [📮 배송비 동기화] 버튼을 눌러 고객배송비를 일괄 가져오세요 (약 ${Math.ceil(items.length*0.15)}초)`, 'info');
    }
    return { aborted: false };
  } catch (e) {
    toast('❌ ' + e.message, 'err');
    log('로드 실패: ' + e.message, 'err');
    console.error(e);
  } finally { hideOv(); }
}

/* ══════════════════════════════════════════════════════
   테이블 필터링 + 렌더링
══════════════════════════════════════════════════════ */
function applyFilter() {
  const q  = document.getElementById('searchInput').value.toLowerCase();
  const sf = document.getElementById('statusFilter').value;
  const xf = document.getElementById('srcFilter').value;
  const bf = document.getElementById('brandFilter')?.value || 'all';   // ★ 브랜드 필터
  const mf = document.getElementById('marginFilter')?.value || 'all';
  const tf = document.getElementById('typeFilter')?.value || 'all';
  const r  = getRates();

  // ⚠️ 마진율 계산 — renderTable 계산식과 동일해야 함
  const calcMargin = (it) => {
    if (!it.sourcePrice || it.sourcePrice <= 0) return null;
    const effShipFeeJpy = it.realShipFee > 0 ? shipKrwToJpy(it.realShipFee) : (it.shipFee || 0);
    const base  = it.basePrice || calcBasePrice(it.sourcePrice, effShipFeeJpy, it.marginRate, rateFor(it, r), it.customerShipJpy, it.realPackFee || 0, it.carrier);
    const modePrice = currentMode === 'normal'  ? base
                    : currentMode === 'megapon' ? calcMegaponPrice(base, r)
                    : calcMegawariPrice(base, r);
    const event = it.curPrice > 0 ? it.curPrice : modePrice;
    if (event <= 0) return null;
    return calcEventMarginPct(it.sourcePrice, effShipFeeJpy, it.customerShipJpy, event, currentMode, rateFor(it, r), it.realPackFee || 0, it.carrier);
  };

  filtered = allProducts.filter(it => {
    // 검색어 — 한국어 상품명(sellerCode), 일본어, QSM코드, URL, 브랜드 전체에서 검색
    if (q && !(
      it.name?.toLowerCase().includes(q) ||
      it.sellerCode?.toLowerCase().includes(q) ||
      it.brand?.toLowerCase().includes(q) ||
      it.code.includes(q) ||
      (it.sourceUrl||'').toLowerCase().includes(q)
    )) return false;
    // 상태
    if (sf !== 'all' && it.status !== sf) return false;
    // ★ v1.9.11: 상품 유형 (단품/기획)
    if (tf !== 'all') {
      const isBundle = it.itemType === 'bundle' || (_bundlesMap[it.code] && _bundlesMap[it.code].length > 0);
      if (tf === 'bundle' && !isBundle) return false;
      if (tf === 'single' && isBundle) return false;
    }
    // 소싱처 (URL/이름으로 판단)
    if (xf !== 'all') {
      const site = detectSourcingSite(it);
      if (site !== xf) return false;
    }
    // ★ 브랜드 필터 — 선택한 브랜드만 표시 ('none' = 브랜드 미입력 행)
    if (bf !== 'all') {
      const b = (it.brand || '').trim();
      if (bf === 'none') { if (b) return false; }
      else if (b !== bf) return false;
    }
    // 마진 상태
    if (mf !== 'all') {
      const m = calcMargin(it);
      if (mf === 'empty') {
        if (it.sourcePrice > 0) return false;
      } else if (m === null) {
        return false;  // 마진 계산 불가 행은 마진 필터에서 제외
      } else {
        if (mf === 'loss' && m >= 0) return false;
        if (mf === 'low'  && (m < 0 || m >= 5)) return false;
        if (mf === 'mid'  && (m < 5 || m >= 20)) return false;
        if (mf === 'high' && m < 20) return false;
      }
    }
    return true;
  });

  // 소싱처 드롭다운 자동 채우기 (실제 데이터 기반)
  updateSourcingSiteFilter();
  // ★ 브랜드 드롭다운 자동 채우기
  updateBrandFilter();

  document.getElementById('tbCount').textContent = filtered.length + '개';
  page = 1;
  renderTable();
}

/* ── 소싱 URL → 소싱처 이름 매핑 ─────────────────────────────── */
function detectSourcingSite(it) {
  const url = (it.sourceUrl || '').toLowerCase();
  if (!url) return 'none';
  if (url.includes('oliveyoung'))            return '올리브영';
  if (url.includes('smartstore.naver') || url.includes('brand.naver') || url.includes('search.shopping.naver')) return '네이버';
  if (url.includes('coupang'))               return '쿠팡';
  if (url.includes('musinsa'))               return '무신사';
  if (url.includes('kurly') || url.includes('kakaomakers')) return '컬리';
  if (url.includes('daiso'))                 return '다이소';
  if (url.includes('11st'))                  return '11번가';
  if (url.includes('gmarket'))               return 'G마켓';
  if (url.includes('themedicube') || url.includes('vt-cosmetics') || url.includes('anua')) return '브랜드 공식몰';
  return '기타';
}

// ★ 표준 소싱코드 생성 — [브랜드]_[플랫폼약어]_[상품ID]
//   ⚠️ 데이터 보호: 한국어 상품명(p.sellerCode)과 완전 무관한 별도 필드(p.sourceCode) 전용.
//      매칭 Primary Key는 여전히 ItemCode(p.code). 이 코드는 표기/추적용일 뿐 매칭키 아님.
function generateSourceCode(brand, url) {
  if (!url) return '';
  let host = '';
  try { host = new URL(url).hostname.replace('www.', '').toLowerCase(); } catch { return ''; }
  const plat =
      host.includes('oliveyoung')                       ? 'OY'
    : host.includes('coupang')                          ? 'CP'
    : host.includes('naver')                            ? 'NV'
    : host.includes('musinsa')                          ? 'MS'
    : (host.includes('kurly') || host.includes('kakaomakers')) ? 'KL'
    : host.includes('daiso')                            ? 'DS'
    : host.includes('11st')                             ? '11'
    : host.includes('gmarket')                          ? 'GM'
    : 'ETC';
  // 플랫폼별 상품 고유 ID 추출 (우선 패턴 → 폴백: 최장 숫자열)
  let id = '';
  const m =
      url.match(/goodsNo=([A-Za-z0-9]+)/i)   // 올리브영
   || url.match(/\/vp\/products\/(\d+)/i)    // 쿠팡
   || url.match(/\/products\/(\d+)/i)        // 네이버 스마트스토어
   || url.match(/itemId=(\d+)/i)
   || url.match(/no=(\d+)/i);
  if (m) id = m[1];
  if (!id) { const d = url.match(/(\d{6,})/); if (d) id = d[1]; }  // 폴백: 6자리+ 숫자
  if (!id) return '';
  // 브랜드 토큰 정규화 (공백·구분자 제거, 최대 12자) — 없으면 NB(No Brand)
  const brandTok = String(brand || '').trim().replace(/[\s/_]+/g, '').slice(0, 12) || 'NB';
  return `${brandTok}_${plat}_${id}`;
}

/* ── 소싱처 드롭다운 옵션 자동 채우기 ────────────────────────── */
function updateSourcingSiteFilter() {
  const sel = document.getElementById('srcFilter');
  if (!sel) return;
  const current = sel.value;
  // 실제 사용 중인 소싱처만 추출
  const counts = {};
  allProducts.forEach(it => {
    const site = detectSourcingSite(it);
    if (site === 'none') return;
    counts[site] = (counts[site] || 0) + 1;
  });
  const sortedSites = Object.entries(counts).sort((a,b) => b[1] - a[1]);
  const noneCount = allProducts.filter(it => detectSourcingSite(it) === 'none').length;

  let html = '<option value="all">🛒 소싱처 전체</option>';
  sortedSites.forEach(([site, n]) => {
    html += `<option value="${site}">${site} (${n})</option>`;
  });
  if (noneCount > 0) {
    html += `<option value="none">⚪ 미지정 (${noneCount})</option>`;
  }
  // 옵션이 바뀌었을 때만 갱신 (성능)
  if (sel.innerHTML !== html) {
    sel.innerHTML = html;
    if ([...sel.options].some(o => o.value === current)) sel.value = current;
  }
}

/* ── 브랜드 드롭다운 옵션 자동 채우기 ────────────────────────── */
function updateBrandFilter() {
  const sel = document.getElementById('brandFilter');
  if (!sel) return;
  const current = sel.value;
  // 실제 데이터의 브랜드별 개수 집계
  const counts = {};
  let noneCount = 0;
  allProducts.forEach(it => {
    const b = (it.brand || '').trim();
    if (!b) { noneCount++; return; }
    counts[b] = (counts[b] || 0) + 1;
  });
  // 이름 가나다/오십음 순 정렬 (브랜드 찾기 쉽게)
  const sorted = Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0], 'ja'));

  let html = `<option value="all">🏷️ 브랜드 전체 (${allProducts.length})</option>`;
  sorted.forEach(([brand, n]) => {
    html += `<option value="${brand.replace(/"/g, '&quot;')}">${brand} (${n})</option>`;
  });
  if (noneCount > 0) {
    html += `<option value="none">⚪ 브랜드 없음 (${noneCount})</option>`;
  }
  // 옵션이 바뀌었을 때만 갱신 (성능)
  if (sel.innerHTML !== html) {
    sel.innerHTML = html;
    if ([...sel.options].some(o => o.value === current)) sel.value = current;
  }
}

/* ══════════════════════════════════════════════════════
   행 계산 셀 부분 갱신 — 입력 변경 시 DOM 직접 업데이트
   (전체 재렌더 없이 계산 결과만 갱신)
══════════════════════════════════════════════════════ */
function rerenderRowCells(it, tr, r) {
  if (!it || !tr) return;
  if (!r) r = getRates();  // fallback
  const ri = rateFor(it, r);  // ★ v1.9.29: 상품별 수수료율 반영

  // ★ v1.9.4: 실측배송비(AE열)가 확인된 적 있으면 it.shipFee(무게×요율표 추정치/입력값)보다
  //   우선한다 — 배송비도 상품관리 자체의 "예상" 화면이라, 실측과 갭이 있으면 안 된다는
  //   사장님 요청과 동일한 원칙을 대시보드뿐 아니라 여기에도 적용.
  const effShipFeeJpy = it.realShipFee > 0 ? shipKrwToJpy(it.realShipFee) : (it.shipFee || 0);

  const base     = calcBasePrice(it.sourcePrice, effShipFeeJpy, it.marginRate, ri, it.customerShipJpy, it.realPackFee || 0, it.carrier);
  const recPrice = calcBasePrice(it.sourcePrice, effShipFeeJpy, ri.marginRate, ri, it.customerShipJpy, it.realPackFee || 0, it.carrier);

  const modePrice = currentMode === 'normal'  ? base
                  : currentMode === 'megapon' ? calcMegaponPrice(base, ri)
                  : calcMegawariPrice(base, ri);
  const event    = it.curPrice > 0 ? it.curPrice : modePrice;

  // ★ 배송비: it.shipFee는 ¥ 단위 (국제배송비 셀러부담)
  const shipFeeJpy   = effShipFeeJpy || r.shipFeeJpy || 0;
  const custShipJpy  = it.customerShipJpy || 0;

  // ★ 총판매액 = 판매가¥ + 고객배송비¥
  const totalSaleJpy = event > 0 ? event + custShipJpy : 0;

  // ★ 국제배송비: 입력값 우선, 없으면 무게×배송사 요율 (renderTable과 동일 기준)
  const weightedShip   = it.weight > 0 ? calcShipFromWeight(it.weight, it.carrier) : shipFeeJpy;
  const actualShipJpy  = shipFeeJpy > 0 ? shipFeeJpy : weightedShip;

  // ★ 비용 표시 — 정본 QM 위임 (수수료는 총원가에 넣지 않는다)
  const cc           = costCardJpy(it, r, ri, actualShipJpy, custShipJpy, event);
  const totalCostJpy = cc.totalCostJpy;
  const vatRefJpy    = cc.vatRefJpy;
  // ★ v1.9.29: 이익·마진율을 통합 함수로 동시 산출 (두 컬럼 영구 일치, 상품별 수수료율)
  const _econ        = calcEventEconomics(it.sourcePrice, actualShipJpy, custShipJpy, event, currentMode, ri, it.realPackFee || 0, it.carrier);
  const profitJpy    = _econ.profitJpy || 0;
  const marginPct    = _econ.marginPct;

  const isLoss = marginPct !== null && marginPct < 0;
  const isLow  = marginPct !== null && marginPct >= 0 && marginPct < 5;
  const isHigh = marginPct !== null && marginPct >= 20;
  tr.classList.remove('margin-loss', 'margin-low', 'margin-high');
  if (isLoss) tr.classList.add('margin-loss');
  else if (isLow) tr.classList.add('margin-low');
  else if (isHigh) tr.classList.add('margin-high');

  // ① 무게 셀
  const shipAutoEl = tr.querySelector('.ship-auto');
  if (shipAutoEl && weightedShip > 0) {
    shipAutoEl.textContent = `≈¥${Math.round(weightedShip).toLocaleString()}`;
    shipAutoEl.className   = 'ship-auto';
  }

  // ② 총비용 내역 (hover)
  const costEl = tr.querySelector('.cost-breakdown');
  if (costEl) costEl.innerHTML = costCardHtml(cc, ri);

  // ③ ★ v1.9.29: 총비용 메인·원화 + 툴팁 + 추천가 힌트 + placeholder 실시간 갱신
  //    (기존엔 cost-breakdown(hover)만 갱신해서 소싱가 변경 시 총비용·추천가가 안 바뀌던 버그)
  const costMainEl = tr.querySelector('.cost-main');
  if (costMainEl) costMainEl.textContent = totalCostJpy > 0 ? `¥${Math.round(totalCostJpy).toLocaleString()}` : '-';
  const costKrwEl = tr.querySelector('.cost-krw');
  if (costKrwEl) costKrwEl.innerHTML = `₩${cc.totalCostKrw.toLocaleString()} <span style="opacity:.5">↑hover</span>`;
  const costCellEl = tr.querySelector('.cost-cell');
  if (costCellEl) costCellEl.title = costCardTooltip(cc, ri, it.sourcePrice);

  // QSM 판매가 — 사용자 입력값(input)은 보존, 추천가 힌트와 placeholder만 갱신
  const recHintEl = tr.querySelector('.rec-hint');
  if (recHintEl) {
    recHintEl.style.color = it.curPrice > 0 ? 'var(--text3)' : 'var(--orange)';
    recHintEl.textContent = (it.curPrice > 0 && recPrice > 0 && Math.abs(recPrice - it.curPrice) > 50)
      ? `추천 ¥${recPrice.toLocaleString()}`
      : (!it.curPrice && event > 0) ? `추천 ¥${event.toLocaleString()}` : '';
  }
  const qsmInput = tr.querySelector('.qsm-price-input');
  if (qsmInput && document.activeElement !== qsmInput) qsmInput.placeholder = String(event || '0');

  // ④ 총판매액 = 판매가 + 고객배송비
  const revEl = tr.querySelector('.revenue-cell');
  if (revEl) revEl.innerHTML = `
    <div class="rev-num">${totalSaleJpy > 0 ? '¥'+Math.round(totalSaleJpy).toLocaleString() : '-'}</div>
    ${totalSaleJpy > 0 && custShipJpy > 0 ? `<div style="font-size:9px;color:var(--orange)">판매¥${event.toLocaleString()}+배송¥${custShipJpy.toLocaleString()}</div>` : ''}
    ${totalSaleJpy > 0 ? `<div class="vat-small">VAT환급 ¥${Math.round(vatRefJpy).toLocaleString()}</div>` : ''}`;

  // ⑤ 이익
  const profEl = tr.querySelector('.profit-num');
  if (profEl) {
    profEl.className = `profit-num ${profitJpy >= 0 ? 'pos' : 'neg'}`;
    profEl.textContent = totalSaleJpy > 0 ? (profitJpy >= 0 ? '+¥' : '-¥') + Math.abs(Math.round(profitJpy)).toLocaleString() : '-';
  }

  // ⑥ 마진율 배지 (이벤트 모드 표시)
  const badgeEl = tr.querySelector('.margin-badge');
  if (badgeEl && marginPct !== null) {
    const cls = isLoss ? 'mbadge-loss' : isLow ? 'mbadge-low' : isHigh ? 'mbadge-high' : 'mbadge-ok';
    const lbl = isLoss ? '역마진' : isLow ? '저마진' : isHigh ? '고마진' : '';
    const modeTag = currentMode === 'megapon' ? '<span style="font-size:8.5px;opacity:.85;margin-left:3px;padding:1px 4px;background:rgba(61,158,255,.2);border-radius:3px;font-weight:700">MP</span>'
                  : currentMode === 'megawari' ? '<span style="font-size:8.5px;opacity:.85;margin-left:3px;padding:1px 4px;background:rgba(255,59,59,.2);border-radius:3px;font-weight:700">MW</span>' : '';
    badgeEl.className = `margin-badge ${cls}`;
    badgeEl.innerHTML = `${lbl ? lbl+' ' : ''}${marginPct.toFixed(1)}%${modeTag}`;
  }

  // ⑦ 추천가 컬럼은 v1.9.1에서 제거됨 (QSM 판매가 아래에 추천가 표시되므로 중복)

  // ⑧ 마진율 입력 라벨
  const marginLabelEl = tr.querySelector('.margin-rate-label');
  if (marginLabelEl) {
    marginLabelEl.innerHTML = it.marginRate > 0
      ? `<span style="color:var(--blue);font-weight:700">개별 ${it.marginRate}%</span>`
      : `<span style="color:var(--text3)">기본 ${r.marginRate}% 적용</span>`;
  }
}

function renderTable() {
  const r    = getRates();
  const tp   = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const sl   = filtered.slice((page-1)*PER_PAGE, page*PER_PAGE);
  const tbody = document.getElementById('mainTbody');

  if (!sl.length) {
    tbody.innerHTML = `<tr class="tbl-empty-row"><td colspan="14">
      <div class="tbl-empty-icon">📭</div>
      ${allProducts.length ? `
        <div style="font-weight:700;color:var(--text);margin-bottom:6px">검색 결과 없음</div>
        <div style="color:var(--text2);font-size:12px">필터를 해제하거나 검색어를 변경해보세요</div>
      ` : `
        <div style="font-weight:700;color:var(--text);font-size:14px;margin-bottom:10px">시작하려면 상품 데이터를 불러오세요</div>
        <!-- ⚠️ 실제로 화면에 보이는 버튼 이름만 적을 것.
             "QSM 상품 불러오기"·"시트 불러오기"는 v5.12.0 상단 단순화 때 숨겨졌고
             다시 보이게 하는 코드가 없다 → 없는 버튼을 안내하고 있었음(2026-08-03).
             둘의 기능은 "🔄 전체 동기화" 하나로 합쳐졌다. -->
        <div style="display:flex;flex-direction:column;gap:8px;max-width:500px;margin:0 auto 8px;font-size:12px;color:var(--text2);text-align:left;line-height:1.7">
          <div><b style="color:var(--blue)">①</b> 상단 <b>"🔄 전체 동기화"</b> 클릭 — QSM 상품 목록 + 브랜드명 + 배송비를 한 번에 가져와 시트에 저장</div>
          <div><b style="color:var(--blue)">②</b> 큐토로 스캔한 상품은 — 등록 시 자동으로 여기에 들어옵니다</div>
        </div>
        <div style="margin-top:10px;font-size:11px;color:var(--text3)">
          💡 소싱가·배송비만 입력하면 마진/추천가가 자동 계산됩니다
        </div>
      `}
    </td></tr>`;
    document.getElementById('pagination').style.display = 'none';
    return;
  }

  // 헤더 모드 라벨 (추천가 헤더는 항상 고정)
  const modeLbl = { normal:'평상시가(¥)', megapon:'🟦 메가포가', megawari:'🟥 메가와리가' };
  const thEvt = document.getElementById('thEventPrice');
  if (thEvt) thEvt.textContent = modeLbl[currentMode];

  tbody.innerHTML = sl.map(it => {
    const ri       = rateFor(it, r);  // ★ v1.9.29: 상품별 수수료율 반영
    // ★ v1.9.4: 실측배송비(AE열) 우선 — 상품관리 화면도 "예상"이라 실측과 갭이 없어야 한다.
    const effShipFeeJpy = it.realShipFee > 0 ? shipKrwToJpy(it.realShipFee) : (it.shipFee || 0);
    const base     = it.basePrice || calcBasePrice(it.sourcePrice, effShipFeeJpy, it.marginRate, ri, it.customerShipJpy, it.realPackFee || 0, it.carrier);
    const recPrice = calcBasePrice(it.sourcePrice, effShipFeeJpy, ri.marginRate, ri, it.customerShipJpy, it.realPackFee || 0, it.carrier);
    // ⚠️ event(마진 계산용 판매가) — 현재 QSM 등록가 우선
    const modePrice = currentMode === 'normal'  ? base
                    : currentMode === 'megapon' ? calcMegaponPrice(base, ri)
                    : calcMegawariPrice(base, ri);
    const event    = it.curPrice > 0 ? it.curPrice : modePrice;
    const chk  = _checked.has(it.code);
    const dirty = _dirty.has(it.code);

    const qooUrl = it.code ? `https://www.qoo10.jp/g/${it.code}` : '#';
    const srcHost = it.sourceUrl ? (() => { try { return new URL(it.sourceUrl).hostname.replace('www.',''); } catch { return ''; } })() : '';
    const siteTag = srcHost.includes('oliveyoung') ? '🌿 올리브영'
                  : srcHost.includes('naver')  ? '🟢 네이버'
                  : srcHost.includes('coupang') ? '🛒 쿠팡'
                  : srcHost.includes('kurly')  ? '🟣 마켓컬리'
                  : srcHost ? `🔗 ${srcHost}` : '';

    // ★ 배송비 단위: ¥(엔화)
    const shipFeeJpy   = effShipFeeJpy || r.shipFeeJpy || 0;
    const custShipJpy  = it.customerShipJpy || 0;

    // 무게 기반 예상 배송비(¥) — 요율표 기반
    const weightedShip = it.weight > 0 ? calcShipFromWeight(it.weight, it.carrier) : shipFeeJpy;
    const actualShipJpy = shipFeeJpy > 0 ? shipFeeJpy : weightedShip;

    // ★ 총판매액(¥) = 판매가¥ + 고객배송비¥
    const totalSaleJpy = event > 0 ? event + custShipJpy : 0;

    // ★ 비용 표시 — 정본 QM 위임 (수수료는 총원가에 넣지 않는다)
    const cc           = costCardJpy(it, r, ri, actualShipJpy, custShipJpy, event);
    const totalCostJpy = cc.totalCostJpy;
    const vatRefJpy    = cc.vatRefJpy;

    // ★ v1.9.29: 이익·마진율을 통합 함수로 동시 산출 (두 컬럼 영구 일치, 상품별 수수료율)
    const _econ       = calcEventEconomics(it.sourcePrice, actualShipJpy, custShipJpy, event, currentMode, ri, it.realPackFee || 0, it.carrier);
    const marginPct    = _econ.marginPct;
    // ⭐ 2026-07-27: 소싱가 미입력이면 calcEventEconomics가 profitJpy:null을 준다(계산 불가란 뜻).
    //   예전엔 여기서 바로 || 0으로 뭉개서 "이익 +¥0"으로 보였는데, 이건 실제 이익이 0이 아니라
    //   "계산 자체를 안 했다"는 뜻이라 사장님이 헷갈려했음(사장님 지적: "마진율이라는 게 없어서
    //   계산이 바로바로 안되는데"). null 여부를 따로 남겨서 이익 칸에도 "소싱가 필요"로 표시.
    const profitJpyRaw = _econ.profitJpy;
    const profitJpy    = profitJpyRaw || 0;
    const noCostData   = it.sourcePrice <= 0;   // 소싱가 미입력 — 마진 계산 자체가 불가능한 상태

    const isLoss = marginPct !== null && marginPct < 0;
    const isLow  = marginPct !== null && marginPct >= 0 && marginPct < 5;
    const isHigh = marginPct !== null && marginPct >= 20;
    const marginRowCls = isLoss ? 'margin-loss' : isLow ? 'margin-low' : isHigh ? 'margin-high' : '';
    const fromQ10Cls   = it._fromQ10 ? 'from-q10' : '';

    let marginBadge = '';
    if (marginPct !== null) {
      const cls = isLoss ? 'mbadge-loss' : isLow ? 'mbadge-low' : isHigh ? 'mbadge-high' : 'mbadge-ok';
      const lbl = isLoss ? '역마진' : isLow ? '저마진' : isHigh ? '고마진' : '';
      const modeTag = currentMode === 'megapon' ? '<span style="font-size:8.5px;opacity:.85;margin-left:3px;padding:1px 4px;background:rgba(61,158,255,.2);border-radius:3px;font-weight:700">MP</span>'
                    : currentMode === 'megawari' ? '<span style="font-size:8.5px;opacity:.85;margin-left:3px;padding:1px 4px;background:rgba(255,59,59,.2);border-radius:3px;font-weight:700">MW</span>' : '';
      marginBadge = `<span class="margin-badge ${cls}">${lbl ? lbl+' ' : ''}${marginPct.toFixed(1)}%${modeTag}</span>`;
    } else if (noCostData) {
      // ⭐ 2026-07-27: 빈 칸 대신 눈에 띄는 "소싱가 필요" 배지 — 조용히 빈칸으로 두면
      //   마진 계산이 안 된 상품인지, 그냥 마진이 0%인지 구분이 안 됐음.
      marginBadge = `<span class="margin-badge mbadge-unset" title="소싱가를 입력하면 마진율이 자동 계산됩니다">❔ 소싱가 필요</span>`;
    }

    const recDiff = recPrice > 0 && event > 0 ? recPrice - event : 0;
    const recDiffHtml = recDiff !== 0 ? `<div class="rec-diff ${recDiff > 0 ? 'up' : 'down'}">${recDiff > 0 ? '▲' : '▼'}¥${Math.abs(recDiff).toLocaleString()}</div>` : '';

    const stockQty = (it.qty === undefined || it.qty === null || it.qty === '') ? null : +it.qty;
    const isSoldOut = it.status === 'S2' && stockQty === 0;
    const sbadge = isSoldOut          ? '<span class="badge badge-soldout">품절</span>'
                 : it.status === 'S2' ? '<span class="badge badge-s2">판매</span>'
                 : it.status === 'S1' ? '<span class="badge badge-s1">중지</span>'
                 : it.status === 'S3' ? '<span class="badge badge-s3">단종</span>'
                 : '<span class="badge badge-s0">대기</span>';

    const carriers = [''].concat(QS.CANONICAL);   // 요율표에 실제로 있는 배송사만
    const carrierOpts = carriers.map(c =>
      `<option value="${c}" ${it.carrier === c ? 'selected':''}>${c || '— 선택 —'}</option>`).join('');
    const extraOpt = it.carrier && !carriers.includes(it.carrier)
      ? `<option value="${it.carrier}" selected>${it.carrier}</option>` : '';

    // 총비용 툴팁 — 정본 카드와 같은 값 (수수료는 총원가 밖)
    const costTooltip = costCardTooltip(cc, ri, it.sourcePrice)
      .replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const openDisabled = it.sourceUrl ? '' : 'disabled';

    // ★ 시트 X열 메모 — 있으면 상품명 아래에 표시 (시트에서 수기 입력한 메모가 화면에 보이게)
    const memoEsc = String(it.memo || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

    const isBundle = it.itemType === 'bundle' || (_bundlesMap[it.code] && _bundlesMap[it.code].length > 0);
    const componentCount = isBundle ? (_bundlesMap[it.code]?.length || it.componentCount || 0) : 0;
    const isExpanded = _expandedBundles.has(it.code);

    return `<tr draggable="true" class="${chk?'selected-row ':''}${dirty?'dirty-row ':''}${marginRowCls} ${fromQ10Cls} ${isBundle?'bundle-row ':''}${isExpanded?'bundle-expanded ':''}" data-code="${it.code}">
      <td class="td-check"><input type="checkbox" class="row-chk" data-code="${it.code}" ${chk?'checked':''}></td>
      <td class="td-product">
        ${it._fromQ10 ? '<span class="q10-badge">Q10 수신</span>' : ''}
        ${it.brand ? `<div class="brand-label">${it.brand}</div>` : '<div class="brand-none">· 브랜드 미지정</div>'}
        <div class="item-name">
          ${isBundle ? `<button class="bundle-toggle" data-code="${it.code}" title="${componentCount}개 구성품 ${isExpanded?'접기':'펼치기'}">${isExpanded?'▼':'▶'} <span class="bundle-badge">📦 ${componentCount}</span></button>` : ''}
          <a class="item-link" href="${qooUrl}" target="_blank"
             title="${(it.sellerCode || it.name || '').replace(/"/g, '&quot;')}${it.name && it.sellerCode && it.name !== it.sellerCode ? '\n[JP] ' + it.name.replace(/"/g, '&quot;') : ''}">${it.sellerCode || it.name || ''}</a>
          <button class="btn-edit-name" data-code="${it.code}" title="브랜드·상품명·수수료율 수정" style="margin-left:4px;padding:1px 5px;border-radius:4px;background:var(--bg3);border:1px solid var(--border);color:var(--text2);font-size:10px;cursor:pointer;vertical-align:middle">✏️</button>
          ${/^\d{9,10}$/.test(String(it.code||'')) ? `<button class="btn-detail-update" data-code="${it.code}" title="큐토로 보내 상세페이지를 새로 만들어 이 상품에 덮어쓰기 (프로모션 종료·단종 교체)" style="margin-left:3px;padding:1px 6px;border-radius:4px;background:rgba(255,122,47,.12);border:1px solid var(--orange);color:var(--orange);font-size:10px;cursor:pointer;vertical-align:middle">🔄 상세수정</button>` : ''}
        </div>
        <div class="item-code">
          <span class="item-code-num copy-code" title="QSM 상품코드 · 클릭하여 복사" style="cursor:pointer">${it.code}</span>
          ${isBundle ? '<span class="bundle-tag">기획세트</span>' : ''}
        </div>
        ${it.memo ? `<div class="item-memo" title="시트 X열 메모">📝 ${memoEsc}</div>` : ''}
      </td>
      <td class="td-center">
        ${siteTag ? `<div style="font-size:10.5px;font-weight:700;color:var(--blue-dk);margin-bottom:2px">${siteTag}</div>` : '<div style="font-size:10px;color:var(--text3);margin-bottom:2px">미설정</div>'}
        ${it.sourceCode ? `<div class="src-code" title="표준 소싱코드: 브랜드_플랫폼_상품ID (한국어 상품명과 무관한 추적용 코드)" style="font-size:9px;color:var(--text3);font-family:var(--mono);margin-bottom:2px;max-width:118px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:auto;margin-right:auto">${it.sourceCode}</div>` : ''}
        <div style="display:flex;align-items:center;justify-content:center;gap:3px">
          <button class="btn-edit-url" data-code="${it.code}" data-url="${(it.sourceUrl||'').replace(/"/g,'&quot;')}" title="${it.sourceUrl || '소싱URL 입력'}\n클릭하여 수정" style="padding:3px 7px;border-radius:5px;background:var(--bg3);border:1px solid var(--border);color:var(--text);font-size:11px;font-weight:600;cursor:pointer;display:flex;align-items:center;gap:3px">
            ${it.sourceUrl ? '✏️' : '➕'}<span style="font-size:10px">${it.sourceUrl ? '수정' : 'URL'}</span>
          </button>
          <button class="btn-open-url" data-url="${it.sourceUrl||''}" title="소싱페이지 열기 + 사이드패널. 처음 한 번만 새 탭이 열리고, 이후 다른 상품을 눌러도 그 탭이 재사용됩니다(탭이 쌓이지 않음). 큐렌즈를 '분할 보기'로 묶어두면 옆칸에서 바로 열립니다" ${openDisabled} style="padding:3px 7px;border-radius:5px;background:var(--blue-lt);border:1px solid var(--blue);color:var(--blue-dk);font-size:12px;font-weight:700;cursor:pointer;line-height:1">↗</button>
        </div>
      </td>
      <td class="td-right">
        <div style="display:flex;align-items:center;justify-content:flex-end;gap:2px">
          <span style="font-size:13px;color:var(--text2);font-weight:700">₩</span>
          <input type="number" class="inline-input" data-field="sourcePrice" data-code="${it.code}" value="${it.sourcePrice||''}" placeholder="0" step="100" style="width:78px;font-weight:700;text-align:right">
        </div>
        ${it.sourcePrice > 0 ? `<div class="conv-jpy">≈ ¥${Math.round(it.sourcePrice/r.exchangeRate).toLocaleString()}</div>` : ''}
      </td>
      <!-- ★ 무게: 미입력 시 QM.DEFAULTS.weightKg 로 계산됨 (placeholder에 표시) -->
      <td class="td-center">
        <div class="weight-cell">
          <div class="weight-input-row">
            <input type="number" class="inline-input" style="width:46px;text-align:center;padding:6px 4px" data-field="weight" data-code="${it.code}" value="${it.weight||''}" placeholder="${QM.DEFAULTS.weightKg}" step="0.1" min="0" max="30">
            <span class="weight-unit">kg</span>
          </div>
          ${weightedShip > 0 ? `<div class="ship-auto">≈¥${Math.round(weightedShip).toLocaleString()}</div>` : ''}
        </div>
      </td>
      <!-- 총비용(¥) — hover로 상세 내역 -->
      <td class="td-right cost-cell" style="cursor:help" title="${costTooltip}">
        <div class="cost-main" style="font-family:var(--mono);font-size:13.5px;font-weight:700;color:var(--text)">${totalCostJpy > 0 ? `¥${Math.round(totalCostJpy).toLocaleString()}` : '-'}</div>
        <div class="cost-breakdown" style="display:none">${costCardHtml(cc, ri)}</div>
        <div class="cost-krw" style="font-size:9.5px;color:var(--text3);margin-top:1px">₩${cc.totalCostKrw.toLocaleString()} <span style="opacity:.5">↑hover</span></div>
      </td>
      <!-- QSM 판매가(¥) — 인라인 편집 가능 (Enter로 QSM 즉시 반영) -->
      <td class="qsm-price-cell td-right">
        <div style="display:flex;align-items:center;justify-content:flex-end;gap:2px">
          <span style="font-size:13px;color:var(--text2);font-weight:700">¥</span>
          <input type="number" class="inline-input qsm-price-input" data-field="curPrice" data-code="${it.code}"
                 value="${it.curPrice || ''}" placeholder="${event || '0'}" step="10" min="0"
                 style="width:90px;text-align:right;font-weight:800;font-size:13px;padding:7px 5px"
                 title="판매가(¥) 입력 → Enter 또는 Tab/포커스해제 = QSM 즉시 반영(확인창 뜸). 실제 반영까지 확인 후 성공 표시됩니다.">
        </div>
        ${custShipJpy > 0 ? `<div class="qsm-ship-fee">+¥${custShipJpy.toLocaleString()} 고객배송</div>` : ''}
        <div class="rec-hint" style="font-size:9px;margin-top:1px;${it.curPrice > 0 ? 'color:var(--text3)' : 'color:var(--orange)'}">${
          it.curPrice > 0 && recPrice > 0 && Math.abs(recPrice - it.curPrice) > 50
            ? `추천 ¥${recPrice.toLocaleString()}`
            : (!it.curPrice && event > 0) ? `추천 ¥${event.toLocaleString()}` : ''
        }</div>
      </td>
      <td class="td-center">
        <select class="carrier-select" data-field="carrier" data-code="${it.code}">
          ${carrierOpts}${extraOpt}
        </select>
      </td>
      <!-- ★ 고객배송비(¥) — 배송 그룹 드롭다운(있으면) 또는 숫자 입력 -->
      <td class="td-right">
        ${_deliveryGroups.length ? `
          <select class="carrier-select cust-ship-select" data-code="${it.code}" style="width:100%;font-size:11px" title="QSM 배송 그룹 선택 → 확인창에서 [확인] 시 QSM에 즉시 반영 (실반영 확인까지 수행)">
            <option value="">— 배송비 —</option>
            ${_deliveryGroups.slice().sort((a,b)=>(+a.ShippingFee||0)-(+b.ShippingFee||0)).map(g => {
              const fee = Math.round(+g.ShippingFee||0);
              const isSel = (it.shippingNo && String(it.shippingNo) === String(g.ShippingNo))
                         || (!it.shippingNo && Math.round(+it.customerShipJpy||0) === fee);
              return `<option value="${g.ShippingNo}" data-fee="${fee}" ${isSel?'selected':''}>${fee===0?'무료':'¥'+fee.toLocaleString()} · ${(g.transcName||g.ShippingName||'').slice(0,8)}</option>`;
            }).join('')}
          </select>
        ` : `
          <div style="display:flex;align-items:center;justify-content:flex-end;gap:2px">
            <span style="font-size:13px;color:var(--text2);font-weight:700">¥</span>
            <input type="number" class="inline-input" data-field="customerShipJpy" data-code="${it.code}"
                   value="${it.customerShipJpy||''}" placeholder="0" step="10"
                   style="width:62px;font-weight:700;text-align:right"
                   title="고객배송비(¥). [🚚 배송비 조회]로 배송 그룹을 불러오면 드롭다운으로 선택 가능">
          </div>
        `}
      </td>
      <!-- ★ 총판매액(¥) = 판매가¥ + 고객배송비¥ -->
      <td class="td-right revenue-cell">
        <div class="rev-num">${totalSaleJpy > 0 ? `¥${Math.round(totalSaleJpy).toLocaleString()}` : '-'}</div>
        ${vatRefJpy > 0 ? `<div class="vat-small">VAT환급 ¥${Math.round(vatRefJpy).toLocaleString()}</div>` : ''}
      </td>
      <!-- 이익(¥) -->
      <td class="td-right">
        <div class="profit-num ${profitJpy >= 0 ? 'pos' : 'neg'}">${
          profitJpyRaw === null
            ? '<span style="color:var(--text3);font-weight:600;font-size:11px">소싱가 필요</span>'
            : (totalSaleJpy > 0 ? (profitJpy >= 0 ? '+¥' : '-¥') + Math.abs(Math.round(profitJpy)).toLocaleString() : '-')
        }</div>
      </td>
      <!-- ★ 마진율 — 현재 모드(평상시/메가포/메가와리) 기준 실제 마진율 + 상품별 수수료율 -->
      <td class="td-center">
        ${marginBadge}
      </td>
      <td class="td-center status-cell">
        ${sbadge}
        <div class="stock-edit ${isSoldOut ? 'zero' : ''}" data-code="${it.code}" title="재고수량 ${stockQty !== null ? stockQty : '미확인'} · 클릭하여 수정">📦 ${stockQty !== null ? stockQty.toLocaleString() : '–'}</div>
      </td>
      <td class="td-center">
        <div class="row-action-wrap">
          ${event > 0 && event !== it.curPrice
            ? `<button class="row-action-primary row-btn-apply" data-code="${it.code}" data-price="${event}" title="QSM에 ¥${event.toLocaleString()} 적용">
                 <span class="action-icon">●</span>
                 <span class="action-label">적용</span>
               </button>`
            : `<button class="row-action-primary disabled" disabled title="${it.curPrice > 0 ? '이미 적용된 가격' : '소싱가/마진을 입력하세요'}">
                 <span class="action-icon">○</span>
                 <span class="action-label">${it.curPrice > 0 ? '동일' : '대기'}</span>
               </button>`}
          <button class="row-action-more" data-code="${it.code}" title="더 보기">▼</button>
          <div class="row-action-menu" data-code="${it.code}">
            <button class="row-action-item row-btn-stock" data-code="${it.code}">
              <span class="mi">✏️</span> <span>가격/재고/종료일 수정</span>
            </button>
            ${!isBundle
              ? `<button class="row-action-item row-btn-convert-bundle" data-code="${it.code}" style="color:#a855f7">
                   <span class="mi">📦</span> <span>기획세트로 전환</span>
                 </button>`
              : `<button class="row-action-item row-btn-add-component" data-code="${it.code}" style="color:#3d9eff">
                   <span class="mi">➕</span> <span>구성품 추가</span>
                 </button>`}
            <div class="row-action-divider"></div>
            ${it.status === 'S2'
              ? `<button class="row-action-item warn row-btn-outofstock" data-code="${it.code}">
                   <span class="mi">📭</span> <span>품절 처리 (재고 0)</span>
                 </button>
                 <button class="row-action-item danger row-btn-discontinued" data-code="${it.code}">
                   <span class="mi">🚫</span> <span>단종 (거래폐지)</span>
                 </button>`
              : it.status === 'S3'
                ? `<button class="row-action-item ok row-btn-restock" data-code="${it.code}">
                     <span class="mi">📦</span> <span>재입고 (수량 설정)</span>
                   </button>`
                : `<button class="row-action-item ok row-btn-activate" data-code="${it.code}">
                     <span class="mi">✅</span> <span>활성화 (판매 재개)</span>
                   </button>
                   <button class="row-action-item ok row-btn-restock" data-code="${it.code}">
                     <span class="mi">📦</span> <span>재입고</span>
                   </button>
                   <button class="row-action-item danger row-btn-discontinued" data-code="${it.code}">
                     <span class="mi">🚫</span> <span>단종</span>
                   </button>`
            }
          </div>
        </div>
      </td>
    </tr>`;
  }).join('');

  // ★ v1.9.11: 펼쳐진 세트의 구성품 행을 부모 행 아래에 삽입
  _expandedBundles.forEach(code => {
    const parentTr = tbody.querySelector(`tr[data-code="${code}"].bundle-row`);
    if (!parentTr) return;
    const comps = _bundlesMap[code] || [];
    const childHtml = renderBundleChildRows(code, comps);
    parentTr.insertAdjacentHTML('afterend', childHtml);
  });

  // 번들 토글 클릭 이벤트
  tbody.querySelectorAll('.bundle-toggle').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const code = btn.dataset.code;
      if (_expandedBundles.has(code)) _expandedBundles.delete(code);
      else _expandedBundles.add(code);
      renderTable();  // 재렌더
    });
  });

  // 자식 행 액션 (편집/삭제/추가)
  tbody.querySelectorAll('.bundle-child-edit').forEach(btn => {
    btn.addEventListener('click', () => openBundleComponentEditor(btn.dataset.code, +btn.dataset.idx));
  });
  tbody.querySelectorAll('.bundle-child-delete').forEach(btn => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.code;
      const idx = +btn.dataset.idx;
      if (!confirm(`이 구성품을 삭제하시겠습니까?\n\n(자동으로 시트에 저장됩니다)`)) return;
      const comps = (_bundlesMap[code] || []).slice();
      comps.splice(idx, 1);
      const ok = await saveBundleToSheet(code, comps);
      if (ok) {
        toast('✅ 구성품 삭제 완료', 'ok');
        renderTable(); updateSummary();
      }
    });
  });
  tbody.querySelectorAll('.bundle-add-component').forEach(btn => {
    btn.addEventListener('click', () => openBundleComponentEditor(btn.dataset.code, -1));
  });
  tbody.querySelectorAll('.bundle-convert-single').forEach(btn => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.code;
      if (!confirm(`이 상품을 단품으로 변환합니다.\n\n구성품 정보는 모두 삭제됩니다. 계속하시겠습니까?`)) return;
      const ok = await deleteBundleFromSheet(code);
      if (ok) {
        _expandedBundles.delete(code);
        toast('✅ 단품으로 변환 완료', 'ok');
        renderTable(); updateSummary();
      }
    });
  });

  // ★ v1.9.12: 단품 → 기획세트로 전환 (드롭다운 메뉴)
  tbody.querySelectorAll('.row-btn-convert-bundle').forEach(btn => {
    btn.addEventListener('click', () => openBundleSetupModal(btn.dataset.code));
  });

  // ★ v1.9.12: 이미 세트인 상품에 구성품 추가 (드롭다운 메뉴)
  tbody.querySelectorAll('.row-btn-add-component').forEach(btn => {
    btn.addEventListener('click', () => {
      _expandedBundles.add(btn.dataset.code);
      renderTable();
      // 펼침 후 모달 열기
      setTimeout(() => openBundleComponentEditor(btn.dataset.code, -1), 100);
    });
  });

  // 페이지네이션
  const pg = document.getElementById('pagination');
  pg.style.display = tp > 1 ? 'flex' : 'none';
  document.getElementById('pgInfo').textContent = `${page} / ${tp}`;
  document.getElementById('pgPrev').disabled = page <= 1;
  document.getElementById('pgNext').disabled = page >= tp;

  // ★ v1.9.18 디버그: 컬럼 정합성 검증 (한 번만 출력)
  if (!window._tableColCheckDone) {
    window._tableColCheckDone = true;
    setTimeout(() => {
      const cols = document.querySelectorAll('#mainTable colgroup col').length;
      const headerTds = document.querySelectorAll('#mainTable thead th').length;
      const firstRow = document.querySelector('#mainTable tbody tr:not(.bundle-child-row):not(.bundle-child-footer):not(.bundle-child-empty):not(.tbl-empty-row)');
      const firstRowTds = firstRow ? firstRow.querySelectorAll('td').length : 0;
      console.log(`[QLens] 📐 컬럼 정합성: colgroup=${cols}, thead=${headerTds}, 첫 행 td=${firstRowTds}`);
      // 모든 부모 행 검증
      const allParentRows = document.querySelectorAll('#mainTable tbody tr:not(.bundle-child-row):not(.bundle-child-footer):not(.bundle-child-empty):not(.tbl-empty-row)');
      let badRows = 0;
      allParentRows.forEach(tr => {
        const tdCount = tr.querySelectorAll(':scope > td').length;
        if (tdCount !== cols) {
          badRows++;
          if (badRows < 5) console.warn(`[QLens] ⚠️ ${tr.dataset.code}: td=${tdCount} (예상 ${cols})`);
        }
      });
      if (badRows > 0) console.warn(`[QLens] ❌ ${badRows}개 행에서 td 수 불일치`);
      else console.log(`[QLens] ✅ 모든 ${allParentRows.length}개 부모 행 td 정합`);
    }, 200);
  }

  // 인라인 입력 이벤트
  tbody.querySelectorAll('.inline-input').forEach(inp => {
    // ★ focus 시점에 이전 값을 저장 (undo용)
    inp.addEventListener('focus', () => {
      inp.dataset.prevValue = inp.value;
    });

    inp.addEventListener('input', () => {
      const code = inp.dataset.code, field = inp.dataset.field;
      const it = allProducts.find(x => x.code === code);
      if (!it) return;
      const val = inp.type === 'number' ? (+inp.value || 0) : inp.value.trim();
      const oldVal = inp.dataset.prevValue !== undefined
        ? (inp.type === 'number' ? (+inp.dataset.prevValue || 0) : inp.dataset.prevValue)
        : it[field];

      // ★ Undo 기록 (값이 실제로 변했을 때만)
      if (oldVal !== val) {
        const labelMap = {
          sourcePrice: '소싱가(₩)', shipFee: '셀러배송비(¥)', curPrice: 'QSM판매가(¥)',
          customerShipJpy: '고객배송비(¥)',
          marginRate: '마진율(%)', weight: '무게(kg)', sourceUrl: '소싱URL',
          carrier: '배송사', memo: '메모', qFeeRate: '수수료율(%)'
        };
        pushUndo(code, field, oldVal, val, labelMap[field] || field);
      }
      it[field] = val;

      // 계산 필드 재계산 (qFeeRate 포함 — 상품별 수수료율 변경 시 추천가/마진 재산출)
      if (['sourcePrice','shipFee','marginRate','curPrice','customerShipJpy','qFeeRate'].includes(field)) {
        it.basePrice = calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
      }
      if (field === 'weight') {
        // ★ 2026-08-10: 예전엔 shipFee가 이미 있으면(등록 시 박힌 값 등) 무게를 바꿔도
        //   덮어쓰지 않아 "무게 고쳤는데 배대지가 그대로"였다. 무게칸을 직접 고친다는 건
        //   "이 무게 기준으로 다시 계산해라"는 의도이므로 항상 실시간으로 덮어쓴다.
        it.shipFee = calcShipFromWeight(val, it.carrier);
        it.basePrice = calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
      }
      // URL 변경 시 새탭 버튼 활성화
      if (field === 'sourceUrl') {
        const openBtn = inp.closest('tr')?.querySelector('.btn-open-url');
        if (openBtn) { openBtn.dataset.url = val; openBtn.disabled = !val; }
        // ★ URL에서 소싱처 자동 감지
        if (val) {
          it.sourcingSite = detectSourcingSite(it);
          // 소싱처 태그 업데이트
          const siteDiv = inp.closest('td')?.querySelector('div[style*="blue-dk"]');
          if (siteDiv) {
            const srcHost = val ? (() => { try { return new URL(val).hostname.replace('www.',''); } catch { return ''; } })() : '';
            const siteTag = srcHost.includes('oliveyoung') ? '🌿 올리브영'
                          : srcHost.includes('naver')  ? '🟢 네이버'
                          : srcHost.includes('coupang') ? '🛒 쿠팡'
                          : srcHost.includes('kurly')  ? '🟣 마켓컬리'
                          : srcHost ? `🔗 ${srcHost}` : '';
            siteDiv.textContent = siteTag;
          }
        }
      }

      _dirty.add(code);
      inp.classList.add('dirty');
      updateSummary();
      const row = inp.closest('tr');
      if (row) {
        row.classList.add('dirty-row');
        // ★ 계산 결과 셀 즉시 갱신 (curPrice·qFeeRate 포함 — 마진율/총판매액 재계산)
        if (['weight','sourcePrice','shipFee','marginRate','curPrice','customerShipJpy','qFeeRate'].includes(field)) {
          rerenderRowCells(it, row, r);
        }
      }
      // ★ v1.9.29: 시트/QSM 자동저장 제거 — 로컬 캐시(새로고침 복원용)만 갱신.
      //   실제 시트 저장 + QSM 가격 반영은 [💾 변경사항 저장+QSM반영] 버튼에서 일괄 처리.
      clearTimeout(_autoSaveTimer);
      _autoSaveTimer = setTimeout(() => {
        _saveLocalCache().catch(() => {});
      }, 1000);
    });

    // ★ v5.13.104: curPrice 즉시 적용 — Enter뿐 아니라 Tab/포커스 해제(blur)에서도 동작하게 확장.
    //   (사장님 요청: "가격 수정은 바로바로 적용되게 해줘" — 예전엔 Enter만 인정, Tab은 로컬 저장만이라
    //   "탭 눌렀는데 왜 안 바뀌지"로 헷갈렸음)
    //   disabled=true로 만들면 브라우저가 자동으로 blur를 발생시켜 이 blur 리스너가 중복 실행될 수
    //   있어 inp.dataset.applying 플래그로 가드.
    const _applyCurPriceNow = async (inp) => {
      if (inp.dataset.field !== 'curPrice') return;
      if (inp.dataset.applying === '1') return;
      const code = inp.dataset.code;
      const it = allProducts.find(x => x.code === code);
      if (!it || !it.curPrice || it.curPrice <= 0) return;
      if (!inp.classList.contains('dirty')) return;  // 값이 안 바뀌었으면 물어볼 필요 없음
      if (!confirm(`${it.name.slice(0,30)}\n\nQSM에 판매가 ¥${it.curPrice.toLocaleString()} 즉시 적용?`)) return;
      inp.dataset.applying = '1';
      inp.disabled = true;
      try {
        // ⛔ v5.13.107 근본원인 수정: 예전엔 applyPriceToItems([it], it.curPrice)를 호출했는데,
        //   그 함수의 대상 필터가 `newPrice !== it.curPrice`(현재값과 다를 때만)라서 —
        //   입력칸에 타이핑하는 순간 input 이벤트가 이미 it.curPrice를 새 값으로 바꿔놓기 때문에
        //   항상 "같음"으로 걸러져 **"변경할 가격이 없습니다"로 아무것도 안 보내졌다**
        //   (사장님 재현: 일괄은 되는데 개별만 안 됨). 개별 수정은 사용자가 의도를 명시한
        //   조작이므로 필터/모달 없이 _pushPriceToQsm으로 직접 푸시 + read-back 검증하고,
        //   시트에도 즉시 부분 저장한다(저장 = 시트+QSM 동시 원칙과 동일).
        const pr = await _pushPriceToQsm(it, it.curPrice);
        if (pr.ok) {
          log(`✅ ${String(it.name || it.code).slice(0, 25)} → ¥${it.curPrice.toLocaleString()}${pr.usedFallback ? ' (구API)' : ''}${pr.verified ? ' ✓실반영확인' : ''}`, 'ok');
          inp.classList.remove('dirty');
          inp.closest('tr')?.classList.remove('dirty-row');
          // 시트에도 즉시 저장 (실패해도 QSM 반영은 이미 됨 — dirty 유지해서 다음 저장 때 재시도)
          try {
            if (_webhookUrl) { await savePartialToSheet([it]); _dirty.delete(it.code); updateSummary(); }
            toast(`✅ ¥${it.curPrice.toLocaleString()} QSM+시트 반영 완료`, 'ok');
          } catch (e) {
            toast(`✅ QSM 반영 완료 / ⚠️ 시트 저장 실패(${e.message}) — 💾 저장으로 재시도`, 'info');
          }
        } else {
          const mismatchNote = pr.verified ? ` (QSM 실제가 여전히 ¥${(pr.live || 0).toLocaleString()})` : '';
          toast(`❌ QSM 가격 반영 실패${mismatchNote}`, 'err');
          log(`⚠️ ${String(it.name || it.code).slice(0, 25)}: [${pr.res?.code}] ${pr.res?.msg || pr.res?.error || '가격 반영 실패'}${mismatchNote}`, 'warn');
        }
      } finally {
        inp.disabled = false;
        delete inp.dataset.applying;
      }
    };
    inp.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      await _applyCurPriceNow(inp);
    });
    inp.addEventListener('blur', async () => { await _applyCurPriceNow(inp); });
  });

  // 판매자코드 인라인 편집
  tbody.querySelectorAll('.seller-code-input').forEach(inp => {
    inp.addEventListener('input', () => {
      const code = inp.dataset.code;
      const it = allProducts.find(x => x.code === code);
      if (!it) return;
      it.seller = inp.value.trim();
      _dirty.add(code);
      inp.classList.add('dirty');
      inp.closest('tr')?.classList.add('dirty-row');
      updateSummary();
    });
  });

  // 배송사 셀렉터 이벤트
  tbody.querySelectorAll('.carrier-select').forEach(sel => {
    if (sel.classList.contains('cust-ship-select')) return;  // 배송 그룹 셀렉트는 아래 전용 핸들러
    sel.addEventListener('change', () => {
      const code = sel.dataset.code;
      const it = allProducts.find(x => x.code === code);
      if (!it) return;
      it.carrier = sel.value;
      _dirty.add(code);
      sel.classList.add('dirty');
      const row = sel.closest('tr');
      row?.classList.add('dirty-row');
      // 배송사 변경 → 요율표 재계산
      if (it.weight > 0) {
        it.shipFee = calcShipFromWeight(it.weight, it.carrier);
        it.basePrice = calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
        rerenderRowCells(it, row, r);
      }
      updateSummary();
    });
  });

  // ★ v1.9.29: 고객배송비 = 배송 그룹 드롭다운 선택 → ShippingNo + 배송비(¥) 설정
  // ★ v5.13.107: 선택 즉시 QSM에도 반영 (사장님 요청: "배송비 수정하면 QSM에서 바로 수정") —
  //   확인창 후 UpdateGoods.ShippingNo 방식(_setMainShippingViaUpdateGoods)으로 직접 푸시 + 시트 부분 저장.
  //   [취소]하면 화면/시트 값만 바뀌고 QSM 반영은 다음 💾 저장 때 일괄 처리(기존 동작).
  tbody.querySelectorAll('.cust-ship-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      const it = allProducts.find(x => x.code === sel.dataset.code);
      if (!it) return;
      const opt = sel.selectedOptions[0];
      it.shippingNo = sel.value || '';
      it.customerShipJpy = +opt?.dataset.fee || 0;
      _dirty.add(it.code);
      _saveLocalCache();
      sel.classList.add('dirty');
      const row = sel.closest('tr');
      row?.classList.add('dirty-row');
      if (row) rerenderRowCells(it, row, getRates());
      updateSummary();

      // 즉시 QSM 반영 (배송그룹을 실제로 선택한 경우만 — 빈 값 "— 배송비 —"는 제외)
      if (!it.shippingNo) return;
      const feeTxt = it.customerShipJpy > 0 ? `¥${it.customerShipJpy.toLocaleString()}` : '무료';
      if (!confirm(`${String(it.name || it.code).slice(0, 30)}\n\nQSM 배송비를 ${feeTxt} 그룹(#${it.shippingNo})으로 즉시 변경?`)) return;
      sel.disabled = true;
      try {
        const res = await _setMainShippingViaUpdateGoods(it, it.shippingNo, null);
        if (res?.ok) {
          log(`✅ 배송비 반영 ${it.code}: ShippingNo ${it.shippingNo}·${feeTxt}${res.verified ? ' ✓실반영확인' : ''}`, 'ok');
          sel.classList.remove('dirty');
          try {
            if (_webhookUrl) { await savePartialToSheet([it]); _dirty.delete(it.code); updateSummary(); }
            row?.classList.remove('dirty-row');
            toast(`✅ 배송비 ${feeTxt} QSM+시트 반영 완료`, 'ok');
          } catch (e) {
            toast(`✅ 배송비 QSM 반영 완료 / ⚠️ 시트 저장 실패 — 💾 저장으로 재시도`, 'info');
          }
        } else {
          toast(`❌ QSM 배송비 반영 실패: ${res?.error || '실패'}`, 'err');
          log(`⚠️ 배송비 반영 실패 ${it.code}: ${res?.error || '실패'}`, 'warn');
        }
      } finally {
        sel.disabled = false;
      }
    });
  });

  // ★ v1.9.19: URL 수정 버튼 (모달로 편집)
  tbody.querySelectorAll('.btn-edit-url').forEach(btn => {
    btn.addEventListener('click', () => openUrlEditModal(btn.dataset.code, btn.dataset.url || ''));
  });

  // ★ v1.9.29: 상품명(한국어/일본어) 수정 버튼
  tbody.querySelectorAll('.btn-edit-name').forEach(btn => {
    btn.addEventListener('click', () => openNameEditModal(btn.dataset.code));
  });

  // 🔄 상세수정 — [Bug④ 해결] 이벤트 위임(Event Delegation): tbody에 단 1회만 리스너 부착.
  //   renderTable()이 tbody.innerHTML을 다시 그려도 리스너는 tbody 자신에 붙어 유실되지 않음.
  if (tbody && !tbody._detailDelegBound) {
    tbody._detailDelegBound = true;
    tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-detail-update');
      if (!btn || !tbody.contains(btn)) return;
      requestDetailUpdate(btn.dataset.code);
    });
  }

  // ⭐ 2026-07-27: 상품코드 클릭 → 클립보드 복사. 이벤트 위임(tbody에 1회만 부착)이라
  //   renderTable()이 tbody.innerHTML을 다시 그려도 유실되지 않는다 (위 상세수정과 동일 패턴).
  if (tbody && !tbody._copyCodeDelegBound) {
    tbody._copyCodeDelegBound = true;
    tbody.addEventListener('click', async (e) => {
      const span = e.target.closest('.copy-code');
      if (!span || !tbody.contains(span)) return;
      const code = span.textContent.trim();
      try {
        await navigator.clipboard.writeText(code);
      } catch (err) {
        // 클립보드 API가 막혀 있으면 구형 execCommand로 폴백
        const ta = document.createElement('textarea');
        ta.value = code; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e2) {}
        document.body.removeChild(ta);
      }
      toast(`📋 상품코드 복사됨: ${code}`, 'ok');
    });
  }

  tbody.querySelectorAll('.btn-open-url').forEach(btn => {
    btn.addEventListener('click', async () => {
      await _openSourcingUrl(btn.dataset.url);
    });
  });

  async function _openSourcingUrl(u) {
      if (!u || !u.startsWith('http')) return;

      try {
        // 1) 사이드패널 열기 (현재 창에)
        const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (currentTab) {
          try {
            await chrome.sidePanel.open({ windowId: currentTab.windowId });
          } catch(e) { console.warn('SidePanel open 실패:', e); }
        }

        // 2) ★ 분할 보기(Split View, 크롬 140+) 인식
        //    큐렌즈 탭이 이미 분할 상태면 → 새 탭을 만들지 않고 "옆칸(파트너 탭)" 주소만
        //    소싱페이지로 교체 → 분할 레이아웃이 그대로 유지됨. (사용자가 가장 원하는 동작)
        //    분할이 아니면 새 탭으로 폴백.
        const SPLIT_NONE = (chrome.tabs.SPLIT_VIEW_ID_NONE !== undefined) ? chrome.tabs.SPLIT_VIEW_ID_NONE : -1;
        const sid = currentTab ? currentTab.splitViewId : undefined;
        let swapped = false;
        if (sid !== undefined && sid !== null && sid !== SPLIT_NONE) {
          const sameWin = await chrome.tabs.query({ windowId: currentTab.windowId });
          const partner = sameWin.find(t => t.splitViewId === sid && t.id !== currentTab.id);
          if (partner) {
            await chrome.tabs.update(partner.id, { url: u, active: true });
            log(`🔗 분할 보기 옆칸에 소싱페이지 교체 (split 유지): ${u.slice(0, 50)}...`, 'ok');
            swapped = true;
          }
        }
        if (!swapped) {
          // ★ v5.13.1: 분할 상태가 아니면 예전엔 클릭할 때마다 새 탭이 계속 쌓였다.
          //   이제 이전에 열어둔 소싱 탭이 아직 살아있으면 그 탭의 주소만 바꿔서 재사용한다.
          let reused = false;
          if (_sourcingTabId != null) {
            try {
              await chrome.tabs.get(_sourcingTabId);   // 탭이 없으면(닫힘) 여기서 throw
              await chrome.tabs.update(_sourcingTabId, { url: u, active: true });
              log(`🔗 기존 소싱 탭에서 갱신: ${u.slice(0, 50)}...`, 'ok');
              reused = true;
            } catch (e) {
              _sourcingTabId = null;   // 탭이 닫혔음 — 아래에서 새로 연다
            }
          }
          if (!reused) {
            // 재사용할 탭이 없을 때만 (스플릿뷰 안내 모달) → 새 탭으로 열고 기억해둔다
            const { lensSplitGuideHide } = await chrome.storage.local.get('lensSplitGuideHide');
            if (!lensSplitGuideHide) {
              const go = await showSplitGuideModal();
              if (!go) return;  // 취소하면 페이지도 안 열림
            }
            const newTab = await chrome.tabs.create({ url: u, active: true, windowId: currentTab?.windowId });
            _sourcingTabId = newTab.id;
            log(`🔗 새 탭으로 열림 (다음 클릭부터는 이 탭에서 갱신됩니다). 💡 소싱 탭을 큐렌즈와 "분할 보기"로 묶으면 옆칸에서 바로 갱신됩니다.`, 'ok');
          }
        }
      } catch (err) {
        // 폴백: 새 탭
        window.open(u, '_blank', 'noopener');
      }
  }

  // 체크박스
  tbody.querySelectorAll('.row-chk').forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) _checked.add(chk.dataset.code); else _checked.delete(chk.dataset.code);
      updateBulkBar();
      chk.closest('tr').classList.toggle('selected-row', chk.checked);
    });
  });

  // ★ 더보기 메뉴 토글 (v1.9.9)
  tbody.querySelectorAll('.row-action-more').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const code = btn.dataset.code;
      const menu = tbody.querySelector(`.row-action-menu[data-code="${code}"]`);
      // 다른 열린 메뉴 닫기
      document.querySelectorAll('.row-action-menu.show').forEach(m => {
        if (m !== menu) m.classList.remove('show');
      });
      menu?.classList.toggle('show');
    });
  });
  // 메뉴 항목 클릭 시 자동 닫기 (각 액션 핸들러는 별도)
  tbody.querySelectorAll('.row-action-item').forEach(item => {
    item.addEventListener('click', () => {
      item.closest('.row-action-menu')?.classList.remove('show');
    });
  });

  // 가격 적용 버튼
  tbody.querySelectorAll('.row-btn-apply').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = allProducts.find(x => x.code === btn.dataset.code);
      if (!it) return;
      await applyPriceToItems([it], +btn.dataset.price);
    });
  });

  // 품절 처리 버튼 (Qty=0 → Status=1)
  tbody.querySelectorAll('.row-btn-outofstock').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = allProducts.find(x => x.code === btn.dataset.code);
      if (!it) return;
      await handleOutOfStock([it]);
    });
  });

  // 단종 처리 버튼 (Status=3)
  tbody.querySelectorAll('.row-btn-discontinued').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = allProducts.find(x => x.code === btn.dataset.code);
      if (!it) return;
      await handleDiscontinued([it]);
    });
  });

  // 재입고 처리 버튼 (Status=2 + Qty 입력)
  tbody.querySelectorAll('.row-btn-restock').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = allProducts.find(x => x.code === btn.dataset.code);
      if (!it) return;
      await handleRestock([it]);
    });
  });

  // 판매 활성화 버튼 (Status=2, 수량 변경 없음)
  tbody.querySelectorAll('.row-btn-activate').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = allProducts.find(x => x.code === btn.dataset.code);
      if (!it) return;
      await setGoodsStatus([it], '2', '판매 활성화');
    });
  });

  // ✏️ 가격/수량/종료일 직접 수정 버튼
  tbody.querySelectorAll('.row-btn-stock').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = allProducts.find(x => x.code === btn.dataset.code);
      if (!it) return;
      await showPriceQtyModal([it]);
    });
  });

  // 📦 재고수량 표시 클릭 → 가격/수량 수정 모달
  tbody.querySelectorAll('.stock-edit').forEach(el => {
    el.addEventListener('click', async () => {
      const it = allProducts.find(x => x.code === el.dataset.code);
      if (!it) return;
      await showPriceQtyModal([it]);
    });
  });
}

function updateSummary() {
  document.getElementById('sumOnSale').textContent  = allProducts.filter(x=>x.status==='S2').length;
  document.getElementById('sumStopped').textContent = allProducts.filter(x=>x.status!=='S2').length;
  document.getElementById('sumDirty').textContent   = _dirty.size;

  // ★ v5.13.108: "임시 저장분입니다" 배너를 미저장 변경 유무와 연동.
  //   예전엔 복원 시 한 번 띄우고 [닫기]로만 사라져서, 저장을 끝낸 뒤에도 배너가 남아
  //   "아직 저장 안 됐나?" 하는 오해를 만들었다(사장님 지적). updateSummary는 _dirty가
  //   바뀌는 모든 시점(추가·clear·delete 후)에 호출되므로 여기 한 곳에서 제어하면
  //   저장 완료 → 자동으로 사라지고, 새 수정이 생기면 다시 뜬다.
  const _draftBanner = document.getElementById('draftBanner');
  if (_draftBanner) _draftBanner.classList.toggle('show', _dirty.size > 0);
}

function updateBulkBar() {
  const n = _checked.size;
  document.getElementById('sumSelected').textContent = n;
  document.getElementById('bulkInfo').textContent = n + '개 선택됨';
  document.getElementById('bulkBar').classList.toggle('show', n > 0);
}

/* ══════════════════════════════════════════════════════
   QSM 가격 적용 — ItemsOrder.SetGoodsPriceQty (가격만 수정)
══════════════════════════════════════════════════════ */
async function applyPriceToItems(items, fixedPrice = null, forceMode = null) {
  const r = getRates();
  // ★ forceMode 지정 시 현재 화면 모드와 무관하게 해당 모드 가격 적용 (예: 메가와리 종료 후 평상시가 일괄 복귀)
  const mode = forceMode || currentMode;
  const previews = items.map(it => {
    const base = it.basePrice || calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
    const ev   = fixedPrice !== null ? fixedPrice
               : mode === 'normal'  ? base
               : mode === 'megapon' ? calcMegaponPrice(base, r)
               : calcMegawariPrice(base, r);
    return { it, newPrice: ev };
  }).filter(x => x.newPrice > 0 && x.newPrice !== x.it.curPrice);

  if (!previews.length) { toast('변경할 가격이 없습니다', 'err'); return; }

  const modeName = { normal:'평상시', megapon:'🟦 메가포', megawari:'🟥 메가와리' }[mode];
  const modeClass = mode === 'megapon' ? 'pon' : mode === 'megawari' ? 'wari' : 'normal';

  document.getElementById('modalTitle').textContent = `${modeName} 가격 적용 (${previews.length}개)`;
  document.getElementById('modalBody').innerHTML = '아래 상품의 판매가를 QSM에 직접 수정합니다.<br><small style="color:var(--text3)">API: ItemsOrder.SetGoodsPriceQty</small>';
  document.getElementById('modalPreview').style.display = 'block';
  document.getElementById('modalPreview').innerHTML = previews.slice(0, 15).map(({ it, newPrice }) =>
    `<div class="preview-row">
      <div class="preview-name" title="${it.name}">${it.name}</div>
      <span class="preview-price">${fmtP(it.curPrice)}</span>
      <span class="preview-arrow">→</span>
      <span class="preview-new ${modeClass}">${fmtP(newPrice)}</span>
    </div>`).join('') + (previews.length > 15 ? `<div style="color:var(--text3);padding:5px">…외 ${previews.length-15}개</div>` : '');

  const okBtn = document.getElementById('modalOk');
  okBtn.className = `modal-btn confirm ${modeClass}`;
  okBtn.style.background = '';
  okBtn.textContent = `✅ ${previews.length}개 변경`;
  document.getElementById('modal').classList.add('show');

  const ok = await new Promise(res => {
    okBtn.onclick = () => { document.getElementById('modal').classList.remove('show'); res(true); };
    document.getElementById('modalCancel').onclick = () => { document.getElementById('modal').classList.remove('show'); res(false); };
  });
  if (!ok) return;

  // ⭐ 2026-07-30: QSM 실제 가격과 대조해 직접수정 드리프트 감지 (setPriceAndQty와 동일 안전장치)
  showOv('QSM 실제 가격 확인 중...', `0 / ${previews.length}`, 0);
  const drifted = await _detectQsmPriceDrift(previews.map(p => p.it));
  hideOv();
  let pushList = previews;
  if (drifted.length && !_confirmQsmDriftOverride(drifted)) {
    const excludeCodes = new Set(drifted.map(({ it }) => it.code));
    pushList = previews.filter(p => !excludeCodes.has(p.it.code));
    if (!pushList.length) { toast('QSM 직접수정 제외 후 반영할 상품이 없습니다', 'info'); return; }
  }

  showOv('QSM에 가격 변경 중...', `0 / ${pushList.length}`, 0);
  let okN = 0, fail = 0;
  for (let i = 0; i < pushList.length; i++) {
    const { it, newPrice } = pushList[i];
    setOv(`${it.name.slice(0,30)}... (${i+1}/${pushList.length})`, (i/pushList.length)*100);
    try {
      const pr = await _pushPriceToQsm(it, newPrice);

      if (pr.ok) {
        // ★ Undo 기록 (이전 가격 → 새 가격)
        const oldPrice = it.curPrice || 0;
        pushUndo(it.code, 'curPrice', oldPrice, Math.round(newPrice), `일괄 가격 적용 (${modeName || '평상시'})`);
        it.curPrice = Math.round(newPrice);
        if (mode === 'normal') it.basePrice = Math.round(newPrice);
        okN++;
        log(`✅ ${it.name.slice(0,25)} → ¥${Math.round(newPrice).toLocaleString()}${pr.usedFallback ? ' (구API)' : ''}${pr.verified ? ' ✓실반영확인' : ''}`, 'ok');
      } else {
        fail++;
        const raw = pr.res?._raw ? ` (raw: ${String(pr.res._raw).slice(0,60)})` : '';
        const mismatchNote = pr.verified ? ` — QSM 실제가는 여전히 ¥${(pr.live||0).toLocaleString()}` : '';
        log(`⚠️ ${it.name.slice(0,25)}: [${pr.res?.code}] ${pr.res?.msg || pr.res?.error || '실패'}${mismatchNote}${raw}`, 'warn');
      }
    } catch (e) { fail++; log(`❌ ${it.name.slice(0,25)}: ${e.message}`, 'err'); }
    await new Promise(r => setTimeout(r, 200));
  }

  hideOv();
  renderTable();
  await _saveLocalCache();

  // 시트에 자동 동기화 (연결된 경우)
  if (_webhookUrl && okN > 0) {
    try { await saveToSheet(); } catch {}
  }

  toast(`✅ ${okN}개 완료${fail>0?` / ❌ ${fail}개 실패`:''}`, fail > 0 ? 'err' : 'ok');
}

/* ══════════════════════════════════════════════════════
   ★ 2026-07-30: QSM 직접수정 드리프트 감지
   근본원인: 시트 N열(curPrice)은 "QSM에서 실시간 조회"가 아니라 "큐토가 마지막으로 푸시/로드한
   값"을 쓰기만 하는 캐시. 사장님이 QSM 관리자 화면에서 직접 가격을 고쳐도 큐토는 알 방법이
   없어 시트엔 옛 값이 그대로 남고, 다음에 아이템매니저에서 가격을 반영하면(특히 메가포/메가와리
   "일괄 반영"은 건드리지 않은 상품까지 훑어서 계산값≠캐시값이면 자동으로 푸시함) 그 옛 값이
   QSM으로 다시 밀려가 방금 직접 고친 값을 조용히 덮어써버림.
   대책: 실제 푸시 직전 QSM 실측가를 조회해 "큐토가 마지막으로 알던 값"(_qsmSyncedPrice, 시트
   최초 로드 시 1회 스냅샷 — curPrice처럼 세션 중 계속 안 바뀜)과 다르면 직접수정으로 보고 확인받음.
   ⚠️ 속도 트레이드오프 인지: 푸시 대상마다 조회 API가 1번씩 추가로 붙어 반영 시간이 늘어남
   (사장님 확인: "속도 느려져도 그게 맞다") — 여러 상품 대량 반영일수록 체감 지연이 커짐.
══════════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════════════════════════
   🔑 키워드 분석 (v5.13.73 · 1단계)

   상품명과 "그 상품에 걸어둔 검색키워드"(시트 AI열)를 나란히 놓고 점검한다.

   ⚠️ 여기 나오는 키워드는 **우리가 건 키워드**다.
      "고객이 실제로 검색해서 들어온 키워드"(유입키워드)가 아니다.
      유입키워드는 QSM Analytics 화면에만 있고 아직 수집 경로가 없다(2단계).
      이 둘을 섞어 보면 "효과 있는 키워드"를 잘못 판단하게 되므로 화면에도 명시한다.

   지금 잡아낼 수 있는 것:
     ① 키워드가 아예 없는 상품 — 검색 유입 경로가 상품명뿐
     ② 상품명(일본어)에 안 들어간 키워드 — 제목 반영 검토 대상
     ③ 여러 상품에 겹쳐 쓴 키워드 — 내 상품끼리 서로 순위를 깎아먹는 자기잠식
══════════════════════════════════════════════════════════════════════════ */
function openKeywordAnalysis() {
  const modal = document.getElementById('kwModal');
  const body  = document.getElementById('kwModalBody');
  if (!modal || !body) return;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, '');

  // 단종 상품은 개선할 이유가 없으니 제외
  const items = (allProducts || []).filter(it => it.status !== 'S3');

  if (!items.length) {
    body.innerHTML = '<div style="padding:30px;text-align:center;color:var(--text2)">'
      + '상품이 없습니다. 먼저 <b>🔄 전체 동기화</b>를 실행하세요.</div>';
    modal.classList.add('show');
    return;
  }

  // ── 집계 ──
  const kwUsage = {};              // 키워드 → [상품명…]  (겹침 탐지용)
  let noKw = 0, withKw = 0;
  const rows = items.map(it => {
    const list = String(it.keywords || '').split(/[,，、]+/).map(s => s.trim()).filter(Boolean);
    if (list.length) withKw++; else noKw++;
    const jaTitle = norm(it.name || '');
    const marked = list.map(k => {
      const inTitle = jaTitle && jaTitle.indexOf(norm(k)) >= 0;
      (kwUsage[k] = kwUsage[k] || []).push(it.name || it.code);
      return { k, inTitle };
    });
    return { it, list: marked };
  });

  const dupKw = Object.keys(kwUsage).filter(k => kwUsage[k].length > 1)
                  .sort((a,b) => kwUsage[b].length - kwUsage[a].length);

  // ── 요약 ──
  const card = (label, val, color) =>
    `<div style="flex:1;min-width:120px;background:var(--bg3);border:1px solid var(--border);border-radius:10px;padding:10px 12px">
       <div style="font-size:11px;color:var(--text2)">${label}</div>
       <div style="font-size:19px;font-weight:800;color:${color};margin-top:2px">${val}</div>
     </div>`;

  let html = `
    <div style="background:rgba(255,122,47,.10);border:1px solid var(--orange);border-radius:9px;
                padding:10px 12px;margin-bottom:14px;font-size:11.5px;line-height:1.6;color:var(--text2)">
      ⚠️ 여기 키워드는 <b style="color:var(--text)">내가 상품에 걸어둔 키워드</b>입니다.
      <b style="color:var(--text)">고객이 실제로 검색해서 들어온 키워드가 아닙니다.</b>
      실제 유입키워드는 QSM 판매자센터 → 통계/분석 화면에만 있어서 아직 가져오지 못합니다.
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      ${card('키워드 있는 상품', withKw + '개', 'var(--green)')}
      ${card('키워드 없는 상품', noKw + '개', noKw ? 'var(--red)' : 'var(--text2)')}
      ${card('사용된 키워드 종류', Object.keys(kwUsage).length + '개', 'var(--blue)')}
      ${card('여러 상품에 겹침', dupKw.length + '개', dupKw.length ? 'var(--orange)' : 'var(--text2)')}
    </div>`;

  if (!withKw) {
    html += `<div style="background:var(--bg3);border:1px solid var(--border);border-radius:9px;padding:14px;
                  font-size:12px;line-height:1.7;color:var(--text2);margin-bottom:14px">
      아직 기록된 키워드가 없습니다. 키워드는 <b style="color:var(--text)">큐토로 상품을 등록할 때부터</b> 시트에 쌓입니다.<br>
      이미 등록된 상품은 시트 <b style="color:var(--text)">AI열(등록키워드)</b>에 직접 입력하셔도 됩니다.
    </div>`;
  }

  // ── 겹치는 키워드 ──
  if (dupKw.length) {
    html += `<div style="font-weight:700;font-size:13px;margin:16px 0 8px">⚠️ 여러 상품에 겹쳐 쓴 키워드
      <span style="font-weight:400;font-size:11px;color:var(--text3)"> — 내 상품끼리 검색 순위를 나눠 갖게 됩니다</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px">`;
    dupKw.slice(0, 30).forEach(k => {
      html += `<span style="background:rgba(255,122,47,.15);border:1px solid var(--orange);color:var(--orange);
        border-radius:6px;padding:3px 8px;font-size:11px;font-weight:600" title="${esc(kwUsage[k].slice(0,8).join('\n'))}">
        ${esc(k)} <b>${kwUsage[k].length}</b></span>`;
    });
    html += `</div>`;
    if (dupKw.length > 30) html += `<div style="font-size:11px;color:var(--text3)">…외 ${dupKw.length - 30}개</div>`;
  }

  // ── 상품별 표 ──
  html += `<div style="font-weight:700;font-size:13px;margin:18px 0 8px">상품별 키워드</div>
    <table style="width:100%;border-collapse:collapse;font-size:11.5px">
      <thead><tr>
        <th style="text-align:left;padding:7px 8px;border-bottom:1px solid var(--border);color:var(--text2);width:34%">상품명</th>
        <th style="text-align:left;padding:7px 8px;border-bottom:1px solid var(--border);color:var(--text2)">등록키워드</th>
      </tr></thead><tbody>`;

  // 키워드 없는 상품을 위로 (손볼 대상이 먼저 보이게)
  rows.sort((a,b) => a.list.length - b.list.length);

  rows.forEach(({ it, list }) => {
    const nm = esc(String(it.name || it.seller || it.code || '').slice(0, 46));
    const kwHtml = list.length
      ? list.map(({k, inTitle}) =>
          `<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;border-radius:5px;font-size:11px;
            background:${inTitle ? 'var(--bg4)' : 'rgba(61,158,255,.15)'};
            border:1px solid ${inTitle ? 'var(--border)' : 'var(--blue)'};
            color:${inTitle ? 'var(--text2)' : 'var(--blue)'}"
            title="${inTitle ? '상품명에 이미 들어있음' : '상품명에 없음 — 제목에 넣을지 검토'}">${esc(k)}${inTitle ? '' : ' ✚'}</span>`
        ).join('')
      : `<span style="color:var(--red);font-size:11px">키워드 없음</span>`;
    html += `<tr>
      <td style="padding:7px 8px;border-bottom:1px solid var(--border);vertical-align:top">
        ${nm}<div style="font-size:10px;color:var(--text3);margin-top:2px">${esc(it.code || '')}</div>
      </td>
      <td style="padding:7px 8px;border-bottom:1px solid var(--border)">${kwHtml}</td>
    </tr>`;
  });
  html += `</tbody></table>
    <div style="margin-top:12px;font-size:11px;color:var(--text3);line-height:1.7">
      <b style="color:var(--blue)">파란 태그 ✚</b> = 일본어 상품명에 없는 키워드 (제목에 넣으면 검색 노출이 늘 수 있음)<br>
      회색 태그 = 상품명에 이미 들어있는 키워드
    </div>`;

  body.innerHTML = html;
  modal.classList.add('show');
}

async function _detectQsmPriceDrift(items) {
  const drifted = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.code) continue;
    const known = +it._qsmSyncedPrice || 0;
    if (!known) continue;  // 최초 로드 때부터 값이 없던 상품은 비교 기준 자체가 없어 스킵
    try {
      const res = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: String(it.code) }, '1.2');
      if (res?.ok && res.result) {
        const d = Array.isArray(res.result) ? res.result[0] : res.result;
        const live = parseFloat(d?.ItemPrice || d?.RetailPrice || 0) || 0;
        if (live > 0 && live !== known) drifted.push({ it, known, live });
      }
    } catch (e) { /* 조회 실패는 드리프트로 취급 안 하고 그냥 진행 */ }
    if (i % 5 === 4) await new Promise(r => setTimeout(r, 80));
  }
  return drifted;
}

function _confirmQsmDriftOverride(drifted) {
  const lines = drifted.slice(0, 12).map(({ it, known, live }) =>
    `• ${String(it.name || it.code).slice(0, 24)} (${it.code}): 큐토 기록 ¥${known.toLocaleString()} ↔ QSM 실제 ¥${live.toLocaleString()}`
  ).join('\n');
  const more = drifted.length > 12 ? `\n…외 ${drifted.length - 12}개` : '';
  return confirm(
    `⚠️ QSM에서 직접 수정된 것으로 보이는 상품 ${drifted.length}개 발견\n` +
    `(큐토가 마지막으로 기록한 가격과 QSM 실제 가격이 다릅니다)\n\n${lines}${more}\n\n` +
    `[확인] 그래도 이번에 계산된 새 가격으로 덮어쓰기\n[취소] 이 상품들은 이번 반영에서 제외(나머지만 진행)`
  );
}

/* ══════════════════════════════════════════════════════
   ★ v5.13.104: QSM 가격 반영 후 검증(read-back)
   근본원인(사장님 실측 재현, 2026-08-16): ItemsOrder.SetGoodsPriceQty가 ok:true를 반환해도
   Price 필드가 조용히 무시되고 Qty만 실제로 반영되는 경우가 확인됨 — 큐토 화면(¥5,879) ↔
   QSM 판매자센터(¥6,410) ↔ 실제 판매페이지(¥6,630)가 전부 다른 값으로 어긋났었음.
   기존 코드는 "응답이 명백히 실패로 보일 때"만 구API(EditGoodsPrice)로 폴백했는데, 이 케이스는
   응답 자체가 ok:true라 그 폴백 조건에 안 걸렸다 — "ok:true=실제 반영"을 의심하라는 CLAUDE.md
   원칙과 정확히 같은 유형의 버그.
   대책: 가격을 보낸 뒤 무조건 GetItemDetailInfo로 재조회해 실제 반영 여부를 직접 확인한다.
   안 맞으면 EditGoodsPrice로 1회 더 시도 + 재검증. 그래도 안 맞으면 성공으로 표시하지 않고
   화면 가격(curPrice)도 덮어쓰지 않는다 — 상품당 API 호출이 최소 1번(성공 시) ~ 3번(재시도 시)
   늘어 반영이 느려지지만, "성공했다는데 실제론 안 바뀜"보다는 낫다(사장님 확인: 정확성 우선).
══════════════════════════════════════════════════════ */
async function _verifyQsmPrice(code, expectedPrice) {
  try {
    const res = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: String(code) }, '1.2');
    if (!res?.ok || !res.result) return { checked: false };
    const d = Array.isArray(res.result) ? res.result[0] : res.result;
    const live = parseFloat(d?.ItemPrice || d?.RetailPrice || 0) || 0;
    return { checked: true, live, matched: live > 0 && live === Math.round(expectedPrice) };
  } catch (e) {
    return { checked: false };
  }
}

// 가격 변경 API 호출 + read-back 검증 + 필요시 구API(EditGoodsPrice) 재시도.
// extraParams로 Qty/ExpireDate를 함께 실어 보낼 수 있음(1차 호출에서만 — 검증/재시도는 Price 전용).
async function _pushPriceToQsm(it, newPrice, extraParams = {}) {
  const params = { ItemCode: String(it.code), Price: String(Math.round(newPrice)), ...extraParams };
  if (it.seller && !params.SellerCode) params.SellerCode = it.seller;

  let res = await qsmCall('ItemsOrder.SetGoodsPriceQty', params, '1.0');
  let usedFallback = false;

  // 1) 응답 자체가 실패로 보이면 기존처럼 구API 폴백
  if (!res?.ok) {
    const isInvalidApi = res?.code === undefined || res?.code === -90001 ||
                         /Can't find|HTML|DOCTYPE/i.test(String(res?._raw || res?.msg || ''));
    if (isInvalidApi) {
      res = await qsmCall('ItemsBasic.EditGoodsPrice', {
        ItemCode: String(it.code), Price: String(Math.round(newPrice)), SellerCode: it.seller || ''
      }, '1.0');
      usedFallback = true;
    }
  }
  if (!res?.ok) return { ok: false, res, usedFallback, verified: false };

  // 2) ★ 응답은 ok지만 실제로 반영됐는지 재조회로 확인 (이번에 새로 추가된 핵심 부분)
  await new Promise(r => setTimeout(r, 500));  // read-back이 너무 빠르면 캐시된 옛값을 볼 수 있어 살짝 대기
  let check = await _verifyQsmPrice(it.code, newPrice);
  if (check.checked && !check.matched) {
    log(`⚠️ ${it.name?.slice(0, 25) || it.code}: SetGoodsPriceQty가 ok를 반환했지만 실제 가격 미반영 확인(QSM 실측 ¥${check.live.toLocaleString()}) → EditGoodsPrice 재시도`, 'warn');
    const res2 = await qsmCall('ItemsBasic.EditGoodsPrice', {
      ItemCode: String(it.code), Price: String(Math.round(newPrice)), SellerCode: it.seller || ''
    }, '1.0');
    usedFallback = true;
    if (res2?.ok) {
      await new Promise(r => setTimeout(r, 500));
      check = await _verifyQsmPrice(it.code, newPrice);
    }
    if (!check.checked || !check.matched) {
      return { ok: false, res: res2?.ok ? res2 : res, usedFallback, verified: check.checked, live: check.live };
    }
    res = res2;
  }
  return { ok: true, res, usedFallback, verified: check.checked, live: check.live };
}

/* ══════════════════════════════════════════════════════
   ★ NEW: ItemsOrder.SetGoodsPriceQty — 가격/수량/종료일 수정
   Required: ItemCode
   Optional: SellerCode, Price, TaxRate, Qty, ExpireDate
══════════════════════════════════════════════════════ */
async function setPriceAndQty(items, { price, qty, expireDate, perItemPrice = false, skipBlocked = false } = {}) {
  // ★ perItemPrice=true: price 인자 대신 각 상품의 curPrice(화면 등록가)를 그대로 QSM에 푸시
  // ★ skipBlocked=true: 대량 동기화 안전장치 — 품절/단종/판매중지 상품은 재고·가격 수정 API 자체를 태우지 않고 스킵.
  //    (품절처리·재입고 같은 '의도적 단일 조작'은 skipBlocked 없이 호출하므로 영향 없음)
  if (!price && qty === undefined && !expireDate && !perItemPrice) {
    toast('변경할 값이 없습니다 (가격/수량/종료일 중 하나를 입력하세요)', 'err');
    return { ok: false };
  }

  // ⭐ 2026-07-30: 가격을 실제로 밀어넣을 대상만 추려 QSM 실측가와 대조 (드리프트 감지)
  const driftExclude = new Set();
  const priceTargets = items.filter(it => it.code && (perItemPrice ? (it.curPrice || 0) : price) > 0);
  if (priceTargets.length) {
    showOv('QSM 실제 가격 확인 중...', `0 / ${priceTargets.length}`, 0);
    const drifted = await _detectQsmPriceDrift(priceTargets);
    hideOv();
    if (drifted.length && !_confirmQsmDriftOverride(drifted)) {
      drifted.forEach(({ it }) => driftExclude.add(it.code));
    }
  }

  showOv('가격/수량 수정 중...', `0 / ${items.length}`, 0);
  let okN = 0, fail = 0, skipped = 0, driftSkipped = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.code) { fail++; log(`❌ 상품코드 없음: ${it.name?.slice(0,20)}`, 'err'); continue; }
    // ⭐ QSM 직접수정 드리프트 감지 — 사용자가 [취소]로 이 상품들은 제외를 선택한 경우
    if (driftExclude.has(it.code)) {
      driftSkipped++;
      log(`⏭️ [QSM 직접수정] ${it.code} — 사용자 선택으로 이번 반영에서 제외`, 'warn');
      continue;
    }
    // ★ 재고 철벽 방어: 품절/단종/판매중지 상품은 절대 재고·가격 업데이트 금지 (정상 '판매중'만 통과)
    if (skipBlocked) {
      const sq = (it.qty === undefined || it.qty === null || it.qty === '') ? null : +it.qty;
      const reason = it.status === 'S3' ? '단종'
                   : it.status === 'S1' ? '판매중지/품절대기'
                   : (it.status === 'S2' && sq === 0) ? '품절'
                   : '';
      if (reason) {
        skipped++;
        console.log(`[Inventory Skip] ItemCode: ${it.code} - 상태(${reason})로 인해 재고 수정 제외`);
        log(`⏭️ [재고 스킵] ${it.code} — ${reason} 상태로 업데이트 제외`, 'warn');
        continue;
      }
    }
    setOv(`${it.name.slice(0, 30)} (${i + 1}/${items.length})`, (i / items.length) * 100);

    const itemPrice = perItemPrice ? (it.curPrice || 0) : price;  // ★ 상품별 가격
    const hasPriceChange = itemPrice && itemPrice > 0;

    try {
      if (hasPriceChange) {
        // ★ v5.13.104: 가격이 포함된 경우 — _pushPriceToQsm으로 read-back 검증까지 수행.
        //   Qty/ExpireDate는 1차 SetGoodsPriceQty 호출에 같이 실어 보낸다(기존과 동일하게 한 번에).
        const extra = {};
        if (qty !== undefined && qty >= 0) extra.Qty = String(qty);
        if (expireDate) extra.ExpireDate = expireDate;
        const pr = await _pushPriceToQsm(it, itemPrice, extra);
        console.log(`[QLens-Price] ${it.code} _pushPriceToQsm →`, JSON.stringify({ ok: pr.ok, verified: pr.verified, usedFallback: pr.usedFallback, live: pr.live }));

        if (pr.ok) {
          it.curPrice = Math.round(itemPrice);
          if (qty !== undefined) it._inventory = qty;
          okN++;
          const parts = [`¥${Math.round(itemPrice).toLocaleString()}`];
          if (qty !== undefined) parts.push(`재고 ${qty}개`);
          if (expireDate) parts.push(`종료 ${expireDate}`);
          log(`✅ ${it.name.slice(0, 25)} → ${parts.join(' / ')}${pr.usedFallback ? ' (구API)' : ''}${pr.verified ? ' ✓실반영확인' : ''}`, 'ok');
          _dirty.add(it.code);
        } else {
          fail++;
          // ★ 가격 반영이 검증 실패로 걸렸는데 수량만이라도 살리기 위해 별도로 한 번 더 시도
          if (qty !== undefined && qty >= 0) {
            try {
              const rq = await qsmCall('ItemsBasic.EditGoodsInventory', { ItemCode: String(it.code), Qty: String(qty), SellerCode: it.seller || '' }, '1.0');
              if (rq?.ok) { it._inventory = qty; log(`  └ 재고 ${qty}개는 별도 반영 성공`, 'ok'); }
            } catch (e2) { /* 재고 별도시도 실패는 조용히 무시 — 아래 경고 로그가 메인 */ }
          }
          const raw = pr.res?._raw ? ` (raw: ${String(pr.res._raw).slice(0,80)})` : '';
          const mismatchNote = pr.verified ? ` — QSM 실제가는 여전히 ¥${(pr.live||0).toLocaleString()} (반영 안 됨)` : '';
          log(`⚠️ ${it.name.slice(0, 25)}: [${pr.res?.code}] ${pr.res?.msg || pr.res?.error || '가격 반영 실패'}${mismatchNote}${raw}`, 'warn');
        }
      } else {
        // ★ 가격 변경 없음(재고/종료일만) — 기존 로직 그대로. 가격이 없어 read-back 검증 대상이 아님.
        const params = { ItemCode: String(it.code) };
        if (it.seller) params.SellerCode = it.seller;
        if (qty !== undefined && qty >= 0) params.Qty = String(qty);
        if (expireDate) params.ExpireDate = expireDate;

        let res = await qsmCall('ItemsOrder.SetGoodsPriceQty', params, '1.0');
        console.log(`[QLens-Price] ${it.code} SetGoodsPriceQty(재고전용) 요청:`, JSON.stringify(params), '→ 응답:', JSON.stringify(res)?.slice(0, 400));

        if (!res?.ok) {
          const isInvalidApi = res?.code === undefined || res?.code === -90001 ||
                               /Can't find|HTML|DOCTYPE/i.test(String(res?._raw || res?.msg || ''));
          if (isInvalidApi && qty !== undefined && qty >= 0) {
            log(`⚠️ SetGoodsPriceQty 미작동 [${res?.code}] → EditGoodsInventory 폴백 시도`, 'warn');
            const r2 = await qsmCall('ItemsBasic.EditGoodsInventory', { ItemCode: String(it.code), Qty: String(qty), SellerCode: it.seller || '' }, '1.0');
            if (r2?.ok) res = { ok: true, _fallback: true };
            else log(`⚠️ EditGoodsInventory 실패: [${r2?.code}] ${r2?.msg}`, 'warn');
          }
        }

        if (res?.ok) {
          if (qty !== undefined) it._inventory = qty;
          okN++;
          const parts = [];
          if (qty !== undefined) parts.push(`재고 ${qty}개`);
          if (expireDate) parts.push(`종료 ${expireDate}`);
          log(`✅ ${it.name.slice(0, 25)} → ${parts.join(' / ')}${res._fallback ? ' (구API)' : ''}`, 'ok');
          _dirty.add(it.code);
        } else {
          fail++;
          const raw = res?._raw ? ` (raw: ${String(res._raw).slice(0,80)})` : '';
          log(`⚠️ ${it.name.slice(0, 25)}: [${res?.code}] ${res?.msg || res?.error || '수정 실패'} ${res?.code === undefined ? '(응답코드없음)' : ''}${raw}`, 'warn');
        }
      }
    } catch (e) {
      fail++;
      log(`❌ ${it.name.slice(0, 25)}: ${e.message}`, 'err');
    }
    await new Promise(r => setTimeout(r, 200));
  }

  hideOv();
  renderTable();
  await _saveLocalCache();
  toast(`✅ ${okN}개 완료${fail > 0 ? ` / ❌ ${fail}개 실패` : ''}${skipped > 0 ? ` / ⏭️ ${skipped}개 스킵(품절·단종)` : ''}${driftSkipped > 0 ? ` / 🔒 ${driftSkipped}개 QSM직접수정 제외` : ''}`, fail > 0 ? 'err' : 'ok');
  if (skipped > 0) log(`⏭️ 재고 안전장치: 품절/단종/판매중지 ${skipped}개 업데이트 제외`, 'warn');
  if (driftSkipped > 0) log(`🔒 QSM 직접수정 감지 안전장치: ${driftSkipped}개 업데이트 제외(사용자 선택)`, 'warn');
  return { ok: okN > 0, okN, fail, skipped, driftSkipped };
}

/* ══════════════════════════════════════════════════════
   ★ QSM 배송비(배송 템플릿) 반영 — v5.13.105부터 UpdateGoods.ShippingNo 방식
══════════════════════════════════════════════════════ */
/* ⛔ v5.13.105 근본 전환(2026-08-16): SetGoodsSubDeliveryGroup(AddSRcode1) 완전 폐기.
   기록된 모든 시도(2026-07-27 53건 + 2026-08-04 재현 다수 + 2026-08-16 F타입 2건)가 그룹 타입·
   값 일치 여부·캐시 신선도와 무관하게 100% "Object reference not set..."(null-ref)로 실패했다.
   반면 상품의 "메인" 배송템플릿(ShippingNo)을 바꾸는 검증된 경로는 큐토 수정모드가 쓰는
   ItemsBasic.UpdateGoods(v1.1)다 — 실제로 반영되고, 템플릿이 무효하면 -10004 같은 명확한
   에러를 준다(조용한 null-ref가 아님). 이제 배송비 반영은 이 경로를 쓴다.
   ⚠️ UpdateGoods는 제목·카테고리 등 다른 필드도 같이 받는 API라, 푸시 직전 GetItemDetailInfo로
   읽은 **현재값을 그대로 에코**해서 배송템플릿만 바뀌게 한다. 에코에 필요한 핵심값(카테고리·제목)을
   못 읽으면 다른 필드를 지울 위험이 있으므로 아예 전송하지 않고 명확한 사유로 실패 처리한다. */
async function _setMainShippingViaUpdateGoods(it, shippingNo, detail) {
  let d = detail;
  if (!d) {
    try {
      const dRes = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: String(it.code) }, '1.2');
      if (dRes?.ok) d = Array.isArray(dRes.result) ? dRes.result[0] : (dRes.result || dRes.full?.ResultObject);
    } catch (_) {}
  }
  if (!d) return { ok: false, error: '상품 상세 조회 실패 — UpdateGoods 에코에 필요한 현재값을 읽을 수 없어 중단(다른 필드 훼손 방지)' };

  const pick = (...keys) => {
    for (const k of keys) {
      const v = d[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    return '';
  };

  const secondSubCat = pick('SecondSubCat', 'SecondSubCatCd', 'SecondSubCatNo', 'CategoryCode', 'CategoryCd');
  const itemTitle    = pick('ItemTitle', 'PromotionName');
  if (!secondSubCat || !itemTitle) {
    console.log(`[QLens-Ship] UpdateGoods 에코값 부족 ${it.code} — 상세 응답 키:`, Object.keys(d).slice(0, 40).join(','));
    return { ok: false, error: `UpdateGoods 에코값 부족(카테고리 ${secondSubCat ? 'OK' : '없음'} / 제목 ${itemTitle ? 'OK' : '없음'}) — 빈 값 전송으로 기존 정보를 지울 위험이 있어 중단` };
  }

  const params = {
    ItemCode:     String(it.code),
    SecondSubCat: secondSubCat,
    ItemTitle:    itemTitle,
    ShippingNo:   String(shippingNo),
  };
  // 현재값이 읽힌 필드만 그대로 에코 — 빈 값을 보내 기존 데이터(키워드·브랜드 등)를 지우지 않기 위함.
  const sellerCode = pick('SellerCode');           if (sellerCode) params.SellerCode = sellerCode;
  const weight     = pick('Weight');               if (weight)     params.Weight = weight;
  const keyword    = pick('Keyword');              if (keyword)    params.Keyword = keyword;
  const brandNo    = pick('BrandNo');              if (brandNo)    params.BrandNo = brandNo;
  const adultYN    = pick('AdultYN');              params.AdultYN = adultYN || 'N';
  const ppt        = pick('ProductionPlaceType');  if (ppt) params.ProductionPlaceType = ppt;
  const pp         = pick('ProductionPlace');      if (pp)  params.ProductionPlace = pp;
  const adt        = pick('AvailableDateType');    if (adt) params.AvailableDateType = adt;
  const adv        = pick('AvailableDateValue');   if (adv) params.AvailableDateValue = adv;

  console.log(`[QLens-Ship] UpdateGoods(배송템플릿) ${it.code} → ShippingNo=${shippingNo}, 에코필드:`, Object.keys(params).join(','));
  const res = await qsmCall('ItemsBasic.UpdateGoods', params, '1.1');
  console.log(`[QLens-Ship] UpdateGoods ${it.code} 응답:`, JSON.stringify(res)?.slice(0, 300));
  if (!res?.ok) return { ok: false, error: res?.msg || res?.error || res?._raw || 'UpdateGoods 실패', res };

  // ★ read-back 검증 — "ok:true=실제 반영"을 믿지 않는다 (가격 반영 v5.13.104와 동일 원칙)
  await new Promise(r => setTimeout(r, 500));
  try {
    const vRes = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: String(it.code) }, '1.2');
    if (vRes?.ok) {
      const vd = Array.isArray(vRes.result) ? vRes.result[0] : (vRes.result || vRes.full?.ResultObject);
      const liveNo = String(vd?.ShippingNo ?? vd?.shippingNo ?? vd?.ShippingFeeNo ?? vd?.DeliveryGroupNo ?? '').trim();
      if (liveNo && liveNo !== String(shippingNo)) {
        return { ok: false, error: `UpdateGoods가 ok를 반환했지만 재조회 결과 배송템플릿 미반영(QSM 실측 ShippingNo=${liveNo})`, res, verified: true, live: liveNo };
      }
      return { ok: true, res, verified: !!liveNo };
    }
  } catch (_) {}
  return { ok: true, res, verified: false };   // 검증 조회 실패 — 반영 자체는 성공 응답이므로 성공 처리(단 verified=false)
}

/* ★ AddSRcode1(추가배송)엔 반드시 실제 요금(¥>0)이 있는 그룹만 넣는다.
   it.shippingNo는 GetItemDetailInfo가 준 "메인" 그룹이라 type:'X'(무료·fee 0)일 수 있고,
   그걸 AddSRcode1로 넘기면 Qoo10 백엔드가 추가배송 테이블에서 못 찾아 null-ref(.NET)를 던진다.
   → want(고객배송비¥)>0일 때만, 요금 있는 그룹 중 배송사(QS.normCarrier) 매칭 → 요금 일치로 확정.

   ⛔ v5.13.78 근본원인 수정(2026-08-03): "왜 자꾸 배송비 오류날까" — QSM 판매자센터엔 실제로
   ¥850짜리 배송비 그룹(#827943 "KSE 850")이 등록돼 있었는데도 매번 "그룹 없음"으로 떴다.
   원인은 이 필터가 `ShippingType === 'F'`만 인정했는데, #827943은 "조건부 무료"(10,000엔 이상
   구매 시 무료, 그 아래는 850엔 유료) 타입이라 API가 돌려주는 ShippingType 값이 'F'가 아니었다.
   → v5.13.78에선 "요금(fee>0)만 있으면 타입 무관하게 후보에 포함"으로 넓혔었다.

   ⛔ v5.13.82 정정(2026-08-04): 1156857736으로 5회 넘게 재현 — v5.13.78~81을 다 거쳐도
   #827943(type='M', 조건부무료)만은 **현재값과 같을 때도, 다를 때도, 실측 재조회 후에도**
   100% null-ref. 즉 v5.13.78의 "fee>0이면 타입 무관하게 안전하다"는 전제가 틀렸다 —
   **조건부무료(type M) 자체가 SetGoodsSubDeliveryGroup(AddSRcode1)이 지원하지 않는 타입**
   이다(QSM 백엔드 제약, 값 일치 여부와 무관). 후보에서 다시 제외한다. */
function _pickAddShipGroup(it, groups) {
  const all = groups || [];
  // ★ v5.13.105: AddSRcode1(추가배송) 방식을 폐기하고 UpdateGoods.ShippingNo(메인 배송템플릿)
  //   방식으로 전환하면서, "조건부무료(M)는 미지원" 제약도 함께 사라짐 — M타입은 AddSRcode1이
  //   못 받는 것이었을 뿐, 메인 배송템플릿으로는 등록 시에도 정상 선택 가능한 타입이다.
  //   따라서 이제 요금(fee>0) 있는 그룹은 타입 무관(F·M 모두) 후보에 포함한다.
  const fGroups = all.filter(g => {
    const type = String(g.ShippingType || '').toUpperCase();
    return (Math.round(+g.ShippingFee || 0) > 0) || type === 'F' || type === 'M';
  });
  const want = Math.round(+it.customerShipJpy || 0);

  // 무료/0 → 유료 배송템플릿 매칭 대상 아님 (의도적, 정상 스킵)
  if (want <= 0) return { group: null, skip: true, reason: '고객배송비 ¥0(무료) — 유료 배송템플릿 미적용' };
  if (!fGroups.length) return { group: null, reason: '셀러 배송그룹에 요금 있는 그룹이 하나도 없음' };

  // ① 선택된 shippingNo가 지원되는(비-M) 타입이면 존중 (드롭다운 직접 선택).
  if (it.shippingNo) {
    const g = fGroups.find(g => String(g.ShippingNo) === String(it.shippingNo));
    if (g) return { group: g };
  }
  // ② 배송사 정규화(QS.normCarrier — STEP2-3 정본) 매칭으로 후보 좁힌 뒤 요금 일치로 확정
  let cands = fGroups;
  const nc = (typeof QS !== 'undefined' && QS.normCarrier) ? QS.normCarrier : null;
  const wantCarrier = (nc && it.carrier) ? nc(it.carrier) : '';
  if (wantCarrier) {
    const byCarrier = fGroups.filter(g => nc(g.transcName || g.ShippingName || '') === wantCarrier);
    if (byCarrier.length) cands = byCarrier;   // 배송사 매칭되는 F그룹으로 좁힘 (안 되면 전체 F에서 요금매칭)
  }
  const byFee = cands.find(g => Math.round(+g.ShippingFee || 0) === want);
  if (byFee) return { group: byFee };
  if (cands.length === 1) return { group: cands[0] };   // 배송사 매칭 후 후보 유일 → 그것

  // ⭐ v5.13.71 — 사장님 보고: "왜 자꾸 배송비 오류날까" — 원인 진단에 콘솔(DevTools)이
  //   필요 없도록, 매칭 후보 목록 자체를 화면 로그에 보이는 reason 문자열에 그대로 남긴다.
  const candList = cands.slice(0, 6).map(g => `#${g.ShippingNo}(¥${Math.round(+g.ShippingFee||0)}·${g.transcName||g.ShippingName||'?'})`).join(', ');
  return { group: null, reason: `배송사=${it.carrier || '?'}${wantCarrier ? `(${wantCarrier})` : ''} · ¥${want}에 맞는 배송템플릿 없음/모호(후보 ${cands.length}개: ${candList})` };
}

async function pushShippingForItems(items) {
  // ⭐ 2026-07-28: setPriceAndQty(skipBlocked)와 동일한 방어를 배송비 반영에도 이식.
  //   품절/단종/판매중지 상품은 애초에 배송비 API 호출 자체를 태우지 않고 스킵한다.
  //   (재고와 달리 "의도적 단일 조작"으로 판매중지 상품 배송비만 따로 바꿀 이유가 없어
  //   opt-in 플래그 없이 항상 적용 — setPriceAndQty의 skipBlocked=true와 동일 판정 기준)
  let blockedSkipped = 0;
  const targets = items.filter(it => {
    if (!it.code) return false;
    if (!(it.shippingNo || +it.customerShipJpy >= 0)) return false;
    const sq = (it.qty === undefined || it.qty === null || it.qty === '') ? null : +it.qty;
    const reason = it.status === 'S3' ? '단종'
                 : it.status === 'S1' ? '판매중지/품절대기'
                 : (it.status === 'S2' && sq === 0) ? '품절'
                 : '';
    if (reason) {
      blockedSkipped++;
      console.log(`[Shipping Skip] ItemCode: ${it.code} - 상태(${reason})로 인해 배송비 반영 제외`);
      log(`⏭️ [배송비 스킵] ${it.code} — ${reason} 상태로 반영 제외`, 'warn');
      return false;
    }
    return true;
  });
  if (!targets.length) return { ok: false, reason: 'no-target', blockedSkipped };

  // ⭐ 2026-07-27: 사장님 실측 로그로 확인됨 — F타입 그룹만 골라 보내는데도 53개 전부
  //   "Object reference not set..."로 실패(성공 0개). 후보 ShippingNo가 겨우 2~3개뿐인데
  //   전부 실패한다는 건 그룹 선택 로직 문제가 아니라, 그 ShippingNo 자체가 QSM 쪽에서
  //   이미 삭제/변경돼 무효화됐는데 우리 쪽 캐시(_deliveryGroups, 세션 내 or storage 복원본)만
  //   옛 값을 들고 있을 가능성이 높다. 대량 반영 직전엔 캐시를 쓰지 말고 매번 새로 조회한다
  //   (배송 그룹은 자주 안 바뀌는 데이터라 API 호출 1번 늘어나는 비용은 감수할 만함).
  const groups = await fetchDeliveryGroups();

  let okN = 0, fail = 0, skipped = 0;
  for (const it of targets) {
    // ★ AddSRcode1은 type:'F' 그룹만 — it.shippingNo(메인·X타입 가능)를 그대로 쓰지 않는다
    const { group, skip, reason } = _pickAddShipGroup(it, groups);
    if (!group) {
      if (skip) { skipped++; log(`⏭️ 배송비 반영 스킵 ${it.code}: ${reason}`, 'info'); }
      else { fail++; log(`⚠️ 배송비 반영 실패 ${it.code}: ${reason}`, 'warn'); }
      continue;
    }
    const shippingNo = group.ShippingNo;
    const feeLabel = Math.round(+group.ShippingFee || 0);

    // ⛔ v5.13.81 근본원인 재확정(2026-08-04): v5.13.80은 "보낼 값이 it.shippingNo(로컬
    //   캐시)와 같으면 스킵"이었는데, 사장님이 준 두 번째 재현 로그를 보면 **기존값이 아예
    //   없던(최초설정) 상품 4건도 100% 같은 null-ref로 실패**했다. 로컬 캐시가 비어있던
    //   경우까지 실패한다는 건 "로컬 캐시와 같아서 거부"가 아니라 "QSM 서버의 실제 현재값과
    //   같아서 거부"라는 뜻 — 로컬 캐시는 애초에 신뢰할 근거가 없었다(비어있어도 서버엔 이미
    //   그 값이 걸려있을 수 있음). → 로컬 캐시를 믿지 않고, 푸시 직전 GetItemDetailInfo로
    //   그 상품의 **실제 현재 ShippingNo를 매번 새로 조회**해서 비교한다. 같으면 스킵(이미
    //   QSM에 반영됨), 다르면만 실제로 전송한다. 상품당 API 호출이 1회 늘지만
    //   syncCustomerShipFees도 이미 동일 API를 상품당 1회씩 쓰고 있어 선례가 있고,
    //   정확성이 우선이다(CLAUDE.md §11 — "ok:true/캐시가 실제 반영을 의미하는지 항상 의심").
    let liveShipNo = '', liveDetail = null;
    try {
      const dRes = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: String(it.code) }, '1.2');
      if (dRes?.ok) {
        liveDetail = Array.isArray(dRes.result) ? dRes.result[0] : (dRes.result || dRes.full?.ResultObject);
        liveShipNo = String(liveDetail?.ShippingNo ?? liveDetail?.shippingNo ?? liveDetail?.ShippingFeeNo ?? liveDetail?.DeliveryGroupNo ?? liveDetail?.shippingFeeCode ?? '').trim();
      }
    } catch (_) { /* 조회 실패 시 _setMainShippingViaUpdateGoods 내부에서 재조회 시도 */ }

    console.log(`[QLens-Ship] 🔍 그룹선택 진단 ${it.code} — 로컬캐시it.shippingNo:${it.shippingNo||'(없음)'} / QSM실측:${liveShipNo||'(조회실패)'} → 전송예정 ShippingNo:${shippingNo}(¥${feeLabel}·${group.ShippingType})`);

    if (liveShipNo && String(shippingNo) === liveShipNo) {
      it.shippingNo = liveShipNo; // 로컬 캐시를 실측값으로 정정
      skipped++;
      log(`⏭️ 배송비 반영 스킵(QSM 실측 확인·이미 동일) ${it.code}: ShippingNo ${shippingNo}·¥${feeLabel} — 실시간 조회 결과 QSM에 이미 같은 값이 걸려있음`, 'info');
      continue;
    }

    // ★ v5.13.105: 폐기된 SetGoodsSubDeliveryGroup(항상 null-ref) 대신
    //   검증된 UpdateGoods(v1.1)로 메인 배송템플릿(ShippingNo)을 교체 + read-back 검증.
    const res = await _setMainShippingViaUpdateGoods(it, shippingNo, liveDetail);
    console.log(`[QLens-Ship] ${it.code} → ShippingNo ${shippingNo}(¥${feeLabel}·${group.ShippingType}) 최종 결과:`, JSON.stringify({ ok: res?.ok, verified: res?.verified, error: res?.error })?.slice(0, 400));
    if (res?.ok) {
      okN++; it.shippingNo = shippingNo;
      log(`✅ 배송비 반영 ${it.code}: ShippingNo ${shippingNo}·¥${feeLabel}${res.verified ? ' ✓실반영확인' : ''}`, 'ok');
    } else {
      fail++;
      log(`⚠️ 배송비 반영 실패 ${it.code}: ${res?.error || '실패'} [보낸값: ShippingNo=${shippingNo}, ¥${feeLabel}, type=${group.ShippingType || '?'}]`, 'warn');
    }
    await new Promise(r => setTimeout(r, 200));
  }
  skipped += blockedSkipped;
  if (okN || skipped || fail) log(`📮 QSM 배송비 반영 ${okN}개 성공${fail ? ` / ${fail}개 실패` : ''}${skipped ? ` / ${skipped}개 스킵` : ''}`, fail ? 'warn' : 'ok');
  return { ok: okN > 0, okN, fail, skipped, blockedSkipped };
}

// ★ v1.9.29: 셀러 배송 그룹(배송비 템플릿) 목록 조회 — 공용. 조회 성공 시 캐시 + 드롭다운 갱신
async function fetchDeliveryGroups() {
  let groups = [];
  try {
    const gr = await qsmCall('ItemsLookup.GetSellerDeliveryGroupInfo', {}, '1.0');
    const ro = gr?.result || gr?.full?.ResultObject || gr?.ResultObject;
    groups = Array.isArray(ro) ? ro : (ro && ro.ShippingNo !== undefined ? [ro] : []);
  } catch (e) { console.warn('[QLens-Ship] 배송 그룹 조회 실패:', e.message); }
  console.log('[QLens-Ship] 배송 그룹:', groups.map(g => ({ no: g.ShippingNo, fee: g.ShippingFee, type: g.ShippingType, name: g.transcName || g.ShippingName })));
  if (groups.length) {
    _deliveryGroups = groups;
    storageSet({ lensDeliveryGroups: groups });
    renderTable();  // 고객배송비 칸을 드롭다운으로 갱신
  }
  return groups;
}

// ★ v1.9.29: 배송비 조회 — 셀러 배송 그룹 목록을 모달로 표시
async function showDeliveryGroups() {
  setOv?.('배송비 그룹 조회 중...', 30);
  showOv?.('배송비 조회', 'QSM 셀러 배송 그룹 조회 중...', 30);
  const groups = await fetchDeliveryGroups();
  hideOv?.();
  if (!groups.length) { showError?.('배송 그룹을 조회하지 못했습니다 (QSM 인증/권한 확인)', 'qsm'); return; }

  const rows = groups
    .sort((a, b) => (+a.ShippingFee || 0) - (+b.ShippingFee || 0))
    .map(g => {
      const fee = +g.ShippingFee || 0;
      const free = g.ShippingType === 'M' || fee === 0;
      return `<div class="preview-row">
        <div class="preview-name">${g.transcName || g.ShippingName || '-'} <span style="color:var(--text3);font-size:10px">/ ${g.ShippingType || ''}${g.Oversea === 'Y' ? ' · 해외' : ''}</span></div>
        <span class="preview-price" style="color:var(--text3);font-size:11px">No.${g.ShippingNo}</span>
        <span class="preview-arrow"></span>
        <span class="preview-new ${free ? 'normal' : ''}">${free ? '무료' : '¥' + fee.toLocaleString()}</span>
      </div>`;
    }).join('');

  const modal = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = `🚚 QSM 배송비 그룹 (${groups.length}개)`;
  document.getElementById('modalBody').innerHTML = '셀러센터에 등록된 배송비 템플릿입니다. 상품 배송비는 이 그룹(ShippingNo) 단위로만 지정됩니다.';
  document.getElementById('modalPreview').style.display = 'block';
  document.getElementById('modalPreview').innerHTML = rows;
  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm'; okBtn.style.background = ''; okBtn.textContent = '닫기';
  okBtn.onclick = () => modal.classList.remove('show');
  document.getElementById('modalCancel').onclick = () => modal.classList.remove('show');
  modal.classList.add('show');
}

/* ══════════════════════════════════════════════════════
   ★ v1.9.29: 변경사항 저장 + QSM 가격 반영 (수동 일괄)
   - 인라인 수정은 더 이상 자동저장 안 됨 → 이 버튼으로 일괄 처리
   - dirty 상품의 curPrice(화면 등록가)를 QSM에 푸시 + 시트 저장
   - loadProducts(가져오기) 안 함 → 내 수정값이 QSM 기존값으로 덮어써지지 않음
══════════════════════════════════════════════════════ */
async function saveAndPushDirty() {
  const r = getRates();
  const modeLabel = { normal:'평상시', megapon:'🟦 메가포', megawari:'🟥 메가와리' }[currentMode] || '평상시';
  const dirtyItems = allProducts.filter(it => _dirty.has(it.code));

  // ★ v1.9.31: 메가포/메가와리 모드 인식
  //   모드 전환만으론 dirty가 안 되므로(과거: "변경할 게 없다"), 비평상시 모드에선
  //   "모드가격 ≠ 현재 등록가"인 상품을 찾아 그 모드가격을 curPrice에 반영(시트=QSM 동일값).
  //   평상시 모드는 기존대로 dirty 상품의 curPrice를 그대로 푸시.
  let priceItems;
  if (currentMode === 'normal') {
    if (!dirtyItems.length) { toast('변경된 상품이 없습니다 (먼저 가격 등을 수정하세요)', 'info'); return; }
    priceItems = dirtyItems.filter(it => it.code && it.curPrice > 0);
  } else {
    priceItems = [];
    allProducts.forEach(it => {
      if (!it.code) return;
      const base = it.basePrice || calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
      const mp = currentMode === 'megapon' ? calcMegaponPrice(base, r) : calcMegawariPrice(base, r);
      if (mp > 0 && mp !== it.curPrice) {
        pushUndo(it.code, 'curPrice', it.curPrice || 0, mp, `${modeLabel} 가격 일괄 반영`);
        it.curPrice = mp;       // curPrice = 모드가격 → 시트·QSM 동일값
        _dirty.add(it.code);    // 시트 저장 대상에도 포함
        priceItems.push(it);
      }
    });
    if (!priceItems.length && !dirtyItems.length) {
      toast(`${modeLabel} 가격이 모두 현재 등록가와 같습니다 (반영할 변경 없음)`, 'info'); return;
    }
  }
  console.log('[QLens-Save] 모드:', currentMode, '| 가격 푸시 대상:', priceItems.length, '개 | dirty:', dirtyItems.length, '개');

  const shipItems = dirtyItems.filter(it => it.code && (it.shippingNo || +it.customerShipJpy > 0));
  console.log('[QLens-Save] QSM 배송비 반영 대상(ShippingNo/custShip):', shipItems.length, '개');

  // ① QSM 가격 + 배송비 푸시
  //   ★ v5.13.106(사장님 확정): 저장 = 무조건 "시트 + QSM 동시 반영". 예전의 "[취소]=시트만 저장"
  //     옵션은 "저장 눌렀는데 QSM에 안 갔다"는 혼동의 원인이라 제거 — 이제 [취소]하면 아무것도
  //     안 하고 중단한다(변경분은 dirty로 유지되므로 다시 저장 누르면 됨).
  //     QSM 반영 대상이 아예 없는 변경(소싱가·URL·메모 등 시트 전용)은 확인창 없이 바로 시트 저장.
  let qsmPushed = false;
  if (priceItems.length || shipItems.length) {
    const ok = confirm(
      `${currentMode === 'normal' ? `변경된 상품 ${dirtyItems.length}개` : `${modeLabel} 모드 일괄 반영`}\n\n` +
      `• QSM 가격 반영: ${priceItems.length}개 (화면 판매가 ¥)\n` +
      `• QSM 배송비 반영: ${shipItems.length}개 (선택한 배송 그룹)\n` +
      `• 스프레드시트 저장: 수정분 전체\n\n` +
      `진행할까요? (QSM과 시트에 동시 반영됩니다)`
    );
    if (!ok) { toast('저장 취소됨 — 변경분은 유지됩니다', 'info'); return; }
    if (priceItems.length) {
      // ★ 대량 동기화 안전장치: 품절/단종/판매중지 상품은 재고·가격 업데이트에서 자동 제외
      const pushRes = await setPriceAndQty(priceItems, { perItemPrice: true, skipBlocked: true });
      console.log('[QLens-Save] QSM 가격 푸시 결과:', JSON.stringify(pushRes));
    }
    if (shipItems.length) {
      const shipRes = await pushShippingForItems(shipItems);
      console.log('[QLens-Save] QSM 배송비 푸시 결과:', JSON.stringify(shipRes));
    }
    qsmPushed = true;
  } else {
    console.warn('[QLens-Save] ⚠️ QSM 반영 대상 없음 — 소싱가/URL 등 시트 전용 변경만 저장');
  }

  // ② 시트 저장 — ★ QSM 푸시 여부와 무관하게 항상 실행
  if (!_webhookUrl) {
    toast('⚠️ 시트가 연결되지 않아 저장 못함 (설정에서 webhook 연결 필요)', 'err');
    return;  // _dirty 유지 → 연결 후 재시도 가능
  }
  try {
    const _dirtyAll = allProducts.filter(it => _dirty.has(it.code));
    await savePartialToSheet(_dirtyAll);   // ★ v1.9.31: 수정분만 부분 저장 (전체 재작성 회피 → 빠름)
    log('📤 변경사항 시트 저장 완료 (수정분만)', 'ok');
    renderTable();   // ★ 모드가격 반영분(curPrice 변경)을 인라인 칸에 즉시 반영
    document.querySelectorAll('.inline-input.dirty').forEach(el => el.classList.remove('dirty'));
    document.querySelectorAll('.dirty-row').forEach(el => el.classList.remove('dirty-row'));
    if (qsmPushed) toast('✅ 시트 저장 + QSM 반영 완료', 'ok');
  } catch (e) {
    // ★ 실패 시 _dirty 유지(재시도 가능) + 명확한 에러 표시 (가짜 성공 토스트 제거)
    log('⚠️ 시트 저장 실패: ' + e.message, 'warn');
    toast('❌ 시트 저장 실패: ' + e.message + ' — 변경분 유지됨, 다시 시도하세요', 'err');
  }
}

/* ══════════════════════════════════════════════════════
   ★ v1.9.29: 정산 CSV(sellingreport)로 상품별 수수료율 자동 매핑
   - 평상시(메가할인 N) 주문에서 실효 수수료율 = Qoo10서비스수수료 ÷ 상품결제금
   - 상품코드별 중앙값을 0.5% 단위로 반올림하여 it.qFeeRate에 반영
   - 메가할인(Y) 주문은 수수료율이 왜곡되므로 제외
══════════════════════════════════════════════════════ */
function _parseSettlementCSV(text) {
  const rows = []; let row = [], cur = '', inQ = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { if (inQ && text[i+1] === '"') { cur += '"'; i++; } else inQ = !inQ; }
    else if (c === ',' && !inQ) { row.push(cur); cur = ''; }
    else if ((c === '\n' || c === '\r') && !inQ) { if (cur !== '' || row.length) { row.push(cur); rows.push(row); row = []; cur = ''; } if (c === '\r' && text[i+1] === '\n') i++; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

/* ══════════════════════════════════════════════════════
   📤 CSV 가져오기 — 기존 마진계산기/상품관리 데이터를
   한국어 상품명으로 매칭해 소싱처·링크·소싱가 채우기 (없으면 신규 행 추가)
══════════════════════════════════════════════════════ */
// 매칭용 정규화 (공백/특수문자 제거 + 소문자 — 표기 차이 흡수, 그래도 '정확 일치'만)
function _csvNorm(s) {
  return String(s || '').toLowerCase().replace(/[\s\[\]()（）【】·,./_\-]/g, '').trim();
}
// 헤더 키워드로 열 자동 추측 (없으면 -1)
function _guessCol(header, keywords) {
  for (let i = 0; i < header.length; i++) {
    const h = _csvNorm(header[i]);
    if (h && keywords.some(k => h.includes(k))) return i;
  }
  return -1;
}

// ★ v5.13.0: 📤 CSV 가져오기 버튼 하나로 3가지 형식을 모두 받는다 — 헤더로 자동 판별해 라우팅.
//   ① 장바구니번호 열 → 실측배송비 CSV(loadRealShipCsv, 과거 정산 소급용 세션 캐시)
//   ② PackingNo 열   → MIR 실측배송비 CSV(loadMirShipCsv, 위와 동일 용도)
//   ③ 그 외          → 기존 상품 매칭 가져오기(showCsvImportModal, 소싱처·소싱가 등 채움)
//   (예전엔 🚚 실측배송비 CSV / 📦 MIR 실측배송비 CSV 전용 버튼이 따로 있었음 — 버튼 수를 줄이기 위해 통합)
async function handleCsvImportFile(file) {
  try {
    const text = await file.text();
    const rows = _parseSettlementCSV(text);
    const header = (rows[0] || []).map(h => String(h || '').trim());
    const dataRows = rows.slice(1).filter(r => r.some(c => String(c).trim() !== ''));
    if (!header.length || !dataRows.length) { toast('CSV에 데이터가 없습니다', 'err'); return; }

    if (header.includes('장바구니번호') && (header.includes('실제배송비원') || header.includes('실제포장비원'))) {
      await loadRealShipCsv(file);
      return;
    }
    if (header.includes('PackingNo')) {
      await loadMirShipCsv(file);
      return;
    }
    showCsvImportModal(header, dataRows);
  } catch (e) {
    toast('❌ CSV 읽기 실패: ' + e.message, 'err');
  }
}

function showCsvImportModal(header, dataRows) {
  document.getElementById('csvImportBackdrop')?.remove();

  const opts = (guess, withNone) =>
    (withNone ? '<option value="-1">(없음)</option>' : '') +
    header.map((h, i) => `<option value="${i}" ${i === guess ? 'selected' : ''}>${i + 1}열: ${(h || '(빈 헤더)').replace(/</g, '&lt;')}</option>`).join('');

  const gCode  = _guessCol(header, ['itemcode', '상품코드', '상품번호', 'goodscode', '품번', 'item_no', '큐텐코드']);
  const gName  = _guessCol(header, ['상품명', '품명', '제품명', '관리코드', 'sellercode', '판매자', '상품', '이름', 'name', '한국어', '품목']);
  const gSite  = _guessCol(header, ['소싱처', '판매처', '매입처', '구매처', '사이트', '쇼핑몰', 'site', '출처', '채널']);
  const gUrl   = _guessCol(header, ['url', 'link', '링크', '주소', '소싱url', '소싱링크', '페이지']);
  const gPrice = _guessCol(header, ['소싱가', '매입가', '구매가', '원가', '사입가', '단가', 'price', 'cost', '금액', '가격']);
  const gWeight= _guessCol(header, ['무게', '중량', 'weight', 'kg']);
  const gMargin= _guessCol(header, ['마진', 'margin']);
  const defType = gCode >= 0 ? 'code' : 'seller';
  const defKey  = gCode >= 0 ? gCode : gName;
  const SS = 'flex:1;padding:8px;border-radius:7px;border:1px solid var(--border,#2e2e45);background:var(--bg3,#1c1c2e);color:var(--text,#eee);font-size:12px';
  const sel = (id, g, none) => `<select id="${id}" style="${SS}">${opts(g, none)}</select>`;
  const rowEl = (label, inner) => `<div style="display:flex;align-items:center;gap:10px;margin-bottom:9px"><div style="flex:0 0 175px;font-size:12px;font-weight:600;color:var(--text2,#8aa)">${label}</div>${inner}</div>`;

  const bd = document.createElement('div');
  bd.id = 'csvImportBackdrop';
  bd.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  bd.innerHTML = `
    <div style="background:var(--bg2,#14141f);border:1px solid var(--border,#2e2e45);border-radius:12px;max-width:580px;width:100%;max-height:90vh;overflow:auto;padding:22px;color:var(--text,#eee)">
      <div style="font-size:16px;font-weight:800;margin-bottom:4px">📤 CSV 가져오기 — 열 지정</div>
      <div style="font-size:12px;color:var(--text2,#8aa);margin-bottom:14px">CSV ${dataRows.length}행. 무엇을 기준으로 큐렌즈 상품과 연결할지와, 각 값이 어느 열인지 골라주세요.</div>
      ${rowEl('매칭 종류', `<select id="csvMatchType" style="${SS}"><option value="seller" ${defType==='seller'?'selected':''}>판매자 관리코드 / 한국어 상품명</option><option value="code" ${defType==='code'?'selected':''}>큐텐 상품코드(ItemCode) — 가장 정확</option></select>`)}
      ${rowEl('매칭 열 ★', sel('csvMapKey', defKey, false))}
      ${rowEl('소싱처', sel('csvMapSite', gSite, true))}
      ${rowEl('소싱처 링크(URL)', sel('csvMapUrl', gUrl, true))}
      ${rowEl('소싱가(₩) ★', sel('csvMapPrice', gPrice, true))}
      ${rowEl('무게(kg) — 선택', sel('csvMapWeight', gWeight, true))}
      ${rowEl('마진율(%) — 선택', sel('csvMapMargin', gMargin, true))}
      ${rowEl('매칭 안 되는 행', `<select id="csvUnmatched" style="${SS}"><option value="skip" selected>건너뜀 (중복 방지·추천)</option><option value="add">신규 행으로 추가</option></select>`)}
      <div id="csvImportPreview" style="margin-top:12px;padding:11px 13px;background:var(--bg3,#1c1c2e);border-radius:8px;font-size:12px;line-height:1.7;color:var(--text2,#8aa);min-height:20px">아래 [미리보기]를 눌러 매칭 결과를 확인하세요.</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
        <button id="csvImportCancel" style="padding:9px 16px;border-radius:8px;border:1px solid var(--border,#2e2e45);background:transparent;color:var(--text2,#8aa);font-weight:700;cursor:pointer">취소</button>
        <button id="csvImportPreviewBtn" style="padding:9px 16px;border-radius:8px;border:1px solid var(--blue,#3d9eff);background:transparent;color:var(--blue,#3d9eff);font-weight:700;cursor:pointer">🔍 미리보기</button>
        <button id="csvImportApply" style="padding:9px 16px;border-radius:8px;border:none;background:linear-gradient(135deg,#1a73e8,#4f9eff);color:#fff;font-weight:800;cursor:pointer">✅ 가져오기</button>
      </div>
    </div>`;
  document.body.appendChild(bd);

  const readMap = () => ({
    matchType: document.getElementById('csvMatchType').value,
    key:    +document.getElementById('csvMapKey').value,
    site:   +document.getElementById('csvMapSite').value,
    url:    +document.getElementById('csvMapUrl').value,
    price:  +document.getElementById('csvMapPrice').value,
    weight: +document.getElementById('csvMapWeight').value,
    margin: +document.getElementById('csvMapMargin').value,
    unmatched: document.getElementById('csvUnmatched').value,
  });
  // 매칭 계산 (matchType: code=ItemCode 정확매칭 / seller=판매자관리코드·한국어상품명)
  const computeImport = (m) => {
    const idx = {};
    allProducts.forEach(p => {
      const k = m.matchType === 'code' ? _csvNorm(p.code) : _csvNorm(p.sellerCode || p.seller || '');
      if (k) idx[k] = p;
    });
    let matched = 0, unmatched = 0, skipped = 0;
    const plan = [];
    dataRows.forEach(r => {
      const matchVal = (r[m.key] || '').trim();
      const key = _csvNorm(matchVal);
      if (!key) { skipped++; return; }
      const nm = m.matchType === 'seller' ? matchVal : (gName >= 0 ? ((r[gName] || '').trim() || matchVal) : matchVal);
      const code = m.matchType === 'code' ? matchVal : '';
      const price = m.price >= 0 ? parseInt(String(r[m.price]).replace(/[^\d]/g, '')) || 0 : 0;
      const site  = m.site  >= 0 ? (r[m.site] || '').trim() : '';
      const url   = m.url   >= 0 ? (r[m.url] || '').trim()  : '';
      const wt    = m.weight>= 0 ? parseFloat(String(r[m.weight]).replace(/[^\d.]/g, '')) || 0 : 0;
      const mg    = m.margin>= 0 ? parseFloat(String(r[m.margin]).replace(/[^\d.]/g, '')) || 0 : 0;
      const hit = idx[key];
      if (hit) matched++; else unmatched++;
      plan.push({ nm, code, key, price, site, url, wt, mg, hit });
    });
    return { matched, unmatched, skipped, plan };
  };

  document.getElementById('csvImportCancel').onclick = () => bd.remove();
  document.getElementById('csvImportPreviewBtn').onclick = () => {
    const m = readMap();
    if (m.key < 0) { toast('매칭 열을 골라주세요', 'err'); return; }
    const { matched, unmatched, skipped, plan } = computeImport(m);
    const willAdd = m.unmatched === 'add';
    const sample = plan.slice(0, 5).map(p =>
      `${p.hit ? '✅ 매칭' : (willAdd ? '➕ 신규' : '⤬ 건너뜀')} · ${(p.nm || p.key).slice(0, 22)} ${p.price ? '₩' + p.price.toLocaleString() : ''}`).join('<br>');
    document.getElementById('csvImportPreview').innerHTML =
      `<b style="color:var(--text,#eee)">매칭 ${matched}개</b> · 미매칭 ${unmatched}개(${willAdd ? '신규추가' : '건너뜀'})${skipped ? ` · 빈 행 ${skipped}` : ''}<br>` +
      `<span style="color:var(--text3,#667)">${sample || '대상 없음'}${plan.length > 5 ? '<br>…' : ''}</span>`;
  };
  document.getElementById('csvImportApply').onclick = () => {
    const m = readMap();
    if (m.key < 0)  { toast('매칭 열을 골라주세요', 'err'); return; }
    if (m.price < 0 && m.site < 0 && m.url < 0) { toast('가져올 값(소싱가/소싱처/링크) 중 하나는 골라주세요', 'err'); return; }
    applyCsvImport(computeImport(m).plan, m.unmatched);
    bd.remove();
  };
}

async function applyCsvImport(plan, unmatchedMode) {
  const r = getRates();
  let matched = 0, changed = 0, added = 0, skipped = 0;
  plan.forEach(p => {
    if (p.hit) {
      const it = p.hit;
      let ch = false;
      if (p.site)  { it.sourcingSite = p.site; ch = true; }
      if (p.url)   { it.sourceUrl = p.url; if (!it.sourcingSite) it.sourcingSite = detectSourcingSite(it); it.sourceCode = generateSourceCode(it.brand, p.url); ch = true; }
      if (p.price) { it.sourcePrice = p.price; ch = true; }
      if (p.wt)    { it.weight = p.wt; ch = true; }
      if (p.mg)    { it.marginRate = p.mg; ch = true; }
      if (ch) {
        it.basePrice = calcBasePrice(it.sourcePrice, it.shipFee, it.marginRate, rateFor(it, r), it.customerShipJpy, 0, it.carrier);
        if (it.code) _dirty.add(it.code);
        changed++;
      }
      matched++;
    } else if (unmatchedMode === 'add') {
      const np = {
        code: p.code || '', seller: p.nm, sellerCode: p.nm, name: '', brand: '',
        status: 'S2', sourcingSite: p.site || (p.url ? detectSourcingSite({ sourceUrl: p.url }) : ''),
        sourceUrl: p.url || '', sourcePrice: p.price || 0,
        sourceCode: p.url ? generateSourceCode('', p.url) : '',
        weight: p.wt || QM.DEFAULTS.weightKg, carrier: '', marginRate: p.mg || '',
        curPrice: 0, customerShipJpy: 0, basePrice: 0, memo: 'CSV 가져오기',
        itemType: 'single', componentCount: 0, qFeeRate: '',
      };
      np.basePrice = calcBasePrice(np.sourcePrice, np.shipFee, np.marginRate, rateFor(np, r), np.customerShipJpy, 0, np.carrier);
      if (np.code) _dirty.add(np.code);
      allProducts.push(np);
      added++;
    } else {
      skipped++;  // 미매칭 건너뜀 (중복 방지)
    }
  });
  _saveLocalCache().catch(() => {});
  applyFilter(); updateSummary();
  log(`CSV 가져오기: 매칭 ${matched}(실변경 ${changed}), 신규 ${added}, 미매칭건너뜀 ${skipped}`, 'ok');
  // ★ 매칭은 됐지만 채워진 값이 0이면(소싱가/소싱처/링크 열 미지정) — 변화 없음을 명확히 안내
  if (matched > 0 && changed === 0 && added === 0) {
    toast(`⚠️ 매칭 ${matched}개지만 채워진 값이 없습니다 — 가져오기 모달에서 '소싱가/소싱처/링크' 열이 (없음)이 아닌지 확인하세요`, 'err');
    return;
  }
  if (changed === 0 && added === 0) {
    toast('가져올 변경사항이 없습니다 (매칭/값 열을 확인하세요)', 'err');
    return;
  }
  // ★ 가져온 데이터를 스프레드시트에 바로 자동 저장 (신규 행은 변경감지가 안 돼 수동저장이 누락되던 문제 방지)
  if (_webhookUrl) {
    try {
      await saveToSheet();
      toast(`✅ 시트 저장 완료 — 값 채움 ${changed}개${added ? `, 신규 ${added}` : ''}${skipped ? `, 미매칭 ${skipped}건너뜀` : ''}`, 'ok');
    } catch (e) {
      toast(`⚠️ 가져오기 ${matched + added}개 (시트 저장 실패: ${e.message}) — [📤 시트에 저장] 다시 시도`, 'err');
    }
  } else {
    toast(`✅ 가져오기 완료 — 매칭 ${matched}, 신규 ${added}. 시트 webhook 연결 후 [📤 시트에 저장]`, 'err');
  }
}

// 📥 양식 내보내기 — 현재 큐렌즈 상품을 ItemCode 포함 CSV로 다운로드
//   (엑셀에서 소싱가만 채워 다시 [📤 CSV 가져오기] → ItemCode로 100% 정확 매칭)
function exportCurrentToCsv() {
  if (!allProducts.length) {
    toast('내보낼 상품이 없습니다 — 먼저 [상품 불러오기] 또는 [시트 불러오기]', 'err'); return;
  }
  const header = ['ItemCode', '한국어상품명', '일본어상품명', '소싱처', '소싱처URL', '소싱가(원)', '무게(kg)', '마진율(%)'];
  const esc = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const lines = [header.join(',')];
  allProducts.forEach(p => {
    lines.push([
      p.code || '', p.sellerCode || p.seller || '', p.name || '',
      p.sourcingSite || '', p.sourceUrl || '', p.sourcePrice || '', p.weight || '', p.marginRate || '',
    ].map(esc).join(','));
  });
  // ﻿(BOM) — 한글 엑셀에서 깨짐 방지
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `큐렌즈_상품양식_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`📥 ${allProducts.length}개 양식 다운로드 — 엑셀에서 소싱가만 채워 [📤 CSV 가져오기]로 다시 올리세요`, 'ok');
}

/* ══ v1.9.4: 실측 배송비·포장비 반영 ═══════════════════════════════════════
   배대지(KSE 등) 청구서·포장대행지(캐리투제이 등) 명세서에서 뽑아낸 실측값을
   "장바구니번호"로 정산CSV와 조인해, 추정치(무게×요율표) 대신 실제 원가로 계산한다.
   - _realShipMap[장바구니번호] = { shipKrw, packKrw }  ← 🚚 실측배송비 CSV
   - _mirPackingMap[PackingNo]  = shipKrw               ← 📦 MIR 실측배송비 CSV
     (장바구니번호로 안 붙는 배송사는 QSM API로 주문의 PackingNo를 조회해 대조)
   ⚠️ 세션 메모리에만 있음 — 시트에 저장되는 값이 아니라 매번 다시 올려야 한다.
   ══════════════════════════════════════════════════════════════════════ */
let _realShipMap  = {};   // 장바구니번호 → { shipKrw, packKrw }
let _mirPackingMap = {};  // PackingNo(JPP...) → shipKrw

function _parseGenericCsv(text) {
  const rows = _parseSettlementCSV(text);
  const header = (rows[0] || []).map(h => String(h || '').trim());
  const dataRows = rows.slice(1).filter(r => r.some(c => String(c).trim() !== ''));
  return { header, dataRows };
}

async function loadRealShipCsv(file) {
  try {
    const { header, dataRows } = _parseGenericCsv(await file.text());
    const idx = {}; header.forEach((h, i) => idx[h] = i);
    if (idx['장바구니번호'] === undefined) { toast('실측배송비 CSV 형식 오류 — "장바구니번호" 열이 없습니다', 'err'); return; }
    const map = {};
    dataRows.forEach(r => {
      const cart = String(r[idx['장바구니번호']] || '').trim();
      if (!cart) return;
      const shipKrw = idx['실제배송비원'] !== undefined ? parseFloat(String(r[idx['실제배송비원']]).replace(/[^\d.-]/g, '')) : NaN;
      const packRaw = idx['실제포장비원'] !== undefined ? String(r[idx['실제포장비원']]).trim() : '';
      const packKrw = packRaw !== '' ? parseFloat(packRaw.replace(/[^\d.-]/g, '')) : NaN;
      map[cart] = {
        shipKrw: Number.isFinite(shipKrw) ? shipKrw : null,
        packKrw: Number.isFinite(packKrw) ? packKrw : null,
      };
    });
    _realShipMap = map;
    const withPack = Object.values(map).filter(v => v.packKrw != null).length;
    toast(`✅ 실측배송비 ${Object.keys(map).length}건 로드 (포장비 포함 ${withPack}건) — 과거 정산 소급에 반영됩니다`, 'ok');
  } catch (e) { toast('실측배송비 CSV 읽기 실패: ' + e.message, 'err'); }
}

async function loadMirShipCsv(file) {
  try {
    const { header, dataRows } = _parseGenericCsv(await file.text());
    const idx = {}; header.forEach((h, i) => idx[h] = i);
    if (idx['PackingNo'] === undefined) { toast('MIR 실측배송비 CSV 형식 오류 — "PackingNo" 열이 없습니다', 'err'); return; }
    const map = {};
    dataRows.forEach(r => {
      const pn = String(r[idx['PackingNo']] || '').trim();
      if (!pn) return;
      const shipKrw = idx['실제배송비원'] !== undefined ? parseFloat(String(r[idx['실제배송비원']]).replace(/[^\d.-]/g, '')) : NaN;
      if (Number.isFinite(shipKrw)) map[pn] = shipKrw;
    });
    _mirPackingMap = map;
    toast(`✅ MIR 실측배송비 ${Object.keys(map).length}건 로드 — 장바구니번호 미매칭 주문만 PackingNo로 대조합니다`, 'ok');
  } catch (e) { toast('MIR 실측배송비 CSV 읽기 실패: ' + e.message, 'err'); }
}

// 소싱가·배송비·포장비(override 가능)로 구입원가/마진 계산 — 건A 최초계산·MIR보강 재계산 공용
function _computeSettleCost(it, ri, intlShipKrw, packAgentOverrideKrw, settleAmt, rr0) {
  const overrides = {
    sourcePriceKrw: it.sourcePrice || 0,
    intlShipKrw,
    custShipJpy:    it.customerShipJpy || 0,
    exchangeRate:   rr0.exchangeRate,
    feeRatePct:     ri.qFeeRate,
    // ★ 2026-07-26: 배송사별 포장방식 분기 (usePackAgentFor 참조)
    usePackAgent:   usePackAgentFor(it.carrier),
  };
  if (packAgentOverrideKrw != null) overrides.packAgentCostKrw = packAgentOverrideKrw;
  const s = QM.normalize(Object.assign({}, costInputs(), overrides));
  const C = QM.totalCostKrw(s);
  return {
    costKrw:   Math.round(C),
    marginKrw: Math.round(settleAmt * rr0.exchangeRate + QM.vatRefundKrw(s) - C),   // 실정산₩+부가세환급−총원가
  };
}

/* ── 정산 CSV 한 행 → 일일정산 payload (건2 대조·건A 소급 공용 헬퍼, 사본 금지) ──
   실정산/할인/수수료/정산일자 = CSV 직접값. 구입원가·마진 = QM 정본.
   상품 미매칭/소싱가 없음 → marginNA=true (구입원가·마진은 GAS가 '마진계산불가'로 기록).
   ★ v1.9.4: realShipMap(선택)이 있고 이 행의 장바구니번호가 매칭되면, 추정 배송비 대신
   실측 배송비(+있으면 포장비)로 계산한다. 매칭 안 되면(예: MIR) 기존처럼 추정치 유지 —
   MIR PackingNo 대조는 backfillPastSettlement()의 2차 보강 단계에서 비동기로 처리한다. */
function _buildSettleRowFromCsv(rr, idx, header, rr0, numOf, realShipMap) {
  if (rr.length < header.length - 2) return null;
  const gv = (name) => (idx[name] !== undefined && rr[idx[name]] != null) ? String(rr[idx[name]]).trim() : '';
  const orderNo = gv('주문번호');
  if (!orderNo) return null;
  const code = gv('상품코드');
  const cartNo = gv('장바구니번호');   // ★ 실측원가 매칭 키
  const it = allProducts.find(p => String(p.code) === code);
  const settleAmt = numOf(rr, '정산금액');
  let costKrw = null, marginKrw = null, shipFee = 0, marginNA = false, realMatched = false, realShipFeeKrw = null, realPackFeeKrw = null;
  if (it && +it.sourcePrice > 0) {   // 상품 매칭 + 소싱가 있을 때만 QM 정본 계산
    const ri = rateFor(it, rr0);
    const real = (realShipMap && cartNo) ? realShipMap[cartNo] : null;
    const intlShipKrw = (real && real.shipKrw != null) ? real.shipKrw : shipJpyToKrw(it.shipFee || 0);
    const packOverride = (real && real.packKrw != null) ? real.packKrw : null;
    const c = _computeSettleCost(it, ri, intlShipKrw, packOverride, settleAmt, rr0);
    costKrw = c.costKrw; marginKrw = c.marginKrw;
    shipFee = Math.round(+it.shipFee || 0);
    realMatched = !!real;
    if (realMatched) realShipFeeKrw = Math.round(intlShipKrw);
    if (packOverride != null) realPackFeeKrw = Math.round(packOverride);
  } else {
    marginNA = true;   // 상품 미매칭/소싱가 없음 → 마진계산불가 (조용한 스킵 금지)
  }
  return {
    orderNo, cartNo,
    buyDate:   gv('구매자결제일').slice(0, 10),
    goodsName: gv('상품명'),
    qty:       parseInt(gv('수량'), 10) || 1,
    option:    gv('옵션정보'),
    settleAmt,
    sellerDiscount: numOf(rr, '판매자할인금액'),
    qoo10Discount:  numOf(rr, 'Qoo10할인금액'),
    realFee:        numOf(rr, 'Qoo10서비스수수료'),
    settleDate: (gv('정산완료일') || gv('정산예정일')),
    productPay: numOf(rr, '상품결제금'),
    itemCode: code,   // 1-1: 마진계산불가 행을 상품과 잇는 키 (시트 O열)
    shipFee, costKrw, marginKrw, marginNA, realMatched,
    // ★ v1.9.4: 실측 국제배송비(₩) — realMatched일 때만 채움. backfillPastSettlement()이
    //   이 값을 모아 LENS_UPDATE_REAL_SHIPFEE로 상품(ItemCode) 자체에도 "실측 확인됨"을 남긴다.
    //   그러면 대시보드 "주문별 손익"이 같은 ItemCode의 향후 주문에도 추정치 대신 이 값을 쓴다.
    realShipFeeKrw, realPackFeeKrw,
    // ── 아래 2개는 MIR 보강 재계산용 내부 필드. GAS로 보내기 전 반드시 strip할 것 ──
    _itemCode: code, _qFeeRate: (it ? rateFor(it, rr0).qFeeRate : null),
  };
}

// GAS로 보낼 payload에서 내부 전용 필드(_로 시작) 제거
function _stripInternalFields(row) {
  const clean = {};
  Object.keys(row).forEach(k => { if (!k.startsWith('_')) clean[k] = row[k]; });
  return clean;
}

/* ── 1-3: 다중 정산 CSV 파일 → 헤더 1개 + 전체 데이터행 concat (같은 sellingreport 포맷 전제) ── */
async function _readSettlementFiles(files) {
  const arr = Array.from(files || []);
  let header = null; const dataRows = [];
  for (const f of arr) {
    const rows = _parseSettlementCSV(await f.text());
    if (rows.length < 2) continue;
    if (!header) header = rows[0].map(h => h.trim());
    dataRows.push(...rows.slice(1));   // 파일 간 주문번호 중복은 GAS UNIQUE(_dsettleOrderMap)로 자동 방어
  }
  return { header, dataRows, fileCount: arr.length };
}

// ── MIR 등 장바구니번호로 안 붙는 배송사의 실측 배송비 보강 ──
//   장바구니번호로 못 붙은(=realMatched===false) 행만, QSM API로 주문의 PackingNo를 조회해
//   _mirPackingMap과 대조한다. 주문 수만큼 API를 호출하므로(N+1) 느릴 수 있어 순차 호출 + 딜레이.
async function _enrichMirShipping(rows2, rr0) {
  const targets = rows2.filter(r => !r.marginNA && !r.realMatched);
  let matched = 0;
  for (let i = 0; i < targets.length; i++) {
    const row = targets[i];
    showOv?.('MIR 실측 배송비 조회', `${i + 1}/${targets.length}건 · PackingNo 대조 중...`, 10 + Math.round(i / Math.max(1, targets.length) * 70));
    try {
      const res = await qsmCall('ShippingBasic.GetShippingAndClaimInfoByOrderNo_V2', { OrderNo: row.orderNo }, '1.0');
      const detail = Array.isArray(res?.result) ? res.result[0] : res?.result;
      const packingNo = detail && (detail.PackingNo || detail.packingNo);
      const realShipKrw = packingNo ? _mirPackingMap[packingNo] : undefined;
      if (realShipKrw != null) {
        const it = allProducts.find(p => String(p.code) === row._itemCode);
        if (it) {
          const c = _computeSettleCost(it, { qFeeRate: row._qFeeRate }, realShipKrw, null, row.settleAmt, rr0);
          row.costKrw = c.costKrw; row.marginKrw = c.marginKrw; row.realMatched = true;
          row.realShipFeeKrw = Math.round(realShipKrw);
          matched++;
        }
      }
    } catch (e) { console.warn('[일일정산 소급] MIR PackingNo 조회 실패:', row.orderNo, e.message); }
    await new Promise(r => setTimeout(r, 200));   // API 과호출 방지
  }
  return { attempted: targets.length, matched };
}

/* 📆 건A: 과거 정산 CSV 소급 — 가주문 매칭 없이 확정 삽입 (기존 가주문은 확정 갱신, 이미 확정은 스킵). 1-3: 다중 파일 지원
   ★ v1.9.4: _realShipMap(장바구니번호 기준)이 로드돼 있으면 추정 배송비 대신 실측값을 쓰고,
   그래도 안 붙는 행(MIR 등)은 _mirPackingMap이 로드돼 있을 때만 QSM API로 PackingNo를 조회해 보강한다. */
async function backfillPastSettlement(files) {
  try {
    const { header, dataRows, fileCount } = await _readSettlementFiles(files);
    if (!header || !dataRows.length) { toast('정산 CSV에 데이터가 없습니다', 'err'); return; }
    const idx = {}; header.forEach((h, i) => idx[h] = i);
    const need = ['주문번호', '정산금액', '상품결제금'];
    const missing = need.filter(n => idx[n] === undefined);
    if (missing.length) { toast(`정산 CSV 형식 오류 — 누락 컬럼: ${missing.join(', ')}`, 'err'); return; }
    if (!_webhookUrl) { toast('시트 webhook 미설정', 'err'); return; }
    const numOf = (r, name) => { const v = (r[idx[name]] || '').replace(/[",¥\s]/g, ''); return parseFloat(v) || 0; };
    const rr0 = getRates();
    const rows2 = dataRows.map(rr => _buildSettleRowFromCsv(rr, idx, header, rr0, numOf, _realShipMap)).filter(Boolean);
    if (!rows2.length) { toast('소급할 주문이 없습니다', 'err'); return; }

    const realCount = rows2.filter(r => r.realMatched).length;
    const mirCandidates = rows2.filter(r => !r.marginNA && !r.realMatched).length;
    const hasMirMap = Object.keys(_mirPackingMap).length > 0;
    const mirNote = hasMirMap
      ? `\n🚚 실측 매칭 ${realCount}건 · MIR 실측표 로드됨 — 나머지 ${mirCandidates}건은 QSM API로 PackingNo 조회 후 대조합니다(주문 수만큼 호출 — 느릴 수 있음).`
      : `\n🚚 실측 매칭 ${realCount}건${mirCandidates ? ` · ⚠️ MIR 실측배송비 CSV 미로드 — 나머지 ${mirCandidates}건은 추정치로 계산됩니다.` : ''}`;
    if (!confirm(`파일 ${fileCount}개 · 과거 정산 ${rows2.length}건을 '일일정산' 시트에 소급 반영합니다.${mirNote}\n(이미 있는 주문번호는 확정 처리/스킵)\n\n계속할까요?`)) return;

    showOv?.('과거 정산 소급', `${rows2.length}건 처리 중...`, 5);
    let mirResult = { attempted: 0, matched: 0 };
    if (hasMirMap) mirResult = await _enrichMirShipping(rows2, rr0);
    showOv?.('과거 정산 소급', `시트에 저장 중...`, 90);
    const payload = rows2.map(_stripInternalFields);
    const res = await postToWebhook('LENS_DSETTLE_BACKFILL', { rows: payload }, 60000);

    // ★ v1.9.4: 이번에 실측 확인된 ItemCode는 상품 자체에도 "실측배송비·실측포장비" 표시를 남긴다 —
    //   같은 상품코드의 다음 주문(대시보드 "주문별 손익")·상품관리 화면 추정치부터는 이 값을 쓰게 하려는 목적.
    //   같은 ItemCode가 여러 행에 걸치면(옵션·재구매 등) 가장 최근 확정건(마지막 값)으로 덮어쓴다.
    const realShipByCode = {}, realPackByCode = {};
    rows2.forEach(r => {
      if (!r._itemCode) return;
      if (r.realMatched && r.realShipFeeKrw > 0) realShipByCode[r._itemCode] = r.realShipFeeKrw;
      if (r.realPackFeeKrw > 0) realPackByCode[r._itemCode] = r.realPackFeeKrw;
    });
    const realCodes = new Set([...Object.keys(realShipByCode), ...Object.keys(realPackByCode)]);
    const realRows = Array.from(realCodes).map(itemCode => ({
      itemCode,
      realShipFeeKrw: realShipByCode[itemCode],
      realPackFeeKrw: realPackByCode[itemCode],
    }));
    let shipFeeResult = null;
    if (realRows.length) {
      try { shipFeeResult = await postToWebhook('LENS_UPDATE_REAL_SHIPFEE', { rows: realRows }, 30000); }
      catch (e) { console.warn('[일일정산 소급] 실측배송비 상품 반영 실패:', e.message); }
    }

    hideOv?.();
    if (res && res.ok) {
      const mirMsg = mirResult.attempted ? ` · MIR PackingNo 대조 ${mirResult.matched}/${mirResult.attempted}` : '';
      const shipFeeMsg = shipFeeResult?.ok ? ` · 상품별 실측배송비 반영 ${shipFeeResult.updated}건` : '';
      log(`📆 과거 정산 소급: 삽입 ${res.inserted} / 가주문확정 ${res.confirmed} / 스킵(이미확정) ${res.skipped}${res.marginNA ? ` / 마진계산불가 ${res.marginNA}` : ''} · 실측배송비 매칭 ${realCount}건${mirMsg}${shipFeeMsg}`, res.marginNA ? 'warn' : 'ok');
      toast(`✅ 소급 완료 — 삽입 ${res.inserted}·확정 ${res.confirmed}·스킵 ${res.skipped}${res.marginNA ? `·마진불가 ${res.marginNA}` : ''}${mirMsg}${shipFeeMsg}`, 'ok');
    } else {
      toast(`소급 실패: ${(res && res.error) || '응답 오류'}`, 'err');
    }
  } catch (e) { hideOv?.(); toast('과거 정산 소급 실패: ' + e.message, 'err'); console.error(e); }
}

/* 📊 건B: 년/월 정산액 조회 (일일정산 확정건 집계) — 간단 테이블+CSS바, 차트 라이브러리 미도입 */
const _fmtJpy = n => '¥' + Math.round(+n || 0).toLocaleString();
const _fmtKrw = n => '₩' + Math.round(+n || 0).toLocaleString();
/* 시트에서 온 값(상품명·옵션 등)을 innerHTML에 넣기 전 이스케이프. 기존엔 함수 안에 지역 esc가
   흩어져 있어 새 UI마다 빠뜨리기 쉬웠다. */
const _escapeHtml = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
async function openSettleSummary() {
  const modal = document.getElementById('settleSummaryModal');
  const body = document.getElementById('settleSummaryBody');
  if (!modal || !body) return;
  if (!_webhookUrl) { toast('시트 webhook 미설정', 'err'); return; }
  const nowY = new Date().getFullYear();
  const years = [nowY, nowY - 1, nowY - 2];
  body.innerHTML = `<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px">
      <label style="font-size:12px;color:var(--text2)">연도</label>
      <select id="settleYearSel" style="font-size:12px;padding:3px 8px;background:var(--bg2);border:1px solid var(--border);border-radius:6px;color:var(--text)">
        ${years.map(y => `<option value="${y}">${y}년</option>`).join('')}
      </select>
      <button class="btn-hdr" id="settleQueryBtn" style="padding:4px 12px">조회</button>
      <button class="btn-hdr" id="settleNaBtn" style="padding:4px 12px;margin-left:auto">🧩 마진계산불가 정리</button>
    </div>
    <div id="settleResult" style="font-size:12px;color:var(--text2)">조회 중...</div>`;
  modal.classList.add('show');
  document.getElementById('settleQueryBtn').onclick = () => _loadYearSummary(parseInt(document.getElementById('settleYearSel').value, 10));
  document.getElementById('settleNaBtn').onclick = () => _loadNaList();
  _loadYearSummary(nowY);   // 최초 자동 조회(올해)
}

/* ══ 1-1b: 마진계산불가 정리 ═══════════════════════════════════════════════
   조회(LENS_DSETTLE_NA_LIST) → 소싱가 입력(QSI 컴포넌트) → 반영(LENS_DSETTLE_NA_APPLY).
   ★ 입력 UI는 common/sourcing_input.js(QSI)에 있다. CSV 대량 리스팅 기능이 같은 걸 쓴다 —
     여기에 입력폼을 다시 그리지 말 것.
   불가원인별로 요구 입력이 다르다:
     NO_CODE         상품코드 자체가 없음 → 입력으로 못 푼다. 정산 CSV BACKFILL 재실행 안내.
     NOT_IN_ITEMS    Items에 없음 → 소싱가 + 무게 + 배송사 전부 입력(정본 배송사 정보 없음).
     NO_SOURCE_PRICE Items엔 있음   → 소싱가만. 무게·배송사·배대지는 시트 값을 쓴다.
   ═════════════════════════════════════════════════════════════════════════ */
const _NA_CAUSE_LABEL = {
  NO_CODE:         { t: '상품코드 없음',   c: 'var(--text3)', d: '정산 CSV를 [📆 과거 정산 소급]으로 다시 올리면 상품코드가 채워집니다.' },
  NOT_IN_ITEMS:    { t: 'Items에 없음',    c: 'var(--orange)', d: '정본 배송사 정보 없음 — 소싱가·무게·배송사를 모두 입력해야 합니다.' },
  NO_SOURCE_PRICE: { t: '소싱가 없음',     c: 'var(--blue)',   d: '소싱가만 입력하면 됩니다(무게·배송사는 시트 값 사용).' },
};
let _naCtrls = [];   // {row, orderNo, itemCode, cause, ctrl}
async function _loadNaList() {
  const el = document.getElementById('settleResult');
  if (!el) return;
  el.innerHTML = '마진계산불가 조회 중...';
  _naCtrls.forEach(x => x.ctrl && x.ctrl.destroy());
  _naCtrls = [];
  try {
    const res = await postToWebhook('LENS_DSETTLE_NA_LIST', {}, 30000);
    if (!res || !res.ok) { el.innerHTML = `조회 실패: ${(res && res.error) || '응답 오류'}`; return; }
    const items = res.items || [], c = res.counts || {};
    if (!items.length) {
      el.innerHTML = `<div style="margin-bottom:8px"><button class="btn-hdr" id="naBackBtn" style="padding:3px 10px">← 정산 조회</button></div>
        <div style="color:var(--green)">✅ 마진계산불가 행이 없습니다.</div>`;
      document.getElementById('naBackBtn').onclick = () => _loadYearSummary(new Date().getFullYear());
      return;
    }
    el.innerHTML = `<div style="margin-bottom:8px"><button class="btn-hdr" id="naBackBtn" style="padding:3px 10px">← 정산 조회</button></div>
      <div style="margin-bottom:10px;font-weight:700;color:var(--text)">마진계산불가 ${items.length}건
        <span style="font-weight:400;font-size:11px;color:var(--text3)"> — 소싱가 없음 ${c.NO_SOURCE_PRICE || 0} · Items에 없음 ${c.NOT_IN_ITEMS || 0} · 상품코드 없음 ${c.NO_CODE || 0}</span></div>
      <div id="naRows" style="display:flex;flex-direction:column;gap:8px"></div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:12px">
        <button class="btn-hdr" id="naApplyBtn" style="padding:5px 14px">💾 입력한 건 반영</button>
        <span id="naApplyHint" style="font-size:11px;color:var(--text3)">입력이 완료된 건만 반영됩니다.</span>
      </div>`;
    document.getElementById('naBackBtn').onclick = () => _loadYearSummary(new Date().getFullYear());
    const host = document.getElementById('naRows');
    const rr0 = getRates();

    items.forEach(it => {
      const meta = _NA_CAUSE_LABEL[it.cause] || { t: it.cause, c: 'var(--text3)', d: '' };
      const card = document.createElement('div');
      card.style.cssText = 'padding:8px;background:var(--bg2);border:1px solid var(--border);border-radius:6px';
      card.innerHTML = `<div style="display:flex;gap:6px;align-items:baseline;flex-wrap:wrap;margin-bottom:6px">
          <span style="font-size:10px;padding:1px 6px;border-radius:3px;background:var(--bg4);color:${meta.c}">${meta.t}</span>
          <b style="font-size:12px;color:var(--text)">${_escapeHtml(it.goodsName || '(상품명 없음)')}</b>
          <span style="font-size:10px;color:var(--text3)">${_escapeHtml(it.orderNo)} · ${_escapeHtml(it.settleDate || '')} · 실정산 ${_fmtJpy(it.settleAmt)}${it.itemCode ? ' · ' + _escapeHtml(it.itemCode) : ''}</span>
        </div>
        <div style="font-size:10px;color:var(--text3);margin-bottom:6px">${_escapeHtml(meta.d)}</div>
        <div class="na-input"></div>`;
      host.appendChild(card);

      if (it.cause === 'NO_CODE') return;   // 입력으로 해결 불가 — 안내만
      const known = it.known || {};
      const needAll = it.cause === 'NOT_IN_ITEMS';
      const ctrl = QSI.create(card.querySelector('.na-input'), {
        compact: true,
        need: { weight: needAll, carrier: needAll },
        initial: { sourcePriceKrw: known.sourcePrice || 0, weightKg: known.weight || QM.DEFAULTS.weightKg, carrier: known.carrier || '' },
        // ★ Items에 있는 상품은 시트 I열(유류할증 포함)을 쓰므로 mode='known'.
        //   여기서 derive로 바꾸면 유류할증이 이중계상된다.
        ship: needAll ? undefined : { mode: 'known', shipFeeJpy: shipKrwToJpy(known.shipFee || 0) || 0 },
        settleAmtJpy: it.settleAmt,
        custShipJpy: 0,
        feeRatePct: rr0.qFeeRate,
        costInputs: costInputs,
      });
      _naCtrls.push({ row: it.row, orderNo: it.orderNo, itemCode: it.itemCode, cause: it.cause, ctrl });
    });

    document.getElementById('naApplyBtn').onclick = _applyNaRows;
  } catch (e) { el.innerHTML = '조회 오류: ' + e.message; }
}

async function _applyNaRows() {
  const ready = _naCtrls.filter(x => x.ctrl && x.ctrl.getState().ok);
  if (!ready.length) { toast('입력이 완료된 건이 없습니다', 'err'); return; }
  const rows = ready.map(x => {
    const st = x.ctrl.getState();
    return {
      row: x.row, orderNo: x.orderNo, itemCode: x.itemCode,
      costKrw: st.calc.costKrw, marginKrw: st.calc.marginKrw,
      sourcePriceKrw: st.sourcePriceKrw,
      weightKg: x.cause === 'NOT_IN_ITEMS' ? st.weightKg : 0,
      carrier:  x.cause === 'NOT_IN_ITEMS' ? st.carrier  : '',
    };
  });
  if (!confirm(`${rows.length}건의 구입원가·마진을 '일일정산' 시트에 반영합니다.\n소싱가는 Items 시트에도 함께 갱신됩니다.\n\n계속할까요?`)) return;
  showOv?.('마진계산불가 반영', `${rows.length}건 처리 중...`, 40);
  try {
    const res = await postToWebhook('LENS_DSETTLE_NA_APPLY', { rows }, 60000);
    hideOv?.();
    if (res && res.ok) {
      const warn = [];
      if (res.mismatched?.length)   warn.push(`행 불일치 ${res.mismatched.length}건(시트가 변경됨 — 다시 조회하세요)`);
      if (res.itemsMissing?.length) warn.push(`Items 미존재 ${res.itemsMissing.length}종(정산 행만 반영)`);
      log(`🧩 마진계산불가 반영: 정산 ${res.updated}건 · Items 소싱가 ${res.itemsUpdated}건${warn.length ? ' / ' + warn.join(' / ') : ''}`, warn.length ? 'warn' : 'ok');
      toast(`✅ 반영 완료 — 정산 ${res.updated}건 · Items ${res.itemsUpdated}건`, 'ok');
      _loadNaList();   // 남은 건 재조회
    } else {
      toast(`반영 실패: ${(res && res.error) || '응답 오류'}`, 'err');
    }
  } catch (e) { hideOv?.(); toast('반영 실패: ' + e.message, 'err'); console.error(e); }
}
/* 1-2: 마진율 표기 공통 — 원가를 아는 행이 없으면(totalCostKrw=0) 실제 0%가 아니라 '마진계산불가' */
function _fmtMarginRate(o) {
  if (!o || !(o.totalCostKrw > 0)) return `<span style="color:var(--text3)" title="구입원가를 아는 주문이 없어 마진율을 계산할 수 없습니다">—</span>`;
  const v = o.avgMarginRate || 0;
  return `<span style="color:${v < 0 ? 'var(--red)' : 'var(--text)'}">${v}%</span>`;
}
async function _loadYearSummary(year) {
  const el = document.getElementById('settleResult');
  if (!el) return;
  el.innerHTML = '조회 중...';
  try {
    const res = await postToWebhook('LENS_DSETTLE_SUMMARY', { year }, 30000);
    if (!res || !res.ok) { el.innerHTML = `조회 실패: ${(res && res.error) || '응답 오류'}`; return; }
    const months = res.months || [], t = res.yearTotal || {};
    const maxS = Math.max(1, ...months.map(m => m.totalSettleJpy));
    const th = h => `<th style="text-align:left;padding:5px 7px;border-bottom:1px solid var(--border);color:var(--text3);white-space:nowrap">${h}</th>`;
    const td = (v, extra) => `<td style="padding:5px 7px;border-bottom:1px solid var(--border);${extra || ''}">${v}</td>`;
    el.innerHTML = `<div style="margin-bottom:10px;font-weight:700;color:var(--text)">${year}년 합계 — 주문 ${t.orderCount || 0}건 · 정산 ${_fmtJpy(t.totalSettleJpy)} · 마진 ${_fmtKrw(t.totalMarginKrw)} · 평균마진율 ${_fmtMarginRate(t)}</div>
      <table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr>${['월', '건수', '총정산(¥)', '총마진(₩)', '평균마진율', '비중'].map(th).join('')}</tr></thead>
      <tbody>${months.map(m => `<tr class="settle-month-row" data-month="${m.month}" style="cursor:pointer">
        ${td(m.month + '월', 'color:var(--blue);font-weight:700')}${td(m.orderCount)}${td(_fmtJpy(m.totalSettleJpy), 'text-align:right')}${td(_fmtKrw(m.totalMarginKrw), 'text-align:right')}${td(_fmtMarginRate(m), 'text-align:right')}
        ${td(`<div style="height:8px;background:var(--blue);border-radius:4px;width:${Math.round(m.totalSettleJpy / maxS * 100)}%;min-width:1px"></div>`, 'width:90px')}
      </tr>`).join('')}</tbody></table>
      <div style="font-size:10px;color:var(--text3);margin-top:6px">월 행을 클릭하면 일별 상세로 드릴다운합니다.</div>`;
    el.querySelectorAll('.settle-month-row').forEach(tr => { tr.onclick = () => _loadMonthSummary(year, parseInt(tr.dataset.month, 10)); });
  } catch (e) { el.innerHTML = '조회 오류: ' + e.message; }
}
async function _loadMonthSummary(year, month) {
  const el = document.getElementById('settleResult');
  if (!el) return;
  el.innerHTML = '일별 조회 중...';
  try {
    const res = await postToWebhook('LENS_DSETTLE_SUMMARY', { year, month }, 30000);
    if (!res || !res.ok) { el.innerHTML = `조회 실패: ${(res && res.error) || '응답 오류'}`; return; }
    const days = (res.days || []).filter(d => d.orderCount > 0), t = res.monthTotal || {};
    const maxS = Math.max(1, ...days.map(d => d.totalSettleJpy));
    const th = h => `<th style="text-align:left;padding:5px 7px;border-bottom:1px solid var(--border);color:var(--text3);white-space:nowrap">${h}</th>`;
    const td = (v, extra) => `<td style="padding:5px 7px;border-bottom:1px solid var(--border);${extra || ''}">${v}</td>`;
    el.innerHTML = `<div style="margin-bottom:8px"><button class="btn-hdr" id="settleBackBtn" style="padding:3px 10px">← ${year}년 월별</button></div>
      <div style="margin-bottom:10px;font-weight:700;color:var(--text)">${year}년 ${month}월 — 주문 ${t.orderCount || 0}건 · 정산 ${_fmtJpy(t.totalSettleJpy)} · 마진 ${_fmtKrw(t.totalMarginKrw)} · 평균마진율 ${_fmtMarginRate(t)}<br><span style="font-weight:400;color:var(--text3);font-size:11px">수수료 ${_fmtJpy(t.totalFeeJpy)} · 할인 ${_fmtJpy(t.totalDiscountJpy)}</span></div>
      ${days.length ? `<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr>${['일', '건수', '정산(¥)', '마진(₩)', '마진율', '비중'].map(th).join('')}</tr></thead><tbody>${days.map(d => `<tr>${td(d.day + '일')}${td(d.orderCount)}${td(_fmtJpy(d.totalSettleJpy), 'text-align:right')}${td(_fmtKrw(d.totalMarginKrw), 'text-align:right')}${td(_fmtMarginRate(d), 'text-align:right')}${td(`<div style="height:8px;background:var(--green);border-radius:4px;width:${Math.round(d.totalSettleJpy / maxS * 100)}%;min-width:1px"></div>`, 'width:90px')}</tr>`).join('')}</tbody></table>` : '<div style="color:var(--text3)">해당 월 확정 주문이 없습니다.</div>'}`;
    document.getElementById('settleBackBtn').onclick = () => _loadYearSummary(year);
  } catch (e) { el.innerHTML = '조회 오류: ' + e.message; }
}

async function syncFeeRatesFromSettlement(files) {
  try {
    const { header, dataRows } = await _readSettlementFiles(files);   // 1-3: 다중 파일 지원
    if (!header || !dataRows.length) { toast('정산 CSV에 데이터가 없습니다', 'err'); return; }
    const idx = {};
    header.forEach((h, i) => idx[h] = i);
    const need = ['상품코드', '상품결제금', 'Qoo10서비스수수료'];
    const missing = need.filter(n => idx[n] === undefined);
    if (missing.length) { toast(`정산 CSV 형식 오류 — 누락 컬럼: ${missing.join(', ')}`, 'err'); return; }
    const numOf = (r, name) => { const v = (r[idx[name]] || '').replace(/[",¥\s]/g, ''); return parseFloat(v) || 0; };

    // 상품코드별 평상시(N) 수수료율 수집
    const byCode = {};
    dataRows.forEach(r => {
      if (r.length < header.length - 2) return;
      const mega = (r[idx['메가할인상품']] || '').trim();
      if (mega === 'Y') return;  // 메가 제외
      const code = (r[idx['상품코드']] || '').trim();
      const pay = numOf(r, '상품결제금'), fee = numOf(r, 'Qoo10서비스수수료');
      if (!code || pay <= 0 || fee < 0) return;
      (byCode[code] = byCode[code] || []).push(fee / pay * 100);
    });

    // 각 상품에 중앙값 반영 (0.5% 단위)
    let applied = 0; const detail = [];
    allProducts.forEach(it => {
      const rates = byCode[String(it.code)];
      if (rates && rates.length) {
        const sorted = rates.slice().sort((a, b) => a - b);
        const med = sorted[Math.floor(sorted.length / 2)];
        const rounded = Math.round(med * 2) / 2;  // 0.5% 단위
        if (it.qFeeRate !== rounded) {
          pushUndo(it.code, 'qFeeRate', it.qFeeRate || '', rounded, '수수료율(%) ← 정산CSV');
          it.qFeeRate = rounded;
          _dirty.add(it.code);
        }
        applied++;
        if (detail.length < 8) detail.push(`${(it.brand?it.brand+' ':'')}${(it.name||it.code).slice(0,18)} → ${rounded}% (${rates.length}건)`);
      }
    });

    if (applied) {
      renderTable();
      await _saveLocalCache();
      log(`📊 정산 CSV 수수료율 반영 ${applied}개:\n  ${detail.join('\n  ')}${applied>detail.length?`\n  …외 ${applied-detail.length}개`:''}`, 'ok');
    }

    // ── ★ 2단계 일일정산 대조·확정 (주문번호 매칭) — 기존 CSV 파이프라인 확장 (건2) ──
    //   실정산/할인/수수료/정산일자는 CSV 직접값. 구입원가·마진은 QM 정본으로 계산, 오차는 GAS가 시트 표시가와 대조.
    let dsettleMsg = '';
    const needR = ['주문번호', '정산금액', '상품결제금'];
    if (needR.every(n => idx[n] !== undefined) && _webhookUrl) {
      const rr0 = getRates();
      // ★ v1.9.4: 실측배송비 CSV가 로드돼 있으면(🚚 실측배송비 CSV) 여기서도 추정치 대신 실측값을 쓴다.
      const reconRows = dataRows.map(rr => _buildSettleRowFromCsv(rr, idx, header, rr0, numOf, _realShipMap)).filter(Boolean).map(_stripInternalFields);
      if (reconRows.length) {
        try {
          const res = await postToWebhook('LENS_DSETTLE_RECONCILE', { rows: reconRows });
          if (res && res.ok) {
            const um = res.unmatched || [];
            dsettleMsg = ` / 🧾 정산확정 ${res.confirmed}건${um.length ? ` · 미매칭 ${um.length}건` : ''}`;
            log(`🧾 일일정산 대조: 확정 ${res.confirmed}건${um.length ? `\n  ⚠️ 미매칭(가주문 없음) ${um.length}건: ${um.slice(0,15).join(', ')}${um.length>15?' …':''}` : ''}`, um.length ? 'warn' : 'ok');
          } else {
            log(`일일정산 대조 실패: ${(res && res.error) || '응답 오류'}`, 'err');
          }
        } catch (e) { log('일일정산 대조 오류: ' + e.message, 'err'); }
      }
    }

    if (!applied && !dsettleMsg) { toast('매칭되는 상품·주문이 없습니다 (상품코드/주문번호 불일치)', 'err'); return; }
    toast(`✅ 정산 CSV 반영${applied ? ` — 수수료율 ${applied}개` : ''}${dsettleMsg}${applied ? ' · 💾 저장+QSM반영 필요' : ''}`, 'ok');
  } catch (e) {
    toast('정산 CSV 처리 실패: ' + e.message, 'err');
    console.error(e);
  }
}

/* ══════════════════════════════════════════════════════
   ★ NEW: ItemsBasic.EditGoodsStatus — 거래상태 변경
   Required: ItemCode, Status
   Status: 1=거래대기(On Queue), 2=거래가능(Available), 3=거래폐지(Deleted)
══════════════════════════════════════════════════════ */
async function setGoodsStatus(items, status, label) {
  const statusMap = { '1': '거래대기', '2': '거래가능', '3': '거래폐지' };
  const statusLabel = label || statusMap[status] || status;
  showOv(`${statusLabel} 처리 중...`, `0 / ${items.length}`, 0);
  let okN = 0, fail = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.code) { fail++; log(`❌ 상품코드 없음: ${it.name?.slice(0,20)}`, 'err'); continue; }
    setOv(`${it.name.slice(0, 30)} (${i + 1}/${items.length})`, (i / items.length) * 100);

    try {
      // 1차: ItemsBasic.EditGoodsStatus (Status=1/2/3)
      let res = await qsmCall('ItemsBasic.EditGoodsStatus', {
        ItemCode: String(it.code),
        Status:   String(status),
        SellerCode: it.seller || ''
      }, '1.0');

      // 2차 폴백: 구 API들 순차 시도 (S1=거래대기, S2=거래가능)
      if (!res?.ok && (status === '1' || status === '2')) {
        const legacyStatus = status === '2' ? 'S2' : 'S1';
        // 시도 1: ItemsBasic.EditGoodsSaleStatus
        log(`⚠️ EditGoodsStatus 실패 [${res?.code}] → EditGoodsSaleStatus 시도`, 'warn');
        res = await qsmCall('ItemsBasic.EditGoodsSaleStatus', {
          ItemCode: String(it.code),
          SaleStatus: legacyStatus,
          SellerCode: it.seller || ''
        }, '1.0');

        // 시도 2: ItemsBasic.EditGoodsInventory (수량 0/1로 우회)
        if (!res?.ok) {
          log(`⚠️ EditGoodsSaleStatus 실패 [${res?.code}] → EditGoodsInventory 우회 시도`, 'warn');
          const qtyVal = status === '1' ? '0' : '999';
          res = await qsmCall('ItemsBasic.EditGoodsInventory', {
            ItemCode: String(it.code), Qty: qtyVal,
            SellerCode: it.seller || ''
          }, '1.0');
        }
      }

      // 단종(3)일 때만 별도 폴백
      if (!res?.ok && status === '3') {
        log(`⚠️ EditGoodsStatus 실패 [${res?.code}] → EditGoodsExpireDate 우회 시도`, 'warn');
        // 판매종료일을 과거로 설정 → 단종 효과
        res = await qsmCall('ItemsBasic.EditGoodsExpireDate', {
          ItemCode: String(it.code),
          ExpireDate: '2020-01-01',
          SellerCode: it.seller || ''
        }, '1.0');
      }

      if (res?.ok) {
        it.status = status === '1' ? 'S1' : status === '2' ? 'S2' : 'S3';
        okN++;
        log(`✅ ${it.name.slice(0, 25)} → ${statusLabel}`, 'ok');
        _dirty.add(it.code);
      } else {
        fail++;
        const errMsg = res?.msg || res?.error || '상태 변경 실패';
        const raw    = res?._raw ? ` (raw: ${String(res._raw).slice(0,80)})` : '';
        const codeHint = res?.code === -10002 ? '(심사중)' : res?.code === -10003 ? '(판매정지)'
                       : res?.code === -10004 ? '(제한)' : res?.code === -10005 ? '(반려)'
                       : res?.code === -10006 ? '(잘못된Status값)' : res?.code === undefined ? '(응답코드없음-API확인필요)' : '';
        log(`❌ ${it.name.slice(0, 25)}: [${res?.code}] ${errMsg} ${codeHint}${raw}`, 'err');
      }
    } catch (e) {
      fail++;
      log(`❌ ${it.name.slice(0, 25)}: ${e.message}`, 'err');
    }
    await new Promise(r => setTimeout(r, 150));
  }

  hideOv();
  renderTable();
  updateSummary();
  await _saveLocalCache();
  toast(`✅ ${okN}개 ${statusLabel} 완료${fail > 0 ? ` / ❌ ${fail}개 실패` : ''}`, fail > 0 ? 'err' : 'ok');
  return { ok: okN > 0, okN, fail };
}

/* ══════════════════════════════════════════════════════
   품절 처리: 수량 0으로만 설정 (상태는 S2 거래가능 유지)
   → QSM에서 "품절"로 표시 (수량 0이면 자동)
   → 상태를 S1(거래대기)로 바꾸면 "판매중지"로 표시되므로 안 함
══════════════════════════════════════════════════════ */
async function handleOutOfStock(items) {
  const names = items.map(x => (x.brand ? x.brand + ' ' : '') + x.name).slice(0, 5);
  const extra = items.length > 5 ? `\n…외 ${items.length - 5}개` : '';

  document.getElementById('modalTitle').textContent = `📭 품절 처리 (${items.length}개)`;
  document.getElementById('modalBody').innerHTML =
    `재고수량을 <strong>0</strong>으로 설정합니다. 거래상태는 <strong>판매중(S2)</strong> 그대로 유지됩니다.<br>` +
    `→ QSM에서 <strong style="color:var(--orange)">"품절"</strong>로 표시됩니다. (재입고 시 수량만 채우면 즉시 판매 재개)`;
  document.getElementById('modalPreview').style.display = 'block';
  document.getElementById('modalPreview').innerHTML =
    names.map(n => `<div class="preview-row"><div class="preview-name">${n}</div><span class="preview-new" style="color:var(--orange)">→ 품절(재고0)</span></div>`).join('') + extra;

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#d97706,#f59e0b)';
  okBtn.textContent = `📭 ${items.length}개 품절 처리`;
  document.getElementById('modal').classList.add('show');

  const confirmed = await new Promise(res => {
    okBtn.onclick = () => { document.getElementById('modal').classList.remove('show'); res(true); };
    document.getElementById('modalCancel').onclick = () => { document.getElementById('modal').classList.remove('show'); res(false); };
  });
  if (!confirmed) return;

  // 수량 0으로만 설정 — 상태 변경 안 함
  log('📭 품절: 수량 0 설정 중... (상태는 S2 유지)', 'info');
  await setPriceAndQty(items, { qty: 0 });
  items.forEach(it => { it.qty = 0; });  // ★ 화면 재고 즉시 0 반영 (품절 배지)
  applyFilter();
  // ★ setGoodsStatus 호출 안 함 → QSM에서 "품절"로 표시됨
}

/* ══════════════════════════════════════════════════════
   판매중지: Status=1(거래대기) 변경
   → QSM에서 "판매중지(판매자)"로 표시
══════════════════════════════════════════════════════ */
async function handleSuspend(items) {
  const names = items.map(x => (x.brand ? x.brand + ' ' : '') + x.name).slice(0, 5);
  const extra = items.length > 5 ? `\n…외 ${items.length - 5}개` : '';

  document.getElementById('modalTitle').textContent = `🛑 판매중지 처리 (${items.length}개)`;
  document.getElementById('modalBody').innerHTML =
    `거래상태를 <strong>거래대기(S1)</strong>로 변경합니다.<br>` +
    `→ QSM에서 <strong style="color:var(--text2)">"판매중지(판매자)"</strong>로 표시됩니다. (검색 노출 차단)`;
  document.getElementById('modalPreview').style.display = 'block';
  document.getElementById('modalPreview').innerHTML =
    names.map(n => `<div class="preview-row"><div class="preview-name">${n}</div><span class="preview-new" style="color:var(--text2)">→ 판매중지</span></div>`).join('') + extra;

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#6b7280,#9ca3af)';
  okBtn.textContent = `🛑 ${items.length}개 판매중지`;
  document.getElementById('modal').classList.add('show');

  const confirmed = await new Promise(res => {
    okBtn.onclick = () => { document.getElementById('modal').classList.remove('show'); res(true); };
    document.getElementById('modalCancel').onclick = () => { document.getElementById('modal').classList.remove('show'); res(false); };
  });
  if (!confirmed) return;

  await setGoodsStatus(items, '1', '판매중지');
}

/* ══════════════════════════════════════════════════════
   단종 처리: Status=3(거래폐지)
══════════════════════════════════════════════════════ */
async function handleDiscontinued(items) {
  const names = items.map(x => (x.brand ? x.brand + ' ' : '') + x.name).slice(0, 5);
  const extra = items.length > 5 ? `\n…외 ${items.length - 5}개` : '';

  document.getElementById('modalTitle').textContent = `🚫 단종 처리 (${items.length}개)`;
  document.getElementById('modalBody').innerHTML =
    `<strong style="color:var(--red)">거래폐지(3)</strong> 상태로 변경합니다.<br>` +
    `⚠️ 단종 처리된 상품은 큐텐에서 검색되지 않으며, 재입고 처리로 복구할 수 있습니다.`;
  document.getElementById('modalPreview').style.display = 'block';
  document.getElementById('modalPreview').innerHTML =
    names.map(n => `<div class="preview-row"><div class="preview-name">${n}</div><span class="preview-new" style="color:var(--red)">→ 단종(거래폐지)</span></div>`).join('') + extra;

  const okBtn = document.getElementById('modalOk');
  okBtn.className = 'modal-btn confirm';
  okBtn.style.background = 'linear-gradient(135deg,#dc2626,#ef4444)';
  okBtn.textContent = `🚫 ${items.length}개 단종 처리`;
  document.getElementById('modal').classList.add('show');

  const confirmed = await new Promise(res => {
    okBtn.onclick = () => { document.getElementById('modal').classList.remove('show'); res(true); };
    document.getElementById('modalCancel').onclick = () => { document.getElementById('modal').classList.remove('show'); res(false); };
  });
  if (!confirmed) return;

  await setGoodsStatus(items, '3', '단종(거래폐지)');
}

/* ══════════════════════════════════════════════════════
   재입고 처리: Status=2(거래가능) → SetGoodsPriceQty(Qty=N)
══════════════════════════════════════════════════════ */
async function handleRestock(items) {
  // 재입고 수량 모달
  const modal = document.getElementById('qtyModal');
  document.getElementById('qtyModalTitle').textContent = `재입고 처리 (${items.length}개)`;
  document.getElementById('qtyModalDesc').textContent =
    '재고수량을 입력하면 거래가능(2) 상태로 자동 변경됩니다.';
  document.getElementById('qtyModalItems').innerHTML =
    items.slice(0, 8).map(it =>
      `<div class="qty-modal-item">📦 ${it.code} | ${(it.brand ? it.brand + ' ' : '') + it.name.slice(0, 35)}</div>`
    ).join('') + (items.length > 8 ? `<div class="qty-modal-item" style="color:var(--text3)">…외 ${items.length - 8}개</div>` : '');

  document.getElementById('qtyInput').value = '11';   // ★ 2026-08-16 사장님 정책: 기본 재고 11
  modal.classList.add('show');
  document.getElementById('qtyInput').focus();

  const qty = await new Promise(res => {
    document.getElementById('qtyModalOk').onclick = () => {
      const v = parseInt(document.getElementById('qtyInput').value);
      if (isNaN(v) || v < 1) { toast('1 이상의 수량을 입력하세요', 'err'); return; }
      modal.classList.remove('show');
      res(v);
    };
    document.getElementById('qtyModalCancel').onclick = () => {
      modal.classList.remove('show');
      res(null);
    };
  });
  if (qty === null) return;

  // Step 1: 거래가능(2) 상태 변경
  log(`📦 재입고: 거래가능(2) 상태 변경 중...`, 'info');
  const r1 = await setGoodsStatus(items, '2', '재입고(거래가능)');

  // Step 2: 수량 설정 (상태 변경 성공한 항목만)
  const successItems = r1.ok ? items : [];
  if (successItems.length > 0) {
    log(`📦 재입고: 수량 ${qty}개 설정 중...`, 'info');
    await setPriceAndQty(successItems, { qty });
    successItems.forEach(it => { it.qty = qty; });  // ★ 화면 재고 즉시 반영
    applyFilter();

    // Step 2.5: 판매기간(ExpireDate) 리셋 — 별도 API로 직접 호출
    // ⭐ v5.13.69에서 setPriceAndQty(ItemsOrder.SetGoodsPriceQty)의 ExpireDate 파라미터로
    //   같이 보내도록 고쳤는데, v5.13.71 진단 로그로 실측해보니 그 방식은 안 먹혔다
    //   ("종료 2030-12-31" 성공 로그가 떴지만 재조회하니 ExpireDate는 여전히 과거(2026-04-30)
    //   그대로 — SetGoodsPriceQty가 ExpireDate 파라미터를 받고도 무시하는 것으로 보임).
    //   그래서 단종 처리 폴백에서 이미 검증된 전용 API `ItemsBasic.EditGoodsExpireDate`로
    //   직접 호출하도록 바꾼다 — 이쪽은 실제로 판매종료일을 바꾸는 용도로 이미 쓰이고 있던 API.
    log(`📦 재입고: 판매기간 리셋(2030-12-31) 중...`, 'info');
    for (const it of successItems) {
      try {
        const er = await qsmCall('ItemsBasic.EditGoodsExpireDate', {
          ItemCode: String(it.code), ExpireDate: '2030-12-31', SellerCode: it.seller || ''
        }, '1.0');
        if (!er?.ok) log(`⚠️ 판매기간 리셋 API 실패 ${it.code}: ${er?.msg || er?.error || '응답 없음'}`, 'warn');
      } catch (e) { log(`⚠️ 판매기간 리셋 API 예외 ${it.code}: ${e.message}`, 'warn'); }
      await new Promise(r => setTimeout(r, 150));
    }

    // ⭐ v5.13.67: 사장님 보고 — "재입고 처리 했는데도 QSM 실제 페이지엔 계속 매진으로 뜬다."
    //   setPriceAndQty가 ok:true를 반환해도 그게 QSM에 실제로 반영됐다는 보장은 아니다
    //   (CLAUDE.md 원칙: "성공(ok:true)이 곧 실제로 반영됨을 의미하는지 의심할 것" — §품절 처리
    //   주석에 이미 "Qty=0이면 QSM에서 자동으로 매진 표시"라고 명시돼 있으므로, 반대로
    //   재입고 후에도 매진이면 QSM 실측 Qty가 여전히 0(또는 우리가 보낸 값과 다름)이라는 뜻이다.
    //   재입고는 소수 건을 사장님이 직접 확인하고 싶어하는 단일조작이라 반영 직후 실측
    //   재조회로 검증한다(대량 경로엔 넣지 않음 — 배송비 반영 때와 같은 속도 트레이드오프 이유).
    log(`🔍 재입고 실반영 확인 중 (QSM 재조회)...`, 'info');
    const verifyMismatch = [];
    const statusWarn = [];
    let verifyOkN = 0;
    for (const it of successItems) {
      try {
        const res = await qsmCall('ItemsLookup.GetItemDetailInfo', { ItemCode: String(it.code) }, '1.2');
        const d = (res?.ok && res.result) ? (Array.isArray(res.result) ? res.result[0] : res.result) : null;
        const liveQty = d ? _pickQty(d) : null;
        if (liveQty === qty) verifyOkN++;
        else verifyMismatch.push({ it, liveQty });
        // ⭐ v5.13.69 — v5.13.68 진단 로그로 근본원인 확정: ItemStatus는 정상("S2") 이었는데
        //   ExpireDate가 과거 날짜(예: 2026-03-30, 오늘보다 이전)로 남아있어 QSM이 "판매종료"로
        //   표시했다. Step2에서 ExpireDate:'2030-12-31'로 리셋하도록 고쳤으니, 여기서는 리셋이
        //   실제로 먹었는지 재조회해서 확인한다 — 혹시 QSM이 이 리셋을 거부했다면 (예: 해당
        //   상품이 진짜 단종/심사중이라 API가 조용히 무시) status/expire 관련 필드를 그대로
        //   로그에 남겨 다음 조사에 바로 쓴다.
        if (d) {
          const liveExpire = String(d.ExpireDate || d.SaleEndDate || d.EndDate || '').trim();
          const stillPast = liveExpire && /^\d{4}-\d{2}-\d{2}/.test(liveExpire) && liveExpire.slice(0, 10) < new Date().toISOString().slice(0, 10);
          if (stillPast) {
            const sf = _pickStatusFields(d);
            statusWarn.push({ it, sf, stillPast: true });
          }
        }
      } catch (e) { /* 조회 실패는 미확인으로만 남기고 실패로 단정하지 않음 */ }
      await new Promise(r => setTimeout(r, 150));
    }
    if (verifyMismatch.length) {
      const lines = verifyMismatch.slice(0, 10).map(({ it, liveQty }) =>
        `• ${String(it.name || it.code).slice(0, 24)} (${it.code}): 우리가 보낸 값 ${qty}개 ↔ QSM 실측 ${liveQty === null ? '조회 실패' : liveQty + '개'}`
      ).join('\n');
      log(`⚠️ 재입고 실반영 확인: ${verifyMismatch.length}개가 QSM API는 성공 응답했지만 실측은 다름`, 'err');
      alert(
        `⚠️ QSM API는 "성공"이라고 응답했지만, 재조회해보니 ${verifyMismatch.length}개 상품은 실제로 반영되지 않았습니다.\n\n${lines}${verifyMismatch.length > 10 ? `\n…외 ${verifyMismatch.length - 10}개` : ''}\n\n` +
        `QSM 판매자센터에서 직접 재고를 확인해주세요(옵션 상품·심사중·판매제한 상태일 때 이런 현상이 발생할 수 있습니다). 몇 분 뒤 다시 조회했는데도 매진이면 재시도해주세요.`
      );
    } else if (verifyOkN > 0) {
      log(`✅ 재입고 실반영 확인 완료: ${verifyOkN}개 모두 QSM에 정상 반영됨`, 'ok');
    }
    if (statusWarn.length) {
      const lines = statusWarn.map(({ it, sf }) =>
        `• ${String(it.name || it.code).slice(0, 24)} (${it.code}): ${JSON.stringify(sf)}`
      ).join('\n');
      statusWarn.forEach(({ it, sf }) => {
        log(`🩺 [진단] ${String(it.name || it.code).slice(0, 24)} (${it.code}) 판매기간 리셋 실패로 보임 — 원문: ${JSON.stringify(sf)}`, 'err');
      });
      alert(
        `⚠️ 판매기간(ExpireDate)을 2030-12-31로 리셋 요청했지만, ${statusWarn.length}개 상품은 여전히 과거 날짜로 남아있습니다.\n\n${lines}\n\n` +
        `QSM이 이 리셋을 거부했을 수 있습니다(단종/심사중/판매제한 상품일 때 발생 가능). QSM 판매자센터에서 직접 판매기간을 확인해주세요.`
      );
    } else if (verifyOkN > 0) {
      log(`✅ 판매기간 리셋도 정상 반영됨 (더 이상 만료일 문제로 "판매종료" 표시되지 않습니다)`, 'ok');
    }
  }
}

/* ══════════════════════════════════════════════════════
   가격/수량/종료일 직접 수정 모달
══════════════════════════════════════════════════════ */
async function showPriceQtyModal(items) {
  const modal = document.getElementById('priceQtyModal');
  document.getElementById('priceQtyItems').innerHTML =
    items.slice(0, 6).map(it =>
      `<div class="qty-modal-item">🏷️ ${it.code} | ${(it.brand ? it.brand + ' ' : '') + it.name.slice(0, 35)} — 현재 ¥${(it.curPrice || 0).toLocaleString()}</div>`
    ).join('') + (items.length > 6 ? `<div class="qty-modal-item" style="color:var(--text3)">…외 ${items.length - 6}개</div>` : '');

  document.getElementById('pqPrice').value = '';
  // ★ 단일 상품이고 현재 재고를 알면 그 값으로, 모르면 기본 11 (2026-08-16 사장님 정책: 기본 재고 11)
  const curQty = (items.length === 1 && items[0].qty !== undefined && items[0].qty !== null) ? +items[0].qty : null;
  document.getElementById('pqQty').value = curQty !== null ? String(curQty) : '11';
  document.getElementById('pqExpire').value = '';
  modal.classList.add('show');
  document.getElementById('pqPrice').focus();

  const result = await new Promise(res => {
    document.getElementById('priceQtyOk').onclick = () => {
      const price  = parseInt(document.getElementById('pqPrice').value) || 0;
      const qtyStr = document.getElementById('pqQty').value.trim();
      const qty    = qtyStr !== '' ? parseInt(qtyStr) : undefined;
      const exp    = document.getElementById('pqExpire').value || '';
      if (!price && qty === undefined && !exp) {
        toast('가격, 수량, 종료일 중 하나를 입력하세요', 'err');
        return;
      }
      modal.classList.remove('show');
      res({ price, qty, expireDate: exp });
    };
    document.getElementById('priceQtyCancel').onclick = () => {
      modal.classList.remove('show');
      res(null);
    };
  });
  if (!result) return;

  await setPriceAndQty(items, result);
  // ★ 화면 재고 즉시 갱신 (수량을 입력한 경우)
  if (result.qty !== undefined) {
    items.forEach(it => { it.qty = result.qty; });
    applyFilter();
  }
}

/* ══════════════════════════════════════════════════════
   상태 변경 (구 changeStatus — 내부 호환 브리지)
══════════════════════════════════════════════════════ */
async function changeStatus(items, internalStatus) {
  // 구 코드 호환: S1 → '1', S2 → '2'
  const apiStatus = internalStatus === 'S2' ? '2' : internalStatus === 'S3' ? '3' : '1';
  return await setGoodsStatus(items, apiStatus);
}

/* ══════════════════════════════════════════════════════
   모드 전환
══════════════════════════════════════════════════════ */
function setMode(mode) {
  currentMode = mode;
  ['cardPon','cardWari','cardNormal'].forEach(id => document.getElementById(id).classList.remove('active-pon','active-wari','active-normal'));
  // ★ v1.9.13: 모드 chip 갱신
  const chips = {
    cardNormal: { el: document.getElementById('chipNormal'), activeText: '현재 모드',  idleText: '비활성' },
    cardPon:    { el: document.getElementById('chipPon'),    activeText: '현재 모드',  idleText: '비활성' },
    cardWari:   { el: document.getElementById('chipWari'),   activeText: '현재 모드',  idleText: '비활성' },
  };
  Object.entries(chips).forEach(([id, c]) => {
    if (!c.el) return;
    const isActive = (mode === 'normal' && id === 'cardNormal') || (mode === 'megapon' && id === 'cardPon') || (mode === 'megawari' && id === 'cardWari');
    c.el.className = 'event-mode-chip ' + (isActive ? 'active' : 'idle');
    c.el.textContent = isActive ? c.activeText : c.idleText;
  });
  const lbl = document.getElementById('modeLabel');
  const modeHint = document.getElementById('marginModeHint');
  if (mode === 'megapon') {
    document.getElementById('cardPon').classList.add('active-pon');
    lbl.className = 'mode-indicator mode-pon'; lbl.textContent = '🟦 메가포 모드';
    if (modeHint) { modeHint.textContent = '🟦 메가포'; modeHint.style.color = 'var(--mega-pon)'; }
  } else if (mode === 'megawari') {
    document.getElementById('cardWari').classList.add('active-wari');
    lbl.className = 'mode-indicator mode-wari'; lbl.textContent = '🟥 메가와리 모드';
    if (modeHint) { modeHint.textContent = '🟥 메가와리'; modeHint.style.color = 'var(--mega-wari)'; }
  } else {
    document.getElementById('cardNormal').classList.add('active-normal');
    lbl.className = 'mode-indicator mode-none'; lbl.textContent = '✅ 평상시 모드';
    if (modeHint) { modeHint.textContent = '평상시'; modeHint.style.color = 'var(--green)'; }
  }
  // ⭐ 2026-07-27: 세그먼트(라디오형) 개편 — 모드가 실제로 바뀌면 보이는 패널도 그 모드로 맞춘다.
  //   (보통은 사용자가 이미 그 패널을 보면서 적용 버튼을 눌렀을 테니 그대로겠지만, 다른 경로로
  //   setMode가 호출돼도 화면이 어긋나지 않도록 방어적으로 동기화)
  const targetId = mode === 'megapon' ? 'cardPon' : mode === 'megawari' ? 'cardWari' : 'cardNormal';
  document.querySelectorAll('.seg-btn').forEach(s => s.classList.toggle('viewing', s.dataset.target === targetId));
  ['cardNormal', 'cardPon', 'cardWari'].forEach(id => {
    const card = document.getElementById(id);
    if (card) card.style.display = (id === targetId) ? 'flex' : 'none';
  });
  renderTable();
}

/* ══════════════════════════════════════════════════════
   초기화
══════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', async () => {
  await updateSheetStatus();
  updateUndoButton();  // ★ 초기 undo 버튼 상태 설정

  // ⭐ 2026-07-27: 모드 카드 펼치기/접기(v1.9.13) → 세그먼트(라디오형) 1줄 클릭으로 교체.
  //   세그먼트 클릭 = "이 모드 설정 보기"(뷰 전환)만 한다 — 실제 모드 전환은 패널 안의
  //   [OO 모드 적용] 버튼(setMode 호출, 기존 로직 그대로)에서만 일어난다. 즉 메가포를 보고 있다고
  //   해서 자동으로 메가포 모드가 켜지진 않음(기존 "펼쳐서 미리보기"와 동일한 2단계 유지).
  document.querySelectorAll('.seg-btn').forEach(seg => {
    seg.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach(s => s.classList.remove('viewing'));
      seg.classList.add('viewing');
      const target = seg.dataset.target;
      ['cardNormal', 'cardPon', 'cardWari'].forEach(id => {
        const card = document.getElementById(id);
        if (card) card.style.display = (id === target) ? 'flex' : 'none';
      });
    });
  });

  // ⭐ 2026-07-27: 모드 세그먼트+요율 패널 기본 접기 — [⚙️ 요율 설정] 클릭으로 펼침/접힘 토글.
  //   (사장님 지적 "상단 정보 너무 많음" — 평소엔 현재 모드 한 줄만 보이면 충분)
  document.getElementById('btnModeToggle')?.addEventListener('click', () => {
    const wrap = document.getElementById('modeExpandWrap');
    const btn = document.getElementById('btnModeToggle');
    if (!wrap || !btn) return;
    const isOpen = wrap.style.display !== 'none';
    wrap.style.display = isOpen ? 'none' : 'block';
    btn.textContent = isOpen ? '⚙️ 요율 설정 ▾' : '⚙️ 요율 설정 ▴';
  });

  // ★ 행 액션 드롭다운 메뉴 — 바깥 클릭 시 닫기 (v1.9.9)
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.row-action-wrap')) {
      document.querySelectorAll('.row-action-menu.show').forEach(m => m.classList.remove('show'));
    }
  });

  // 캐시 로드
  const d = await storageGet(['lensItemManagerCache', 'lensDeliveryGroups']);
  if (Array.isArray(d.lensDeliveryGroups) && d.lensDeliveryGroups.length) {
    _deliveryGroups = d.lensDeliveryGroups;  // 배송 그룹 복원 → 고객배송비 드롭다운 활성화
  }
  if (d.lensItemManagerCache?.items?.length && Date.now() - d.lensItemManagerCache.ts < 60*60*1000) {
    allProducts = d.lensItemManagerCache.items;
    // ★ 기획세트 구성품 목록도 캐시에서 복원 (없으면 빈 객체)
    if (d.lensItemManagerCache.bundles && typeof d.lensItemManagerCache.bundles === 'object') {
      _bundlesMap = d.lensItemManagerCache.bundles;
    }
    // ★ v1.9.29: 미저장 변경분(dirty) 복원 → 새로고침/확장 리로드 후에도 [저장+QSM반영] 가능
    if (Array.isArray(d.lensItemManagerCache.dirty) && d.lensItemManagerCache.dirty.length) {
      _dirty = new Set(d.lensItemManagerCache.dirty);
      console.log('[QLens] 미저장 변경분 복원:', _dirty.size, '개', [..._dirty]);
    }
    applyFilter(); updateSummary();
    // ⚠️ v5.12.0: 미저장 임시저장분 복원 시 배너로 명확히 안내 (로컬 캐시일 뿐 시트 반영 아님 — 착각 방지)
    if (_dirty.size > 0) {
      // 배너 표시/숨김은 updateSummary()가 _dirty.size로 일괄 제어 (v5.13.108) — 여기선 안내 토스트만
      toast(`⚠️ 임시 저장분 ${_dirty.size}개 복원 — [💾 저장]으로 시트·QSM에 반영하세요`, 'info');
    } else {
      toast('캐시된 상품 목록 로드', 'info');
    }

    // ★ 기획세트가 있는데 구성품 목록(_bundlesMap)이 비어 있으면 시트에서 다시 로드
    //   (개수만 뜨고 구성품 목록이 사라지던 문제 방지)
    const hasBundleItems = allProducts.some(p => p.itemType === 'bundle' || +p.componentCount > 0);
    const bundlesEmpty = !_bundlesMap || Object.keys(_bundlesMap).length === 0;
    if (_webhookUrl && hasBundleItems && bundlesEmpty) {
      try { await loadBundlesFromSheet(); applyFilter(); } catch (e) { console.warn('[QLens] 번들 복원 실패:', e); }
    }
  }

  const cfg = await storageGet(['calcSettings']);
  _calcCosts = cfg.calcSettings || {};   // ★ v1.9.32: costInputs()는 QC(시트)로 전환됨 — 이제 미사용, 호환 유지용

  // ★ 환율·수수료율은 **시트가 정본** (Config!B2 / B3) — QC 캐시에서 읽어 표시만 한다.
  //   입력칸은 읽기 전용이다. 확장에서 고칠 수 있게 두면 시트와 갈라져 큐렌즈 마진과
  //   시트 마진이 안 맞는다(유류할증 이중출처와 같은 문제).
  //   시트 값을 바꾸려면 시트에서 고치고 [🔄 유류할증 갱신]으로 다시 읽어오면 된다.
  renderCanonRateFields();
  // ★ v5.13.111: 국제배송비 기본값(#rShipFee) 입력칸 삭제 — 복원 코드도 제거.
  //   배대지비용은 항상 상품별(실측 AE열 > I열 > 무게×요율표) 로만 산출한다.
  //   예전에 저장돼 있던 calcSettings.shipFeeJpy 값이 남아 있어도 더는 읽지 않는다.
  if (cfg.calcSettings?.marginRate) document.getElementById('rMarginRate').value = cfg.calcSettings.marginRate;
  if (cfg.calcSettings?.qFeeRate)   document.getElementById('rQFeeRate').value   = cfg.calcSettings.qFeeRate;

  // 메가포 카드의 수수료는 평상시 카드와 연동 (읽기 전용)
  document.getElementById('rQFeeRate').addEventListener('input', e => {
    document.getElementById('rQFeeRateP').value = e.target.value;
  });

  // 버튼들
  document.getElementById('btnAutoSync')?.addEventListener('click', autoSyncAll);
  document.getElementById('btnLoad').addEventListener('click', loadProducts);
  document.getElementById('btnLoadPrices').addEventListener('click', loadAllPricesViaCSV);
  document.getElementById('btnSyncShipFees')?.addEventListener('click', syncCustomerShipFees);
  // (v1.8.4: 소싱 데이터 가져오기 버튼/기능 제거)
  document.getElementById('btnSheetLoad').addEventListener('click', loadFromSheet);
  document.getElementById('btnSheetSave').addEventListener('click', saveToSheet);
  document.getElementById('btnSavePush')?.addEventListener('click', saveAndPushDirty);
  // ⚙️ 더보기 드롭다운 토글 (v5.12.0 — 유틸 버튼 격리)
  const _moreBtn = document.getElementById('btnMoreMenu');
  const _moreDrop = document.getElementById('moreDropdown');
  if (_moreBtn && _moreDrop) {
    _moreBtn.addEventListener('click', (e) => { e.stopPropagation(); _moreDrop.classList.toggle('open'); });
    _moreDrop.addEventListener('click', () => _moreDrop.classList.remove('open'));   // 항목 클릭 시 닫힘
    document.addEventListener('click', (e) => { if (!e.target.closest('.more-wrap')) _moreDrop.classList.remove('open'); });
  }
  // ⚠️ 임시저장 배너 닫기
  document.getElementById('draftBannerDismiss')?.addEventListener('click', () => {
    document.getElementById('draftBanner')?.classList.remove('show');
  });
  // ⚠️ 미저장 변경 있으면 탭 닫기/이동 시 네이티브 경고 (v5.12.0 — 임시저장은 로컬 캐시로 보존됨)
  window.addEventListener('beforeunload', (e) => {
    if (_dirty && _dirty.size > 0) { e.preventDefault(); e.returnValue = ''; }
  });
  document.getElementById('btnOpenSheet')?.addEventListener('click', openSpreadsheet);
  document.getElementById('btnKeywordAnalysis')?.addEventListener('click', openKeywordAnalysis);
  document.getElementById('kwModalClose')?.addEventListener('click', function(){
    document.getElementById('kwModal').classList.remove('show');
  });
  document.getElementById('btnRecalcShip')?.addEventListener('click', recalcAllShipFee);
  // ★ v1.9.29: 정산 CSV로 상품별 수수료율 자동 매핑
  document.getElementById('btnSyncFeeRate')?.addEventListener('click', () => document.getElementById('feeRateFileInput')?.click());
  document.getElementById('feeRateFileInput')?.addEventListener('change', e => {
    if (e.target.files && e.target.files.length) syncFeeRatesFromSettlement(e.target.files);   // 1-3: 다중 파일
    e.target.value = '';
  });
  // 📆 건A: 과거 정산 소급 (1-3: 다중 파일)
  document.getElementById('btnBackfillSettle')?.addEventListener('click', () => document.getElementById('backfillFileInput')?.click());
  document.getElementById('backfillFileInput')?.addEventListener('change', e => {
    if (e.target.files && e.target.files.length) backfillPastSettlement(e.target.files);
    e.target.value = '';
  });
  // ★ v5.13.0: 🚚 실측배송비 CSV / 📦 MIR 실측배송비 CSV 전용 버튼 삭제 —
  //   handleCsvImportFile()가 헤더를 보고 자동 판별해 loadRealShipCsv/loadMirShipCsv로 라우팅한다.
  //   (아래 btnImportCsv 리스너 참조)
  // 📊 건B: 정산 조회
  document.getElementById('btnSettleSummary')?.addEventListener('click', openSettleSummary);
  document.getElementById('settleSummaryClose')?.addEventListener('click', () => document.getElementById('settleSummaryModal')?.classList.remove('show'));

  // 📥 양식 내보내기 (ItemCode 포함 CSV 다운로드)
  document.getElementById('btnExportCsv')?.addEventListener('click', exportCurrentToCsv);
  // 📤 CSV 가져오기 (기존 마진계산기/상품관리 데이터 → 소싱처·링크·소싱가 매칭/추가)
  document.getElementById('btnImportCsv')?.addEventListener('click', () => document.getElementById('csvImportInput')?.click());
  document.getElementById('csvImportInput')?.addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) handleCsvImportFile(f);
    e.target.value = '';
  });

  // ★ Undo/Redo 버튼 + 단축키 (v1.8.9)
  document.getElementById('btnUndo')?.addEventListener('click', doUndo);
  document.getElementById('btnRedo')?.addEventListener('click', doRedo);
  document.addEventListener('keydown', (e) => {
    // input/textarea 안에서는 단축키 무시 (브라우저 기본 undo 동작 보존)
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    const isMod = e.ctrlKey || e.metaKey;
    if (!isMod) return;
    if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault();
      if (e.shiftKey) doRedo();
      else doUndo();
    } else if (e.key === 'y' || e.key === 'Y') {
      e.preventDefault();
      doRedo();
    }
  });
  document.getElementById('btnSheetInit')?.addEventListener('click', initSheets);
  document.getElementById('btnFixHeaders')?.addEventListener('click', async () => {
    if (!_webhookUrl) { toast('Webhook URL 설정 필요', 'err'); return; }
    const btn = document.getElementById('btnFixHeaders');
    btn.disabled = true; btn.textContent = '⏳ 헤더 갱신 중...';
    try {
      const res = await postToWebhook('LENS_FIX_HEADERS', {});
      if (!res.ok) throw new Error(res.error);
      toast('✅ 헤더 최신 컬럼으로 갱신 완료! 데이터는 유지됩니다.', 'ok');
      log('헤더 갱신 완료 (A~AN)', 'ok');
    } catch(e) {
      toast('❌ ' + e.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = '📋 헤더 갱신 (가벼움)';
    }
  });
  document.getElementById('btnModePon').addEventListener('click', () => setMode('megapon'));
  document.getElementById('btnModeWari').addEventListener('click', () => setMode('megawari'));
  document.getElementById('btnModeNormal').addEventListener('click', () => setMode('normal'));

  // ── 계약단가 요율 CSV 업로드 ────────────────────────────────────
  // CSV 형식: 배송사,무게상한(kg),요금(¥)  — 헤더 1행 + 데이터
  // 예: MIR REG,0.5,600
  // ★ 요금은 반드시 **¥(엔화)**. 예전엔 "1000 이상이면 원화로 간주해 ÷9.5" 했는데,
  //   공식 요율표엔 1090¥·4820¥처럼 1000 넘는 정상 엔화 요금이 많아 멀쩡한 값을
  //   1/9.5로 뭉갰다. 추측하지 않는다 — 원화로 보이면 거부하고 사용자에게 알린다.
  // 올린 배송사만 공식표를 덮어쓴다(계약단가). 안 올린 배송사는 공식표 그대로.
  document.getElementById('shipRateCsv')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const rows = text.split('\n').map(r => r.trim()).filter(Boolean);
      const newRates = {};
      const unknown = new Set();
      let parsed = 0, wonLike = 0;
      rows.slice(1).forEach(row => {  // 헤더 건너뜀
        const cols = row.split(',').map(s => s.trim().replace(/["']/g, ''));
        if (cols.length < 3) return;
        const maxKg = parseFloat(cols[1]);
        const fee   = parseFloat(cols[2].replace(/[^\d.]/g, ''));
        if (!cols[0] || isNaN(maxKg) || isNaN(fee)) return;

        const canon = QS.normCarrier(cols[0]);
        if (!canon) { unknown.add(cols[0]); return; }
        // 공식표 최고가가 7,049¥ — 이보다 한참 크면 원화를 잘못 넣은 것.
        if (fee > 20000) { wonLike++; return; }

        (newRates[canon] = newRates[canon] || []).push([maxKg, fee]);
        parsed++;
      });

      if (wonLike > 0) {
        toast(`❌ ${wonLike}행의 요금이 비정상적으로 큽니다. 원화(₩)가 아닌 엔화(¥)로 올려주세요.`, 'err');
        return;
      }
      if (!parsed) {
        toast(`❌ 반영할 요율이 없습니다.${unknown.size ? ` 미지 배송사: ${[...unknown].join(', ')}` : ''}`, 'err');
        return;
      }

      const applied = QS.setOverride(newRates);
      await storageSet({ lensShipRatesV2: newRates });
      toast(`✅ 계약단가 적용: ${applied.join(', ')} (${parsed}행)${unknown.size ? ` / 미지 배송사 무시: ${[...unknown].join(', ')}` : ''}`, 'ok');
      log(`계약단가 CSV 로드: ${parsed}개 구간 (${applied.join(', ')})`, 'ok');
      if (allProducts.length) renderTable();
    } catch (err) {
      toast('❌ CSV 파싱 오류: ' + err.message, 'err');
    } finally {
      e.target.value = '';  // 동일 파일 재업로드 허용
    }
  });

  // 저장된 계약단가 로드
  //  ★ 구 키(lensShipRates)는 읽지 않는다 — ÷9.5로 뭉개진 값과 요율표에 없는
  //    배송사(MIR ECO/EMS)가 섞여 있어 정본을 오염시킨다. 재업로드가 정답.
  const rateData = await storageGet(['lensShipRatesV2']);
  if (rateData.lensShipRatesV2) {
    const applied = QS.setOverride(rateData.lensShipRatesV2);
    if (applied.length) log(`저장된 계약단가 로드됨: ${applied.join(', ')}`, 'ok');
  }

  // ⛽ 시트 정본 설정 캐시 복원 — 유류할증(B1) · 원가환율(F1) · 매출환율(B2) · 수수료율(B3).
  //   앱 시작 시 1회. 계산할 때마다 조회하면 대량 경로에서 GAS 왕복이 N번 터진다.
  await QC.loadFromStorage();
  if (!QC.ready() && _webhookUrl) {
    await refreshShipConfig(true);          // 내부에서 renderCanonRateFields + renderTable
  } else {
    // ★ 캐시를 방금 복원했으니 입력칸을 시트 정본으로 다시 그린다.
    //   (위쪽 renderCanonRateFields()는 QC 로드 전에 돌아 코드 정본으로 그려진 상태다)
    renderCanonRateFields();
    if (allProducts.length) renderTable();
  }

  /* ★ "지금 어느 시트에 붙어 있나"는 이제 버튼 없이 헤더의 #hdrSheetTag가 상시 보여준다
     (updateSheetStatus/autoSyncAll에서 diagnoseSheets 자동 호출 — v5.13.0, 🩺 시트 확인 버튼 삭제).
     Apps Script의 **배포 버전은 편집기 코드의 사진**이다. 편집기에서 SHEET_ID를 고치고
     저장해도, 새 버전으로 배포하지 않으면 웹앱은 옛 SHEET_ID로 계속 돌아간다.
     실제로 그 상태에서 재계산·수식복구를 몇 시간 돌렸고, 전부 테스트시트에 들어갔다.
     두 시트가 행 수까지 같아서 결과만 보고는 구분이 안 됐다. */
  document.getElementById('btnRefreshShipConfig')?.addEventListener('click', () => refreshShipConfig(false));
  document.getElementById('btnReapplyFormulas')?.addEventListener('click', reapplyFormulas);

  /* ★ 다른 화면(큐토)에서 시트 정본을 갱신하면 shipConfigCache가 바뀐다.
     그때 이미 열려 있는 이 화면도 **즉시** 따라가야 SSOT다.
     예전엔 각 페이지가 자기 메모리 캐시만 보고 있어서, 같은 시트를 보는데도
     두 화면의 환율·마진이 서로 달랐다. */
  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[QC.STORAGE_KEY]) return;
      QC.loadFromStorage().then(() => {
        renderCanonRateFields();
        if (allProducts.length) renderTable();
        log(`시트 정본 갱신 감지 → 재계산 (환율 ${QC.exchangeRate()} · 수수료 ${QC.feeRatePct()}%)`, 'ok');
      });
    });
  }

  // 마진계산기 모달 버튼
  document.getElementById('btnMarginCalcCancel')?.addEventListener('click', () => {
    document.getElementById('marginCalcModal').classList.remove('show');
  });
  document.getElementById('btnMarginCalcApply')?.addEventListener('click', applyMarginCalcMatching);
  document.getElementById('marginCalcModal')?.addEventListener('click', e => {
    if (e.target.id === 'marginCalcModal') e.target.classList.remove('show');
  });

  // 시트 연결 도움말
  document.getElementById('btnSheetConnect').addEventListener('click', () => {
    document.getElementById('appsScriptModal').classList.add('show');
  });
  document.getElementById('btnSheetHelp').addEventListener('click', () => {
    document.getElementById('appsScriptModal').classList.add('show');
  });

  // ── 대시보드로 돌아가기
  document.getElementById('btnBackToDashboard')?.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('qlens/index.html') });
  });

  // ── Apps Script 코드 복사
  //  ★ 확장에 동봉된 .gs 파일을 그대로 읽어 복사한다.
  //    예전엔 HTML 안의 #appsScriptCode 엘리먼트를 읽었는데 그 엘리먼트가 아예 없어서
  //    null.textContent로 터졌다(= 복사도 시트 열기도 안 되는 죽은 버튼).
  //    GAS 코드를 HTML에 박아두면 .gs와 별개인 사본이 생겨 반드시 낡는다. 파일이 정본.
  const GAS_FILE = 'QSM_Lens_GAS_v1.9.10.gs';
  // ⭐ 2026-07-27: 안내 문구(HTML)에 파일명을 하드코딩해뒀더니 여러 버전(v1.9.0 → ... → v1.9.9)을
  //   거치는 동안 실제 파일명과 계속 어긋났다(사장님이 "문서엔 옛 버전" 발견). GAS_FILE(정본)에서
  //   읽어와 화면에 표시 → 이제 버전 올릴 때 이 상수 하나만 고치면 화면 문구도 자동으로 맞는다.
  { const _gasFileLabel = document.getElementById('gasFileNameLabel'); if (_gasFileLabel) _gasFileLabel.textContent = GAS_FILE; }

  async function copyAppsScript() {
    try {
      const res = await fetch(chrome.runtime.getURL(GAS_FILE));
      if (!res.ok) throw new Error(`${GAS_FILE} 로드 실패 (${res.status})`);
      const code = await res.text();
      if (!code.trim()) throw new Error(`${GAS_FILE} 내용이 비어 있음`);

      await navigator.clipboard.writeText(code);
      toast(`✅ Apps Script 코드 복사됨 (${GAS_FILE})`, 'ok');
      return true;
    } catch (e) {
      toast('❌ 코드 복사 실패: ' + e.message, 'err');
      log('Apps Script 코드 복사 실패: ' + e.message, 'err');
      return false;
    }
  }

  // ── 코드 복사 + 시트 열기
  //  복사에 실패했는데 시트만 열리면 사용자가 빈 클립보드를 붙여넣게 된다 → 성공했을 때만 연다.
  document.getElementById('btnCopyAndOpen')?.addEventListener('click', async () => {
    if (await copyAppsScript()) window.open('https://sheets.google.com/', '_blank');
  });

  // ── 도움말 모달 닫기
  document.getElementById('btnCloseAppsScript')?.addEventListener('click', () => {
    document.getElementById('appsScriptModal').classList.remove('show');
  });

  // 필터
  ['searchInput','statusFilter','srcFilter','brandFilter','marginFilter','typeFilter'].forEach(id =>
    document.getElementById(id)?.addEventListener('input', applyFilter));
  ['statusFilter','srcFilter','brandFilter','marginFilter','typeFilter'].forEach(id =>
    document.getElementById(id)?.addEventListener('change', applyFilter));

  // 선택 버튼
  document.getElementById('chkAll').addEventListener('change', e => {
    const sl = filtered.slice((page-1)*PER_PAGE, page*PER_PAGE);
    sl.forEach(it => e.target.checked ? _checked.add(it.code) : _checked.delete(it.code));
    updateBulkBar(); renderTable();
  });
  document.getElementById('btnSelectAll').addEventListener('click', () => {
    filtered.forEach(it => _checked.add(it.code)); updateBulkBar(); renderTable();
  });
  document.getElementById('btnSelectNone').addEventListener('click', () => {
    _checked.clear(); updateBulkBar(); renderTable();
  });

  // ★ v1.9.12: 선택 상품 일괄 기획세트 전환
  document.getElementById('btnBulkConvertBundle')?.addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code));
    if (!sel.length) return toast('전환할 상품을 선택하세요', 'err');
    // 이미 기획인 것은 제외
    const targets = sel.filter(it => {
      const isB = it.itemType === 'bundle' || (_bundlesMap[it.code] && _bundlesMap[it.code].length > 0);
      return !isB;
    });
    if (!targets.length) return toast('선택된 상품이 모두 이미 기획세트입니다', 'err');
    openBulkBundleConvertModal(targets);
  });

  // 벌크 액션
  document.getElementById('bulkApplyPrice').addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code));
    applyPriceToItems(sel);
  });
  // ★ 평상시가 일괄 복귀 (화면 모드 무관, 항상 평상시 추천가) — 메가와리 종료 후 사용
  document.getElementById('bulkApplyNormal')?.addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code));
    if (!sel.length) return toast('상품을 선택하세요', 'err');
    applyPriceToItems(sel, null, 'normal');
  });
  document.getElementById('bulkActivate').addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code) && it.status !== 'S2');
    if (!sel.length) return toast('이미 모두 판매 중', 'err');
    setGoodsStatus(sel, '2', '판매 활성화');
  });
  document.getElementById('bulkDeactivate').addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code) && it.status === 'S2');
    if (!sel.length) return toast('이미 모두 중지 상태', 'err');
    handleSuspend(sel);
  });
  document.getElementById('bulkOutOfStock').addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code));
    if (!sel.length) return toast('선택된 상품이 없습니다', 'err');
    handleOutOfStock(sel);
  });
  document.getElementById('bulkDiscontinue').addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code));
    if (!sel.length) return toast('선택된 상품이 없습니다', 'err');
    handleDiscontinued(sel);
  });
  document.getElementById('bulkRestock').addEventListener('click', () => {
    const sel = allProducts.filter(it => _checked.has(it.code));
    if (!sel.length) return toast('선택된 상품이 없습니다', 'err');
    handleRestock(sel);
  });
  document.getElementById('bulkMemo')?.addEventListener('click', setMemoForSelected);

  // 페이지네이션
  document.getElementById('pgPrev').addEventListener('click', () => { page--; renderTable(); });
  document.getElementById('pgNext').addEventListener('click', () => {
    const tp = Math.ceil(filtered.length/PER_PAGE);
    if (page < tp) { page++; renderTable(); }
  });

  // 요율 변경 → 즉시 재계산 + **저장** (예전엔 renderTable만 하고 저장을 안 했다)
  // (v5.13.111: 'rShipFee' / v5.13.112: 'rMegawariRate' 제거 — 입력칸 삭제됨)
  ['rExchangeRate','rMarginRate','rQFeeRate','rMegaponRate','rMegawariEventFee','rMegawariSellerRate'].forEach(id =>
    document.getElementById(id)?.addEventListener('input', () => {
      if (allProducts.length) renderTable();
      saveRatesToStorage();
    }));

  // 모달 닫기 (배경 클릭)
  document.getElementById('appsScriptModal').addEventListener('click', e => {
    if (e.target.id === 'appsScriptModal') e.target.classList.remove('show');
  });

  // ── Q10 Auto에서 받은 상품 수신 처리 ──────────────────────────
  // 1) 이미 큐에 쌓인 상품 로드
  const queueData = await storageGet(['lensIncomingQueue']);
  if (queueData.lensIncomingQueue?.length) {
    _processQ10Queue(queueData.lensIncomingQueue);
  }

  // 2) 실시간 수신 리스너 (Q10 Auto가 보내는 즉시)
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'LENS_NEW_PRODUCT_FROM_Q10' && msg.product) {
      _processQ10Queue([msg.product]);
      return;
    }
    // 사이드패널에서 가격 업데이트 요청
    if (msg.type === 'LENS_UPDATE_PRICE_FROM_PANEL') {
      const item = allProducts.find(p => p.code === msg.code);
      if (!item) {
        sendResponse({ ok: false, error: 'ItemCode를 시트에서 찾을 수 없음' });
        return true;
      }
      const oldPrice = item.sourcePrice || 0;
      item.sourcePrice = msg.newSourcePrice;
      if (msg.sourceUrl && !item.sourceUrl) item.sourceUrl = msg.sourceUrl;
      _dirty.add(item.code);
      applyFilter();
      updateSummary();
      log(`🔄 [사이드패널] 가격 업데이트: ${item.name} ₩${oldPrice.toLocaleString()} → ₩${msg.newSourcePrice.toLocaleString()}`, 'ok');
      toast(`💰 가격 업데이트: ₩${oldPrice.toLocaleString()} → ₩${msg.newSourcePrice.toLocaleString()}`, 'ok');

      // 시트에 자동 저장
      saveToSheet().catch(e => console.warn('자동 저장 실패:', e));
      sendResponse({ ok: true, oldPrice, newPrice: msg.newSourcePrice });
      return true;
    }
  });
});

/* ── Q10 Auto 상품 큐 처리 ─────────────────────────────────────── */
function _processQ10Queue(queue) {
  if (!queue?.length) return;
  let added = 0;

  queue.forEach(p => {
    // 이미 있는 소싱 URL이면 업데이트만
    const existing = allProducts.find(it => it.sourceUrl && it.sourceUrl === p.sourceUrl);
    if (existing) {
      if (p.sourcePrice && !existing.sourcePrice) existing.sourcePrice = p.sourcePrice;
      if (p.brand && !existing.brand) existing.brand = p.brand;
      return;
    }

    // 신규 상품 추가 (code 없이 소싱 데이터로만 구성)
    allProducts.unshift({
      code: '',           // QSM 미등록 상태
      seller: '',
      status: 'S0',       // 등록 대기
      name: p.name || '',
      brand: p.brand || '',
      sourceUrl: p.sourceUrl || '',
      sourcePrice: p.sourcePrice || 0,
      shipFee: 0,
      weight: 0,
      carrier: '',
      marginRate: 0,
      basePrice: 0,
      curPrice: 0,
      customerShipJpy: 0,
      intlShipKrw: 0,
      memo: `Q10 Auto 수신 ${new Date(p.receivedAt || Date.now()).toLocaleString('ko-KR')}`,
      _fromQ10: true,     // 강조 표시용
    });
    added++;
  });

  if (added > 0) {
    // 큐 비우기
    chrome.storage.local.set({ lensIncomingQueue: [] });
    applyFilter();
    updateSummary();
    toast(`📥 Q10 Auto에서 ${added}개 상품 수신`, 'ok');
    log(`Q10 Auto 수신: ${added}개 추가`, 'ok');
  }
}
