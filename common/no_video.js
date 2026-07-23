/* ══════════════════════════════════════════════════════════════════════════
   common/no_video.js — 동영상 업로드 절대 차단 (QNV)

   ★ 규칙: 예외 없음. 제조사 공식 영상, 유튜브 영상, 직접 제작 영상 등 출처를
     불문하고 어떤 동영상도 이 시스템을 통해 업로드하지 않는다.

   다층 방어 중 **판정 로직의 단일 정본**이다. 각 층은 여기 함수를 부르기만 한다:
     ① API payload 최종 검증  popup `_qsmCall` + service_worker `QSM_API_CALL`
     ② UI 차단               파일 선택/드롭/붙여넣기에서 video MIME·확장자 거부
     ③ AI 생성물 차단         프롬프트 금지 + 응답 HTML에서 영상 태그 제거
     ④ 회귀 테스트           test/no_video.test.js

   ⚠️ 맨 단어 'video'를 매칭하지 말 것 — 큐텐 공식 브랜드 목록에 **VIDEOJOCKEY**가
      있다. 브랜드명이 들어간 정상 상품이 통째로 차단된다. 그래서 아래 패턴은
      **태그(<video)·임베드 URL·파일 확장자·data URI** 형태만 잡는다.
   ══════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var QNV = {};

  /** 영상 태그·임베드 컨테이너 */
  var RE_TAG = /<\s*(video|iframe|embed|object)\b/i;
  /** <source type="video/..."> — <picture> 안의 이미지 source는 걸리지 않는다 */
  var RE_SOURCE = /<\s*source\b[^>]*type\s*=\s*["']?\s*video\//i;
  /** 영상 플랫폼 URL */
  var RE_HOST = /(?:youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|dailymotion\.com|nicovideo\.jp|bilibili\.com)/i;
  /** 영상 파일 확장자 (경로 끝 / 쿼리 / 따옴표 앞) */
  var RE_EXT = /\.(mp4|mov|avi|webm|mkv|m4v|flv|wmv|mpe?g|3gp|ts|m3u8)(?=$|[?#"'\s,)\]])/i;
  /** data URI */
  var RE_DATA = /data:\s*video\//i;

  var CHECKS = [
    { re: RE_TAG,    why: '영상/임베드 태그' },
    { re: RE_SOURCE, why: 'video source 태그' },
    { re: RE_HOST,   why: '영상 플랫폼 URL' },
    { re: RE_EXT,    why: '영상 파일 확장자' },
    { re: RE_DATA,   why: 'data:video URI' },
  ];

  var VIDEO_EXT = ['mp4','mov','avi','webm','mkv','m4v','flv','wmv','mpg','mpeg','3gp','ts','m3u8'];

  /**
   * 문자열 하나 검사.
   * @returns {hit:boolean, why?:string, sample?:string}
   */
  QNV.scanText = function (text) {
    var s = String(text == null ? '' : text);
    if (!s) return { hit: false };
    for (var i = 0; i < CHECKS.length; i++) {
      var m = s.match(CHECKS[i].re);
      if (m) {
        var at = Math.max(0, s.indexOf(m[0]) - 20);
        return { hit: true, why: CHECKS[i].why, sample: s.substr(at, 80) };
      }
    }
    return { hit: false };
  };

  /**
   * 파일(File/Blob)이 영상인지. MIME과 확장자 **둘 다** 본다 —
   * accept="image/*"는 힌트일 뿐이고 드래그·붙여넣기로 우회된다.
   */
  QNV.isVideoFile = function (file) {
    if (!file) return false;
    var type = String(file.type || '').toLowerCase();
    if (type.indexOf('video/') === 0) return true;
    var name = String(file.name || '').toLowerCase();
    var dot = name.lastIndexOf('.');
    if (dot === -1) return false;
    return VIDEO_EXT.indexOf(name.slice(dot + 1)) !== -1;
  };

  /**
   * 객체/배열/문자열을 깊이 훑어 첫 위반을 찾는다. API payload 최종 검증용.
   * @returns {hit:boolean, path?:string, why?:string, sample?:string}
   */
  QNV.scanPayload = function (obj, _path, _seen) {
    _path = _path || '';
    _seen = _seen || [];
    if (obj == null) return { hit: false };
    var t = typeof obj;
    if (t === 'string') {
      var r = QNV.scanText(obj);
      if (r.hit) return { hit: true, path: _path || '(root)', why: r.why, sample: r.sample };
      return { hit: false };
    }
    if (t !== 'object') return { hit: false };
    if (_seen.indexOf(obj) !== -1) return { hit: false };   // 순환 참조 방어
    _seen.push(obj);
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var sub = QNV.scanPayload(obj[k], _path ? _path + '.' + k : k, _seen);
      if (sub.hit) return sub;
    }
    return { hit: false };
  };

  /** 위반 시 사용자에게 보여줄 문구 */
  QNV.blockMessage = function (r, ctx) {
    return '🚫 동영상은 업로드할 수 없습니다 (예외 없음).\n'
      + '차단 사유: ' + (r.why || '영상 콘텐츠') + (r.path ? ' — ' + r.path : '')
      + (ctx ? '\n위치: ' + ctx : '')
      + '\n\n제조사 공식 영상·유튜브 영상·직접 제작 영상 등 출처를 불문하고 차단됩니다.';
  };

  /**
   * payload 검사 후 위반이면 throw. ①층에서 쓴다.
   * ★ 조용히 제거하지 않고 **중단**한다 — 등록은 되돌리기 어려운 외부 동작이라,
   *   일부만 제거된 채 올라가면 무엇이 올라갔는지 알 수 없게 된다.
   */
  QNV.assertNoVideo = function (payload, ctx) {
    var r = QNV.scanPayload(payload);
    if (r.hit) {
      var err = new Error(QNV.blockMessage(r, ctx));
      err.code = 'VIDEO_BLOCKED';
      err.detail = r;
      throw err;
    }
    return true;
  };

  /**
   * HTML에서 영상 요소를 제거. ③층(AI 생성물)에서 쓴다.
   * AI 응답은 사람이 쓴 게 아니라 **재생성 가능**하므로, 여기서는 중단 대신 제거 후
   * 무엇을 지웠는지 돌려준다. 지운 뒤에도 ①층 검증은 그대로 통과해야 한다.
   * @returns {html:string, removed:string[]}
   */
  QNV.stripFromHtml = function (html) {
    var s = String(html == null ? '' : html);
    var removed = [];
    // 쌍 태그(내용 포함) 제거
    ['video', 'iframe', 'object', 'audio'].forEach(function (tag) {
      var re = new RegExp('<\\s*' + tag + '\\b[\\s\\S]*?<\\s*\\/\\s*' + tag + '\\s*>', 'gi');
      s = s.replace(re, function (m) { removed.push('<' + tag + '>'); return ''; });
      // 닫는 태그 없이 열린 경우도 제거
      var reOpen = new RegExp('<\\s*' + tag + '\\b[^>]*>', 'gi');
      s = s.replace(reOpen, function (m) { removed.push('<' + tag + '> (미닫힘)'); return ''; });
    });
    // 단독 태그
    s = s.replace(/<\s*(embed|source)\b[^>]*>/gi, function (m) {
      if (/<\s*source\b/i.test(m) && !/type\s*=\s*["']?\s*video\//i.test(m)) return m;  // 이미지 source는 보존
      removed.push(m.match(/<\s*(embed|source)/i)[1].toLowerCase());
      return '';
    });
    // 영상 플랫폼 링크는 텍스트만 남기고 href 제거
    s = s.replace(/<a\b[^>]*href\s*=\s*["'][^"']*(?:youtube\.com|youtu\.be|vimeo\.com)[^"']*["'][^>]*>([\s\S]*?)<\s*\/\s*a\s*>/gi,
      function (m, inner) { removed.push('영상 링크'); return inner; });
    return { html: s, removed: removed };
  };

  /** AI 프롬프트에 넣을 금지 문구 (한국어/일본어 공통으로 붙인다) */
  QNV.PROMPT_RULE =
    '【절대 금지】동영상 관련 요소를 절대 생성하지 마시오. '
    + '<video>, <iframe>, <embed>, <object>, <source type="video/...">, '
    + 'YouTube/Vimeo 등 영상 플랫폼 URL, .mp4/.mov/.webm 등 영상 파일 링크를 '
    + '어떤 이유로도 포함하지 마시오. 제조사 공식 영상도 예외가 아닙니다. '
    + '상세페이지는 이미지와 텍스트만으로 구성하시오.';

  root.QNV = QNV;
  if (typeof module !== 'undefined' && module.exports) module.exports = QNV;
})(typeof window !== 'undefined' ? window : globalThis);
