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

    // ★★ 환율은 **두 개**다. 하나로 뭉치면 안 된다.
    //
    //   exchangeRate = **매출** 환율 (판매가·수수료 ¥→₩). 이 파일은 이것만 쓴다.
    //   costRate     = **원가** 환율 (배대지 요율 ¥→₩). popup·item_manager·GAS의
    //                  배대지 환산 지점에서 쓴다.
    //
    //   방향이 반대다:  매출환율↑ → 원화 매출↑ → 마진율↑ (낙관적)
    //                  원가환율↑ → 배대지 원가↑ → 마진율↓ (보수적)
    //   실데이터 408행 검증: 둘 다 9.5→9.7로 올리면 매출쪽 +2.70%p, 원가쪽 −0.50%p
    //   → 순 **+2.19%p**. 즉 단일 환율을 올리는 건 보수적이 아니라 **낙관적**이다.
    //   마진을 과대평가하면 가격을 너무 낮게 책정하게 된다.
    //
    //   그래서 각각 보수적인 방향으로 잡는다: 매출은 낮게, 원가는 높게.
    //   (시트도 원래 이 둘을 따로 갖고 있다 — Config!B2=매출, ShipRates!F1=원가)
    exchangeRate:      9.5,   // 매출: 보수적으로 낮게
    costRate:          9.7,   // 원가: 배대지 실측 청구환율 9.66보다 보수적으로 높게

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

  if (typeof module !== 'undefined' && module.exports) module.exports = QM;

})(typeof globalThis !== 'undefined' ? globalThis : this);
