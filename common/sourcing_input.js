/* ══════════════════════════════════════════════════════════════════════════
   common/sourcing_input.js — 소싱가 입력 + 즉시 QM 재계산 컴포넌트 (QSI)

   ★ 독립 컴포넌트인 이유: 1-1b(마진계산불가 정리)와 CSV 대량 리스팅 AI 기획이
     **같은 입력 UI를 공유**한다. 한쪽 화면에 박아 두면 다른 쪽에서 복제하게 되고,
     복제된 순간 마진 계산이 갈라진다(이 프로젝트에서 요율표·환율로 이미 겪은 일).

   ★ 계산은 전부 정본에 위임한다 — 여기서 수식을 다시 쓰지 말 것.
       QM.totalCostKrw / QM.vatRefundKrw   (common/margin.js)
       QS.rateJpy / QS.normCarrier         (common/ship_rates.js)
       QC.costRate / QC.exchangeRate / QC.feeRatePct / QC.fuelSurchargeKrw
                                           (common/ship_config.js — 시트가 SSOT)

   ⚠️⚠️ 배대지 유류할증 이중계상 주의 — 이 컴포넌트의 핵심 분기다.
     · ship.mode='known'  : Items 시트에 있는 상품. 시트 I열(배대지비용₩)에 **유류할증이
       이미 포함**돼 있다. 그래서 fuelSurchargeKrw = 0 으로 둔다. 여기서 또 더하면 이중계상.
     · ship.mode='derive' : Items에 없는 상품. 배송사·무게로 요율표에서 직접 뽑으므로
       유류할증이 **안 들어가 있다** → QC.fuelSurchargeKrw로 따로 더해야 한다.
     둘을 섞으면 유류할증이 두 번 붙거나 통째로 빠진다.

   ⚠️ 계산 보류 원칙: 요율 매칭 실패·유류할증 단가 미캐시면 **0으로 때우지 않고 blocked**로
     돌려준다. 0을 쓰면 마진이 과대 표시되고, 그 숫자로 가격을 다시 매기면 손해가 확정된다.
   ══════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var QSI = {};

  function _n(v, d) { return (v != null && isFinite(+v)) ? +v : (d || 0); }
  function _esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function _krw(v) { return (Math.round(v) || 0).toLocaleString('ko-KR') + '원'; }

  /** 배대지 ¥ → ₩ (원가환율 = 시트 ShipRates!F1). 매출환율(Config!B2)이 아니다. */
  QSI.shipJpyToKrw = function (jpy) {
    var v = _n(jpy);
    return v > 0 ? Math.round(v * root.QC.costRate()) : 0;
  };

  /**
   * 순수 계산 — DOM 없이도 쓸 수 있다(대량 처리·테스트용).
   * @param p {
   *   sourcePriceKrw, custShipJpy, feeRatePct,
   *   costInputs: {domesticShipKrw, packCostKrw, packAgentCostKrw, exportDeclCostKrw},
   *   ship: {mode:'known', shipFeeJpy} | {mode:'derive', carrier, weightKg},
   *   settleAmtJpy: number|null   // 있으면 마진까지 산출(실정산 기준)
   * }
   * @returns { ok, blocked?, reason?, costKrw, shipKrw, fscKrw, marginKrw, marginPct }
   */
  QSI.calc = function (p) {
    var QM = root.QM, QS = root.QS, QC = root.QC;
    if (!QM || !QS || !QC) return { ok: false, blocked: true, reason: '정본 모듈(QM/QS/QC) 미로드' };

    var src = _n(p.sourcePriceKrw);
    if (!(src > 0)) return { ok: false, blocked: true, reason: '소싱가를 입력하세요' };

    var shipKrw = 0, fscKrw = 0;
    var ship = p.ship || {};
    if (ship.mode === 'known') {
      // 시트 I열 유래 — 유류할증이 이미 녹아 있다. 따로 더하지 않는다.
      shipKrw = QSI.shipJpyToKrw(ship.shipFeeJpy);
      fscKrw = 0;
    } else {
      var carrier = QS.normCarrier(ship.carrier || '');
      var w = _n(ship.weightKg);
      if (!carrier) return { ok: false, blocked: true, reason: '배송사를 선택하세요 (정본 배송사 정보 없음)' };
      if (!(w > 0)) return { ok: false, blocked: true, reason: '무게를 입력하세요' };
      var r = QS.rateJpy(carrier, w);
      if (!r.ok) return { ok: false, blocked: true, reason: QS.reasonText(r) };
      shipKrw = Math.round(r.jpy * QC.costRate());
      var f = QC.fuelSurchargeKrw(carrier, w);
      if (!f.ok) return { ok: false, blocked: true, reason: f.reason };   // 0으로 때우지 않는다
      fscKrw = f.amount;
    }

    var ci = p.costInputs || {};
    var s = QM.normalize({
      sourcePriceKrw:    src,
      domesticShipKrw:   ci.domesticShipKrw,
      packCostKrw:       ci.packCostKrw,
      packAgentCostKrw:  ci.packAgentCostKrw,
      exportDeclCostKrw: ci.exportDeclCostKrw,
      intlShipKrw:       shipKrw,
      fuelSurchargeKrw:  fscKrw,
      custShipJpy:       _n(p.custShipJpy),
      exchangeRate:      QC.exchangeRate(),
      feeRatePct:        _n(p.feeRatePct, QC.feeRatePct()),
    });

    var costKrw = Math.round(QM.totalCostKrw(s));
    var out = { ok: true, costKrw: costKrw, shipKrw: shipKrw, fscKrw: fscKrw, marginKrw: null, marginPct: null };
    if (p.settleAmtJpy != null) {
      // 정산 기준 마진 = 실정산₩ + 부가세환급 − 총원가. (판매가 역산이 아니라 **실현 정산액** 기준)
      out.marginKrw = Math.round(_n(p.settleAmtJpy) * QC.exchangeRate() + QM.vatRefundKrw(s) - costKrw);
      out.marginPct = costKrw > 0 ? Math.round(out.marginKrw / costKrw * 1000) / 10 : null;   // 분모 = 총원가(정본 규칙)
    }
    return out;
  };

  /**
   * DOM 컴포넌트 생성.
   * @param container  주입할 엘리먼트
   * @param opts {
   *   need: {weight:bool, carrier:bool},   // Items에 없는 상품이면 둘 다 true
   *   initial: {sourcePriceKrw, weightKg, carrier},
   *   ship, settleAmtJpy, custShipJpy, feeRatePct, costInputs,   // QSI.calc와 동일
   *   compact: bool,
   *   onChange: fn(state)
   * }
   * @returns { el, getState, refresh, destroy }
   */
  QSI.create = function (container, opts) {
    opts = opts || {};
    var need = opts.need || {};
    var init = opts.initial || {};
    var QS = root.QS;

    var wrap = document.createElement('div');
    wrap.className = 'qsi-wrap';
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;'
      + (opts.compact ? '' : 'padding:8px;background:var(--bg3);border:1px solid var(--border);border-radius:6px;');

    var inputCss = 'width:100%;padding:5px 7px;background:var(--bg2);border:1px solid var(--border);'
      + 'border-radius:4px;color:var(--text);font-size:12px';
    var labCss = 'font-size:10px;color:var(--text3);display:block;margin-bottom:2px';

    var carrierOpts = (QS && QS.CANONICAL ? QS.CANONICAL : [])
      .map(function (c) { return '<option value="' + _esc(c) + '"' + (init.carrier === c ? ' selected' : '') + '>' + _esc(c) + '</option>'; })
      .join('');

    wrap.innerHTML =
      '<div style="display:flex;gap:6px;flex-wrap:wrap">'
      + '<div style="flex:1;min-width:110px"><label style="' + labCss + '">소싱가(₩)</label>'
      + '<input type="number" class="qsi-src" min="0" step="100" value="' + (_n(init.sourcePriceKrw) || '') + '" placeholder="예: 12000" style="' + inputCss + '"></div>'
      + (need.weight ? '<div style="flex:1;min-width:80px"><label style="' + labCss + '">무게(kg)</label>'
        + '<input type="number" class="qsi-w" min="0" step="0.1" value="' + (_n(init.weightKg) || '') + '" placeholder="1" style="' + inputCss + '"></div>' : '')
      + (need.carrier ? '<div style="flex:1;min-width:120px"><label style="' + labCss + '">배송사</label>'
        + '<select class="qsi-carrier" style="' + inputCss + '"><option value="">선택…</option>' + carrierOpts + '</select></div>' : '')
      + '</div>'
      + '<div class="qsi-out" style="font-size:11px;line-height:1.6"></div>';

    container.appendChild(wrap);

    var elSrc = wrap.querySelector('.qsi-src');
    var elW = wrap.querySelector('.qsi-w');
    var elC = wrap.querySelector('.qsi-carrier');
    var elOut = wrap.querySelector('.qsi-out');
    var state = { ok: false };

    function build() {
      var ship;
      if (need.carrier || need.weight) {
        ship = { mode: 'derive', carrier: elC ? elC.value : (init.carrier || ''), weightKg: elW ? elW.value : init.weightKg };
      } else {
        ship = opts.ship || { mode: 'known', shipFeeJpy: 0 };
      }
      return {
        sourcePriceKrw: _n(elSrc.value),
        custShipJpy: opts.custShipJpy,
        feeRatePct: opts.feeRatePct,
        costInputs: typeof opts.costInputs === 'function' ? opts.costInputs() : (opts.costInputs || {}),
        ship: ship,
        settleAmtJpy: opts.settleAmtJpy,
      };
    }

    function refresh() {
      var p = build();
      var r = QSI.calc(p);
      state = {
        ok: r.ok,
        reason: r.reason || '',
        sourcePriceKrw: p.sourcePriceKrw,
        weightKg: elW ? _n(elW.value) : _n(init.weightKg),
        carrier: elC ? elC.value : (init.carrier || ''),
        calc: r,
      };
      if (!r.ok) {
        // 계산 보류는 조용히 넘기지 않는다 — 왜 못 하는지 그대로 보여준다.
        elOut.innerHTML = '<span style="color:var(--orange)">⚠ ' + _esc(r.reason) + '</span>';
      } else {
        var mHtml = '';
        if (r.marginKrw != null) {
          var neg = r.marginKrw < 0;
          mHtml = ' · 마진 <b style="color:' + (neg ? 'var(--red)' : 'var(--green)') + '">'
            + _krw(r.marginKrw) + ' (' + r.marginPct + '%)</b>';
        }
        elOut.innerHTML = '<span style="color:var(--text2)">총원가 <b style="color:var(--text)">' + _krw(r.costKrw) + '</b>'
          + '<span style="color:var(--text3)"> (배대지 ' + _krw(r.shipKrw)
          + (r.fscKrw ? ' + 유류 ' + _krw(r.fscKrw) : '') + ')</span>' + mHtml + '</span>';
      }
      if (typeof opts.onChange === 'function') opts.onChange(state);
      return state;
    }

    [elSrc, elW, elC].forEach(function (el) {
      if (!el) return;
      el.addEventListener('input', refresh);
      el.addEventListener('change', refresh);
    });
    refresh();

    return {
      el: wrap,
      getState: function () { return state; },
      refresh: refresh,
      destroy: function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); },
    };
  };

  root.QSI = QSI;
})(typeof window !== 'undefined' ? window : globalThis);
