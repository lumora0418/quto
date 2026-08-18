// ══════════════════════════════════════════════════════════════
//  common/margin.js — 마진 계산 정본 (단일 소스)
//  ★ 큐토(popup.js) · 큐렌즈(item_manager.js) · GAS 3곳이 이 수식을 공유한다.
//    셋 중 하나만 고치면 §4 불변식(0.00%p 일치)이 깨진다. 반드시 함께 고칠 것.
//
//  정본 수식
//    총원가     = 구입가 + [국내배송비+포장비 (직접포장) 또는 포장대행비 (포장대행)] + 국제배송비
//                 + 유류할증료 + 수출신고비
//    ※ 2026-07-26: 포장비/국내배송비 vs 포장대행비는 배송사별 배타적 항목 — usePackAgent로 분기.
//      (KSE·MIR REG = 직접포장 → 포장비+국내배송비 / 캐리투제이 = 포장대행 → 포장대행비만)
//    부가세환급 = 소싱가 × 10/110      (소싱가는 부가세 포함가 → 매입세액은 공급대가의 10/110)
//    수수료엔   = round(판매가엔 × 상품율) + round(고객배송비엔 × 배송비율)   ★ 요율이 둘이다
//    판매가엔   = ceil( [ (총원가×(1+목표마진율) − 부가세환급)/환율
//                         − 고객배송비엔×(1−배송비율) ] / (1−상품율) / 10 ) × 10
//    순이익     = 판매가원_확정 − 총원가 − 수수료원_확정 + 부가세환급
//    마진율     = 순이익 / 총원가              ★ 분모는 언제나 총원가
//
//  ★★ 수수료율은 **하나가 아니라 둘**이다 — 상품가와 고객배송비에 각각 다른 율이 붙는다.
//     실측(deliveryfeedetail.csv + sellingreport(3).csv 장바구니 조인, 2025/12~2026/01):
//       장바구니 388775415 — 상품 7,360¥→920¥(12.500%) / 배송 438¥→44¥(10.046%)
//       장바구니 389363966 — 상품 6,580¥→856¥(13.009%) / 배송 668¥→67¥(10.030%)
//     같은 주문 안에서 갈린다. 배송비 요율은 4종 금액 전부 정확히 10.0%.
//     `정산금액 = 배송비 − 수수료`가 7/7행 잔차 0으로 성립.
//
//     ⚠️ Qoo10 공식문서(university.qoo10.jp/cost)의 "총 판매금액(상품+옵션+배송비) × 수수료율"은
//        **간략화된 설명**이다. 단일 요율로 계산하면 배송비 몫이 과다계상된다. 실측이 우선.
//     ⚠️ 이 10%는 **소비세가 아니다.** 컬럼명이 `Qoo10서비스수수료`(상품 수수료와 동일)이고
//        `부가가치세율`은 별도 컬럼에 0%로 찍힌다. 숫자가 일본 소비세율과 같은 건 우연이다.
//
//  ★ 상품 요율이 12~13.5%로 흔들리는 건 랜덤이 아니다 — 공식 체계가
//     **카테고리 기본율(6~10%) + 해외계좌·해외발송 +2% + 외부광고 +1%** 이다.
//     실측 5건 중 13.009%인 행 하나만 `외부광고='Google_Search_CA'`였다(나머지 공란).
//
//  ⚠️ 큐텐 수수료에 일본 소비세 배수(×1.1)를 곱하지 말 것.
//     정산서 실측(sellingreport, 정상 판매 64건) 명목율 분포 12.0/12.5/13.0/13.5% = 21/26/9/8건.
//     예) 4,980¥ × 12% = 598¥ (실제 청구액과 일치). ×1.1이면 657¥ 이어야 하나 그런 행은 없음.
//     ★ 면제 사유는 "수수료에 세금이 이미 포함"이라서가 아니라 **해외사업자라 부가가치세율이
//       0%로 적용**되기 때문이다(정산 CSV 전 행 `부가가치세율='0%'`). 공식문서에는
//       "販売手数料には消費税10%が別途かかる"고 적혀 있다. **사업자 지위가 바뀌면 이 전제를
//       반드시 재검증할 것.**
//
//  ★ 반올림은 round로 통일한다 (예전엔 floor였다).
//     실측 반증: 상품 쪽 floor 정확일치 14/64 (round 52/64·ceil 54/64),
//               배송비 쪽 floor 0/6 (567→57, 438→44, 668→67, 788→79 — 전부 올림).
//     배송비 표본은 소수부가 .7/.8뿐이라 round와 ceil을 구분하지 못한다. floor만 확실히 배제.
//     ⚠️ **한 수식 안에 두 반올림 방식을 공존시키지 말 것** — 상품만 floor로 남기면
//        같은 수수료 합계 안에서 방식이 갈려 검산이 불가능해진다.
// ══════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  var QM = root.QM = root.QM || {};

  // 부가세환급 = 소싱가 × 10/110 = 소싱가 / 11
  QM.VAT_DIVISOR = 11;

  QM.DEFAULTS = {
    domesticShipKrw:   500,   // 국내배송비 (2026-07-26 실측 반영: 사장님 확인값)
    packCostKrw:      1500,   // 포장비 (2026-07-26 실측 반영: 사장님 확인값 — 직접 포장 기준)
    packAgentCostKrw: 1000,   // 포장대행비 (3PL 대행 — Config!B13 정본 2000)
    // ★ 2026-07-26: 배송사에 따라 포장 방식이 갈린다는 걸 사장님이 확인해줬다.
    //   KSE/MIR REG(직접 포장 후 배대지에 발송) → 포장비+국내배송비만.
    //   캐리투제이(포장·국내배송까지 대행) → 포장대행비만, 국내배송비는 없음.
    //   예전엔 이 넷을 배송사 상관없이 무조건 다 더해서, 실제로 안 쓴 비용까지 원가에
    //   얹고 있었다(역마진의 또 다른 원인). usePackAgent 플래그로 분기한다.
    usePackAgent:    false,   // true = 포장대행비만 적용, false(기본) = 포장비+국내배송비 적용
    exportDeclCostKrw:   0,   // 수출신고비 (건별 입력, 배송사 무관 항상 적용)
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

    // ★ 배송비 수수료율 10% — **상품가와 다른 요율이다.** SSOT = 시트 Config!B11 (QC가 읽어옴).
    //   여기 값은 시트를 못 읽을 때의 폴백이자 대조 기준 (feeRatePct/B3와 완전히 대칭).
    //
    //   실측(deliveryfeedetail.csv, 2025/12~2026/01):
    //     배송비 567→57 / 438→44 / 668→67 / 788→79  — 전부 정확히 10.0%
    //     같은 주문의 상품 요율은 12.0~13.0%였다. 즉 **한 주문 안에서 두 요율이 갈린다.**
    //   ⚠️ 표본이 작다: 7행 / 고유 장바구니 6개 / **배송비 금액은 4종뿐**(438이 3회 반복).
    //      요율 10.0% 자체는 서로 다른 카테고리·외부광고 유무·2개월에 걸쳐 일관됐지만,
    //      값이 바뀔 여지가 있어 **시트에서 재배포 없이 고칠 수 있게** 둔 것이다.
    shipFeeRatePct:     10,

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
      usePackAgent:      i.usePackAgent != null ? !!i.usePackAgent : d.usePackAgent,
      exportDeclCostKrw: num(i.exportDeclCostKrw, d.exportDeclCostKrw),
      intlShipKrw:       num(i.intlShipKrw,       d.intlShipKrw),
      fuelSurchargeKrw:  num(i.fuelSurchargeKrw,  d.fuelSurchargeKrw),
      custShipJpy:       num(i.custShipJpy,       d.custShipJpy),
      exchangeRate:      num(i.exchangeRate,      d.exchangeRate),
      feeRatePct:        num(i.feeRatePct,        d.feeRatePct),
      shipFeeRatePct:    num(i.shipFeeRatePct,    d.shipFeeRatePct),
      targetMarginPct:   num(i.targetMarginPct,   d.targetMarginPct),
    };
  };

  QM.totalCostKrw = function (s) {
    // ★ 2026-07-26: 포장 방식은 배송사에 따라 배타적이다 — 둘 다 더하면 이중계상.
    //   usePackAgent=true(캐리투제이 등 포장대행) → 포장대행비만. false(KSE/MIR 직접포장) → 포장비+국내배송비만.
    var packSideCost = s.usePackAgent ? s.packAgentCostKrw : (s.domesticShipKrw + s.packCostKrw);
    return s.sourcePriceKrw + packSideCost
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
    // ★ 수수료는 상품가와 고객배송비에 **서로 다른 요율**로 각각 부과된다 (실측 확정).
    //   매출 전체에 상품 요율을 곱하면 배송비 몫이 과다계상돼 마진이 실제보다 낮게 나온다.
    var feeJpy   = Math.round(price          * (s.feeRatePct     / 100))
                 + Math.round(s.custShipJpy  * (s.shipFeeRatePct / 100));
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
    var g = s.shipFeeRatePct / 100;
    var m = s.targetMarginPct / 100;

    if (!(C > 0) || !(s.exchangeRate > 0) || f >= 1) {
      return QM.evaluate(0, input);
    }

    // ★ 두 요율이 다르므로 역산은 단순 차감이 아니라 형태가 바뀐다.
    //   목표:  매출₩ − 총원가 − 수수료₩ = 총원가 × 마진율   (★ 환급전 기준 — 아래 2026-07-27 정정 참조)
    //   전개:  환율 × [ 판매가×(1−f) + 배송비×(1−g) ] = C×(1+m)
    //   정리:  판매가¥ = [ C×(1+m)/환율 − 배송비¥×(1−g) ] / (1−f)
    //   ⚠️ 예전엔 배송비에도 f가 걸린다고 보고 `매출원/(1−f) − 배송비원`으로 풀었다.
    //      배송비 몫의 요율이 다르면 그 식은 성립하지 않는다.
    //
    //   ★★ 2026-07-27 정정 (사용자 지적: "내가 15%라고 설정한건 환급전 15%인거야"):
    //   예전 식은 우변에 `− V`(부가세환급)가 있어 "매출−총원가−수수료+부가세환급 = 총원가×마진율"을
    //   풀었다 — 즉 목표 마진율을 환급후(after-VAT) 기준으로 캘리브레이션했다. 그런데 화면엔
    //   환급전/환급후 두 마진율이 나란히 표시되고, 사용자가 설정하는 목표 마진율은 "환급전" 기준이라는
    //   전제였다. `− V`를 제거해 목표가 환급전 마진(=이 함수가 상정하는 정의)과 맞도록 정정한다.
    //   결과: 이 함수가 만든 판매가로 QM.evaluate()를 돌리면 marginBeforeVatPct ≈ targetMarginPct,
    //   marginPct(환급후)는 그보다 (V/C×100)%p 만큼 더 높게 나온다 — 부가세환급만큼 "덤"이라는 뜻.
    var sellJpyRaw = (C * (1 + m) / s.exchangeRate - s.custShipJpy * (1 - g)) / (1 - f);
    var sellJpy = Math.ceil(sellJpyRaw / 10) * 10;                   // 10엔 올림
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
      shipFeeRatePct:    pick(p.shipFeeRatePct, QM.DEFAULTS.shipFeeRatePct),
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

  /* ══════════════════════════════════════════════════════════════
     ★ v5.13.85: 메가포/메가와리 손익 평가 — 3곳(큐토·큐렌즈·GAS) 통일.
     popup.js의 calcEventEconomicsJpy(v5.13.13, "분모=총원가로 평상시와 통일")에서 이미
     검증된 식을 여기로 승격한다. 그 전엔 item_manager.js(분석뷰어)만 따로 분모=매출(grossJpy)·
     포장비=고정 500엔짜리 별도 계산을 쓰고 있어, 같은 상품·같은 가격이어도 큐토 등록화면과
     큐렌즈 분석뷰어의 메가포/메가와리 마진율이 서로 달랐다(사장님 지적, 2026-08-04:
     "시트랑 큐토의 분석뷰어의 데이터는 같은데 결과값은 다르면 안돼").
     평상시(QM.evaluate)와 동일하게: 총원가/부가세환급은 QM.totalCostKrw/vatRefundKrw,
     분모는 항상 총원가. 다른 점은 정산액 산식뿐 — Qoo10 수수료 위에 행사 셀러부담을
     추가로 뺀다(메가포=쿠폰5%+포인트4.5%=9.5% 고정, 메가와리=고객할인·행사수수료·셀러부담
     3단 차감). ══════════════════════════════════════════════════════════════ */
  QM.MEGA_DEFAULTS = {
    megaponSellerBurdenPct: 9.5,  // 메가포 셀러 실질부담 — 쿠폰5%+포인트환원4.5% 고정(공식문서 실측). 가변 아님.
    megawariRate:           20,   // 메가와리 고객할인율(%) — 이 중 절반은 Qoo10 부담(보상금으로 셀러에게 지급)
    megawariEventFee:       13,   // 메가와리 행사수수료율(%) — 할인지원수수료로 셀러부담분만큼 감면됨
    megawariSellerRate:     10,   // 메가와리 셀러부담율(%) — 고객할인의 절반
    megawariSysFeePct:      1,    // 메가할인 시스템 이용료(%) — 구매자 결제금액 기준(공식 안내문)
  };

  // 상품가 몫 정산액(¥) — "정산 비교" 섹션(popup.js _megaponSettlement/_megawariSettlement)과
  // 글자 그대로 동일해야 한다. floor로 ¥단위 내림 통일.
  QM.megaSettlementJpy = function (mode, eventJpy, feeRatePct, mega) {
    var m = Object.assign({}, QM.MEGA_DEFAULTS, mega || {});
    var price = num(eventJpy, 0);
    if (mode === 'megapon') {
      var fee = price * (feeRatePct / 100);
      var pointCost = price * (m.megaponSellerBurdenPct / 100);
      return Math.floor(price - fee - pointCost);
    }
    if (mode === 'megawari') {
      /* ★★ v5.13.110 최종 확정 (2026-08-16) — 두 번 고친 끝에 나온 정답이니 반드시 주석 전체를 읽을 것 ★★

         [정답] 실질 정산 = 고객결제(0.8P) + Qoo10보상금(0.1P) − 총수수료(13%P) − 시스템이용료(결제액 1%)
                          ≈ 0.762P  →  평상시(0.87P) 대비 권장 배수 ×1.14

         [왜 이 형태인가 — 핵심은 "셀러 부담금은 주문 정산에서 안 빠진다"]
           큐텐 공식 안내문:
             "메가 할인 판매자 부담금액(20% 쿠폰의 10%)는 판매 후 다음 정산일에 판매자
              Q통장(Qサイフ)에 정산된 정산금에서 자동으로 차감됩니다."
           즉 셀러부담 10%는 **주문 단위 정산이 아니라 Q통장에서 나중에 별도 차감**된다.
           그래서 sellingreport CSV의 `정산금액` 컬럼에는 아직 안 빠져 있다.
           (CSV의 발생사유가 전부 '주문'뿐인 것도 같은 이유 — Q통장 차감은 주문 행으로 안 찍힌다)

         [그러면 CSV의 Qoo10수수료할인(= −판매자할인금액)은 뭔가]
           **보너스가 아니라, 나중에 빠질 셀러부담금을 미리 상계해 둔 것**이다. 둘이 정확히 지워진다:
             주문정산 2,598 − Q통장차감 298 = 2,300
             = 고객결제 2,384 + 보상금 298 − 총수수료 382     ← 감면·부담금 둘 다 생략한 것과 동일
           그래서 이 식에는 할인지원수수료(감면)도, 셀러부담금 차감도 **둘 다 넣지 않는다.**
           (하나만 넣으면 즉시 10%p 어긋난다)

         [실측 대조 · P=2,980, 수수료 12.82%]
           실질 수령 2,300 / 2,980 = 0.7718.  이 식(13% 기준)은 0.762 → 약간 보수적. 블로그 통설 0.758과도 일치.

         [⚠️ 과거 오답 2개 — 같은 실수 반복 금지]
           ① 0.596P (~v5.13.108): 고객할인 20%를 전액 손실로 잡고 셀러부담 10%를 **또** 차감(이중계상).
              → 권장가 ×1.46으로 과대 인상.
           ② 0.862P (v5.13.109, 폐기): CSV 정산금액만 보고 "셀러부담이 수수료 감면으로 상쇄돼
              실질 부담 0"이라고 결론. Q통장 별도 차감을 놓쳐 정산을 10%p 과대평가 → ×1.01로
              과소 인상(그대로 반영했으면 마진 12% 손실). **CSV의 정산금액 = 최종 수령액이 아니다.**

         ⚠️ Qoo10 보상금 몫은 (고객할인율 − 셀러부담율)로 유도한다 — 할인율을 바꿔도 "절반씩 부담"
            관계가 자동 유지되게 하기 위함. */
      var customerPaid    = price * (1 - m.megawariRate / 100);                                    // 0.8P
      var qooCompensation = price * (Math.max(0, m.megawariRate - m.megawariSellerRate) / 100);    // 0.1P
      var grossFee        = price * (m.megawariEventFee / 100);                                    // 0.13P (감면 미적용 — 위 주석)
      var sysFee          = customerPaid * (num(m.megawariSysFeePct, 0) / 100);                    // 결제액 1%
      return Math.floor(customerPaid + qooCompensation - grossFee - sysFee);
    }
    return Math.floor(price * (1 - feeRatePct / 100));  // 평상시 폴백(직접 쓸 일은 없음)
  };

  // mode: 'megapon' | 'megawari'.  eventJpy: 메가포가/메가와리가(¥, 인상 적용된 실제 판매가).
  // input: QM.evaluate와 동일한 정규화 입력 + 선택적으로 megawariRate/megawariEventFee/
  //        megawariSellerRate를 직접 섞어 넣을 수 있다(없으면 QM.MEGA_DEFAULTS).
  QM.evaluateMega = function (mode, eventJpy, input) {
    var s = QM.normalize(input);
    var price = num(eventJpy, 0);
    var C = QM.totalCostKrw(s);
    var V = QM.vatRefundKrw(s);

    if (!(price > 0) || !(s.exchangeRate > 0) || !(C > 0)) {
      return { sellJpy: 0, settleJpy: 0, totalCostKrw: C, totalCostJpy: 0, vatRefundKrw: V,
               profitKrw: null, profitJpy: null, profitBeforeVatKrw: null, profitBeforeVatJpy: null,
               marginPct: null, marginBeforeVatPct: null };
    }

    var productSettleJpy  = QM.megaSettlementJpy(mode, price, s.feeRatePct, input);
    var custShipSettleJpy = s.custShipJpy * (1 - s.shipFeeRatePct / 100);
    var settleJpy = productSettleJpy + custShipSettleJpy;

    var totalCostJpy = C / s.exchangeRate;
    var vatRefundJpy = V / s.exchangeRate;

    var profitBeforeVatJpy = settleJpy - totalCostJpy;
    var profitJpy = profitBeforeVatJpy + vatRefundJpy;   // 환급 후 (정본과 동일 정의)
    var marginPct          = (profitJpy         / totalCostJpy) * 100;
    var marginBeforeVatPct = (profitBeforeVatJpy / totalCostJpy) * 100;

    return {
      sellJpy: price,
      settleJpy: settleJpy,
      totalCostKrw: C,
      totalCostJpy: totalCostJpy,
      vatRefundKrw: V,
      profitKrw: profitJpy * s.exchangeRate,
      profitJpy: profitJpy,
      profitBeforeVatKrw: profitBeforeVatJpy * s.exchangeRate,
      profitBeforeVatJpy: profitBeforeVatJpy,
      marginPct: QM.round2(marginPct),
      marginBeforeVatPct: QM.round2(marginBeforeVatPct),
    };
  };

  /* ★ 환율 마이그레이션(QM.migrateCanonFx)은 제거됐다.
     확장은 더 이상 환율을 소유하지 않는다 — **시트 Config!B2가 정본**이고 QC가 읽어온다.
     storage의 옛 exchangeRate 값은 아무도 읽지 않으므로 되돌릴 대상 자체가 없다.
     (교훈: 스팟 시세를 계산값에 섞은 게 근본 원인이었고, 그걸 "복구"로 덮으려 한 게
      두 번째 실수였다. 소유자를 하나로 만드는 게 답이었다.) */

  if (typeof module !== 'undefined' && module.exports) module.exports = QM;

})(typeof globalThis !== 'undefined' ? globalThis : this);
