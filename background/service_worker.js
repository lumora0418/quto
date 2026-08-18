// Q10 Auto — Background Service Worker

// 🚫 동영상 절대 차단 — 판정 정본(QNV). ①층(API payload 최종 검증)이 여기서 돈다.
//    popup에서 이미 검사하지만, SW는 **모든** QSM 호출이 반드시 지나는 마지막 관문이라
//    popup을 거치지 않는 경로(콘텐츠 스크립트·미래의 신규 호출부)까지 덮는다.
try { importScripts('/common/no_video.js'); } catch (e) { console.error('[Q10] no_video.js 로드 실패', e); }

chrome.runtime.onInstalled.addListener(() => {
  // 설치 시 기본 설정
  chrome.storage.local.get(['settings'], (d) => {
    if (!d.settings) {
      chrome.storage.local.set({
        settings: { margin: 30, shipping: 3000, rate: 10.2 }
      });
    }
  });

  // 🔄 v4 마이그레이션: 구 masterSheetUrl → 통합 sheetsWebhookUrl
  //   (설정 페이지를 안 열어도 업데이트 즉시 정리 — 팝업 전용 사용자 커버)
  _migrateMasterSheetUrl();

  // 아이콘 클릭 → 사이드패널 자동 열기
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  // ⛽ 매월 1일 유류할증료 알람 설정
  _setupFuelSurchargeAlarm();

  // 📊 QSM Analytics 일별 보존기간 체크 알람
  _setupAnalyticsRetentionAlarm();

  // 🔔 건3: 신규 주문 실시간 알림 폴링 알람
  _setupOrderPollAlarm();

  // 📅 월말 정산 알림
  _setupSettleReminderAlarm();

  // 🩺 샵 진단 주간 리마인더 — 사용자가 켠 경우만 (기본 꺼짐, item_manager 강제 자동분석 아님)
  _restoreShopDiagReminderAlarm();
});

// 시작 시에도 사이드패널 동작 유지
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  _setupFuelSurchargeAlarm();       // 알람 재등록 (Chrome 재시작 시 알람이 사라질 수 있음)
  _setupAnalyticsRetentionAlarm();  // QSM Analytics 보존기간 체크 알람
  _setupOrderPollAlarm();           // 🔔 건3: 주문 폴링 알람 재등록
  _setupSettleReminderAlarm();      // 📅 월말 정산 알림 재등록
  _restoreShopDiagReminderAlarm();  // 🩺 샵 진단 리마인더 재등록 (켜져 있었으면)
});

// 🔄 v4 마이그레이션: 구 masterSheetUrl → 통합 sheetsWebhookUrl
//   sheetsWebhookUrl이 비어있으면 값을 옮기고, 어느 경우든 구 키를 제거한다.
function _migrateMasterSheetUrl() {
  chrome.storage.local.get(['masterSheetUrl', 'sheetsWebhookUrl'], m => {
    if (chrome.runtime.lastError) return;
    if (!m.masterSheetUrl) return;  // 옮길 게 없음
    if (!m.sheetsWebhookUrl) {
      chrome.storage.local.set({ sheetsWebhookUrl: m.masterSheetUrl }, () => {
        if (chrome.runtime.lastError) return;
        chrome.storage.local.remove('masterSheetUrl');
        console.log('[Q10-Migrate] masterSheetUrl → sheetsWebhookUrl 이전 완료');
      });
    } else {
      // 통합 URL이 이미 있으면 구 키만 정리
      chrome.storage.local.remove('masterSheetUrl');
    }
  });
}

// ═══════════════════════════════════════
//  🔗 QSM Lens 외부 연동 핸들러
//  QSM Lens에서 API 키 요청 시 공유
// ═══════════════════════════════════════
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  // Ping 응답 (QSM Lens 자동 감지용)
  if (msg.type === 'Q10_PING') {
    sendResponse({ ok: true, pong: true, name: 'Q10 Auto' });
    return true;
  }
  // API 키 + 스캔 데이터 공유
  if (msg.type === 'Q10_EXPORT_DATA') {
    chrome.storage.local.get([
      'qsmApiKey','qsmUserId','qsmPassword',
      'dpApiKey_gemini','dpApiKey_claude','dpApiKey_chatgpt',
      'sheetsWebhookUrl', 'sheetsId'
    ], d => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message }); return;
      }
      sendResponse({
        ok: true,
        qsmApiKey:  d.qsmApiKey   || '',
        qsmUserId:  d.qsmUserId   || '',
        qsmPassword: d.qsmPassword || '',
        sheetsWebhookUrl: d.sheetsWebhookUrl || '',
        sheetsId: d.sheetsId || ''
      });
    });
    return true; // async
  }
  // 구글 시트 webhook URL만 요청
  if (msg.type === 'Q10_GET_WEBHOOK_URL') {
    chrome.storage.local.get(['sheetsWebhookUrl','sheetsId'], d => {
      sendResponse({
        ok: true,
        sheetsWebhookUrl: d.sheetsWebhookUrl || '',
        sheetsId: d.sheetsId || ''
      });
    });
    return true;
  }
  // 🔄 큐렌즈 "상세수정" 요청 — 기존 상품(ItemCode)을 수정모드로 큐토에 넘김
  //   큐토 팝업/사이드패널이 열릴 때 q10PendingUpdate를 읽어 수정모드로 자동 진입
  if (msg.type === 'Q10_OPEN_UPDATE') {
    const req = {
      itemCode:   String(msg.itemCode   || '').replace(/[^\d]/g, '').slice(0, 10),
      sellerCode: String(msg.sellerCode || ''),
      name:       String(msg.name       || ''),
      ts: Date.now(),
    };
    if (!/^\d{9,10}$/.test(req.itemCode)) {
      sendResponse({ ok: false, error: 'ItemCode(9~10자리)가 올바르지 않습니다' });
      return true;
    }
    chrome.storage.local.set({ q10PendingUpdate: req }, () => {
      // 사이드패널 자동 열기 시도 (user gesture 컨텍스트가 아니면 실패할 수 있음 — best effort)
      try {
        const winId = sender?.tab?.windowId;
        if (winId != null && chrome.sidePanel?.open) {
          chrome.sidePanel.open({ windowId: winId }).catch(() => {});
        }
      } catch (_) {}
      sendResponse({ ok: true });
    });
    return true;
  }
});
function _setupFuelSurchargeAlarm() {
  try {
    chrome.alarms.get('q10_fuel_surcharge', existing => {
      if (existing) return;  // 이미 등록됨

      // 다음 달 1일 09:00 KST 계산
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth() + 1, 1, 9, 0, 0);
      // 매월 반복 (30일 주기 — 정확히 1일에 트리거되지는 않지만 근사)
      chrome.alarms.create('q10_fuel_surcharge', {
        when: next.getTime(),
        periodInMinutes: 60 * 24 * 30   // 약 30일
      });
      console.log('[Q10-Alarm] 유류할증료 알람 등록:', next.toLocaleString('ko-KR'));
    });
  } catch (e) {
    console.warn('[Q10-Alarm] 알람 등록 실패:', e.message);
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  // ── 유류할증료 알람 ──
  if (alarm.name === 'q10_fuel_surcharge') {
    const now = new Date();
    if (now.getDate() > 5) return;
    const month = now.toISOString().slice(0, 7);
    // ★ 유류할증 단가의 정본은 **시트 ShipRates!B1** 하나다 (확장은 읽어서 캐시만 함).
    //   예전엔 확장이 chrome.storage.fuelSurcharges에 월별 단가를 따로 저장하고
    //   "이번 달 값이 있으면 알림 생략"했는데, 그 저장소 자체가 이중출처였다.
    //   이제 확장은 단가를 소유하지 않으므로 "입력 여부"를 알 수 없다 → 매월 그냥 알린다.
    try {
      chrome.notifications.create('q10_fuel_alert_' + month, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('assets/icons/q10-128.png'),
        title: '⛽ 유류할증료 갱신',
        message: `${month} 유류할증 단가를 시트 ShipRates!B1에 입력한 뒤, 확장에서 [🔄 유류할증 갱신]을 눌러 주세요.`,
        priority: 2, requireInteraction: true
      }, () => { if (chrome.runtime.lastError) console.warn('[Q10-Notif] 알림 실패:', chrome.runtime.lastError.message); });
    } catch (e) { console.warn('[Q10-Notif] 알림 오류:', e.message); }
  }

  // ── 📊 QSM Analytics 보존기간 체크 알람 ──
  if (alarm.name === 'q10_analytics_retention') {
    _checkAnalyticsRetention();
  }

  // ── 🔔 건3: 신규 주문 폴링 알람 ──
  if (alarm.name === 'q10_order_poll') {
    _pollNewOrders();
  }

  // ── 📅 월말 정산 알림 ──
  if (alarm.name === 'q10_settle_reminder') {
    _checkSettleReminder();
  }

  // ── 🩺 샵 진단 주간 리마인더 ──
  if (alarm.name === 'q10_shopdiag_reminder') {
    _fireShopDiagReminder();
  }
});

/* ═══════════════════════════════════════════════════════════
   🩺 샵 진단 주간 리마인더 (v5.13.89)
   - qlens/shop_diagnosis.js가 자동으로 파일을 받아 분석하는 게 아니다(MV3는 브라우저가
     꺼져 있으면 백그라운드 실행이 안 됨) — 그냥 "이번 주 샵 진단 해볼 때예요" 알림만
     띄우고, 클릭하면 sidepanel.html#shopdiag 를 열어준다. 실제 분석은 사람이 파일을 올려야 한다.
   - 사용자가 사이드패널의 [매주 알림 받기] 체크박스를 켰을 때만 알람이 존재한다
     (정산 알림과 달리 기본 OFF — 파일 준비가 안 된 사람에게 매주 알림이 뜨면 성가시다).
   ═══════════════════════════════════════════════════════════ */
function _setupShopDiagReminderAlarm() {
  try {
    chrome.alarms.get('q10_shopdiag_reminder', existing => {
      if (existing) return;
      const now = new Date();
      // 다음 월요일 10:00
      const daysUntilMon = (8 - now.getDay()) % 7 || 7;
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilMon, 10, 0, 0);
      chrome.alarms.create('q10_shopdiag_reminder', { when: next.getTime(), periodInMinutes: 60 * 24 * 7 });
      console.log('[Q10-Alarm] 샵 진단 리마인더 등록:', next.toLocaleString('ko-KR'));
    });
  } catch (e) { console.warn('[Q10-Alarm] 샵 진단 리마인더 등록 실패:', e.message); }
}
function _clearShopDiagReminderAlarm() {
  chrome.alarms.clear('q10_shopdiag_reminder', () => {
    console.log('[Q10-Alarm] 샵 진단 리마인더 해제');
  });
}
function _restoreShopDiagReminderAlarm() {
  chrome.storage.local.get(['shopDiagReminderOn'], d => {
    if (d && d.shopDiagReminderOn) _setupShopDiagReminderAlarm();
  });
}
function _fireShopDiagReminder() {
  try {
    chrome.notifications.create('q10_shopdiag_reminder_' + Date.now(), {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icons/q10-128.png'),
      title: '🩺 이번 주 샵 진단 해볼 때예요',
      message: 'QSM에서 거래·트래픽·상품정보 엑셀을 받아 샵진단 탭에 올리면 매출/재고/전환/마진을 한번에 봅니다.',
      priority: 1, requireInteraction: false
    }, () => { if (chrome.runtime.lastError) console.warn('[Q10-Notif] 샵진단 알림 실패:', chrome.runtime.lastError.message); });
  } catch (e) { console.warn('[Q10-Notif] 샵진단 알림 오류:', e.message); }
}

/* ═══════════════════════════════════════════════════════════
   🔔 건3: 신규 주문 실시간 알림 (chrome.alarms 폴링 + chrome.notifications)
   - 주기마다 QSM 주문(stat 1·2·3) 조회 → 스냅샷 비교 → 신규 발견 시
     ⓐ 데스크톱 알림  ⓑ 건2 1단계 가주문 즉시기록(LENS_DSETTLE_ADD)
   - cert key 없음/만료(-110/-130) → 스킵 + 6시간 1회 안내 알림 (조용한 실패 없음)
   ═══════════════════════════════════════════════════════════ */
function _setupOrderPollAlarm() {
  chrome.storage.local.get(['q10_orderPoll'], d => {
    const cfg = d.q10_orderPoll || { enabled: true, intervalMin: 10 };
    if (!d.q10_orderPoll) chrome.storage.local.set({ q10_orderPoll: cfg });   // 최초 기본값 시딩
    chrome.alarms.clear('q10_order_poll', () => {
      if (cfg.enabled) {
        const p = Math.max(5, Math.min(60, +cfg.intervalMin || 10));
        chrome.alarms.create('q10_order_poll', { periodInMinutes: p, delayInMinutes: 1 });
      }
    });
  });
}

// QSM QAPI 직접 호출 (SW 내부용 — QSM_API_CALL 핸들러와 동일 규격)
async function _qsmApiFetch(method, params, version, certKey) {
  const url = `https://api.qoo10.jp/GMKT.INC.Front.QAPIService/ebayjapan.qapi/${method}`;
  const body = new URLSearchParams({ returnType: 'application/json', ...(params || {}) }).toString();
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'GiosisCertificationKey': certKey, 'QAPIVersion': String(version || '1.0') },
    body,
  });
  const text = await r.text();
  let result; try { result = JSON.parse(text); } catch { result = { _raw: text.slice(0, 500) }; }
  const code = result.ResultCode ?? result.resultCode;
  return { ok: code === 0 || code === '0', code, msg: result.ResultMsg || result.resultMsg, result: result.ResultObject || result.resultObject };
}

// 필드 자동 탐색 (건1의 pick과 동일 규격)
function _pollPick(o, exact, contains) {
  for (const k of exact) { if (o[k] != null && o[k] !== '') return o[k]; }
  const keys = Object.keys(o);
  for (const pat of (contains || [])) {
    const hit = keys.find(k => { const lk = k.toLowerCase(); return lk.includes(pat) && o[k] != null && o[k] !== '' && typeof o[k] !== 'object'; });
    if (hit) return o[hit];
  }
  return '';
}

function _pollAuthNotifyOnce(last) {
  const now = Date.now();
  if (last && now - last < 6 * 3600 * 1000) return;   // 6시간 1회만
  chrome.storage.local.set({ q10_pollAuthNotified: now });
  try {
    chrome.notifications.create('q10-poll-auth-' + now, {
      type: 'basic', iconUrl: chrome.runtime.getURL('assets/icons/q10-128.png'),
      title: '🔔 QSM 인증 필요', message: '신규 주문 자동 알림을 위해 확장을 열어 QSM에 재인증해 주세요.', priority: 2,
    }, () => { if (chrome.runtime.lastError) {} });
  } catch (e) {}
}

