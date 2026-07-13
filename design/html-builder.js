// ════════════════════════════════════════════════════════════════
//  design/html-builder.js — 큐텐 상세페이지 HTML 생성 + 세트 디자인 UI 배선
// ════════════════════════════════════════════════════════════════
//  · 출력: 단일 <div> 프래그먼트, 전부 인라인 스타일.
//    <html>/<head>/<body>/<style>/<script> 등 금지 태그 절대 삽입 금지.
//  · 출력 전 QD.validateNoForbiddenTags() 로 금지 태그 검증.
//  · 섹션 순서: ①고민 ②해결방법+TIP ③성분(제품별 카드 2개) ④리뷰 4개
//              ⑤세트내용·사용법·배송 ⑥푸터
//  · 이미지 삽입: base64 인라인 금지 → canvas → uploadImageHosted(Drive→imgbb)
//    → drive.google.com/thumbnail?id=... URL 을 <img src> 로 삽입.
//  · 텍스트: 약사법 필터(_applyYakujiFilter) 존재 시 통과 — 기존 정제 규칙 재사용.
//
//  전역 재사용(popup.js): uploadImageHosted, toast, _applyYakujiFilter(선택),
//    removeBgWithFallback(모듈 경유). 마지막 로드 파일이므로 UI 배선도 여기서.
// ════════════════════════════════════════════════════════════════

/* global uploadImageHosted, toast */

window.QD = window.QD || {};

