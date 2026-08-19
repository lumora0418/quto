// ============================================================================
//  mobile.gs — 큐토 모바일(PWA) 전용 백엔드 모듈  v1.0.0
// ----------------------------------------------------------------------------
//  ★ 이 파일은 doPost 를 새로 만들지 않습니다 (GAS는 프로젝트당 doPost 1개만 허용).
//    QSM_Lens_GAS_*.gs 의 doPost_lens(e) 에 아래 한 줄만 추가돼 있습니다:
//        if(action.indexOf('LENS_M_')===0) return _resp(mobileRouter(ss, action, data));
//
//  ★ 왜 별도 파일인가: 기존 3300줄짜리 본체를 건드리지 않기 위함.
//    (CLAUDE.md 규칙 #2 "전체 파일 재작성 금지" · telegram.gs 와 같은 방식)
//
//  ═══ 보안 설계 (가장 중요) ═════════════════════════════════════════════════
//  GAS 웹앱은 "모든 사용자" 접근으로 배포돼 있어 URL만 알면 누구나 호출할 수 있다.
//  확장은 URL이 코드 안에만 있어 사실상 노출이 없었지만, 모바일 웹은 주소가 사람
//  손에 돌아다닌다. 따라서:
//    ① QSM 인증정보(API키/ID/비번)는 절대 모바일로 내려보내지 않는다.
//       → 스크립트 속성에만 저장, QSM 호출은 GAS가 대신 수행.
//    ② 모든 LENS_M_ 액션은 세션토큰 필수 (LENS_M_LOGIN 제외).
//    ③ PIN 실패 횟수 제한 — 무차별 대입 차단.
//    ④ 쓰기 동작(발송예정일)은 토큰 + 주문번호 형식 검증 후에만 실행.
//
//  ═══ 최초 1회 설정 (편집기에서 함수 실행) ══════════════════════════════════
//    mobileSetup()  ← 이 함수 안의 값을 채운 뒤 편집기에서 1회 실행
//    ⚠️ 인자가 필요한 함수는 편집기 드롭다운에서 실행할 수 없으므로(CLAUDE.md
//       2026-07-26 사건 참조) 반드시 "인자 없는" 함수로 만들어 두었다.
// ============================================================================

// ★ v1.1.0 — 주문알림(5분 폴링+텔레그램), Chat ID 자동찾기, 봇 정보 조회 추가
//   GAS에 붙여넣은 게 최신인지 확인하려면 mobileCheckSetup 실행 → 맨 윗줄 버전 확인
const MOBILE_VERSION   = 'v1.1.1';
const MOBILE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;   // 세션 30일
const MOBILE_CERT_TTL_SEC = 4 * 60 * 60;                // QSM 인증서 4시간 캐시 (확장과 동일)
const MOBILE_PIN_MAX_FAIL = 5;                          // PIN 연속 실패 허용 횟수
const MOBILE_PIN_LOCK_MS  = 10 * 60 * 1000;             // 잠금 10분

// ─────────────────────────────────────────────────────────────────────────────
//  0. 최초 설정 — 여기 값을 채우고 편집기에서 mobileSetup() 를 1회 실행
// ─────────────────────────────────────────────────────────────────────────────
function mobileSetup(){
  // ⚠️ 실행 후 아래 값들을 다시 빈 문자열로 지워두세요 (코드에 비번이 남지 않도록).
  //    한 번 실행하면 스크립트 속성에 저장되므로 코드에는 없어도 됩니다.
  const CONF = {
    QSM_API_KEY  : '',      // 확장 설정에 넣었던 Qoo10 QAPI 인증키
    QSM_USER_ID  : '',      // QSM 로그인 ID
    QSM_PASSWORD : '',      // QSM 로그인 비밀번호
    MOBILE_PIN   : '',      // 모바일 앱 로그인용 6자리 숫자 (예: '482913')
    TELEGRAM_CHAT_ID : ''   // (선택) 보조 알림용 — 텔레그램 봇에 아무 메시지나 보내면 알려줌
  };

  const p = PropertiesService.getScriptProperties();
  let saved = [], skipped = [];
  Object.keys(CONF).forEach(function(k){
    const v = String(CONF[k] || '').trim();
    if (v) { p.setProperty(k, v); saved.push(k); }
    else   { skipped.push(k); }
  });
  // PIN 잠금 상태 초기화
  p.deleteProperty('MOBILE_PIN_FAIL');
  p.deleteProperty('MOBILE_PIN_LOCKED_UNTIL');

  const msg = '✅ 저장됨: ' + (saved.join(', ') || '(없음)')
            + '\n⏭️ 건너뜀(값 비어있음, 기존값 유지): ' + (skipped.join(', ') || '(없음)')
            + '\n\n현재 저장 상태:\n' + mobileCheckSetup();
  Logger.log(msg);
  return msg;
}

/** 설정이 제대로 들어갔는지 확인 (비밀값은 마스킹해서 보여줌) */
function mobileCheckSetup(){
  const p = PropertiesService.getScriptProperties();
  const mask = function(v){
    if (!v) return '❌ 없음';
    const s = String(v);
    return '✅ 설정됨 (' + s.length + '자, ...' + s.slice(-3) + ')';
  };
  const out = [
    '★ mobile.gs 버전 : ' + MOBILE_VERSION + '   (최신 = v1.1.1)',
    '',
    'QSM_API_KEY      : ' + mask(p.getProperty('QSM_API_KEY')),
    'QSM_USER_ID      : ' + mask(p.getProperty('QSM_USER_ID')),
    'QSM_PASSWORD     : ' + mask(p.getProperty('QSM_PASSWORD')),
    'MOBILE_PIN       : ' + mask(p.getProperty('MOBILE_PIN')),
    'TELEGRAM_CHAT_ID : ' + mask(p.getProperty('TELEGRAM_CHAT_ID'))
  ].join('\n');
  Logger.log(out);
  return out;
}

