// Q10 Auto — 등록 완료 페이지 로직
// chrome.storage.local의 lastRegistered 객체에서 정보 로드 + 헤더/푸터 합성

const $ = id => document.getElementById(id);

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.style.display = 'none'; }, 2000);
}

document.addEventListener('DOMContentLoaded', async () => {
  // 1. 등록 정보 로드
  const data = await chrome.storage.local.get(['lastRegistered','detailHeader','detailFooter']);
  const item = data.lastRegistered;

  if (!item) {
    document.body.innerHTML = `
      <div style="text-align:center;padding:80px 20px">
        <div style="font-size:60px;margin-bottom:20px">😅</div>
        <h2 style="color:#fff">등록 정보를 찾을 수 없습니다</h2>
        <p style="color:#888aaa">상품 등록을 먼저 진행해주세요.</p>
        <button onclick="window.close()" style="margin-top:20px;padding:10px 24px;background:#22223a;color:#fff;border:1px solid #2e2e45;border-radius:8px;cursor:pointer">창 닫기</button>
      </div>`;
    return;
  }

  // 2. 정보 표시
  $('regTime').textContent = '⏰ ' + (item.registeredAtKr || new Date().toLocaleString('ko-KR'));
  $('regTitle').textContent   = item.title    || '-';
  $('regJaTitle').textContent = item.jaTitle  || '-';
  $('regBrand').textContent   = item.brand    || '-';
  $('regCode').textContent    = item.qsmGoodsCode || item.productCode || '-';
  $('regCategory').textContent = item.categoryQ10 || '-';
  $('regSite').textContent    = item.site || '-';
  if (item.url) {
    $('regUrl').href = item.url;
    $('regUrl').textContent = item.url;
  }

  $('regPriceKrw').textContent = item.priceKrw ? '₩' + Number(item.priceKrw).toLocaleString() : '-';

  // ★ 일본 판매가 — ¥ 표시 통일 (이미 ¥ 있으면 그대로)
  const fmtJpy = (v) => {
    if (v == null || v === '') return '-';
    const s = String(v).trim();
    if (/^[¥￥]/.test(s)) return s;
    const num = parseInt(s.replace(/[^\d]/g, ''), 10);
    if (!isFinite(num) || num <= 0) return '-';
    return '¥' + num.toLocaleString();
  };
  $('regPriceJp2').textContent = fmtJpy(item.priceJpy);
  $('regPriceJpy').textContent = fmtJpy(item.priceJpy);

  $('regProfit').textContent   = item.profit  || '-';

  // ★ 마진율 — item.margin이 비어있으면 직접 계산
  //   마진율 = 순이익 / (판매가 환산 원화) × 100
  let marginText = (item.margin || '').trim();
  if (!marginText || marginText === '-') {
    // profit (순이익 원화), priceJpy, 환율 추출 시도
    try {
      const profitKrw = parseInt(String(item.profit || '').replace(/[^\d-]/g, ''), 10);
      const priceJpyNum = parseInt(String(item.priceJpy || '').replace(/[^\d]/g, ''), 10);
      const fxRate = +item.exchangeRate || +item.fxRate || 9.36;  // 기본값 (100엔=936원 기준 ÷100)
      if (isFinite(profitKrw) && isFinite(priceJpyNum) && priceJpyNum > 0) {
        const priceKrwEquiv = priceJpyNum * fxRate;
        const ratio = (profitKrw / priceKrwEquiv) * 100;
        if (isFinite(ratio)) marginText = ratio.toFixed(1) + '%';
      }
    } catch(_) {}
  }
  $('regMargin').textContent = marginText || '-';

  $('regCardLabel').textContent = item.cardLabel || '-';
  $('regPriceInfo').textContent = `${item.profit || ''} ${marginText && marginText !== '-' ? '· ' + marginText : ''}`;

  // 3. 썸네일
  // ⭐ v2.5.8: 우선순위 — 실제 큐텐에 등록된 Drive 호스팅 URL (디자인탭 작업본) → 원본
  //   사용자 강조: "디자인탭에서 작업한 썸네일이 큐텐 대표이미지로 등록되어야 함"
  const thumb = item.hostedThumbnailUrl
             || (item.thumbnails && item.thumbnails[0])
             || item.thumbnail;
  if (thumb) {
    // ⭐ v2.5.16: 이미지 로드 실패 시 명확한 에러 표시 + URL 직접 확인 링크
    //   사용자 보고: "썸네일 안 나옴" → Drive URL이 외부 접근 불가능할 가능성
    $('regThumb').innerHTML = `
      <img src="${thumb}" alt="썸네일" referrerpolicy="no-referrer"
           onload="this.parentElement.dataset.loaded='1'"
           onerror="this.style.display='none';this.nextElementSibling.style.display='block'">
      <div style="display:none;padding:20px;text-align:center;font-size:11px;color:#ff7a2f;line-height:1.5">
        ⚠️ 썸네일 이미지 로드 실패<br>
        <small style="color:#888">Google Drive 권한 문제일 수 있습니다</small><br>
        <a href="${thumb}" target="_blank" rel="noopener" style="color:#3d9eff;font-size:10px;word-break:break-all;display:block;margin-top:6px;text-decoration:underline">🔍 새 탭에서 직접 확인</a>
        <small style="color:#888;font-size:9px;display:block;margin-top:4px">권한 거부되면 → 설정 → Google Drive 재인증</small>
      </div>`;
  } else {
    $('regThumb').innerHTML = `<div style="padding:20px;text-align:center;font-size:11px;color:#888">이미지 없음</div>`;
  }

  // 4. 상세페이지 미리보기
  // ⚠️ item.detailHtml은 이미 popup.js에서 [헤더 + 본문 + 푸터]로 합성되어 저장되어 있음
  //    여기서 또 헤더/푸터를 감싸면 이중 출력됨 — 그대로 사용해야 함
  //    item.detailHtml이 없는 경우(이전 버전 데이터/등록 전)에만 헤더/푸터로 합성
  const header = data.detailHeader || '';
  const footer = data.detailFooter || '';

  let bodyHtml;
  if (item.detailHtml && item.detailHtml.trim()) {
    // 정상 등록된 경우 — 이미 헤더+본문+푸터 합성된 HTML 그대로 사용
    bodyHtml = item.detailHtml;
  } else {
    // 폴백: detailHtml이 없으면 헤더/푸터를 직접 감싸서 placeholder 생성
    const placeholder = `
      <div style="padding:80px 20px;text-align:center;color:#888;font-size:18px;background:#fafafa">
        <div style="font-size:60px;margin-bottom:20px">📦</div>
        <p>상품 상세페이지 본문 영역</p>
        <small style="color:#bbb">(통합 상세페이지가 생성되어 있으면 여기에 표시됩니다)</small>
      </div>`;
    bodyHtml = `${header}${placeholder}${footer}`;
  }

  const previewHtml = `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8">
<style>
body{margin:0;padding:0;background:#fff;font-family:'Hiragino Kaku Gothic ProN','Yu Gothic UI','Noto Sans JP','Noto Sans KR',sans-serif;font-size:15px;line-height:1.7;color:#222}
img{max-width:100%;height:auto}
.q10-detail-wrap{max-width:1080px;margin:0 auto}
</style></head><body>
<div class="q10-detail-wrap">
  ${bodyHtml}
</div>
</body></html>`;

  // iframe srcdoc 사용 (sandbox 허용)
  const frame = $('regPreviewFrame');
  if (frame) {
    frame.srcdoc = previewHtml;
    // iframe 높이 자동 조정
    frame.addEventListener('load', () => {
      try {
        const h = frame.contentDocument.documentElement.scrollHeight;
        frame.style.height = Math.min(h + 40, window.innerHeight * 0.8) + 'px';
      } catch(e) {}
    });
  }

  // 5. 버튼 액션
  // 🛒 실제 판매 페이지 (GdNo/ItemCode 기반) — 등록 직후 미반영 가능성 안내는 버튼 title 툴팁
  $('btnOpenSalesPage')?.addEventListener('click', () => {
    const code = String(item.qsmGoodsCode || '').replace(/[^\d]/g, '');
    if (!code) { showToast('⚠️ 상품코드(GdNo)가 없어 판매 페이지를 열 수 없습니다 (QSM에서 확인하세요)'); return; }
    chrome.tabs.create({ url: `https://www.qoo10.jp/g/${code}` });
  });

  $('btnOpenQSM').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://qsm.qoo10.jp/' });
  });

  $('btnOpenSheet').addEventListener('click', async () => {
    const d = await chrome.storage.local.get(['sheetsWebhookUrl']);
    if (!d.sheetsWebhookUrl) {
      showToast('⚠️ Google Sheets URL이 설정되지 않음');
      return;
    }
    // Apps Script URL에서 시트 ID는 알 수 없음 → Apps Script URL 자체를 새 탭에서 열기
    // 사용자가 Apps Script로 가서 거기서 시트로 이동하거나, 별도 sheetsId 저장도 권장
    chrome.tabs.create({ url: 'https://docs.google.com/spreadsheets/' });
  });

  $('btnOpenSource').addEventListener('click', () => {
    if (item.url) chrome.tabs.create({ url: item.url });
    else showToast('⚠️ 소싱 URL 없음');
  });

  $('btnCopyAll').addEventListener('click', async () => {
    const text = `[Q10 등록 완료 정보]
등록일시: ${item.registeredAtKr || '-'}
한국어 상품명: ${item.title || '-'}
日本語商品名: ${item.jaTitle || '-'}
브랜드: ${item.brand || '-'}
상품코드: ${item.productCode || '-'}
카테고리: ${item.categoryQ10 || '-'}
구입가: ₩${item.priceKrw || 0}
판매가: ${item.priceJpy || '-'}
순이익: ${item.profit || '-'}
마진율: ${item.margin || '-'}
URL: ${item.url || '-'}`;
    try {
      await navigator.clipboard.writeText(text);
      showToast('✅ 정보가 복사되었습니다');
    } catch (e) {
      showToast('❌ 복사 실패: ' + e.message);
    }
  });

  $('btnClose').addEventListener('click', () => window.close());

  $('btnFullPreview').addEventListener('click', () => {
    const blob = new Blob([previewHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'width=1200,height=900');
  });
});
