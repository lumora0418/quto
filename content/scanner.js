// Q10 Auto — Content Script (자동 주입)
// 지원 쇼핑몰 페이지에 자동으로 실행됩니다
(function () {
  chrome.runtime.sendMessage({ type: 'PAGE_READY', url: location.href });
})();