async function _pollNewOrders() {
  try {
    const d = await chrome.storage.local.get(['q10_orderPoll', 'qsmCertKey', 'lensSheetsWebhookUrl', 'q10_order_snapshot', 'q10_pollAuthNotified']);
    const cfg = d.q10_orderPoll || { enabled: true };
    if (!cfg.enabled) return;
    const certKey = d.qsmCertKey;
    if (!certKey) { _pollAuthNotifyOnce(d.q10_pollAuthNotified); return; }

    // 최근 3일 (신규 주문은 항상 최근) — yyyyMMdd
    const fmt = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
    const ed = fmt(Date.now()), sd = fmt(Date.now() - 3 * 864e5);
    let collected = [], authFail = false;
    for (const st of [1, 2, 3]) {
      const res = await _qsmApiFetch('ShippingBasic.GetShippingInfo_v2', { search_Sdate: sd, search_Edate: ed, ShippingStat: st }, '1.0', certKey);
      if (res.code === -110 || res.code === -130) { authFail = true; break; }   // 인증 만료
      if (res.ok && Array.isArray(res.result)) collected = collected.concat(res.result);
    }
    if (authFail) { _pollAuthNotifyOnce(d.q10_pollAuthNotified); return; }

    // 주문번호로 중복 제거
    const byNo = {};
    collected.forEach(o => {
      const no = String(_pollPick(o, ['OrderNo', 'orderNo', 'packNo', 'ordNo'], ['orderno', 'packno', 'ordno']) || '').trim();
      if (no) byNo[no] = o;
    });
    const allNos = Object.keys(byNo);
    if (!allNos.length) return;

    const snapArr = Array.isArray(d.q10_order_snapshot) ? d.q10_order_snapshot : [];
    const snap = new Set(snapArr);
    const isFirstRun = snap.size === 0;
    const newNos = allNos.filter(no => !snap.has(no));
    // 스냅샷 갱신 (최근 3000개 유지)
    const merged = Array.from(new Set(snapArr.concat(allNos))).slice(-3000);
    await chrome.storage.local.set({ q10_order_snapshot: merged });

    // ★ 최초 실행이면 기존 주문을 신규로 오인하지 않도록 스냅샷만 시딩하고 종료
    if (isFirstRun || !newNos.length) return;

    // ⓐ 데스크톱 알림
    const names = newNos.slice(0, 3)
      .map(no => String(_pollPick(byNo[no], ['GoodsName', 'ItemTitle', 'itemTitle', 'goodsName', 'ItemName'], ['goodsname', 'itemname', 'title']) || '').slice(0, 20))
      .filter(Boolean);
    try {
      chrome.notifications.create('q10-new-order-' + Date.now(), {
        type: 'basic', iconUrl: chrome.runtime.getURL('assets/icons/q10-128.png'),
        title: `🎉 신규 주문 ${newNos.length}건`,
        message: (names.join(', ') || '새 주문이 도착했습니다') + (newNos.length > names.length ? ` 외 ${newNos.length - names.length}건` : ''),
        priority: 2,
      }, () => { if (chrome.runtime.lastError) {} });
    } catch (e) {}

    // ⓑ 건2 1단계: 가주문 즉시기록 (LENS_DSETTLE_ADD)
    if (d.lensSheetsWebhookUrl) {
      const orders = newNos.map(no => {
        const o = byNo[no];
        return {
          orderNo: no,
          buyDate:   String(_pollPick(o, ['OrderDate', 'orderDate', 'PaymentDate', 'paymentDate'], ['orderdate', 'paymentdate', 'regdate']) || '').slice(0, 10),
          goodsName: String(_pollPick(o, ['GoodsName', 'ItemTitle', 'itemTitle', 'goodsName', 'ItemName'], ['goodsname', 'itemname', 'title']) || ''),
          qty:       +_pollPick(o, ['OrderQty', 'orderQty', 'Qty', 'qty', 'GoodsQty', 'ItemQty'], ['orderqty', 'goodsqty', 'itemqty', 'qty']) || 1,
          option:    String(_pollPick(o, ['OptionInfo', 'optionInfo', 'Option', 'option'], ['optioninfo', 'option']) || ''),
          displayAmt: +_pollPick(o, ['OrderPrice', 'orderPrice', 'paymentAmt', 'settleAmt', 'payAmt'], ['orderprice', 'paymentamt', 'payamt', 'amount']) || 0,
          // 1-1: 시트 O열 상품코드 — 마진계산불가 행을 상품과 잇는 키
          itemCode:  String(_pollPick(o, ['ItemCode', 'itemCode', 'GoodsCode', 'goodsCode', 'ItemNo'], ['itemcode', 'goodscode', 'itemno']) || ''),
        };
      });
      try {
        await fetch(d.lensSheetsWebhookUrl, {
          method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'LENS_DSETTLE_ADD', orders }), redirect: 'follow',
        });
      } catch (e) { console.warn('[Q10-Poll] 가주문 기록 실패:', e.message); }
    }
    console.log('[Q10-Poll] 신규 주문', newNos.length, '건 감지 → 알림 + 가주문 기록');
  } catch (e) { console.warn('[Q10-Poll] 폴링 오류:', e.message); }
}

// ═══════════════════════════════════════
//  📊 QSM Analytics 보존기간 체크 알람
//  매일 오전 10시에 실행 — 보존기간 초과 시 알림
// ═══════════════════════════════════════
function _setupAnalyticsRetentionAlarm() {
  try {
    chrome.alarms.get('q10_analytics_retention', existing => {
      if (existing) return;
      const now  = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 0, 0);
      chrome.alarms.create('q10_analytics_retention', {
        when: next.getTime(),
        periodInMinutes: 60 * 24  // 매일 반복
      });
      console.log('[Q10-Alarm] QSM Analytics 보존기간 알람 등록:', next.toLocaleString('ko-KR'));
    });
  } catch (e) {
    console.warn('[Q10-Alarm] Analytics 알람 등록 실패:', e.message);
  }
}

const RETENTION_DAYS_MAP = { '1month': 30, '6months': 180, '1year': 365 };

function _checkAnalyticsRetention() {
  chrome.storage.local.get(['qsmAnalyticsSnapshots','qsmAnalyticsConfig'], d => {
    const snapshots = Array.isArray(d.qsmAnalyticsSnapshots) ? d.qsmAnalyticsSnapshots : [];
    const cfg       = d.qsmAnalyticsConfig || { retentionPeriod: '1month', lastCleanupNotice: 0 };
    if (!snapshots.length) return;

    const days   = RETENTION_DAYS_MAP[cfg.retentionPeriod] || 30;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const old    = snapshots.filter(s => s.ts < cutoff);
    if (!old.length) return;

    // 마지막 알림으로부터 1일 이상 지났을 때만 발송
    const since = Date.now() - (cfg.lastCleanupNotice || 0);
    if (since < 24 * 60 * 60 * 1000) return;

    const periodLabel = { '1month':'1개월', '6months':'6개월', '1year':'1년' }[cfg.retentionPeriod] || '1개월';
    try {
      chrome.notifications.create('q10_analytics_cleanup_' + Date.now(), {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('assets/icons/q10-128.png'),
        title: '📊 QSM 분석 데이터 정리 시기',
        message: `보존기간(${periodLabel})을 초과한 스냅샷이 ${old.length}개 있습니다. QSM 분석 페이지에서 정리해주세요.`,
        priority: 1
      }, () => { if (chrome.runtime.lastError) console.warn('[Q10-Notif]', chrome.runtime.lastError.message); });
    } catch (e) { console.warn('[Q10-Notif] Analytics 알림 오류:', e.message); }

    // 알림 시각 업데이트
    cfg.lastCleanupNotice = Date.now();
    chrome.storage.local.set({ qsmAnalyticsConfig: cfg });
  });
}

// ═══════════════════════════════════════
//  📅 월말 정산 알림 — 매일 오전 10시 30분에 체크
//  사장님 요청: "말일이 되면 정산해야 한다고 알림" — CSV 업로드 여부는 확인하지 않고
//  (유류할증 알람과 동일 철학: 확장이 "했는지 여부"를 갖고 있지 않음 → 그냥 매달 알린다)
//  ① 오늘이 이번 달 마지막 날이면 "이번 달" 알림
//  ② 다음 달 1~3일인데 지난달 알림을 아직 못 보냈으면(그날 컴퓨터를 안 켰을 수도 있으니) 보정 알림
// ═══════════════════════════════════════
function _setupSettleReminderAlarm() {
  try {
    chrome.alarms.get('q10_settle_reminder', existing => {
      if (existing) return;
      const now  = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 30, 0);
      chrome.alarms.create('q10_settle_reminder', {
        when: next.getTime(),
        periodInMinutes: 60 * 24  // 매일 반복
      });
      console.log('[Q10-Alarm] 월말 정산 알림 등록:', next.toLocaleString('ko-KR'));
    });
  } catch (e) {
    console.warn('[Q10-Alarm] 정산 알림 등록 실패:', e.message);
  }
}

function _isLastDayOfMonth(d) {
  const t = new Date(d);
  t.setDate(t.getDate() + 1);
  return t.getMonth() !== d.getMonth();
}

async function _checkSettleReminder() {
  try {
    const now = new Date();
    const thisMonthKey = now.toISOString().slice(0, 7);
    const prevMonthDate = new Date(now.getFullYear(), now.getMonth(), 0);   // 이번 달 0일 = 지난달 말일
    const prevMonthKey = prevMonthDate.toISOString().slice(0, 7);

    let targetMonth = null;
    if (_isLastDayOfMonth(now)) targetMonth = thisMonthKey;          // ① 오늘이 말일
    else if (now.getDate() <= 3) targetMonth = prevMonthKey;         // ② 새 달 1~3일 보정

    if (!targetMonth) return;

    const { q10_settleReminder } = await chrome.storage.local.get(['q10_settleReminder']);
    const notified = (q10_settleReminder && q10_settleReminder.lastNotifiedMonth) || '';
    if (notified === targetMonth) return;   // 이미 이 달치는 알림 보냄

    try {
      chrome.notifications.create('q10_settle_reminder_' + targetMonth, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('assets/icons/q10-128.png'),
        title: '📅 정산할 때가 됐어요',
        message: `${targetMonth} 판매내역 CSV를 QSM에서 받아 상품관리 탭의 [📊 정산CSV 수수료율] 버튼으로 올려주세요.`,
        priority: 2, requireInteraction: true
      }, () => { if (chrome.runtime.lastError) console.warn('[Q10-Notif] 알림 실패:', chrome.runtime.lastError.message); });
    } catch (e) { console.warn('[Q10-Notif] 정산 알림 오류:', e.message); }

    await chrome.storage.local.set({ q10_settleReminder: { lastNotifiedMonth: targetMonth } });
  } catch (e) { console.warn('[Q10-Alarm] 정산 알림 체크 오류:', e.message); }
}

// 알림 클릭 시 해당 페이지 열기
chrome.notifications?.onClicked?.addListener(id => {
  if (id.startsWith('q10_fuel_alert_')) {
    chrome.tabs.create({ url: chrome.runtime.getURL('pages/settings.html#fuelSurchargeMonth') });
    chrome.notifications.clear(id);
  }
  if (id.startsWith('q10_analytics_cleanup_')) {
    chrome.tabs.create({ url: chrome.runtime.getURL('pages/qsm_analytics.html') });
    chrome.notifications.clear(id);
  }
  if (id.startsWith('q10_settle_reminder_')) {
    chrome.tabs.create({ url: chrome.runtime.getURL('qlens/item_manager.html') });
    chrome.notifications.clear(id);
  }
  if (id.startsWith('q10_shopdiag_reminder_')) {
    chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html#shopdiag') });
    chrome.notifications.clear(id);
  }
});

// ════════════════════════════════════════════════════════════════
//  📁 Google Drive 통합 모듈
// ════════════════════════════════════════════════════════════════
//   • OAuth 토큰 가져오기 (chrome.identity)
//   • Drive 파일 업로드 (multipart)
//   • 폴더 자동 생성/검색
//   • 공개 링크 생성 (lh3.googleusercontent.com 호환)
// ════════════════════════════════════════════════════════════════

// OAuth 토큰 가져오기 — chrome.identity.launchWebAuthFlow 사용
//   manifest oauth2 대신 사용자가 입력한 Client ID를 storage에서 사용
//   토큰은 storage에 캐시 (만료 1시간)
async function _getGoogleAuthToken(interactive = true) {
  // 캐시된 토큰 확인 (1시간 유효)
  const d = await new Promise(r => chrome.storage.local.get(['googleAuthToken','googleAuthTokenExp','googleOAuthClientId'], r));

  if (d.googleAuthToken && d.googleAuthTokenExp && Date.now() < d.googleAuthTokenExp - 60000) {
    return d.googleAuthToken;
  }

  const clientId = d.googleOAuthClientId;
  if (!clientId || !/\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new Error(
      'Google OAuth Client ID가 설정되지 않았습니다.\n\n' +
      '설정 페이지 → 📁 Google Drive 이미지 호스팅 섹션에서\n' +
      'Client ID를 발급 받아 입력해주세요. (5분 소요)'
    );
  }

  if (!interactive) {
    throw new Error('인증된 토큰이 없습니다 (interactive=true로 호출 필요)');
  }

  // OAuth 2.0 Implicit Flow
  const redirectUri = chrome.identity.getRedirectURL();
  const scope = encodeURIComponent('https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets');
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?` +
    `client_id=${encodeURIComponent(clientId)}` +
    `&response_type=token` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${scope}` +
    `&prompt=consent`;

  const responseUrl = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, (responseUrl) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!responseUrl) { reject(new Error('인증 응답이 없습니다 (사용자가 취소했거나 팝업 차단)')); return; }
      resolve(responseUrl);
    });
  });

  // URL fragment에서 access_token 추출
  // 예: https://...chromiumapp.org/#access_token=ya29.xxx&token_type=Bearer&expires_in=3599
  const m = responseUrl.match(/[#&]access_token=([^&]+)/);
  if (!m) throw new Error('access_token을 받지 못했습니다');
  const token = decodeURIComponent(m[1]);
  const expiresIn = parseInt((responseUrl.match(/[#&]expires_in=(\d+)/) || [, '3600'])[1]) || 3600;
  const exp = Date.now() + (expiresIn * 1000);

  await new Promise(r => chrome.storage.local.set({
    googleAuthToken: token,
    googleAuthTokenExp: exp
  }, r));

  return token;
}

// 토큰 무효화 (재로그인 필요 시)
async function _revokeGoogleAuthToken() {
  await new Promise(r => chrome.storage.local.remove(['googleAuthToken','googleAuthTokenExp'], r));
}

// Drive에 폴더가 있으면 ID 반환, 없으면 새로 생성
async function _ensureDriveFolder(token, name, parentId = null) {
  // 1) 폴더 검색
  const q = `name='${name.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false` +
    (parentId ? ` and '${parentId}' in parents` : '');
  const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`;
  const sr = await fetch(searchUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (!sr.ok) throw new Error(`Drive 검색 실패 (${sr.status}): ${(await sr.text()).slice(0, 200)}`);
  const sj = await sr.json();
  if (sj.files?.length > 0) return sj.files[0].id;

  // 2) 없으면 생성
  const meta = { name, mimeType: 'application/vnd.google-apps.folder' };
  if (parentId) meta.parents = [parentId];
  const cr = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(meta)
  });
  if (!cr.ok) throw new Error(`Drive 폴더 생성 실패 (${cr.status}): ${(await cr.text()).slice(0, 200)}`);
  const cj = await cr.json();
  return cj.id;
}

// dataURL → Blob 변환
function _dataUrlToBlob(dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const mimeMatch = head.match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const bin = atob(b64);
  const len = bin.length;
  const arr = new Uint8Array(len);
  for (let i = 0; i < len; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

// Drive에 파일 업로드 (multipart) + 공개 권한 설정
async function _uploadToDrive(token, blob, fileName, folderId) {
  // 1) 메타데이터 + 파일 본문 multipart 업로드
  const metadata = { name: fileName, parents: folderId ? [folderId] : [] };
  const boundary = '------Q10AutoBoundary' + Date.now();
  const delim = `--${boundary}`;
  const closeDelim = `--${boundary}--`;

  // FormData 방식이 service_worker에서 잘 안 되므로 수동 multipart
  const blobBuffer = await blob.arrayBuffer();
  const blobBytes = new Uint8Array(blobBuffer);

  const head =
    `${delim}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify(metadata) + `\r\n` +
    `${delim}\r\n` +
    `Content-Type: ${blob.type}\r\n\r\n`;
  const tail = `\r\n${closeDelim}`;

  const headBytes = new TextEncoder().encode(head);
  const tailBytes = new TextEncoder().encode(tail);

  const body = new Uint8Array(headBytes.length + blobBytes.length + tailBytes.length);
  body.set(headBytes, 0);
  body.set(blobBytes, headBytes.length);
  body.set(tailBytes, headBytes.length + blobBytes.length);

  const upRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body: body
  });

  if (!upRes.ok) {
    const errText = (await upRes.text()).slice(0, 500);
    throw new Error(`Drive 업로드 실패 (${upRes.status}): ${errText}`);
  }
  const fileMeta = await upRes.json();
  const fileId = fileMeta.id;

  // 2) 공개 권한 설정 ("anyone with link can view")
  const permRes = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/permissions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'anyone' })
  });
  if (!permRes.ok) {
    console.warn('[Q10-Drive] 공개 권한 설정 실패:', permRes.status);
  }

  // 3) URL 생성 — 외부 서버(Qoo10, 시트 등)에서 hotlink 가능한 URL
  //
  // ⭐ v2.5.17: URL 형식 변경 — 사용자 보고: "큐텐 등록 SUCCESS인데 썸네일 흰 박스 (10분 지나도)"
  //   원인 추정: lh3.googleusercontent.com/d/{id}=w1080 형식은 2024년 이후 외부 서버에서 종종 차단됨
  //   해결: drive.google.com/thumbnail?id={id}&sz=w1080 형식이 더 안정적 (큐텐/시트 모두 호환)
  //
  // 시도 가능한 형식들 (우선순위 순):
  //   1. https://drive.google.com/thumbnail?id={id}&sz=w1080  ← 외부 호환 최강
  //   2. https://drive.google.com/uc?id={id}&export=view      ← Google이 권장
  //   3. https://lh3.googleusercontent.com/d/{id}=w1080       ← 폐기 위험
  const hotlinkUrl = `https://drive.google.com/thumbnail?id=${fileId}&sz=w1080`;  // 메인 (큐텐 호환)
  const directUrl = `https://drive.google.com/uc?id=${fileId}&export=view`;       // 폴백 1
  const lh3Url = `https://lh3.googleusercontent.com/d/${fileId}=w1080`;            // 폴백 2 (옛 형식)
  const viewUrl = fileMeta.webViewLink || `https://drive.google.com/file/d/${fileId}/view`;

  console.log('[Q10-Drive] 업로드 완료:', fileId);
  console.log('  ▶ 메인 URL (외부 호환):', hotlinkUrl);
  console.log('  ▶ 폴백 1 (uc):', directUrl);
  console.log('  ▶ 폴백 2 (lh3):', lh3Url);

  return {
    fileId,
    fileName: fileMeta.name,
    mimeType: fileMeta.mimeType,
    size: fileMeta.size,
    hotlinkUrl,    // Qoo10 등록에 사용 (StandardImage) — drive.google.com/thumbnail 형식
    directUrl,     // 폴백 1 — drive.google.com/uc 형식
    lh3Url,        // 폴백 2 — lh3.googleusercontent.com 형식 (옛 형식)
    viewUrl
  };
}