(function (QD) {
  'use strict';

  // ── 금지 태그 (큐텐 ItemDescription 프래그먼트 규칙) ──
  QD.FORBIDDEN_TAGS = ['html', 'head', 'body', 'style', 'script', 'link', 'meta', 'title', 'iframe', 'base', 'form'];

  // 출력 전 금지 태그 검증
  QD.validateNoForbiddenTags = function (html) {
    const found = [];
    for (const tag of QD.FORBIDDEN_TAGS) {
      const re = new RegExp('<\\s*' + tag + '(\\s|>|/)', 'i');
      if (re.test(html)) found.push(tag);
    }
    return { ok: found.length === 0, found };
  };

  // ── 텍스트 안전 처리 ──────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  // 약사법 필터가 있으면 통과 후 이스케이프 (기존 규칙과 충돌 방지)
  function safeText(s) {
    let t = String(s == null ? '' : s);
    if (typeof _applyYakujiFilter === 'function') {
      try { t = _applyYakujiFilter(t); } catch (_) {}
    }
    return esc(t);
  }
  QD.safeText = safeText;

  // ── HTML 콘텐츠 config 기본값 ─────────────────────
  QD.HTML_CONFIG = {
    concernsTitle: 'こんなお悩みありませんか？',
    concerns: ['乾燥がつづく肌', 'ごわつく手ざわり', 'メイクのり低下', 'くすみ感が気になる'],
    solutionTitle: '2つのアイテムでまるごとケア',
    solutionBody: '毎日のスキンケアを、シンプルにアップデート。',
    tip: 'TIP：朝晩の2回、やさしくなじませるのがおすすめです。',
    ingredientsTitle: '厳選成分',
    productCards: [
      { name: 'アイテム A', desc: '成分の特長をここに記載します。' },
      { name: 'アイテム B', desc: '成分の特長をここに記載します。' },
    ],
    reviewsTitle: 'ご購入者さまの声',
    reviews: [
      { star: 5, body: '使い心地がとても良かったです。', nick: 'A***' },
      { star: 5, body: 'セットでお得に試せました。', nick: 'K***' },
      { star: 4, body: 'リピートしたいと思います。', nick: 'M***' },
      { star: 5, body: '発送も丁寧で満足です。', nick: 'S***' },
    ],
    setTitle: 'セット内容・使い方・発送',
    setBody: '2点セットでお届けします。',
    usage: '洗顔後、適量をやさしくなじませてください。',
    shipping: '📦 日本国内より丁寧に発送いたします。',
    footer: 'ご不明な点は QSM メッセージよりお気軽にお問い合わせください。',
  };

  const C = {
    brown: '#4a3c28', brownSub: '#7a6a52', gold: '#b98d4f', goldSoft: '#a98a5b',
    bg: '#fbf6ec', card: '#ffffff', border: '#ece0cb',
  };

  const IMG = (url) => url
    ? `<img src="${esc(url)}" style="display:block;width:100%;max-width:860px;margin:14px auto;border-radius:10px" alt="">`
    : '';

  const sectionTitle = (t) =>
    `<div style="text-align:center;font-size:26px;font-weight:800;color:${C.brown};margin:34px 0 18px;letter-spacing:1px">${safeText(t)}</div>`;

  // ── 큐텐 HTML 프래그먼트 생성 ─────────────────────
  //  config: HTML_CONFIG 부분 오버라이드
  //  imageUrls: { thumb, hero, concerns, steps, ingredients, set } (호스팅 URL, 부분 가능)
  QD.buildQoo10Html = function (config, imageUrls) {
    const cfg = Object.assign({}, QD.HTML_CONFIG, config || {});
    const u = imageUrls || {};
    const parts = [];

    parts.push(`<div style="max-width:860px;margin:0 auto;padding:8px;background:${C.bg};font-family:'Noto Sans JP',sans-serif;color:${C.brown}">`);

    // (상단) hero 이미지
    parts.push(IMG(u.hero));

    // ① 고민
    parts.push(sectionTitle(cfg.concernsTitle));
    parts.push(IMG(u.concerns));
    if (!u.concerns) {
      parts.push('<div style="max-width:700px;margin:0 auto">');
      cfg.concerns.slice(0, 4).forEach(item => {
        parts.push(`<div style="background:${C.card};border:1px solid ${C.border};border-radius:14px;padding:16px 20px;margin:12px 0;font-size:18px;font-weight:600;color:${C.brown}">✓ ${safeText(item)}</div>`);
      });
      parts.push('</div>');
    }

    // ② 해결방법 + TIP 박스
    parts.push(sectionTitle(cfg.solutionTitle));
    parts.push(`<div style="text-align:center;font-size:17px;color:${C.brownSub};line-height:1.9;margin:0 auto 8px;max-width:700px">${safeText(cfg.solutionBody)}</div>`);
    parts.push(IMG(u.steps));
    parts.push(`<div style="background:#fff7e8;border:1px solid ${C.gold};border-radius:12px;padding:14px 20px;margin:16px auto;max-width:700px;font-size:15px;color:${C.goldSoft};font-weight:700">💡 ${safeText(cfg.tip)}</div>`);

    // ③ 성분 (제품별 카드 2개)
    parts.push(sectionTitle(cfg.ingredientsTitle));
    parts.push(IMG(u.ingredients));
    parts.push('<div style="display:table;width:100%;max-width:760px;margin:0 auto;border-spacing:14px">');
    cfg.productCards.slice(0, 2).forEach(pc => {
      parts.push(`<div style="display:table-cell;width:50%;background:${C.card};border:1px solid ${C.border};border-radius:16px;padding:20px;vertical-align:top">
        <div style="font-size:20px;font-weight:800;color:${C.gold};margin-bottom:8px">${safeText(pc.name)}</div>
        <div style="font-size:15px;color:${C.brownSub};line-height:1.8">${safeText(pc.desc)}</div>
      </div>`);
    });
    parts.push('</div>');

    // ④ 리뷰 4개
    parts.push(sectionTitle(cfg.reviewsTitle));
    parts.push('<div style="max-width:760px;margin:0 auto">');
    cfg.reviews.slice(0, 4).forEach(rv => {
      const stars = '★'.repeat(Math.max(0, Math.min(5, rv.star || 5)));
      parts.push(`<div style="background:${C.card};border:1px solid ${C.border};border-radius:14px;padding:16px 20px;margin:12px 0">
        <div style="color:${C.gold};font-size:16px;margin-bottom:6px">${stars} <span style="color:${C.brownSub};font-size:13px;margin-left:8px">${safeText(rv.nick)}</span></div>
        <div style="font-size:15px;color:${C.brown};line-height:1.7">${safeText(rv.body)}</div>
      </div>`);
    });
    parts.push('</div>');

    // ⑤ 세트내용 · 사용법 · 배송
    parts.push(sectionTitle(cfg.setTitle));
    parts.push(IMG(u.set));
    parts.push(`<div style="max-width:700px;margin:0 auto;font-size:16px;color:${C.brown};line-height:1.9">
      <div style="margin:8px 0">🎁 ${safeText(cfg.setBody)}</div>
      <div style="margin:8px 0">🧴 ${safeText(cfg.usage)}</div>
      <div style="margin:8px 0;color:${C.brownSub}">${safeText(cfg.shipping)}</div>
    </div>`);

    // ⑥ 푸터
    parts.push(`<div style="text-align:center;font-size:13px;color:${C.brownSub};border-top:1px solid ${C.border};margin-top:30px;padding-top:18px;line-height:1.8">${safeText(cfg.footer)}</div>`);

    parts.push('</div>');

    const html = parts.join('\n');
    // 출력 전 금지 태그 검증
    const check = QD.validateNoForbiddenTags(html);
    if (!check.ok) throw new Error('금지 태그 감지: ' + check.found.join(', '));
    return html;
  };

  // ── 캔버스들을 호스팅 URL로 업로드 (Drive→imgbb 폴백 재사용) ──
  //  canvasMap: { hero: canvas, concerns: canvas, ... }
  //  반환: { hero: url, ... }
  QD.uploadDesignCanvases = async function (canvasMap, sellerCode, onProgress) {
    const out = {};
    const keys = Object.keys(canvasMap).filter(k => canvasMap[k]);
    let i = 0;
    for (const key of keys) {
      i++;
      onProgress && onProgress(`이미지 업로드 ${i}/${keys.length} (${key})`);
      const fileName = `set_${key}_${sellerCode || Date.now()}.jpg`;
      const res = await uploadImageHosted(canvasMap[key], fileName, 'design');
      out[key] = res.hotlinkUrl || res.url || res.directUrl || '';
    }
    return out;
  };

  // ════════════════════════════════════════════════
  //  🎛️ 세트 디자인 UI 배선 (양쪽 HTML 공용 · 마지막 로드)
  // ════════════════════════════════════════════════
  function $(id) { return document.getElementById(id); }

  function readCopyConfig() {
    const v = (id) => ($(id)?.value || '').trim();
    const thumb = {};
    if (v('qdBrand')) thumb.brand = { ...QD.THUMB_CONFIG.brand, text: v('qdBrand') };
    if (v('qdCopy1') || v('qdCopy2')) {
      thumb.copy = { ...QD.THUMB_CONFIG.copy };
      if (v('qdCopy1')) thumb.copy.line1 = v('qdCopy1');
      thumb.copy.line2 = v('qdCopy2');
    }
    if (v('qdCapacity')) thumb.capacity = { ...QD.THUMB_CONFIG.capacity, text: v('qdCapacity') };
    return { thumb };
  }

  async function onUpload(slot, file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const dataUrl = ev.target.result;
      if (slot === 'A') { QD.state.imgA = dataUrl; QD.state.nukiA = null; }
      else { QD.state.imgB = dataUrl; QD.state.nukiB = null; }
      const prev = $(slot === 'A' ? 'qdPrevA' : 'qdPrevB');
      if (prev) { prev.src = dataUrl; prev.style.display = 'block'; }
    };
    reader.readAsDataURL(file);
  }

  async function onRemoveBg() {
    if (!QD.state.imgA && !QD.state.imgB) { toast('이미지를 먼저 업로드하세요', 'err'); return; }
    const status = $('qdBgStatus');
    const setMsg = m => { if (status) status.textContent = m; };
    try {
      setMsg('배경 제거 중... (A)');
      if (QD.state.imgA) {
        const a = await QD.removeAndCrop('A', setMsg);
        const p = $('qdPrevA'); if (p) p.src = a;
      }
      setMsg('배경 제거 중... (B)');
      if (QD.state.imgB) {
        const b = await QD.removeAndCrop('B', setMsg);
        const p = $('qdPrevB'); if (p) p.src = b;
      }
      setMsg('✅ 배경 제거 완료');
      toast('✨ 배경 제거 완료!', 'ok');
    } catch (e) {
      setMsg('❌ ' + (e.message || e));
      toast('배경 제거 실패: ' + (e.message || e), 'err');
    }
  }

  function showResultCanvas(canvas, label, kind) {
    const wrap = $('qdResult');
    if (!wrap) return;
    const item = document.createElement('div');
    if (kind) item.dataset.kind = kind;
    item.style.cssText = 'display:inline-block;margin:6px;text-align:center;vertical-align:top';
    canvas.style.cssText = 'width:180px;border:1px solid var(--border);border-radius:8px;display:block';
    const cap = document.createElement('div');
    cap.textContent = label;
    cap.style.cssText = 'font-size:10px;color:var(--text2);margin-top:3px';
    const dl = document.createElement('button');
    dl.textContent = '⬇️';
    dl.className = 'btn btn-xs btn-ghost';
    dl.addEventListener('click', () => {
      const a = document.createElement('a');
      a.download = `${label}.png`; a.href = canvas.toDataURL('image/png'); a.click();
    });
    item.appendChild(canvas); item.appendChild(cap); item.appendChild(dl);
    wrap.appendChild(item);
  }

  async function onGenThumb() {
    if (!QD.state.imgA && !QD.state.imgB) { toast('이미지를 먼저 업로드하세요', 'err'); return; }
    try {
      const { thumb } = readCopyConfig();
      const canvas = await QD.renderThumbnail(thumb);
      QD._lastThumb = canvas;
      const wrap = $('qdResult'); if (wrap) wrap.querySelectorAll('[data-kind="thumb"]').forEach(n => n.remove());
      showResultCanvas(canvas, 'thumbnail_800', 'thumb');
      toast('🖼️ 썸네일 생성 완료!', 'ok');
    } catch (e) {
      toast('썸네일 생성 실패: ' + (e.message || e), 'err');
    }
  }

  async function onGenSections() {
    if (!QD.state.imgA && !QD.state.imgB) { toast('이미지를 먼저 업로드하세요', 'err'); return; }
    try {
      const wrap = $('qdResult'); if (wrap) wrap.querySelectorAll('[data-kind="section"]').forEach(n => n.remove());
      const sections = await QD.renderAllSections({});
      QD._lastSections = {};
      sections.forEach(s => { QD._lastSections[s.type] = s.canvas; showResultCanvas(s.canvas, s.type, 'section'); });
      toast('🖼️ 섹션 이미지 5종 생성 완료!', 'ok');
    } catch (e) {
      toast('섹션 이미지 생성 실패: ' + (e.message || e), 'err');
    }
  }

  async function onCopyHtml() {
    try {
      const status = $('qdHtmlStatus');
      const setMsg = m => { if (status) status.textContent = m; };
      // 섹션 이미지가 있으면 업로드 후 URL 삽입, 없으면 텍스트만
      let imageUrls = {};
      const canvasMap = {};
      if (QD._lastThumb) canvasMap.thumb = QD._lastThumb;
      if (QD._lastSections) Object.assign(canvasMap, QD._lastSections);
      if (Object.keys(canvasMap).length) {
        setMsg('이미지 업로드 중...');
        imageUrls = await QD.uploadDesignCanvases(canvasMap, ($('qdBrand')?.value || 'set'), setMsg);
      }
      const html = QD.buildQoo10Html({}, imageUrls);
      await navigator.clipboard.writeText(html);
      setMsg('✅ HTML 복사됨 (' + html.length + '자)');
      toast('📋 큐텐 HTML 복사 완료!', 'ok');
    } catch (e) {
      const status = $('qdHtmlStatus'); if (status) status.textContent = '❌ ' + (e.message || e);
      toast('HTML 복사 실패: ' + (e.message || e), 'err');
    }
  }

  function bindSetDesignUI() {
    if (QD._uiBound) return;
    // 앵커가 없으면(다른 화면) 조용히 skip — 양쪽 HTML 공용이라 존재 여부로 가드
    if (!$('qdImgA') && !$('qdGenThumb')) return;
    QD._uiBound = true;

    $('qdImgA')?.addEventListener('change', e => onUpload('A', e.target.files?.[0]));
    $('qdImgB')?.addEventListener('change', e => onUpload('B', e.target.files?.[0]));
    $('qdRemoveBg')?.addEventListener('click', onRemoveBg);
    $('qdGenThumb')?.addEventListener('click', onGenThumb);
    $('qdGenSections')?.addEventListener('click', onGenSections);
    $('qdCopyHtml')?.addEventListener('click', onCopyHtml);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindSetDesignUI);
  } else {
    bindSetDesignUI();
  }
  QD.bindSetDesignUI = bindSetDesignUI;

})(window.QD);
