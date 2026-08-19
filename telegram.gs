// ============================================================================
//  telegram.gs — Qooto Unified 텔레그램 연동 모듈
// ----------------------------------------------------------------------------
//  ★ 이 파일은 doPost 를 새로 만들지 않습니다.
//    기존 QSM_Lens_GAS_*.gs 의 doPost(e) 최상단에서 handleTelegramUpdate(data) 로
//    분기하도록 이미 배선돼 있습니다. (GAS는 프로젝트당 doPost 1개만 허용)
//    → 텔레그램 웹훅 업데이트는 top-level 'update_id' 로 식별해 여기로 넘어옵니다.
// ============================================================================

// ── 1. 환경 변수 ────────────────────────────────────────────────────────────
/* ★★ 2026-08-16: 비밀값을 코드에서 제거하고 **스크립트 속성**으로 옮겼다.
   (소스를 공개 저장소에 올려 외부 AI·협업자와 공유하기 위함)

   ⚠️ 봇 토큰과 웹앱 URL은 그 자체가 인증 수단이다:
     · 봇 토큰이 유출되면 누구나 이 봇을 조종할 수 있다.
     · 웹앱 URL은 액세스 권한이 "모든 사용자"라서, URL만 알면 상품관리시트를
       읽고 쓸 수 있다. 절대 코드에 다시 하드코딩하지 말 것.

   ▶ 설정 방법 (1회):
     Apps Script 편집기 → ⚙️ 프로젝트 설정 → 스크립트 속성 → 속성 추가
       TELEGRAM_BOT_TOKEN = <BotFather에서 발급받은 토큰>
       GAS_WEB_APP_URL    = <이 프로젝트의 웹앱 /exec URL>
     입력 후 setupTelegramWebhook() 을 1회 실행.

   ▶ 배포 URL을 새로 만들면(= "새 배포") GAS_WEB_APP_URL 속성도 같이 고치고
     setupTelegramWebhook() 을 다시 실행해야 봇이 동작한다.
     (배포는 항상 "기존 배포 편집 → 새 버전"으로 하면 URL이 안 바뀐다) */
function _tgProp_(key) {
  var v = '';
  try { v = PropertiesService.getScriptProperties().getProperty(key) || ''; } catch (e) {}
  return String(v).trim();
}
// ⚠️ 값이 없으면 조용히 넘어가지 않고 명확히 던진다 — 예전에 telegram.gs 자체가 프로젝트에
//    없어서 봇이 "아무 반응 없이" 죽었던 사건(2026-08-02)과 같은 무증상 실패를 막기 위함.
function _tgToken_() {
  var t = _tgProp_('TELEGRAM_BOT_TOKEN');
  if (!t) throw new Error('스크립트 속성 TELEGRAM_BOT_TOKEN 미설정 — 프로젝트 설정 → 스크립트 속성에서 추가하세요.');
  return t;
}
function _tgWebAppUrl_() {
  var u = _tgProp_('GAS_WEB_APP_URL');
  if (!u) throw new Error('스크립트 속성 GAS_WEB_APP_URL 미설정 — 웹앱 /exec URL을 추가하세요.');
  return u;
}

/* ★ TELEGRAM_API_BASE 는 전역 상수로 유지한다 — mobile.gs가 이 이름을 직접 참조하고,
     `typeof TELEGRAM_API_BASE === 'undefined'` 로 "telegram.gs 파일 자체가 프로젝트에
     없음"을 감지하는 안전장치를 쓰고 있기 때문이다(2026-08-02 실종 사건 대책).
     ⚠️ 여기서는 던지지 않는다 — 최상위 const가 로드 시점에 throw하면 GAS 프로젝트
     **전체**가 못 뜬다. 토큰이 없으면 빈 문자열이 되고, 호출 지점에서 걸러낸다. */
const TELEGRAM_API_BASE = (function () {
  var t = _tgProp_('TELEGRAM_BOT_TOKEN');
  return t ? ('https://api.telegram.org/bot' + t) : '';
})();

