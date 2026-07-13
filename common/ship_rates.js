// ══════════════════════════════════════════════════════════════
//  common/ship_rates.js — 배대지(국제배송) 요율 정본 (단일 소스)
//  ★ 현재 사용처 = 큐렌즈(item_manager.js). 큐토(popup.js)가 요율 조회를 하게 되면
//    자체 표를 만들지 말고 이 파일을 로드할 것.
//    GAS는 스크립트를 import할 수 없어 QSM_Lens_GAS_*.gs 안에 같은 표/로직의
//    사본(rawData · _normCarrier)을 둔다. 한쪽만 고치지 말 것.
//
//  출처: 큐텐 공식 배대지 요율표 (shipping_rates_full.csv, 163행 / 배송사 5종)
//    - 요금은 **JPY(¥)** 기준. CSV의 '환율 9.55' · '최종금액(KRW)' 컬럼은 쓰지 않는다.
//      원화 환산은 항상 정본 환율(QM.DEFAULTS.exchangeRate)로 계산한다.
//    - 유류할증료는 이 표에 **포함되어 있지 않다.** 별도 가산(항공만).
//
//  요율 조회 = 구간 올림: 무게 이상인 첫 구간의 요금.
//  매칭 실패(미지 배송사 / 무게 없음 / 요율표 상한 초과)는 **0을 반환하고 ok:false.**
//    → 틀린 숫자를 맞는 척 보여주느니 "안 맞는다"고 드러낸다. 폴백 금지.
// ══════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  var QS = root.QS = root.QS || {};

  // 정본 배송사명 5종. 시트·UI·요율표가 모두 이 표기를 쓴다.
  QS.CANONICAL = ['KSE', 'KSE 선편', 'KSE LIGHT 항공', 'KSE LIGHT 선편', 'MIR REG'];

  // 선편 여부 — 유류할증 분기(항공만 가산)에 쓴다.
  QS.isSea = function (carrier) {
    return /선편/.test(QS.normCarrier(carrier));
  };

  // ── 배송사명 정규화 ─────────────────────────────────────────
  //  QSM API가 주는 표기(transcName)와 시트 표기가 제각각이다.
  //    'KSE(船便)' · 'KSE 선편' · 'kse선편' → 'KSE 선편'
  //  이 정규화가 없으면 요율표 매칭이 통째로 실패해 배대지비용이 0이 된다.
  //  무표기(항공/선편 언급 없음) = 항공.
  var RE_SEA   = /선편|船便|SEA|배편|선박/g;
  var RE_AIR   = /항공|航空|AIR/g;
  var RE_LIGHT = /LIGHT|라이트|ライト/g;
  var RE_REG   = /REGISTERED|REG|등기/g;

  QS.normCarrier = function (raw) {
    var t = String(raw == null ? '' : raw).toUpperCase();
    // 전각 영숫자 → 반각 (QSM이 'ＫＳＥ'로 주는 경우가 있음)
    t = t.replace(/[Ａ-Ｚ０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });

    var sea   = /선편|船便|SEA|배편|선박/.test(t);
    var light = /LIGHT|라이트|ライト/.test(t);

    // 알려진 토큰을 다 걷어낸 뒤 남는 게 있으면 = 요율표에 없는 파생 상품.
    // 'MIR ECO'를 MIR REG로, 'KSE 무슨무슨'을 KSE로 뭉개면 조용히 틀린 요율이
    // 적용된다. 그런 건 ''(미지)로 돌려보내 경고로 드러나게 한다.
    function leftover(t, brandRe) {
      return t.replace(brandRe, '')
              .replace(RE_LIGHT, '').replace(RE_SEA, '').replace(RE_AIR, '').replace(RE_REG, '')
              .replace(/[^A-Z가-힣]/g, '');
    }

    if (/MIR|미르/.test(t)) {
      // 공식 요율표의 MIR 상품은 REG 하나뿐 (선편·ECO 없음).
      if (sea || light) return '';
      return leftover(t, /MIR|미르/g) === '' ? 'MIR REG' : '';
    }
    if (/KSE|케이에스이/.test(t)) {
      if (leftover(t, /KSE|케이에스이/g) !== '') return '';
      if (light) return sea ? 'KSE LIGHT 선편' : 'KSE LIGHT 항공';
      return sea ? 'KSE 선편' : 'KSE';   // 무표기 = 항공
    }
    return '';   // 미지 배송사 → 조회 시 ok:false
  };

  // ── 요율표 (무게상한kg, 요금¥) 오름차순 ──────────────────────
  //  ⚠️ KSE 20.5 / 29 / 29.5kg 구간은 공식표 원본에서 직전 구간보다 요금이 낮다
  //     (20.0=4820 → 20.5=4195). 원본 그대로 유지한다. 임의 보정 금지.
  QS.RATES = {
    'KSE': [
      [0.10, 490], [0.25, 560], [0.50, 620], [0.75, 700],
      [1.00, 750], [1.25, 780], [1.50, 830], [1.75, 880],
      [2.00, 940], [2.50, 1090], [3.00, 1197], [3.50, 1302],
      [4.00, 1402], [4.50, 1498], [5.00, 1597], [5.50, 1806],
      [6.00, 1906], [6.50, 2003], [7.00, 2099], [7.50, 2195],
      [8.00, 2291], [8.50, 2397], [9.00, 2494], [9.50, 2590],
      [10.00, 2684], [10.50, 2965], [11.00, 3061], [11.50, 3164],
      [12.00, 3264], [12.50, 3360], [13.00, 3456], [13.50, 3552],
      [14.00, 3652], [14.50, 3748], [15.00, 3845], [15.50, 3941],
      [16.00, 4037], [16.50, 4143], [17.00, 4239], [17.50, 4335],
      [18.00, 4432], [18.50, 4532], [19.00, 4628], [19.50, 4724],
      [20.00, 4820], [20.50, 4195], [21.00, 5290], [21.50, 5393],
      [22.00, 5489], [22.50, 5585], [23.00, 5685], [23.50, 5781],
      [24.00, 5878], [24.50, 5974], [25.00, 6074], [25.50, 6170],
      [26.00, 6266], [26.50, 6368], [27.00, 6468], [27.50, 6565],
      [28.00, 6661], [28.50, 6916], [29.00, 6857], [29.50, 6553],
      [30.00, 7049],
    ],
    'KSE 선편': [
      [0.10, 450], [0.25, 525], [0.50, 590], [0.75, 680],
      [1.00, 720], [1.25, 760], [1.50, 810], [1.75, 860],
      [2.00, 910], [2.50, 950], [3.00, 1020], [3.50, 1110],
      [4.00, 1170], [4.50, 1230], [5.00, 1340], [5.50, 1460],
      [6.00, 1530], [6.50, 1610], [7.00, 1680], [7.50, 1760],
      [8.00, 1830], [8.50, 1900], [9.00, 1980], [9.50, 2040],
      [10.00, 2120], [10.50, 2190], [11.00, 2270], [11.50, 2340],
      [12.00, 2420], [12.50, 2490], [13.00, 2560], [13.50, 2640],
      [14.00, 2720], [14.50, 2780], [15.00, 2860], [15.50, 2940],
      [16.00, 3020], [16.50, 3110], [17.00, 3180], [17.50, 3260],
      [18.00, 3350], [18.50, 3430], [19.00, 3510], [19.50, 3600],
      [20.00, 3680], [20.50, 3760], [21.00, 3830], [21.50, 3930],
      [22.00, 3980], [22.50, 4050], [23.00, 4120], [23.50, 4270],
      [24.00, 4300], [24.50, 4330], [25.00, 4400], [25.50, 4460],
      [26.00, 4550], [26.50, 4630], [27.00, 4700], [27.50, 4770],
      [28.00, 4840], [28.50, 4910], [29.00, 4960], [29.50, 4980],
      [30.00, 5090],
    ],
    // KSE LIGHT는 소형 전용 — 상한 1kg. 초과 시 ok:false(OVER_MAX)가 정상.
    'KSE LIGHT 항공': [
      [0.10, 350], [0.25, 400], [0.50, 460], [0.75, 490],
      [1.00, 530],
    ],
    'KSE LIGHT 선편': [
      [0.10, 350], [0.25, 400], [0.50, 460], [0.75, 490],
      [1.00, 530],
    ],
    'MIR REG': [
      [0.10, 465], [0.30, 530], [0.50, 600], [0.70, 650],
      [1.00, 702], [1.50, 810], [2.00, 905], [2.50, 1055],
      [3.00, 1165], [3.50, 1285], [4.00, 1390], [4.50, 1490],
      [5.00, 1588], [5.50, 1819], [6.00, 1920], [6.50, 2021],
      [7.00, 2122], [7.50, 2223], [8.00, 2324], [8.50, 2425],
      [9.00, 2526], [9.50, 2627], [10.00, 2728],
    ],
  };

  // ── 계약단가 override ────────────────────────────────────────
  //  루모라 실제 계약단가는 공식 요율표보다 싸다. CSV로 올린 계약단가가 있으면
  //  그 배송사에 한해 공식표 대신 쓴다. 없으면 공식표(= 보수적 상한).
  //  ★ 단위는 항상 ¥(JPY). 원화 CSV를 넣지 말 것 — 환산은 정본 환율이 담당한다.
  //  (전체 계약단가 UI는 별건 TODO. 여기서는 조회 계층만 둔다.)
  QS.OVERRIDE = {};

  QS.setOverride = function (map) {
    QS.OVERRIDE = {};
    Object.keys(map || {}).forEach(function (k) {
      var canon = QS.normCarrier(k);
      if (!canon) return;   // 정본 배송사 5종이 아니면 무시
      var rows = (map[k] || [])
        .map(function (r) { return [parseFloat(r[0]), parseFloat(r[1])]; })
        .filter(function (r) { return isFinite(r[0]) && isFinite(r[1]) && r[0] > 0 && r[1] > 0; })
        .sort(function (a, b) { return a[0] - b[0]; });
      if (rows.length) QS.OVERRIDE[canon] = rows;
    });
    return Object.keys(QS.OVERRIDE);
  };

  QS.clearOverride = function () { QS.OVERRIDE = {}; };

  // ── 요율 조회 ────────────────────────────────────────────────
  //  반환: { ok, jpy, carrier, kgLimit?, source, reason? }
  //    source = 'contract'(계약단가 CSV) | 'official'(공식 요율표)
  //    reason = UNKNOWN_CARRIER | NO_WEIGHT | OVER_MAX
  //  ok:false면 jpy는 항상 0. 호출부는 0을 "무료"가 아니라 "미산출"로 다뤄야 한다.
  QS.rateJpy = function (carrier, weightKg) {
    var canon = QS.normCarrier(carrier);
    if (!canon) {
      return { ok: false, jpy: 0, carrier: String(carrier || ''), reason: 'UNKNOWN_CARRIER' };
    }
    var contract = QS.OVERRIDE[canon];
    var table = contract || QS.RATES[canon];
    var source = contract ? 'contract' : 'official';
    var w = parseFloat(weightKg);
    if (!isFinite(w) || w <= 0) {
      return { ok: false, jpy: 0, carrier: canon, source: source, reason: 'NO_WEIGHT' };
    }
    for (var i = 0; i < table.length; i++) {
      if (w <= table[i][0]) {
        return { ok: true, jpy: table[i][1], carrier: canon, kgLimit: table[i][0], source: source };
      }
    }
    return {
      ok: false, jpy: 0, carrier: canon, source: source, reason: 'OVER_MAX',
      maxKg: table[table.length - 1][0],
    };
  };

  // 사람이 읽는 실패 사유 — UI 경고 툴팁용.
  QS.reasonText = function (res) {
    if (!res || res.ok) return '';
    if (res.reason === 'UNKNOWN_CARRIER') {
      return '배송사 "' + res.carrier + '"는 요율표에 없습니다 (' + QS.CANONICAL.join(' / ') + ')';
    }
    if (res.reason === 'NO_WEIGHT')  return '무게가 없어 배대지비용을 산출할 수 없습니다';
    if (res.reason === 'OVER_MAX')   return res.carrier + ' 요율표 상한(' + res.maxKg + 'kg) 초과';
    return '배대지비용 산출 실패';
  };

})(typeof globalThis !== 'undefined' ? globalThis : this);
