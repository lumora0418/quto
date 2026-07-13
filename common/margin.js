// ══════════════════════════════════════════════════════════════
//  common/margin.js — 마진 계산 정본 (단일 소스)
//  ★ 큐토(popup.js) · 큐렌즈(item_manager.js) · GAS 3곳이 이 수식을 공유한다.
//    셋 중 하나만 고치면 §4 불변식(0.00%p 일치)이 깨진다. 반드시 함께 고칠 것.
//
//  정본 수식
//    총원가     = 구입가 + 국내배송비 + 포장비 + 포장대행비 + 국제배송비 + 유류할증료 + 수출신고비
//    부가세환급 = 소싱가 × 10/110      (소싱가는 부가세 포함가 → 매입세액은 공급대가의 10/110)
//    판매가원   = (총원가 × (1 + 목표마진율) − 부가세환급) / (1 − 표기율)
//    판매가엔   = ceil(판매가원 / 환율 / 10) × 10
//    수수료엔   = floor(판매가엔 × 표기율)      ★ 엔화 정수 내림 (큐텐 청구 단위)
//    순이익     = 판매가원_확정 − 총원가 − 수수료원_확정 + 부가세환급
//    마진율     = 순이익 / 총원가              ★ 분모는 언제나 총원가
//
//  ⚠️ 큐텐 수수료에 일본 소비세 배수(×1.1)를 곱하지 말 것.
//     정산서 실측(sellingreport, 정상 판매 64건)에서 수수료 = 결제금 × 표기율 이 정확히 성립.
//     예) 4,980¥ × 12% = 598¥ (실제 청구액과 일치). ×1.1이면 657¥ 이어야 하나 그런 행은 없음.
// ══════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  var QM = root.QM = root.QM || {};

  // 부가세환급 = 소싱가 × 10/110 = 소싱가 / 11
  QM.VAT_DIVISOR = 11;

  QM.DEFAULTS = {
    domesticShipKrw:  1000,   // 국내배송비
    packCostKrw:       500,   // 포장비
    packAgentCostKrw: 1000,   // 포장대행비
    exportDeclCostKrw:   0,   // 수출신고비 (건별 입력)
    intlShipKrw:         0,   // 국제배송비 (요율표 산출)
    fuelSurchargeKrw:    0,   // 유류할증료
    custShipJpy:         0,   // 고객배송비(¥) — 매출에 가산, 수수료 부과 대상

    // ★★ 환율 정본 = **9.7** (원가·매출 공통). 시트도 동일: ShipRates!F1 = Config!B2 = 9.7.
    //
    //   상수를 **둘로 나눠 둔 이유**는 값이 달라서가 아니라, 둘이 물리적으로 **다른 숫자**이기
    //   때문이다. 지금은 우연히 같은 값을 쓴다.
    //     exchangeRate = 매출 환율 — 엔화 매출이 원화 통장에 꽂힐 때의 실현 환율
    //                    (환전 스프레드·송금 수수료가 낀다). margin.js는 이것만 쓴다.
    //     costRate     = 원가 환율 — 배대지 업체가 청구할 때 쓰는 환율. 실측 9.66.
    //                    margin.js 바깥(popup·item_manager·GAS)의 배대지 환산에서만 쓴다.
    //   실제 원화 입금 기록으로 스프레드를 알게 되면 **값만** 갈라 놓으면 된다(리팩터 불필요).
    //
    //   ⚠️ 방향이 반대라는 것만은 기억할 것:
    //      매출환율↑ → 원화 매출↑ → 마진율↑ (낙관적)
    //      원가환율↑ → 배대지 원가↑ → 마진율↓ (보수적)
    //   실데이터 408행: 9.7 통일은 무편향 기준(9.66)과 +0.44%p 차이로 사실상 편향이 없다.
    //   (한때 매출을 9.5로 낮춰 잡았으나, 근거 없이 −2.26%p 비관적이었던 것으로 확인돼 폐기)
    exchangeRate:      9.7,   // 매출 환율
    costRate:          9.7,   // 원가 환율 (배대지). 실측 청구 9.66보다 살짝 보수적

    // ★ 기본 무게 1kg — 무게 미입력 **신규** 상품의 배대지 요율 산출용.
    //   ⚠️ 시트에 이미 0.5kg이 기록된 기존 행은 이 값으로 바뀌지 않는다.
    //      기존 행 일괄 상향은 배대지 청구서의 실제 과금무게로 검증 후 별도 결정.
    weightKg:            1,
    // ★ 확정: 표준 표기 수수료율 13%.
    //   정산 CSV 정상 판매 64건 분포 = 12.0% 21건 / 12.5% 26건 / 13.0% 9건 / 13.5% 8건
    //   (중앙값·최빈값 12.5%, 상한 13.5%). 실측이 12.5%임을 알면서도 **보수적 안전마진**
    //   목적으로 13%를 기본값으로 쓴다. 12.5%로 내리지 말 것.
    //   동일 상품도 정산 시점에 따라 율이 변동하므로, 상품별 설정값(feeRatePct)이 항상 우선.
    feeRatePct:         13,
    targetMarginPct:     0,
  };

  function num(v, dflt) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : dflt;
  }

  // 입력 정규화 — 없는 값은 DEFAULTS로 채운다.
  QM.normalize = function (input) {
    var i = input || {};
    var d = QM.DEFAULTS;
    return {
      sourcePriceKrw:    num(i.sourcePriceKrw, 0),
      domesticShipKrw:   num(i.domesticShipKrw,   d.domesticShipKrw),
      packCostKrw:       num(i.packCostKrw,       d.packCostKrw),
      packAgentCostKrw:  num(i.packAgentCostKrw,  d.packAgentCostKrw),
      exportDeclCostKrw: num(i.exportDeclCostKrw, d.exportDeclCostKrw),
      intlShipKrw:       num(i.intlShipKrw,       d.intlShipKrw),
      fuelSurchargeKrw:  num(i.fuelSurchargeKrw,  d.fuelSurchargeKrw),
      custShipJpy:       num(i.custShipJpy,       d.custShipJpy),
      exchangeRate:      num(i.exchangeRate,      d.exchangeRate),
      feeRatePct:        num(i.feeRatePct,        d.feeRatePct),
      targetMarginPct:   num(i.targetMarginPct,   d.targetMarginPct),
    };
  };

  QM.totalCostKrw = function (s) {
    return s.sourcePriceKrw + s.domesticShipKrw + s.packCostKrw + s.packAgentCostKrw
         + s.intlShipKrw + s.fuelSurchargeKrw + s.exportDeclCostKrw;
  };

  QM.vatRefundKrw = function (s) {
    return s.sourcePriceKrw / QM.VAT_DIVISOR;
  };

  // ── 판매가가 이미 정해진 경우의 손익 평가 (큐렌즈: 현재 QSM가 기준 마진) ──
  //   sellJpy : 상품 판매가(¥). 고객배송비는 별도로 매출에 가산된다.
  QM.evaluate = function (sellJpy, input) {
    var s = QM.normalize(input);
    var price = num(sellJpy, 0);
    var C = QM.totalCostKrw(s);
    var V = QM.vatRefundKrw(s);

    if (!(price > 0) || !(s.exchangeRate > 0)) {
      return { sellJpy: 0, feeJpy: 0, totalCostKrw: C, vatRefundKrw: V,
               profitKrw: null, profitBeforeVatKrw: null, marginPct: null, marginBeforeVatPct: null };
    }

    var grossJpy = price + s.custShipJpy;                        // 매출(¥)
    var feeJpy   = Math.floor(grossJpy * (s.feeRatePct / 100));  // ★ 엔화 정수 내림
    var grossKrw = grossJpy * s.exchangeRate;
    var feeKrw   = feeJpy   * s.exchangeRate;

    var profitBeforeVatKrw = grossKrw - C - feeKrw;              // 환급 전 현금이익
    var profitKrw          = profitBeforeVatKrw + V;             // 환급 후 순이익

    return {
      sellJpy: price,
      grossJpy: grossJpy,
      feeJpy: feeJpy,
      totalCostKrw: C,
      vatRefundKrw: V,
      profitBeforeVatKrw: profitBeforeVatKrw,
      profitKrw: profitKrw,
      marginBeforeVatPct: C > 0 ? (profitBeforeVatKrw / C) * 100 : null,
      marginPct:          C > 0 ? (profitKrw          / C) * 100 : null,
    };
  };

  // ── 목표 마진율에서 판매가 역산 (큐토: 추천 판매가) ──
  //   targetMarginPct = 0 이면 노마진가.
  QM.calcMargin = function (input) {
    var s = QM.normalize(input);
    var C = QM.totalCostKrw(s);
    var V = QM.vatRefundKrw(s);
    var f = s.feeRatePct / 100;
    var m = s.targetMarginPct / 100;

    if (!(C > 0) || !(s.exchangeRate > 0) || f >= 1) {
      return QM.evaluate(0, input);
    }

    // 매출원 = (총원가 × (1+마진율) − 부가세환급) / (1 − 표기율)
    var grossKrw = (C * (1 + m) - V) / (1 - f);
    // 판매가원 = 매출원 − 고객배송비원  (고객배송비도 매출이므로 그만큼 상품가를 낮춘다)
    var sellKrw = grossKrw - s.custShipJpy * s.exchangeRate;
    var sellJpy = Math.ceil((sellKrw / s.exchangeRate) / 10) * 10;   // 10엔 올림
    if (!(sellJpy > 0)) sellJpy = 0;

    return QM.evaluate(sellJpy, input);
  };

  // 표시용 반올림 (마진율 소수 둘째 자리)
  QM.round2 = function (n) {
    return n == null ? null : Math.round(n * 100) / 100;
  };

  // ── 레거시 calculateExactMargin(sellingPriceJpy, p) 호환 래퍼 ──
  //   구 시그니처는 비용을 { sourcePriceKrw, intlShipKrw, domesticKrw } 3개로만 받았다.
  //   ★ 여기서는 명시되지 않은 비용 항목을 0으로 둔다 (DEFAULTS가 몰래 끼어들면
  //     호출처가 의도한 총원가와 달라져 마진율이 조용히 바뀐다).
  //   새 호출처는 full 비용 키(packCostKrw 등)를 직접 넘길 것.
  function pick(v, dflt) { return v != null ? v : dflt; }

  QM.exactMargin = function (sellingPriceJpy, p) {
    p = p || {};
    var r = QM.evaluate(sellingPriceJpy, {
      sourcePriceKrw:    pick(p.sourcePriceKrw, 0),
      intlShipKrw:       pick(p.intlShipKrw, 0),
      domesticShipKrw:   pick(p.domesticShipKrw, pick(p.domesticKrw, 500)),
      packCostKrw:       pick(p.packCostKrw, 0),
      packAgentCostKrw:  pick(p.packAgentCostKrw, 0),
      exportDeclCostKrw: pick(p.exportDeclCostKrw, 0),
      fuelSurchargeKrw:  pick(p.fuelSurchargeKrw, 0),
      custShipJpy:       pick(p.custShipJpy, 0),
      feeRatePct:        pick(p.feeRatePct, QM.DEFAULTS.feeRatePct),
      exchangeRate:      pick(p.exchangeRate, QM.DEFAULTS.exchangeRate),
    });

    if (r.profitKrw == null) {
      return { feeJpy: 0, settlementJpy: 0, totalCostJpy: 0,
               profitJpy: null, profitBeforeVatJpy: null,
               marginPct: null, marginBeforeVatPct: null };
    }
    var ex = num(p.exchangeRate, QM.DEFAULTS.exchangeRate);
    return {
      feeJpy:             r.feeJpy,
      settlementJpy:      r.grossJpy - r.feeJpy,
      totalCostJpy:       r.totalCostKrw / ex,
      profitJpy:          r.profitKrw / ex,            // 환급 후 (정본)
      profitBeforeVatJpy: r.profitBeforeVatKrw / ex,   // 환급 전 (현금이익)
      profitKrw:          r.profitKrw,
      profitBeforeVatKrw: r.profitBeforeVatKrw,
      vatRefundKrw:       r.vatRefundKrw,
      marginPct:          QM.round2(r.marginPct),           // 분모 = 총원가
      marginBeforeVatPct: QM.round2(r.marginBeforeVatPct),
    };
  };

  /* ★ 정본 환율 1회성 복구 — calcSettings.exchangeRate에 스팟 시세가 박힌 것을 되돌린다.
     (브라우저 전용. node에서는 no-op)

     배경: 큐토의 fetchExchangeRate()가 실시간 시세를 계산용 입력칸에 찍던 시절, 그 값이
     calcSettings에 저장돼 큐렌즈까지 전파됐다(시트 9.7 ↔ 화면 9.72 → 마진 갈라짐).
     스탬프 자체는 7e28dd0에서 막았지만, **이미 저장된 값**은 남아 있다.

     ⚠️ 처음엔 "저장값이 캐시된 스팟 시세와 같으면 자동 스탬프의 흔적"으로 판별했는데,
        **스팟은 매일 움직인다.** 9.72가 찍힌 날의 시세와 오늘 캐시된 시세가 달라
        판별이 통째로 빗나갔다 — 움직이는 값을 증거로 삼은 게 잘못이었다.
        그래서 움직이지 않는 기준, 즉 **1회성 플래그**로 바꾼다.

     동작: 플래그가 없으면 exchangeRate를 정본으로 되돌리고 플래그를 세운다. 딱 한 번만.
           이후 사용자가 손으로 넣는 값은 그대로 유지된다(다시는 건드리지 않는다). */
  QM.FX_MIGRATION_KEY = 'fxCanonMigratedV1';

  QM.migrateCanonFx = function () {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.storage) return resolve({ migrated: false });

      chrome.storage.local.get([QM.FX_MIGRATION_KEY, 'calcSettings'], function (d) {
        if (chrome.runtime.lastError) {
          console.warn('[QM] FX 마이그레이션 조회 실패:', chrome.runtime.lastError.message);
          return resolve({ migrated: false });
        }
        if (d[QM.FX_MIGRATION_KEY]) return resolve({ migrated: false });   // 이미 완료

        var cur  = d.calcSettings || {};
        var from = +cur.exchangeRate || 0;
        var to   = QM.DEFAULTS.exchangeRate;

        var next = {};
        next.calcSettings = Object.assign({}, cur, { exchangeRate: to });
        next[QM.FX_MIGRATION_KEY] = true;

        chrome.storage.local.set(next, function () {
          if (chrome.runtime.lastError) {
            console.warn('[QM] FX 마이그레이션 저장 실패:', chrome.runtime.lastError.message);
            return resolve({ migrated: false });
          }
          var changed = from > 0 && Math.abs(from - to) > 1e-9;
          if (changed) console.warn('[QM] 환율 정본 복구: ' + from + ' → ' + to + ' (스팟 시세가 계산값에 섞여 있었습니다)');
          resolve({ migrated: true, from: from, to: to, changed: changed });
        });
      });
    });
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = QM;

})(typeof globalThis !== 'undefined' ? globalThis : this);
