// ════════════════════════════════════════════════════════════════
//  design/thumbnail.js — 큐텐 세트 썸네일 합성 (800×800)
// ════════════════════════════════════════════════════════════════
//  · "신규 템플릿 공존" 방침: 기존 doGenerateThumbImage / THUMB_TEMPLATES 는
//    그대로 두고, 고정 2제품 베이지 세트 디자인을 별도 QD 네임스페이스로 제공.
//  · 배경 제거는 신규 구현 금지 → popup.js 의 removeBgWithFallback() 재사용.
//    이 파일은 결과물 여백 크롭용 getBoundingBox / cropToContent 유틸만 신규 추가.
//  · 전 처리 클라이언트 Canvas API. base64 인라인 금지(업로드는 html-builder 경유).
//  · 폰트: 시스템 'Noto Sans JP' (번들 없음) + document.fonts.ready 대기.
//
//  전역 스코프 공유(classic script) — popup.js 뒤에 로드되어 아래 전역 재사용:
//    removeBgWithFallback, loadImage, urlToDataUrl, toast
// ════════════════════════════════════════════════════════════════

/* global removeBgWithFallback, loadImage, toast */

window.QD = window.QD || {};

(function (QD) {
  'use strict';

  // ── 세트 디자인 상태 ──────────────────────────────
  QD.state = {
    imgA: null,      // 좌측 제품 원본 dataURL
    imgB: null,      // 우측 제품 원본 dataURL
    nukiA: null,     // 좌측 누끼 결과 dataURL (배경제거+크롭)
    nukiB: null,     // 우측 누끼 결과 dataURL
  };

  // ── 폰트 상수 ─────────────────────────────────────
  QD.FONT = "'Noto Sans JP', sans-serif";

  // ════════════════════════════════════════════════
  //  🎨 썸네일 config (상품마다 카피/뱃지만 교체)
  // ════════════════════════════════════════════════
  QD.THUMB_CONFIG = {
    W: 800, H: 800,
    // 배경 수직 그라데이션
    bg: { top: '#f3e6d0', bottom: '#fbf6ec' },
    // 제품 뒤 소프트 글로우 (흰 타원 + blur)
    glow: { color: 'rgba(255,255,255,0.85)', blur: 60, rx: 300, ry: 250, cx: 400, cy: 430 },
    // 바닥 그림자 (반투명 갈색 타원 + blur)
    floorShadow: { color: 'rgba(90,60,30,0.28)', blur: 22, ry: 26 },
    // 제품 2점 배치
    floorY: 742,       // 바닥선
    productRight: { h: 460, cx: 512 },   // 우측 (큰 제품)
    productLeft:  { h: 335, cx: 292 },   // 좌측 (작은 제품)
    // 브랜드명 (골드, 자간 넓게)
    brand: { text: 'BRAND', color: '#a98a5b', font: '700 26px', y: 92, letterSpacing: 8 },
    // 메인 카피 2줄 (브라운, Black)
    copy: {
      color: '#4a3c28', font: '900 50px', lineH: 62,
      line1: 'メインコピー1', line2: 'メインコピー2', y1: 158, y2: 220,
    },
    // × 골드 원형 디바이더
    cross: { y: 300, r: 26, circleColor: '#b98d4f', xColor: '#ffffff',
             lineColor: 'rgba(169,138,91,0.5)', lineHalf: 150 },
    // 좌측 뱃지 3개 (다크브라운 라운드 필)
    badges: {
      items: ['ポイント1', 'ポイント2', 'ポイント3'],
      x: 44, yStart: 360, gap: 46, padX: 18, h: 34,
      bg: '#4a3c28', color: '#fbf6ec', font: '700 17px',
    },
    // 우측 "2点セット" 원형 뱃지
    setBadge: { text: '2点\nセット', cx: 700, cy: 388, r: 56,
                bg: '#b98d4f', color: '#ffffff', font: '800 22px' },
    // 하단 용량 표기
    capacity: { text: '各120ml', color: '#7a6a52', font: '600 22px', y: 780 },
  };

  // ════════════════════════════════════════════════
  //  📐 여백 크롭 유틸 (신규 — 누끼 결과 투명 여백 제거)
  // ════════════════════════════════════════════════
  // 알파 채널을 스캔해 실제 내용의 바운딩 박스를 구한다.
  QD.getBoundingBox = function (canvas, alphaThreshold = 10) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    if (!w || !h) return { x: 0, y: 0, w: w || 1, h: h || 1 };
    const data = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > alphaThreshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return { x: 0, y: 0, w, h };  // 전부 투명
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  };

  // 이미지/캔버스를 내용 영역으로 크롭한 새 캔버스를 반환.
  QD.cropToContent = function (img) {
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    const src = document.createElement('canvas');
    src.width = sw; src.height = sh;
    src.getContext('2d').drawImage(img, 0, 0);
    const bb = QD.getBoundingBox(src);
    const out = document.createElement('canvas');
    out.width = bb.w; out.height = bb.h;
    out.getContext('2d').drawImage(src, bb.x, bb.y, bb.w, bb.h, 0, 0, bb.w, bb.h);
    return out;
  };

  // Blob → HTMLImageElement
  QD.blobToImage = function (blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지 디코드 실패')); };
      im.src = url;
    });
  };

  // ════════════════════════════════════════════════
  //  ✂️ 배경 제거 → 크롭 (removeBgWithFallback 재사용)
  // ════════════════════════════════════════════════
  //  slot: 'A' | 'B' — 원본 dataURL 을 누끼+크롭해 QD.state.nuki{A|B} 에 저장.
  QD.removeAndCrop = async function (slot, onProgress) {
    const srcUrl = slot === 'A' ? QD.state.imgA : QD.state.imgB;
    if (!srcUrl) throw new Error(`이미지 ${slot} 가 없습니다`);
    // 배경 제거는 기존 파이프라인 그대로 호출 (신규 구현 금지)
    const blob = await removeBgWithFallback(srcUrl, onProgress);
    const im = await QD.blobToImage(blob);
    const cropped = QD.cropToContent(im);           // 투명 여백 제거
    const dataUrl = cropped.toDataURL('image/png');
    if (slot === 'A') QD.state.nukiA = dataUrl; else QD.state.nukiB = dataUrl;
    return dataUrl;
  };

  // ════════════════════════════════════════════════
  //  🖌️ 캔버스 헬퍼
  // ════════════════════════════════════════════════
  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
  QD.roundRectPath = roundRectPath;

  // 바닥에 정렬해 제품을 그린다 (cx 중심, 지정 높이, 하단이 floorY)
  function drawProductOnFloor(ctx, img, cx, targetH, floorY) {
    const ratio = (img.naturalWidth || img.width) / (img.naturalHeight || img.height);
    const h = targetH, w = h * ratio;
    ctx.drawImage(img, cx - w / 2, floorY - h, w, h);
    return { w, h, x: cx - w / 2, y: floorY - h };
  }

  // 자간을 준 중앙 텍스트 (letterSpacing 미지원 브라우저 대비 수동 폴백 없음 — Chrome 확장 전제)
  function fillCenterText(ctx, text, cx, y, font, color, letterSpacing) {
    ctx.save();
    ctx.font = `${font} ${QD.FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    if (letterSpacing) { try { ctx.letterSpacing = letterSpacing + 'px'; } catch (_) {} }
    ctx.fillText(text, cx, y);
    ctx.restore();
  }

  // ════════════════════════════════════════════════
  //  🖼️ 썸네일 렌더 (config → canvas)
  // ════════════════════════════════════════════════
  QD.renderThumbnail = async function (cfg) {
    cfg = Object.assign({}, QD.THUMB_CONFIG, cfg || {});
    await document.fonts.ready;   // 폰트 로드 대기 필수

    const canvas = document.createElement('canvas');
    canvas.width = cfg.W; canvas.height = cfg.H;
    const ctx = canvas.getContext('2d');
    const CX = cfg.W / 2;

    // 1) 배경 수직 그라데이션
    const grad = ctx.createLinearGradient(0, 0, 0, cfg.H);
    grad.addColorStop(0, cfg.bg.top);
    grad.addColorStop(1, cfg.bg.bottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, cfg.W, cfg.H);

    // 2) 제품 뒤 소프트 글로우 (흰 타원 + blur)
    ctx.save();
    ctx.filter = `blur(${cfg.glow.blur}px)`;
    ctx.fillStyle = cfg.glow.color;
    ctx.beginPath();
    ctx.ellipse(cfg.glow.cx, cfg.glow.cy, cfg.glow.rx, cfg.glow.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 3) 제품 이미지 로드 (누끼 우선, 없으면 원본)
    const urlA = QD.state.nukiA || QD.state.imgA;
    const urlB = QD.state.nukiB || QD.state.imgB;
    const imgL = urlA ? await loadImage(urlA) : null;
    const imgR = urlB ? await loadImage(urlB) : null;

    // 4) 바닥 그림자 (반투명 갈색 타원 + blur) — 각 제품 아래
    function floorShadow(cx, prodW) {
      ctx.save();
      ctx.filter = `blur(${cfg.floorShadow.blur}px)`;
      ctx.fillStyle = cfg.floorShadow.color;
      ctx.beginPath();
      ctx.ellipse(cx, cfg.floorY + 6, prodW * 0.42, cfg.floorShadow.ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // 우측(큰) 먼저 그림자 → 좌측(작은) 앞에 겹치도록 순서 유의
    if (imgR) floorShadow(cfg.productRight.cx, cfg.productRight.h * 0.6);
    if (imgL) floorShadow(cfg.productLeft.cx, cfg.productLeft.h * 0.6);

    // 5) 제품 2점 배치 (우측 큰 것 먼저, 좌측 작은 것 위에)
    if (imgR) drawProductOnFloor(ctx, imgR, cfg.productRight.cx, cfg.productRight.h, cfg.floorY);
    if (imgL) drawProductOnFloor(ctx, imgL, cfg.productLeft.cx, cfg.productLeft.h, cfg.floorY);

    // 6) 브랜드명 (골드, 자간 넓게)
    fillCenterText(ctx, cfg.brand.text, CX, cfg.brand.y, cfg.brand.font, cfg.brand.color, cfg.brand.letterSpacing);

    // 7) 메인 카피 2줄 (브라운, Black)
    fillCenterText(ctx, cfg.copy.line1, CX, cfg.copy.y1, cfg.copy.font, cfg.copy.color, 0);
    if (cfg.copy.line2) fillCenterText(ctx, cfg.copy.line2, CX, cfg.copy.y2, cfg.copy.font, cfg.copy.color, 0);

    // 8) × 골드 원형 디바이더 (텍스트 아님 — 원 + 흰 × + 양옆 라인)
    (function drawCross() {
      const c = cfg.cross, y = c.y;
      // 양옆 라인
      ctx.strokeStyle = c.lineColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(CX - c.lineHalf, y); ctx.lineTo(CX - c.r - 14, y);
      ctx.moveTo(CX + c.r + 14, y); ctx.lineTo(CX + c.lineHalf, y);
      ctx.stroke();
      // 골드 원
      ctx.fillStyle = c.circleColor;
      ctx.beginPath();
      ctx.arc(CX, y, c.r, 0, Math.PI * 2);
      ctx.fill();
      // 흰 ×
      ctx.strokeStyle = c.xColor;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      const d = c.r * 0.42;
      ctx.beginPath();
      ctx.moveTo(CX - d, y - d); ctx.lineTo(CX + d, y + d);
      ctx.moveTo(CX + d, y - d); ctx.lineTo(CX - d, y + d);
      ctx.stroke();
    })();

    // 9) 좌측 뱃지 3개 (다크브라운 라운드 필)
    (function drawBadges() {
      const b = cfg.badges;
      ctx.font = `${b.font} ${QD.FONT}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      b.items.forEach((label, i) => {
        if (!label) return;
        const y = b.yStart + i * b.gap;
        const tw = ctx.measureText(label).width;
        const w = tw + b.padX * 2;
        ctx.fillStyle = b.bg;
        roundRectPath(ctx, b.x, y, w, b.h, b.h / 2);
        ctx.fill();
        ctx.fillStyle = b.color;
        ctx.fillText(label, b.x + b.padX, y + b.h / 2 + 1);
      });
    })();

    // 10) 우측 "2点セット" 원형 뱃지
    (function drawSetBadge() {
      const s = cfg.setBadge;
      ctx.fillStyle = s.bg;
      ctx.beginPath();
      ctx.arc(s.cx, s.cy, s.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = s.color;
      ctx.font = `${s.font} ${QD.FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = String(s.text).split('\n');
      const lh = 26;
      lines.forEach((ln, i) => ctx.fillText(ln, s.cx, s.cy + (i - (lines.length - 1) / 2) * lh));
    })();

    // 11) 하단 용량 표기
    if (cfg.capacity && cfg.capacity.text) {
      fillCenterText(ctx, cfg.capacity.text, CX, cfg.capacity.y, cfg.capacity.font, cfg.capacity.color, 0);
    }

    return canvas;
  };

})(window.QD);
