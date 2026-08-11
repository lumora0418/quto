// ============================================================================
//  telegram.gs — Qooto Unified 텔레그램 연동 모듈
// ----------------------------------------------------------------------------
//  ★ 이 파일은 doPost 를 새로 만들지 않습니다.
//    기존 QSM_Lens_GAS_*.gs 의 doPost(e) 최상단에서 handleTelegramUpdate(data) 로
//    분기하도록 이미 배선돼 있습니다. (GAS는 프로젝트당 doPost 1개만 허용)
//    → 텔레그램 웹훅 업데이트는 top-level 'update_id' 로 식별해 여기로 넘어옵니다.
// ============================================================================

// ── 1. 환경 변수 ────────────────────────────────────────────────────────────
const TELEGRAM_BOT_TOKEN = '__TELEGRAM_BOT_TOKEN_REMOVED__';
const TELEGRAM_API_BASE  = 'https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN;

// ★ 배포 후 이 값을 채워 넣고 setupTelegramWebhook() 를 1회 실행하세요.
//   (웹 앱 배포 URL — 확장 웹훅과 동일한 그 /exec URL)
//
// ⚠️ 2026-08-02 수정: 예전 값(AKfycbxV2tIy…)은 현재 살아있는 배포와 달랐다.
//    아래 URL은 큐토 모바일 앱이 실제로 통신에 성공한, 검증된 주소다.
//    ★ 배포 URL을 새로 만들면(= "새 배포") 이 값도 반드시 같이 고치고
//      setupTelegramWebhook() 를 다시 실행해야 봇이 동작한다.
//      (배포는 항상 "기존 배포 편집 → 새 버전"으로 하면 URL이 안 바뀐다)
const GAS_WEB_APP_URL = 'https://script.google.com/macros/s/__GAS_DEPLOY_ID_REMOVED__/exec';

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
  if (!GAS_WEB_APP_URL){
    Logger.log('❌ GAS_WEB_APP_URL 이 비어 있습니다. 배포된 /exec URL 을 먼저 입력하세요.');
    return { ok:false, error:'GAS_WEB_APP_URL empty' };
  }
  const res = UrlFetchApp.fetch(TELEGRAM_API_BASE + '/setWebhook', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ url: GAS_WEB_APP_URL }),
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
