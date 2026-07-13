// ════════════════════════════════════════════════════════════════
//  design/sections.js — 상세페이지 섹션 이미지 5종 (폭 860px)
// ════════════════════════════════════════════════════════════════
//  1) hero(640h)        : 좌측 카피 + 우측 제품 2점
//  2) concerns(560h)    : 체크리스트 카드 4개 (흰 카드 + 골드 체크 원)
//  3) steps(620h)       : STEP 1~3 카드 3열, 카드 안 제품 이미지
//  4) ingredients(600h) : 넘버링 01~04 성분 카드 4개
//  5) set(560h)         : 제품 2점 + 연결선 라벨 + 배송 문구
//
//  · 전 처리 클라이언트 Canvas. 제품 이미지는 QD.state 누끼 재사용.
//  · thumbnail.js(먼저 로드) 의 QD.roundRectPath / QD.FONT / loadImage 재사용.
// ════════════════════════════════════════════════════════════════

/* global loadImage */

window.QD = window.QD || {};

(function (QD) {
  'use strict';

  const W = 860;
  const FONT = QD.FONT || "'Noto Sans JP', sans-serif";

  // ── 섹션 config (문구/색상 교체 지점) ───────────────
  QD.SECTION_CONFIG = {
    palette: {
      bgTop: '#f7efe1', bgBottom: '#fbf6ec',
      brown: '#4a3c28', brownSub: '#7a6a52', gold: '#b98d4f', goldSoft: '#a98a5b',
      card: '#ffffff', cardBorder: '#ece0cb',
    },
    hero:    { h: 640, kicker: 'SPECIAL SET', title1: '2つの実力を', title2: '1つのセットで', desc: '毎日のケアを、\nもっとシンプルに。' },
    concerns:{ h: 560, title: 'こんなお悩みありませんか？',
               items: ['乾燥がつづく肌', 'ごわつく手ざわり', 'メイクのり低下', 'くすみ感が気になる'] },
    steps:   { h: 620, title: '使い方 STEP', steps: [
                 { n: 'STEP 1', label: '洗顔後すぐ' }, { n: 'STEP 2', label: 'なじませる' }, { n: 'STEP 3', label: 'やさしくケア' }] },
    ingredients:{ h: 600, title: '厳選成分', items: [
                 { no: '01', name: '成分A' }, { no: '02', name: '成分B' },
                 { no: '03', name: '成分C' }, { no: '04', name: '成分D' }] },
    set:     { h: 560, title: 'セット内容', labelA: 'アイテム A', labelB: 'アイテム B',
               shipping: '📦 日本国内より丁寧に発送いたします' },
  };

  // ── 공통 배경 ────────────────────────────────────
  function baseCanvas(h) {
    const c = document.createElement('canvas');
    c.width = W; c.height = h;
    const ctx = c.getContext('2d');
    const P = QD.SECTION_CONFIG.palette;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, P.bgTop); g.addColorStop(1, P.bgBottom);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, h);
    return { c, ctx };
  }

  function text(ctx, str, x, y, font, color, align = 'left') {
    ctx.font = `${font} ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(str, x, y);
  }

  function card(ctx, x, y, w, h, r = 18) {
    const P = QD.SECTION_CONFIG.palette;
    ctx.save();
    ctx.shadowColor = 'rgba(120,90,50,0.12)';
    ctx.shadowBlur = 16; ctx.shadowOffsetY = 6;
    ctx.fillStyle = P.card;
    QD.roundRectPath(ctx, x, y, w, h, r);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = P.cardBorder;
    ctx.lineWidth = 1.5;
    QD.roundRectPath(ctx, x, y, w, h, r);
    ctx.stroke();
  }

  // 제품 이미지를 지정 박스 안에 contain 배치
  function drawContained(ctx, img, bx, by, bw, bh) {
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const scale = Math.min(bw / iw, bh / ih);
    const w = iw * scale, h = ih * scale;
    ctx.drawImage(img, bx + (bw - w) / 2, by + (bh - h) / 2, w, h);
  }

  async function _imgs() {
    const P = { A: QD.state.nukiA || QD.state.imgA, B: QD.state.nukiB || QD.state.imgB };
    return {
      A: P.A ? await loadImage(P.A) : null,
      B: P.B ? await loadImage(P.B) : null,
    };
  }

  // ── 1) hero ──────────────────────────────────────
  QD.renderHero = async function (cfgIn) {
    const cfg = Object.assign({}, QD.SECTION_CONFIG.hero, cfgIn || {});
    const P = QD.SECTION_CONFIG.palette;
    const { c, ctx } = baseCanvas(cfg.h);
    const imgs = await _imgs();
    // 좌측 카피
    text(ctx, cfg.kicker, 60, 130, '700 20px', P.gold);
    text(ctx, cfg.title1, 60, 210, '900 52px', P.brown);
    text(ctx, cfg.title2, 60, 275, '900 52px', P.brown);
    (cfg.desc || '').split('\n').forEach((ln, i) => text(ctx, ln, 60, 350 + i * 40, '400 24px', P.brownSub));
    // 우측 제품 2점
    if (imgs.B) drawContained(ctx, imgs.B, 500, 150, 320, 420);
    if (imgs.A) drawContained(ctx, imgs.A, 440, 260, 240, 320);
    return c;
  };

  // ── 2) concerns ──────────────────────────────────
  QD.renderConcerns = async function (cfgIn) {
    const cfg = Object.assign({}, QD.SECTION_CONFIG.concerns, cfgIn || {});
    const P = QD.SECTION_CONFIG.palette;
    const { c, ctx } = baseCanvas(cfg.h);
    text(ctx, cfg.title, W / 2, 90, '800 34px', P.brown, 'center');
    const items = cfg.items.slice(0, 4);
    const cw = 700, cx = (W - cw) / 2, ch = 74, gap = 20, y0 = 150;
    items.forEach((label, i) => {
      const y = y0 + i * (ch + gap);
      card(ctx, cx, y, cw, ch, 16);
      // 골드 체크 원
      const ccx = cx + 44, ccy = y + ch / 2;
      ctx.fillStyle = P.gold;
      ctx.beginPath(); ctx.arc(ccx, ccy, 20, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ccx - 8, ccy); ctx.lineTo(ccx - 2, ccy + 7); ctx.lineTo(ccx + 9, ccy - 7);
      ctx.stroke();
      text(ctx, label, ccx + 40, ccy + 9, '600 26px', P.brown);
    });
    return c;
  };

  // ── 3) steps ─────────────────────────────────────
  QD.renderSteps = async function (cfgIn) {
    const cfg = Object.assign({}, QD.SECTION_CONFIG.steps, cfgIn || {});
    const P = QD.SECTION_CONFIG.palette;
    const { c, ctx } = baseCanvas(cfg.h);
    const imgs = await _imgs();
    text(ctx, cfg.title, W / 2, 90, '800 34px', P.brown, 'center');
    const steps = cfg.steps.slice(0, 3);
    const gap = 24, cw = (W - 60 * 2 - gap * 2) / 3, ch = 400, y = 150, x0 = 60;
    steps.forEach((st, i) => {
      const x = x0 + i * (cw + gap);
      card(ctx, x, y, cw, ch, 18);
      // 카드 안 제품 이미지 (A/B 교차 배치)
      const im = i % 2 === 0 ? (imgs.A || imgs.B) : (imgs.B || imgs.A);
      if (im) drawContained(ctx, im, x + 20, y + 60, cw - 40, ch - 160);
      text(ctx, st.n, x + cw / 2, y + 40, '800 22px', P.gold, 'center');
      text(ctx, st.label, x + cw / 2, y + ch - 34, '600 22px', P.brown, 'center');
    });
    return c;
  };

  // ── 4) ingredients ───────────────────────────────
  QD.renderIngredients = async function (cfgIn) {
    const cfg = Object.assign({}, QD.SECTION_CONFIG.ingredients, cfgIn || {});
    const P = QD.SECTION_CONFIG.palette;
    const { c, ctx } = baseCanvas(cfg.h);
    text(ctx, cfg.title, W / 2, 90, '800 34px', P.brown, 'center');
    const items = cfg.items.slice(0, 4);
    const gap = 20, cols = 2, cw = (W - 60 * 2 - gap) / cols, ch = 190, x0 = 60, y0 = 150;
    items.forEach((it, i) => {
      const cxx = x0 + (i % cols) * (cw + gap);
      const cyy = y0 + Math.floor(i / cols) * (ch + gap);
      card(ctx, cxx, cyy, cw, ch, 18);
      text(ctx, it.no, cxx + 28, cyy + 66, '900 44px', P.gold);
      // 넘버 밑줄
      ctx.strokeStyle = P.gold; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(cxx + 28, cyy + 84); ctx.lineTo(cxx + 78, cyy + 84); ctx.stroke();
      text(ctx, it.name, cxx + 28, cyy + 130, '700 26px', P.brown);
    });
    return c;
  };

  // ── 5) set ───────────────────────────────────────
  QD.renderSet = async function (cfgIn) {
    const cfg = Object.assign({}, QD.SECTION_CONFIG.set, cfgIn || {});
    const P = QD.SECTION_CONFIG.palette;
    const { c, ctx } = baseCanvas(cfg.h);
    const imgs = await _imgs();
    text(ctx, cfg.title, W / 2, 84, '800 34px', P.brown, 'center');
    // 제품 2점 + 연결선
    const boxY = 130, boxH = 260;
    if (imgs.A) drawContained(ctx, imgs.A, 120, boxY, 260, boxH);
    if (imgs.B) drawContained(ctx, imgs.B, 480, boxY, 260, boxH);
    // 연결선 + 라벨
    const midY = boxY + boxH / 2;
    ctx.strokeStyle = P.gold; ctx.lineWidth = 2; ctx.setLineDash([6, 6]);
    ctx.beginPath(); ctx.moveTo(380, midY); ctx.lineTo(480, midY); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = P.gold;
    ctx.beginPath(); ctx.arc(430, midY, 22, 0, Math.PI * 2); ctx.fill();
    text(ctx, '+', 430, midY + 12, '900 34px', '#fff', 'center');
    text(ctx, cfg.labelA, 250, boxY + boxH + 44, '700 24px', P.brown, 'center');
    text(ctx, cfg.labelB, 610, boxY + boxH + 44, '700 24px', P.brown, 'center');
    // 배송 문구
    text(ctx, cfg.shipping, W / 2, cfg.h - 44, '600 22px', P.brownSub, 'center');
    return c;
  };

  // ── 전체 렌더 ────────────────────────────────────
  //  config: { hero, concerns, steps, ingredients, set } 부분 오버라이드 가능.
  QD.renderAllSections = async function (config) {
    config = config || {};
    return [
      { type: 'hero',        canvas: await QD.renderHero(config.hero) },
      { type: 'concerns',    canvas: await QD.renderConcerns(config.concerns) },
      { type: 'steps',       canvas: await QD.renderSteps(config.steps) },
      { type: 'ingredients', canvas: await QD.renderIngredients(config.ingredients) },
      { type: 'set',         canvas: await QD.renderSet(config.set) },
    ];
  };

})(window.QD);