/** QSM 연결이 실제로 되는지 확인 — 설정 후 이 함수를 실행해 보세요 */
function mobileTestQsm(){
  try{
    const key = _mobileGetCertKey(false);
    const res = _mobileQsmCall('ShippingBasic.GetShippingInfo_v2', {
      search_Sdate: _mobileYmd(new Date(Date.now() - 7*864e5)),
      search_Edate: _mobileYmd(new Date()),
      ShippingStat: '1'
    }, '1.0', key);
    const out = '인증서: ' + String(key).slice(0,8) + '...\n'
              + 'QSM 응답 ok=' + res.ok + ' code=' + res.code + ' msg=' + (res.msg||'')
              + '\n건수: ' + (Array.isArray(res.result) ? res.result.length : '(배열 아님)');
    Logger.log(out);
    return out;
  }catch(err){
    const out = '❌ 실패: ' + err.message;
    Logger.log(out); return out;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  1. 라우터 — doPost_lens 가 LENS_M_ 접두사를 보고 여기로 넘긴다
// ─────────────────────────────────────────────────────────────────────────────
function mobileRouter(ss, action, data){
  try{
    // 로그인은 토큰 없이 허용 (여기서 토큰을 발급하므로)
    if (action === 'LENS_M_LOGIN')  return mobileLogin(String(data.pin || ''));
    if (action === 'LENS_M_VERSION') return { ok:true, mobileVersion: MOBILE_VERSION, gasVersion: (typeof GAS_VERSION!=='undefined'? GAS_VERSION : '?') };

    // ── 이하 전부 토큰 필수 ──
    const auth = _mobileCheckToken(String(data.token || ''));
    if (!auth.ok) return auth;

    if (action === 'LENS_M_ORDERS')       return mobileGetOrders(ss, +data.days || 30);
    if (action === 'LENS_M_SET_ESTSHIP')  return mobileSetEstShipDate(String(data.orderNo||''), String(data.estShipDt||''));
    if (action === 'LENS_M_LOGOUT')       return mobileLogout(String(data.token||''));

    return { ok:false, error:'Unknown mobile action: ' + action };
  }catch(err){
    return { ok:false, error: err.toString() };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  2. 인증 — PIN 로그인 → 세션토큰
// ─────────────────────────────────────────────────────────────────────────────
function mobileLogin(pin){
  const p = PropertiesService.getScriptProperties();
  const realPin = String(p.getProperty('MOBILE_PIN') || '').trim();
  if (!realPin) return { ok:false, error:'서버에 PIN이 설정되지 않았습니다. GAS 편집기에서 mobileSetup() 를 먼저 실행하세요.' };

  // 잠금 확인
  const lockedUntil = +p.getProperty('MOBILE_PIN_LOCKED_UNTIL') || 0;
  if (lockedUntil > Date.now()){
    const leftMin = Math.ceil((lockedUntil - Date.now()) / 60000);
    return { ok:false, locked:true, error:'PIN을 여러 번 틀려 잠겼습니다. ' + leftMin + '분 후 다시 시도하세요.' };
  }

  pin = String(pin || '').trim();
  if (pin !== realPin){
    const fail = (+p.getProperty('MOBILE_PIN_FAIL') || 0) + 1;
    p.setProperty('MOBILE_PIN_FAIL', String(fail));
    if (fail >= MOBILE_PIN_MAX_FAIL){
      p.setProperty('MOBILE_PIN_LOCKED_UNTIL', String(Date.now() + MOBILE_PIN_LOCK_MS));
      p.setProperty('MOBILE_PIN_FAIL', '0');
      _mobileTelegram('🚨 큐토모바일 PIN이 ' + MOBILE_PIN_MAX_FAIL + '회 틀려 10분간 잠겼습니다. 본인이 아니라면 PIN을 바꾸세요.');
      return { ok:false, locked:true, error:'PIN을 ' + MOBILE_PIN_MAX_FAIL + '회 틀려 10분간 잠겼습니다.' };
    }
    return { ok:false, error:'PIN이 맞지 않습니다. (남은 시도 ' + (MOBILE_PIN_MAX_FAIL - fail) + '회)' };
  }

  // 성공 → 실패 카운터 리셋 + 토큰 발급
  p.setProperty('MOBILE_PIN_FAIL', '0');
  const token = Utilities.getUuid().replace(/-/g,'') + Utilities.getUuid().replace(/-/g,'').slice(0,16);
  const expiresAt = Date.now() + MOBILE_TOKEN_TTL_MS;
  const tokens = _mobileLoadTokens();
  tokens[token] = expiresAt;
  _mobileSaveTokens(tokens);
  return { ok:true, token: token, expiresAt: expiresAt, mobileVersion: MOBILE_VERSION };
}

function mobileLogout(token){
  const tokens = _mobileLoadTokens();
  delete tokens[token];
  _mobileSaveTokens(tokens);
  return { ok:true };
}

function _mobileCheckToken(token){
  if (!token) return { ok:false, needLogin:true, error:'로그인이 필요합니다.' };
  const tokens = _mobileLoadTokens();
  const exp = +tokens[token] || 0;
  if (!exp) return { ok:false, needLogin:true, error:'세션이 유효하지 않습니다. 다시 로그인하세요.' };
  if (exp < Date.now()){
    delete tokens[token]; _mobileSaveTokens(tokens);
    return { ok:false, needLogin:true, error:'세션이 만료됐습니다. 다시 로그인하세요.' };
  }
  return { ok:true };
}

/** 토큰 저장소 — 만료된 것은 읽을 때 자동 정리 (무한 증식 방지) */
function _mobileLoadTokens(){
  const raw = PropertiesService.getScriptProperties().getProperty('MOBILE_TOKENS') || '{}';
  let obj; try { obj = JSON.parse(raw); } catch(e) { obj = {}; }
  const now = Date.now();
  let changed = false;
  Object.keys(obj).forEach(function(k){ if ((+obj[k]||0) < now){ delete obj[k]; changed = true; } });
  if (changed) _mobileSaveTokens(obj);
  return obj;
}
function _mobileSaveTokens(obj){
  PropertiesService.getScriptProperties().setProperty('MOBILE_TOKENS', JSON.stringify(obj));
}

// ─────────────────────────────────────────────────────────────────────────────
//  3. QSM 호출 — 확장 service_worker.js 와 동일 규격을 GAS로 이식
// ─────────────────────────────────────────────────────────────────────────────
/** QSM 인증서 발급/캐시. 확장의 _getQsmCertKey 와 같은 역할(4시간 캐시). */
function _mobileGetCertKey(forceRefresh){
  const cache = CacheService.getScriptCache();
  if (!forceRefresh){
    const c = cache.get('QSM_CERT_KEY');
    if (c) return c;
  }
  const p = PropertiesService.getScriptProperties();
  const apiKey = p.getProperty('QSM_API_KEY');
  const userId = p.getProperty('QSM_USER_ID');
  const pwd    = p.getProperty('QSM_PASSWORD');
  if (!apiKey || !userId || !pwd){
    throw new Error('QSM 인증정보가 없습니다. GAS 편집기에서 mobileSetup() 를 실행해 API키/ID/비번을 저장하세요.');
  }

  // 확장과 동일하게 엔드포인트 2종을 순서대로 시도 (A 실패 시 B)
  const attempts = [];
  const eps = [
    { label:'REST POST',
      url:'https://api.qoo10.jp/GMKT.INC.Front.QAPIService/ebayjapan.qapi/CertificationAPI.CreateCertificationKey',
      opt:{ method:'post',
            contentType:'application/x-www-form-urlencoded',
            headers:{ 'GiosisCertificationKey': apiKey, 'QAPIVersion':'1.0' },
            payload:{ returnType:'application/json', user_id:userId, pwd:pwd },
            muteHttpExceptions:true } },
    { label:'GET (SG-style)',
      url:'https://api.qoo10.jp/GMKT.INC.Front.QAPIService/Certification.api/CreateCertificationKey'
          + '?key=' + encodeURIComponent(apiKey)
          + '&user_id=' + encodeURIComponent(userId)
          + '&pwd=' + encodeURIComponent(pwd),
      opt:{ method:'get', muteHttpExceptions:true } }
  ];

  for (var i = 0; i < eps.length; i++){
    try{
      const r = UrlFetchApp.fetch(eps[i].url, eps[i].opt);
      const text = r.getContentText();
      var certKey = '', code = '', msg = '';
      try{
        const j = JSON.parse(text);
        certKey = j.ResultObject || j.resultObject || '';
        code = j.ResultCode !== undefined ? j.ResultCode : j.resultCode;
        msg  = j.ResultMsg || j.resultMsg || '';
      }catch(e){
        const m  = text.match(/<ResultObject>([^<]+)<\/ResultObject>/);
        const cm = text.match(/<ResultCode>([^<]+)<\/ResultCode>/);
        const mm = text.match(/<ResultMsg>([^<]+)<\/ResultMsg>/);
        if (m)  certKey = m[1];
        if (cm) code = cm[1];
        if (mm) msg = mm[1];
      }
      attempts.push(eps[i].label + ' → status=' + r.getResponseCode() + ' code=' + code + ' msg=' + msg);
      if (certKey && String(certKey).length > 5){
        cache.put('QSM_CERT_KEY', String(certKey), MOBILE_CERT_TTL_SEC);
        return String(certKey);
      }
    }catch(err){
      attempts.push(eps[i].label + ' → 예외: ' + err.message);
    }
  }
  throw new Error('QSM 인증서 발급 실패 — ' + attempts.join(' | '));
}

/** QAPI 단건 호출 (확장 _qsmApiFetch 와 동일 규격) */
function _mobileQsmCall(method, params, version, certKey){
  const url = 'https://api.qoo10.jp/GMKT.INC.Front.QAPIService/ebayjapan.qapi/' + method;
  const payload = { returnType: 'application/json' };
  Object.keys(params || {}).forEach(function(k){ payload[k] = params[k]; });
  const r = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    headers: { 'GiosisCertificationKey': certKey, 'QAPIVersion': String(version || '1.0') },
    payload: payload,
    muteHttpExceptions: true
  });
  const text = r.getContentText();
  var j; try { j = JSON.parse(text); } catch(e) { j = { _raw: text.slice(0, 500) }; }
  const code = (j.ResultCode !== undefined) ? j.ResultCode : j.resultCode;
  return {
    ok: (code === 0 || code === '0'),
    code: code,
    msg: j.ResultMsg || j.resultMsg || '',
    result: j.ResultObject || j.resultObject,
    _raw: j._raw
  };
}

/** 인증서 만료(-110/-130 등) 시 1회 재발급 후 재시도 — 확장 _qsmCall 과 동일 방어 */
function _mobileQsmCallRetry(method, params, version){
  var key = _mobileGetCertKey(false);
  var res = _mobileQsmCall(method, params, version, key);
  if (!res.ok && (res.code === -110 || res.code === -130 || /key|cert|auth/i.test(String(res.msg||'')))){
    key = _mobileGetCertKey(true);
    res = _mobileQsmCall(method, params, version, key);
  }
  return res;
}

// ─────────────────────────────────────────────────────────────────────────────
//  4. 기능 ① 주문확인 + ② 발주하기(소싱URL 매칭)
//     확장 popup.js mirrorQsmOrders() 와 동일 규격:
//     ShippingStat 1·2·3 을 각각 조회 → OrderNo 기준 중복 제거
// ─────────────────────────────────────────────────────────────────────────────
function mobileGetOrders(ss, days){
  const sd = _mobileYmd(new Date(Date.now() - (days || 30) * 864e5));
  const ed = _mobileYmd(new Date());

  var collected = [], anyOk = false, lastMsg = '';
  ['1','2','3'].forEach(function(st){
    try{
      const res = _mobileQsmCallRetry('ShippingBasic.GetShippingInfo_v2',
        { search_Sdate: sd, search_Edate: ed, ShippingStat: st }, '1.0');
      if (res.ok && Array.isArray(res.result)){
        anyOk = true;
        res.result.forEach(function(o){ o._stat = st; });
        collected = collected.concat(res.result);
      } else if (res.code || res.msg){
        lastMsg = String(res.code || '') + ' ' + String(res.msg || '');
      }
    }catch(err){ lastMsg = err.message; }
  });

  if (!anyOk && !collected.length){
    return { ok:false, error:'QSM 주문 조회 실패' + (lastMsg ? ' (' + lastMsg + ')' : '') };
  }

  // OrderNo 기준 중복 제거 (확장과 동일)
  const seen = {};
  const orders = collected.filter(function(o){
    const k = o.OrderNo || o.orderNo || o.packNo || '';
    if (!k) return true;
    if (seen[k]) return false;
    seen[k] = 1; return true;
  });

  // 소싱URL 맵 (📦 상품관리 A열=ItemCode, F열=소싱URL) + 기획세트 구성품
  const srcMap = _mobileBuildSourceMap(ss);
  const bundleMap = _mobileBuildBundleMap(ss);

  const out = orders.map(function(o){
    const itemCode = String(_mobilePick(o, ['ItemCode','itemCode','GoodsCode','goodsCode'], ['itemcode','goodscode']) || '').replace(/[^\d]/g,'');
    const comps = bundleMap[itemCode] || [];
    var sources;
    if (comps.length > 1){
      sources = comps.map(function(c, i){
        return { label: (c.memo || String.fromCharCode(65+i)).trim().charAt(0) || String.fromCharCode(65+i),
                 name: c.name || '', url: c.url || '' };
      });
    } else {
      const u = srcMap[itemCode] || '';
      sources = u ? [{ label:'발주', name:'', url:u }] : [];
    }
    return {
      orderNo:  String(_mobilePick(o, ['OrderNo','orderNo','packNo','ordNo'], ['orderno','packno','ordno']) || ''),
      stat:     o._stat,
      statText: o._stat === '1' ? '🆕 신규주문' : o._stat === '2' ? '📦 배송요청' : o._stat === '3' ? '🚚 배송준비' : '-',
      name:     String(_mobilePick(o, ['GoodsName','ItemTitle','itemTitle','goodsName','ItemName','goodsNm','itemNm'], ['itemtitle','goodsnm','goodsname','itemname','title','prdnm']) || '-'),
      qty:      parseInt(_mobilePick(o, ['OrderQty','orderQty','Qty','qty','GoodsQty','ItemQty','BuyQty','ordQty','OrderCnt'], ['orderqty','goodsqty','itemqty','buyqty','ordqty','ordercnt']), 10) || 1,
      price:    +(_mobilePick(o, ['OrderPrice','orderPrice','paymentAmt','settleAmt','price','sellPrice','payAmt'], ['orderprice','paymentamt','settleamt','payamt','amount']) || 0),
      buyer:    String(_mobilePick(o, ['BuyerName','buyerName','buyer','receiverName','ReceiverName','OrdererName','buyerNm','receiverNm'], ['buyername','buyernm','receivername','receivernm','orderer']) || '-'),
      orderDate:String(_mobilePick(o, ['OrderDate','orderDate','OrderDt','ordDt'], ['orderdate','orderdt']) || ''),
      itemCode: itemCode,
      qoo10Url: itemCode ? ('https://www.qoo10.jp/g/' + itemCode) : '',
      sources:  sources
    };
  });

  // 처리 급한 순서로: 신규(1) → 배송요청(2) → 배송준비(3)
  out.sort(function(a,b){ return String(a.stat).localeCompare(String(b.stat)); });

  return { ok:true, orders: out, total: out.length, days: days || 30,
           counts: { s1: out.filter(function(x){return x.stat==='1';}).length,
                     s2: out.filter(function(x){return x.stat==='2';}).length,
                     s3: out.filter(function(x){return x.stat==='3';}).length } };
}

/** 📦 상품관리 A열(ItemCode) → F열(소싱URL) 맵 */
function _mobileBuildSourceMap(ss){
  const map = {};
  try{
    const sh = ss.getSheetByName('📦 상품관리');
    if (!sh) return map;
    const lastRow = sh.getLastRow();
    if (lastRow < 2) return map;
    const vals = sh.getRange(2, 1, lastRow - 1, 6).getValues();   // A~F
    vals.forEach(function(r){
      const code = String(r[0] || '').replace(/[^\d]/g,'');
      const url  = String(r[5] || '').trim();
      if (code && url) map[code] = url;
    });
  }catch(e){ Logger.log('[Mobile] 소싱맵 오류: ' + e.message); }
  return map;
}

/** 🎁 기획세트 → { ItemCode: [구성품…] } */
function _mobileBuildBundleMap(ss){
  const map = {};
  try{
    const r = lensBundleLoad(ss);
    if (r && r.ok && r.bundles){
      Object.keys(r.bundles).forEach(function(code){
        map[String(code).replace(/[^\d]/g,'')] = r.bundles[code];
      });
    }
  }catch(e){ Logger.log('[Mobile] 기획세트맵 오류: ' + e.message); }
  return map;
}

// ═════════════════════════════════════════════════════════════════════════════
//  ★ 기능 ④ 주문알림 — 5분마다 QSM을 확인해 새 주문이 생기면 알림
// -----------------------------------------------------------------------------
//  구조: 확장(service_worker.js)의 _pollNewOrders 를 GAS 시간기반 트리거로 이식.
//    ① 최근 3일 주문번호를 모두 모은다 (신규주문·배송요청·배송준비)
//    ② 이전 스냅샷에 없던 주문번호 = 신규
//    ③ 신규가 있으면 텔레그램으로 알림 + 앱이 읽어갈 수 있게 보관
//
//  ⚠️ 최초 실행 시에는 알림을 보내지 않는다 —
//     기존 주문 수십 건을 전부 "신규"로 오인해 알림 폭탄이 되기 때문.
//     첫 실행은 스냅샷만 저장하고 조용히 끝낸다(확장과 동일한 방어).
//
//  ⚠️ "실시간"의 한계: 큐텐은 주문이 들어왔을 때 우리에게 먼저 알려주는 기능
//     (웹훅)이 없다. 그래서 우리 쪽에서 주기적으로 물어보는 방식뿐이고,
//     최소 간격은 1분이다. 즉 최대 1~5분 지연이 생긴다 — 진짜 0초 실시간은 불가능.
// ═════════════════════════════════════════════════════════════════════════════

/** ★ 편집기에서 1회 실행 — 5분마다 자동 확인 켜기 */
function mobileEnableOrderAlert(){
  // 기존 트리거 정리 (중복 등록 방지 — 안 하면 알림이 2배, 3배로 온다)
  const olds = ScriptApp.getProjectTriggers();
  let removed = 0;
  olds.forEach(function(t){
    if (t.getHandlerFunction() === 'mobileOrderPoll'){ ScriptApp.deleteTrigger(t); removed++; }
  });
  ScriptApp.newTrigger('mobileOrderPoll').timeBased().everyMinutes(5).create();
  const out = '✅ 주문알림 켜짐 (5분마다 확인)' + (removed ? ' · 기존 트리거 ' + removed + '개 정리' : '')
            + '\n\n⚠️ 첫 실행은 알림을 보내지 않고 현재 주문 목록만 기억합니다(기존 주문을 신규로 오인 방지).'
            + '\n   그 다음 새 주문부터 알림이 옵니다.';
  Logger.log(out);
  return out;
}

/** ★ 편집기에서 1회 실행 — 주문알림 끄기 */
function mobileDisableOrderAlert(){
  const olds = ScriptApp.getProjectTriggers();
  let removed = 0;
  olds.forEach(function(t){
    if (t.getHandlerFunction() === 'mobileOrderPoll'){ ScriptApp.deleteTrigger(t); removed++; }
  });
  const out = removed ? ('🔕 주문알림 꺼짐 (트리거 ' + removed + '개 삭제)') : 'ℹ️ 켜져 있는 주문알림 트리거가 없습니다.';
  Logger.log(out); return out;
}

/** ★ 편집기에서 실행 — 알림이 잘 가는지 테스트 (실제 주문과 무관한 시험 발송) */
function mobileTestAlert(){
  const chatId = PropertiesService.getScriptProperties().getProperty('TELEGRAM_CHAT_ID');
  if (!chatId) {
    const out = '❌ TELEGRAM_CHAT_ID 가 없습니다.\n'
              + '텔레그램에서 봇에게 아무 메시지나 보내면 봇이 Chat ID를 알려줍니다.\n'
              + '그 숫자를 mobileSetup() 의 TELEGRAM_CHAT_ID 에 넣고 실행하세요.';
    Logger.log(out); return out;
  }
  const r = _mobileTelegram('🔔 <b>큐토 알림 테스트</b>\n이 메시지가 보이면 주문알림이 정상 동작합니다.');

  // ⚠️ "보냈습니다"라고 끝내면 안 된다 — 텔레그램이 거부해도 사장님은 성공한 줄 안다.
  //    (CLAUDE.md 원칙: "성공(ok)이 곧 실제 반영을 의미하는지 의심할 것")
  if (r && r.ok === false){
    const desc = String(r.description || r.error || '');
    let hint = '';
    if (/chat not found/i.test(desc)){
      hint = '\n\n원인: 이 Chat ID로는 메시지를 보낼 수 없습니다.\n'
           + '  텔레그램 봇은 **사용자가 먼저 말을 걸어야** 메시지를 보낼 수 있습니다.\n\n'
           + '해결 순서:\n'
           + '  ① mobileShowBotInfo 실행 → 나오는 t.me 링크 클릭\n'
           + '  ② 봇 대화창에서 [시작/START] 누르거나 아무 메시지 보내기\n'
           + '  ③ mobileFindTelegramChatId 실행 → 올바른 ID로 자동 교체\n'
           + '  ④ 이 함수(mobileTestAlert) 다시 실행';
    } else if (/bot was blocked/i.test(desc)){
      hint = '\n\n원인: 봇을 차단하셨습니다. 텔레그램에서 봇 대화창 → 차단 해제하세요.';
    } else if (/unauthorized/i.test(desc)){
      hint = '\n\n원인: 봇 토큰이 잘못됐거나 폐기됐습니다. BotFather에서 /mybots → API Token 확인 후 telegram.gs 를 고치세요.';
    }
    const out = '❌ 전송 실패 (Chat ID: ' + chatId + ')\n텔레그램 응답: ' + desc + hint;
    Logger.log(out); return out;
  }

  const out = '✅ 테스트 메시지를 보냈습니다. 텔레그램을 확인하세요. (Chat ID: ' + chatId + ')';
  Logger.log(out); return out;
}

/** ★ Chat ID를 까먹었을 때 — 편집기에서 실행하면 찾아서 자동 저장해줍니다.
 *
 *  원래는 봇에게 메시지를 보내면 봇이 Chat ID를 답장해줍니다(telegram.gs).
 *  그런데 그건 "웹훅"이 제대로 걸려 있어야만 동작합니다. 웹훅 URL이 어긋나
 *  있으면 봇이 아무 답도 안 해서 방법이 없어 보이는데, 그때 이 함수를 씁니다.
 *
 *  동작: 텔레그램에 "최근에 누가 말을 걸었나"를 직접 물어봅니다(getUpdates).
 *  ⚠️ getUpdates는 웹훅이 걸려 있으면 텔레그램이 거부합니다(둘은 동시 사용 불가).
 *     그래서 웹훅을 잠시 해제 → 조회 → **원래 URL 그대로 복원** 합니다.
 *     원래 URL을 제 맘대로 바꾸지 않습니다(현재 설정을 훼손하지 않기 위함).
 */
function mobileFindTelegramChatId(){
  try{
    // ★ 2026-08-16: 토큰이 스크립트 속성으로 이관되면서 TELEGRAM_API_BASE가 빈 문자열일 수 있다
    //   (파일은 있는데 속성 미설정). 두 경우를 구분해서 안내한다.
    if (typeof TELEGRAM_API_BASE === 'undefined'){
      const e1 = '❌ telegram.gs 가 이 프로젝트에 없습니다. 먼저 telegram.gs 를 추가하세요.';
      Logger.log(e1); return e1;
    }
    if (!TELEGRAM_API_BASE){
      const e0 = '❌ 스크립트 속성 TELEGRAM_BOT_TOKEN 미설정 — 프로젝트 설정 → 스크립트 속성에서 추가하세요.';
      Logger.log(e0); return e0;
    }

    const j = function(url, opt){
      const r = UrlFetchApp.fetch(url, opt || { muteHttpExceptions:true });
      try { return JSON.parse(r.getContentText()); } catch(e){ return { ok:false, _raw:r.getContentText() }; }
    };

    // 1) 현재 웹훅 상태 확인
    const info = j(TELEGRAM_API_BASE + '/getWebhookInfo');
    const hadUrl = (info && info.result && info.result.url) ? String(info.result.url) : '';

    // 2) 웹훅이 있으면 잠시 해제 (getUpdates 와 동시 사용 불가)
    if (hadUrl) j(TELEGRAM_API_BASE + '/deleteWebhook');

    // 3) 최근 대화 조회
    const up = j(TELEGRAM_API_BASE + '/getUpdates');

    // 4) ★ 원래 웹훅 URL 그대로 복원 — 실패하면 크게 알린다(조용히 넘기면 봇이 죽는다)
    let restoreNote = '';
    if (hadUrl){
      const rs = j(TELEGRAM_API_BASE + '/setWebhook', {
        method:'post', contentType:'application/json',
        payload: JSON.stringify({ url: hadUrl }), muteHttpExceptions:true
      });
      restoreNote = (rs && rs.ok)
        ? '\n(웹훅 원래대로 복원됨)'
        : '\n🚨 웹훅 복원 실패! setupTelegramWebhook() 를 수동으로 실행하세요.';
    }

    // 5) Chat ID 추출
    const found = {};
    const list = (up && up.result) ? up.result : [];
    list.forEach(function(u){
      const m = u.message || u.edited_message || u.channel_post
             || (u.callback_query && u.callback_query.message);
      if (m && m.chat && m.chat.id != null){
        const nm = [m.chat.first_name, m.chat.last_name].filter(Boolean).join(' ')
                || m.chat.username || m.chat.title || '';
        found[String(m.chat.id)] = nm;
      }
    });
    const ids = Object.keys(found);

    if (!ids.length){
      const out = '❌ 최근 대화 기록이 없습니다.\n\n'
        + '해결: 텔레그램에서 봇에게 아무 메시지나 하나 보낸 뒤(예: "안녕"),\n'
        + '이 함수(mobileFindTelegramChatId)를 다시 실행하세요.\n'
        + '※ 텔레그램은 최근 24시간 기록만 보관하고, 웹훅이 이미 가져간 메시지는 여기 안 남습니다.'
        + restoreNote;
      Logger.log(out); return out;
    }

    // 6) 하나뿐이면 자동 저장 / 여러 개면 고르도록 보여주기만
    let out;
    if (ids.length === 1){
      PropertiesService.getScriptProperties().setProperty('TELEGRAM_CHAT_ID', ids[0]);
      out = '✅ Chat ID 찾음: ' + ids[0] + ' (' + (found[ids[0]] || '이름없음') + ')\n'
          + '   → 자동으로 저장했습니다. mobileTestAlert 를 실행해 알림이 오는지 확인하세요.'
          + restoreNote;
    } else {
      out = '⚠️ 대화 상대가 여러 개입니다 — 어느 것이 사장님인지 골라주세요:\n'
          + ids.map(function(id){ return '   • ' + id + '  (' + (found[id] || '이름없음') + ')'; }).join('\n')
          + '\n\n맞는 숫자를 mobileSetup() 의 TELEGRAM_CHAT_ID 에 직접 넣고 실행하세요.'
          + restoreNote;
    }
    Logger.log(out); return out;

  }catch(err){
    const out = '❌ 오류: ' + err.message
              + '\n웹훅이 해제된 채로 남았을 수 있습니다 — setupTelegramWebhook() 를 실행해 복원하세요.';
    Logger.log(out); return out;
  }
}

/** ★ 내 봇이 뭐였는지 모를 때 — 봇 이름(@아이디)을 알려줍니다.
 *
 *  텔레그램에서 "봇"을 검색하면 BotFather(봇을 만들어주는 관리자 봇)가 먼저 나와서
 *  거기에 말을 걸기 쉬운데, 그건 사장님 봇이 아닙니다. 이 함수로 진짜 이름을 확인하고
 *  텔레그램 검색창에 그 @아이디를 그대로 붙여넣으세요.
 */
function mobileShowBotInfo(){
  try{
    if (typeof TELEGRAM_API_BASE === 'undefined'){
      const e1 = '❌ telegram.gs 가 이 프로젝트에 없습니다.';
      Logger.log(e1); return e1;
    }
    if (!TELEGRAM_API_BASE){
      const e0 = '❌ 스크립트 속성 TELEGRAM_BOT_TOKEN 미설정 — 프로젝트 설정 → 스크립트 속성에서 추가하세요.';
      Logger.log(e0); return e0;
    }
    const r = UrlFetchApp.fetch(TELEGRAM_API_BASE + '/getMe', { muteHttpExceptions:true });
    const j = JSON.parse(r.getContentText());
    if (!j.ok){
      const e2 = '❌ 봇 정보를 못 가져왔습니다: ' + (j.description || r.getContentText())
               + '\n(봇 토큰이 만료됐거나 잘못됐을 수 있습니다 — BotFather에서 /mybots 로 확인하세요)';
      Logger.log(e2); return e2;
    }
    const b = j.result;
    const out = '🤖 사장님 봇 정보\n'
      + '  이름   : ' + (b.first_name || '') + '\n'
      + '  아이디 : @' + b.username + '   ← 텔레그램 검색창에 이걸 그대로 붙여넣으세요\n'
      + '  링크   : https://t.me/' + b.username + '   ← 눌러도 바로 열립니다\n\n'
      + '이 봇과의 대화창에서 아무 메시지나 보낸 뒤,\n'
      + 'mobileFindTelegramChatId 를 실행하면 Chat ID가 자동 저장됩니다.';
    Logger.log(out); return out;
  }catch(err){
    const out = '❌ 오류: ' + err.message;
    Logger.log(out); return out;
  }
}

/** 지금 저장된 Chat ID가 뭔지만 보고 싶을 때 (마스킹 없이 그대로 표시) */
function mobileShowTelegramChatId(){
  const id = PropertiesService.getScriptProperties().getProperty('TELEGRAM_CHAT_ID');
  const out = id ? ('현재 저장된 Chat ID: ' + id) : '❌ 저장된 Chat ID가 없습니다. mobileFindTelegramChatId() 를 실행하세요.';
  Logger.log(out); return out;
}

/** 5분마다 자동 실행되는 본체 */
function mobileOrderPoll(){
  try{
    const p = PropertiesService.getScriptProperties();

    // 최근 3일 (신규 주문은 항상 최근이라 3일이면 충분 — 조회량도 줄어듦)
    const sd = _mobileYmd(new Date(Date.now() - 3 * 864e5));
    const ed = _mobileYmd(new Date());

    const byNo = {};
    let authFail = false;
    ['1','2','3'].forEach(function(st){
      if (authFail) return;
      const res = _mobileQsmCallRetry('ShippingBasic.GetShippingInfo_v2',
        { search_Sdate: sd, search_Edate: ed, ShippingStat: st }, '1.0');
      if (res.code === -110 || res.code === -130){ authFail = true; return; }
      if (res.ok && Array.isArray(res.result)){
        res.result.forEach(function(o){
          const no = String(_mobilePick(o, ['OrderNo','orderNo','packNo','ordNo'], ['orderno','packno','ordno']) || '').trim();
          if (no && !byNo[no]){ o._stat = st; byNo[no] = o; }
        });
      }
    });

    if (authFail){
      // 인증 만료는 조용히 넘기지 않는다 — 알림이 멈춘 걸 모르면 주문을 놓친다.
      // 단 6시간에 1번만 알려 스팸이 되지 않게 한다.
      const last = +p.getProperty('MOBILE_POLL_AUTHFAIL_NOTIFIED') || 0;
      if (Date.now() - last > 6 * 3600 * 1000){
        p.setProperty('MOBILE_POLL_AUTHFAIL_NOTIFIED', String(Date.now()));
        _mobileTelegram('⚠️ <b>큐토 주문알림 중단</b>\nQSM 인증이 만료돼 주문을 확인하지 못하고 있습니다.\n앱스크립트에서 <code>mobileTestQsm</code> 을 실행해 확인해주세요.');
      }
      return;
    }

    const allNos = Object.keys(byNo);
    if (!allNos.length) return;

    const snapRaw = p.getProperty('MOBILE_ORDER_SNAPSHOT') || '';
    const snapArr = snapRaw ? snapRaw.split(',') : [];
    const snap = {};
    snapArr.forEach(function(n){ snap[n] = 1; });
    const isFirstRun = snapArr.length === 0;

    const newNos = allNos.filter(function(no){ return !snap[no]; });

    // 스냅샷 갱신 — 최근 2000개만 유지 (스크립트 속성 1개당 9KB 제한 방어)
    let merged = snapArr.concat(newNos);
    if (merged.length > 2000) merged = merged.slice(merged.length - 2000);
    p.setProperty('MOBILE_ORDER_SNAPSHOT', merged.join(','));
    p.setProperty('MOBILE_POLL_LAST_RUN', String(Date.now()));

    // ★ 첫 실행은 알림 없이 스냅샷만 저장 (기존 주문 = 신규 오인 방지)
    if (isFirstRun){
      Logger.log('[Mobile-Poll] 최초 실행 — 기존 주문 ' + allNos.length + '건 기억만 하고 알림 생략');
      return;
    }
    if (!newNos.length) return;

    // ── 알림 본문 만들기 ──
    const lines = newNos.slice(0, 5).map(function(no){
      const o = byNo[no];
      const nm = String(_mobilePick(o, ['GoodsName','ItemTitle','itemTitle','goodsName','ItemName'], ['goodsname','itemname','title']) || '').slice(0, 34);
      const qty = parseInt(_mobilePick(o, ['OrderQty','orderQty','Qty','qty','GoodsQty','ItemQty'], ['orderqty','goodsqty','itemqty']), 10) || 1;
      return '• ' + nm + ' × ' + qty;
    });
    const more = newNos.length > 5 ? ('\n…외 ' + (newNos.length - 5) + '건') : '';
    const msg = '🎉 <b>신규 주문 ' + newNos.length + '건</b>\n' + lines.join('\n') + more;

    _mobileTelegram(msg);

    // 앱이 배지/알림에 쓸 수 있게 최근 알림 내용 보관 (앱이 열려있을 때 읽어감)
    p.setProperty('MOBILE_LAST_ALERT', JSON.stringify({
      at: Date.now(), count: newNos.length, orderNos: newNos.slice(0, 20)
    }));

    Logger.log('[Mobile-Poll] 신규 주문 ' + newNos.length + '건 감지 → 알림 발송');
  }catch(err){
    Logger.log('[Mobile-Poll] 오류: ' + err.message);
  }
}

/** 알림 동작 상태 확인 — 편집기에서 실행 */
function mobileCheckAlert(){
  const p = PropertiesService.getScriptProperties();
  const trg = ScriptApp.getProjectTriggers().filter(function(t){ return t.getHandlerFunction()==='mobileOrderPoll'; });
  const last = +p.getProperty('MOBILE_POLL_LAST_RUN') || 0;
  const snap = (p.getProperty('MOBILE_ORDER_SNAPSHOT')||'').split(',').filter(Boolean).length;
  const out = [
    '트리거      : ' + (trg.length ? '✅ 켜짐 (' + trg.length + '개)' : '❌ 꺼짐 — mobileEnableOrderAlert() 실행하세요'),
    '마지막 확인 : ' + (last ? new Date(last).toLocaleString('ko-KR') : '(아직 없음)'),
    '기억중 주문 : ' + snap + '건',
    '텔레그램    : ' + (p.getProperty('TELEGRAM_CHAT_ID') ? '✅ 설정됨' : '❌ Chat ID 없음')
  ].join('\n');
  Logger.log(out); return out;
}

// ─────────────────────────────────────────────────────────────────────────────
//  5. 기능 ③ 발송예정일 입력 (= 배송준비 전환)
//     ⚠️ 라이브 주문을 실제로 바꾸는 동작. 앱에서도 확인창을 띄우지만
//        서버에서도 형식을 재검증한다(브라우저 검증만 믿지 않는다).
// ─────────────────────────────────────────────────────────────────────────────
function mobileSetEstShipDate(orderNo, estShipDt){
  orderNo = String(orderNo || '').trim();
  if (!/^\d{5,}$/.test(orderNo)) return { ok:false, error:'주문번호 형식이 올바르지 않습니다: ' + orderNo };

  // 'YYYY-MM-DD' 또는 'YYYYMMDD' 둘 다 허용 → yyyyMMdd 로 정규화
  var ymd = String(estShipDt || '').replace(/[^\d]/g, '');
  if (!/^\d{8}$/.test(ymd)) return { ok:false, error:'발송예정일 형식이 올바르지 않습니다(YYYY-MM-DD): ' + estShipDt };

  // 과거 날짜 방어 — 오늘 이전이면 거부 (실수로 옛 날짜 넣는 것 차단)
  const today = _mobileYmd(new Date());
  if (ymd < today) return { ok:false, error:'발송예정일이 과거입니다(' + ymd + '). 오늘 이후 날짜를 입력하세요.' };

  const res = _mobileQsmCallRetry('ShippingBasic.SetSellerCheckYN_V2',
    { OrderNo: orderNo, EstShipDt: ymd }, '1.0');

  if (!res.ok){
    return { ok:false, error:'QSM 반영 실패 [' + res.code + '] ' + (res.msg || res._raw || ''), orderNo: orderNo };
  }
  return { ok:true, orderNo: orderNo, estShipDt: ymd, msg: '배송준비로 전환됐습니다.' };
}

// ─────────────────────────────────────────────────────────────────────────────
//  6. 공용 유틸
// ─────────────────────────────────────────────────────────────────────────────
/** Date → 'YYYYMMDD' (한국 시간대 기준) */
function _mobileYmd(d){
  return Utilities.formatDate(d, 'Asia/Seoul', 'yyyyMMdd');
}

/** 확장 popup.js 의 pick() 과 동일 — 필드명 케이싱/표기가 응답마다 달라 자동 탐색 */
function _mobilePick(o, exact, contains){
  for (var i = 0; i < exact.length; i++){
    const k = exact[i];
    if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  }
  const keys = Object.keys(o);
  for (var j = 0; j < (contains || []).length; j++){
    const pat = contains[j];
    for (var m = 0; m < keys.length; m++){
      const lk = keys[m].toLowerCase();
      if (lk.indexOf(pat) >= 0 && o[keys[m]] !== undefined && o[keys[m]] !== null
          && o[keys[m]] !== '' && typeof o[keys[m]] !== 'object') return o[keys[m]];
    }
  }
  return '';
}

/** 텔레그램 보조 알림 — Chat ID가 설정돼 있을 때만 전송(없으면 조용히 통과)
 *  @return {Object|undefined} 텔레그램 API 응답 (호출부가 성공 여부를 확인할 수 있게 그대로 반환) */
function _mobileTelegram(text){
  try{
    const chatId = PropertiesService.getScriptProperties().getProperty('TELEGRAM_CHAT_ID');
    if (!chatId) return { ok:false, description:'TELEGRAM_CHAT_ID 미설정' };
    if (typeof sendTelegramMessage !== 'function') return { ok:false, description:'telegram.gs 없음' };
    return sendTelegramMessage(chatId, text);
  }catch(e){
    Logger.log('[Mobile] 텔레그램 전송 실패: ' + e.message);
    return { ok:false, description:e.message };
  }
}
