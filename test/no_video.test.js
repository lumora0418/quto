/* 회귀 테스트 — 동영상 절대 차단 (common/no_video.js)
   실행: node test/no_video.test.js
   ★ 이 파일의 존재 이유: 차단 규칙은 "조용히 느슨해지는" 종류의 규칙이다.
     특히 오탐 방지용 완화(브랜드 VIDEOJOCKEY)가 과하게 풀리면 차단이 통째로 무력해진다.
     양쪽(차단돼야 할 것 / 통과해야 할 것)을 같이 고정한다. */
const QNV = require('../common/no_video.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
function blocks(name, text) {
  const r = QNV.scanText(text);
  ok(name, r.hit, '차단되지 않음: ' + JSON.stringify(String(text).slice(0, 60)));
}
function allows(name, text) {
  const r = QNV.scanText(text);
  ok(name, !r.hit, '오탐 차단됨(' + r.why + '): ' + JSON.stringify(String(text).slice(0, 60)));
}

console.log('\n[1] 차단되어야 하는 것 — 출처 불문');
blocks('video 태그',              '<video src="a.mp4"></video>');
blocks('video 태그(속성/공백)',    '<  VIDEO  controls >');
blocks('iframe 임베드',           '<iframe src="https://example.com/x"></iframe>');
blocks('embed 태그',              '<embed src="movie.swf">');
blocks('object 태그',             '<object data="x"></object>');
blocks('source type=video',       '<source src="a" type="video/mp4">');
blocks('유튜브 URL',              'https://www.youtube.com/watch?v=abc123');
blocks('youtu.be 단축',           '자세한 내용은 https://youtu.be/abc 참조');
blocks('youtube-nocookie',        'https://www.youtube-nocookie.com/embed/x');
blocks('vimeo',                   'https://vimeo.com/12345');
blocks('니코니코',                 'https://www.nicovideo.jp/watch/sm1');
blocks('mp4 링크',                'https://cdn.example.com/promo.mp4');
blocks('mov 쿼리스트링',           'https://c.com/a.mov?token=1');
blocks('webm 따옴표 앞',           '<a href="https://c.com/a.webm">');
blocks('m3u8 스트리밍',            'https://c.com/live.m3u8');
blocks('data:video URI',          'data:video/mp4;base64,AAAA');
blocks('제조사 공식 영상도 예외없음', '<iframe src="https://www.youtube.com/embed/official"></iframe>');

console.log('\n[2] 통과해야 하는 것 — 오탐 방지');
allows('VIDEOJOCKEY 브랜드명',     'VIDEOJOCKEY 립틴트 3종세트');
allows('videojockey 소문자',       'videojockey 신상');
allows('본문에 video 단어',         'この商品のvideo撮影は行っておりません');
allows('이미지 URL(jpg)',          'https://cdn.example.com/main.jpg');
allows('webp 이미지',              'https://cdn.example.com/a.webp');
allows('img 태그',                 '<img src="https://c.com/a.png" alt="상품">');
allows('picture 안의 이미지 source', '<picture><source srcset="a.webp" type="image/webp"><img src="a.jpg"></picture>');
allows('일반 상세 HTML',            '<div class="sec"><h2>ポイント</h2><p>しっとり</p></div>');
allows('mp4가 단어 일부',           'https://c.com/mp4life.jpg');

console.log('\n[3] payload 깊이 탐색');
ok('중첩 객체에서 탐지',
  QNV.scanPayload({ a: { b: [{ html: '<iframe src="https://youtu.be/x"></iframe>' }] } }).hit);
ok('탐지 경로 보고',
  QNV.scanPayload({ a: { b: 'https://youtu.be/x' } }).path === 'a.b',
  JSON.stringify(QNV.scanPayload({ a: { b: 'https://youtu.be/x' } }).path));
ok('정상 payload 통과',
  !QNV.scanPayload({ title: 'VIDEOJOCKEY ティント', img: 'https://c.com/a.jpg', qty: 3 }).hit);
ok('순환 참조에서 무한루프 안 함', (() => {
  const o = { name: 'ok' }; o.self = o;
  return QNV.scanPayload(o).hit === false;
})());
ok('assertNoVideo가 throw', (() => {
  try { QNV.assertNoVideo({ d: '<video>' }, 'test'); return false; }
  catch (e) { return e.code === 'VIDEO_BLOCKED'; }
})());
ok('assertNoVideo 정상통과', QNV.assertNoVideo({ d: 'VIDEOJOCKEY' }) === true);

console.log('\n[4] 파일 판정 (accept 속성은 힌트일 뿐 — 드롭/붙여넣기 우회 대비)');
ok('video MIME',        QNV.isVideoFile({ type: 'video/mp4', name: 'a.bin' }));
ok('확장자만 video',     QNV.isVideoFile({ type: '', name: 'clip.MOV' }));
ok('이미지 통과',        !QNV.isVideoFile({ type: 'image/png', name: 'a.png' }));
ok('webp 이미지 통과',   !QNV.isVideoFile({ type: 'image/webp', name: 'a.webp' }));
ok('확장자 없는 이미지', !QNV.isVideoFile({ type: 'image/jpeg', name: 'noext' }));

console.log('\n[5] AI 생성물 제거 (③층) — 제거 후 ①층 검증을 통과해야 함');
{
  const src = '<div><h2>특징</h2><iframe src="https://youtu.be/x"></iframe>'
            + '<video controls><source src="a.mp4" type="video/mp4"></video>'
            + '<img src="a.jpg"><p>설명</p></div>';
  const r = QNV.stripFromHtml(src);
  ok('영상 요소 제거됨', !/<\s*(video|iframe)/i.test(r.html), r.html);
  ok('제거 목록 보고', r.removed.length >= 2, JSON.stringify(r.removed));
  ok('이미지·텍스트 보존', /<img src="a\.jpg">/.test(r.html) && /설명/.test(r.html), r.html);
  ok('★ 제거 후 ①층 검증 통과', !QNV.scanPayload({ html: r.html }).hit,
    JSON.stringify(QNV.scanPayload({ html: r.html })));
}
{
  const r = QNV.stripFromHtml('<picture><source srcset="a.webp" type="image/webp"><img src="a.jpg"></picture>');
  ok('이미지 source는 보존', /type="image\/webp"/.test(r.html), r.html);
}
{
  const r = QNV.stripFromHtml('<a href="https://youtu.be/x">공식 영상 보기</a>');
  ok('영상 링크는 텍스트만 남김', r.html === '공식 영상 보기', JSON.stringify(r.html));
}

console.log('\n' + (fail === 0 ? '★ 전체 통과 (' + pass + ')' : '✗ 실패 ' + fail + ' / 통과 ' + pass));
process.exit(fail === 0 ? 0 : 1);
