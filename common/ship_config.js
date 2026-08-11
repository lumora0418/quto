/* ══════════════════════════════════════════════════════════════════════
   common/ship_config.js — 배대지 설정 정본 (QC)

   ★ SSOT = 시트 **🚚 배송비요율!B1** (항공 유류할증 ₩/kg) + **!F1** (원가환율)
     확장은 이 값을 **읽어서 캐시만** 한다. 확장이 따로 들고 있지 않는다.

   왜 이렇게 하나:
     예전엔 유류할증 단가가 두 군데 있었다.
       · 확장: chrome.storage.fuelSurchargeLatest (설정 화면에서 손으로 입력)
       · 시트: ShipRates!B1 (사용자가 매월 1일 손으로 갱신)
     둘 다 손으로 고쳐야 했고, 한쪽만 고치면 큐토가 보여주는 마진과 시트가 기록하는
     마진이 조용히 갈라졌다. 어느 쪽이 맞는지 알 방법도 없었다.
     → 시트를 정본으로 못 박고, 확장은 조회만 한다.

   왜 매번 조회하지 않고 캐시하나:
     유류할증은 상품마다 계산된다. 계산할 때마다 GAS를 왕복하면 대량 경로(시트 동기화,
     일괄 등록)에서 요청이 N번 터진다 — 배대지 재계산에서 잡았던 N+1 함정(1,300회 → 3회)과
     똑같은 구조다. 그래서 **앱 시작 시 1회 조회 → chrome.storage 캐시**로 간다.

   ⚠️ 캐시가 없으면 **계산을 보류하고 경고한다. 조용히 0이나 기본값을 쓰지 않는다.**
     0을 쓰면 유류할증이 통째로 빠져 마진이 과대 표시되고(→ 가격을 너무 낮게 책정),
     하드코딩 기본값을 두면 이중출처가 부활한다. 둘 다 안 된다.
     (`무게 × 6700` 날조 폴백이 정확히 이 자리에서 나왔다)

   갱신: 매월 1일 사용자가 시트 B1을 고친 뒤, 확장에서 `🔄 유류할증 갱신`을 누른다.
        자동 만료가 아니라 **명시적 갱신** — 언제 무엇이 바뀌었는지 추적할 수 있다.
   ══════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var QC = root.QC = root.QC || {};

  QC.STORAGE_KEY = 'shipConfigCache';

  // { ok:true, fscAirKrwPerKg, costRate, fetchedAt } | null
  var _cache = null;

  QC.get   = function () { return _cache; };
  QC.ready = function () { return !!(_cache && _cache.ok); };

  /** 연결된 시트 표기 — "[루모라]상품관리시트 (440행 · …UYcV9A)" */
  QC.sheetLabel = function () {
    if (!QC.ready() || !_cache.sheetName) return '(시트 미확인)';
    var tail = _cache.sheetId ? _cache.sheetId.slice(-8) : '?';
    return _cache.sheetName + ' (' + _cache.itemRows + '행 · …' + tail + ')';
  };

  /** 캐시 없음 사유 — 사용자에게 그대로 보여줄 문구 */
  QC.missingText = function () {
    return '유류할증 단가를 불러오지 못했습니다. 시트의 ShipRates!B1을 확인하고 '
         + '[🔄 유류할증 갱신]을 눌러 주세요. (임의의 기본값으로 계산하지 않습니다)';
  };

  /** chrome.storage에 저장된 캐시 복원. 앱 시작 시 1회. */
  QC.loadFromStorage = function () {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.storage) return resolve(null);
      chrome.storage.local.get([QC.STORAGE_KEY], function (d) {
        if (chrome.runtime.lastError) {
          console.warn('[QC] 캐시 복원 실패:', chrome.runtime.lastError.message);
          return resolve(null);
        }
        var c = d && d[QC.STORAGE_KEY];
        _cache = (c && c.ok) ? c : null;
        resolve(_cache);
      });
    });
  };

  /**
   * 시트에서 설정을 다시 읽어 캐시한다.
   * @param postFn  (action) => Promise<res>  — 페이지마다 웹훅 전송 방식이 달라 주입받는다.
   * @returns {ok, error?} 갱신 결과
   */
  QC.refresh = async function (postFn) {
    if (typeof postFn !== 'function') return { ok: false, error: 'postFn 없음' };
    var res;
    try {
      res = await postFn('LENS_GET_SHIPCONFIG');
    } catch (e) {
      return { ok: false, error: '시트 조회 실패: ' + (e && e.message ? e.message : e) };
    }
    if (!res || !res.ok) {
      return { ok: false, error: (res && res.error) || '시트가 설정을 돌려주지 않았습니다' };
    }

    _cache = {
      ok: true,
      fscAirKrwPerKg: +res.fscAirKrwPerKg || 0,   // 명시적 0은 정상값 (유류할증 없는 달)
      costRate:       +res.costRate || 0,         // ShipRates!F1 — 배대지 ¥→₩
      exchangeRate:   +res.exchangeRate || 0,     // Config!B2   — 매출 ¥→₩ (★ 시트가 정본)
      feeRatePct:     +res.feeRatePct || 0,       // Config!B3
      shipFeeRatePct: +res.shipFeeRatePct || 0,   // Config!B11 — 배송비 수수료율(상품과 다름)
      // ★ v1.9.2: 포장비·국내배송비·포장대행비·수출신고비 — 예전엔 확장 chrome.storage(calcSettings)에만
      //   있어서 GAS 시트 수식(하드코딩 상수/Config!B8)과 이중출처였다. 이제 넷 다 시트 Config 셀이 정본.
      packCostKrw:       +res.packCostKrw || 0,        // Config!B8  — 포장비
      domesticShipKrw:   +res.domesticShipKrw || 0,    // Config!B12 — 국내배송비
      packAgentCostKrw:  +res.packAgentCostKrw || 0,   // Config!B13 — 포장대행비
      exportDeclCostKrw: +res.exportDeclCostKrw || 0,  // Config!B14 — 수출신고비 (명시적 0이 정상값)
      // ★ **GAS가 실제로 붙어 있는 시트의 정체.** 값이 아니라 신원(identity)이다.
      //   GAS의 SHEET_ID가 테스트시트를 가리킨 채 배포돼, 사장님이 프로덕션을 고치고 있다고
      //   믿으며 몇 시간 동안 테스트시트만 고친 사고가 있었다. 시트는 겉보기가 똑같아서
      //   (둘 다 440행) 결과 CSV를 봐도 "왜 안 바뀌지"만 반복됐다.
      //   → 어느 시트에 쓰고 있는지 **매 갱신마다 화면에 찍는다.**
      sheetName:      res.sheetName || '',
      sheetId:        res.sheetId   || '',
      itemRows:       +res.itemRows || 0,
      fetchedAt:      res.fetchedAt || new Date().toISOString(),
    };

    if (typeof chrome !== 'undefined' && chrome.storage) {
      var o = {}; o[QC.STORAGE_KEY] = _cache;
      chrome.storage.local.set(o, function () {
        if (chrome.runtime.lastError) console.warn('[QC] 캐시 저장 실패:', chrome.runtime.lastError.message);
      });
    }
    console.log('[QC] 배대지 설정 갱신:', _cache);
    return { ok: true, config: _cache };
  };

  /**
   * 유류할증료(₩) — 정본 계산.
   *   · 선편(KSE 선편 / KSE LIGHT 선편) = 0. 항공유를 안 쓰고, 청구서 35건에 항목 자체가 없었다.
   *   · 항공 = ROUND(**KG상한** × 단가). 실무게가 아니다 — 배대지 청구가 구간 단위로 매겨진다.
   *     GAS(_loadShipRateTable)도 같은 식이다. 실무게를 쓰면 0.8kg 상품에서 값이 갈라진다.
   *
   * @param carrierName  배송사 (정규화 전 표기 허용)
   * @param weightKg     실무게 — 요율표 구간(KG상한)을 찾는 데만 쓴다
   * @returns {ok, amount, reason?, kgLimit?, unitKrw?}
   *          ok:false 면 **계산 보류** — 호출처가 경고를 띄우고 0을 쓰지 말 것.
   */
  QC.fuelSurchargeKrw = function (carrierName, weightKg) {
    var QS = root.QS;
    if (!QS) return { ok: false, amount: 0, reason: 'QS(요율표) 미로드' };

    var carrier = QS.normCarrier(carrierName || '');
    if (QS.isSea(carrier)) {
      return { ok: true, amount: 0, sea: true, reason: '선편 — 유류할증 없음' };
    }
    if (!QC.ready()) {
      return { ok: false, amount: 0, reason: QC.missingText() };
    }

    var r = QS.rateJpy(carrier, weightKg);
    if (!r.ok) {
      // 요율 구간을 못 찾으면 과금 무게(KG상한)를 알 수 없다 → 지어내지 않는다.
      return { ok: false, amount: 0, reason: QS.reasonText(r) };
    }

    var unit = _cache.fscAirKrwPerKg;
    return {
      ok: true,
      amount: Math.round(r.kgLimit * unit),
      kgLimit: r.kgLimit,
      unitKrw: unit,
      formula: unit + '원/kg × ' + r.kgLimit + 'kg 구간',
    };
  };

  /* ── 환율·수수료율: **시트가 정본**, 코드 상수는 시트를 못 읽을 때의 폴백 ──
     ⚠️ 여기만 폴백을 허용하는 이유: 유류할증 단가는 매월 바뀌어 코드가 알 수 없지만,
        환율·수수료율은 코드가 정본값(QM.DEFAULTS)을 알고 있고 시트와 **같아야 한다**고
        이미 못 박혀 있다. 그래도 값이 갈리면 *Mismatch()가 잡아낸다. */

  /** 배대지 원가환율 — 시트 ShipRates!F1 */
  QC.costRate = function () {
    if (QC.ready() && _cache.costRate > 0) return _cache.costRate;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.costRate : 9.7;
  };

  /** 매출환율 — 시트 Config!B2 (판매가·수수료 ¥→₩) */
  QC.exchangeRate = function () {
    if (QC.ready() && _cache.exchangeRate > 0) return _cache.exchangeRate;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.exchangeRate : 9.7;
  };

  /** 큐텐 수수료율(%) — 시트 Config!B3. 상품가에만 적용된다. */
  QC.feeRatePct = function () {
    if (QC.ready() && _cache.feeRatePct > 0) return _cache.feeRatePct;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.feeRatePct : 13;
  };

  /** 배송비 수수료율(%) — 시트 Config!B11.
   *  ★ 상품 요율(B3)과 **다른 값**이다. 실측 10.0% 고정 (margin.js 상단 주석 참조).
   *    표본이 4종 금액뿐이라 값이 바뀔 여지가 있어, 재배포 없이 시트에서 고칠 수 있게 뒀다. */
  QC.shipFeeRatePct = function () {
    if (QC.ready() && _cache.shipFeeRatePct > 0) return _cache.shipFeeRatePct;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.shipFeeRatePct : 10;
  };

  /* ── v1.9.2: 포장비·국내배송비·포장대행비·수출신고비 — 시트 Config!B8/B12/B13/B14가 정본 ──
     예전엔 확장 설정 화면(calcSettings, chrome.storage)에만 있어서 GAS 시트 수식과
     서로 다른 저장소를 썼다(포장비는 Config!B8 vs calcSettings.packCost, 국내배송비·포장대행비는
     GAS 하드코딩 상수 vs calcSettings). 설정을 바꾸거나 시트 셀을 바꾸면 그 즉시 큐렌즈 화면과
     시트 저장값이 갈라졌다 — 유류할증에서 겪은 것과 같은 구조의 문제. */

  /** 포장비(₩) — 시트 Config!B8 */
  QC.packCostKrw = function () {
    if (QC.ready() && _cache.packCostKrw > 0) return _cache.packCostKrw;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.packCostKrw : 500;
  };

  /** 국내배송비(₩) — 시트 Config!B12 */
  QC.domesticShipKrw = function () {
    if (QC.ready() && _cache.domesticShipKrw > 0) return _cache.domesticShipKrw;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.domesticShipKrw : 1000;
  };

  /** 포장대행비(₩) — 시트 Config!B13 */
  QC.packAgentCostKrw = function () {
    if (QC.ready() && _cache.packAgentCostKrw > 0) return _cache.packAgentCostKrw;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.packAgentCostKrw : 1000;
  };

  /** 수출신고비(₩) — 시트 Config!B14. ⚠️ 0이 정상값(대부분 무해당)이라 위 셋과 달리
   *  "0이면 시트 미확인"으로 취급하지 않는다 — 시트를 못 읽었을 때만 폴백(QM.DEFAULTS=0)한다.
   *  ★ 버그 수정: `_cache.exportDeclCostKrw`가 **아예 없는(undefined) 경우**까지 그대로
   *    돌려주고 있었다 — 이 필드가 추가되기 전 버전이 써 둔 chrome.storage 캐시(옛 세션에서
   *    저장된 오브젝트)를 새로고침 없이 그대로 복원(QC.loadFromStorage)하면 QC.ready()는
   *    true인데 이 키만 없어(undefined) 총원가 합산식에 그대로 더해져 NaN으로 전염됐다
   *    (CSV 주문별 손익 탭의 포장비·순이익이 전부 ₩NaN으로 뜬 원인). 값이 있는지(!= null)로
   *    가려서, 없으면 다른 3개와 같은 방식으로 폴백한다. */
  QC.exportDeclCostKrw = function () {
    if (QC.ready() && _cache.exportDeclCostKrw != null) return _cache.exportDeclCostKrw;
    return (root.QM && root.QM.DEFAULTS) ? root.QM.DEFAULTS.exportDeclCostKrw : 0;
  };

  function _mismatch(sheetVal, codeVal) {
    if (!codeVal || !(sheetVal > 0)) return null;
    return Math.abs(sheetVal - codeVal) > 1e-9 ? { sheet: sheetVal, code: codeVal } : null;
  }

  /** 시트 F1(원가환율)과 코드 상수가 어긋났는지 — 어긋나면 마진이 갈라진다. */
  QC.costRateMismatch = function () {
    if (!QC.ready()) return null;
    var D = root.QM && root.QM.DEFAULTS;
    return D ? _mismatch(_cache.costRate, D.costRate) : null;
  };

  /** 시트 B2(매출환율)와 코드 상수가 어긋났는지 */
  QC.exchangeRateMismatch = function () {
    if (!QC.ready()) return null;
    var D = root.QM && root.QM.DEFAULTS;
    return D ? _mismatch(_cache.exchangeRate, D.exchangeRate) : null;
  };

  /* 불일치 안내 문구.
     ★ **시트가 정본이다.** 그러니 시트 값이 코드 상수와 다르다고 해서 "틀렸으니 되돌려라"고
       말하면 안 된다 — 사장님이 의도적으로 바꾼 값일 수 있고, 그러면 시트가 맞다.
       이 경고의 진짜 쓸모는 **오타 잡기**다: 10.5를 105로 잘못 치면 마진이 10배 부풀고,
       그 숫자로 가격을 매기면 손해가 확정된다.
     그래서 두 갈래로 나눈다:
       · 자릿수가 어긋난 수준(코드 정본의 2배↑ 또는 1/2배↓) → **오타 의심**으로 강하게 경고
       · 그 외 → 의도한 변경일 수 있으니 **확인만** 요청 (코드 폴백값도 함께 바꿀지 안내) */
  QC.mismatchText = function (label, where, mis) {
    if (!mis) return '';
    var ratio = mis.sheet / mis.code;
    var typo  = (ratio >= 2 || ratio <= 0.5);
    if (typo) {
      return '⚠️ ' + label + ' 오타 의심 — 시트 ' + where + '=' + mis.sheet
           + ' (예상 ' + mis.code + ' 부근). 자릿수를 잘못 입력하면 마진이 통째로 틀어집니다. 시트를 확인하세요.';
    }
    return 'ℹ️ ' + label + '이 시트 ' + where + '=' + mis.sheet + ' 로 설정돼 있습니다 (코드 폴백값 '
         + mis.code + '). **시트가 정본이므로 이 값으로 계산합니다.** 의도한 변경이면 그대로 두시고, '
         + '아니면 시트를 고치세요.';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = QC;

})(typeof globalThis !== 'undefined' ? globalThis : this);