// 메시지 핸들러 - CORS 없이 외부 API 호출
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  // 🩺 샵 진단 주간 리마인더 on/off (사이드패널 체크박스)
  if (msg.type === 'SD_REMINDER_CONFIG') {
    if (msg.enabled) _setupShopDiagReminderAlarm(); else _clearShopDiagReminderAlarm();
    sendResponse({ ok: true });
    return true;
  }

  // 🔔 건3: 신규 주문 폴링 설정 변경 → 알람 재구성
  if (msg.type === 'Q10_ORDER_POLL_CONFIG') {
    const cfg = msg.cfg || {};
    chrome.alarms.clear('q10_order_poll', () => {
      if (cfg.enabled) {
        const p = Math.max(5, Math.min(60, +cfg.intervalMin || 10));
        chrome.alarms.create('q10_order_poll', { periodInMinutes: p, delayInMinutes: 1 });
      }
    });
    sendResponse({ ok: true });
    return true;
  }

  // ═══════════════════════════════════════
  //  🎈 플로팅 미니 스캐너 위젯 → 사이드패널 열기
  //   content script의 위젯 클릭(사용자 제스처) → 여기서 동기 호출로 사이드패널 오픈.
  // ═══════════════════════════════════════
  if (msg.type === 'OPEN_SIDE_PANEL') {
    const windowId = sender.tab?.windowId;
    const tabId = sender.tab?.id;
    try {
      if (chrome.sidePanel?.open && windowId != null) {
        // ★ 제스처 컨텍스트 유지를 위해 await 없이 동기 호출
        chrome.sidePanel.open({ windowId })
          .then(() => sendResponse({ ok: true }))
          .catch(err => {
            // 폴백: 탭 단위 열기 시도
            if (tabId != null && chrome.sidePanel?.open) {
              chrome.sidePanel.open({ tabId }).then(() => sendResponse({ ok: true })).catch(e => sendResponse({ ok: false, error: e.message }));
            } else sendResponse({ ok: false, error: err.message });
          });
        return true;  // async 응답 가드
      }
      sendResponse({ ok: false, error: 'sidePanel API 사용 불가' });
    } catch (e) { sendResponse({ ok: false, error: e.message }); }
    return true;
  }

  // ═══════════════════════════════════════
  //  🟦 v4.7: 큐렌즈 시트 웹훅 프록시 (통합 시 누락 → message port closed 유발하던 핸들러 복원)
  //   item_manager.js가 LENS_WEBHOOK_PROXY로 GAS 웹훅을 호출 → 여기서 대신 fetch 후 JSON 반환.
  // ═══════════════════════════════════════
  if (msg.type === 'LENS_WEBHOOK_PROXY' || msg.type === 'LENS_TEST_SHEETS_WEBHOOK') {
    (async () => {
      try {
        const url = msg.url;
        const body = msg.body || { action: 'LENS_PING' };
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },  // text/plain → CORS preflight 회피
          body: JSON.stringify(body),
          redirect: 'follow',
        });
        if (!res.ok) { sendResponse({ _fetchError: `HTTP ${res.status} ${res.statusText}` }); return; }
        const text = await res.text();
        if (text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html')) {
          if (/Authorization|Sign in|accounts\.google\.com/.test(text)) {
            sendResponse({ _fetchError: 'Apps Script가 Google 로그인을 요구합니다.\n→ 배포 관리 → "다음 사용자로 실행: 나", "액세스: 모든 사용자"로 재배포하세요.' });
            return;
          }
          sendResponse({ _fetchError: 'Apps Script가 HTML을 반환(배포 설정 문제 의심) — .gs 재배포 필요' });
          return;
        }
        try {
          const json = JSON.parse(text);
          if (msg.type === 'LENS_TEST_SHEETS_WEBHOOK') {
            if (json.ok) sendResponse({ ok: true, msg: json.msg || 'pong', ts: json.ts });
            else sendResponse({ ok: false, error: json.error || 'Unknown' });
          } else {
            sendResponse(json);  // 일반 프록시 — JSON 그대로 전달
          }
        } catch (parseErr) { sendResponse({ _fetchError: `JSON 파싱 실패: ${text.slice(0, 200)}` }); }
      } catch (err) { sendResponse({ _fetchError: err.message }); }
    })();
    return true;  // ★ async 응답 가드 — 포트 조기 종료 방지
  }

  // ═══════════════════════════════════════
  //  🛒 v4.0.6: 쿠팡 리뷰 탭-컨텍스트 대리 호출 엔진 (복원)
  //   - 팝업/사이드패널 단독 fetch는 쿠팡 보안가드(403)에 막힘.
  //   - 백그라운드가 "실제 쿠팡 상품 탭"에 fetch+파싱을 주입해 그 탭의 세션쿠키·Referer·
  //     동일출처 권한을 그대로 빌려 대리 호출 → 403 우회. 파싱은 탭(DOMParser 보유)이 수행.
  //   - 요청: { action:'fetchCoupangReviews', productId, tabId? } (레거시 type:'COUPANG_REVIEWS'도 허용)
  //   - 응답: { ok, productId, reviews:[{text,rating,author,date,images}], dbg }
  // ═══════════════════════════════════════
  if (msg.action === 'fetchCoupangReviews' || msg.type === 'COUPANG_REVIEWS') {
    (async () => {
      try {
        const productId = String(msg.productId || '').replace(/\D/g, '');
        if (!productId) throw new Error('productId 없음');

        // ① 대상 쿠팡 탭 결정: 전달 tabId → 없으면 활성 쿠팡 탭 검색
        let tabId = msg.tabId;
        if (!tabId) {
          const tabs = await chrome.tabs.query({ url: ['*://*.coupang.com/*'] });
          const active = (tabs || []).find(t => t.active) || (tabs || [])[0];
          tabId = active?.id;
        }
        if (!tabId) throw new Error('쿠팡 상품 탭을 찾을 수 없음 (상품 페이지를 열어두세요)');

        // ② 쿠팡 탭 컨텍스트에 fetch+파싱 주입 — 탭의 세션쿠키/Referer/동일출처 권한을 빌림
        const [inj] = await chrome.scripting.executeScript({
          target: { tabId },
          args: [productId],
          func: async (pid) => {
            const _abs = (u) => { u = String(u || '').trim(); if (!u) return ''; if (u.startsWith('//')) return 'https:' + u; if (u.startsWith('/')) return 'https://www.coupang.com' + u; return u; };
            const _isProf = (u) => /profile-shim|profile_default|default_profile|\/profile\/|profileimg|talk\.pstatic\.net|default\.(?:png|jpe?g|gif)|noimage|no_image|\bblank\b|anonymous|avatar|user_default|member.?default/i.test(String(u || ''));
            const sorts = ['ORDER_SCORE', 'DATE_DESC'];
            const out = [], seen = new Set(), dbg = [];
            for (const sortBy of sorts) {
              if (out.length >= 5) break;
              const url = `https://www.coupang.com/vp/products/reviews?productId=${pid}&page=1&size=5&sortBy=${sortBy}&ratings=&q=&viRoleCode=2&ratingSummary=true`;
              try {
                const res = await fetch(url, { headers: { accept: 'text/html,application/json', 'x-requested-with': 'XMLHttpRequest' }, credentials: 'include' });
                const txt = await res.text();
                dbg.push({ sortBy, status: res.status, len: txt.length });
                let handled = false;
                // (a) JSON 응답
                if (/^\s*[\[{]/.test(txt)) {
                  try {
                    const j = JSON.parse(txt);
                    const arr = Array.isArray(j) ? j : (j.contents || j.reviews || j.reviewList || j.data || null);
                    if (Array.isArray(arr)) {
                      arr.forEach(rv => {
                        if (out.length >= 5) return;
                        const text = String(rv?.reviewContent || rv?.content || rv?.text || '').replace(/\s+/g, ' ').trim();
                        if (!text || seen.has(text.slice(0, 40))) return;
                        const imgs = (Array.isArray(rv?.attachments || rv?.images) ? (rv.attachments || rv.images) : [])
                          .map(a => _abs(typeof a === 'string' ? a : (a?.attachmentImagePath || a?.imagePath || a?.url || '')))
                          .filter(u => u && !_isProf(u));
                        seen.add(text.slice(0, 40));
                        out.push({ text, rating: Math.max(1, Math.min(5, Math.round(+(rv?.rating || rv?.score || 5)))), author: String(rv?.displayName || rv?.memberName || '고객').trim() || '고객', date: String(rv?.reviewDate || '').slice(0, 10), images: imgs });
                      });
                      handled = true;
                    }
                  } catch (e) { /* JSON 아님 */ }
                }
                // (b) HTML 프래그먼트 (쿠팡 기본 응답)
                if (!handled) {
                  const doc = new DOMParser().parseFromString(txt, 'text/html');
                  const arts = [...doc.querySelectorAll('article.sdp-review__article__list, .sdp-review__article__list, [class*="review__article__list"]')]
                    .filter(a => a.querySelector('[class*="review__content"]'));
                  arts.forEach(a => {
                    if (out.length >= 5) return;
                    const text = (a.querySelector('.sdp-review__article__list__review__content, [class*="review__content"]')?.textContent || '').replace(/\s+/g, ' ').trim();
                    if (!text || seen.has(text.slice(0, 40))) return;
                    let rating = 5;
                    const st = a.querySelector('[class*="star-orange"], [class*="__star"][style*="width"]');
                    const wm = (st?.getAttribute('style') || '').match(/width\s*:\s*([\d.]+)\s*%/i);
                    if (wm) rating = Math.max(1, Math.min(5, Math.round(parseFloat(wm[1]) / 20)));
                    const author = (a.querySelector('[class*="user__name"]')?.textContent || '고객').trim() || '고객';
                    const date = (a.querySelector('[class*="reg-date"]')?.textContent || '').trim().slice(0, 10);
                    const images = [...a.querySelectorAll('[class*="attachment__img"], [class*="attachment"] img, img[class*="review"]')]
                      .map(img => _abs(img.getAttribute('src') || img.getAttribute('data-origin-path') || img.getAttribute('data-src') || ''))
                      .filter(u => u && !_isProf(u));
                    seen.add(text.slice(0, 40));
                    out.push({ text, rating, author, date, images });
                  });
                }
              } catch (e) { dbg.push({ sortBy, error: e.message }); }
            }
            return { reviews: out.slice(0, 5), dbg };
          },
        });

        const result = inj?.result || { reviews: [], dbg: [] };
        console.log('[Q10-CoupangBG] 탭 대리 호출 →', result.reviews.length, '건 | dbg:', JSON.stringify(result.dbg));
        sendResponse({ ok: true, productId, reviews: result.reviews, dbg: result.dbg });
      } catch (e) {
        console.error('[Q10-CoupangBG] 실패:', e.message);
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;  // async
  }

  // ═══════════════════════════════════════
  //  🟡 v4.1.0: 카카오 리뷰 탭-컨텍스트 대리 호출 엔진
  //   - 쿠팡/네이버와 동일 아키텍처: 실제 카카오 탭에 fetch+파싱 주입 → 세션쿠키/동일출처 권한 차용.
  //   - 카카오 리뷰 API 후보를 시도하고, 실패 시 리뷰 탭/더보기 클릭 후 DOM 스크레이프로 폴백 → '리뷰 0개' 완치.
  //   - 요청: { action:'fetchKakaoReviews', productId, tabId }  응답: { ok, reviews:[…], dbg }
  // ═══════════════════════════════════════
  if (msg.action === 'fetchKakaoReviews') {
    (async () => {
      try {
        const productId = String(msg.productId || '').replace(/\D/g, '');
        if (!productId) throw new Error('productId 없음');
        let tabId = msg.tabId;
        if (!tabId) {
          const tabs = await chrome.tabs.query({ url: ['*://store.kakao.com/*', '*://gift.kakao.com/*'] });
          const active = (tabs || []).find(t => t.active) || (tabs || [])[0];
          tabId = active?.id;
        }
        if (!tabId) throw new Error('카카오 상품 탭을 찾을 수 없음');

        const [inj] = await chrome.scripting.executeScript({
          target: { tabId },
          args: [productId],
          func: async (pid) => {
            const _isProf = (u) => /profile|avatar|default|blank|noimage|icon|sprite/i.test(String(u || ''));
            const _abs = (u) => { u = String(u || '').trim(); if (!u) return ''; return u.startsWith('//') ? 'https:' + u : u; };
            // 유령 버튼/UI 텍스트 (신고하기·도움이 돼요 등) — 리뷰 본문이 아님
            const JUNK = /^(신고|신고하기|도움이?\s*돼?요?|도움안돼요|더보기|접기|답글|수정|삭제|좋아요|공유|번역|원문보기|사진\s*모아보기|\d+)$/;
            const out = [], seen = new Set(), dbg = [];
            const push = (text, rating, author, date, images) => {
              text = String(text || '').replace(/\s+/g, ' ').trim();
              // 본문에 묻은 UI 문구 잔재 제거
              text = text.replace(/신고하기|도움이?\s*돼?요?\s*\d*|도움안돼요\s*\d*|답글달기?|원문보기|번역보기?/g, '').replace(/\s+/g, ' ').trim();
              if (!text || text.length < 5 || JUNK.test(text) || seen.has(text.slice(0, 30)) || out.length >= 5) return;
              seen.add(text.slice(0, 30));
              out.push({ text: text.slice(0, 500), rating: Math.max(1, Math.min(5, Math.round(+rating || 5))), author: String(author || '구매자').trim() || '구매자', date: String(date || '').slice(0, 10), images: (images || []).filter(u => u && !_isProf(u)).slice(0, 5) });
            };
            // (a) 리뷰 탭/더보기 클릭으로 로드 유도 (404 유발 추측성 API fetch는 전면 철거됨)
            try {
              [...document.querySelectorAll('a,button,[role="tab"],[class*="tab"]')]
                .filter(b => /리뷰|후기|review/i.test(b.textContent || '')).slice(0, 4)
                .forEach(b => { try { b.click(); } catch (e) {} });
              await new Promise(r => setTimeout(r, 1200));
            } catch (e) {}

            // (b) 실전 리뷰 DOM 스크레이퍼 — 카카오 쇼핑/선물하기 규격
            //   리뷰 카드 후보: 리뷰 영역 내 li/item. 카드별로 [본문/별점/작성자/이미지]를 정밀 추출.
            const cards = [...document.querySelectorAll(
              '[class*="review"] li, [class*="Review"] li, [class*="review_list"] li, [class*="reviewList"] li, [class*="reviewItem"], li[class*="review"], [class*="review"] [class*="item"]'
            )];
            dbg.push({ cardCnt: cards.length });
            for (const el of cards) {
              if (out.length >= 5) break;
              // ── 리뷰 본문: 정확한 본문 태그만. clone 후 버튼/링크/UI 노드 도려내기 ──
              let textEl = el.querySelector('.txt_review, .desc_review, p.comment, [class*="review_text"], [class*="reviewText"], [class*="txt_review"], [class*="desc_review"], [class*="comment"], [class*="content"] p, [class*="desc"]');
              let text = '';
              if (textEl) {
                const c = textEl.cloneNode(true);
                c.querySelectorAll('button, a, [role="button"], [class*="btn"], [class*="report"], [class*="신고"], [class*="help"], [class*="like"], [class*="util"], [class*="more"]').forEach(n => n.remove());
                text = (c.textContent || '').replace(/\s+/g, ' ').trim();
              }
              if (!text) continue;   // 본문 없으면 스킵 (유령 버튼 카드 차단)

              // ── 별점: ① data-rating/data-score ② width:% ③ 점수 텍스트(4.5 등) ──
              let rating = 0;
              const starEl = el.querySelector('[data-rating], [data-score], [class*="star"], [class*="rating"], [class*="grade"], [class*="score"]');
              if (starEl) {
                const dr = starEl.getAttribute('data-rating') || starEl.getAttribute('data-score');
                if (dr && !isNaN(parseFloat(dr))) {
                  const v = parseFloat(dr);
                  rating = v > 5 ? Math.round(v / 20) : Math.round(v);   // 100점 척도면 /20
                }
                if (!rating) {
                  const inner = starEl.querySelector('[style*="width"]') || starEl;
                  const wm = (inner.getAttribute('style') || '').match(/width\s*:\s*([\d.]+)\s*%/i);
                  if (wm) rating = Math.round(parseFloat(wm[1]) / 20);
                }
                if (!rating) {
                  const tm = (starEl.textContent || '').match(/([0-5](?:\.\d)?)\s*(?:점|\/\s*5|star)?/i);
                  if (tm) rating = Math.round(parseFloat(tm[1]));
                }
              }
              if (!rating) rating = Math.min(el.querySelectorAll('[class*="star_on"], [class*="star-on"], [class*="filled"], [class*="on"]').length || 5, 5);
              rating = Math.max(1, Math.min(5, rating));

              const author = (el.querySelector('[class*="user"], [class*="nick"], [class*="name"], [class*="writer"], [class*="member"]')?.textContent || '구매자').replace(/\s+/g, ' ').trim();
              const date = (el.querySelector('[class*="date"], time, [class*="reg"]')?.textContent || '').trim();
              const images = [...el.querySelectorAll('img')]
                .map(i => _abs(i.getAttribute('data-src') || i.getAttribute('data-original') || i.src))
                .filter(u => u && u.startsWith('http'));
              push(text, rating, author, date, images);
            }
            dbg.push({ collected: out.length });
            return { reviews: out.slice(0, 5), dbg };
          },
        });
        const result = inj?.result || { reviews: [], dbg: [] };
        console.log('[Q10-KakaoBG] 탭 대리 호출 →', result.reviews.length, '건 | dbg:', JSON.stringify(result.dbg));
        sendResponse({ ok: true, productId, reviews: result.reviews, dbg: result.dbg });
      } catch (e) {
        console.error('[Q10-KakaoBG] 실패:', e.message);
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;  // async
  }

  // 🟦 v4.2.1: [📦 주문관리] 겉화면 table 스크레이프 방식은 철거됨.
  //   → 주문 데이터는 popup.js mirrorQsmOrders()가 QAPI ShippingBasic.GetShippingInfo_v2(QSM_API_CALL)로
  //     직접 가져옴 (큐렌즈 순정 fetchOrders 규격). 별도 DOM 미러링 핸들러 불필요.

  // ═══════════════════════════════════════
  //  🟦 v4.2.0: 큐렌즈 [🛠️ 상품수정] — 열린 QSM 상품수정 탭의 input을 원격 기입 + 저장 트리거
  //   QSM 본문 무삽입. 가격/재고 input을 라벨·name·id 패턴으로 탐지해 값 주입 후 change 이벤트 발화.
  // ═══════════════════════════════════════
  if (msg.action === 'QSM_REMOTE_UPDATE') {
    (async () => {
      try {
        const tabs = await chrome.tabs.query({ url: ['*://qsm.qoo10.jp/*'] });
        if (!tabs || !tabs.length) { sendResponse({ ok: false, error: 'QSM 탭이 열려있지 않습니다' }); return; }
        const tab = tabs.find(t => t.active) || tabs[0];
        const [inj] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          args: [{ goodsNo: msg.goodsNo, price: msg.price, qty: msg.qty }],
          func: ({ goodsNo, price, qty }) => {
            const applied = [], dbgArr = [];
            // 대상 문서: main + 접근 가능한 iframe
            const docs = [document];
            try { [...document.querySelectorAll('iframe,frame')].forEach(f => { try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) {} }); } catch (e) {}
            const setVal = (el, v) => {
              try {
                const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) setter.call(el, String(v)); else el.value = String(v);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
                return true;
              } catch (e) { return false; }
            };
            // 입력칸 탐지: name/id에 키워드 포함 + (label 텍스트) 매칭
            const findInput = (pats) => {
              for (const doc of docs) {
                const inputs = [...doc.querySelectorAll('input[type="text"],input[type="number"],input:not([type]),textarea')];
                for (const el of inputs) {
                  const meta = ((el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.placeholder || '')).toLowerCase();
                  if (pats.some(p => meta.includes(p))) return el;
                }
              }
              return null;
            };
            if (price != null && price !== '') {
              const el = findInput(['sellprice', 'sell_price', 'price', 'salesprice', '판매가', '가격', 'goodsprice']);
              if (el && setVal(el, price)) applied.push('판매가'); else dbgArr.push('price-input-not-found');
            }
            if (qty != null && qty !== '') {
              const el = findInput(['qty', 'stock', 'quantity', '재고', '수량', 'goodsqty', 'sellqty']);
              if (el && setVal(el, qty)) applied.push('재고'); else dbgArr.push('qty-input-not-found');
            }
            // 저장 버튼 트리거 (있으면 클릭)
            let triggered = false;
            for (const doc of docs) {
              const saveBtn = [...doc.querySelectorAll('button,a,input[type="button"],input[type="submit"]')]
                .find(b => /저장|수정|적용|반영|save|apply|modify|확인/i.test((b.textContent || b.value || '')));
              if (saveBtn && applied.length) { try { saveBtn.click(); triggered = true; break; } catch (e) {} }
            }
            return { applied, triggered, dbg: dbgArr.join(',') };
          },
        });
        const r = inj?.result || { applied: [], triggered: false };
        sendResponse({ ok: true, applied: r.applied, triggered: r.triggered, dbg: r.dbg });
      } catch (e) {
        console.error('[Q10-QSM-Update] 실패:', e.message);
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  // ═══════════════════════════════════════
  //  🔍 v2.5.53: Qoo10 재팬 소싱 검색
  //   - 큐텐 PC 검색 결과 HTML을 가져와 셀러 비교용으로 파싱
  //   - rate-limit: 분당 5회 (popup 측 throttle도 있음, 서버 측 안전망)
  //   - ⭐ v2.5.56: URL 폴백 체인 — 큐텐이 URL 구조를 바꿔도 자동으로 대체 URL 시도
  // ═══════════════════════════════════════
  if (msg.type === 'QOO10_SEARCH') {
    (async () => {
      try {
        const keyword = (msg.keyword || '').trim();
        if (!keyword) throw new Error('검색어가 비어있습니다');
        if (keyword.length > 100) throw new Error('검색어가 너무 깁니다 (100자 제한)');

        const enc = encodeURIComponent(keyword);
        // 큐텐재팬의 검색 URL — 사용자 확인: gmkt.inc/Search/Default.aspx 작동 중
        const urls = [
          `https://www.qoo10.jp/gmkt.inc/Search/Default.aspx?keyword=${enc}`,  // ✅ 확인된 동작 URL (1순위)
          `https://www.qoo10.jp/gmkt.inc/Search/Search.aspx?keyword=${enc}`,    // 대체 경로
          `https://www.qoo10.jp/g/search?kw=${enc}`,                            // 신 URL (가끔 404)
          `https://www.qoo10.jp/g/search?keyword=${enc}`,
          `https://search.qoo10.jp/search?keyword=${enc}`,
        ];

        const headers = {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Cache-Control': 'no-cache'
        };

        let lastError = null;
        let html = null;
        let usedUrl = null;
        let status = null;

        for (const url of urls) {
          try {
            console.log('[Q10-Sourcing] 시도:', url);
            const res = await fetch(url, { method: 'GET', headers, redirect: 'follow' });
            status = res.status;
            if (!res.ok) {
              console.log(`[Q10-Sourcing] HTTP ${res.status} — 다음 URL 시도`);
              lastError = `HTTP ${res.status}`;
              continue;
            }
            const text = await res.text();
            // ★ 임계값 낮춤: 500 → 300 (모바일 응답도 허용)
            if (text.length < 300) {
              console.log('[Q10-Sourcing] 응답이 너무 짧음 (', text.length, '바이트) — 다음 URL 시도');
              lastError = `응답 본문이 너무 짧음 (${text.length}바이트) — 차단 가능성`;
              continue;
            }
            if (/access\s*denied|^forbidden|アクセス制限|ご利用いただけません|セキュリティ/i.test(text.slice(0, 2000))) {
              console.log('[Q10-Sourcing] 차단 페이지로 의심 — 다음 URL 시도');
              lastError = '큐텐이 봇 접근 차단 — 잠시 후 다시 시도';
              continue;
            }
            html = text;
            usedUrl = url;
            console.log('[Q10-Sourcing] ✅ 성공:', url, '/', text.length, '바이트');
            break;
          } catch (e) {
            console.warn('[Q10-Sourcing] 요청 실패:', url, '-', e.message);
            lastError = e.message;
          }
        }

        if (!html) {
          throw new Error(`모든 URL 시도 실패 — ${lastError || '원인 불명'}.\n` +
            `해결책: ① 잠시 후(1~5분) 재시도 ② VPN 해제 ③ 다른 키워드 시도`);
        }

        // HTML은 너무 크므로 search-result 영역만 잘라서 전송
        let trimmed = html;
        // 큐텐 PC 결과 영역 셀렉터 후보들 (시기/페이지에 따라 다름)
        const trimPatterns = [
          /<ul[^>]*(?:id|class)="[^"]*(?:search_result|searchResult|search-result-list|g-search-result)[^"]*"[^>]*>([\s\S]*?)<\/ul>/i,
          /<div[^>]*(?:id|class)="[^"]*(?:search_result|searchResult|product_list|prdList|item-list)[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<\/div>|<\/section>|<\/main>)/i,
          /<section[^>]*(?:id|class)="[^"]*search[^"]*"[^>]*>([\s\S]*?)<\/section>/i,
        ];
        let trimMatched = false;
        for (const pat of trimPatterns) {
          const m = html.match(pat);
          if (m && m[0].length > 1000) {
            trimmed = m[0];
            console.log('[Q10-Sourcing] HTML 트림:', trimmed.length, '바이트 (원본', html.length, '바이트)');
            trimMatched = true;
            break;
          }
        }
        if (!trimMatched) {
          // 트림 실패 시 적당히 잘라서 (60KB)
          trimmed = html.slice(0, 60000);
          console.log('[Q10-Sourcing] 트림 실패 — 60KB로 자름');
        }

        sendResponse({ ok: true, html: trimmed, url: usedUrl, keyword, fullSize: html.length });
      } catch (err) {
        console.error('[Q10-Sourcing] 검색 실패:', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;  // async 응답
  }

  // ═══════════════════════════════════════
  //  📁 Google Drive 인증 + 업로드 핸들러
  // ═══════════════════════════════════════
  if (msg.type === 'GDRIVE_AUTH') {
    // OAuth 인증만 (토큰 캐시)
    _getGoogleAuthToken(msg.interactive !== false)
      .then(token => sendResponse({ ok: true, token }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'GDRIVE_REVOKE') {
    _revokeGoogleAuthToken().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'GDRIVE_UPLOAD_IMAGE') {
    // dataUrl + fileName → Drive 업로드 → URL 반환
    (async () => {
      try {
        const token = await _getGoogleAuthToken(true);

        // 폴더 구조 확보 (Q10 Auto / [type])
        const rootFolderName = msg.rootFolder || 'Q10 Auto';
        const subFolderName = msg.subFolder || 'images';
        const rootId = await _ensureDriveFolder(token, rootFolderName);
        const subId = await _ensureDriveFolder(token, subFolderName, rootId);

        // dataURL → Blob
        const blob = _dataUrlToBlob(msg.dataUrl);

        // 업로드
        const result = await _uploadToDrive(token, blob, msg.fileName, subId);
        sendResponse({ ok: true, ...result });
      } catch (err) {
        console.error('[Q10-Drive] 업로드 실패:', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // imgBB 폴백 — Drive가 안 될 때 백업용
  if (msg.type === 'IMGBB_UPLOAD') {
    (async () => {
      try {
        const apiKey = msg.apiKey;
        if (!apiKey) throw new Error('imgBB API 키가 설정되지 않았습니다');
        const blob = _dataUrlToBlob(msg.dataUrl);
        const fd = new FormData();
        fd.append('image', blob, msg.fileName || 'q10.png');
        if (msg.expiration) fd.append('expiration', String(msg.expiration));
        const res = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST', body: fd
        });
        const j = await res.json();
        if (!j.success) throw new Error(j.error?.message || 'imgBB 업로드 실패');
        sendResponse({ ok: true, hotlinkUrl: j.data.url, viewUrl: j.data.url_viewer, fileId: j.data.id });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // ═══════════════════════════════════════
  //  🎯 GET_ACTIVE_TAB — 사이드패널이 부착된 창의 활성 탭 정확히 가져오기
  //  사이드패널은 windowId가 자체로 있어서 sender 정보를 활용 못 하지만,
  //  background에서 'lastFocusedWindow'를 가져오면 사용자가 마지막에 본 일반 창의 활성 탭을 알 수 있음
  // ═══════════════════════════════════════
  if (msg.type === 'GET_ACTIVE_TAB') {
    (async () => {
      try {
        // 1순위: 마지막 포커스된 일반 브라우저 창의 활성 탭
        const win = await chrome.windows.getLastFocused({
          populate: true,
          windowTypes: ['normal']
        });
        let activeTab = win?.tabs?.find(t => t.active);
        // 2순위: 모든 일반 창에서 활성 탭
        if (!activeTab || !activeTab.url || activeTab.url.startsWith('chrome')) {
          const allWins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
          for (const w of allWins) {
            const t = w.tabs?.find(t => t.active && t.url && !t.url.startsWith('chrome'));
            if (t) { activeTab = t; break; }
          }
        }
        if (activeTab) {
          sendResponse({
            ok: true,
            tabId: activeTab.id,
            url: activeTab.url,
            title: activeTab.title,
            windowId: activeTab.windowId,
            active: activeTab.active,
            lastAccessed: activeTab.lastAccessed
          });
        } else {
          sendResponse({ ok: false, error: '활성 탭을 찾을 수 없음' });
        }
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;  // async
  }

  // ═══════════════════════════════════════
  //  📊 Google Sheets — Apps Script 호출 (CORS 우회)
  // ═══════════════════════════════════════
  // popup/settings에서 직접 fetch 시 CORS preflight로 차단됨.
  // background에서 호출하면 host_permissions로 우회 가능.
  // 또한 Content-Type을 'text/plain'으로 보내 simple request로 만들어
  // OPTIONS preflight 자체를 발생시키지 않음 (Apps Script doPost는 그래도 e.postData.contents에서 raw JSON 읽음)
  if (msg.type === 'SHEETS_APPEND') {
    (async () => {
      const { url, data } = msg;
      try {
        if (!url || typeof url !== 'string') {
          sendResponse({ ok: false, error: 'URL이 비어있습니다' });
          return;
        }
        if (!url.includes('script.google.com')) {
          sendResponse({ ok: false, error: '유효한 Google Apps Script URL이 아닙니다' });
          return;
        }

        const r = await fetch(url, {
          method: 'POST',
          // simple request 유도 — preflight 회피
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(data || {}),
          redirect: 'follow'  // Apps Script는 302 리디렉트로 응답
        });
        const text = await r.text();
        console.log('[Q10-Sheet-BG] HTTP', r.status, '응답:', text.slice(0, 300));

        let json = null;
        try { json = JSON.parse(text); } catch {}

        if (r.ok && json && json.ok === true) {
          sendResponse({ ok: true, status: r.status, json, text: text.slice(0, 300) });
        } else if (r.ok && json && json.ok === false) {
          sendResponse({ ok: false, status: r.status, error: json.error || 'Apps Script 오류', json, text: text.slice(0, 300) });
        } else if (r.ok) {
          // Apps Script가 JSON 외 형식으로 응답 — 보통 HTML 로그인 페이지
          // (=배포 시 액세스 권한이 '모든 사용자'가 아닌 경우)
          sendResponse({
            ok: false,
            status: r.status,
            error: 'Apps Script가 JSON 대신 HTML을 반환했습니다 — 배포 시 액세스 권한을 "모든 사용자"로 설정하세요',
            text: text.slice(0, 300)
          });
        } else {
          sendResponse({
            ok: false,
            status: r.status,
            error: `HTTP ${r.status}`,
            text: text.slice(0, 300)
          });
        }
      } catch (e) {
        console.error('[Q10-Sheet-BG] 호출 오류:', e.message);
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;  // async
  }

  // ⭐ v2.5.39: 스프레드시트 가격 행 업데이트 (메가와리/메가포 후 동기화)
  if (msg.type === 'SHEETS_UPDATE_PRICE') {
    (async () => {
      const { url, data } = msg;
      try {
        if (!url || !url.includes('script.google.com')) {
          sendResponse({ ok: false, error: '유효한 Apps Script URL이 아닙니다' });
          return;
        }
        // Apps Script는 'action' 필드로 SHEETS_APPEND와 구분
        const payload = { action: 'updatePrice', ...data };
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(payload),
          redirect: 'follow'
        });
        const text = await r.text();
        console.log('[Q10-Sheet-BG] UPDATE_PRICE 응답:', text.slice(0, 300));
        let json = null;
        try { json = JSON.parse(text); } catch {}
        if (r.ok && json?.ok) {
          sendResponse({ ok: true, json });
        } else {
          sendResponse({ ok: false, error: json?.error || `HTTP ${r.status}`, text: text.slice(0, 300) });
        }
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  // 사용자가 운영 중인 매장의 헤더/푸터 이미지를 자동 추출하기 위함.
  // qoo10.jp, qsm.qoo10.jp 페이지를 background에서 fetch (CORS 우회)
  if (msg.type === 'QSM_FETCH_PAGE') {
    (async () => {
      try {
        const url = msg.url;
        if (!url || typeof url !== 'string') {
          sendResponse({ ok: false, error: 'URL이 비어있습니다' });
          return;
        }
        // 보안: qoo10 도메인만 허용
        const allowed = ['qoo10.jp', 'qoo10.com', 'qoo10image.com', 'gmkt.', 'image-cdn.qoo10'];
        const u = new URL(url);
        const okHost = allowed.some(d => u.hostname.includes(d));
        if (!okHost) {
          sendResponse({ ok: false, error: 'qoo10 도메인만 허용됩니다 (' + u.hostname + ')' });
          return;
        }

        const r = await fetch(url, {
          method: 'GET',
          headers: {
            'Accept': 'text/html,application/xhtml+xml',
            'Accept-Language': 'ja-JP,ko-KR,ko;q=0.9',
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
          },
          credentials: 'include'  // 사용자가 QSM에 로그인되어 있으면 쿠키 자동 첨부
        });
        const text = await r.text();
        console.log('[Q10-QsmFetch]', r.status, url, '— ' + text.length + 'bytes');
        sendResponse({ ok: r.ok, status: r.status, html: text.slice(0, 500000), url });  // 최대 500KB
      } catch (e) {
        console.error('[Q10-QsmFetch] 오류:', e.message);
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;  // async
  }

  // ⭐ v2.5.17: HEAD 요청 (URL 접근 가능성 검증) — CORS 우회
  //   썸네일 URL이 외부에서 정말 접근 가능한지 확인하기 위한 도구
  if (msg.type === 'FETCH_HEAD') {
    (async () => {
      try {
        const url = msg.url;
        if (!url || !url.startsWith('http')) {
          sendResponse({ ok: false, error: '잘못된 URL' });
          return;
        }
        const r = await fetch(url, {
          method: 'HEAD',
          credentials: 'omit',
          redirect: 'follow',
          cache: 'no-cache'
        }).catch(async () => {
          // HEAD가 거부되는 서버도 있음 → GET으로 재시도 (응답 body는 받지 않음)
          return await fetch(url, {
            method: 'GET',
            credentials: 'omit',
            redirect: 'follow',
            cache: 'no-cache',
            headers: { 'Range': 'bytes=0-0' }  // 1바이트만 요청
          });
        });
        sendResponse({ ok: true, status: r.status, contentType: r.headers.get('content-type') });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  // 🖼️ 이미지 fetch (CORS 우회) — Remove.bg / 캔버스 합성용
  if (msg.type === 'FETCH_IMAGE_BLOB') {
    (async () => {
      try {
        const url = msg.url;
        if (!url || !url.startsWith('http')) {
          sendResponse({ ok: false, error: '잘못된 URL: ' + (url||'').slice(0,80) });
          return;
        }
        let r;
        try {
          r = await fetch(url, {
            method: 'GET',
            headers: { 'Accept': 'image/*' },
            credentials: 'omit',
            mode: 'cors',
            cache: 'no-cache'
          });
        } catch (fetchErr) {
          // host_permissions 누락 또는 네트워크 오류
          const host = (() => { try { return new URL(url).hostname; } catch { return '?'; } })();
          sendResponse({ ok: false, error: `네트워크 오류 (${host}): ${fetchErr.message}` });
          return;
        }
        if (!r.ok) {
          sendResponse({ ok: false, error: `HTTP ${r.status} ${r.statusText||''}` });
          return;
        }
        const blob = await r.blob();
        if (blob.size === 0) {
          sendResponse({ ok: false, error: '빈 이미지 (0 bytes)' });
          return;
        }
        // blob → dataURL 변환 (FileReader 가 SW에 없으므로 arrayBuffer + btoa 사용)
        const buf = await blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        // 작은 청크로 btoa (큰 이미지의 stack overflow 방지)
        let binary = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
        }
        const base64 = btoa(binary);
        const mimeType = blob.type || 'image/jpeg';
        sendResponse({ ok: true, dataUrl: `data:${mimeType};base64,${base64}`, size: bytes.length });
      } catch (e) {
        console.error('[Q10-BG] 이미지 fetch 오류:', e.message);
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;  // async
  }

  // 올리브영 리뷰 API (CORS 우회 - 백그라운드에서 호출)
  if (msg.type === 'FETCH_OY_REVIEWS') {
    fetch('https://m.oliveyoung.co.kr/review/api/v2/reviews/photo-reviews', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'https://www.oliveyoung.co.kr',
        'Referer': `https://www.oliveyoung.co.kr/store/goods/getGoodsDetail.do?goodsNo=${msg.goodsNo}`
      },
      body: JSON.stringify({ goodsNumber: msg.goodsNo, page: 0, size: 10 })
    })
    .then(r => r.json())
    .then(json => {
      console.log('[Q10-BG] 리뷰 API 응답 keys:', Object.keys(json));
      console.log('[Q10-BG] 리뷰 응답 샘플:', JSON.stringify(json).slice(0, 400));
      const list = Array.isArray(json) ? json
        : json.content || json.data || json.reviews || json.list
        || json.result?.content || json.result?.list || json.result || [];
      console.log('[Q10-BG] 리뷰 목록 개수:', list?.length);
      if (!list?.length) { sendResponse({ ok: false, reviews: [] }); return; }
      const reviews = list.slice(0, 3).map(r => ({
        rating: Math.min(parseInt(r.score || r.rating || r.starScore || 5), 5),
        text: r.reviewContents || r.content || r.text || r.body || '',
        author: r.memberNickName || r.nickName || r.writerName || '구매자',
        date: (r.wrtDt || r.createdAt || '').slice(0, 10),
        images: (r.reviewImageList || r.images || r.photoList || [])
          .map(img => typeof img === 'string' ? img : (img.imageUrl || img.url || img.src || ''))
          .filter(s => s?.startsWith('http')).slice(0, 5)
      })).filter(r => r.text?.length > 3);
      sendResponse({ ok: true, reviews });
    })
    .catch(e => {
      console.error('[Q10-BG] 리뷰 API 오류:', e.message);
      sendResponse({ ok: false, error: e.message, reviews: [] });
    });
    return true; // async
  }

  // ═══════════════════════════════════════
  // 🛒 Qoo10 QSM API (CORS 우회) — Q-API REST 방식
  // ═══════════════════════════════════════
  // 1) 인증서(SAK) 발급 — 여러 엔드포인트 시도
  // ═══════════════════════════════════════
  // Qoo10 API는 두 가지 방식이 있음:
  // (A) 신형 REST: /ebayjapan.qapi/CertificationAPI.CreateCertificationKey  (POST form-urlencoded)
  // (B) 구형 SOAP: /Certification.api  (SOAP 1.1, namespace http://giosis.net/)
  // (C) GET 방식: /Certification.api/CreateCertificationKey?key=&user_id=&pwd=
  if (msg.type === 'QSM_CREATE_CERT') {
    const { apiKey, userId, password } = msg;

    const tryEndpoints = [
      // ── Endpoint A: REST POST (신형) ──
      {
        kind: 'A',
        label: 'REST POST',
        url: 'https://api.qoo10.jp/GMKT.INC.Front.QAPIService/ebayjapan.qapi/CertificationAPI.CreateCertificationKey',
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'GiosisCertificationKey': apiKey,
          'QAPIVersion': '1.0'
        },
        body: new URLSearchParams({
          returnType: 'application/json',
          user_id: userId,
          pwd: password
        }).toString()
      },
      // ── Endpoint B: GET 방식 (구형 — 실제로 잘 동작) ──
      {
        kind: 'B',
        label: 'GET (SG-style)',
        url: `https://api.qoo10.jp/GMKT.INC.Front.QAPIService/Certification.api/CreateCertificationKey?key=${encodeURIComponent(apiKey)}&user_id=${encodeURIComponent(userId)}&pwd=${encodeURIComponent(password)}`,
        method: 'GET'
      },
      // ── Endpoint C: SOAP POST (giosis namespace) ──
      {
        kind: 'C',
        label: 'SOAP POST',
        url: 'https://api.qoo10.jp/GMKT.INC.Front.QAPIService/Certification.api',
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          'SOAPAction': 'http://giosis.net/CreateCertificationKey'
        },
        body: `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
<soap:Header><GiosisCertificationHeader xmlns="http://giosis.net/"><Key>${apiKey}</Key></GiosisCertificationHeader></soap:Header>
<soap:Body><CreateCertificationKey xmlns="http://giosis.net/"><user_id>${userId}</user_id><pwd>${password}</pwd></CreateCertificationKey></soap:Body>
</soap:Envelope>`
      }
    ];

    (async () => {
      const attempts = [];
      for (const ep of tryEndpoints) {
        try {
          const opt = { method: ep.method, headers: ep.headers || {} };
          if (ep.body) opt.body = ep.body;
          const r = await fetch(ep.url, opt);
          const text = await r.text();
          console.log(`[Q10-QSM] ${ep.label} → ${r.status}`, text.slice(0, 300));

          // 응답 파싱
          let resultObject = null, resultCode = null, resultMsg = null;
          try {
            const j = JSON.parse(text);
            resultObject = j.ResultObject || j.resultObject;
            resultCode = j.ResultCode ?? j.resultCode;
            resultMsg = j.ResultMsg || j.resultMsg;
          } catch {
            const m = text.match(/<ResultObject>([^<]+)<\/ResultObject>/);
            const cm = text.match(/<ResultCode>([^<]+)<\/ResultCode>/);
            const mm = text.match(/<ResultMsg>([^<]+)<\/ResultMsg>/);
            if (m) resultObject = m[1];
            if (cm) resultCode = cm[1];
            if (mm) resultMsg = mm[1];
          }

          attempts.push({ label: ep.label, status: r.status, code: resultCode, msg: resultMsg, sample: text.slice(0, 150) });

          if (resultObject && String(resultObject).length > 5) {
            sendResponse({
              ok: true,
              certKey: String(resultObject),
              endpoint: ep.label,
              attempts
            });
            return;
          }
        } catch (e) {
          console.error(`[Q10-QSM] ${ep.label} 오류:`, e.message);
          attempts.push({ label: ep.label, error: e.message });
        }
      }

      // 모든 엔드포인트 실패
      sendResponse({
        ok: false,
        error: '모든 엔드포인트에서 인증서 발급 실패',
        attempts
      });
    })();

    return true;  // async
  }

  // ──────────────── 이전 핸들러 (사용 안함) ────────────────
  if (msg.type === '__QSM_CREATE_CERT_OLD__') {
    const { apiKey, userId, password } = msg;
    const url = 'https://api.qoo10.jp/GMKT.INC.Front.QAPIService/ebayjapan.qapi/CertificationAPI.CreateCertificationKey';
    const body = new URLSearchParams({
      returnType: 'application/json',
      user_id: userId,
      pwd: password
    });

    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'GiosisCertificationKey': apiKey,
        'QAPIVersion': '1.0'
      },
      body: body.toString()
    })
    .then(r => r.text().then(text => ({ ok: r.ok, status: r.status, text })))
    .then(({ ok, status, text }) => {
      console.log('[Q10-QSM] 응답:', text.slice(0, 400));
      // JSON 또는 XML 파싱 시도
      let resultObject = null, resultCode = null, resultMsg = null;
      try {
        const j = JSON.parse(text);
        resultObject = j.ResultObject || j.resultObject;
        resultCode = j.ResultCode ?? j.resultCode;
        resultMsg = j.ResultMsg || j.resultMsg;
      } catch {
        // XML 폴백
        const m = text.match(/<ResultObject>([^<]+)<\/ResultObject>/);
        const cm = text.match(/<ResultCode>([^<]+)<\/ResultCode>/);
        const mm = text.match(/<ResultMsg>([^<]+)<\/ResultMsg>/);
        if (m) resultObject = m[1];
        if (cm) resultCode = cm[1];
        if (mm) resultMsg = mm[1];
      }
      if (resultObject && String(resultObject).length > 5) {
        sendResponse({ ok: true, certKey: String(resultObject) });
      } else {
        sendResponse({
          ok: false,
          error: resultMsg || `HTTP ${status} - 응답에 인증서 없음`,
          code: resultCode,
          rawSample: text.slice(0, 200)
        });
      }
    })
    .catch(e => {
      console.error('[Q10-QSM] 인증서 발급 오류:', e.message);
      sendResponse({ ok: false, error: e.message });
    });
    return true;  // async
  }

  // 2) 일반 API 호출 (REST: /ebayjapan.qapi/{Group}.{Method})
  if (msg.type === 'QSM_API_CALL') {
    const { method, certKey, params, version } = msg;
    const url = `https://api.qoo10.jp/GMKT.INC.Front.QAPIService/ebayjapan.qapi/${method}`;
    // ★ 빈 SellerCode는 제거 — 수정모드에서 빈 값을 보내면 큐텐이 'ItemCode+SellerCode' 매칭을
    //   시도하다 -10001이 날 수 있어, 빈 SellerCode는 빼서 ItemCode 단독으로 식별되게 함.
    const _params = { ...(params || {}) };
    if (_params.SellerCode === '' || _params.SellerCode == null) delete _params.SellerCode;

    // 🚫 ①층: 나가기 직전 최종 검증. 위반이면 **전송 자체를 하지 않는다.**
    //    등록은 되돌리기 어려운 외부 동작이라, 일부만 걸러 올리면 뭐가 올라갔는지 알 수 없다.
    try {
      if (typeof QNV === 'undefined') throw new Error('동영상 차단 모듈(QNV) 미로드 — 안전을 위해 전송을 중단합니다');
      QNV.assertNoVideo(_params, `QSM ${method}`);
    } catch (e) {
      console.error('[Q10-QSM] 🚫 동영상 차단 —', method, e.detail || e.message);
      sendResponse({ ok: false, blocked: true, code: 'VIDEO_BLOCKED', error: e.message });
      return true;
    }
    const body = new URLSearchParams({
      returnType: 'application/json',
      ..._params
    });
    const bodyStr = body.toString();

    // 🔍 v2.5.2 진단 로그: 요청 크기·핵심 필드 확인
    //   Qoo10 form-encoded 요청은 URL-encoded 후 1MB 제한 (HTML이 클 때 검증)
    const _keyFields = {
      ItemCode:      params?.ItemCode || params?.GoodsCode,
      SellerCode:    params?.SellerCode,
      StandardImage: params?.StandardImage ? `${params.StandardImage.slice(0, 60)}...` : '(없음)',
      MainImage:     params?.MainImage ? `${params.MainImage.slice(0, 60)}...` : undefined,
      ItemDescriptionLen: params?.ItemDescription?.length,
      GoodsContentsLen:   params?.GoodsContents?.length,
      ContentsLen:        params?.Contents?.length,
    };
    console.group(`[Q10-QSM] 📡 ${method} (v${version || '1.0'})`);
    console.log('🔑 핵심 필드:', _keyFields);
    console.log('📦 인코딩된 body 크기:', (bodyStr.length / 1024).toFixed(1), 'KB');
    if (bodyStr.length > 1024 * 1024) {
      console.warn('⚠️ body가 1MB를 초과 — Qoo10이 거부할 수 있음');
    }
    console.groupEnd();

    // ★ v5.13.106: 30초 타임아웃 — 예전엔 타임아웃이 없어서 QSM API 응답이 네트워크 단에서
    //   멈추면(스톨) 이 fetch가 영원히 안 끝나고, 그걸 await하는 화면(전체 동기화의 이름·가격
    //   보완 456건 루프 등)이 통째로 멈춰 보였다(사장님 실측: "456/456에서 멈춤").
    const _qsmAbort = new AbortController();
    const _qsmTimer = setTimeout(() => _qsmAbort.abort(), 30000);
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'GiosisCertificationKey': certKey,
        'QAPIVersion': String(version || '1.0')  // 메소드별로 1.0/1.1/1.2 선택
      },
      body: bodyStr,
      signal: _qsmAbort.signal
    })
    .then(r => { clearTimeout(_qsmTimer); return r.text(); })
    .then(text => {
      let result;
      try { result = JSON.parse(text); } catch { result = { _raw: text.slice(0, 1000) }; }
      const code = result.ResultCode ?? result.resultCode;
      const ok = code === 0 || code === '0' || code === 'OK';
      console.log(`[Q10-QSM] 📥 ${method} 응답 — ResultCode:`, code, '| msg:', result.ResultMsg || result.resultMsg || '(없음)');
      // ⭐ v2.5.21: ResultCode가 undefined일 때 응답 raw text 전체 출력 (진단용)
      //   사용자 보고: ItemsBasic.EditGoodsOption이 ResultCode: undefined로 실패 중
      //   → 응답이 비정상 JSON이거나 XML 또는 빈 응답일 가능성
      if (code === undefined || code === null) {
        console.group(`[Q10-QSM] ⚠️ ${method} 응답 비정상 (ResultCode 누락) - 진단 정보`);
        console.warn('📄 raw text (앞 2000자):', text.slice(0, 2000));
        console.warn('📦 파싱된 객체 전체:', result);
        console.warn('📊 응답 길이:', text.length, '바이트');
        console.warn('🔍 응답 키 목록:', Object.keys(result));
        console.groupEnd();
      }
      sendResponse({
        ok,
        code,
        msg: result.ResultMsg || result.resultMsg,
        result: result.ResultObject || result.resultObject,
        full: result
      });
    })
    .catch(e => {
      clearTimeout(_qsmTimer);
      const isTimeout = e.name === 'AbortError';
      console.error(`[Q10-QSM] ${method} 오류:`, isTimeout ? '타임아웃(30초)' : e.message);
      sendResponse({ ok: false, error: isTimeout ? 'QSM API 응답 타임아웃(30초) — 네트워크/QSM 서버 지연' : e.message });
    });
    return true;
  }

  // ═══════════════════════════════════════
  //  💱 환율 조회 (Frankfurter API — ECB 데이터 기반, 무료, API Key 불필요)
  // ═══════════════════════════════════════
  // KRW/JPY = 일본 1엔 → 한국 원
  if (msg.type === 'FETCH_EXCHANGE_RATE') {
    (async () => {
      // 1차 시도: Frankfurter (안정적)
      try {
        const r = await fetch('https://api.frankfurter.app/latest?from=JPY&to=KRW');
        if (r.ok) {
          const j = await r.json();
          const krwPerJpy = j.rates?.KRW;
          if (krwPerJpy && krwPerJpy > 5 && krwPerJpy < 20) {
            console.log('[Q10-Rate] Frankfurter:', krwPerJpy);
            sendResponse({ ok: true, krwPerJpy, date: j.date, source: 'Frankfurter (ECB)' });
            return;
          }
        }
      } catch (e) {
        console.warn('[Q10-Rate] Frankfurter 실패:', e.message);
      }

      // 2차 폴백: open.er-api.com
      try {
        const r = await fetch('https://open.er-api.com/v6/latest/JPY');
        if (r.ok) {
          const j = await r.json();
          const krwPerJpy = j.rates?.KRW;
          if (krwPerJpy && krwPerJpy > 5 && krwPerJpy < 20) {
            console.log('[Q10-Rate] ER-API:', krwPerJpy);
            sendResponse({ ok: true, krwPerJpy, date: j.time_last_update_utc?.slice(0, 10), source: 'ER-API' });
            return;
          }
        }
      } catch (e) {
        console.warn('[Q10-Rate] ER-API 실패:', e.message);
      }

      sendResponse({ ok: false, error: '환율 API 모두 실패 — 수동 입력 필요' });
    })();
    return true;
  }

  // ══════════════════════════════════════════════════════════════
  //  🇯🇵 일본인 셀러 키워드 수집 (상위 셀러 상품 페이지 크롤링)
  //
  //  흐름:
  //   1. 검색어로 qoo10.jp 검색 → HTML에서 상위 상품 URL 추출
  //   2. 각 상품 페이지 fetch → 제목·태그·설명에서 키워드 파싱
  //   3. 전체 결과 병합해서 sendResponse
  //
  //  제한: 상위 maxPages개 (기본 5), 429/차단 시 자동 스킵
  // ══════════════════════════════════════════════════════════════

  // ══════════════════════════════════════════════════════════════
  //  🔍 QOO10_SEARCH_TITLES — 검색결과 페이지 → 상품명 전체 수집
  //    → 토큰 분리 → 빈도 집계 → 정렬 반환
  //  URL 형식 지원:
  //    /gmkt.inc/Search/Default.aspx?keyword=...  (구 URL)
  //    /g/search?kw=...                           (신 URL)
  //    /g/search?keyword=...
  //    search.qoo10.jp/search?keyword=...
  // ══════════════════════════════════════════════════════════════
  if (msg.type === 'QOO10_SEARCH_TITLES') {
    (async () => {
      try {
        const rawUrl  = (msg.url  || '').trim();
        const maxPages = Math.min(msg.maxPages || 3, 5);
        if (!rawUrl) { sendResponse({ ok: false, error: 'URL 없음' }); return; }

        const JA_HEADERS = {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ja-JP,ja;q=0.9',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        };

        // ── 페이지 URL 생성 (페이지 파라미터 추가) ──
        function buildPageUrl(baseUrl, page) {
          try {
            const u = new URL(baseUrl);
            // 큐텐재팬 페이지네이션 파라미터
            if (u.pathname.includes('Default.aspx') || u.hostname.includes('gmkt') || u.search.includes('keyword')) {
              u.searchParams.set('page', page);
              u.searchParams.set('PageNo', page);
            } else {
              u.searchParams.set('page', page);
            }
            return u.toString();
          } catch { return baseUrl; }
        }

        // ── 여러 페이지 HTML 수집 ──
        let allHtml = '';
        let pagesFetched = 0;
        for (let p = 1; p <= maxPages; p++) {
          const pageUrl = p === 1 ? rawUrl : buildPageUrl(rawUrl, p);
          try {
            const r = await fetch(pageUrl, { headers: JA_HEADERS });
            if (!r.ok) break;
            const html = await r.text();
            if (html.length < 1000) break;
            allHtml += html;
            pagesFetched++;
            // 다음 페이지가 없으면 중단 (총 상품 수 체크)
            if (html.includes('class="no_result"') || html.includes('検索結果0件')) break;
            if (p < maxPages) await new Promise(r => setTimeout(r, 500));
          } catch(e) { break; }
        }

        if (!allHtml) {
          sendResponse({ ok: false, error: '페이지를 가져올 수 없습니다 — URL을 확인하세요' });
          return;
        }

        // ── 상품명 추출 ──
        const titles = _extractSearchTitles(allHtml);
        console.log(`[SearchTitles] ${pagesFetched}페이지, ${titles.length}개 상품명 추출`);

        if (!titles.length) {
          sendResponse({ ok: false, error: '상품명을 추출하지 못했습니다 — 큐텐재팬 검색결과 페이지인지 확인하세요' });
          return;
        }

        // ── 토큰 분리 + 빈도 집계 ──
        const freqMap = {};
        for (const title of titles) {
          const tokens = _tokenizeJaTitle(title);
          const seen = new Set();
          for (const tok of tokens) {
            if (seen.has(tok)) continue; // 같은 상품명에서 중복 제외
            seen.add(tok);
            freqMap[tok] = (freqMap[tok] || 0) + 1;
          }
        }

        // 빈도 내림차순 정렬
        const ranked = Object.entries(freqMap)
          .filter(([, f]) => f >= 1)
          .sort((a, b) => b[1] - a[1])
          .map(([kw, freq]) => ({ kw, freq }));

        sendResponse({ ok: true, ranked, titles, searchUrl: rawUrl, pagesFetched });

      } catch(err) {
        console.error('[SearchTitles]', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // ══════════════════════════════════════════════════════════════
  //  📈 QOO10_SHOP_SNAPSHOT — 경쟁샵 추적 (v5.13.47)
  //    샵 URL(https://www.qoo10.jp/shop/{샵아이디}) → 랭킹순 상품목록 fetch
  //    → 상품코드/제목/브랜드/가격/리뷰수/썸네일/순위 추출.
  //    ⚠️ 큐텐은 정확한 누적판매수를 공개하지 않음(실제 샵 페이지 fetch로 확인 —
  //    판매수 배지는 없고 리뷰수 "(N)"만 노출) → 순위·리뷰수를 트렌드 대체지표로 사용.
  //    fetch()로 백그라운드에서 직접 가져오므로 탭이 열리지 않는다(수동 버튼 클릭 트리거).
  // ══════════════════════════════════════════════════════════════
  if (msg.type === 'QOO10_SHOP_SNAPSHOT') {
    (async () => {
      try {
        const shopUrl = (msg.url || '').trim();
        if (!shopUrl) { sendResponse({ ok: false, error: 'URL 없음' }); return; }

        const JA_HEADERS = {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ja-JP,ja;q=0.9',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        };

        const r = await fetch(shopUrl, { headers: JA_HEADERS });
        if (!r.ok) { sendResponse({ ok: false, error: `페이지 요청 실패 (HTTP ${r.status})` }); return; }
        const html = await r.text();
        if (html.length < 1000) { sendResponse({ ok: false, error: '페이지 내용이 비어있습니다 — URL을 확인하세요' }); return; }

        // 샵 이름 (<h1> 또는 og:site_name)
        let shopName = '';
        const shopNameM = html.match(/<h1[^>]*>\s*(?:<a[^>]*>)?\s*([^<\n]{1,60})/i)
                        || html.match(/property="og:site_name"[^>]*content="([^"]{1,60})"/i);
        if (shopNameM) shopName = shopNameM[1].trim();

        const items = _extractShopItems(html);
        if (!items.length) {
          sendResponse({ ok: false, error: '상품 목록을 추출하지 못했습니다 — 큐텐재팬 샵 페이지 URL인지 확인하세요(예: qoo10.jp/shop/샵아이디)' });
          return;
        }

        sendResponse({ ok: true, items, shopName });
      } catch (err) {
        console.error('[ShopSnapshot]', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // ── 경쟁샵 페이지 HTML → 상품 목록(랭킹순) 추출 ──
  //   ⚠️ 실제 셀렉터/클래스명은 콘솔 확인 전이라 다중 폴백 정규식으로 최대한 방어했지만,
  //   실제 경쟁샵 URL로 테스트 후 추출이 비거나 부정확하면 콘솔 로그(console.warn) 참고해
  //   패턴을 조정할 것 — 다른 사이트 스캐너들도 전부 이 방식으로 다듬어졌음.
  function _extractShopItems(html) {
    const _clean = s => s
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#\d+;/g, '')
      .replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

    const items = [];
    const seenCodes = new Set();

    // /item/{제목-슬러그}/{상품코드} 링크를 앵커로 각 상품 블록 경계를 나눈다.
    // ⚠️ 2026-07-30 확정: 실제 샵 페이지는 상품 하나당 /item/ 링크가 2개(썸네일 + 제목)
    //   연속으로 나온다(실측 400개=200상품×2). dedup 없이 그대로 anchors[i+1]을 블록 끝으로
    //   쓰면 "같은 상품의 두번째 링크"에서 블록이 끊겨 썸네일~제목 사이 좁은 구간만 잡히고,
    //   가격(div.prc)·리뷰수 등 뒤쪽 정보가 통째로 블록 밖으로 빠져 가격이 전부 0으로 나왔다.
    //   → 연속으로 같은 코드가 나오면 첫 등장만 남겨서, 블록 끝이 "다음 상품"의 시작점이 되게 함.
    const itemLinkPat = /href="https?:\/\/(?:www\.)?qoo10\.jp\/item\/[^"?]*?\/(\d{6,12})(?:[?"])/gi;
    const rawAnchors = [];
    let am;
    while ((am = itemLinkPat.exec(html)) !== null) {
      rawAnchors.push({ code: am[1], idx: am.index });
    }
    const anchors = [];
    for (const a of rawAnchors) {
      if (anchors.length && anchors[anchors.length - 1].code === a.code) continue;
      anchors.push(a);
    }
    if (!anchors.length) {
      console.warn('[ShopSnapshot] /item/ 링크를 하나도 못 찾음 — 셀렉터 점검 필요');
      return items;
    }

    for (let i = 0; i < anchors.length; i++) {
      const { code } = anchors[i];
      if (seenCodes.has(code)) continue;

      const start = anchors[i].idx;
      const end   = i + 1 < anchors.length ? anchors[i + 1].idx : Math.min(html.length, start + 3000);
      const block = html.slice(Math.max(0, start - 200), end);

      // 제목: 이미지 alt 우선, 없으면 링크 텍스트
      let title = '';
      const altM = block.match(/alt="([^"]{5,150})"/);
      if (altM) title = _clean(altM[1]);
      if (!title) {
        const linkTextM = block.match(/>([^<>\n]{5,150})<\/a>/);
        if (linkTextM) title = _clean(linkTextM[1]);
      }
      if (!title || title.length < 3) continue;

      // 브랜드: Brand.aspx?brandno= 링크 텍스트
      let brand = '';
      const brandM = block.match(/Brand\.aspx\?brandno=\d+[^>]*>([^<]{1,40})</i);
      if (brandM) brand = _clean(brandM[1]);

      // 가격: 정가/할인가 순서로 円 단위 숫자 최대 2개 (1개뿐이면 할인 없음)
      const prices = [...block.matchAll(/([\d,]{3,10})\s*円/g)]
        .map(p => parseInt(p[1].replace(/,/g, ''), 10)).filter(p => p > 0);
      const priceOrig = prices.length >= 2 ? prices[0] : (prices[0] || 0);
      const priceNow  = prices.length >= 2 ? prices[1] : (prices[0] || 0);

      // 리뷰수: "レビュー" 근처 괄호 숫자, 없으면 단독 괄호 숫자로 폴백
      let reviewCount = 0;
      const revM = block.match(/レビュー[^0-9]{0,10}\(?(\d{1,6})\)?/) || block.match(/\((\d{1,4})\)/);
      if (revM) reviewCount = parseInt(revM[1], 10) || 0;

      // 썸네일 (로딩 플레이스홀더 이미지 제외)
      let thumb = '';
      const imgM = block.match(/src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i);
      if (imgM && !/loading_2017|qoo10_loading/.test(imgM[1])) thumb = imgM[1];

      seenCodes.add(code);
      items.push({ code, title, brand, priceOrig, priceNow, reviewCount, thumb, rank: items.length + 1 });
    }

    return items;
  }

  // ══════════════════════════════════════════════════════════════
  //  🔥 QOO10_BESTSELLER_SNAPSHOT — 실시간 인기상품 (v5.13.49)
  //    큐텐 공식 베스트셀러 랭킹(qoo10.jp/gmkt.inc/BestSellers/?g={카테고리ID})을
  //    fetch로 가져와 순위/제목/가격/이미지 추출. 최대 200위까지 공개.
  //    ⚠️ 페이지 안내문구 확인: "販売数や売上高、サービスポイントなどを参考にした順位"
  //    — 큐텐이 직접 계산한 공식 순위(경쟁샵 추적의 리뷰수 프록시보다 신뢰도 높음).
  //    다만 정확한 판매수 자체는 여전히 비공개, 순위만 공개.
  //    fetch()로 백그라운드에서 직접 가져오므로 탭이 열리지 않는다(수동 버튼 클릭 트리거).
  // ══════════════════════════════════════════════════════════════
  if (msg.type === 'QOO10_BESTSELLER_SNAPSHOT') {
    (async () => {
      try {
        const catId = String(msg.catId ?? '0');
        const url = `https://www.qoo10.jp/gmkt.inc/BestSellers/?g=${encodeURIComponent(catId)}`;

        const JA_HEADERS = {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ja-JP,ja;q=0.9',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        };

        const r = await fetch(url, { headers: JA_HEADERS });
        if (!r.ok) { sendResponse({ ok: false, error: `페이지 요청 실패 (HTTP ${r.status})` }); return; }
        const html = await r.text();
        if (html.length < 1000) { sendResponse({ ok: false, error: '페이지 내용이 비어있습니다' }); return; }

        const items = _extractBestsellerItems(html);
        if (!items.length) {
          sendResponse({ ok: false, error: '랭킹 목록을 추출하지 못했습니다 — 큐텐 페이지 구조가 바뀌었을 수 있음' });
          return;
        }
        sendResponse({ ok: true, items });
      } catch (err) {
        console.error('[TrendRank]', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // ── 베스트셀러 랭킹 페이지 HTML → 순위 목록 추출 ──
  //   구조: <li> <span class="rank">N</span> <a href=".../item/.../{코드}" title="제목">
  //         <span class="thmb"><img src="..."></span> <span class="prc"><dfn>price</dfn>NNN円</span>
  //         </a> </li>
  //   ⚠️ 실제 페이지 라이브 확인 완료(2026-07-30, Claude in Chrome으로 총합/g=0 200개 확인).
  //   실제 카테고리로 테스트 후 항목이 비거나 부정확하면 console.warn 로그 참고해 패턴 조정.
  function _extractBestsellerItems(html) {
    const _clean = s => s
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#\d+;/g, '')
      .replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

    const items = [];
    const seenCodes = new Set();

    // ⚠️ 2026-07-30 확정: 베스트셀러 랭킹도 상품 하나당 /item/ 링크가 2개(썸네일+제목)
    //   연속으로 나온다(실측 g=2에서 400개=200상품×2). _extractShopItems와 동일한 원인으로
    //   dedup 없이 anchors[i+1]을 블록 끝으로 쓰면 가격이 좁은 구간에 잘려 0으로 나옴 — 동일 수정.
    const itemLinkPat = /href="https?:\/\/(?:www\.)?qoo10\.jp\/item\/[^"?]*?\/(\d{6,12})(?:[?"])/gi;
    const rawAnchors = [];
    let am;
    while ((am = itemLinkPat.exec(html)) !== null) {
      rawAnchors.push({ code: am[1], idx: am.index });
    }
    const anchors = [];
    for (const a of rawAnchors) {
      if (anchors.length && anchors[anchors.length - 1].code === a.code) continue;
      anchors.push(a);
    }
    if (!anchors.length) {
      console.warn('[TrendRank] /item/ 링크를 하나도 못 찾음 — 셀렉터 점검 필요');
      return items;
    }

    for (let i = 0; i < anchors.length; i++) {
      const { code, idx } = anchors[i];
      if (seenCodes.has(code)) continue;

      // 순위 배지: 앵커 직전 구간(최대 300자 앞)에서 class="rank">N< 탐색
      const backWindow = html.slice(Math.max(0, idx - 300), idx);
      const rankM = backWindow.match(/class="rank"[^>]*>\s*(\d{1,3})\s*</i);
      const rank = rankM ? parseInt(rankM[1], 10) : (items.length + 1);

      const end = i + 1 < anchors.length ? anchors[i + 1].idx : Math.min(html.length, idx + 2000);
      const block = html.slice(idx, end);

      const titleM = block.match(/title="([^"]{5,150})"/) || block.match(/alt="([^"]{5,150})"/);
      const title = titleM ? _clean(titleM[1]) : '';
      if (!title || title.length < 3) continue;

      const prices = [...block.matchAll(/([\d,]{3,10})\s*円/g)]
        .map(p => parseInt(p[1].replace(/,/g, ''), 10)).filter(p => p > 0);
      const priceOrig = prices.length >= 2 ? prices[0] : (prices[0] || 0);
      const priceNow  = prices.length >= 2 ? prices[1] : (prices[0] || 0);

      let thumb = '';
      const imgM = block.match(/src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i);
      if (imgM && !/loading_2017|qoo10_loading/.test(imgM[1])) thumb = imgM[1];

      let href = '';
      const hrefM = block.match(/href="(https?:\/\/(?:www\.)?qoo10\.jp\/item\/[^"]+)"/i);
      if (hrefM) href = hrefM[1];

      seenCodes.add(code);
      items.push({ code, rank, title, priceOrig, priceNow, thumb, href });
    }

    items.sort((a, b) => a.rank - b.rank);
    return items;
  }

  // ══════════════════════════════════════════════════════════════
  //  🔍 QOO10_HOTKEYWORD_SNAPSHOT — 인기검색어 / 핫트렌드 (v5.13.50)
  //    큐텐재팬 메인 홈페이지(www.qoo10.jp) 하단의 "人気検索ワード"(인기검색어)
  //    / "ホットトレンド"(핫트렌드) 2단 위젯을 fetch로 가져와 파싱.
  //    ⚠️ 로그인/QSM 불필요 — 완전 공개 페이지(라이브 확인 완료, 2026-07-30).
  //      (한때 QSM 전용 기능으로 착각했었음 — 사장님이 공개 홈페이지 스크린샷으로 정정)
  //    ⚠️ 별도 AJAX 없이 서버 렌더링 원본 HTML에 그대로 포함됨(fetch 원문에서 직접 확인).
  //    구조: <div class="group_kywd">
  //            <div class="grp_pplrnk"> <ol class="lst_rankbox"><li><a>
  //              <i class="num">N</i><span class="txt">키워드</span></a> ...
  //            <div class="grp_hotrnk"> (동일 구조 + <span class="grd up/down"><em>UP/DOWN</em>NNN</span>)
  //    ⚠️ "grd down"(하락) 배지는 실측 페이지에 없어서 아직 실물 확인은 못했음 — 정규식은 up/down 둘 다 대응.
  //    ⚠️ UP 뒤 숫자(예: UP442)의 정확한 의미(검색량 지수? 증가율?)는 큐텐이 공개하지 않아 미확인 —
  //       화면에는 큐텐이 준 값 그대로("UP442") 표시만 하고 임의로 해석하지 않는다.
  // ══════════════════════════════════════════════════════════════
  if (msg.type === 'QOO10_HOTKEYWORD_SNAPSHOT') {
    (async () => {
      try {
        const url = 'https://www.qoo10.jp/';
        const JA_HEADERS = {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ja-JP,ja;q=0.9',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        };
        const r = await fetch(url, { headers: JA_HEADERS });
        if (!r.ok) { sendResponse({ ok: false, error: `페이지 요청 실패 (HTTP ${r.status})` }); return; }
        const html = await r.text();
        if (html.length < 1000) { sendResponse({ ok: false, error: '페이지 내용이 비어있습니다' }); return; }

        const result = _extractHotKeywords(html);
        if (!result.pplrnk.length && !result.hotrnk.length) {
          sendResponse({ ok: false, error: '인기검색어/핫트렌드를 추출하지 못했습니다 — 큐텐 페이지 구조가 바뀌었을 수 있음' });
          return;
        }
        sendResponse({ ok: true, pplrnk: result.pplrnk, hotrnk: result.hotrnk });
      } catch (err) {
        console.error('[HotKeyword]', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // ── 인기검색어(그룹1) / 핫트렌드(그룹2) 2단 위젯 HTML → 파싱 ──
  function _extractHotKeywords(html) {
    const _clean = s => s
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#\d+;/g, '')
      .replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

    function parseBlock(block, withTrend) {
      const out = [];
      const itemPat = /<i class="num">\s*(\d{1,3})\s*<\/i>\s*<span class="txt">\s*([^<]*)<\/span>/g;
      let m;
      while ((m = itemPat.exec(block)) !== null && out.length < 10) {
        const rank = parseInt(m[1], 10);
        const keyword = _clean(m[2]);
        if (!keyword) continue;
        const entry = { rank, keyword };
        if (withTrend) {
          const after = block.slice(itemPat.lastIndex, itemPat.lastIndex + 200);
          const trendM = after.match(/class="grd (up|down)">\s*<em>\s*(UP|DOWN)\s*<\/em>\s*(\d+)/i);
          entry.dir = trendM ? trendM[1].toLowerCase() : '';
          entry.score = trendM ? parseInt(trendM[3], 10) : 0;
        }
        out.push(entry);
      }
      return out;
    }

    const pplIdx = html.indexOf('grp_pplrnk');
    const hotIdx = html.indexOf('grp_hotrnk');
    if (pplIdx === -1 && hotIdx === -1) {
      console.warn('[HotKeyword] grp_pplrnk/grp_hotrnk 컨테이너를 찾지 못함 — 셀렉터 점검 필요');
      return { pplrnk: [], hotrnk: [] };
    }

    const pplBlock = (pplIdx !== -1) ? html.slice(pplIdx, hotIdx !== -1 ? hotIdx : pplIdx + 8000) : '';
    const hotBlock = (hotIdx !== -1) ? html.slice(hotIdx, hotIdx + 20000) : '';

    return {
      pplrnk: parseBlock(pplBlock, false),
      hotrnk: parseBlock(hotBlock, true),
    };
  }

  // ── 상품명 추출 (검색결과 페이지 HTML) ──
  function _extractSearchTitles(html) {
    const found = new Set();

    const _clean = s => s
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#\d+;/g, '').replace(/<[^>]+>/g, '').trim();

    // ── ① 구 Qoo10 검색결과 (gmkt.inc/Search/Default.aspx) ──────────────────
    // <tr id="g_XXXXXXX" goodscode="XXXXXXX" ...> 행 단위로 상품명 추출
    // 행 안의 <a href="...?goodscode=..."> 또는 <a href="/item/..."> 에 상품명 있음
    const trBlockPat = /<tr[^>]+(?:id="g_\d+"|goodscode="\d+")[^>]*>([\s\S]{30,4000}?)<\/tr>/gi;
    let trM;
    while ((trM = trBlockPat.exec(html)) !== null) {
      const block = trM[1];
      // 행 안에서 상품명 링크 추출 (goodscode 포함 href 또는 /item/ href)
      const linkPat = /href="[^"]*(?:goodscode=\d+|\/item\/[^"]{5,})[^"]*"[^>]*>\s*([^<\n]{8,200})\s*<\/a>/gi;
      let lm;
      while ((lm = linkPat.exec(block)) !== null) {
        const t = _clean(lm[1]);
        // 일본어 문자 포함 + 충분한 길이인 경우만 (Shop명·가격 제외)
        if (t.length >= 8 && /[ぁ-んァ-ヶー一-龯]/.test(t)) {
          found.add(t);
          break; // 행당 첫 번째 일본어 텍스트 링크 = 상품명
        }
      }
    }

    // ── ② 신 Qoo10 검색결과 (/g/search?kw=) ────────────────────────────────
    // class="item_name" 등의 상품명 컨테이너
    const nameClassPat = /class="[^"]*(?:goods_name|item_name|prd_name|product_name|item_title|detail_title)[^"]*"[^>]*>\s*(?:<[^>]+>)*([^<\n]{8,200})/gi;
    let nc;
    while ((nc = nameClassPat.exec(html)) !== null) {
      const t = _clean(nc[1]);
      if (t.length >= 8 && /[ぁ-んァ-ヶー一-龯]/.test(t)) found.add(t);
    }

    // ── ③ 숨겨진 input[name="gd_nm"] (상품 상세 페이지) ────────────────────
    const gdNmPat = /name="gd_nm"[^>]*value="([^"]{5,200})"/gi;
    let gm;
    while ((gm = gdNmPat.exec(html)) !== null) {
      const t = _clean(gm[1]);
      if (t.length >= 5) found.add(t);
    }

    // ── ④ 폴백: qoo10.jp/item/ href의 텍스트 (이미지 링크 제외) ─────────────
    if (found.size < 3) {
      const fallbackPat = /href="https?:\/\/(?:www\.)?qoo10\.jp\/(?:g\/\d|item\/)[^"]*"[^>]*>\s*([ぁ-んァ-ヶー一-龯][^<\n]{7,200})\s*<\/a>/gi;
      let fm;
      while ((fm = fallbackPat.exec(html)) !== null) {
        const t = _clean(fm[1]);
        if (t.length >= 8) found.add(t);
      }
    }

    return [...found];
  }

  // ── 일본어 상품명 토큰화 ──
  function _tokenizeJaTitle(title) {
    // 제거 패턴
    let t = title
      .replace(/【[^】]{0,30}】/g, ' ')     // 【最安値挑戦中】 등
      .replace(/\[[^\]]{0,30}\]/g, ' ')      // [公式] 등
      .replace(/（[^）]{0,30}）/g, ' ')      // （韓国コスメ）등
      .replace(/\([^)]{0,30}\)/g, ' ')
      .replace(/[0-9]+(?:\.[0-9]+)?(?:ml|mL|g|mg|kg|L|枚|個|点|本|袋|包|錠|粒|セット|組|色|種|周年|周年記念)\b/gi, ' ')
      .replace(/\d{3,}/g, ' ')               // 긴 숫자
      .replace(/[☆★◇◆●○□■▶▷▽▼♡♥✨🌟💕]+/g, ' ') // 이모지/특수문자
    ;

    // 분리자로 쪼개기
    const raw = t.split(/[\s\u3000・\/｜|,，、。！!？?\-\+×x＋＜＞「」『』【】〔〕《》〈〉]+/)
      .map(s => s.trim())
      .filter(s => {
        if (s.length < 2) return false;
        if (/^[a-zA-Z]{1,2}$/.test(s)) return false;   // 1~2글자 영어 제거
        if (/^\d+$/.test(s)) return false;               // 숫자만
        if (/^[ぁ-ん]{1}$/.test(s)) return false;        // 히라가나 1글자
        // 너무 일반적인 단어 제거
        const stopWords = new Set(['の','を','に','が','は','で','と','や','も','から','まで','より','へ','て','です','ます','する','した','ある','いる','これ','それ','あの','この','その','PR','KR','JP','新品','送料','無料','特価','在庫','今','割','円','以上','以下','限定','最安','人気']);
        if (stopWords.has(s)) return false;
        return true;
      });

    return [...new Set(raw)]; // 중복 제거
  }

  if (msg.type === 'QOO10_COMPETITOR_KEYWORDS') {
    (async () => {
      try {
        const keyword  = (msg.keyword  || '').trim();
        const maxPages = Math.min(msg.maxPages || 5, 10);
        if (!keyword) { sendResponse({ ok: false, error: '검색어 없음' }); return; }

        const JA_HEADERS = {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ja-JP,ja;q=0.9,en;q=0.8',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Cache-Control': 'no-cache',
        };

        // ── Step 1: 검색 결과 HTML 가져오기 ──────────────────────
        const searchUrls = [
          `https://www.qoo10.jp/g/search?kw=${encodeURIComponent(keyword)}`,
          `https://www.qoo10.jp/g/search?keyword=${encodeURIComponent(keyword)}`,
          `https://search.qoo10.jp/search?keyword=${encodeURIComponent(keyword)}`,
        ];

        let searchHtml = '';
        for (const u of searchUrls) {
          try {
            const r = await fetch(u, { headers: JA_HEADERS });
            if (!r.ok) continue;
            const t = await r.text();
            if (t.length > 2000) { searchHtml = t; break; }
          } catch(e) { continue; }
        }

        if (!searchHtml) {
          sendResponse({ ok: false, error: '검색 결과를 가져올 수 없습니다 (큐텐재팬 접속 실패)' });
          return;
        }

        // ── Step 2: 검색 결과에서 상품 URL 추출 ──────────────────
        // 큐텐재팬 상품 URL 패턴: /g/XXXXXXXXXX or /si/XXXXXXXXXX
        const productUrlSet = new Set();
        const urlPatterns = [
          /href="(https?:\/\/(?:www\.)?qoo10\.jp\/g\/(\d{9,12})[^"]*)"/gi,
          /href="(https?:\/\/(?:www\.)?qoo10\.jp\/si\/(\d{9,12})[^"]*)"/gi,
          /href="(\/g\/(\d{9,12})[^"]*)"/gi,
          /href="(\/si\/(\d{9,12})[^"]*)"/gi,
        ];

        for (const pat of urlPatterns) {
          let m;
          while ((m = pat.exec(searchHtml)) !== null) {
            let url = m[1];
            if (!url.startsWith('http')) url = 'https://www.qoo10.jp' + url;
            // 검색 URL 자체나 장바구니 등 제외
            if (url.includes('search') || url.includes('cart') || url.includes('login')) continue;
            // 정규화: /g/ 형식으로 통일
            url = url.split('?')[0]; // 쿼리 제거
            productUrlSet.add(url);
            if (productUrlSet.size >= maxPages * 2) break;
          }
          if (productUrlSet.size >= maxPages) break;
        }

        const productUrls = [...productUrlSet].slice(0, maxPages);
        console.log(`[CompKW] 검색 결과에서 ${productUrls.length}개 상품 URL 추출`);

        if (productUrls.length === 0) {
          sendResponse({ ok: false, error: `"${keyword}" 검색 결과에서 상품 URL을 찾지 못했습니다` });
          return;
        }

        // ── Step 3: 각 상품 페이지 크롤링 ────────────────────────
        const sellers = [];
        let done = 0;

        for (const productUrl of productUrls) {
          // 진행상황 메시지 (popup에 알림)
          try {
            chrome.runtime.sendMessage({
              type: 'QOO10_COMP_KW_PROGRESS',
              done, total: productUrls.length,
              msg: `(${done+1}/${productUrls.length}) ${productUrl.slice(-12)} 수집 중...`,
            }).catch(()=>{});
          } catch(_) {}

          try {
            await new Promise(r => setTimeout(r, 600 + Math.random() * 400)); // 딜레이 0.6~1초

            const r = await fetch(productUrl, { headers: JA_HEADERS });
            if (!r.ok) { done++; continue; }
            const html = await r.text();
            if (html.length < 500) { done++; continue; }

            // 상품명 추출
            const titleM = html.match(/<h1[^>]*>([^<]{3,120})<\/h1>/i) ||
                           html.match(/itemprop="name"[^>]*>([^<]{3,120})</) ||
                           html.match(/<title>([^<]+?)\s*[|\-]\s*Qoo10/i);
            const title = titleM ? titleM[1].replace(/\s+/g,' ').trim() : '알 수 없음';

            // 셀러명 추출
            const sellerM = html.match(/(?:shop|seller|store)[^>]*>([^<]{2,40})</i) ||
                            html.match(/class="[^"]*seller[^"]*"[^>]*>([^<]{2,40})</i);
            const seller = sellerM ? sellerM[1].trim() : '';

            // ★ 셀러 위치 판별 (KR=한국 직구 셀러, JP=일본 현지 셀러)
            // 한국 셀러 신호: 발송국 KR, 배송일 언급, 한국 도메인 링크
            const isKrSeller = /発送国.*韓国|韓国.*発送|KR.*seller|국내.*발송|한국.*직구|発送：韓国/i.test(html) ||
                               /shipping.*korea|from.*korea|韓国から/i.test(html.slice(0, 5000));
            const seller_loc = isKrSeller ? 'KR' : 'JP';

            // 키워드 수집 (상품 페이지에서)
            const kws = _parseKeywordsFromHtml(html);

            sellers.push({ url: productUrl, title, seller, seller_loc, keywords: kws });
            done++;
          } catch(e) {
            console.warn('[CompKW] 페이지 실패:', productUrl, e.message);
            done++;
          }
        }

        // ── Step 4: 전체 키워드 빈도 집계 ────────────────────────
        const kwFreq = {};
        sellers.forEach(s => {
          s.keywords.forEach(kw => {
            kwFreq[kw] = (kwFreq[kw] || 0) + 1;
          });
        });

        // 빈도 내림차순 정렬, 2개 이상 등장한 것 우선
        const ranked = Object.entries(kwFreq)
          .sort((a, b) => b[1] - a[1])
          .map(([kw, freq]) => ({ kw, freq }));

        // ★ AI 분석용 상품 데이터 배열 (title + seller_loc)
        const productData = sellers.map(s => ({
          title:      s.title,
          seller_loc: s.seller_loc || 'JP',
        }));

        sendResponse({
          ok: true,
          sellers,          // 개별 셀러 상품 정보
          ranked,           // 빈도 순 키워드 (기존 호환)
          productData,      // ★ AI 분석용 (title + seller_loc)
          total: ranked.length,
          searchKeyword: keyword,
        });

      } catch(err) {
        console.error('[CompKW]', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // ── QSM Lens 키워드 스프레드시트 저장 ──────────────────────────
  if (msg.type === 'LENS_KEYWORD_SAVE') {
    (async () => {
      try {
        const { url, rows, productName } = msg;
        if (!url || !rows?.length) {
          sendResponse({ ok: false, error: '파라미터 없음' });
          return;
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'LENS_KEYWORD_SAVE',
            rows,
            productName,
          }),
        });
        if (!res.ok) { sendResponse({ ok: false, error: `HTTP ${res.status}` }); return; }
        const json = await res.json();
        sendResponse(json);
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  // ── LENS_KEYWORD_GET : 시트에서 전체 키워드 조회 ─────────────────
  if (msg.type === 'LENS_KEYWORD_GET') {
    (async () => {
      try {
        const { url } = msg;
        if (!url) { sendResponse({ ok: false, error: 'URL 없음' }); return; }
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'LENS_KEYWORD_GET' }),
          redirect: 'follow',
        });
        const json = await res.json();
        sendResponse(json);
      } catch(e) { sendResponse({ ok: false, error: e.message }); }
    })();
    return true;
  }

  // ── LENS_KEYWORD_SET : 전체 키워드 풀을 시트에 업로드 ────────────
  if (msg.type === 'LENS_KEYWORD_SET') {
    (async () => {
      try {
        const { url, keywords } = msg;
        if (!url) { sendResponse({ ok: false, error: 'URL 없음' }); return; }
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'LENS_KEYWORD_SET', keywords: keywords || [] }),
          redirect: 'follow',
        });
        const json = await res.json();
        sendResponse(json);
      } catch(e) { sendResponse({ ok: false, error: e.message }); }
    })();
    return true;
  }


  // ── QSM Lens webhook ping 테스트 ───────────────────────────────
  if (msg.type === 'LENS_PING_WEBHOOK') {
    (async () => {
      try {
        const res = await fetch(msg.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'LENS_PING' }),
        });
        if (!res.ok) { sendResponse({ ok: false, error: `HTTP ${res.status}` }); return; }
        const json = await res.json();
        sendResponse({ ok: json.ok !== false, ...json });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  // ── Q10 Auto 스캔 상품 webhook 전송 ───────────────────────────
  if (msg.type === 'LENS_PRODUCT_PUSH') {
    (async () => {
      try {
        const { url, data } = msg;
        if (!url || !data) { sendResponse({ ok: false, error: '파라미터 없음' }); return; }
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'LENS_PRODUCT_PUSH', product: data }),
        });
        if (!res.ok) { sendResponse({ ok: false, error: `HTTP ${res.status}` }); return; }
        const json = await res.json();
        sendResponse(json);
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

});




// ── 상품 페이지 HTML에서 키워드 파싱 (service_worker 컨텍스트) ────
function _parseKeywordsFromHtml(html) {
  const words = new Set();

  // 1) meta keywords
  const metaM = html.match(/<meta[^>]+name=["']keywords["'][^>]+content=["']([^"']+)["']/i) ||
                html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']keywords["']/i);
  if (metaM) metaM[1].split(/[,、，]/).map(w => w.trim()).filter(w => w.length >= 2).forEach(w => words.add(w));

  // 2) 제목 (h1~h3)
  const titleMatches = html.match(/<h[1-3][^>]*>([^<]{2,80})<\/h[1-3]>/gi) || [];
  titleMatches.forEach(m => {
    const t = m.replace(/<[^>]+>/g, '').trim();
    // 일본어 단어 분리
    const jaW = t.match(/[ぁ-んァ-ヶー一-龯]{2,12}/g) || [];
    jaW.forEach(w => words.add(w));
    // 영/숫자 혼합 단어 (예: PDRN, EGF, 50ml)
    const enW = t.match(/[A-Za-z][A-Za-z0-9]{1,15}/g) || [];
    enW.forEach(w => words.add(w));
  });

  // 3) 상품 태그/뱃지 영역
  const tagArea = html.match(/class="[^"]*(?:tag|badge|keyword|label)[^"]*"[^>]*>([^<]{2,30})</gi) || [];
  tagArea.forEach(m => {
    const t = m.replace(/<[^>]+>/g, '').trim();
    if (t.length >= 2) words.add(t);
  });

  // 4) 상품 설명 핵심 명사 (앞 5000자만)
  const descArea = html.slice(0, 5000).match(/[ぁ-んァ-ヶー一-龯]{2,10}/g) || [];
  descArea.forEach(w => words.add(w));

  // 5) alt 텍스트
  const altMatches = html.match(/alt=["']([^"']{2,25})["']/gi) || [];
  altMatches.forEach(m => {
    const t = m.replace(/alt=["']/i, '').replace(/["']$/, '').trim();
    if (t.length >= 2 && !/\.jpg|\.png|\.gif/i.test(t)) words.add(t);
  });

  return [...words]
    .filter(w =>
      w.length >= 2 &&
      !/^\d+$/.test(w) &&           // 숫자만 제외
      !/^[!！。、.※★☆♪♥]+$/.test(w) // 특수문자만 제외
    )
    .slice(0, 100);
}