// ── 2. 범용 발송 함수 ───────────────────────────────────────────────────────
/**
 * 텔레그램 sendMessage 호출.
 * @param {string|number} chatId   수신 대상 chat id
 * @param {string}        text     본문 (HTML 파싱)
 * @param {Object}        [replyMarkup]  인라인 키보드 등 (선택)
 * @return {Object} 텔레그램 API 응답 JSON
 */
function sendTelegramMessage(chatId, text, replyMarkup){
  const payload = {
    chat_id: String(chatId),
    text: String(text),
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (replyMarkup) payload.reply_markup = JSON.stringify(replyMarkup);

  const res = UrlFetchApp.fetch(TELEGRAM_API_BASE + '/sendMessage', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  let out;
  try { out = JSON.parse(res.getContentText()); }
  catch (e) { out = { ok: false, error: res.getContentText() }; }
  if (!out.ok) Logger.log('[Telegram] sendMessage 실패: ' + res.getContentText());
  return out;
}

// ── 3. 수신(웹훅) 처리 — doPost 에서 위임받음 ───────────────────────────────
/**
 * 텔레그램 업데이트 1건 처리.
 * 현재는 부트스트랩 단계: 아무 메시지나 받으면 chat.id 를 회신해
 * 사장님이 본인 Chat ID 를 확인/고정하도록 안내한다.
 * @param {Object} data  파싱된 텔레그램 update JSON (top-level update_id 포함)
 * @return {ContentService.TextOutput}
 */
function handleTelegramUpdate(data){
  try{
    // 일반 메시지 / (향후) 콜백쿼리 모두 chat.id 안전 추출
    const msg = data.message || data.edited_message || data.channel_post;
    const cb  = data.callback_query;
    const chatId = (msg && msg.chat && msg.chat.id)
                || (cb && cb.message && cb.message.chat && cb.message.chat.id);

    if (chatId != null){
      const reply = '✅ 인식 완료! 사장님의 Chat ID는 <b>' + chatId + '</b> 입니다. '
                  + '이 ID를 코드에 고정해주세요.';
      sendTelegramMessage(chatId, reply);
    } else {
      Logger.log('[Telegram] chat.id 추출 실패: ' + JSON.stringify(data));
    }
  }catch(err){
    Logger.log('[Telegram] handleTelegramUpdate 오류: ' + err);
  }
  // 텔레그램에는 200 이면 충분 (본문은 무시됨)
  return ContentService.createTextOutput('ok');
}

// ── 4. 웹훅 등록 유틸 (1회성 실행) ──────────────────────────────────────────
/**
 * 텔레그램 setWebhook 으로 GAS_WEB_APP_URL 을 등록한다.
 * 배포 후 GAS_WEB_APP_URL 을 채운 뒤 이 함수를 편집기에서 1회 실행.
 */
function setupTelegramWebhook(){
  // ★ 2026-08-16: 값은 스크립트 속성에서 읽는다. 미설정이면 무엇을 어디에 넣어야 하는지 그대로 알려준다.
  var webAppUrl, apiBase;
  try {
    webAppUrl = _tgWebAppUrl_();
    apiBase   = 'https://api.telegram.org/bot' + _tgToken_();
  } catch (e) {
    Logger.log('❌ ' + e.message);
    return { ok:false, error:e.message };
  }
  const res = UrlFetchApp.fetch(apiBase + '/setWebhook', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ url: webAppUrl }),
    muteHttpExceptions: true
  });
  const out = res.getContentText();
  Logger.log('[Telegram] setWebhook 응답: ' + out);
  return JSON.parse(out);
}

/** (참고) 웹훅 현재 상태 확인 — 문제 진단용 */
function getTelegramWebhookInfo(){
  const res = UrlFetchApp.fetch(TELEGRAM_API_BASE + '/getWebhookInfo', { muteHttpExceptions:true });
  Logger.log(res.getContentText());
  return JSON.parse(res.getContentText());
}
