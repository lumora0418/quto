// Q10 Auto — Content Script (자동 주입)
// 지원 쇼핑몰 페이지에 자동으로 실행됩니다
(function () {
  chrome.runtime.sendMessage({ type: 'PAGE_READY', url: location.href });

  // 🎈 큐렌즈 플로팅 미니 스캐너 위젯 — 최상위 프레임에만 1회 주입
  //   우측 하단 고정(fixed) 둥근 버튼 · z-index 최상단 · 호버 툴팁 · 클릭 시 사이드패널 열기
  if (window.top !== window) return;   // iframe 안에는 주입하지 않음

  function injectFloatingWidget() {
    if (document.getElementById('qlens-float-widget')) return;   // 중복 주입 방지

    const btn = document.createElement('div');
    btn.id = 'qlens-float-widget';
    btn.setAttribute('role', 'button');
    btn.setAttribute('aria-label', '큐렌즈 스캐너 열기');
    btn.style.cssText = [
      'position:fixed', 'right:22px', 'bottom:22px',
      'width:56px', 'height:56px', 'border-radius:50%',
      'background:linear-gradient(135deg,#7c5af5,#3d9eff)',
      'box-shadow:0 6px 20px rgba(60,40,150,.45)',
      'display:flex', 'align-items:center', 'justify-content:center',
      'cursor:pointer', 'z-index:2147483647',
      'font-size:26px', 'line-height:1', 'user-select:none',
      'transition:transform .15s ease, box-shadow .15s ease',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
    ].join(';');
    btn.textContent = '🔍';

    // 호버 툴팁
    const tip = document.createElement('span');
    tip.textContent = '스캐너 열기';
    tip.style.cssText = [
      'position:absolute', 'right:66px', 'top:50%', 'transform:translateY(-50%)',
      'background:rgba(20,20,31,.95)', 'color:#fff',
      'padding:6px 11px', 'border-radius:8px',
      'font-size:12px', 'font-weight:700', 'white-space:nowrap',
      'box-shadow:0 4px 12px rgba(0,0,0,.35)',
      'opacity:0', 'pointer-events:none', 'transition:opacity .15s ease',
    ].join(';');
    btn.appendChild(tip);

    btn.addEventListener('mouseenter', () => {
      btn.style.transform = 'scale(1.08)';
      btn.style.boxShadow = '0 8px 26px rgba(60,40,150,.6)';
      tip.style.opacity = '1';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.transform = 'scale(1)';
      btn.style.boxShadow = '0 6px 20px rgba(60,40,150,.45)';
      tip.style.opacity = '0';
    });

    btn.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }, () => {
          if (chrome.runtime.lastError) {
            console.warn('[QLens Widget] 사이드패널 열기 실패:', chrome.runtime.lastError.message);
          }
        });
      } catch (e) {
        console.warn('[QLens Widget] sendMessage 오류:', e.message);
      }
    });

    document.body.appendChild(btn);
  }

  if (document.body) injectFloatingWidget();
  else document.addEventListener('DOMContentLoaded', injectFloatingWidget, { once: true });
})();
