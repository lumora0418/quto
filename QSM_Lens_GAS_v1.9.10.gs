// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Q10 Auto + QLens 통합 Google Apps Script
// ⚠️ 2026-07-27: 이 배너에 버전+변경이력을 직접 박아뒀더니 실제 버전은 계속 올라가는데
//   (v1.9.4~v1.9.10) 여기는 v1.9.3에서 멈춰있어서 사장님이 스크립트 에디터를 열 때마다
//   "왜 옛날 버전이지?"로 헷갈리게 만든 원인이 됐다. 버전·변경이력은 아래 GAS_VERSION
//   상수 선언부 주석 딱 한 곳에서만 관리한다 — 여기서 또 사본을 만들지 말 것.
//   👉 지금 배포된/실행 중인 버전은 항상 GAS_VERSION 상수 값 (그리고 🩺 상태 확인 화면)이 정답.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//
// 📦 상품관리(QSM_Lens_Items) — 40컬럼 (A~AN) ★ 2026-08-16 실제 구조로 갱신
//   (AO~AP 🔎 소싱가 변동 확인 기능은 상품 수가 많으면 너무 오래 걸려 v1.9.15에서 롤백됨.
//    이미 만들어졌던 열이 시트에 남아있을 수 있으나 코드는 더 이상 읽고 쓰지 않음.)
//   ⚠️ 아래 다이어그램은 lensFixHeaders/lensInitSheets 헤더 배열·lensSave/lensLoad
//     컬럼 매핑과 항상 같이 고칠 것 — 여기만 고치고 실제 코드를 안 고치면(또는 반대)
//     이 배너가 또 거짓말을 하게 된다. 새 컬럼은 항상 끝(AP 다음)에 append.
//
// ┌─ [A~D] 상품 기본 ──────────────────────────────────────────────┐
// │  A: ItemCode   B: 브랜드명(일본어)   C: 한국어 상품명   D: 일본어 상품명 │
// ├─ [E~K] 소싱 입력 ──────────────────────────────────────────────┤
// │  E: 소싱처   F: 소싱처URL   G: 소싱가(₩)   H: 무게(kg)         │
// │  I: 배대지비용(₩)   J: 배송사   K: 목표마진율(%, 비우면 Config B10) │
// ├─ [L~M] 비용 소계 (수식) ───────────────────────────────────────┤
// │  L: 수수료+포장(₩)   M: 총원가(₩)                              │
// ├─ [N~O] QSM 현재 ───────────────────────────────────────────────┤
// │  N: 현재QSM가(¥)   O: 고객배송비(¥)                            │
// ├─ [P~R] 추천 판매가 (수식) ─────────────────────────────────────┤
// │  P: 평상시가(¥)   Q: 메가포가(¥)   R: 메가와리가(¥)            │
// ├─ [S~V] 수익 분석 (수식) ───────────────────────────────────────┤
// │  S: 판매가원환산(₩)   T: 총비용(₩)   U: 이익(₩)   V: 실제마진율(%) │
// ├─ [W~Y] 메타 ───────────────────────────────────────────────────┤
// │  W: 상태   X: 메모   Y: 마지막업데이트                          │
// ├─ [Z~AA] 상품 분류 ★v1.6 ───────────────────────────────────────┤
// │  Z: 상품종류(단품/기획)   AA: 구성품수                          │
// ├─ [AB~AD] 브랜드·수수료·등록일 ★v1.8.3~v1.8.5 ──────────────────┤
// │  AB: 브랜드코드(BrandNo)   AC: 수수료율(%, 비우면 Config B3)   AD: 등록일시 │
// ├─ [AE~AH] 실측배송비·포장비 ★v1.9.4 ────────────────────────────┤
// │  AE: 실측배송비(₩)   AF: 실측배송비 확인일                     │
// │  AG: 실측포장비(₩)   AH: 실측포장비 확인일                     │
// ├─ [AI~AJ] 등록키워드 ★v1.9.11 ──────────────────────────────────┤
// │  AI: 등록키워드   AJ: 키워드 수집일                             │
// └─ [AK~AN] 메가포/메가와리 이익·마진율 (수식) ★v1.9.12 ──────────┘
//    AK: 메가포이익(₩)   AL: 메가포마진율(%)
//    AM: 메가와리이익(₩)   AN: 메가와리마진율(%)
//
// ⚙️ 설정('⚙️ 설정' 시트) B열 참조 위치 — lensInitSheets(ss) A1:B14 참조:
//   B2: 매출환율(¥→₩)   B3: QSM수수료%(상품)   B4: 메가포포인트율%(표시전용)
//   B5: 메가와리할인%   B6: 메가와리행사수수료%   B7: 메가와리셀러부담%
//   B8: 국내포장비₩(고정)   B9: 부가세환급율%   B10: 기본마진율%(K열 비울 시)
//   B11: 배송비수수료%(O열 고객배송비 전용, B3과 다른 값)   B12: 국내배송비₩(고정)
//   B13: 포장대행비₩(고정)   B14: 수출신고비₩(고정, 기본 0)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/* ★★★ 대상 스프레드시트 ID ★★★
   ★ 2026-08-16: 소스를 공개 저장소에 올리기 위해 **스크립트 속성**으로 옮겼다.

   ▶ 설정 (1회): Apps Script 편집기 → ⚙️ 프로젝트 설정 → 스크립트 속성
       SHEET_ID = 1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx     ← [루모라]상품관리시트

   ▶ 테스트/프로덕션 전환도 이제 **코드 수정 없이 이 속성 값만** 바꾸면 된다.
     (예전 방식: 코드의 상수를 직접 고쳤다가 되돌리는 걸 잊어, 확장은 프로덕션에 쓴다고
      믿으면서 테스트시트만 고치는 사고를 실제로 겪었다. 속성으로 빼면 배포 없이 전환된다.)

   ▶ 지금 어느 시트에 붙어 있는지는 `🩺 시트 확인`(LENS_GET_SHIPCONFIG)이 시트 이름을
     돌려주므로 화면에서 항상 확인할 수 있다.

   ⚠️ 속성이 비어 있으면 **조용히 다른 시트에 쓰는 것보다 즉시 실패하는 게 안전**하므로 던진다. */
const SHEET_ID = (function () {
  var v = '';
  try { v = PropertiesService.getScriptProperties().getProperty('SHEET_ID') || ''; } catch (e) {}
  v = String(v).trim();
  if (!v) throw new Error('스크립트 속성 SHEET_ID 미설정 — 프로젝트 설정 → 스크립트 속성에 상품관리시트 ID를 추가하세요.');
  return v;
})();
// ★ 배포 반영 확인용 버전 문자열. `🩺 시트 확인`이 이 값을 화면에 찍는다.
//   붙여넣고 저장만 하면 안 바뀐다 — "새 버전"으로 배포해야 이 숫자가 올라간다.
//   화면에 뜬 값이 아래와 다르면 = 아직 옛 배포. (프로젝트가 2개였던 사고를 이걸로 잡는다)
const GAS_VERSION = 'v1.9.17';  // ★ v1.9.17: 메가와리 정산식 최종 확정 — 셀러부담(WS)은 Q통장 별도차감이고
                                //    정산서의 할인지원수수료 감면이 그걸 상계하므로 식에서 둘 다 제외.
                                //    MWDEN/MWSET = 고객결제+보상금-총수수료-시스템이용료 ≈ 0.762 (배수 ×1.14).
                                //    v1.9.16(0.862·×1.01)은 Q통장 차감을 놓친 오답이라 폐기. 배포 후 "🧾 마진 수식 복구" 1회 실행.  // ★ v1.9.16: 메가와리 정산식 실측 교체 — R열(메가와리가) 분모와 AM/AN(메가와리 이익·마진율) 정산식을
                                //    사본1(_lensSaveItems)·사본2(_insertFormulas15b) 양쪽 다 MWDEN/MWSYS 기반으로 통일.
                                //    옛 식(0.596P)은 Qoo10 메가프로모션보상금(고객할인의 절반)과 할인지원수수료 감면을
                                //    누락해 정산을 27.6%p 과소평가 → 권장가 약 46% 과대 인상. 실측 CSV 49/49건 검증.
                                //    ⚠️ 이 배포 후 "🧾 마진 수식 복구"를 1회 실행해야 기존 행 R·AM·AN에 새 수식이 박힌다.  // ★ v1.9.15: 🔎 소싱가 변동 확인 기능 롤백. 상품 수가 많으면(400개도
                                //    수십 분, 5000개는 수 시간) 순차/병렬 관계없이 실제 페이지 로딩 시간이
                                //    그대로 누적되는 구조라 사장님이 기능 자체를 취소·롤백하기로 결정.
                                //    LENS_PRICE_CHECK_UPDATE 액션·lensPriceCheckUpdate·_ensurePriceCheckHeaders
                                //    함수 제거, lensLoad의 curCheckedPrice/priceCheckedAt 필드·maxCol 42→40
                                //    되돌림, lensFixHeaders/lensInitSheets 헤더 배열에서 AO~AP 제거(+ 이미
                                //    있던 헤더 텍스트/배경색은 다음 실행 시 자동 정리). 시트의 AO/AP 데이터
                                //    열 자체는 삭제하지 않음(맨 끝이라 안전, 필요하면 시트에서 직접 삭제).
                                // ★ v1.9.14: Z~AD(상품종류·구성품수·브랜드코드·수수료율·등록일시),
                                //    AI~AJ(등록키워드·키워드수집일) 헤더가 "흰 글씨 + 배경색 미지정(흰 배경)"
                                //    조합으로 안 보이던 버그 수정 — 헤더 텍스트/데이터는 원래도 정상이었음.
                                //    lensFixHeaders·lensInitSheets 둘 다 색상 배경 추가(#424242/#5d4037).
                                //    lensInitSheets는 AO~AP 배경색 자체가 빠져 있던 것도 이번에 같이 보완.
                                //    (사장님이 시트에서 헤더 없어 보인다고 스크린샷으로 지적 → 재현 확인)
                                // ★ v1.9.13: 소싱가 변동 확인(현재가격) 열 신설 (AO~AP).
                                //    큐토(사이드패널)가 소싱 URL을 재스캔해 확인한 현재가격을
                                //    LENS_PRICE_CHECK_UPDATE로 기록. G열(소싱가)은 안 건드림.
                                // ★ v1.9.12: 메가포/메가와리 이익(₩)·마진율(%) 열 신설 (AK~AN).
                                //    common/margin.js QM.evaluateMega와 동일 산식(분모=총원가) —
                                //    큐토·큐렌즈의 "행사 후 실제 마진율"과 이제 시트에서도 대조 가능.
                                //    사본1(lensSave)·사본2(_insertFormulas15b) 둘 다 반영, 헤더 2곳
                                //    (lensFixHeaders/lensInitSheets)도 갱신. 기존 행은 "🧾 마진 수식
                                //    복구"(LENS_REAPPLY_FORMULAS) 또는 "🔧 시트 자동 세팅"을 한 번
                                //    더 돌려야 채워진다(신규 저장 행은 자동 반영).
                                // ★ v1.9.11: 키워드 분석 1단계 — 상품관리 시트에 AI열(등록키워드)·
                                //    AJ열(키워드 수집일) 추가 + LENS_KW_ITEM_SAVE 액션.
                                //    lensLoad의 maxCol 30→36 (AE~AJ를 아예 못 읽던 것 수정).
                                // ★ v1.9.10: 목표 마진율의 기준을 환급후→환급전으로 정정. P열(평상시가)
                                 //   역산식에서 −부가세환급 항 제거(사본1 lensSave·사본2 _insertFormulas15b
                                 //   둘 다). 사장님 지적: "15%로 설정한 건 환급전 15%" — 예전 식은 환급후
                                 //   마진율이 목표%와 같아지도록 캘리브레이션해서 환급전이 항상 더 낮게
                                 //   나왔다. 이제 환급전≈목표%, 환급후=목표%+부가세환급비율. common/margin.js
                                 //   QM.calcMargin과 동일 정정.
// v1.9.9: 총원가 M열이 배송사 무관하게 포장비(B8)+포장대행비(B13)+
                                 //   국내배송비(B12)를 전부 더해 이중계상하던 버그 수정. 사장님 확인:
                                 //   KSE/MIR REG(직접포장) = 포장비+국내배송비만, 캐리투제이(포장대행)
                                 //   = 포장대행비만. J열(배송사) 문자열로 분기(sPACKSIDE/PACKSIDE).
                                 //   L열(수수료+포장) 표시도 동일하게 분기 반영. 3곳(큐토·큐렌즈·GAS)
                                 //   중 GAS·큐렌즈(item_manager.js) 반영 완료, 큐토(popup.js)는 포장비/
                                 //   포장대행비를 스캔 화면에서 수동 입력하므로 이중계상 없음(현행 유지).
                                 //   v1.9.8: lensFixDashboardDisplayAmtBug를 편집기에서 직접 "(null,false)"로
                                 //   고쳐 실행하려다 문법 오류로 저장 실패하는 사고 방지 — 인자 없는 래퍼 2개
                                 //   (lensFixDashboardDisplayAmtBug_확인만 / _적용) 추가. 이 두 래퍼만 그대로
                                 //   선택해 실행할 것, 원본 함수는 절대 편집기에서 손으로 고치지 말 것.
                                 //   v1.9.7: dashboard.js saveProfit()이 "표시결제금액(¥)" 열에 엔화(priceJpy) 대신
                                 //   원화(priceKrw)를 그대로 보내던 버그 수정(사장님이 시트에서 발견 — "왜 원화인거임").
                                 //   lensDailySettleEstimate가 이미 있는 '가주문'행도 이제 F열(표시결제금액)을 같이
                                 //   갱신해 다음 저장 때 스스로 고쳐진다('확정'행은 실측 보존을 위해 그대로 skip).
                                 //   이미 '확정'된 행은 재저장으로 안 고쳐지므로 1회성 함수 lensFixDashboardDisplayAmtBug
                                 //   신설(G열 실정산금액 대비 F/G 비율이 환율 근처면 원화로 판단 — 기본 dryRun, 후보만 반환).
                                 //   v1.9.6: 마진 수식 복구(_insertFormulas15b)의 Q열(메가포가) 수식이 사본1(lensSave)과
                                 //   어긋나 있던 걸 발견·수정 — Config!B4(포인트율 10%) 단독을 분모에 쓰고 있어서
                                 //   실제 검증된 메가포 총 셀러부담 9.5%(쿠폰5%+포인트환원4.5%, 공식문서 실측)보다
                                 //   메가포가가 살짝 낮게 나오고 있었다. lensSave·item_manager.js calcMegaponPrice와
                                 //   동일하게 0.095 고정으로 통일. "🧾 마진 수식 복구"를 한 번 더 돌리면 반영됨.
                                 //   v1.9.5: 일일정산 시트 보정 — lensMigrateSettleToDaily가 구 "💰 주문정산"의 원화(priceKrw)를 단위 변환 없이 "표시결제금액(¥)"에 그대로 써서 약 9.7배 부풀려 있던 버그 수정(사장님이 실제 시트에서 발견) + 수량 하드코딩 0 버그 수정. 이미 마이그레이션된 기존 행은 1회성 함수 lensFixMigratedDsettleRows로 보정(수량=0 AND 상태=가주문 조합으로 식별). Config!B12~B14(국내배송비·포장대행비·수출신고비)가 없는 구버전 시트를 안전하게 보완하는 1회성 함수 lensPatchConfigCostRows도 추가(clear 없이 A12:B14만 기입). v1.9.4: 상품(ItemCode)별 실측배송비+실측포장비 학습 — AE~AH열 신설 + LENS_UPDATE_REAL_SHIPFEE(ship+pack 동시 처리). item_manager.js 과거 정산 소급이 실측 배송비/포장대행비를 찾으면 상품 자체에도 기록해, 대시보드 "주문별 손익"과 상품관리 화면 둘 다 같은 ItemCode의 다음 추정치부터 실측값을 우선하고 "실제배송비(예상)"/"실측포함" 배지로 표시. v1.9.3: 💰 주문정산 폐지 → 일일정산 통합(LENS_DSETTLE_ESTIMATE). v1.9.2: 총원가 수출신고비 누락 수정 + 국내배송비·포장대행비 시트 단일소스화(Config!B12/B13/B14)
                                 //   + 시트 탭 이름 한글화 — 배포 직후 반드시 시트이름_한글로_변경() 1회 실행할 것(§끝 참조)
                                 //   (v1.9.1: 배송비 수수료율 이원화(Config!B11) + 수수료 반올림 round 통일 · 갈래A)
const SHEET_TAB = '상품관리';

// ★ 마진 정본 상수 — common/margin.js 의 QM.DEFAULTS 와 반드시 일치시킬 것.
//   📦 상품관리 시트에 전용 열이 없어 수식에 더한다.
//   ★ v1.9.2: 국내배송비·포장대행비도 포장비(B8)처럼 Config 시트 셀(B12/B13)이 정본이 됐다.
//     아래 두 상수는 이제 "시트 초기화를 아직 안 돌린 구버전 시트"용 폴백일 뿐이다 —
//     B12/B13이 비어 있으면 수식이 이 값을 쓴다. (수출신고비는 Config B14, 부가세환급율은 B9)
//   ⚠️ 이 상수가 바뀌어도 이미 초기화된 시트(B12/B13에 값 있음)는 안 바뀐다 — 시트에서 고칠 것.
const GAS_PACK_AGENT_KRW    = 1000;  // 포장대행비 ₩ (Config!B13 폴백값)
const GAS_DOMESTIC_SHIP_KRW = 1000;  // 국내배송비 ₩ (Config!B12 폴백값)

const COLUMN_MAP = [
  { dataKey: 'thumbnail',     aliases: ['썸네일','대표이미지','이미지','thumbnail','image'] },
  { dataKey: '브랜드명',       aliases: ['브랜드명','브랜드','brand'] },
  { dataKey: '브랜드코드',     aliases: ['브랜드코드','브랜드 코드','brandno','brandcode'] },
  { dataKey: '기획_단품',      aliases: ['기획/단품','기획_단품','기획단품','단품/기획'] },
  { dataKey: '상품명',         aliases: ['상품명','상 품 명','title','한국어 상품명','한글 상품명'] },
  { dataKey: '일본어상품명',   aliases: ['일본어 상품명','일본어상품명','JA상품명','jp_title'] },
  { dataKey: '소싱처',         aliases: ['소싱처','쇼핑몰','사이트','site'] },
  { dataKey: '소싱처_링크',    aliases: ['소싱처 링크','소싱처_링크','소싱링크','URL','url','링크'] },
  { dataKey: '공식판매가_원',  aliases: ['공식판매가','공식판매가(원)','official_price'] },
  { dataKey: '소싱판매가_원',  aliases: ['소싱판매가','할인판매가','소싱판매가(원)','할인판매가(원)','discount_price'] },
  { dataKey: '판매가_엔',      aliases: ['판매가(엔)','판매가_엔','판매가¥','판매가엔'] },
  { dataKey: '고객배송비_엔',  aliases: ['고객배송비(엔)','고객배송비_엔','고객배송비¥'] },
  { dataKey: '매출_원',        aliases: ['매출(원)','매출_원','매출'] },
  { dataKey: '상품원가_원',    aliases: ['상품원가(원)','상품원가_원','원가'] },
  { dataKey: '배송사',         aliases: ['배송사','배송업체','carrier'] },
  { dataKey: '총중량_kg',      aliases: ['총중량(kg)','총중량_kg','총중량','무게','weight'] },
  { dataKey: '국제배송비_원',  aliases: ['국제배송비(원)','국제배송비_원','국제배송비','해외배송비','배대지비용'] },
  { dataKey: '큐텐수수료_원',  aliases: ['큐텐수수료(원)','큐텐수수료_원','Qoo10수수료','수수료_원','수수료'] },
  { dataKey: '국내배송비_원',  aliases: ['국내배송비(원)','국내배송비_원','국내배송비'] },
  { dataKey: '총비용_원',      aliases: ['총비용(원)','총비용_원','총비용'] },
  // ★ 구 시트는 '부가세환급(9%)' 헤더를 유지 — 별칭으로 계속 매칭된다 (수식은 10/110).
  { dataKey: '부가세환급_9',   aliases: ['부가세환급(10/110)','부가세환급(9%)','부가세환급_9','부가세환급','VAT환급','부가세'] },
  { dataKey: '이익_원',        aliases: ['이익(원)','이익_원','이익','순이익'] },
  { dataKey: '마진율_pct',     aliases: ['마진율(%)','마진율_pct','마진율','margin'] },
  { dataKey: 'qsmGoodsCode',   aliases: ['QSM코드','QSM 코드','GdNo','goodscode','큐텐상품코드'] },
  { dataKey: 'registeredAtKr', aliases: ['등록일시','등록 일시','등록일','registeredAt','등록시간'] },
];
const DEFAULT_HEADERS = [
  '썸네일','브랜드명','브랜드코드','기획/단품','상품명','일본어 상품명',
  '소싱처','소싱처 링크','공식판매가(원)','소싱판매가(원)',
  '판매가(엔)','고객배송비(엔)','매출(원)','상품원가(원)',
  '배송사','총중량(kg)','국제배송비(원)','큐텐수수료(원)','국내배송비(원)','총비용(원)',
  '부가세환급(10/110)','이익(원)','마진율(%)','QSM코드','등록일시',
];

function _getSheet() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  return SHEET_TAB ? (ss.getSheetByName(SHEET_TAB)||ss.getSheets()[0]) : ss.getSheets()[0];
}
function _ensureHeader(sheet, userHeaders) {
  if (sheet.getLastRow()===0) {
    const h=(Array.isArray(userHeaders)&&userHeaders.length)?userHeaders:DEFAULT_HEADERS;
    sheet.appendRow(h);
    sheet.getRange(1,1,1,h.length).setFontWeight('bold').setBackground('#1c1c2e').setFontColor('#eeeef5');
    sheet.setFrozenRows(1);
  }
}
function _getColumnMapping(sheet) {
  const lastCol=sheet.getLastColumn(); if(!lastCol) return [];
  const header=sheet.getRange(1,1,1,lastCol).getValues()[0];
  const result=[];
  header.forEach((cell,idx)=>{
    const norm=String(cell||'').trim().toLowerCase().replace(/\s+/g,'');
    if(!norm) return;
    for(const def of COLUMN_MAP){
      if(def.aliases.some(a=>a.toLowerCase().replace(/\s+/g,'')=== norm)){
        result.push({col:idx+1,dataKey:def.dataKey}); return;
      }
    }
  });
  return result;
}
function _findDuplicateRow(sheet,name,url,mapping){
  if(!name) return 0; const lastRow=sheet.getLastRow(); if(lastRow<2) return 0;
  const nameMap=mapping.find(m=>m.dataKey==='상품명'); const linkMap=mapping.find(m=>m.dataKey==='소싱처_링크');
  if(!nameMap) return 0;
  const names=sheet.getRange(2,nameMap.col,lastRow-1,1).getValues().flat().map(String);
  const links=linkMap?sheet.getRange(2,linkMap.col,lastRow-1,1).getValues().flat().map(String):[];
  for(let i=0;i<names.length;i++){
    if(names[i]===String(name)&&(!url||(linkMap&&links[i]===String(url)))) return i+2;
  }
  return 0;
}
function _applyFormulas(sheet,row,mapping,data){
  const get=key=>{const m=mapping.find(x=>x.dataKey===key);return m?sheet.getRange(row,m.col).getA1Notation():'';};
  const exch=data.exchangeRate||9.5;   // 매출 환율 (QM.DEFAULTS.exchangeRate)
  const cP=get('판매가_엔'),cS=get('고객배송비_엔'),cRev=get('매출_원');
  const cSrc=get('소싱판매가_원'),cIntl=get('국제배송비_원'),cFee=get('큐텐수수료_원');
  const cDom=get('국내배송비_원'),cTotal=get('총비용_원'),cVat=get('부가세환급_9');
  const cProfit=get('이익_원'),cMargin=get('마진율_pct');
  // ★ 정본 (common/margin.js 와 동일 정의)
  //   총원가 = 소싱가 + 국제배송비 + 국내배송비 + 포장비 + 포장대행비   ※ 큐텐수수료 제외
  //   부가세환급 = 소싱가 × 10/110   (소싱가는 부가세 포함가)
  //   이익 = 매출 − 총원가 − 큐텐수수료 + 부가세환급
  //   마진율 = 이익 / 총원가 × 100   ※ 분모는 언제나 총원가 (매출 아님)
  if(cRev&&cP) sheet.getRange(cRev).setFormula(cS?`=(${cP}+${cS})*${exch}`:`=${cP}*${exch}`);
  if(cTotal&&cSrc){
    // ⚠️ 시트에 포장비·포장대행비·수출신고비 전용 열이 없어 상수로 더한다.
    //    호출부가 값을 넘기지 않으면 QM.DEFAULTS(500/1000/0)를 쓴다.
    //    수출신고비가 0이 아닌데 넘기지 않으면 확장 마진율과 어긋난다.
    const _n=(v,d)=>{const x=Number(v);return isFinite(x)?x:d;};
    const fixedKrw=_n(data.packCost,500)+_n(data.packAgentCost,1000)+_n(data.exportDeclCost,0);
    const p=[cSrc,cIntl,cDom].filter(Boolean);
    sheet.getRange(cTotal).setFormula(`=${p.join('+')}+${fixedKrw}`);
  }
  if(cVat&&cSrc) sheet.getRange(cVat).setFormula(`=${cSrc}*10/110`);
  if(cProfit&&cRev&&cTotal) sheet.getRange(cProfit).setFormula(`=${cRev}-${cTotal}${cFee?'-'+cFee:''}${cVat?'+'+cVat:''}`);
  if(cMargin&&cProfit&&cTotal){sheet.getRange(cMargin).setFormula(`=IFERROR(${cProfit}/${cTotal}*100,0)`);try{sheet.getRange(cMargin).setNumberFormat('0.00"%"');}catch(_){}}
}
function _handleUpdatePrice(sheet,data){
  try{
    const qsmCode=String(data.qsmCode||'').trim(); if(!qsmCode) return _json({ok:false,error:'qsmCode 없음'});
    const mapping=_getColumnMapping(sheet);
    const qsmMap=mapping.find(m=>m.dataKey==='qsmGoodsCode'||m.dataKey==='QSM코드');
    if(!qsmMap) return _json({ok:false,error:'QSM코드 컬럼 없음'});
    const lastRow=sheet.getLastRow(); if(lastRow<2) return _json({ok:false,error:'데이터 없음'});
    const codes=sheet.getRange(2,qsmMap.col,lastRow-1,1).getValues().flat().map(String);
    let targetRow=-1;
    for(let i=codes.length-1;i>=0;i--){if(codes[i]===qsmCode){targetRow=i+2;break;}}
    if(targetRow<0) return _json({ok:false,error:'코드 없음: '+qsmCode});
    const priceMap=mapping.find(m=>m.dataKey==='판매가_엔');
    if(priceMap) sheet.getRange(targetRow,priceMap.col).setValue(Number(data.newPriceJpy)||0);
    _applyFormulas(sheet,targetRow,mapping,{
      exchangeRate:data.exchangeRate,
      packCost:data.packCost, packAgentCost:data.packAgentCost, exportDeclCost:data.exportDeclCost
    });
    return _json({ok:true,row:targetRow,qsmCode,newPriceJpy:data.newPriceJpy});
  }catch(err){return _json({ok:false,error:err.toString()});}
}
function _json(obj){return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);}

function doPost(e){
  // ★★ 텔레그램 웹훅 가로채기 — 기존 확장 로직보다 먼저, 조기 종료로 충돌 100% 차단 ★★
  //    (자체 try-catch: 파싱 실패/텔레그램 아님이면 조용히 통과 → 아래 기존 로직 그대로 진행)
  try{
    const requestData = JSON.parse(e.postData.contents);
    if(requestData && requestData.message && requestData.message.chat){
      const chatId = requestData.message.chat.id;
      sendTelegramMessage(chatId,
        '✅ 인식 완료! 사장님의 Chat ID는 [' + chatId + '] 입니다. 이 숫자를 복사해주세요.');
      return ContentService.createTextOutput('OK');
    }
  }catch(_tgErr){ /* 텔레그램 아님/파싱 실패 → 기존 확장 로직으로 흐름 유지 */ }

  try{
    const data=JSON.parse(e.postData.contents);
    // ★ 안전망: 메시지 외 텔레그램 업데이트(callback_query·edited_message 등)도
    //   update_id 로 식별해 위임 → 스캔 시트에 쓰레기 행 기록 방지.
    if(data.update_id!==undefined) return handleTelegramUpdate(data);
    // LENS_ 액션은 QLens 전용 핸들러로
    if(data.action&&data.action.startsWith('LENS_')) return doPost_lens(e);

    // ── 그 외 (Q10 Auto 스캔 등) → 모두 📦 상품관리 시트로 통합 ──
    const ss = SpreadsheetApp.openById(SHEET_ID);
    let sheet = ss.getSheetByName('📦 상품관리');
    if(!sheet){
      const r = lensInitSheets(ss);
      if(!r.ok) return _json({ok:false, error:'📦 상품관리 초기화 실패: '+r.error});
      sheet = ss.getSheetByName('📦 상품관리');
    }

    // updatePrice 액션 처리 (QSM 가격 수정)
    if(data.action==='updatePrice') return _handleQ10UpdatePrice(sheet, data);

    // 일반 스캔 데이터를 23컬럼 매핑
    return _handleQ10ToLensItems(sheet, data);
  }catch(err){return _json({ok:false,error:err.toString()});}
}

// ── Q10 Auto 스캔 데이터 → 📦 상품관리 매핑 (24컬럼 A~X) ──
// ★ 배열수식(ARRAYFORMULA) 등 보호된 셀에 setValue 시 에러 → 전체 행 쓰기 중단되던 문제 방지
//   📦 상품관리의 B열(브랜드=C열에서 자동추출) 등 수식 셀은 스킵, 나머지 raw 컬럼만 기록
function _setCell(sheet, r, c, v){
  try { sheet.getRange(r, c).setValue(v); return true; }
  catch(e){ Logger.log('[_setCell] skip r'+r+'c'+c+' (수식/보호셀): '+e.message); return false; }
}

function _handleQ10ToLensItems(sheet, data){
  const ts = new Date().toLocaleString('ko-KR');
  const itemCode  = String(data.qsmGoodsCode || '').trim();
  const sellerCode= String(data.sellerCode || data['판매자상품코드'] || data['SellerCode'] || '').trim();
  const koreanName= String(data['한국어상품명'] || data.koreanName || sellerCode).trim();
  const jaName    = String(data['상품명'] || data['일본어상품명'] || '').trim();
  // ★ v1.6.1: brand 변수 누락 수정 (B열 항상 비어있던 버그)
  const brand     = String(data.brand || data['브랜드명'] || data['브랜드'] || '').trim();
  const brandJa   = String(data.brandJa || data['일본어브랜드'] || '').trim();   // (B)방식: 일본어 브랜드명
  const brandNo   = String(data.brandNo || data['브랜드코드'] || data['BrandNo'] || '').trim();
  const sourceUrl = String(data['소싱처_링크'] || '').trim();

  // 중복 체크
  const lastRow = sheet.getLastRow();
  let targetRow = 0;
  if(lastRow >= 2){
    const aCol = sheet.getRange(2, 1, lastRow-1, 1).getValues().flat().map(String);
    const dCol = sheet.getRange(2, 4, lastRow-1, 1).getValues().flat().map(String);
    for(let i=0; i<aCol.length; i++){
      if((itemCode && aCol[i] === itemCode) || (sourceUrl && dCol[i] === sourceUrl)){
        targetRow = i + 2; break;
      }
    }
  }
  const isUpdate = targetRow > 0;
  if(!isUpdate) targetRow = lastRow + 1;

  const num = v => { const n = Number(String(v||'').replace(/[^\d.\-]/g, '')); return isNaN(n) ? 0 : n; };
  const row = targetRow;

  // A: ItemCode
  _setCell(sheet, row, 1, itemCode);
  // B: 브랜드명 (일본어 브랜드 우선 — (B)방식: 큐렌즈/큐토/모바일 공유, 큐텐 표시용)
  const brandVal = brandJa || brand;
  if(brandVal || !isUpdate) _setCell(sheet, row, 2, brandVal);
  // C: 한국어 상품명 (SellerCode)
  if(koreanName || !isUpdate) _setCell(sheet, row, 3, koreanName);
  // D: 일본어 상품명
  if(jaName || !isUpdate) _setCell(sheet, row, 4, jaName);
  // E: 소싱처 (사이트명)
  const siteName = String(data['소싱처_사이트'] || data['sourcingSite'] || '').trim();
  if(siteName || !isUpdate) _setCell(sheet, row, 5, siteName);
  // F: 소싱처URL
  _setCell(sheet, row, 6, sourceUrl);

  const srcPrice = num(data['소싱판매가_원']);
  if(srcPrice > 0 || !isUpdate) _setCell(sheet, row, 7, srcPrice);  // G

  // ★ 배대지비용(I열) = 국제배송비 + 유류할증료 만. (헤더 '배대지비용(₩)' 그대로)
  //   ⚠️ 국내배송비·포장비·포장대행비·수출신고비를 여기 합산하면 안 된다.
  //      정본 총원가 수식(M/T열)이 그 항목들을 별도로 더하므로 이중계상된다.
  //      lensRecalcAllShipFee 도 I 에 요율표의 순수 국제배송비를 쓴다 — 의미를 일치시킬 것.
  const intlShip = num(data['국제배송비_원']);
  const fuelSur  = num(data['유류할증료_원']);
  const shipKrw  = intlShip + fuelSur;
  if(shipKrw > 0 || !isUpdate) _setCell(sheet, row, 9, shipKrw);  // I(배대지비용)

  const weight = num(data['총중량_kg']);
  if(weight > 0 || !isUpdate) _setCell(sheet, row, 8, weight);  // H

  const carrier = String(data['배송사'] || '').trim();
  if(carrier || !isUpdate) _setCell(sheet, row, 10, carrier);  // J

  // K: 마진율 — 0 또는 빈 값이면 비워두기 (Config B10 사용)
  const margin = num(data['마진율_pct']);
  if(margin > 0 && !isUpdate) _setCell(sheet, row, 11, margin);  // K

  // N: 현재QSM가¥ (14번째)
  const priceJpy = num(data['판매가_엔']);
  if(priceJpy > 0 || !isUpdate) _setCell(sheet, row, 14, priceJpy);

  // O: 고객배송비¥ (15번째) — ★ 신규 행은 0이라도 입력
  const custShipJpy = num(data['고객배송비_엔'] || data['customerShipJpy']);
  if(!isUpdate) {
    _setCell(sheet, row, 15, custShipJpy);
  } else if(custShipJpy > 0) {
    _setCell(sheet, row, 15, custShipJpy);
  }

  // W: 상태 (23번째)
  if(!isUpdate) _setCell(sheet, row, 23, '판매중');

  // X: 메모 (24번째) — ★ v1.8.5: 등록일시는 AD열로 분리. 메모는 순수 사용자용 → 큐토 등록 시 건드리지 않음.

  // Y: 마지막 업데이트 (25번째)
  _setCell(sheet, row, 25, ts);

  // AD: 등록일시 (30번째) — ★ v1.8.5: 최초 등록 시각 (메모에서 분리). 업데이트 시엔 보존.
  if(!isUpdate && data.registeredAtKr) _setCell(sheet, row, 30, data.registeredAtKr);

  // ★ v1.6: Z(상품종류) / AA(구성품수) 자동 설정
  const itemType = (data.itemType === 'bundle' || (data.bundleInfo && data.bundleInfo.extras && data.bundleInfo.extras.length))
    ? '기획' : '단품';
  _setCell(sheet, row, 26, itemType);  // Z
  let componentCount = 0;
  if (data.bundleInfo) {
    componentCount = (data.bundleInfo.mainProduct ? 1 : 0) + (data.bundleInfo.extras || []).length;
  }
  _setCell(sheet, row, 27, componentCount); // AA
  // AB(28): 브랜드코드 (BrandNo) — 큐텐 등록/매칭용 (없으면 빈칸)
  if(sheet.getRange(1,28).getValue()==='') _setCell(sheet, 1, 28, '브랜드코드');
  if(brandNo) _setCell(sheet, row, 28, brandNo);

  _insertFormulas15b(sheet, row, row);

  // ★ v1.6: 기획세트면 🎁 기획세트 시트에도 구성품 저장
  if (itemType === '기획' && data.bundleInfo && itemCode) {
    try {
      const ss = sheet.getParent();
      _saveBundleFromQ10Auto(ss, itemCode, data.bundleInfo);
    } catch (e) {
      console.warn('Bundle save failed: ' + e.message);
    }
  }

  return _json({
    ok: true, row, action: isUpdate ? 'updated' : 'created',
    itemCode, koreanName, jaName,
    itemType, componentCount,
    message: isUpdate ? '기존 행 업데이트' : '📦 상품관리에 신규 행 추가'
  });
}

// ── Q10 Auto의 가격 업데이트 처리 (📦 상품관리의 L컬럼) ──────
function _handleQ10UpdatePrice(sheet, data){
  try{
    const qsmCode = String(data.qsmCode || '').trim();
    if(!qsmCode) return _json({ok:false, error:'qsmCode 없음'});
    const lastRow = sheet.getLastRow();
    if(lastRow < 2) return _json({ok:false, error:'데이터 없음'});
    const codes = sheet.getRange(2, 1, lastRow-1, 1).getValues().flat().map(String);
    let targetRow = -1;
    for(let i=codes.length-1; i>=0; i--){
      if(codes[i] === qsmCode){ targetRow = i + 2; break; }
    }
    if(targetRow < 0) return _json({ok:false, error:'ItemCode 없음: ' + qsmCode});
    // L컬럼(현재QSM가¥) 업데이트
    sheet.getRange(targetRow, 12).setValue(Number(data.newPriceJpy) || 0);
    // 마지막 업데이트
    sheet.getRange(targetRow, 23).setValue(new Date().toLocaleString('ko-KR'));
    return _json({ok:true, row:targetRow, qsmCode, newPriceJpy:data.newPriceJpy, sheet:'📦 상품관리'});
  }catch(err){return _json({ok:false, error:err.toString()});}
}
function doGet(e){
  try{
    const sheet=_getSheet(); _ensureHeader(sheet);
    return _json({ok:true,sheet:sheet.getName(),rows:Math.max(sheet.getLastRow()-1,0),message:'Q10 Auto 정상 동작 중'});
  }catch(err){return _json({ok:false,error:err.toString()});}
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// QLens v1.5b 핸들러
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
function doPost_lens(e){
  const data=JSON.parse(e.postData.contents),action=data.action;
  if(action==='LENS_PING') return _resp({ok:true,msg:'pong',ts:new Date().toISOString()});
  let ss; try{ss=SpreadsheetApp.openById(SHEET_ID);}catch(err){return _resp({ok:false,error:'SHEET_ID 오류: '+err.message});}
  if(!ss) return _resp({ok:false,error:'시트를 찾을 수 없음'});
  // ★ 큐토 모바일(PWA) 전용 액션 → mobile.gs 로 위임 (본체는 이 한 줄만 추가)
  if(action.indexOf('LENS_M_')===0) return _resp(mobileRouter(ss, action, data));
  if(action==='LENS_DIAG') return _resp(lensDiag(ss));
  if(action==='LENS_INIT_SHEETS')      return _resp(lensInitSheets(ss));
  if(action==='LENS_FIX_HEADERS')      return _resp(lensFixHeaders(ss));  // ★ 헤더만 갱신
  // ★ 계산열(L,M,P~V) 수식만 재적용. Config 보존. 범위 지정 가능(startRow/endRow).
  if(action==='LENS_REAPPLY_FORMULAS') return _resp(lensReapplyFormulas(ss, data.startRow, data.endRow));
  // ★ 계산열 실제 셀 값 + 오류 셀 목록 (읽기 전용 · 배포 후 검증용)
  if(action==='LENS_AUDIT_MARGIN')     return _resp(lensAuditMargin(ss));
  if(action==='LENS_GET_SHIP_RATE')    return _resp(lensGetShipRate(ss, data.carrier||'', +data.weight||0));
  if(action==='LENS_RECALC_SHIPFEE')   return _resp(lensRecalcAllShipFee(ss, data.startRow, data.endRow));
  if(action==='LENS_MIGRATE_WEIGHT')   return _resp(lensMigrateWeight(ss, data.fromKg, data.toKg, data.dryRun));
  if(action==='LENS_FIX_SHIPRATES')    return _resp(lensFixShipRatesFormulas(ss));
  if(action==='LENS_GET_SHIPCONFIG')   return _resp(lensGetShipConfig(ss));
  if(action==='LENS_RENAME_SHEETS_KO') return _resp(lensRenameSheetsKorean(ss));
  if(action==='LENS_LOAD_MARGIN_CALC') return _resp(lensLoadMarginCalc(ss));
  // LENS_LOAD_SOURCING 제거 (v1.8.4) — 소싱 시트 기능 폐지, Items 시트에 직접 입력
  if(action==='LENS_KEYWORD_SAVE')     return _resp(lensKeywordSave(ss, data.rows||[], data.productName||''));
  if(action==='LENS_KEYWORD_GET')      return _resp(lensKeywordGet(ss));
  if(action==='LENS_KEYWORD_SET')      return _resp(lensKeywordSet(ss, data.keywords||[]));
  if(action==='LENS_BRAND_PENDING')    return _resp(lensBrandPending(ss, +data.limit||500));
  if(action==='LENS_BRAND_APPLY')      return _resp(lensBrandApply(ss, data.resolved||[], data.unresolved||[]));
  if(action==='LENS_PING')             return _resp({ok:true,msg:'pong',ts:new Date().toISOString()});
  if(action==='LENS_PRODUCT_PUSH')     return _resp({ok:true,msg:'수신됨 (webhook 전용)'});
  // ★ 정산 관리 — v1.9.3: 💰 주문정산(추정치 전용)은 폐지, 일일정산 하나로 통합됨
  // ★ 일일정산 2단계 (v1.9.0): 1단계 가주문 즉시기록 → 2단계 정산CSV 대조 확정
  if(action==='LENS_DSETTLE_ADD')      return _resp(lensDailySettleAdd(ss, data.orders||[]));
  if(action==='LENS_DSETTLE_ESTIMATE') return _resp(lensDailySettleEstimate(ss, data.rows||[]));    // 대시보드 손익계산(2차) 추정치 upsert
  if(action==='LENS_DSETTLE_RECONCILE')return _resp(lensDailySettleReconcile(ss, data.rows||[]));
  if(action==='LENS_DSETTLE_BACKFILL') return _resp(lensDailySettleBackfill(ss, data.rows||[]));
  if(action==='LENS_DSETTLE_SUMMARY')  return _resp(lensDailySettleSummary(ss, data.year, data.month));
  if(action==='LENS_DSETTLE_NA_LIST')  return _resp(lensDsettleNaList(ss));                      // 1-1b 마진계산불가 조회
  if(action==='LENS_DSETTLE_NA_APPLY') return _resp(lensDsettleNaApply(ss, data.rows||[]));      // 1-1b 소싱가 입력 → 재계산 반영
  if(action==='LENS_MIGRATE_SETTLE_TO_DAILY') return _resp(lensMigrateSettleToDaily(ss));        // 1회성: 구 💰주문정산 → 일일정산 이관
  if(action==='LENS_TAX_LOAD')         return _resp(lensTaxLoad(ss));
  if(action==='LENS_TAX_SAVE')         return _resp(lensTaxSave(ss, data.invoice||{}));
  if(action==='LENS_TAX_DELETE')       return _resp(lensTaxDelete(ss, data.id||''));
  if(action==='LENS_AGENCY_RATE_LOAD') return _resp(lensAgencyRateLoad(ss));
  if(action==='LENS_AGENCY_RATE_SAVE') return _resp(lensAgencyRateSave(ss, data.rates||[]));
  if(action==='LENS_UPDATE_REAL_SHIPFEE') return _resp(lensUpdateRealShipFee(ss, data.rows||[]));
  // ★ v1.9.11 키워드 분석 1단계 — 상품별 등록키워드 기록 (AI열)
  if(action==='LENS_KW_ITEM_SAVE')     return _resp(lensKwItemSave(ss, data.rows||[]));
  let sheet=ss.getSheetByName('📦 상품관리');
  if(!sheet){const r=lensInitSheets(ss);if(!r.ok) return _resp(r);sheet=ss.getSheetByName('📦 상품관리');}
  if(!sheet) return _resp({ok:false,error:'📦 상품관리 시트 생성 실패'});
  if(action==='LENS_LOAD') return _resp(lensLoad(sheet));
  if(action==='LENS_SAVE') return _resp(lensSave(sheet,data.items||[]));
  if(action==='LENS_SAVE_PARTIAL') return _resp(lensSavePartial(sheet,data.items||[]));
  if(action==='LENS_UPDATE_PRICE_ONLY') return _resp(lensUpdatePriceOnly(sheet,data));
  // ★ v1.6 기획세트 (Bundles) ──────────────────────
  if(action==='LENS_BUNDLE_LOAD')   return _resp(lensBundleLoad(ss));
  if(action==='LENS_BUNDLE_SAVE')   return _resp(lensBundleSave(ss, data.qsmCode, data.components||[]));
  if(action==='LENS_BUNDLE_DELETE') return _resp(lensBundleDelete(ss, data.qsmCode));
  if(action==='LENS_BUNDLE_ADD_COMPONENT') return _resp(lensBundleAddComponent(ss, data.qsmCode, data.component||{}));
  return _resp({ok:false,error:'Unknown LENS action: '+action});
}

// ── 사이드패널에서 소싱가만 빠르게 업데이트 ────────────────
function lensUpdatePriceOnly(sheet, data){
  const qsmCode = String(data.qsmCode || '').trim();
  const newPrice = +data.newSourcePriceKrw || 0;
  if(!qsmCode) return {ok:false,error:'qsmCode 없음'};
  if(newPrice <= 0) return {ok:false,error:'유효하지 않은 가격'};
  const lastRow = sheet.getLastRow();
  if(lastRow < 2) return {ok:false,error:'시트가 비어있음'};
  const aCol = sheet.getRange(2,1,lastRow-1,1).getValues();
  for(let i=0;i<aCol.length;i++){
    if(String(aCol[i][0]).trim() === qsmCode){
      const row = i+2;
      sheet.getRange(row,7).setValue(newPrice);  // G열: 소싱가(₩)
      sheet.getRange(row,25).setValue(new Date().toLocaleString('ko-KR')); // Y열: 마지막업데이트
      return {ok:true,row,qsmCode,newPrice};
    }
  }
  return {ok:false,error:'상품 못 찾음: '+qsmCode};
}
function _resp(obj){return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);}

// ── LENS_LOAD (25컬럼 A~Y v1.5c) ─────────────────────────────────
function lensLoad(sheet){
  const lastRow=sheet.getLastRow(); if(lastRow<2) return {ok:true,items:[]};
  // ⚠️ 최소 42열(AP)까지 읽어야 한다. 예전엔 30이었는데 그러면 AE~AP(실측비용·키워드·
  //    메가포/메가와리 이익·마진율·현재가격확인)를 통째로 못 읽는다 — 시트에 값이 있어도 화면엔 빈칸으로 나온다.
  //    ★ 열을 새로 추가하면 이 숫자도 같이 올릴 것. (AI=35, AJ=36, AK=37, AL=38, AM=39, AN=40, AO=41, AP=42)
  const maxCol=Math.max(sheet.getLastColumn(),40);
  const rows=sheet.getRange(2,1,lastRow-1,maxCol).getValues();
  const items=rows.map(r=>({
    code:            String(r[0]  ||''),  // A ItemCode
    brand:           String(r[1]  ||''),  // B 브랜드명 ★
    sellerCode:      String(r[2]  ||''),  // C 한국어 상품명
    seller:          String(r[2]  ||''),  // C (확장 호환)
    name:            String(r[3]  ||''),  // D 일본어 상품명
    sourcingSite:    String(r[4]  ||''),  // E 소싱처
    sourceUrl:       String(r[5]  ||''),  // F 소싱처URL
    sourcePrice:     +r[6]  ||0,          // G 소싱가₩
    weight:          +r[7]  ||0,          // H 무게kg
    shipFee:         +r[8]  ||0,          // I 배대지비용₩
    carrier:         String(r[9]  ||''),  // J 배송사
    marginRate:      +r[10] ||0,          // K 마진율%
    // L=수수료+포장[식], M=총원가[식] — 읽기만
    curPrice:        +r[13] ||0,          // N 현재QSM가¥
    customerShipJpy: +r[14] ||0,          // O 고객배송비¥
    basePrice:       +r[15] ||0,          // P 평상시가¥[수식값]
    megaponPrice:    +r[16] ||0,          // Q 메가포가¥[수식값]
    megawariPrice:   +r[17] ||0,          // R 메가와리가¥[수식값]
    // S~V: 수익분석[수식값] — 읽기만
    status:          String(r[22] ||'판매중'), // W 상태
    memo:            String(r[23] ||''),  // X 메모
    updatedAt:       String(r[24] ||''),  // Y 마지막업데이트
    itemType:        String(r[25] ||'단품'), // Z 상품종류 ★ v1.6
    componentCount:  +r[26] ||0,          // AA 구성품 수 ★ v1.6
    // r[27]=AB 브랜드코드(읽기 생략) / AC 상품별 수수료율%
    qFeeRate:        +r[28] ||'',          // AC 수수료율% (빈값=기본 수수료) ★ v1.8.3
    registeredAt:    String(r[29] ||''),  // AD 등록일시 ★ v1.8.5 (메모에서 분리)
    // ★ v1.9.4: 실측배송비 CSV 대조(item_manager.js 과거 정산 소급)로 이 ItemCode에 실제 청구된
    //   배송비가 한 번이라도 확인되면 여기 기록된다. 큐렌즈 대시보드가 이 값이 있으면 무게×요율표
    //   추정치 대신 이 값을 쓰고 "실제배송비(예상)"로 표시한다 — LENS_UPDATE_REAL_SHIPFEE 참조.
    realShipFee:     +r[30] ||0,           // AE 실측배송비(₩)
    realShipFeeDate: String(r[31] ||''),  // AF 실측배송비 확인일
    // ★ v1.9.4: 포장대행비(캐리투제이)도 같은 방식 — 실측배송비 CSV의 packKrw가 확인되면 여기 기록.
    realPackFee:     +r[32] ||0,           // AG 실측포장비(₩)
    realPackFeeDate: String(r[33] ||''),  // AH 실측포장비 확인일
    // ★ v1.9.11 키워드 분석: 이 상품에 실제로 걸어둔 검색키워드(콤마 구분).
    //   예전엔 등록 시 QSM에 보내기만 하고 아무데도 남기지 않아, "이 상품에 무슨
    //   키워드를 걸었더라"조차 알 수 없었다(= 개선 여지를 볼 근거 자체가 없었음).
    //   ⚠️ 여기 값은 "우리가 건 키워드"이지 "고객이 검색해서 들어온 키워드"가 아니다.
    //      실제 유입키워드는 QSM Analytics 화면에만 있고 별도 수집이 필요하다(2단계).
    keywords:        String(r[34] ||''),  // AI 등록키워드
    keywordsAt:      String(r[35] ||''),  // AJ 키워드 수집일
    // ★ v1.9.12: 메가포/메가와리 이익(₩)·마진율(%)[수식값] — common/margin.js QM.evaluateMega와
    //   동일 산식(분모=총원가). 큐토·큐렌즈의 "행사 후 실제 마진율"과 시트에서 바로 대조 가능.
    megaponProfit:      +r[36] ||0,          // AK 메가포이익(₩)[수식값]
    megaponMarginPct:   (r[37]===''||r[37]==null) ? null : +r[37], // AL 메가포마진율(%)[수식값]
    megawariProfit:     +r[38] ||0,          // AM 메가와리이익(₩)[수식값]
    megawariMarginPct:  (r[39]===''||r[39]==null) ? null : +r[39], // AN 메가와리마진율(%)[수식값]
  // ★ v1.8.4: ItemCode 없는 행(CSV 가져오기로 추가한 큐텐 미등록 상품)도 로드 — 한국어 상품명으로 식별
  })).filter(i=>i.code || i.sellerCode);
  return {ok:true,items};
}

/* ── LENS_KW_ITEM_SAVE (v1.9.11) ────────────────────────────────────────────
   상품별 "등록키워드"(우리가 QSM에 걸어둔 검색키워드)를 AI열에 기록한다.

   왜 필요한가: 예전엔 등록 시 QSM으로 Keyword를 보내기만 하고 어디에도 남기지
   않아서, 나중에 "이 상품에 무슨 키워드를 걸었더라"를 확인할 방법이 없었다.
   키워드를 고치려면 먼저 지금 뭐가 걸려 있는지 봐야 하는데 그 근거가 없던 셈.

   ⚠️ 여기 저장되는 건 **우리가 건 키워드**다. 고객이 실제로 검색해서 들어온
      키워드(유입키워드)가 아니다. 그건 QSM Analytics 화면에만 있고 별도 수집이
      필요하다 — 나중에 붙일 때 이 열을 덮어쓰지 말고 새 시트로 분리할 것.

   rows: [{ code:'1190366973', keywords:'키워드1,키워드2', ... }]
   ─────────────────────────────────────────────────────────────────────────── */
function lensKwItemSave(ss, rows){
  if(!rows || !rows.length) return {ok:false, error:'저장할 행이 없습니다'};
  const sheet = ss.getSheetByName('📦 상품관리');
  if(!sheet) return {ok:false, error:'📦 상품관리 시트 없음'};

  // ⚠️ 필터가 걸려 숨은 행에는 setValue가 에러 없이 안 박힌다(§GAS 핵심동작 참조)
  if (typeof _clearSheetFilter === 'function') _clearSheetFilter(sheet);

  const lastRow = sheet.getLastRow();
  if(lastRow < 2) return {ok:false, error:'시트가 비어있습니다'};

  // ItemCode(A열) → 행번호
  const codes = sheet.getRange(2,1,lastRow-1,1).getValues();
  const rowOf = {};
  codes.forEach(function(r,i){
    const c = String(r[0]||'').replace(/[^\d]/g,'');
    if(c) rowOf[c] = i+2;
  });

  const today = new Date().toLocaleString('ko-KR');
  let saved = 0, notFound = 0, empty = 0;
  const missing = [];

  rows.forEach(function(r){
    const code = String(r.code || r.itemCode || '').replace(/[^\d]/g,'');
    if(!code){ notFound++; return; }
    const row = rowOf[code];
    if(!row){ notFound++; if(missing.length<20) missing.push(code); return; }

    // 배열로 와도, 콤마 문자열로 와도 받는다
    let kw = r.keywords;
    if (Array.isArray(kw)) kw = kw.join(',');
    kw = String(kw || '').trim();

    // ⚠️ 빈 값으로 기존 키워드를 지우지 않는다.
    //    조회 실패(빈 응답)와 "정말 키워드가 없음"을 구분할 수 없어서,
    //    빈 값을 그대로 쓰면 조회 한 번 실패에 기록이 통째로 날아간다.
    if(!kw){ empty++; return; }

    _setCell(sheet, row, 35, kw);      // AI 등록키워드
    _setCell(sheet, row, 36, today);   // AJ 키워드 수집일
    saved++;
  });

  return { ok:true, saved:saved, notFound:notFound, skippedEmpty:empty,
           missingCodes:missing,
           msg:'키워드 ' + saved + '건 기록'
                + (notFound ? ' / 시트에 없는 상품 ' + notFound + '건' : '')
                + (empty ? ' / 값이 비어 건너뜀 ' + empty + '건' : '') };
}

// ── LENS_UPDATE_REAL_SHIPFEE (v1.9.4) ────────────────────────────
//   item_manager.js의 실측배송비 CSV 대조(과거 정산 소급)가 어떤 ItemCode에 대해 실제 청구된
//   배송비(그리고/또는 포장대행비)를 찾으면, 그 주문 하나(일일정산)뿐 아니라 이 ItemCode
//   자체에도 "실측 확인됨"을 남긴다 — 같은 상품의 향후 주문·상품관리 화면 추정치에도
//   그대로 반영하기 위함(대시보드 "주문별 손익" + 상품관리 페이지 둘 다).
//   rows: [{itemCode, realShipFeeKrw?, realPackFeeKrw?, date}]  (둘 중 하나만 있어도 됨. date 없으면 오늘)
function lensUpdateRealShipFee(ss, rows){
  const sheet = ss.getSheetByName('📦 상품관리');
  if(!sheet) return {ok:false,error:'📦 상품관리 시트를 찾을 수 없습니다'};
  const lastRow = sheet.getLastRow();
  if(lastRow < 2 || !rows || !rows.length) return {ok:true,updated:0,notFound:0};

  _clearSheetFilter(sheet);  // ★ 대량 쓰기 3경로와 동일하게 필터부터 해제 (숨은 행 쓰기 실패 방지)

  const aCol = sheet.getRange(2,1,lastRow-1,1).getValues();
  const rowByCode = {};
  for(let i=0;i<aCol.length;i++){
    const code = String(aCol[i][0]||'').trim();
    if(code) rowByCode[code] = i+2;
  }

  let updated=0, notFound=0;
  const today = new Date().toLocaleDateString('ko-KR');
  rows.forEach(r=>{
    const code     = String(r.itemCode||'').trim();
    const shipFee  = +r.realShipFeeKrw||0;
    const packFee  = +r.realPackFeeKrw||0;
    if(!code || (shipFee<=0 && packFee<=0)) { notFound++; return; }
    const row = rowByCode[code];
    if(!row) { notFound++; return; }
    if(shipFee > 0){
      _setCell(sheet, row, 31, shipFee);                    // AE 실측배송비(₩)
      _setCell(sheet, row, 32, r.date || today);             // AF 실측배송비 확인일
    }
    if(packFee > 0){
      _setCell(sheet, row, 33, packFee);                    // AG 실측포장비(₩)
      _setCell(sheet, row, 34, r.date || today);             // AH 실측포장비 확인일
    }
    updated++;
  });
  return {ok:true,updated,notFound};
}

// ── LENS_FIX_HEADERS: 기존 데이터 보존 + 헤더만 25컬럼으로 강제 갱신 ─
// 시트 구조 변경 시 헤더만 고치고 데이터는 그대로 유지
function lensFixHeaders(ss) {
  try {
    const sheet = ss.getSheetByName('📦 상품관리');
    if (!sheet) return { ok: false, error: '📦 상품관리 시트를 찾을 수 없습니다' };

    const headers = [
      'ItemCode','브랜드명','한국어 상품명','일본어 상품명',             // A~D
      '소싱처','소싱처URL','소싱가(₩)','무게(kg)','배대지비용(₩)','배송사','목표마진율(%)', // E~K (K=입력값)
      '수수료+포장(₩)','총원가(₩)',                                     // L~M
      '현재QSM가(¥)','고객배송비(¥)',                                   // N~O
      '평상시가(¥)','메가포가(¥)','메가와리가(¥)',                      // P~R
      '판매가원환산(₩)','총비용(₩)','이익(₩)','실제마진율(%)',          // S~V (V=계산결과)
      '상태','메모','마지막업데이트',                                    // W~Y
      '상품종류','구성품수','브랜드코드','수수료율(%)','등록일시',        // Z~AD ★ v1.8.5
      '실측배송비(₩)','실측배송비 확인일',                              // AE~AF ★ v1.9.4
      '실측포장비(₩)','실측포장비 확인일',                              // AG~AH ★ v1.9.4
      '등록키워드','키워드 수집일',                                      // AI~AJ ★ v1.9.11
      '메가포이익(₩)','메가포마진율(%)','메가와리이익(₩)','메가와리마진율(%)', // AK~AN ★ v1.9.12
    ];

    // 헤더 행만 덮어쓰기 (데이터 행 유지)
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setFontColor('#fff')
      .setHorizontalAlignment('center').setVerticalAlignment('middle');

    // 색상 갱신
    sheet.getRange('A1:D1').setBackground('#1565c0');
    sheet.getRange('E1:K1').setBackground('#2e7d32');
    sheet.getRange('L1:M1').setBackground('#e65100');
    sheet.getRange('N1:O1').setBackground('#0277bd');
    sheet.getRange('P1:R1').setBackground('#f57c00');
    sheet.getRange('S1:V1').setBackground('#c62828');
    sheet.getRange('W1:Y1').setBackground('#424242');
    sheet.getRange('Z1:AD1').setBackground('#424242');    // ★ v1.9.14 상품종류~등록일시 (W~Y와 동색·메타정보) — 배경색 누락으로 흰 글씨가 흰 배경에 묻혀 안 보이던 버그 수정
    sheet.getRange('AE1:AH1').setBackground('#00695c');   // ★ v1.9.4 실측배송비·실측포장비
    sheet.getRange('AI1:AJ1').setBackground('#5d4037');   // ★ v1.9.14 등록키워드/키워드 수집일 — 위와 동일 버그 수정
    sheet.getRange('AK1:AN1').setBackground('#c62828');   // ★ v1.9.12 메가포/메가와리 이익·마진율 (S~V와 동색)

    // ★ v1.9.15: 🔎 소싱가 변동 확인 기능 롤백(사장님 결정 — 상품 수가 많으면 너무 오래 걸림) —
    //   이전에 만들었던 AO~AP(현재가격/가격확인일시)는 더 이상 헤더 배열에 없으므로 남아있던
    //   헤더 텍스트/배경색만 정리(clear)한다. 데이터 열 자체는 안전을 위해 지우지 않음(시트 맨 끝이라
    //   있어도 다른 열 계산엔 영향 없음). 필요하면 시트에서 직접 열을 삭제해도 무방.
    try { sheet.getRange('AO1:AP1').clearContent().setBackground(null); } catch (e) {}

    // 컬럼 너비
    [110,100,200,260, 80,200,90,60,80,75,62, 105,100, 90,88, 88,85,95, 115,100,90,78, 75,140,120]
      .forEach((w, i) => sheet.setColumnWidth(i + 1, w));
    sheet.setColumnWidth(31, 105); sheet.setColumnWidth(32, 120);  // ★ v1.9.4 AE·AF
    sheet.setColumnWidth(33, 105); sheet.setColumnWidth(34, 120);  // ★ v1.9.4 AG·AH
    sheet.setColumnWidth(37, 105); sheet.setColumnWidth(38, 90);   // ★ v1.9.12 AK·AL (메가포)
    sheet.setColumnWidth(39, 105); sheet.setColumnWidth(40, 90);   // ★ v1.9.12 AM·AN (메가와리)

    // ★ 기존 병합 해제 후 고정 (옛 시트 구조 호환)
    try {
      const lastRow = Math.max(sheet.getLastRow(), 2);
      sheet.getRange(1, 1, lastRow, 30).breakApart();
    } catch (e) { /* 병합 없으면 무시 */ }
    sheet.setFrozenRows(1);
    sheet.setFrozenColumns(2);

    const mig = lensMigrateRegDate(ss);  // ★ v1.8.5: 기존 메모의 'Q10 Auto 등록 …'을 AD(등록일시)로 이전

    return { ok: true, msg: `헤더 갱신 완료 (데이터 유지) / 등록일시 분리 ${mig.moved || 0}건` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ── LENS_MIGRATE_REGDATE: 기존 메모(X)의 'Q10 Auto 등록 …' → AD(등록일시)로 이전, 메모 비움 ──
//   v1.8.5 이전 행은 등록일시가 메모(X)에 박혀있어, 한 번 정리해 메모를 순수 사용자용으로 만듦.
function lensMigrateRegDate(ss){
  const sheet=ss.getSheetByName('📦 상품관리');
  if(!sheet) return {ok:false,moved:0};
  const lastRow=sheet.getLastRow();
  if(lastRow<2) return {ok:true,moved:0};
  const xCol =sheet.getRange(2,24,lastRow-1,1).getValues();  // X 메모
  const adCol=sheet.getRange(2,30,lastRow-1,1).getValues();  // AD 등록일시
  let moved=0;
  for(let i=0;i<xCol.length;i++){
    const memo=String(xCol[i][0]||'').trim();
    const m=memo.match(/^Q10 Auto 등록\s+(.+)$/);
    if(m){
      if(!String(adCol[i][0]||'').trim()) adCol[i][0]=m[1].trim();  // AD가 비었으면 일시 이전
      xCol[i][0]=''; moved++;                                       // 메모 비움
    } else if(memo==='Q10 Auto 스캔'){
      xCol[i][0]=''; moved++;
    }
  }
  sheet.getRange(2,24,xCol.length,1).setValues(xCol);
  sheet.getRange(2,30,adCol.length,1).setValues(adCol);
  return {ok:true,moved};
}

// ── LENS_SAVE (25컬럼 A~Y v1.5c) ─────────────────────────────────
function lensSave(sheet, items){
  if(!items.length) return {ok:false,error:'저장할 데이터 없음'};
  const lastRow=sheet.getLastRow();

  // ★ 기존 행에서 수동 입력값을 ItemCode 기준으로 백업 (브랜드/소싱가/URL 등)
  //    QSM API엔 소싱가·브랜드가 없어 0/공백으로 들어오는데, 통째로 지우면
  //    사용자가 직접 입력한 값이 날아간다 → 빈 값만 기존값으로 채워 보존
  // ★ 필터가 걸려 있으면 clear/재작성이 숨은 행에서 어긋난다 — 쓰기 전에 해제.
  _clearSheetFilter(sheet);

  const prev = {};
  if(lastRow>1){
    // ★ AC(29)=수수료율(%) 백업 위해 29컬럼까지 읽음
    const ex=sheet.getRange(2,1,lastRow-1,29).getValues();
    ex.forEach(r=>{
      const c=String(r[0]||'').trim(); if(!c) return;
      prev[c]={ brand:r[1], sellerCode:r[2], name:r[3], sourcingSite:r[4], sourceUrl:r[5],
        sourcePrice:r[6], weight:r[7], shipFee:r[8], carrier:r[9], marginRate:r[10],
        curPrice:r[13], customerShipJpy:r[14], status:r[22], memo:r[23],
        itemType:r[25], componentCount:r[26], qFeeRate:r[28] };
    });
    sheet.getRange(2,1,lastRow-1,27).clearContent();  // A~AA (AB 브랜드코드는 보존)
    sheet.getRange(2,29,lastRow-1,1).clearContent();  // AC 수수료율(%) — 아래서 재기록
  }
  // 들어온 항목의 빈 칸을 기존값으로 백필
  items.forEach(i=>{
    const p=prev[String(i.code||'').trim()]; if(!p) return;
    const keepStr=(v,o)=>(v===undefined||v===null||String(v).trim()==='')?o:v;
    const keepNum=(v,o)=>(!v||+v===0)?(+o||0):v;
    i.brand        = keepStr(i.brand, p.brand);
    i.sellerCode   = keepStr(i.sellerCode || i.koreanName, p.sellerCode);
    i.name         = keepStr(i.name, p.name);
    i.sourcingSite = keepStr(i.sourcingSite, p.sourcingSite);
    i.sourceUrl    = keepStr(i.sourceUrl, p.sourceUrl);
    i.sourcePrice  = keepNum(i.sourcePrice, p.sourcePrice);
    i.weight       = keepNum(i.weight, p.weight);
    i.shipFee      = keepNum(i.shipFee, p.shipFee);
    i.carrier      = keepStr(i.carrier, p.carrier);
    i.marginRate   = keepStr(i.marginRate, p.marginRate);
    if(!i.curPrice)        i.curPrice = +p.curPrice || 0;
    if(!i.customerShipJpy) i.customerShipJpy = +p.customerShipJpy || 0;
    i.memo         = keepStr(i.memo, p.memo);
    i.qFeeRate     = keepStr(i.qFeeRate, p.qFeeRate);  // ★ 상품별 수수료율 보존
  });

  const ts=new Date().toLocaleString('ko-KR');
  const EXCH=`'⚙️ 설정'!$B$2`, FEE=`'⚙️ 설정'!$B$3`;
  const PON=`'⚙️ 설정'!$B$4`,  WR=`'⚙️ 설정'!$B$5`;
  const WF=`'⚙️ 설정'!$B$6`,   WS=`'⚙️ 설정'!$B$7`;
  // ★ v1.9.16: 메가할인 시스템 이용료(%) — 구매자 결제금액 기준(공식 안내문).
  //   시트 셀이 아니라 코드 상수인 이유: 확장(common/margin.js QM.MEGA_DEFAULTS.megawariSysFeePct)도
  //   같은 상수를 쓰므로 양쪽을 같은 값으로만 유지하면 된다. **바꾸면 양쪽 동시 수정.**
  const MWSYS = 1;
  // ★ 메가와리가 역산 분모 — 고객결제 + Qoo10보상금 − 총수수료 − 시스템이용료 ≈ 0.762 (배수 ×1.14).
  //   ⚠️ 셀러부담(WS)은 Q통장에서 **별도 차감**되고 정산서의 할인지원수수료 감면이 그걸 상계하므로
  //      이 식에는 둘 다 넣지 않는다(하나만 넣으면 10%p 어긋남).
  //   과거 오답: `(1-WR/100)*(1-WF/100)-WS/100`(=0.596, 셀러부담 이중계상 → ×1.46)
  //              `…-MAX(0,WF-WS)/100…`(=0.862, Q통장 별도차감 누락 → ×1.01)
  //   자세한 근거는 common/margin.js QM.megaSettlementJpy 주석 참조.
  const MWDEN = `((1-${WR}/100)+(${WR}-${WS})/100-${WF}/100-(1-${WR}/100)*${MWSYS}/100)`;
  const PACK=`'⚙️ 설정'!$B$8`, VAT=`'⚙️ 설정'!$B$9`;
  const DMR=`'⚙️ 설정'!$B$10`;
  // ★ 배송비 수수료율(B11) — 상품 요율(FEE/B3)과 **다른 값**. 상품별 오버라이드(AC열) 없음.
  const SFEE=`'⚙️ 설정'!$B$11`;
  // ★ v1.9.2: 국내배송비·포장대행비·수출신고비도 포장비(B8)처럼 시트 셀이 정본.
  //   B12/B13이 비어 있으면(구버전 시트) GAS_* 상수로 폴백 — _insertFormulas15b와 글자 그대로 동일해야 함.
  const AGENT=`IF(OR('⚙️ 설정'!$B$13="",'⚙️ 설정'!$B$13=0),${GAS_PACK_AGENT_KRW},'⚙️ 설정'!$B$13)`;
  const DOM=`IF(OR('⚙️ 설정'!$B$12="",'⚙️ 설정'!$B$12=0),${GAS_DOMESTIC_SHIP_KRW},'⚙️ 설정'!$B$12)`;
  // 수출신고비(B14)는 0이 정상값(대부분 무해당)이라 위 두 개와 달리 "0=미입력" 취급하지 않는다.
  const EXPD=`IF('⚙️ 설정'!$B$14="",0,'⚙️ 설정'!$B$14)`;

  // ★ v1.9.12: AK~AN(메가포/메가와리 이익·마진율)은 A~AA(27컬럼) 연속 블록 밖이라
  //   별도 배열로 모아 두었다가 아래서 따로 setValues 한다(AB~AJ는 이 함수가 손대지 않는
  //   다른 열이라 A~AA 배열에 이어붙이면 안 된다).
  const megaFormulas=[];

  const rows=items.map((i,idx)=>{
    const r=idx+2;
    // ★ 새 컬럼 배치: G=소싱가 H=무게 I=배대지 K=마진율 N=현재QSM가 O=고객배송비
    const sG=`G${r}`, sH=`H${r}`, sI=`I${r}`, sK=`K${r}`;
    const sN=`N${r}`, sO=`O${r}`, sP=`P${r}`;
    // K열 마진율이 비면 Config B10 사용
    const sKeff=`IF(OR(${sK}="",${sK}=0),${DMR},${sK})`;
    // ★ AC열 상품별 수수료율이 비면 Config B3 기본 수수료 사용 (시트 0.00%p 정합)
    const sFEE=`IF(OR(AC${r}="",AC${r}=0),${FEE},AC${r})`;
    // ★ 2026-07-26: 포장비/국내배송비 vs 포장대행비는 배송사별 배타적 항목 — 둘 다 더하면 이중계상.
    //   사장님 확인: KSE/MIR REG(직접포장 후 배대지 발송) = 포장비(B8)+국내배송비(B12),
    //   캐리투제이(포장·국내배송까지 대행) = 포장대행비(B13)만. J열(배송사) 문자열로 분기한다.
    //   _insertFormulas15b와 글자 그대로 동일해야 함.
    const sJ=`J${r}`;
    const sPACKSIDE=`IF(ISNUMBER(SEARCH("캐리투제이",${sJ})),${AGENT},(${PACK}+${DOM}))`;
    // ★ 정본 총원가 = 소싱가 + 배대지 + [포장비+국내배송비 또는 포장대행비] + 수출신고비
    //   (큐텐수수료 제외) — v1.9.2: 수출신고비 누락 버그 수정 / 2026-07-26: 포장방식 배송사별 분기
    const sTC=`(${sG}+${sI}+${sPACKSIDE}+${EXPD})`;
    // ★ 부가세환급 = 소싱가 × B9% (B9 = 100/11 = 9.0909… ← 소싱가가 부가세 포함가)
    const sVAT=`(${sG}*${VAT}/100)`;
    // 판매가¥ = 현재QSM가 or 평상시가 / 매출¥ = 판매가 + 고객배송비
    const sPRICE=`IF(${sN}>0,${sN},IFERROR(VALUE(${sP}),0))`;
    const sGROSS=`(${sPRICE}+${sO})`;
    // ★ 수수료¥ = ROUND(판매가×상품율) + ROUND(고객배송비×배송비율)
    //   요율이 둘이다 — 매출 전체에 상품율을 곱하면 배송비 몫이 과다계상된다(실측 확정).
    const sFEEJPY=`(ROUND(${sPRICE}*(${sFEE})/100,0)+ROUND(${sO}*${SFEE}/100,0))`;

    // ★ v1.9.12: 메가포/메가와리 이익(₩)·마진율(%) — common/margin.js QM.evaluateMega와 동일
    //   산식(분모=총원가). Q(메가포가)/R(메가와리가)는 이 행에서 아래 return 배열에 이미
    //   수식으로 채워지므로 셀 참조로 그대로 쓴다. _insertFormulas15b와 글자 그대로 동일해야 함.
    const sQ=`Q${r}`, sR=`R${r}`;
    const sMPSET=`(FLOOR(${sQ}*(1-(${sFEE})/100-0.095))+${sO}*(1-${SFEE}/100))`;
    const sMPPROFIT=`(${sMPSET}*${EXCH}-${sTC}+${sVAT})`;
    // ★★ v1.9.17: 메가와리 정산식 최종 확정 (사본2 _insertFormulas15b와 글자 그대로 동일해야 함)
    //   실질정산 = 고객결제(0.8R) + Qoo10보상금(0.1R) − 총수수료(WF) − 시스템이용료(결제액 1%) ≈ 0.762R
    //   ⚠️ 셀러부담(WS)은 Q통장 별도차감 + 할인지원수수료 감면이 상계 → 둘 다 식에서 제외.
    const sMWSET=`(FLOOR(${sR}*(1-${WR}/100)+${sR}*(${WR}-${WS})/100-${sR}*${WF}/100-${sR}*(1-${WR}/100)*${MWSYS}/100)+${sO}*(1-${SFEE}/100))`;
    const sMWPROFIT=`(${sMWSET}*${EXCH}-${sTC}+${sVAT})`;
    megaFormulas.push([
      `=IFERROR(IF(OR(${sG}=0,${sQ}=""),"",ROUND(${sMPPROFIT},0)),"")`,               // AK: 메가포이익(₩)
      `=IFERROR(IF(OR(${sG}=0,${sQ}=""),"",ROUND((${sMPPROFIT})/${sTC}*100,2)),"")`,  // AL: 메가포마진율(%)
      `=IFERROR(IF(OR(${sG}=0,${sR}=""),"",ROUND(${sMWPROFIT},0)),"")`,               // AM: 메가와리이익(₩)
      `=IFERROR(IF(OR(${sG}=0,${sR}=""),"",ROUND((${sMWPROFIT})/${sTC}*100,2)),"")`,  // AN: 메가와리마진율(%)
    ]);

    return [
      //── 섹션1 상품 기본 (A~D) ──────────────────────────────────
      i.code       ||'',   // A: ItemCode
      i.brand      ||'',   // B: 브랜드명 ★ (이전 U→B)
      i.sellerCode ||i.koreanName||'', // C: 한국어 상품명
      i.name       ||'',   // D: 일본어 상품명

      //── 섹션2 소싱 입력 (E~K) ──────────────────────────────────
      i.sourcingSite||'',  // E: 소싱처 (예: 올리브영, 네이버)
      i.sourceUrl  ||'',   // F: 소싱처URL
      i.sourcePrice||0,    // G: 소싱가(₩)
      i.weight     ||0,    // H: 무게(kg)
      i.shipFee    ||0,    // I: 배대지비용(₩)
      i.carrier    ||'',   // J: 배송사
      i.marginRate ||'',   // K: 마진율(%) — 빈 값이면 Config B10

      //── 섹션3 비용 소계 (L~M) [수식] ──────────────────────────
      // L: 수수료+포장 = 수수료¥ × 환율 + 포장(배송사별 분기, sPACKSIDE)
      //    ★ 수수료는 상품가(B3)·고객배송비(B11)에 **각각 다른 요율**, ¥ 단위 ROUND — 정본 QM.evaluate와 동일
      `=IFERROR(IF(AND(${sN}=0,${sP}=""),"",${sFEEJPY}*${EXCH}+${sPACKSIDE}),"")`,
      // M: 총원가 = 소싱가 + 배대지 + 포장비 + 포장대행비 + 국내배송비 + 수출신고비  ★ 큐텐수수료 제외
      `=IFERROR(IF(${sG}=0,"",${sTC}),"")`,

      //── 섹션4 QSM 현재 (N~O) ───────────────────────────────────
      i.curPrice       ||0, // N: 현재QSM가(¥)
      i.customerShipJpy||0, // O: 고객배송비(¥)

      //── 섹션5 추천 판매가 (P~R) [수식] ────────────────────────
      // P: 평상시가 — 정본 역산 (요율 2종이라 형태가 바뀐다)
      //    판매가¥ = ROUNDUP( [ 총원가×(1+목표마진율)/환율
      //                         − 고객배송비¥×(1−배송비율) ] / (1−상품율) / 10 ) × 10
      //    ★ 2026-07-27 정정: 예전 식은 분자에 −부가세환급이 있어 목표%를 환급후 기준으로
      //    캘리브레이션했다. 사용자 지적("15%는 환급전 기준") 반영해 −부가세환급 항 제거 —
      //    이제 목표%는 환급전 마진율과 일치하고, 환급후는 그보다 부가세환급 비율만큼 더 높게 나온다.
      //    (common/margin.js QM.calcMargin과 동일 정정, 사본1↔사본2 글자 그대로 동일해야 함)
      `=IFERROR(IF(${sG}=0,"",MAX(0,ROUNDUP(((${sTC}*(1+${sKeff}/100)/${EXCH}-${sO}*(1-${SFEE}/100))/(1-(${sFEE})/100))/10)*10)),"")`,
      // Q: 메가포가 — ★ 메가포 셀러 실질부담 9.5% 고정(쿠폰5%+포인트환원4.5%), 큐토/큐렌즈와 0.00%p 일치
      //   targetSettle=INT(평상시가×(1-수수료)) ÷ (1-수수료-0.095) → 10엔 올림. (Config 메가포%는 무시)
      `=IFERROR(IF(${sP}="","",CEILING(ROUND(${sP}*(1-(${sFEE})/100),0)/(1-(${sFEE})/100-0.095),10)),"")`,
      // R: 메가와리가
      `=IFERROR(IF(${sP}="","",ROUNDUP(${sP}*(1-(${sFEE})/100)/${MWDEN}/10)*10),"")`,

      //── 섹션6 수익 분석 (S~V) [수식] ──────────────────────────
      // S: 판매가원환산 = (현재QSM가 or 평상시가 + 고객배송비) × 환율
      `=IFERROR(IF(AND(${sN}=0,${sP}=""),"",(IF(${sN}>0,${sN},IFERROR(VALUE(${sP}),0))+${sO})*${EXCH}),"")`,
      // T: 총비용 = 총원가 (M열과 동일) — ★ 큐텐수수료는 원가가 아니라 매출 차감 항목
      `=IFERROR(IF(${sG}=0,"",${sTC}),"")`,
      // U: 이익(₩) = 매출₩ − 총원가 − 수수료₩ + 부가세환급   ★ 정본 (환급 후)
      //    수수료₩ = INT(매출¥ × 수수료율/100) × 환율   (¥ 단위 내림)
      `=IFERROR(IF(AND(${sN}=0,${sP}=""),"",ROUND(${sGROSS}*${EXCH}-${sTC}-${sFEEJPY}*${EXCH}+${sVAT},0)),"")`,
      // V: 실제마진율(%) = 이익 / 총원가 × 100   ★ 분모는 언제나 총원가 (매출 아님)
      `=IFERROR(IF(AND(${sN}=0,${sP}=""),"",ROUND((${sGROSS}*${EXCH}-${sTC}-${sFEEJPY}*${EXCH}+${sVAT})/${sTC}*100,2)),"")`,

      //── 섹션7 메타 (W~Y) ───────────────────────────────────────
      i.status ||'판매중', // W: 상태
      i.memo   ||'',       // X: 메모
      ts,                  // Y: 마지막업데이트
      //── 섹션8 상품 분류 (Z~AA) ★ v1.6 ─────────────────────────
      i.itemType === 'bundle' ? '기획' : '단품', // Z: 상품종류
      +i.componentCount || 0,                     // AA: 구성품 수
    ];
  });
  if(rows.length) sheet.getRange(2,1,rows.length,27).setValues(rows);
  // ★ v1.9.12: AK~AN(메가포/메가와리 이익·마진율) — A~AA 블록과 분리 기록 (AB~AJ 보존)
  if(megaFormulas.length) sheet.getRange(2,37,megaFormulas.length,4).setValues(megaFormulas);
  // ★ AC(29) 상품별 수수료율(%) — 메인 블록(A~AA)과 분리 기록 (AB 브랜드코드 보존)
  if(rows.length){
    if(sheet.getRange(1,29).getValue()==='') _setCell(sheet, 1, 29, '수수료율(%)');
    if(sheet.getRange(1,30).getValue()==='') _setCell(sheet, 1, 30, '등록일시');  // ★ v1.8.5 AD
    const feeRows = items.map(i => [ (+i.qFeeRate > 0) ? +i.qFeeRate : '' ]);
    sheet.getRange(2,29,feeRows.length,1).setValues(feeRows);
  }
  return {ok:true,saved:rows.length,count:rows.length};
}

// ── LENS_SAVE_PARTIAL: 수정한 상품만 부분 저장 (전체 clear·수식 재생성 회피 → 빠름) ──
//   ItemCode로 기존 행을 찾아 입력 셀(B~K,N,O,W,X,AC)만 업데이트. 수식(L,M,P~V) 행은 그대로 유지.
//   신규 행(미매칭/코드없음)이 하나라도 있으면 {needFull:true} 반환 → 큐렌즈가 전체저장으로 폴백(수식 생성 필요).
function lensSavePartial(sheet, items){
  if(!items || !items.length) return {ok:true, updated:0};
  const lastRow = sheet.getLastRow();
  const codeRow = {};
  if(lastRow >= 2){
    const aCol = sheet.getRange(2,1,lastRow-1,1).getValues();
    aCol.forEach((row,i)=>{ const c=String(row[0]||'').trim(); if(c) codeRow[c]=i+2; });
  }
  // 신규(미매칭 또는 코드없음) 있으면 전체저장 필요 신호
  const missing = items.filter(i=>{ const c=String(i.code||'').trim(); return !c || !codeRow[c]; });
  if(missing.length) return {ok:false, needFull:true, missing:missing.length};

  const ts = new Date().toLocaleString('ko-KR');
  let updated = 0;
  items.forEach(i=>{
    const row = codeRow[String(i.code).trim()];
    const setIf = (col,val)=>{ if(val!==undefined && val!==null && String(val)!=='') _setCell(sheet,row,col,val); };
    setIf(2, i.brand);                       // B 브랜드
    setIf(3, i.sellerCode || i.koreanName);  // C 한국어 상품명
    setIf(4, i.name);                        // D 일본어 상품명
    setIf(5, i.sourcingSite);                // E 소싱처
    setIf(6, i.sourceUrl);                   // F URL
    if(i.sourcePrice!==undefined)     _setCell(sheet,row,7,  i.sourcePrice||0);     // G 소싱가
    if(i.weight!==undefined)          _setCell(sheet,row,8,  i.weight||0);          // H 무게
    if(i.shipFee!==undefined)         _setCell(sheet,row,9,  i.shipFee||0);         // I 배대지
    setIf(10, i.carrier);                    // J 배송사
    _setCell(sheet,row,11, i.marginRate||'');                                       // K 마진율(빈값=기본)
    if(i.curPrice!==undefined)        _setCell(sheet,row,14, i.curPrice||0);        // N 현재QSM가
    if(i.customerShipJpy!==undefined) _setCell(sheet,row,15, i.customerShipJpy||0); // O 고객배송비
    setIf(23, i.status);                     // W 상태
    _setCell(sheet,row,24, i.memo||'');      // X 메모 (빈값도 반영 — 지우기 가능)
    _setCell(sheet,row,25, ts);              // Y 마지막 업데이트
    _setCell(sheet,row,29, (+i.qFeeRate>0)?+i.qFeeRate:'');                          // AC 수수료율
    updated++;
  });
  return {ok:true, updated};
}

// ── LENS_LOAD_MARGIN_CALC ────────────────────────────────────────
function lensLoadMarginCalc(ss){
  const calcSheet=ss.getSheetByName('마진계산기ver3');
  if(!calcSheet) return {ok:false,error:'마진계산기ver3 시트를 찾을 수 없음'};
  const lastRow=calcSheet.getLastRow(); if(lastRow<2) return {ok:true,rows:[],config:null};
  const maxRow=Math.min(lastRow,600);
  const rawVals=calcSheet.getRange(1,1,maxRow,Math.max(calcSheet.getLastColumn(),40)).getValues();
  let config=null;
  for(let i=1;i<Math.min(rawVals.length,5);i++){
    const row=rawVals[i]; const exch=parseFloat(row[37]),fee=parseFloat(row[38]),mgn=parseFloat(row[39]);
    if(!isNaN(exch)&&exch>5){config={exchangeRate:exch,qFeeRate:!isNaN(fee)?fee:0.13,targetMargin:!isNaN(mgn)?mgn:0.10,vatRate:10/110};break;}
  }
  const rows=rawVals.map(row=>row.map(cell=>{
    if(cell===null||cell===undefined||cell==='') return '';
    if(cell instanceof Date){const m=('0'+(cell.getMonth()+1)).slice(-2),d=('0'+cell.getDate()).slice(-2);return m+'-'+d;}
    return String(cell);
  }));
  return {ok:true,rows,config};
}

// ── LENS_INIT_SHEETS (v1.5b) ─────────────────────────────────────
function lensInitSheets(ss){
  try{
    // ⚙️ 설정
    let cfg=ss.getSheetByName('⚙️ 설정');
    if(!cfg) cfg=ss.insertSheet('⚙️ 설정'); else cfg.clear();
    cfg.getRange('A1:B14').setValues([
      ['⚙️ QLens 설정 v1.5b', ''],
      ['환율 (1¥ = ?₩)',          9.7],  // B2 = **매출** 환율 (판매가·수수료 ¥→₩)
                                          //  ★ 환율 정본 9.7. ShipRates!F1(원가환율)과 **같은 값**.
                                          //  둘은 목적이 다른 셀이지만 현재 값은 동일하게 맞춘다.
                                          //  ⚠️ B2는 배대지 산출에 관여하지 않는다 — 배대지는 F1이 결정.
      ['큐텐 수수료 (%)',          13],   // B3 ★ 확정 13% (실측 중앙값 12.5%, 보수적 안전마진). AC열 상품별 율 우선
      ['메가포 포인트율 (%)',      10],   // B4
      ['메가와리 할인율 (%)',      20],   // B5
      ['메가와리 행사수수료 (%)', 13],   // B6
      ['메가와리 셀러부담 (%)',   10],   // B7
      ['국내 포장비 (₩, 고정)',   500],  // B8
      ['부가세 환급율 (%)',   100/11],   // B9 ★ 소싱가 × 10/110 = 9.0909…% (소싱가는 부가세 포함가)
      ['기본 마진율 (%, I열 비울 시)', 10],  // B10 ★ 평상시 기본 마진율 10%
      ['배송비 수수료 (%)',        10],   // B11 ★ 고객배송비에 붙는 요율 — B3(상품)와 **다른 값**.
                                          //  실측 확정 10.0% (배송비 567→57 / 438→44 / 668→67 / 788→79).
                                          //  ⚠️ 표본 4종 금액뿐이라 잠정치. 바뀌면 이 셀만 고치면 된다(재배포 불필요).
      ['국내배송비 (₩, 고정)',   1000],  // B12 ★ v1.9.2 신설 — 예전엔 GAS_DOMESTIC_SHIP_KRW 상수 하드코딩,
                                          //  큐렌즈/큐토는 calcSettings(크롬 로컬)에서 읽어 이중출처였다. 이제 이 셀이 정본.
      ['포장대행비 (₩, 고정)',   1000],  // B13 ★ v1.9.2 신설 — 예전엔 GAS_PACK_AGENT_KRW 상수 하드코딩. 위와 동일 사유.
      ['수출신고비 (₩, 고정)',      0],  // B14 ★ v1.9.2 신설 — 예전엔 총원가 수식에서 통째로 누락됐었다
                                          //  (calcSettings.exportDeclCost를 큐렌즈만 반영, 시트 M/T열엔 항 자체가 없었음).
    ]);
    cfg.getRange('A1:B1').merge().setBackground('#1a73e8').setFontColor('#fff').setFontWeight('bold').setHorizontalAlignment('center').setFontSize(13);
    cfg.getRange('A2:A14').setFontWeight('bold').setBackground('#f8fafc');
    cfg.getRange('B2:B14').setBackground('#fff8e1').setHorizontalAlignment('right')
      .setBorder(true,true,true,true,false,false,'#fbc02d',SpreadsheetApp.BorderStyle.SOLID);
    cfg.setColumnWidth(1,240); cfg.setColumnWidth(2,100);
    cfg.getRange('A15').setValue(
      '💡 B열 수식 참조 위치\n'+
      '  B2:환율  B3:수수료%  B4:메가포%\n'+
      '  B5:메가와리할인%  B6:행사수수료%  B7:셀러부담%\n'+
      '  B8:포장비₩  B9:부가세환급율%  B10:기본마진율%  B11:배송비수수료%\n'+
      '  B12:국내배송비₩  B13:포장대행비₩  B14:수출신고비₩\n\n'+
      '수수료 = ROUND(판매가¥ × B3%) + ROUND(고객배송비¥ × B11%)   ※ 요율이 둘이다\n'+
      '수수료+포장비 = 위 수수료 × 환율 + 포장비\n'+
      '총원가 = 소싱가 + 국제배송비 + 국내배송비(B12) + 포장비(B8) + 포장대행비(B13) + 수출신고비(B14)  (큐텐수수료 제외)\n'+
      '이익   = 매출 - 총원가 - 큐텐수수료 + 부가세환급\n'+
      '마진율 = 이익 / 총원가 × 100   ※ 분모는 언제나 총원가 (매출 아님)\n'+
      '※ 부가세환급 = 소싱가 × 10/110 (소싱가가 부가세 포함가이므로 10%가 아님)\n'+
      '※ 큐텐 수수료에 일본 소비세 배수(×1.1)를 곱하지 말 것 — 해외사업자라 부가가치세율 0% 적용\n'+
      '※ 배송비 수수료율(B11 = 10%)은 상품 수수료율(B3)과 다른 값입니다 — 실측 확정\n'+
      '※ B12·B13·B14는 v1.9.2 신설 — 큐렌즈·큐토도 이 셀을 정본으로 읽습니다(설정 화면은 읽기 전용 미러)'
    ).setFontStyle('italic').setFontColor('#64748b').setFontSize(10).setWrap(true);
    cfg.getRange('A15:B15').merge(); cfg.setRowHeight(15,110);

    // 📦 상품관리 (25컬럼 A~Y) ─────────────────────────────────
    let sheet=ss.getSheetByName('📦 상품관리');
    if(!sheet) sheet=ss.insertSheet('📦 상품관리');

    // ★ 사용자 요청 컬럼 순서 (2025.05.21 확정)
    const headers=[
      'ItemCode','브랜드명','한국어 상품명','일본어 상품명',             // A~D 섹션1
      '소싱처','소싱처URL','소싱가(₩)','무게(kg)','배대지비용(₩)','배송사','목표마진율(%)', // E~K 섹션2 (K=입력값, 비우면 Config B10)
      '수수료+포장(₩)','총원가(₩)',                                     // L~M 섹션3 수식
      '현재QSM가(¥)','고객배송비(¥)',                                   // N~O 섹션4
      '평상시가(¥)','메가포가(¥)','메가와리가(¥)',                      // P~R 섹션5 수식
      '판매가원환산(₩)','총비용(₩)','이익(₩)','실제마진율(%)',          // S~V 섹션6 수식 (V=계산결과)
      '상태','메모','마지막업데이트',                                    // W~Y 섹션7
      '상품종류','구성품수',                                              // Z~AA ★ v1.6 NEW
      '브랜드코드','수수료율(%)','등록일시',                              // AB~AD ★ v1.8.5
      '실측배송비(₩)','실측배송비 확인일',                                // AE~AF ★ v1.9.4
      '실측포장비(₩)','실측포장비 확인일',                                // AG~AH ★ v1.9.4
      '등록키워드','키워드 수집일',                                       // AI~AJ ★ v1.9.11 (lensFixHeaders와 정합 — 여기 누락돼 있던 것 보완)
      '메가포이익(₩)','메가포마진율(%)','메가와리이익(₩)','메가와리마진율(%)', // AK~AN ★ v1.9.12
    ];
    sheet.getRange(1,1,1,headers.length).setValues([headers])
      .setFontWeight('bold').setFontColor('#fff').setHorizontalAlignment('center').setVerticalAlignment('middle');
    sheet.setRowHeight(1,38);
    // ★ 기존 병합 해제 후 고정 (옛 시트 구조 호환)
    try {
      const lastRow = Math.max(sheet.getLastRow(), 2);
      sheet.getRange(1, 1, lastRow, 30).breakApart();
    } catch (e) { /* 병합 없으면 무시 */ }
    sheet.setFrozenRows(1);
    sheet.setFrozenColumns(2);

    // 컬럼 너비 (25개 A~Y)
    [110,100,200,260,  // A~D
     80,200,90,60,80,75,62,  // E~K
     105,100,  // L~M
     90,88,    // N~O
     88,85,95, // P~R
     115,100,90,78, // S~V
     75,140,120, // W~Y
     75,70,      // Z~AA (상품종류/구성품수)
     90,72,140,  // AB~AD (브랜드코드/수수료율%/등록일시) ★ v1.8.3/v1.8.5
     105,120,    // AE~AF (실측배송비/확인일) ★ v1.9.4
     105,120,    // AG~AH (실측포장비/확인일) ★ v1.9.4
     150,120,    // AI~AJ (등록키워드/키워드 수집일) ★ v1.9.11
     105,90,105,90, // AK~AN (메가포이익/메가포마진율/메가와리이익/메가와리마진율) ★ v1.9.12
    ].forEach((w,i)=>sheet.setColumnWidth(i+1,w));

    // 헤더 색상 (섹션별)
    sheet.getRange('A1:D1').setBackground('#1565c0');  // 섹션1 상품기본 (파랑)
    sheet.getRange('E1:K1').setBackground('#2e7d32');  // 섹션2 소싱입력 (초록)
    sheet.getRange('L1:M1').setBackground('#e65100');  // 섹션3 비용소계 (주황)
    sheet.getRange('N1:O1').setBackground('#0277bd');  // 섹션4 QSM현재 (파랑)
    sheet.getRange('P1:R1').setBackground('#f57c00');  // 섹션5 추천가 (주황)
    sheet.getRange('S1:V1').setBackground('#c62828');  // 섹션6 수익분석 (빨강)
    sheet.getRange('W1:Y1').setBackground('#424242');  // 섹션7 메타 (회색)
    sheet.getRange('Z1:AD1').setBackground('#424242');  // 섹션7-2 상품종류~등록일시 ★ v1.9.14 (배경색 누락으로 흰 글씨/흰 배경 묻힘 버그 수정)
    sheet.getRange('AE1:AH1').setBackground('#00695c'); // 섹션8 실측배송비·포장비 ★ v1.9.4
    sheet.getRange('AI1:AJ1').setBackground('#5d4037'); // 섹션8-2 등록키워드/키워드수집일 ★ v1.9.14 (위와 동일 버그 수정)
    sheet.getRange('AK1:AN1').setBackground('#c62828'); // 섹션9 메가포/메가와리 이익·마진율 (S~V와 동색) ★ v1.9.12
    // ★ v1.9.15: 🔎 소싱가 변동 확인 기능 롤백 — AO~AP는 더 이상 헤더 배열에 없음. 남은 헤더 잔재만 정리.
    try { sheet.getRange('AO1:AP1').clearContent().setBackground(null); } catch (e) {}

    // 배경색 (섹션별)
    sheet.getRange('E2:K1000').setBackground('#f0fff4');  // 소싱입력 연초록
    sheet.getRange('L2:M1000').setBackground('#fff8e1').setFontColor('#666').setFontStyle('italic');
    sheet.getRange('N2:O1000').setBackground('#e3f2fd');  // QSM현재 연파랑
    sheet.getRange('P2:R1000').setBackground('#fff3e0').setFontWeight('bold').setNumberFormat('"¥"#,##0');
    sheet.getRange('S2:S1000').setBackground('#fce4ec').setNumberFormat('"₩"#,##0');
    sheet.getRange('T2:T1000').setBackground('#fce4ec').setNumberFormat('"₩"#,##0');
    sheet.getRange('U2:U1000').setBackground('#e8f5e9').setFontWeight('bold').setNumberFormat('"₩"#,##0');
    sheet.getRange('V2:V1000').setBackground('#e8f5e9').setFontWeight('bold').setNumberFormat('0.0"%"');
    // ★ v1.9.12: 메가포/메가와리 이익·마진율 — S~V(수익분석)와 동일 스타일
    sheet.getRange('AK2:AK1000').setBackground('#e8f5e9').setFontWeight('bold').setNumberFormat('"₩"#,##0');
    sheet.getRange('AL2:AL1000').setBackground('#e8f5e9').setFontWeight('bold').setNumberFormat('0.0"%"');
    sheet.getRange('AM2:AM1000').setBackground('#e8f5e9').setFontWeight('bold').setNumberFormat('"₩"#,##0');
    sheet.getRange('AN2:AN1000').setBackground('#e8f5e9').setFontWeight('bold').setNumberFormat('0.0"%"');

    // 숫자 포맷
    sheet.getRange('G2:G1000').setNumberFormat('"₩"#,##0');   // 소싱가
    sheet.getRange('H2:H1000').setNumberFormat('0.0"kg"');     // 무게
    sheet.getRange('I2:I1000').setNumberFormat('"₩"#,##0');   // 배대지비용
    sheet.getRange('K2:K1000').setNumberFormat('0.0"%"');      // 마진율
    sheet.getRange('L2:M1000').setNumberFormat('"₩"#,##0');   // 수수료+포장, 총원가
    sheet.getRange('N2:O1000').setNumberFormat('"¥"#,##0');   // 현재QSM가, 고객배송비
    sheet.getRange('AC2:AC1000').setNumberFormat('0.0"%"');   // ★ v1.8.3 상품별 수수료율

    // 마진율(V) 조건부 서식 ─────────────────────────────────────
    const rules=[
      SpreadsheetApp.newConditionalFormatRule()
        .whenTextEqualTo('ja').setBackground('#e3f2fd')
        .setRanges([sheet.getRange('D2:D1000')]).build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenNumberLessThan(0).setBackground('#ffcdd2').setFontColor('#c62828')
        .setRanges([sheet.getRange('V2:V1000')]).build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenNumberBetween(0,5).setBackground('#fff9c4').setFontColor('#f57f17')
        .setRanges([sheet.getRange('V2:V1000')]).build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenNumberGreaterThan(20).setBackground('#c8e6c9').setFontColor('#1b5e20')
        .setRanges([sheet.getRange('V2:V1000')]).build(),
    ];
    sheet.setConditionalFormatRules(rules);

    // 마진율 K열 유효성 검사 (0~100)
    sheet.getRange('K2:K1000').setDataValidation(
      SpreadsheetApp.newDataValidation().requireNumberBetween(0,100).setAllowInvalid(false).build()
    );

    // 기존 데이터 수식 재삽입
    const lastRow=sheet.getLastRow();
    if(lastRow>1) _insertFormulas15b(sheet,2,lastRow);

    // ★ v1.8.4: QSM_Lens_Sourcing(소싱 표준양식) 제거 — 사용자가 📦 상품관리에 직접 입력
    _removeSourcingSheet(ss);
    _createShipRatesSheet(ss);  // ★ NEW: 배대지 요율표
    _createBundlesSheet(ss);
    _createKeywordSheet(ss);    // ★ 병합: 키워드 관리 시트(14컬럼)
    _createGuideSheet(ss);      // ★ v1.8.4: 📖 사용설명서 시트 (맨 앞)

    return {ok:true,msg:'시트 세팅 완료 (v1.8.4 / 사용설명서 + Items + Config + ShipRates + Bundles + Keywords)',sheets:['📖 사용설명서','⚙️ 설정','📦 상품관리','🚚 배송비요율','🎁 기획세트','🔑 키워드']};
  }catch(err){return {ok:false,error:'시트 세팅 실패: '+err.message};}
}

// ★ v1.8.4: 소싱 시트(QSM_Lens_Sourcing) 삭제 — 기능 폐지
function _removeSourcingSheet(ss){
  try { var s = ss.getSheetByName('QSM_Lens_Sourcing'); if(s) ss.deleteSheet(s); }
  catch(e){ Logger.log('[_removeSourcingSheet] '+e.message); }
}

// ★ v1.8.4: 📖 사용설명서 시트 (맨 앞) — 비전공자가 직접 데이터 입력할 수 있게 안내
function _createGuideSheet(ss){
  try {
    var name = '📖 사용설명서';
    var sheet = ss.getSheetByName(name);
    if (sheet) sheet.clear(); else sheet = ss.insertSheet(name, 0);
    ss.setActiveSheet(sheet); ss.moveActiveSheet(1);   // 항상 맨 앞으로

    sheet.setColumnWidth(1, 240);
    sheet.setColumnWidth(2, 600);

    var rows = [
      ['📖 QLens(큐렌즈) 사용설명서', ''],
      ['이 스프레드시트는?', '큐렌즈 크롬 확장과 자동으로 동기화되는 데이터 저장소입니다. 확장에서 [시트 불러오기 / 저장]을 누르면 아래 시트들과 데이터를 주고받습니다. 표를 직접 수정해도 됩니다.'],
      ['버전', 'GAS ' + GAS_VERSION + ' · 주문별 손익(구입원가·마진)은 이제 일일정산 시트 하나로 통합됐습니다(구 "💰 주문정산" 시트는 폐지). 총원가 계산에는 국내배송비·포장비·포장대행비·수출신고비 4항목 모두 반영되고, 이 4개 값은 시트 Config 셀(B8/B12/B13/B14)이 정본입니다. 실제 배포된 버전은 확장의 🩺 상태 확인으로 대조하세요.'],
      ['── 시트 안내 (총 8개) ──', '아래 순서대로 왼쪽 탭에 있습니다. 각 시트를 누르면 해당 설명대로 사용하세요.'],
      ['① 📦 상품관리', '내용: ★메인 시트. 등록/관리 중인 모든 상품의 소싱정보·비용·마진·판매가가 한 행씩 있습니다.\n사용법: QSM에서 불러오면 자동으로 채워집니다. 직접 입력도 가능 (아래 "직접 입력하는 법" 참고). 초록 배경(E~K)만 손으로 입력하고, 주황/빨강(L·M·P~V)은 수식이니 건드리지 마세요.'],
      ['② ⚙️ 설정', '내용: 환율·큐텐수수료·포장비·국내배송비 등 계산에 쓰이는 설정값 14개(B2~B14).\n사용법: 숫자만 바꾸면 재배포 없이 전체 계산에 즉시 반영됩니다. 각 셀 뜻은 아래 "Config 항목 안내" 참고.'],
      ['③ 🚚 배송비요율', '내용: 무게 구간별 국제배송(배대지) 요율표 + 1행에 유류할증 단가(B1)·원가환율(F1).\n사용법: 매달 1일 배대지 회사 공지값을 B1에 입력 → 확장에서 [🔄 유류할증 갱신] 클릭. 요율표 자체(3행~)는 배송사가 바뀌지 않는 한 안 건드려도 됩니다.'],
      ['④ 🎁 기획세트', '내용: 기획세트(번들) 상품의 구성품 목록(세트 1개 = 여러 행).\n사용법: 확장에서 자동 관리됩니다. 구성품명·소싱URL·가격·무게·증정여부를 직접 고쳐도 됩니다.'],
      ['⑤ 🔑 키워드', '내용: 상품별로 수집한 일본어 검색 키워드와 카테고리·빈도수.\n사용법: 확장의 키워드 수집 기능을 쓸 때만 채워집니다. 안 쓰면 비워둬도 무방합니다.'],
      ['⑥ 🧾 세금계산서', '내용: 세금계산서(매입 증빙) — 발행일·거래처·공급가액·부가세·합계.\n사용법: 배대지·포장 등 매입 세금계산서를 받으면 여기에 기록해 두면 부가세 신고 때 모아 보기 편합니다.'],
      ['⑦ 📋 대행요율', '내용: 대행지(배송대행/포장대행)의 무게 구간별 요금표.\n사용법: 대행지 요금이 바뀌면 이 표의 숫자만 고치면 됩니다. 초기값은 예시이니 실제 계약 요금으로 바꿔서 쓰세요.'],
      ['⑧ 일일정산', '내용: 큐텐 주문을 매일 자동 기록 — 가주문(1단계) → 정산CSV 대조 후 확정(2단계). 주문별 손익(구입원가·마진)도 이 한 시트에서 관리합니다 (v1.9.3부터 "💰 주문정산" 시트 통합).\n사용법: 확장이 주문을 감지하면 자동으로 한 줄씩 쌓입니다. 대시보드의 "손익계산(2차)"가 가주문 행의 구입원가·마진을 QM 정본 공식으로 채워 추정치를 보여주고, 정산CSV로 대조되면 "상태" 열이 확정으로 바뀌며 실측치로 대체됩니다.'],
      ['── 📦 상품관리 직접 입력하는 법 ──', '아래 "입력" 컬럼에만 값을 넣으세요. 주황/빨강 컬럼(L·M·P~V)은 자동 계산되는 수식이니 건드리지 마세요.'],
      ['A  ItemCode', '큐텐 상품코드(11자리). QSM에서 불러오면 자동으로 채워집니다. 직접 추가도 가능.'],
      ['B  브랜드명(일본어)', '큐텐 표기 브랜드명. 비워도 됩니다.'],
      ['C  한국어 상품명', '내가 알아보는 상품명.'],
      ['D  일본어 상품명', '큐텐에 등록된 상품명.'],
      ['E  소싱처', '예: 올리브영, 네이버, 쿠팡.'],
      ['F  소싱처 URL', '구매 페이지 주소.'],
      ['G  소싱가(₩)  ★필수', '한국에서 사오는 가격(원화). 이 값이 있어야 마진이 계산됩니다.'],
      ['H  무게(kg)  ★입력', '예: 0.8. 이 값을 입력/수정하면 J(배송사) 요율표로 I(배대지비용)가 자동 입력됩니다.'],
      ['I  배대지비용(₩)', '국제배송비(원화). H(무게)·J(배송사)를 바꾸면 ShipRates 요율표 최종금액(유류할증 포함)으로 자동 채워집니다.'],
      ['J  배송사  ★입력', '예: KSE, MIR REG. ShipRates 탭의 배송사명과 일치해야 I열 자동계산이 됩니다.'],
      ['K  목표마진율(%)', '★입력값. "이 마진율로 팔고 싶다"는 목표. 비우면 Config 기본값(B10) 적용. 채우면 그 상품만 다른 마진율로 판매가(P~R) 재계산.'],
      ['N  현재 QSM 판매가(¥)', '큐텐에 현재 올라간 판매가(엔). 있으면 그 가격 기준으로 마진을 보여줍니다.'],
      ['O  고객배송비(¥)', '고객이 내는 배송비(엔). 보통 0.'],
      ['W  상태', '판매중 / 품절 / 판매중지 / 단종 등. 확장이 QSM 상태를 불러와 자동 기록합니다.'],
      ['X  메모', '자유 메모(예: "중복상품 다른상품으로 대체"). 확장·시트 화면에만 표시되고 QSM에는 반영되지 않습니다.'],
      ['AC 수수료율(%)', '상품별 큐텐 수수료. 비우면 Config 기본값(B3, 13%) 적용.'],
      ['── 자동 계산 (수정 금지) ──', 'L 수수료+포장 / M 총원가 / P 평상시가 / Q 메가포가 / R 메가와리가 / S 판매가환산 / T 총비용 / U 이익 / V 실제마진율(이익÷총원가, 결과값) / AK~AN 메가포·메가와리 이익·마진율(같은 규칙, 분모=총원가) — 위 입력값으로 자동 계산됩니다.'],
      ['── ⚙️ 설정 항목 안내 ──', 'B열 숫자만 바꾸면 재배포 없이 즉시 반영됩니다 (유류할증만 예외 — 확장에서 [🔄 유류할증 갱신]을 한 번 눌러야 반영).'],
      ['B2  환율(1¥=?₩)', '매출 환산용 환율. 판매가·수수료를 ¥→₩로 바꿀 때 씁니다.'],
      ['B3  큐텐 수수료(%)', '상품가에 붙는 수수료율. 상품별로 다르면 Items AC열에 개별 입력.'],
      ['B4  메가포 포인트율(%)', '메가포 이벤트 포인트 적립률 (참고용, 셀러부담 계산은 하드코딩 9.5% 고정).'],
      ['B5  메가와리 할인율(%)', '메가와리 이벤트 고객 할인율.'],
      ['B6  메가와리 행사수수료(%)', '메가와리 이벤트 진행 시 추가 수수료율.'],
      ['B7  메가와리 셀러부담(%)', '메가와리 할인분 중 셀러가 부담하는 비율.'],
      ['B8  국내 포장비(₩)', '상품 포장에 드는 고정비. 총원가에 합산.'],
      ['B9  부가세 환급율(%)', '소싱가 × 이 값 = 부가세 환급액. 기본 100/11 ≈ 9.09%(소싱가가 부가세 포함가라서 10%가 아님).'],
      ['B10 기본 마진율(%)', 'Items K열(목표마진율)을 비워둔 상품에 적용되는 기본값.'],
      ['B11 배송비 수수료(%)', '고객배송비(O열)에 붙는 수수료율. 상품 수수료(B3)와 다른 값 — 실측상 10% 고정.'],
      ['B12 국내배송비(₩)', '★v1.9.2 신설. 국내 택배비 고정값. 총원가에 합산. 예전엔 확장 설정 화면에서만 바꿀 수 있어 시트와 어긋났는데, 이제 여기가 정본입니다.'],
      ['B13 포장대행비(₩)', '★v1.9.2 신설. 포장을 대행업체에 맡길 때 드는 고정비. 총원가에 합산.'],
      ['B14 수출신고비(₩)', '★v1.9.2 신설. 건별로 부과되는 수출신고 비용. 대부분 0이면 정상입니다. 총원가에 합산 — 예전엔 이 항목이 시트 계산식에서 통째로 빠져 있던 버그가 있었습니다(v1.9.2에서 수정).'],
      ['── 기존 마진계산기 데이터 옮기기 ──', ''],
      ['1단계', '마진계산기에서 상품코드·상품명·소싱가·무게·마진율 등을 복사합니다.'],
      ['2단계', '📦 상품관리 탭의 알맞은 컬럼(위 표 참고) 2행부터 [값만 붙여넣기]로 붙입니다.  (붙여넣기 단축키: Ctrl+Shift+V → "값만")'],
      ['3단계', '큐렌즈 확장에서 [🔧 시트 자동 세팅]을 한 번 누르면 수식이 채워져 자동 계산됩니다.'],
      ['⚠️ 주의', '수식 컬럼(L·M·P~V)에는 값을 붙여넣지 마세요. 수식이 덮어써져 계산이 멈춥니다. 실수했으면 [🔧 시트 자동 세팅]을 다시 누르면 복구됩니다.'],
      ['💡 팁', 'ItemCode가 같으면 확장이 같은 행을 알아서 갱신합니다. 직접 추가한 행도 확장의 [📥 시트 불러오기]로 화면에 나타납니다.'],
    ];
    sheet.getRange(1,1,rows.length,2).setValues(rows);

    // 서식
    sheet.getRange('A1:B1').merge().setBackground('#1a73e8').setFontColor('#fff')
      .setFontWeight('bold').setFontSize(15).setHorizontalAlignment('center');
    sheet.setRowHeight(1, 40);
    sheet.getRange(1,1,rows.length,1).setFontWeight('bold');
    sheet.getRange(1,1,rows.length,2).setVerticalAlignment('middle').setWrap(true);
    for (var i=0;i<rows.length;i++){
      if (String(rows[i][0]).indexOf('──')===0) {
        sheet.getRange(i+1,1,1,2).setBackground('#e8eefc').setFontColor('#1a3a7a').setFontWeight('bold');
      }
    }
    // G(필수) 줄 강조
    sheet.setFrozenRows(1);
    return {ok:true};
  } catch(e){ Logger.log('[_createGuideSheet] '+e.message); return {ok:false,error:e.message}; }
}

// ─────────────────────────────────────────────────────────────────
// 🚚 배송비요율 — 배대지 요율표 (사용자 입력 + G열 자동 매칭)
// ─────────────────────────────────────────────────────────────────
// 컬럼:
//   A: 배송사 (예: KSE, MIR REG, EMS)
//   B: 최소 무게(kg)
//   C: 최대 무게(kg)
//   D: 배송비(₩)
//   E: 메모 (선택)
//
// 사용 예:
//   KSE | 0.0 | 0.5 | 4500 | 소형
//   KSE | 0.5 | 1.0 | 6500 | 중형
//   KSE | 1.0 | 2.0 | 9500 | 대형
//
// 📦 상품관리의 G열은 F(무게) + H(배송사) 조합으로 자동 매칭
// ─────────────────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════
// 🚚 배송비요율 v2 — 배대지 요율표 (KSE/MIR REG/KSE LIGHT 등)
// ═══════════════════════════════════════════════════════════════════
//
// 구조:
//  [1행] ── 유류할증료 Config ────────────────────────────────────
//    A1: "🛢 유류할증료(항공, ¥/kg)" | B1: 216 (매달 1일 업데이트)
//    E1: "💱 원가환율(₩/¥)"           | F1: 9.7  (= QM.DEFAULTS.costRate)
//    G1: "📅 마지막 업데이트"         | H1: 날짜
//  [2행] ── 컬럼 헤더 ────────────────────────────────────────────
//    A: 배송사 | B: KG상한 | C: 기본요금(¥) | D: 유류할증(¥) | E: 합계(¥) | F: 환율 | G: 최종(₩) | H: 메모
//  [3행~] ── 실제 요율 데이터 ────────────────────────────────────
//    D열(유류할증): =IF(선편, 0, ROUND(B열(KG상한) × $B$1, 0))   ← 선편은 0 (D1 없음)
//    E열(합계¥): =C+D
//    G열(최종₩): =E × F
//
// 사용:
//  매달 1일 → B1(항공 유류할증 ₩/kg)만 변경 → 전체 자동 재계산
//           → 이어서 확장에서 [🔄 유류할증 갱신] (확장 캐시 refresh)
// ═══════════════════════════════════════════════════════════════════
function _createShipRatesSheet(ss) {
  let sheet = ss.getSheetByName('🚚 배송비요율');
  const isNew = !sheet;
  if (isNew) sheet = ss.insertSheet('🚚 배송비요율');
  else sheet.clear();

  // ── 1행: 월별 업데이트 Config (원화로 입력) ──────────────────
  // ★ 유류할증료는 배대지 회사에서 원화(₩/kg)로 공지받음 → 그대로 입력
  sheet.getRange('A1').setValue('🛢 유류할증료 항공(₩/kg)');
  sheet.getRange('B1').setValue(2060).setFontWeight('bold').setFontSize(13)
    .setBackground('#fff3cd').setFontColor('#856404').setNumberFormat('"₩"#,##0');
  // ★ C1/D1(선편 유류할증 단가)은 만들지 않는다.
  //   선편은 항공유를 쓰지 않아 유류할증 대상이 아니고(청구서 35건에 항목 자체가 없음),
  //   코드도 D열 수식도 0을 강제한다. 읽는 데가 없는 값을 B1 옆에 똑같이 생긴 모양으로
  //   두면 살아 있는 설정으로 오해된다 — 값을 고치고 왜 안 바뀌냐고 헤매는 자리다.
  // ★ F1 = **원가** 환율 (배대지 요율 ¥→₩). QM.DEFAULTS.costRate 와 동일해야 함.
  //   매출 환율(Config!B2)과 **다른 값**이다 — 올리면 원가가 커져 보수적이 된다.
  sheet.getRange('E1').setValue('💱 원가환율(₩/¥)');
  sheet.getRange('F1').setValue(9.7).setFontWeight('bold').setFontSize(13)
    .setBackground('#cfe2ff').setFontColor('#084298').setNumberFormat('0.00');
  sheet.getRange('G1').setValue('📅 마지막업데이트');
  sheet.getRange('H1').setValue(new Date().toLocaleDateString('ko-KR'))
    .setFontColor('#6c757d');

  // Config 행 서식
  sheet.getRange('A1:H1').setFontSize(11).setVerticalAlignment('middle');
  sheet.getRange('A1').setBackground('#343a40').setFontColor('#fff');
  sheet.getRange('E1').setBackground('#343a40').setFontColor('#fff');
  sheet.getRange('G1').setBackground('#343a40').setFontColor('#fff');
  sheet.setRowHeight(1, 44);

  // 안내 박스
  sheet.getRange('A2:H2').merge().setValue(
    '⚠️ 매달 1일 — B1(항공 유류할증 ₩/kg)을 배대지 회사 공지값으로 갱신하세요. 원화 그대로 입력. ' +
    'B1·F1만 고치면 G열(최종₩)이 전체 자동 재계산됩니다. ' +
    '※ 선편(KSE 선편/KSE LIGHT 선편)은 유류할증 0입니다 — 항공유를 쓰지 않고 실제 청구서에도 항목이 없습니다. 선편 단가 칸은 없앴습니다. ' +
    '※ F1 = 원가환율(정본 9.7). Config!B2(매출환율)와 같은 값으로 유지하세요.'
  ).setBackground('#d1ecf1').setFontColor('#0c5460').setFontSize(10)
   .setFontStyle('italic').setHorizontalAlignment('left').setWrap(true);
  sheet.setRowHeight(2, 28);

  // ── 3행: 컬럼 헤더 ─────────────────────────────────────────────
  const HEADERS = ['배송사','KG상한','기본요금(¥)','유류할증(₩)','기본요금환산(₩)','환율','최종금액(₩)','메모'];
  sheet.getRange(3, 1, 1, HEADERS.length).setValues([HEADERS])
    .setFontWeight('bold').setFontColor('#fff').setBackground('#212529')
    .setHorizontalAlignment('center').setVerticalAlignment('middle');
  sheet.setRowHeight(3, 34);
  sheet.setFrozenRows(3);

  // 컬럼 너비
  [110, 80, 90, 90, 90, 70, 110, 160].forEach((w, i) => sheet.setColumnWidth(i + 1, w));

  // ── 4행~: 실제 요율 데이터 ─────────────────────────────────────
  // 요금(C)은 ¥, 유류할증(D)은 ₩ — 단위가 달라 그냥 더하면 안 된다.
  // 실제 수식은 아래 루프 참조 (여기 요약을 코드와 어긋나게 두지 말 것):
  //   D 유류할증₩   = IF(선편, 0, ROUND(KG상한 × $B$1, 0))   ← 선편은 0 (항공유 안 씀)
  //   E 기본요금₩   = ROUND(기본요금¥ × $F$1, 0)      ← 여기서 ¥→₩ 환산
  //   G 최종₩       = E + D                           ← 둘 다 ₩이 된 뒤 합산
  // ★ 선편 단가 셀($D$1)은 없앴다 — 읽는 코드가 없는데 B1과 똑같이 생겨서
  //   살아 있는 설정으로 오해되던 자리다.

  const rawData = [
    // [배송사, KG상한, 기본요금JPY, 메모]
    ['KSE', 0.10, 490, ''],
    ['KSE', 0.25, 560, ''],
    ['KSE', 0.50, 620, ''],
    ['KSE', 0.75, 700, ''],
    ['KSE', 1.00, 750, ''],
    ['KSE', 1.25, 780, ''],
    ['KSE', 1.50, 830, ''],
    ['KSE', 1.75, 880, ''],
    ['KSE', 2.00, 940, ''],
    ['KSE', 2.50, 1090, ''],
    ['KSE', 3.00, 1197, ''],
    ['KSE', 3.50, 1302, ''],
    ['KSE', 4.00, 1402, ''],
    ['KSE', 4.50, 1498, ''],
    ['KSE', 5.00, 1597, ''],
    ['KSE', 5.50, 1806, ''],
    ['KSE', 6.00, 1906, ''],
    ['KSE', 6.50, 2003, ''],
    ['KSE', 7.00, 2099, ''],
    ['KSE', 7.50, 2195, ''],
    ['KSE', 8.00, 2291, ''],
    ['KSE', 8.50, 2397, ''],
    ['KSE', 9.00, 2494, ''],
    ['KSE', 9.50, 2590, ''],
    ['KSE', 10.00, 2684, ''],
    ['KSE', 10.50, 2965, ''],
    ['KSE', 11.00, 3061, ''],
    ['KSE', 11.50, 3164, ''],
    ['KSE', 12.00, 3264, ''],
    ['KSE', 12.50, 3360, ''],
    ['KSE', 13.00, 3456, ''],
    ['KSE', 13.50, 3552, ''],
    ['KSE', 14.00, 3652, ''],
    ['KSE', 14.50, 3748, ''],
    ['KSE', 15.00, 3845, ''],
    ['KSE', 15.50, 3941, ''],
    ['KSE', 16.00, 4037, ''],
    ['KSE', 16.50, 4143, ''],
    ['KSE', 17.00, 4239, ''],
    ['KSE', 17.50, 4335, ''],
    ['KSE', 18.00, 4432, ''],
    ['KSE', 18.50, 4532, ''],
    ['KSE', 19.00, 4628, ''],
    ['KSE', 19.50, 4724, ''],
    ['KSE', 20.00, 4820, ''],
    ['KSE', 20.50, 4195, '주의: 원본 데이터 확인 필요'],
    ['KSE', 21.00, 5290, ''],
    ['KSE', 21.50, 5393, ''],
    ['KSE', 22.00, 5489, ''],
    ['KSE', 22.50, 5585, ''],
    ['KSE', 23.00, 5685, ''],
    ['KSE', 23.50, 5781, ''],
    ['KSE', 24.00, 5878, ''],
    ['KSE', 24.50, 5974, ''],
    ['KSE', 25.00, 6074, ''],
    ['KSE', 25.50, 6170, ''],
    ['KSE', 26.00, 6266, ''],
    ['KSE', 26.50, 6368, ''],
    ['KSE', 27.00, 6468, ''],
    ['KSE', 27.50, 6565, ''],
    ['KSE', 28.00, 6661, ''],
    ['KSE', 28.50, 6916, ''],
    ['KSE', 29.00, 6857, ''],
    ['KSE', 29.50, 6553, '주의: 원본 데이터 확인 필요'],
    ['KSE', 30.00, 7049, ''],
    // KSE 선편
    ['KSE 선편', 0.10, 450, ''],
    ['KSE 선편', 0.25, 525, ''],
    ['KSE 선편', 0.50, 590, ''],
    ['KSE 선편', 0.75, 680, ''],
    ['KSE 선편', 1.00, 720, ''],
    ['KSE 선편', 1.25, 760, ''],
    ['KSE 선편', 1.50, 810, ''],
    ['KSE 선편', 1.75, 860, ''],
    ['KSE 선편', 2.00, 910, ''],
    ['KSE 선편', 2.50, 950, ''],
    ['KSE 선편', 3.00, 1020, ''],
    ['KSE 선편', 3.50, 1110, ''],
    ['KSE 선편', 4.00, 1170, ''],
    ['KSE 선편', 4.50, 1230, ''],
    ['KSE 선편', 5.00, 1340, ''],
    ['KSE 선편', 5.50, 1460, ''],
    ['KSE 선편', 6.00, 1530, ''],
    ['KSE 선편', 6.50, 1610, ''],
    ['KSE 선편', 7.00, 1680, ''],
    ['KSE 선편', 7.50, 1760, ''],
    ['KSE 선편', 8.00, 1830, ''],
    ['KSE 선편', 8.50, 1900, ''],
    ['KSE 선편', 9.00, 1980, ''],
    ['KSE 선편', 9.50, 2040, ''],
    ['KSE 선편', 10.00, 2120, ''],
    ['KSE 선편', 10.50, 2190, ''],
    ['KSE 선편', 11.00, 2270, ''],
    ['KSE 선편', 11.50, 2340, ''],
    ['KSE 선편', 12.00, 2420, ''],
    ['KSE 선편', 12.50, 2490, ''],
    ['KSE 선편', 13.00, 2560, ''],
    ['KSE 선편', 13.50, 2640, ''],
    ['KSE 선편', 14.00, 2720, ''],
    ['KSE 선편', 14.50, 2780, ''],
    ['KSE 선편', 15.00, 2860, ''],
    ['KSE 선편', 15.50, 2940, ''],
    ['KSE 선편', 16.00, 3020, ''],
    ['KSE 선편', 16.50, 3110, ''],
    ['KSE 선편', 17.00, 3180, ''],
    ['KSE 선편', 17.50, 3260, ''],
    ['KSE 선편', 18.00, 3350, ''],
    ['KSE 선편', 18.50, 3430, ''],
    ['KSE 선편', 19.00, 3510, ''],
    ['KSE 선편', 19.50, 3600, ''],
    ['KSE 선편', 20.00, 3680, ''],
    ['KSE 선편', 20.50, 3760, ''],
    ['KSE 선편', 21.00, 3830, ''],
    ['KSE 선편', 21.50, 3930, ''],
    ['KSE 선편', 22.00, 3980, ''],
    ['KSE 선편', 22.50, 4050, ''],
    ['KSE 선편', 23.00, 4120, ''],
    ['KSE 선편', 23.50, 4270, ''],
    ['KSE 선편', 24.00, 4300, ''],
    ['KSE 선편', 24.50, 4330, ''],
    ['KSE 선편', 25.00, 4400, ''],
    ['KSE 선편', 25.50, 4460, ''],
    ['KSE 선편', 26.00, 4550, ''],
    ['KSE 선편', 26.50, 4630, ''],
    ['KSE 선편', 27.00, 4700, ''],
    ['KSE 선편', 27.50, 4770, ''],
    ['KSE 선편', 28.00, 4840, ''],
    ['KSE 선편', 28.50, 4910, ''],
    ['KSE 선편', 29.00, 4960, ''],
    ['KSE 선편', 29.50, 4980, ''],
    ['KSE 선편', 30.00, 5090, ''],
    // KSE LIGHT 항공
    ['KSE LIGHT 항공', 0.10, 350, ''],
    ['KSE LIGHT 항공', 0.25, 400, ''],
    ['KSE LIGHT 항공', 0.50, 460, ''],
    ['KSE LIGHT 항공', 0.75, 490, ''],
    ['KSE LIGHT 항공', 1.00, 530, ''],
    // KSE LIGHT 선편
    ['KSE LIGHT 선편', 0.10, 350, ''],
    ['KSE LIGHT 선편', 0.25, 400, ''],
    ['KSE LIGHT 선편', 0.50, 460, ''],
    ['KSE LIGHT 선편', 0.75, 490, ''],
    ['KSE LIGHT 선편', 1.00, 530, ''],
    // MIR REG
    ['MIR REG', 0.10, 465, ''],
    ['MIR REG', 0.30, 530, ''],
    ['MIR REG', 0.50, 600, ''],
    ['MIR REG', 0.70, 650, ''],
    ['MIR REG', 1.00, 702, ''],
    ['MIR REG', 1.50, 810, ''],
    ['MIR REG', 2.00, 905, ''],
    ['MIR REG', 2.50, 1055, ''],
    ['MIR REG', 3.00, 1165, ''],
    ['MIR REG', 3.50, 1285, ''],
    ['MIR REG', 4.00, 1390, ''],
    ['MIR REG', 4.50, 1490, ''],
    ['MIR REG', 5.00, 1588, ''],
    ['MIR REG', 5.50, 1819, ''],
    ['MIR REG', 6.00, 1920, ''],
    ['MIR REG', 6.50, 2021, ''],
    ['MIR REG', 7.00, 2122, ''],
    ['MIR REG', 7.50, 2223, ''],
    ['MIR REG', 8.00, 2324, ''],
    ['MIR REG', 8.50, 2425, ''],
    ['MIR REG', 9.00, 2526, ''],
    ['MIR REG', 9.50, 2627, ''],
    ['MIR REG', 10.00, 2728, ''],
  ];

  const dataStart = 4;
  const rowCount  = rawData.length;

  // A~C, H열: 직접 값
  const staticData = rawData.map(r => [r[0], r[1], r[2], '', '', '', '', r[3]]);
  sheet.getRange(dataStart, 1, rowCount, 8).setValues(staticData);

  // D열: 유류할증(₩) = KG상한 × 유류할증료_per_kg(₩) (선편 여부 분기)
  // E열: 기본요금(₩) = 기본요금¥ × 환율
  // G열: 최종(₩) = 기본요금₩ + 유류할증₩
  // ★ D·E·G열은 **표시용**이다. 실제 배대지비용은 _loadShipRateTable이 코드로 산출한다.
  //   그래도 수식은 코드와 **같은 결과**를 내야 한다 — 안 그러면 시트를 보는 사람과
  //   계산 결과가 어긋나서 "왜 다르지?"로 헤매게 된다.
  //   선편은 유류할증 0 (항공유를 쓰지 않음. 실제 청구서에도 항목 없음).
  //   선편 단가 셀($D$1)은 없앴다 — 어떤 코드도 수식도 읽지 않는데 B1과 똑같이 생겨서
  //   살아 있는 설정으로 오해되던 자리다. 선편 0은 아래 수식이 직접 강제한다.
  for (let i = 0; i < rowCount; i++) {
    const r = dataStart + i;
    sheet.getRange(r, 4).setFormula(`=IF(REGEXMATCH(A${r},"선편"),0,ROUND(B${r}*$B$1,0))`);  // D: 유류할증₩ (선편 0)
    sheet.getRange(r, 5).setFormula(`=ROUND(C${r}*$F$1,0)`);                                  // E: 기본요금₩ (요금¥ × 원가환율)
    sheet.getRange(r, 6).setFormula(`=$F$1`);                                                 // F: 원가환율
    sheet.getRange(r, 7).setFormula(`=E${r}+D${r}`);                                          // G: 최종₩ (= 코드 산출값과 동일)
  }

  // 배송사별 색상 구분
  const carrierColors = {
    'KSE':            '#fff9e6',
    'KSE 선편':       '#e6f4ff',
    'KSE LIGHT 항공': '#e6ffe6',
    'KSE LIGHT 선편': '#f0ffe0',
    'MIR REG':        '#ffe6f0',
  };
  rawData.forEach((r, i) => {
    const row = dataStart + i;
    const color = carrierColors[r[0]] || '#ffffff';
    sheet.getRange(row, 1, 1, 8).setBackground(color);
  });

  // 숫자 포맷
  const dEnd = dataStart + rowCount - 1;
  sheet.getRange(`B${dataStart}:B${dEnd}`).setNumberFormat('0.00"kg"');
  sheet.getRange(`C${dataStart}:C${dEnd}`).setNumberFormat('"¥"#,##0');  // 기본요금만 ¥
  sheet.getRange(`D${dataStart}:E${dEnd}`).setNumberFormat('"₩"#,##0');  // 유류할증·환산
  sheet.getRange(`F${dataStart}:F${dEnd}`).setNumberFormat('0.00');
  sheet.getRange(`G${dataStart}:G${dEnd}`).setNumberFormat('"₩"#,##0');

  // H열 메모 주의색
  rawData.forEach((r, i) => {
    if (r[3] && r[3].includes('주의')) {
      sheet.getRange(dataStart + i, 1, 1, 8).setBackground('#ffe0e0');
    }
  });

  sheet.setFrozenRows(3);
  // ★ setFrozenColumns 제거: A2:H2가 병합 → 컬럼 고정 시 에러 발생
  // 대신 헤더 행(1~3)만 고정하면 충분함

  return sheet;
}

// ─────────────────────────────────────────────────────────────────
// ── onEdit 자동 트리거 ────────────────────────────────────────────
//   📦 상품관리에서 H열(무게) 또는 J열(배송사)을 수정하면
//   ShipRates 요율표의 최종금액(G열, 유류할증 포함)을 I열(배대지비용)에 자동 입력.
//   → I가 채워지면 P~V(평상시가·마진율 등) 수식이 자동 재계산됨.
//   ※ 이름이 onEdit인 simple trigger라 코드 저장만으로 동작(웹앱 재배포 불필요).
//   ※ I열을 직접 수정한 경우(col 9)는 건드리지 않아 수동 입력값이 보존됨.
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const sheet = e.range.getSheet();
    if (sheet.getName() !== '📦 상품관리') return;
    const ss = e.source;

    const COL_WEIGHT = 8;    // H 무게(kg)
    const COL_SHIPFEE = 9;   // I 배대지비용(₩)
    const COL_CARRIER = 10;  // J 배송사

    // 편집 영역이 H 또는 J 열을 포함하는지 (붙여넣기 등 다중 셀 대응)
    const c1 = e.range.getColumn();
    const c2 = c1 + e.range.getNumColumns() - 1;
    const touchesWeight  = (c1 <= COL_WEIGHT  && COL_WEIGHT  <= c2);
    const touchesCarrier = (c1 <= COL_CARRIER && COL_CARRIER <= c2);
    if (!touchesWeight && !touchesCarrier) return;

    const r1 = Math.max(e.range.getRow(), 2);  // 1행(헤더) 제외
    const r2 = e.range.getRow() + e.range.getNumRows() - 1;
    if (r2 < 2) return;

    // 요율표는 루프 밖에서 한 번만 읽는다. 안에서 읽으면 여러 행 붙여넣기 시
    // 행마다 요율표를 통째로 다시 읽어(N+1) onEdit가 느려지거나 죽는다.
    const table = _loadShipRateTable(ss);
    if (!table.ok) return;

    // 셀도 한 칸씩 읽지 말고 H~J를 한 번에 읽는다.
    const n    = r2 - r1 + 1;
    const vals = sheet.getRange(r1, COL_WEIGHT, n, COL_CARRIER - COL_WEIGHT + 1).getValues();

    for (let i = 0; i < n; i++) {
      const weight  = +vals[i][0] || 0;                                        // H
      const carrier = String(vals[i][COL_CARRIER - COL_WEIGHT] || '').trim();  // J
      if (weight <= 0 || !carrier) continue;  // 입력 부족 → 기존 I값 보존
      const res = _matchShipRate(table, carrier, weight);
      if (res && res.ok && res.finalKrw > 0) {
        sheet.getRange(r1 + i, COL_SHIPFEE).setValue(res.finalKrw);
      }
    }
  } catch (err) {
    // onEdit는 UI가 없어 조용히 실패 처리 (사용자 편집 흐름 방해 금지)
  }
}

// LENS_LOAD_SHIPRATES — ShipRates 시트에서 배송비 조회
// carrier: 배송사명 (KSE, MIR REG, KSE 선편, ...)
// weightKg: 무게 (kg)
// 반환: 해당 무게 구간의 최종₩ 금액
// ─────────────────────────────────────────────────────────────────
// ★ 배송사명 정규화 — common/ship_rates.js의 QS.normCarrier와 동일 로직의 사본.
//   (GAS는 스크립트 import가 안 돼 사본을 둔다. 한쪽만 고치지 말 것.)
//   QSM API가 주는 표기(transcName)가 'KSE(船便)'라서 시트 J열에도 그대로 들어간다.
//   예전엔 소문자화+공백제거만 해서 'kse(船便)' ≠ 'kse선편' → 요율 매칭이 통째로
//   실패했고, 그 행들이 전부 skip돼 배대지비용이 갱신되지 않았다.
//   알려진 토큰을 걷어낸 뒤 남는 게 있으면(예: 'MIR ECO') 미지 배송사로 돌린다.
//   뭉개서 매칭하면 조용히 틀린 요율이 적용된다.
function _normCarrier(raw) {
  var t = String(raw == null ? '' : raw).toUpperCase();
  t = t.replace(/[Ａ-Ｚ０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
  });

  var sea   = /선편|船便|SEA|배편|선박/.test(t);
  var light = /LIGHT|라이트|ライト/.test(t);

  function leftover(s, brandRe) {
    return s.replace(brandRe, '')
            .replace(/LIGHT|라이트|ライト/g, '')
            .replace(/선편|船便|SEA|배편|선박/g, '')
            .replace(/항공|航空|AIR/g, '')
            .replace(/REGISTERED|REG|등기/g, '')
            .replace(/[^A-Z가-힣]/g, '');
  }

  if (/MIR|미르/.test(t)) {
    if (sea || light) return '';                    // 공식표의 MIR 상품은 REG 하나뿐
    return leftover(t, /MIR|미르/g) === '' ? 'MIR REG' : '';
  }
  if (/KSE|케이에스이/.test(t)) {
    if (leftover(t, /KSE|케이에스이/g) !== '') return '';
    if (light) return sea ? 'KSE LIGHT 선편' : 'KSE LIGHT 항공';
    return sea ? 'KSE 선편' : 'KSE';                // 무표기 = 항공
  }
  return '';
}

// ★ ShipRates 시트를 **한 번만** 읽어 메모리 조회 테이블로 만든다.
//   예전엔 lensGetShipRate가 행마다 시트를 통째로 다시 읽었다. 440행 재계산이면
//   getSheetByName+getLastRow+getValues가 440번 반복돼 Sheets API 호출이 1,300회를
//   넘었고, 그게 30초 타임아웃의 원인이었다. **행이 많아서가 아니라 N+1 때문.**
//   이제 재계산 전체가 시트 읽기 2회(Items 1 + ShipRates 1) + 쓰기 1회로 끝난다.
//
// ★★ 배대지비용은 **코드가 산출한다.** 시트의 D·E·G열(수식 결과)을 읽지 않는다.
//
//   finalKrw = ROUND(요금¥ × 원가환율) + 유류할증
//   유류할증 = 선편이면 **0**, 항공이면 ROUND(KG상한 × 항공단가₩/kg)
//
//   왜 G열을 안 읽는가:
//     - (구버전) G열 수식이 선편에도 유류할증을 붙였다. 선편은 항공유를 쓰지 않아
//       유류할증 대상이 아니고 실제 청구서 35건에도 항목 자체가 없었다.
//       지금은 D열 수식과 코드가 둘 다 선편 0을 강제하고, 선편 단가 셀(D1)은 없앴다.
//     - 시트 수식에 의존하면 JS(common/ship_rates.js)와 계산식이 갈라진다. 큐토·큐렌즈·
//       GAS가 같은 식을 써야 0.00%p로 맞는다.
//   시트에서 읽는 것: A(배송사) · B(KG상한) · C(요금¥) · B1(항공 유류할증₩/kg) · F1(원가환율).
//   D·E·G열은 이제 **사람이 보는 표시용**이다 (수식은 코드와 같은 결과를 내도록 맞춰 둠).
//
function _loadShipRateTable(ss) {
  const sheet = ss.getSheetByName('🚚 배송비요율');
  if (!sheet) return { ok: false, error: 'ShipRates 시트 없음' };

  const lastRow = sheet.getLastRow();
  if (lastRow < 4) return { ok: false, error: '요율 데이터 없음' };

  // 1행 설정: B1 = 항공 유류할증(₩/kg, 매월 1일 갱신) / F1 = 원가환율
  const cfg      = sheet.getRange(1, 1, 1, 6).getValues()[0];
  const fscAirKrwPerKg = +cfg[1] || 0;    // B1
  const costRate       = +cfg[5] || 0;    // F1
  if (!(costRate > 0)) {
    return { ok: false, error: 'ShipRates!F1(원가환율)이 비어 있음 — 9.7을 입력하세요' };
  }

  const rows = sheet.getRange(4, 1, lastRow - 3, 7).getValues();
  const byCarrier = {};   // 정본배송사명 → 구간 배열 (무게 오름차순)

  for (const row of rows) {
    const canon    = _normCarrier(row[0]);
    if (!canon) continue;                       // 요율표에 없는 배송사 표기는 무시
    const kgLimit  = +row[1] || 0;
    const baseJpy  = +row[2] || 0;              // C: 요금(¥) — 유일한 요율 원본
    if (!(kgLimit > 0) || !(baseJpy > 0)) continue;

    // ★ 선편은 유류할증 0. 항공만 가산.
    const isSea    = /선편/.test(canon);
    const fscKrw   = isSea ? 0 : Math.round(kgLimit * fscAirKrwPerKg);
    const finalKrw = Math.round(baseJpy * costRate) + fscKrw;

    (byCarrier[canon] = byCarrier[canon] || []).push({
      kgLimit,
      baseJpy,                    // 요금(¥)
      surchargeKrw: fscKrw,       // 유류할증(₩) — 선편은 0
      rate: costRate,             // 원가환율 (F1)
      isSea,
      finalKrw,                   // 코드 산출값 (시트 G열이 아님)
    });
  }
  Object.keys(byCarrier).forEach(k => byCarrier[k].sort((a, b) => a.kgLimit - b.kgLimit));

  // ★ 이 테이블이 **어떤 정본값으로** 만들어졌는지 함께 돌려준다.
  //   호출처(재계산)가 결과와 함께 보고해야, 시트 F1과 실제 계산이 갈라진 걸 눈으로 잡는다.
  return { ok: true, byCarrier, costRate, fscAirKrwPerKg };
}

// 메모리 테이블에서 조회 — 시트 접근 없음. 구간 올림(무게 이상인 첫 구간).
function _matchShipRate(table, carrier, weightKg) {
  const want = _normCarrier(carrier);
  if (!want) {
    return { ok: false, reason: 'UNKNOWN_CARRIER',
             error: `배송사 "${carrier}" 는 요율표에 없음 (KSE / KSE 선편 / KSE LIGHT 항공 / KSE LIGHT 선편 / MIR REG)` };
  }
  const list = table.byCarrier[want];
  if (!list || !list.length) {
    return { ok: false, reason: 'UNKNOWN_CARRIER', carrier: want,
             error: `${want} 요율이 시트에 없음` };
  }
  const w = +weightKg || 0;
  if (!(w > 0)) {
    return { ok: false, reason: 'NO_WEIGHT', carrier: want, error: '무게 없음' };
  }
  for (const r of list) {
    if (r.kgLimit >= w) {
      return {
        ok: true, carrier: want, kgLimit: r.kgLimit,
        baseJpy: r.baseJpy,            // 요금(¥)
        surchargeKrw: r.surchargeKrw,  // 유류할증(₩) — 선편은 0
        rate: r.rate,                  // 원가환율
        isSea: r.isSea,
        finalKrw: r.finalKrw,          // = ROUND(요금¥ × 원가환율) + 유류할증
      };
    }
  }
  return { ok: false, reason: 'OVER_MAX', carrier: want,
           maxKg: list[list.length - 1].kgLimit,
           error: `${want} 요율표 상한(${list[list.length - 1].kgLimit}kg) 초과 — ${w}kg` };
}

// ── LENS_MIGRATE_WEIGHT: 옛 기본무게가 박힌 행만 새 기본값으로 갱신 ──────
//   왜 필요한가: QM.DEFAULTS.weightKg는 "무게가 **없을 때**"의 기본값이라,
//   시트에 이미 0.5가 기록된 행은 기본값을 바꿔도 영원히 안 바뀐다.
//   기존 행을 옮기려면 이렇게 명시적으로 갱신해야 한다.
//
//   ★ fromKg와 **정확히 일치하는** 행만 건드린다. 0.8 · 1.5 · 2.5 같이 사람이
//     손으로 넣은 값은 절대 덮지 않는다. (시트엔 "입력값인지 기본값인지"를
//     구분할 정보가 없어서, 특정 값만 고르는 게 유일한 안전장치다.)
//   ★ dryRun:true 면 세기만 하고 쓰지 않는다. 먼저 미리보기부터 할 것.
//   ★ 무게(H)만 바꾼다. 배대지(I)는 이후 LENS_RECALC_SHIPFEE로 갱신해야 반영된다.
function lensMigrateWeight(ss, fromKg, toKg, dryRun) {
  const sheet = ss.getSheetByName('📦 상품관리');
  if (!sheet) return { ok: false, error: '📦 상품관리 시트 없음' };

  const from = parseFloat(fromKg), to = parseFloat(toKg);
  if (!(from > 0) || !(to > 0)) return { ok: false, error: 'fromKg / toKg 가 유효하지 않음' };

  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, matched: 0, updated: 0, dryRun: !!dryRun, others: {} };

  const vals = sheet.getRange(2, 8, lastRow - 1, 1).getValues();   // H 무게
  const out = [];
  const others = {};        // 건드리지 않은 무게값 분포 (보존 확인용)
  let matched = 0;

  const EPS = 1e-9;
  for (let i = 0; i < vals.length; i++) {
    const w = +vals[i][0] || 0;
    if (Math.abs(w - from) < EPS) {
      matched++;
      out.push([dryRun ? w : to]);
    } else {
      if (w > 0) others[w] = (others[w] || 0) + 1;
      out.push([vals[i][0]]);   // 원본 그대로 (빈칸 포함)
    }
  }

  if (!dryRun && matched > 0) sheet.getRange(2, 8, out.length, 1).setValues(out);

  return {
    ok: true, dryRun: !!dryRun,
    fromKg: from, toKg: to,
    matched,                       // 대상 행수
    updated: dryRun ? 0 : matched, // 실제 갱신 행수
    others,                        // 보존된 다른 무게값들
    note: dryRun ? '미리보기 — 시트를 바꾸지 않았습니다'
                 : '무게(H)만 갱신됨. 배대지(I) 반영은 배대지 재계산을 실행하세요.',
  };
}

// ── Config 시트 B12~B14 보정 (일회성 관리자 스크립트) ──────────────────────
//   ★ v1.9.5: 사장님이 "⚙️ 설정" 시트를 직접 확인해 B12(국내배송비)·B13(포장대행비)·
//     B14(수출신고비) 행이 아예 없다는 걸 발견했다. 이 셀이 없으면 lensGetShipConfig가
//     0을 돌려주고, 확장은 "시트 미확인" 폴백으로 코드 안 기본값(₩1,000/₩1,000/₩0)을
//     대신 써왔다 — 즉 지금까지 이 세 항목은 사장님이 정한 실제 값이 아니었다.
//   ★ lensInitSheets는 "⚙️ 설정" 시트를 clear 후 통째로 재작성해 B2~B11에 이미 들어있는
//     값(직접 확인 결과 코드 기본값과 우연히 동일)도 다시 쓰는 구조라 위험이 크다 — 이 함수는
//     그 대신 A12:B14 세 줄만 추가하고 나머지는 손대지 않는다.
//   ★ 값 출처: 사장님이 알려준 실측 — 국내배송비 500원, 포장대행비 2,000원, 수출신고비 165원.
//   실행 방법: Apps Script 편집기 상단 함수 드롭다운에서 lensPatchConfigCostRows 선택 → ▶ 실행.
//     (웹앱 재배포 불필요 — 편집기에서 1회 직접 실행하는 관리자 스크립트)
function lensPatchConfigCostRows(ss) {
  ss = ss || SpreadsheetApp.openById(SHEET_ID);
  const cfg = ss.getSheetByName('⚙️ 설정');
  if (!cfg) return { ok: false, error: '⚙️ 설정 시트를 찾을 수 없습니다' };

  // B11(배송비 수수료율)은 값(10)은 있는데 A11 라벨이 비어 있었다 — 계산엔 영향 없는 표기만 보정.
  if (!String(cfg.getRange('A11').getValue() || '').trim()) {
    cfg.getRange('A11').setValue('배송비 수수료 (%)');
  }

  cfg.getRange('A12:B14').setValues([
    ['국내배송비 (₩, 고정)', 500],
    ['포장대행비 (₩, 고정)', 2000],
    ['수출신고비 (₩, 고정)', 165],
  ]);
  cfg.getRange('A11:A14').setFontWeight('bold').setBackground('#f8fafc');
  cfg.getRange('B11:B14').setBackground('#fff8e1').setHorizontalAlignment('right')
    .setBorder(true, true, true, true, false, false, '#fbc02d', SpreadsheetApp.BorderStyle.SOLID);

  console.log('[lensPatchConfigCostRows] Config B12~B14 기입 완료:', ss.getId());
  return { ok: true, sheetId: ss.getId() };
}

// ── LENS_GET_SHIPCONFIG: 유류할증 단가(B1) + 원가환율(F1) 조회 ──────────────
//   ★ 유류할증 단가의 SSOT는 **시트 ShipRates!B1** 하나다.
//     예전엔 확장이 chrome.storage(fuelSurchargeLatest)에, GAS가 B1에 각각 값을 들고 있어
//     둘이 어긋나면 큐토와 시트의 마진이 조용히 갈라졌다. 이제 확장은 B1을 읽어 캐시만 한다.
//
//   ★ 확장은 시작 시 1회만 부른다(캐시). 유류할증 계산마다 부르면 배치 경로에서
//     GAS 왕복이 N번 터진다 — 배대지 재계산에서 잡았던 N+1 함정과 같은 구조다.
//
//   ★ B1이 **빈 칸**인 것과 **명시적 0**인 것을 구분해 돌려준다.
//     빈 칸이면 "아직 입력 안 함"이므로 확장이 계산을 보류하고 경고해야 한다.
//     조용히 0을 쓰면 유류할증이 통째로 누락돼 마진이 과대 표시된다.
function lensGetShipConfig(ss) {
  const sheet = ss.getSheetByName('🚚 배송비요율');
  if (!sheet) return { ok: false, error: 'ShipRates 시트 없음 — 시트 초기화를 먼저 실행하세요' };

  const cfg = sheet.getRange(1, 1, 1, 6).getValues()[0];
  const rawFsc  = cfg[1];   // B1 = 항공 유류할증(₩/kg, 매월 1일 수동 갱신)
  const costRate = +cfg[5] || 0;   // F1 = 원가환율

  if (!(costRate > 0)) {
    return { ok: false, error: 'ShipRates!F1(원가환율)이 비어 있음 — 9.7을 입력하세요' };
  }
  const fscBlank = (rawFsc === '' || rawFsc === null || rawFsc === undefined);
  if (fscBlank) {
    return { ok: false, error: 'ShipRates!B1(항공 유류할증 ₩/kg)이 비어 있음 — 배대지 업체 공지값을 입력하세요' };
  }

  // ★ 매출환율(Config!B2) · 큐텐수수료율(Config!B3)도 함께 돌려준다.
  //   시트가 정본이고 확장은 읽어서 캐시만 한다 — 확장에서 손으로 바꿀 수 있게 두면
  //   시트와 갈라져 큐렌즈 마진과 시트 마진이 안 맞는다(유류할증에서 겪은 것과 같은 문제).
  const conf = ss.getSheetByName('⚙️ 설정');
  if (!conf) return { ok: false, error: 'Config 시트 없음 — 시트 초기화를 먼저 실행하세요' };
  const exchangeRate = +conf.getRange('B2').getValue() || 0;   // 매출환율 (판매가·수수료 ¥→₩)
  const feeRatePct   = +conf.getRange('B3').getValue() || 0;   // 큐텐 수수료 % (상품가)
  // ★ 배송비 수수료율(B11). 상품 요율과 다른 값이라 별도로 읽는다.
  //   ⚠️ 없으면 0을 돌려주고 확장이 QM.DEFAULTS(10)로 폴백한다 — B2/B3처럼 하드 에러로
  //     막지 않는 이유는, 기존 시트에는 B11이 아예 없어서(v1.9.0 이전) 갑자기 전체 조회가
  //     실패하면 유류할증까지 못 읽게 되기 때문이다. 시트 초기화를 돌리면 채워진다.
  const shipFeeRatePct = +conf.getRange('B11').getValue() || 0;
  if (!(exchangeRate > 0)) {
    return { ok: false, error: 'Config!B2(매출환율)가 비어 있음 — 9.7을 입력하세요' };
  }
  if (!(feeRatePct > 0)) {
    return { ok: false, error: 'Config!B3(큐텐수수료%)가 비어 있음 — 13을 입력하세요' };
  }
  // ★ v1.9.2: 포장비·국내배송비·포장대행비·수출신고비 — B8/B12/B13/B14.
  //   B11과 같은 이유로 없으면 0 반환(하드 에러 아님) — 구버전 시트(초기화 전)에서
  //   전체 조회가 막혀 유류할증까지 못 읽게 되는 걸 막는다. 확장은 0이면 QM.DEFAULTS로 폴백.
  const packCostKrw       = +conf.getRange('B8').getValue()  || 0;
  const domesticShipKrw   = +conf.getRange('B12').getValue() || 0;
  const packAgentCostKrw  = +conf.getRange('B13').getValue() || 0;
  const exportDeclCostKrw = +conf.getRange('B14').getValue() || 0;

  return {
    ok: true,
    fscAirKrwPerKg: +rawFsc || 0,   // 명시적 0은 정상값 (유류할증 없는 달)
    costRate: costRate,             // ShipRates!F1 — 배대지 ¥→₩
    exchangeRate: exchangeRate,     // Config!B2   — 매출 ¥→₩
    feeRatePct: feeRatePct,         // Config!B3  — 상품가 요율
    shipFeeRatePct: shipFeeRatePct, // Config!B11 — 고객배송비 요율 (0이면 확장이 폴백 10 사용)
    packCostKrw: packCostKrw,             // Config!B8  — 포장비 (0이면 확장이 폴백 500 사용)
    domesticShipKrw: domesticShipKrw,     // Config!B12 — 국내배송비 (0이면 확장이 폴백 1000 사용)
    packAgentCostKrw: packAgentCostKrw,   // Config!B13 — 포장대행비 (0이면 확장이 폴백 1000 사용)
    exportDeclCostKrw: exportDeclCostKrw, // Config!B14 — 수출신고비 (0이면 정상값 — 대부분 0)
    // ★ **어느 시트에 붙어 있는지** 함께 돌려준다.
    //   SHEET_ID가 테스트시트를 가리킨 채 배포돼, 사용자가 프로덕션에 작업한다고 믿으며
    //   테스트시트만 고치고 있던 사고가 있었다. 눈에 안 보이면 또 반복된다.
    sheetName: ss.getName(),
    sheetId: ss.getId(),
    itemRows: (function(){ var it = ss.getSheetByName('📦 상품관리'); return it ? Math.max(0, it.getLastRow() - 1) : 0; })(),
    fetchedAt: new Date().toISOString(),
  };
}

// ── LENS_FIX_SHIPRATES: 기존 ShipRates 시트의 표시 수식을 코드와 일치시킨다 ──
//   배대지비용 자체는 _loadShipRateTable이 코드로 산출하므로 이 액션 없이도 계산은 맞다.
//   하지만 시트 D열(유류할증)이 선편에도 값을 보여주면, 시트를 보는 사람과 실제 계산이
//   어긋나 "왜 다르지?"로 헤매게 된다. 표시와 계산을 맞추는 것이 목적.
//   요율 데이터(A·B·C)와 1행 설정(B1·F1)은 건드리지 않는다.
//
//   ★ C1/D1(선편 유류할증 단가)은 **지운다.** 읽는 코드가 하나도 없는데,
//     굵은 글씨·노란 배경·₩ 서식이라 바로 옆의 진짜 설정값 B1과 똑같이 생겼다.
//     "선편 유류할증을 1,000원으로 잡고 있구나"라고 오해하거나, 값을 고치고선
//     왜 안 바뀌냐고 헤매게 되는 자리다. 살아 있는 척하는 죽은 값은 지운다.
//     (선편 유류할증 0은 D열 수식이 강제한다 — D1이 아니라 하드코딩된 0이다)
function lensFixShipRatesFormulas(ss) {
  const sheet = ss.getSheetByName('🚚 배송비요율');
  if (!sheet) return { ok: false, error: 'ShipRates 시트 없음' };

  const lastRow = sheet.getLastRow();
  if (lastRow < 4) return { ok: false, error: '요율 데이터 없음' };

  const n = lastRow - 3;
  const dF = [], eF = [], fF = [], gF = [];
  for (let i = 0; i < n; i++) {
    const r = 4 + i;
    dF.push([`=IF(REGEXMATCH(A${r},"선편"),0,ROUND(B${r}*$B$1,0))`]);  // 선편 유류할증 0
    eF.push([`=ROUND(C${r}*$F$1,0)`]);
    fF.push([`=$F$1`]);
    gF.push([`=E${r}+D${r}`]);
  }
  sheet.getRange(4, 4, n, 1).setFormulas(dF);
  sheet.getRange(4, 5, n, 1).setFormulas(eF);
  sheet.getRange(4, 6, n, 1).setFormulas(fF);
  sheet.getRange(4, 7, n, 1).setFormulas(gF);

  sheet.getRange('E1').setValue('💱 원가환율(₩/¥)');

  // ★ 레거시 C1/D1(선편 유류할증 단가) 제거 — 읽는 코드가 없는데 살아 있는 것처럼 보인다.
  const hadLegacyD1 = sheet.getRange('D1').getValue() !== '';
  sheet.getRange('C1:D1').clear();   // 값·서식 모두 제거

  SpreadsheetApp.flush();

  // 반영 후 실제 값 확인 (선편이 정말 0인지)
  const chk = sheet.getRange(4, 1, n, 7).getValues();
  let seaWithFsc = 0;
  for (const row of chk) {
    if (/선편/.test(String(row[0] || '')) && (+row[3] || 0) > 0) seaWithFsc++;
  }
  return {
    ok: true, rows: n, seaRowsWithSurcharge: seaWithFsc,
    legacyD1Removed: hadLegacyD1,
    note: seaWithFsc === 0
      ? '선편 유류할증 0 반영됨.' + (hadLegacyD1 ? ' 레거시 C1/D1(선편 단가) 제거됨.' : '')
        + ' 이어서 배대지 재계산을 실행하세요.'
      : `⚠️ 선편 ${seaWithFsc}행에 아직 유류할증이 남아 있습니다`,
  };
}

// 단건 조회 (LENS_GET_SHIP_RATE). 배치 재계산은 _loadShipRateTable을 직접 재사용할 것.
function lensGetShipRate(ss, carrier, weightKg) {
  const table = _loadShipRateTable(ss);
  if (!table.ok) return table;
  return _matchShipRate(table, carrier, weightKg);
}

// ── LENS_RECALC_SHIPFEE: 전체 배대지(I열) 무게×ShipRates 요율로 일괄 재계산 ──
//   큐토 등록 시 박힌 복합비용(국제+포장대행+포장+수출+국내)을 무게기준 요율로 통일.
//   무게(H)·배송사(J)가 둘 다 있는 행만 갱신, 없으면 기존값 보존(skip).
//   ★ 배치 처리: startRow/endRow(시트 실제 행번호, 2부터)로 구간만 처리한다.
//     생략하면 전체. 프론트가 나눠 호출해 30초 클라이언트 타임아웃을 피한다.
//   ★ 멱등(idempotent): I = f(H무게, J배송사)인 순수 계산이라 같은 구간을 몇 번
//     다시 돌려도 결과가 같다. 배치 중간에 실패해도 처음부터 다시 돌리면 된다.
function lensRecalcAllShipFee(ss, startRow, endRow) {
  const sheet = ss.getSheetByName('📦 상품관리');
  if (!sheet) return { ok: false, error: '📦 상품관리 시트 없음' };

  const lastRow   = sheet.getLastRow();
  const totalRows = Math.max(0, lastRow - 1);   // 헤더 제외
  const empty = { ok: true, updated: 0, skipped: 0, totalRows,
                  reasons: { NO_WEIGHT: 0, NO_CARRIER: 0, NO_RATE: 0 }, samples: [], done: true };
  if (totalRows < 1) return empty;

  // 요율표는 배치당 한 번만 읽는다 (행마다 읽으면 N+1 → 타임아웃)
  const table = _loadShipRateTable(ss);
  if (!table.ok) return table;

  // ★ 필터가 걸려 있으면 숨은 행에 I열 쓰기가 조용히 빠진다 — 쓰기 전에 해제.
  _clearSheetFilter(sheet);

  // 처리 구간 (시트 행번호 기준, 데이터는 2행부터)
  const s = Math.max(2, parseInt(startRow, 10) || 2);
  const e = Math.min(lastRow, parseInt(endRow, 10) || lastRow);
  if (s > e) return Object.assign({}, empty, { startRow: s, endRow: e, done: e >= lastRow });

  const n    = e - s + 1;
  const vals = sheet.getRange(s, 8, n, 3).getValues();  // H무게, I배대지, J배송사

  let updated = 0, skipped = 0;
  // 왜 skip됐는지 남긴다. 건수만 봐선 "배송사명이 안 맞아서"인지 "무게가 없어서"인지
  // 구분이 안 돼 진단이 불가능하다.
  const reasons = { NO_WEIGHT: 0, NO_CARRIER: 0, NO_RATE: 0 };
  const samples = [];   // 배치당 최대 20건
  const out = [];

  for (let i = 0; i < vals.length; i++) {
    const rowNo   = s + i;
    const weight  = +vals[i][0] || 0;
    const carrier = String(vals[i][2] || '').trim();
    let fee = vals[i][1];  // 기존 I값 (보존 기본)
    let why = '';

    if (!(weight > 0))    why = 'NO_WEIGHT';
    else if (!carrier)    why = 'NO_CARRIER';
    else {
      const res = _matchShipRate(table, carrier, weight);   // 시트 접근 없음
      if (res && res.ok && res.finalKrw > 0) { fee = res.finalKrw; updated++; }
      else why = 'NO_RATE';
    }

    if (why) {
      skipped++;
      reasons[why]++;
      if (samples.length < 20) {
        samples.push({ row: rowNo, why, carrier, norm: _normCarrier(carrier), weight });
      }
    }
    out.push([fee]);
  }

  sheet.getRange(s, 9, out.length, 1).setValues(out);  // I열만 기록 → P~V 수식 자동 재계산

  /* ★ 자체검증 — **쓴 값을 되읽는다.**
     "440행 갱신"이라고 보고했는데 시트의 I열은 옛날 값 그대로였던 일이 있었다.
     updated 카운터는 *계산에 성공한 행 수*일 뿐, *시트에 실제로 들어갔는지*는 증명하지 못한다.
     (보호 셀·배열수식·다른 시트를 보고 있었을 가능성이 전부 여기서 갈린다)
     그래서 쓰기 직후 같은 범위를 다시 읽어, 기대값과 다른 행 수를 함께 보고한다.
     또 이 배치가 **어떤 원가환율·유류할증 단가로** 계산했는지도 같이 돌려준다 —
     시트 F1은 9.7인데 결과는 9.55로 계산돼 있던 모순을 눈으로 잡을 수 있어야 한다. */
  SpreadsheetApp.flush();
  const back = sheet.getRange(s, 9, out.length, 1).getValues();
  let mismatched = 0, firstMismatch = null;
  for (let i = 0; i < out.length; i++) {
    if (Math.round(+back[i][0] || 0) !== Math.round(+out[i][0] || 0)) {
      mismatched++;
      if (!firstMismatch) firstMismatch = { row: s + i, wrote: out[i][0], readBack: back[i][0] };
    }
  }

  return {
    ok: true, updated, skipped, reasons, samples,
    totalRows, startRow: s, endRow: e,
    done: e >= lastRow,          // 마지막 배치인가
    // 이 배치가 실제로 사용한 정본값 (ShipRates!F1 / B1)
    costRate:       table.costRate,
    fscAirKrwPerKg: table.fscAirKrwPerKg,
    // 쓰기 검증
    writeVerified:  mismatched === 0,
    writeMismatched: mismatched,
    firstMismatch:  firstMismatch,
  };
}


// ── LENS_DIAG: 웹훅이 실제로 보는 스프레드시트 상태 진단 ──────────
// ── (B) 브랜드 일괄 해결 — 미해결 행 조회 ─────────────────────────
//   📦 상품관리에서 B열(브랜드명)이 비어있는 행을 반환 (수동 입력/미해결 행)
function lensBrandPending(ss, limit){
  const sheet=ss.getSheetByName('📦 상품관리');
  if(!sheet) return {ok:false,error:'📦 상품관리 시트 없음'};
  const lastRow=sheet.getLastRow();
  if(lastRow<2) return {ok:true,rows:[]};
  // A(itemCode), B(brand), C(koreanName) 한 번에 읽기
  const vals=sheet.getRange(2,1,lastRow-1,3).getValues();
  const rows=[];
  for(let i=0;i<vals.length;i++){
    const itemCode=String(vals[i][0]||'').trim();
    const brand=String(vals[i][1]||'').trim();
    const koreanName=String(vals[i][2]||'').trim();
    if(!brand && koreanName){               // 브랜드 비었고 상품명은 있는 행만
      rows.push({row:i+2, itemCode:itemCode, koreanName:koreanName});
      if(rows.length>=limit) break;
    }
  }
  return {ok:true, rows:rows, total:rows.length};
}

// ── (B) 브랜드 일괄 해결 — 결과 기록 + 미해결 빨간 표시 ────────────
//   resolved: [{row, brandJa, brandNo}]  /  unresolved: [row, ...]
function lensBrandApply(ss, resolved, unresolved){
  const sheet=ss.getSheetByName('📦 상품관리');
  if(!sheet) return {ok:false,error:'📦 상품관리 시트 없음'};
  if(sheet.getRange(1,28).getValue()==='') _setCell(sheet,1,28,'브랜드코드');
  let okCnt=0, redCnt=0;
  (resolved||[]).forEach(r=>{
    if(!r||!r.row) return;
    const ja=String(r.brandJa||'').trim();
    if(ja){ _setCell(sheet, r.row, 2, ja); sheet.getRange(r.row,2).setFontColor('#000000'); okCnt++; }
    if(r.brandNo) _setCell(sheet, r.row, 28, String(r.brandNo).trim());
  });
  (unresolved||[]).forEach(row=>{
    if(!row) return;
    // 빨간 글씨로 표시 — 사용자 수동 확인 필요 (값은 비워두거나 기존 유지)
    try{ sheet.getRange(row,2).setFontColor('#ff0000'); redCnt++; }catch(e){}
  });
  return {ok:true, resolved:okCnt, flagged:redCnt};
}

function lensDiag(ss) {
  const info = { ok:true, gasVersion: GAS_VERSION, sheetId: SHEET_ID, spreadsheetName: '', sheets: {} };
  try { info.spreadsheetName = ss.getName(); } catch(e) {}
  ['📦 상품관리','⚙️ 설정','🎁 기획세트','🚚 배송비요율'].forEach(nm=>{
    const sh = ss.getSheetByName(nm);
    info.sheets[nm] = sh ? Math.max(sh.getLastRow()-1,0) : '시트없음';
  });
  return info;
}


// ── LENS_AUDIT_MARGIN (읽기 전용) ────────────────────────────────
//  계산열의 "실제 셀 값"을 그대로 반환한다. LENS_LOAD 는 입력열만 주므로
//  배포 후 마진율 검증(#ERROR! 스캔 · 3곳 대조)에는 이 액션이 필요하다.
//  errors[] = 오류 문자열(#ERROR!, #REF!, #DIV/0!, #VALUE! …)이 뜬 셀 목록.
function lensAuditMargin(ss){
  const sheet = ss.getSheetByName('📦 상품관리');
  if(!sheet) return {ok:false, error:'📦 상품관리 시트를 찾을 수 없음'};
  const lastRow = sheet.getLastRow();
  if(lastRow < 2) return {ok:true, rows:[], errors:[]};

  const n = lastRow - 1;
  const vals = sheet.getRange(2,1,n,29).getValues();        // A~AC
  const disp = sheet.getRange(2,1,n,29).getDisplayValues(); // 오류 문자열 감지용
  const col = c => c.charCodeAt(0) - 65;                    // 'A'→0
  const ERR = /^#(ERROR!|REF!|DIV\/0!|VALUE!|NAME\?|NUM!|N\/A)/;

  const rows=[], errors=[];
  for(let i=0;i<n;i++){
    const v=vals[i], d=disp[i];
    ['L','M','P','Q','R','S','T','U','V'].forEach(c=>{
      const s = d[col(c)];
      if(typeof s==='string' && ERR.test(s)) errors.push({row:i+2, col:c, value:s});
    });
    rows.push({
      row:i+2, code:String(v[0]||''),
      G:+v[6]||0, I:+v[8]||0, K:v[10], N:+v[13]||0, O:+v[14]||0,
      L:+v[11]||0, M:+v[12]||0, P:v[15], T:+v[19]||0, U:+v[20]||0, V:v[21],
      AC:v[28],   // 상품별 수수료율
    });
  }
  return {ok:true, lastRow, rows, errors, errorCount:errors.length};
}

// ── LENS_REAPPLY_FORMULAS ────────────────────────────────────────
//  기존 행의 계산열(L,M,P,Q,R,S,T,U,V)에 현재 수식을 다시 써넣는다.
//  ★ lensInitSheets 와 달리 Config 를 건드리지 않는다 (환율·수수료율 보존).
//  ★ 입력열(A~K, N, O, W~AC)은 손대지 않는다.
//  440행 × 6수식 = 2,640회 setFormula → 6분 제한에 걸릴 수 있으므로
//  startRow/endRow 로 나눠 호출할 수 있게 열어둔다.
function lensReapplyFormulas(ss, startRow, endRow){
  const sheet = ss.getSheetByName('📦 상품관리');
  if(!sheet) return {ok:false, error:'📦 상품관리 시트를 찾을 수 없음'};

  const lastRow = sheet.getLastRow();
  if(lastRow < 2) return {ok:true, rows:0, msg:'데이터 행 없음'};

  const from = Math.max(2, +startRow || 2);
  const to   = Math.min(lastRow, +endRow || lastRow);
  if(from > to) return {ok:false, error:`범위 오류: ${from} > ${to}`};

  const t0 = Date.now();
  // ★ 필터가 걸려 있으면 숨은 행에 수식이 조용히 안 박힌다 — 쓰기 전에 해제한다.
  const filterCleared = _clearSheetFilter(sheet);
  try{
    _insertFormulas15b(sheet, from, to);
    SpreadsheetApp.flush();
  }catch(err){
    return {ok:false, error:String(err), from, to};
  }

  /* ★ 자체검증 — 수식을 썼는데도 M(총원가)이 빈 행을 센다.
     "복구 완료"라는 건수가 아니라 **실제로 시트에 남았는지**를 확인하는 안전망이다.
     (필터 숨김·보호 셀 등으로 쓰기가 조용히 빠지면 여기서 잡힌다) */
  const nn  = to - from + 1;
  const gV  = sheet.getRange(from, 7,  nn, 1).getValues();   // G 소싱가
  const mVal= sheet.getRange(from, 13, nn, 1).getValues();   // M 총원가 결과
  let emptyM = 0; const samples = [];
  for (let k=0;k<nn;k++){
    const g=gV[k][0], mv=mVal[k][0];
    const gHas = (typeof g==='number') ? g>0 : String(g).trim()!=='';
    if (gHas && (mv===''||mv==null)) {
      emptyM++;
      if (samples.length<3) samples.push({ row: from+k, gVal: g });
    }
  }

  return {ok:true, from, to, rows:to-from+1, lastRow, elapsedMs:Date.now()-t0,
          filterCleared, verify:{ emptyM, samples }};
}

// ── 필터 자동 해제 ──────────────────────────────────────────────
//  ★ 시트에 활성 필터가 걸려 행이 숨겨져 있으면, 그 숨은 행에는 setValues/setFormulas가
//    **에러 없이 조용히 안 박힌다.** 실제로 브랜드명(B열) 필터 때문에 마진 수식 복구가
//    381행을 통째로 빠뜨렸다(에러 0, ARRAYFORMULA 아님, 직접 쓰기도 거부 — 필터 숨김 증상).
//  대량 쓰기(수식 복구·배대지 재계산·전체 저장) 직전에 필터를 걷어 이 함정을 원천 차단한다.
function _clearSheetFilter(sheet){
  try{ const f = sheet.getFilter(); if(f){ f.remove(); return true; } }catch(e){}
  return false;
}

// ── 수식 삽입 헬퍼 v1.5b ─────────────────────────────────────────
function _insertFormulas15b(sheet,startRow,endRow){
  const EXCH=`'⚙️ 설정'!$B$2`, FEE=`'⚙️ 설정'!$B$3`;
  const PON=`'⚙️ 설정'!$B$4`,  WR=`'⚙️ 설정'!$B$5`;
  const WF=`'⚙️ 설정'!$B$6`,   WS=`'⚙️ 설정'!$B$7`;
  // ★ v1.9.16: 메가할인 시스템 이용료(%) — 구매자 결제금액 기준(공식 안내문).
  //   시트 셀이 아니라 코드 상수인 이유: 확장(common/margin.js QM.MEGA_DEFAULTS.megawariSysFeePct)도
  //   같은 상수를 쓰므로 양쪽을 같은 값으로만 유지하면 된다. **바꾸면 양쪽 동시 수정.**
  const MWSYS = 1;
  // ★ 메가와리가 역산 분모 — 고객결제 + Qoo10보상금 − 총수수료 − 시스템이용료 ≈ 0.762 (배수 ×1.14).
  //   ⚠️ 셀러부담(WS)은 Q통장에서 **별도 차감**되고 정산서의 할인지원수수료 감면이 그걸 상계하므로
  //      이 식에는 둘 다 넣지 않는다(하나만 넣으면 10%p 어긋남).
  //   과거 오답: `(1-WR/100)*(1-WF/100)-WS/100`(=0.596, 셀러부담 이중계상 → ×1.46)
  //              `…-MAX(0,WF-WS)/100…`(=0.862, Q통장 별도차감 누락 → ×1.01)
  //   자세한 근거는 common/margin.js QM.megaSettlementJpy 주석 참조.
  const MWDEN = `((1-${WR}/100)+(${WR}-${WS})/100-${WF}/100-(1-${WR}/100)*${MWSYS}/100)`;
  const PACK=`'⚙️ 설정'!$B$8`, VAT=`'⚙️ 설정'!$B$9`;
  const DMR=`'⚙️ 설정'!$B$10`;
  // ★ 배송비 수수료율(B11) — 상품 요율(FEE/B3)과 다른 값. 사본1과 글자 그대로 동일해야 함.
  const SFEE=`'⚙️ 설정'!$B$11`;
  // ★ v1.9.2: 사본1(_lensSaveItems)과 글자 그대로 동일해야 함 — 국내배송비·포장대행비 시트 단일소스화 + 수출신고비 추가.
  const AGENT=`IF(OR('⚙️ 설정'!$B$13="",'⚙️ 설정'!$B$13=0),${GAS_PACK_AGENT_KRW},'⚙️ 설정'!$B$13)`;
  const DOM=`IF(OR('⚙️ 설정'!$B$12="",'⚙️ 설정'!$B$12=0),${GAS_DOMESTIC_SHIP_KRW},'⚙️ 설정'!$B$12)`;
  const EXPD=`IF('⚙️ 설정'!$B$14="",0,'⚙️ 설정'!$B$14)`;

  // ★ 배치 기록 — 예전엔 행마다 setFormula를 9번 불렀다(440행 → 약 4,000회 API 호출).
  //   배대지 재계산에서 잡았던 N+1과 같은 함정으로, 30초 웹훅 타임아웃에 걸린다.
  //   컬럼별로 배열을 만들어 setFormulas 한 번씩(총 9회)만 호출한다.
  const n = endRow - startRow + 1;
  if (n <= 0) return;
  const L=[], M=[], P=[], Q=[], R=[], S=[], T=[], U=[], V=[], AK=[], AL=[], AM=[], AN=[];

  for(let r=startRow;r<=endRow;r++){
    // ★ 25컬럼 배치: G=소싱가 I=배대지 K=마진율 N=현재QSM가 O=고객배송비 P=평상시가
    const Keff=`IF(OR(K${r}="",K${r}=0),${DMR},K${r})`;
    // ★ AC열 상품별 수수료율이 비면 Config B3 기본 수수료 사용
    const Feff=`IF(OR(AC${r}="",AC${r}=0),${FEE},AC${r})`;
    // ★ 2026-07-26: 포장비/국내배송비 vs 포장대행비는 배송사별 배타적 항목(사본1과 글자 그대로 동일).
    const PACKSIDE=`IF(ISNUMBER(SEARCH("캐리투제이",J${r})),${AGENT},(${PACK}+${DOM}))`;
    // ★ 정본 (사본1 _lensSaveItems 와 글자 그대로 동일해야 함) — v1.9.2: 수출신고비 추가 / 2026-07-26: 포장방식 배송사별 분기
    const TC=`(G${r}+I${r}+${PACKSIDE}+${EXPD})`;
    const VATx=`(G${r}*${VAT}/100)`;   // ★ B9 = 100/11 = 9.0909…% (소싱가 × 10/110)
    const PRICE=`IF(N${r}>0,N${r},IFERROR(VALUE(P${r}),0))`;
    const GROSS=`(${PRICE}+O${r})`;
    // ★ 수수료¥ = ROUND(판매가×상품율) + ROUND(고객배송비×배송비율) — 요율 2종
    const FEEJPY=`(ROUND(${PRICE}*(${Feff})/100,0)+ROUND(O${r}*${SFEE}/100,0))`;
    const PROFIT=`${GROSS}*${EXCH}-${TC}-${FEEJPY}*${EXCH}+${VATx}`;
    const BLANK=`AND(N${r}=0,P${r}="")`;

    // L: 수수료+포장 = 수수료¥ × 환율 + 포장(배송사별 분기, PACKSIDE)  (요율 2종 · ¥ 단위 ROUND)
    L.push([`=IFERROR(IF(${BLANK},"",${FEEJPY}*${EXCH}+${PACKSIDE}),"")`]);
    // M: 총원가 = 소싱가+배대지+포장비+포장대행비+국내배송비+수출신고비  ★ 큐텐수수료 제외
    M.push([`=IFERROR(IF(G${r}=0,"",${TC}),"")`]);
    // P: 평상시가 — 정본 역산 (요율 2종). 사본1 P열과 글자 그대로 동일해야 함.
    //    판매가¥ = ROUNDUP( [ 총원가×(1+마진율)/환율 − 고객배송비×(1−배송비율) ] / (1−상품율) /10 )×10
    //    ★ 2026-07-27 정정: −부가세환급 항 제거 — 목표 마진율이 환급전 기준이 되도록 (사본1과 동일 정정).
    P.push([`=IFERROR(IF(G${r}=0,"",MAX(0,ROUNDUP(((${TC}*(1+${Keff}/100)/${EXCH}-O${r}*(1-${SFEE}/100))/(1-(${Feff})/100))/10)*10)),"")`]);
    // Q: 메가포가 — ★ v1.9.6: 사본1(lensSave)과 어긋나 있던 걸 수정. 메가포 셀러 실질부담은
    //   Config!B4(포인트율) 단독이 아니라 쿠폰5%+포인트환원4.5%=9.5% 고정(공식 문서 실측 검증,
    //   item_manager.js calcMegaponPrice와 동일). 예전엔 ${PON}(B4=10%)을 그대로 분모에 넣어
    //   사본1보다 살짝 낮은 메가포가를 산출했다(분모 0.77 vs 정본 0.775, Feff=13% 기준).
    Q.push([`=IFERROR(IF(P${r}="","",CEILING(ROUND(P${r}*(1-(${Feff})/100),0)/(1-(${Feff})/100-0.095),10)),"")`]);
    // R: 메가와리가
    R.push([`=IFERROR(IF(P${r}="","",ROUNDUP(P${r}*(1-(${Feff})/100)/${MWDEN}/10)*10),"")`]);
    // S: 판매가원환산
    S.push([`=IFERROR(IF(${BLANK},"",${GROSS}*${EXCH}),"")`]);
    // T: 총비용 = 총원가 (M열과 동일) — ★ 큐텐수수료 제외
    T.push([`=IFERROR(IF(G${r}=0,"",${TC}),"")`]);
    // U: 이익(₩) = 매출₩ − 총원가 − 수수료₩ + 부가세환급  ★ 정본 (환급 후)
    U.push([`=IFERROR(IF(${BLANK},"",ROUND(${PROFIT},0)),"")`]);
    // V: 실제마진율(%) = 이익 / 총원가 × 100  ★ 분모는 언제나 총원가 (매출 아님)
    V.push([`=IFERROR(IF(${BLANK},"",ROUND((${PROFIT})/${TC}*100,2)),"")`]);

    // ★ v1.9.12: 메가포/메가와리 이익(₩)·마진율(%) — common/margin.js QM.evaluateMega와 동일
    //   산식(분모=총원가, 정산액만 행사 전용). 이벤트가는 이미 계산된 Q(메가포가)/R(메가와리가)
    //   같은 행 셀을 그대로 참조한다. 사본1(lensSave)과 글자 그대로 동일해야 함.
    //   메가포 정산액¥ = FLOOR(메가포가×(1−상품율−0.095)) + 고객배송비×(1−배송비율)
    const MPSET=`(FLOOR(Q${r}*(1-(${Feff})/100-0.095))+O${r}*(1-${SFEE}/100))`;
    const MPPROFIT=`(${MPSET}*${EXCH}-${TC}+${VATx})`;
    // 메가와리 정산액¥ = FLOOR(메가와리가×(1−메가와리할인율)×(1−행사수수료율) − 메가와리가×셀러부담율)
    //                    + 고객배송비×(1−배송비율)
    // ★★ v1.9.17: 사본1(_lensSaveItems sMWSET)과 글자 그대로 동일 — 셀러부담은 Q통장 별도차감이라 제외
    const MWSET=`(FLOOR(R${r}*(1-${WR}/100)+R${r}*(${WR}-${WS})/100-R${r}*${WF}/100-R${r}*(1-${WR}/100)*${MWSYS}/100)+O${r}*(1-${SFEE}/100))`;
    const MWPROFIT=`(${MWSET}*${EXCH}-${TC}+${VATx})`;
    // AK: 메가포이익(₩)
    AK.push([`=IFERROR(IF(OR(G${r}=0,Q${r}=""),"",ROUND(${MPPROFIT},0)),"")`]);
    // AL: 메가포마진율(%)  ★ 분모는 언제나 총원가
    AL.push([`=IFERROR(IF(OR(G${r}=0,Q${r}=""),"",ROUND((${MPPROFIT})/${TC}*100,2)),"")`]);
    // AM: 메가와리이익(₩)
    AM.push([`=IFERROR(IF(OR(G${r}=0,R${r}=""),"",ROUND(${MWPROFIT},0)),"")`]);
    // AN: 메가와리마진율(%)  ★ 분모는 언제나 총원가
    AN.push([`=IFERROR(IF(OR(G${r}=0,R${r}=""),"",ROUND((${MWPROFIT})/${TC}*100,2)),"")`]);
  }

  // 컬럼 번호: L=12 M=13 P=16 Q=17 R=18 S=19 T=20 U=21 V=22 AK=37 AL=38 AM=39 AN=40
  sheet.getRange(startRow, 12, n, 1).setFormulas(L);
  sheet.getRange(startRow, 13, n, 1).setFormulas(M);
  sheet.getRange(startRow, 16, n, 1).setFormulas(P);
  sheet.getRange(startRow, 17, n, 1).setFormulas(Q);
  sheet.getRange(startRow, 18, n, 1).setFormulas(R);
  sheet.getRange(startRow, 19, n, 1).setFormulas(S);
  sheet.getRange(startRow, 20, n, 1).setFormulas(T);
  sheet.getRange(startRow, 21, n, 1).setFormulas(U);
  sheet.getRange(startRow, 22, n, 1).setFormulas(V);
  sheet.getRange(startRow, 37, n, 1).setFormulas(AK);
  sheet.getRange(startRow, 38, n, 1).setFormulas(AL);
  sheet.getRange(startRow, 39, n, 1).setFormulas(AM);
  sheet.getRange(startRow, 40, n, 1).setFormulas(AN);
}


// ─────────────────────────────────────────────────────────────────
// LENS_KEYWORD_SAVE — 키워드 수집 결과를 🔑 키워드 시트에 저장
// ─────────────────────────────────────────────────────────────────
// 🔑 키워드 컬럼 (8컬럼 A~H):
//   A: 키워드   B: 카테고리(한국어)   C: 카테고리(일본어)
//   D: 언어(ja/ko/en)   E: 소싱 상품명   F: 소싱처URL
//   G: 등록일시   H: 카테고리Key
// ─────────────────────────────────────────────────────────────────
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 키워드 관리 (🔑 키워드, 14컬럼) — v1.7.0 신버전 통합
//   LENS_KEYWORD_SAVE / LENS_KEYWORD_GET / LENS_KEYWORD_SET
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
function lensKeywordSave(ss, rows, productName) {
  if (!rows || !rows.length) return { ok: false, error: '저장할 키워드 없음' };
  try {
    var sheet = ss.getSheetByName('🔑 키워드');
    if (!sheet) sheet = _createKeywordSheet(ss);

    // ── 시트 기존 데이터 로드 ──
    var lastRow = sheet.getLastRow();
    var existIds = new Set();
    var existKws = new Set();  // 정규화된 키워드 텍스트 (소문자 + 공백 제거)
    if (lastRow >= 2) {
      sheet.getRange(2, 1, lastRow - 1, 2).getValues()
        .forEach(function(r) {
          var id = String(r[0] || '').trim();
          var kw = String(r[1] || '').trim().toLowerCase().replace(/\s+/g, '');
          if (id) existIds.add(id);
          if (kw) existKws.add(kw);
        });
    }

    var ts = new Date().toLocaleString('ko-KR');
    var newRows       = [];
    var skippedIds    = 0;   // ID 중복
    var skippedKws    = 0;   // 키워드 텍스트 중복
    var skippedBatch  = 0;   // 배치 내 중복

    // 배치 내 중복 체크용 Set
    var batchKws = new Set();

    rows.forEach(function(r) {
      var id = String(r.id || '').trim();
      var kw = String(r.ja || r.keyword || '').trim();
      if (!kw) return;

      var kwNorm = kw.toLowerCase().replace(/\s+/g, '');

      // 단계1: 배치 내 중복
      if (batchKws.has(kwNorm)) { skippedBatch++; return; }
      batchKws.add(kwNorm);

      // 단계2: 시트 ID 중복
      if (id && existIds.has(id)) { skippedIds++; return; }

      // 단계3: 시트 키워드 텍스트 중복
      if (existKws.has(kwNorm)) { skippedKws++; return; }

      // 통과 → 존재 Set에 추가 (이후 행에서 재중복 방지)
      if (id) existIds.add(id);
      existKws.add(kwNorm);

      var tagsRaw = Array.isArray(r.tags) ? r.tags.join(', ') : String(r.tags || '');
      newRows.push([
        id || ('kp_' + new Date().getTime() + '_' + Math.random().toString(36).slice(2,5)),
        kw,
        r.ko || r.kwKo || '',
        r.en || '',
        r.bigCat || r.categoryKo || r.categoryKey || '',
        r.midCat || r.productType || '',
        tagsRaw,
        r.role || 'sub',
        Number(r.freq)     || 1,
        Number(r.seoCount) || 0,
        r.fav ? 'TRUE' : 'FALSE',
        Number(r.usedCount) || 0,
        r.sourceUrl || '',
        r.savedAt || r.createdAt || ts,
      ]);
    });

    var totalSkipped = skippedIds + skippedKws + skippedBatch;
    if (newRows.length === 0) {
      return {
        ok: true, saved: 0,
        skipped: totalSkipped,
        skippedIds: skippedIds, skippedKws: skippedKws, skippedBatch: skippedBatch,
        msg: '모두 중복 — 신규 없음 (시트중복:' + skippedKws + ', ID중복:' + skippedIds + ', 배치중복:' + skippedBatch + ')',
      };
    }

    sheet.getRange(sheet.getLastRow() + 1, 1, newRows.length, 14).setValues(newRows);

    // 역할별 A열 색상
    var ROLE_BG = { main: '#c8e6c9', sub: '#e3f2fd', recommended: '#fff9c4' };
    var startRow = sheet.getLastRow() - newRows.length + 1;
    newRows.forEach(function(r, i) {
      sheet.getRange(startRow + i, 1).setBackground(ROLE_BG[r[7]] || '#f5f5f5');
    });

    return {
      ok: true,
      saved:         newRows.length,
      skipped:       totalSkipped,
      skippedIds:    skippedIds,
      skippedKws:    skippedKws,
      skippedBatch:  skippedBatch,
    };
  } catch(err) {
    return { ok: false, error: err.toString() };
  }
}

function lensKeywordGet(ss) {
  try {
    var sheet = ss.getSheetByName('🔑 키워드');
    if (!sheet || sheet.getLastRow() <= 1)
      return { ok: true, keywords: [], msg: '🔑 키워드 시트가 비어있습니다' };

    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 14).getValues();
    var keywords = data
      .filter(function(r) { return String(r[1] || '').trim(); })
      .map(function(r) {
        var tagsStr = String(r[6] || '').trim();
        return {
          id:         String(r[0] || '').trim(),
          ja:         String(r[1] || '').trim(),
          ko:         String(r[2] || '').trim(),
          en:         String(r[3] || '').trim(),
          bigCat:     String(r[4] || '').trim(),
          midCat:     String(r[5] || '').trim(),
          tags:       tagsStr ? tagsStr.split(/[,，、]+/).map(function(t){return t.trim();}).filter(Boolean) : [],
          role:       String(r[7] || 'sub').trim(),
          freq:       Number(r[8]) || 1,
          seoCount:   Number(r[9]) || 0,
          fav:        String(r[10]).toLowerCase() === 'true',
          usedCount:  Number(r[11]) || 0,
          sourceUrl:  String(r[12] || '').trim(),
          createdAt:  String(r[13] || '').trim(),
          category:   String(r[5] || r[4] || '').trim(),
          productType:String(r[5] || '').trim(),
        };
      });

    return { ok: true, keywords: keywords, count: keywords.length };
  } catch(err) {
    return { ok: false, error: err.toString() };
  }
}

function lensKeywordSet(ss, keywords) {
  if (!Array.isArray(keywords))
    return { ok: false, error: 'keywords 배열 필요' };
  try {
    var sheet = ss.getSheetByName('🔑 키워드');
    if (!sheet) sheet = _createKeywordSheet(ss);

    var lastRow = sheet.getLastRow();
    if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, 14).clearContent().clearFormat();

    if (!keywords.length) return { ok: true, saved: 0, msg: '빈 배열 — 기존 데이터 삭제됨' };

    var ts = new Date().toLocaleString('ko-KR');
    var rows = keywords.map(function(r) {
      var tagsRaw = Array.isArray(r.tags) ? r.tags.join(', ') : (String(r.tags || ''));
      return [
        r.id || ('kp_' + Date.now() + '_' + Math.random().toString(36).slice(2,5)),
        r.ja || r.keyword || '',
        r.ko || '',
        r.en || '',
        r.bigCat || r.category || '',
        r.midCat || r.productType || '',
        tagsRaw,
        r.role || 'sub',
        Number(r.freq) || 1,
        Number(r.seoCount) || 0,
        r.fav ? 'TRUE' : 'FALSE',
        Number(r.usedCount) || 0,
        r.sourceUrl || '',
        r.createdAt || r.savedAt || ts,
      ];
    });

    sheet.getRange(2, 1, rows.length, 14).setValues(rows);

    var ROLE_BG = { main: '#c8e6c9', sub: '#e3f2fd', recommended: '#fff9c4' };
    rows.forEach(function(r, i) {
      sheet.getRange(2 + i, 1).setBackground(ROLE_BG[r[7]] || '#f5f5f5');
    });

    return { ok: true, saved: rows.length };
  } catch(err) {
    return { ok: false, error: err.toString() };
  }
}

function _createKeywordSheet(ss) {
  var sheet = ss.getSheetByName('🔑 키워드');
  if (sheet) return sheet;

  sheet = ss.insertSheet('🔑 키워드');
  var headers = [
    'ID', '키워드(일본어)', '한국어', '영어',
    '대카테고리', '중카테고리', '속성태그',
    '역할', '빈도수', 'SEO검색수', '즐겨찾기', '사용횟수',
    '수집출처URL', '저장일시',
  ];
  sheet.getRange(1, 1, 1, headers.length)
    .setValues([headers])
    .setFontWeight('bold')
    .setFontColor('#fff')
    .setBackground('#7c3aed')
    .setHorizontalAlignment('center');
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(2);

  [100, 160, 100, 80, 130, 120, 180, 70, 60, 80, 75, 65, 200, 130]
    .forEach(function(w, i) { sheet.setColumnWidth(i + 1, w); });

  sheet.getRange('I2:I1000').setNumberFormat('#,##0');
  sheet.getRange('J2:J1000').setNumberFormat('#,##0');
  sheet.getRange('L2:L1000').setNumberFormat('#,##0');

  sheet.getRange('H2:H1000').setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['main', 'sub', 'recommended'], true)
      .setAllowInvalid(false).build()
  );
  sheet.getRange('K2:K1000').setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['TRUE', 'FALSE'], true)
      .setAllowInvalid(false).build()
  );

  sheet.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('main').setBackground('#c8e6c9').setBold(true)
      .setRanges([sheet.getRange('H2:H1000')]).build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('sub').setBackground('#e3f2fd')
      .setRanges([sheet.getRange('H2:H1000')]).build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('recommended').setBackground('#fff9c4')
      .setRanges([sheet.getRange('H2:H1000')]).build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('TRUE').setBackground('#fffde7').setBold(true)
      .setRanges([sheet.getRange('K2:K1000')]).build(),
  ]);

  return sheet;
}


// ═══════════════════════════════════════════════════════════════════
// ★ v1.6 — 🎁 기획세트 : 기획세트 구성품 관리 시트
// ═══════════════════════════════════════════════════════════════════
//
// 구조 (10컬럼 A~J):
//   A: 세트QSM코드  (Items 시트 A열과 매칭)
//   B: 순번         (1, 2, 3...)
//   C: 구성품명
//   D: 소싱처       (올리브영, 네이버 등)
//   E: 소싱URL
//   F: 가격(₩)
//   G: 무게(kg)
//   H: 수량         (기본 1)
//   I: 증정여부     ('증정' / '')
//   J: 메모
//
// 사용:
//  - QLens 대시보드에서 행 펼침 시 자동 로드
//  - Q10 Auto 콤보 등록 시 자동 행 생성
//  - 시트에서 직접 편집 가능 (열려있는 행 추가/수정)
// ═══════════════════════════════════════════════════════════════════
function _createBundlesSheet(ss) {
  let sheet = ss.getSheetByName('🎁 기획세트');
  const isNew = !sheet;
  if (isNew) sheet = ss.insertSheet('🎁 기획세트');

  // 헤더 (이미 있으면 덮어쓰지 않음)
  if (isNew || sheet.getLastRow() === 0) {
    const headers = ['세트QSM코드','순번','구성품명','소싱처','소싱URL','가격(₩)','무게(kg)','수량','증정여부','메모'];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setFontColor('#fff').setBackground('#1f6feb')
      .setHorizontalAlignment('center').setVerticalAlignment('middle');
    sheet.setRowHeight(1, 36);
    sheet.setFrozenRows(1);
    // 컬럼 폭
    sheet.setColumnWidth(1, 130);  // A 세트코드
    sheet.setColumnWidth(2, 50);   // B 순번
    sheet.setColumnWidth(3, 280);  // C 구성품명
    sheet.setColumnWidth(4, 100);  // D 소싱처
    sheet.setColumnWidth(5, 320);  // E URL
    sheet.setColumnWidth(6, 100);  // F 가격
    sheet.setColumnWidth(7, 80);   // G 무게
    sheet.setColumnWidth(8, 60);   // H 수량
    sheet.setColumnWidth(9, 80);   // I 증정
    sheet.setColumnWidth(10, 200); // J 메모
    // 포맷
    sheet.getRange('F2:F1000').setNumberFormat('₩#,##0');
    sheet.getRange('G2:G1000').setNumberFormat('0.00');
    sheet.getRange('H2:H1000').setNumberFormat('0');
    sheet.getRange('I2:I1000').setHorizontalAlignment('center');
    sheet.getRange('A:J').setVerticalAlignment('middle');
    sheet.getRange('A:A').setHorizontalAlignment('center');
    sheet.getRange('B:B').setHorizontalAlignment('center');
  }
  return sheet;
}

// ── LENS_BUNDLE_LOAD : 모든 구성품 로드 ─────────────────────
//   반환 { ok, bundles: { '1154945768': [{name, url, ...}, ...], ... } }
function lensBundleLoad(ss) {
  const sheet = ss.getSheetByName('🎁 기획세트') || _createBundlesSheet(ss);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, bundles: {} };
  const rows = sheet.getRange(2, 1, lastRow - 1, 10).getValues();
  const bundles = {};
  rows.forEach(r => {
    const code = String(r[0] || '').trim();
    if (!code) return;
    if (!bundles[code]) bundles[code] = [];
    bundles[code].push({
      seq:     +r[1] || 0,
      name:    String(r[2] || ''),
      site:    String(r[3] || ''),
      url:     String(r[4] || ''),
      price:   +r[5] || 0,
      weight:  +r[6] || 0,
      qty:     +r[7] || 1,
      isFree:  String(r[8] || '').includes('증정'),
      memo:    String(r[9] || ''),
    });
  });
  // 각 세트의 구성품을 순번 기준 정렬
  Object.keys(bundles).forEach(code => {
    bundles[code].sort((a, b) => a.seq - b.seq);
  });
  return { ok: true, bundles, totalCodes: Object.keys(bundles).length };
}

// ── LENS_BUNDLE_SAVE : 특정 세트의 모든 구성품을 통째로 교체 ──
function lensBundleSave(ss, qsmCode, components) {
  const code = String(qsmCode || '').trim();
  if (!code) return { ok: false, error: '세트QSM코드 누락' };
  const sheet = ss.getSheetByName('🎁 기획세트') || _createBundlesSheet(ss);
  // 1) 기존 해당 세트 행 모두 삭제
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const aCol = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    // 뒤에서부터 삭제 (인덱스 안정성)
    for (let i = aCol.length - 1; i >= 0; i--) {
      if (String(aCol[i][0]).trim() === code) {
        sheet.deleteRow(i + 2);
      }
    }
  }
  // 2) 새 행 추가
  if (!components.length) return { ok: true, saved: 0, msg: '모든 구성품 삭제됨' };
  const rows = components.map((c, idx) => [
    code,
    idx + 1,
    c.name || '',
    c.site || '',
    c.url || '',
    +c.price || 0,
    +c.weight || 0,
    +c.qty || 1,
    c.isFree ? '증정' : '',
    c.memo || '',
  ]);
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 10).setValues(rows);

  // 3) Items 시트의 Z(상품종류), AA(구성품수) 갱신
  _updateItemBundleMeta(ss, code, 'bundle', components.length);
  return { ok: true, saved: rows.length };
}

// ── LENS_BUNDLE_DELETE : 세트 전체 구성품 삭제 → 단품으로 환원 ──
function lensBundleDelete(ss, qsmCode) {
  const code = String(qsmCode || '').trim();
  if (!code) return { ok: false, error: '세트QSM코드 누락' };
  const sheet = ss.getSheetByName('🎁 기획세트');
  if (!sheet) return { ok: true, deleted: 0 };
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, deleted: 0 };
  const aCol = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  let cnt = 0;
  for (let i = aCol.length - 1; i >= 0; i--) {
    if (String(aCol[i][0]).trim() === code) {
      sheet.deleteRow(i + 2);
      cnt++;
    }
  }
  _updateItemBundleMeta(ss, code, 'single', 0);
  return { ok: true, deleted: cnt };
}

// ── LENS_BUNDLE_ADD_COMPONENT : 단일 구성품 추가 (사이드패널용) ──
function lensBundleAddComponent(ss, qsmCode, component) {
  const code = String(qsmCode || '').trim();
  if (!code) return { ok: false, error: '세트QSM코드 누락' };
  if (!component || !component.name) return { ok: false, error: '구성품명 누락' };
  const sheet = ss.getSheetByName('🎁 기획세트') || _createBundlesSheet(ss);

  // 현재 해당 세트의 마지막 순번 조회
  const lastRow = sheet.getLastRow();
  let nextSeq = 1;
  let total = 0;
  if (lastRow >= 2) {
    const data = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
    data.forEach(r => {
      if (String(r[0]).trim() === code) {
        total++;
        if (+r[1] >= nextSeq) nextSeq = +r[1] + 1;
      }
    });
  }
  sheet.appendRow([
    code,
    nextSeq,
    component.name || '',
    component.site || '',
    component.url || '',
    +component.price || 0,
    +component.weight || 0,
    +component.qty || 1,
    component.isFree ? '증정' : '',
    component.memo || '',
  ]);
  _updateItemBundleMeta(ss, code, 'bundle', total + 1);
  return { ok: true, seq: nextSeq, total: total + 1 };
}

// ── 헬퍼: Items 시트의 Z(상품종류), AA(구성품수) 동기화 ──────
function _updateItemBundleMeta(ss, qsmCode, type, count) {
  const sheet = ss.getSheetByName('📦 상품관리');
  if (!sheet) return;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const aCol = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < aCol.length; i++) {
    if (String(aCol[i][0]).trim() === qsmCode) {
      const row = i + 2;
      sheet.getRange(row, 26).setValue(type === 'bundle' ? '기획' : '단품'); // Z
      sheet.getRange(row, 27).setValue(count || 0);                          // AA
      return;
    }
  }
}

// ── Q10 Auto webhook 페이로드의 bundleInfo 처리 (자동 시트 생성) ──
// _lensPush_QioAuto 내부에서 호출됨
function _saveBundleFromQ10Auto(ss, itemCode, bundleInfo) {
  if (!itemCode || !bundleInfo) return { ok: false };
  // mainProduct + extras 합쳐서 구성품 배열 생성
  const components = [];
  if (bundleInfo.mainProduct) {
    components.push({
      name: bundleInfo.mainProduct.name,
      site: bundleInfo.mainProduct.site,
      url: bundleInfo.mainProduct.url,
      price: +bundleInfo.mainProduct.price || 0,
      weight: +bundleInfo.mainProduct.weight || 0,
      qty: +bundleInfo.mainProduct.qty || 1,
      isFree: false,
      memo: '메인 (Q10 등록)',
    });
  }
  (bundleInfo.extras || []).forEach(ex => {
    components.push({
      name: ex.name,
      site: ex.site,
      url: ex.url,
      price: +ex.price || 0,
      weight: +ex.weight || 0,
      qty: +ex.qty || 1,
      isFree: false,
      memo: 'Q10 콤보 추가',
    });
  });
  if (!components.length) return { ok: false };
  return lensBundleSave(ss, itemCode, components);
}


/* ════════════════════════════════════════════════════════
   정산 관리 (v1.9.3) — 2개 시트 연동
   - 🧾 세금계산서         : 세금계산서(매입 증빙)
   - 📋 대행요율  : 대행지 구간 요율표
   (구 "💰 주문정산"은 일일정산으로 통합·폐지됨 — §LENS_MIGRATE_SETTLE_TO_DAILY 참조)
   ════════════════════════════════════════════════════════ */

function _taxSheet(ss) {
  let s = ss.getSheetByName('🧾 세금계산서');
  if (!s) {
    s = ss.insertSheet('🧾 세금계산서');
    s.appendRow(['ID','발행일','월','거래처','구분','공급가액(원)','부가세(원)','합계(원)','품목','메모']);
    s.getRange(1,1,1,10).setBackground('#22223a').setFontColor('#fff').setFontWeight('bold');
    s.setFrozenRows(1);
  }
  return s;
}
function _agencyRateSheet(ss) {
  let s = ss.getSheetByName('📋 대행요율');
  if (!s) {
    s = ss.insertSheet('📋 대행요율');
    s.appendRow(['대행지','종류','무게상한(kg)','요금(원)','메모']);
    s.getRange(1,1,1,5).setBackground('#22223a').setFontColor('#fff').setFontWeight('bold');
    s.setFrozenRows(1);
    // 기본 구간요율 예시 (배송대행)
    [['기본배송','배송',0.5,1500,'~0.5kg'],
     ['기본배송','배송',1.0,2000,'~1kg'],
     ['기본배송','배송',2.0,3000,'~2kg'],
     ['기본배송','배송',5.0,5000,'~5kg'],
     ['기본포장','포장',999,500,'건당 포장비']].forEach(r => s.appendRow(r));
  }
  return s;
}

// ── 대행지 구간요율 ──
function lensAgencyRateLoad(ss) {
  try {
    const s = _agencyRateSheet(ss);
    const last = s.getLastRow();
    if (last < 2) return { ok: true, rates: [] };
    const vals = s.getRange(2,1,last-1,5).getValues();
    const rates = vals.filter(r => r[0]).map(r => ({
      agency: r[0], type: r[1], maxWeight: Number(r[2])||0,
      fee: Number(r[3])||0, memo: r[4]||''
    }));
    return { ok: true, rates };
  } catch (e) { return { ok:false, error:'요율 로드 실패: '+e.message }; }
}
function lensAgencyRateSave(ss, rates) {
  try {
    const s = _agencyRateSheet(ss);
    const last = s.getLastRow();
    if (last > 1) s.getRange(2,1,last-1,5).clearContent();
    if (rates.length) {
      const rows = rates.map(r => [r.agency||'', r.type||'배송', +r.maxWeight||0, +r.fee||0, r.memo||'']);
      s.getRange(2,1,rows.length,5).setValues(rows);
    }
    return { ok: true, count: rates.length };
  } catch (e) { return { ok:false, error:'요율 저장 실패: '+e.message }; }
}

// 무게로 구간요금 찾기 (type=배송/포장)
function _findAgencyFee(rates, type, weight) {
  const cand = rates.filter(r => r.type === type).sort((a,b)=>a.maxWeight-b.maxWeight);
  for (const r of cand) { if (weight <= r.maxWeight) return r.fee; }
  return cand.length ? cand[cand.length-1].fee : 0;
}

// Config!B2(매출환율) 조회 헬퍼 — 못 읽으면 null (호출부가 9.7 폴백)
function _getConfigExchangeRate(ss) {
  const cfg = ss.getSheetByName('⚙️ 설정');
  if (!cfg) return null;
  const v = +cfg.getRange('B2').getValue();
  return v > 0 ? v : null;
}

// ── 일일정산 보정(v1.9.5, 1회성): 이미 마이그레이션된 행의 표시결제금액 단위 오류 수정 ──
//   lensMigrateSettleToDaily가 원화(priceKrw)를 단위 변환 없이 "표시결제금액(¥)"에 그대로 써서,
//   구 "💰 주문정산"에서 넘어온 행들은 엔화 표시란에 원화 숫자가 그대로(약 9.7배 부풀려) 들어가
//   있었다(사장님이 실제 시트에서 발견). 수량(D열)도 구 시트엔 데이터가 없어 0으로 지어냈었다.
//   ★ 식별 방법: 이 마이그레이션이 만든 행만 "수량=0 AND 상태=가주문"이라는 조합을 가진다
//     (배경폴링·대시보드 저장 경로는 둘 다 수량에 최소 1 폴백이 있어 0을 쓰지 않는다 — 그래서
//     0은 이 마이그레이션 특유의 표식이다). 이미 '확정'된 행(실측 정산 CSV로 채워진 행)은
//     건드리지 않는다 — 애초에 그 행들은 이 마이그레이션 대상이 아니었다.
//   ⚠️ 되돌릴 수 없다 — 실행 전 시트를 한 번 복사해두는 걸 권장. 실행 방법: Apps Script
//     편집기에서 lensFixMigratedDsettleRows 선택 → ▶ 실행(웹앱 재배포 불필요).
function lensFixMigratedDsettleRows(ss) {
  ss = ss || SpreadsheetApp.openById(SHEET_ID);
  const s = ss.getSheetByName('일일정산');
  if (!s) return { ok:false, error:'일일정산 시트를 찾을 수 없습니다' };
  const last = s.getLastRow();
  if (last < 2) return { ok:true, fixed:0 };
  _clearSheetFilter(s);

  const exRate = _getConfigExchangeRate(ss) || 9.7;
  const vals = s.getRange(2,1,last-1,12).getValues();   // A..L
  let fixed = 0;
  vals.forEach((r,i) => {
    const row = i + 2;
    const qty = r[3], display = +r[5]||0, status = String(r[11]||'').trim();
    const isMigratedSignature = (qty === 0 || qty === '') && status === '가주문' && display > 0;
    if (!isMigratedSignature) return;
    const fixedJpy = Math.round(display / exRate);
    _setCell(s, row, 6, fixedJpy);   // F 표시결제금액(¥) 단위 보정
    _setCell(s, row, 4, '');         // D 수량 — 데이터 없음을 0 대신 빈 값으로 표시
    fixed++;
  });
  console.log('[lensFixMigratedDsettleRows] 보정 완료:', fixed, '건 / 환율', exRate);
  return { ok:true, fixed, exchangeRateUsed: exRate };
}

// ── 일일정산 보정(v1.9.6, 1회성): saveProfit() 버그로 '확정'행에 남은 원화-표시 F열 수정 ──
//   dashboard.js saveProfit()이 displayAmt에 priceKrw(원화 환산값)를 보내던 버그(위 v1.9.6
//   changelog 참조)로, 배경폴링이 아직 못 만든 주문을 대시보드에서 먼저 "일일정산 저장"하면
//   그 행의 F열(표시결제금액¥)에 원화 크기 숫자가 그대로 들어갔다. lensDailySettleEstimate는
//   이제(위에서 고침) 이 행이 아직 '가주문'이면 다음 저장 때 F열도 같이 재기록해 스스로
//   고쳐지지만, 이미 '확정'(정산CSV 대조 완료)된 행은 F열을 다시 안 건드리므로 영구히 남는다.
//   ★ 식별 방법: '확정'행은 G열(실정산금액¥, CSV 원본이라 항상 정확)이 있다 — F/G 비율이
//     매출환율과 비슷하면(예: 9.7배 근처) F가 사실 원화였다는 강한 신호. 정상이라면 표시결제금액과
//     실정산금액은 몇 % 안쪽 차이여야 한다(수수료·할인 차감분 정도).
//   ⚠️ 비율 기반 추정이라 오탐 가능성이 있어 기본은 dryRun(시트 변경 없음) — 후보 목록만 반환.
//   ★★ Apps Script 편집기의 "함수 선택 → ▶ 실행"은 인자를 넘길 방법이 없다(드롭다운엔 함수
//     이름만 뜬다). 그래서 이 함수 자체를 `lensFixDashboardDisplayAmtBug(null, false)`처럼 편집기에서
//     "고쳐 실행"하면 안 된다 — 괄호 안이 함수 매개변수 선언으로 잘못 해석돼 문법 오류가 나서
//     프로젝트 저장 자체가 실패한다(실제로 겪은 오류: "프로젝트를 저장하지 못했습니다").
//   실행은 항상 아래 두 함수 중 하나를 그대로(수정하지 말고) 드롭다운에서 선택 → ▶ 실행:
//     ① lensFixDashboardDisplayAmtBug_확인만(dryRun)  — 후보만 로그로 확인, 시트 변경 없음
//     ② lensFixDashboardDisplayAmtBug_적용(dryRun=false) — 확인 후 실제로 시트에 반영
function lensFixDashboardDisplayAmtBug(ss, dryRun) {
  ss = ss || SpreadsheetApp.openById(SHEET_ID);
  if (dryRun === undefined) dryRun = true;
  const s = ss.getSheetByName('일일정산');
  if (!s) return { ok:false, error:'일일정산 시트를 찾을 수 없습니다' };
  const last = s.getLastRow();
  if (last < 2) return { ok:true, fixed:0, candidates:[] };
  if (!dryRun) _clearSheetFilter(s);

  const exRate = _getConfigExchangeRate(ss) || 9.7;
  const lo = exRate * 0.6, hi = exRate * 1.6;   // 환율 근처 배수 — 단위 오류로 볼 만한 폭
  const vals = s.getRange(2,1,last-1,12).getValues();   // A..L
  const candidates = [];
  vals.forEach((r,i) => {
    const row = i + 2;
    const display = +r[5]||0, settle = +r[6]||0, status = String(r[11]||'').trim();
    if (status !== '확정' || display <= 0 || settle <= 0) return;
    const ratio = display / settle;
    if (ratio < lo || ratio > hi) return;   // 정상 범위(비율이 작음) — 손대지 않음
    candidates.push({ row, orderNo: r[1], oldDisplay: display, settleAmt: settle,
                       ratio: +ratio.toFixed(2), newDisplay: Math.round(display / exRate) });
  });

  if (!dryRun) {
    candidates.forEach(c => _setCell(s, c.row, 6, c.newDisplay));
  }
  console.log('[lensFixDashboardDisplayAmtBug]', dryRun ? '(dryRun)' : '적용 완료', candidates.length, '건 / 환율', exRate);
  return { ok:true, dryRun, fixed: dryRun ? 0 : candidates.length, exchangeRateUsed: exRate,
           candidates: candidates.slice(0, 20) };   // 응답 크기 방지 — 앞 20건만 예시로 반환
}

// ★ 인자 없는 래퍼 2개 — Apps Script 편집기 드롭다운에서 그대로 선택해 실행할 것 (내용 수정 금지).
//   실행 결과는 편집기 하단 "실행 로그"(또는 보기 → 실행 기록)에서 확인한다.
function lensFixDashboardDisplayAmtBug_확인만() {
  const r = lensFixDashboardDisplayAmtBug(null, true);
  console.log(JSON.stringify(r, null, 2));
  return r;
}
function lensFixDashboardDisplayAmtBug_적용() {
  const r = lensFixDashboardDisplayAmtBug(null, false);
  console.log(JSON.stringify(r, null, 2));
  return r;
}

// ── v1.9.3 일회성 이관: 구 "💰 주문정산"(있으면) → 일일정산 upsert 후 시트 아카이브 ──
//   손으로 한 번만 실행(정산시트_생성 등 자동경로에는 절대 안 걸림). 삭제가 아니라 이름만
//   바꿔 보존한다 — 매핑이 잘못됐을 때 원본을 되짚어볼 수 있어야 하기 때문.
//   구 "💰 주문정산"의 값은 CSV로 확정된 실측치가 아니라 대시보드 추정치였으므로, 일일정산에
//   이미 '확정'으로 들어간 행은 절대 덮어쓰지 않는다(lensDailySettleEstimate와 동일 원칙).
function lensMigrateSettleToDaily(ss) {
  try {
    const old = ss.getSheetByName('💰 주문정산');
    if (!old) return { ok:true, migrated:0, msg:'구 주문정산 시트 없음 — 이관할 데이터 없음' };
    const last = old.getLastRow();
    const s = _dailySettleSheet(ss);
    _clearSheetFilter(s);
    const map = _dsettleOrderMap(s);
    const now = new Date().toLocaleString('ko-KR');
    let added=0, updated=0, skipped=0;
    if (last >= 2) {
      const vals = old.getRange(2,1,last-1,15).getValues();
      vals.forEach(r => {
        const key = String(r[0]||'').trim();
        if (!key) return;
        const goodsName=r[3]||'', itemCode=r[4]||'', priceKrw=+r[7]||0,
              sourcingKrw=+r[9]||0, shipKrw=+r[10]||0, packKrw=+r[11]||0, profitKrw=+r[13]||0;
        const costKrw = sourcingKrw + shipKrw + packKrw;
        const m = map[key];
        if (m) {
          if (m.status === '확정') { skipped++; return; }
          if (itemCode) _setCell(s,m.row,DSETTLE_COL_CODE,String(itemCode));
          _setCell(s,m.row,DSETTLE_COL_COST  ,costKrw);
          _setCell(s,m.row,DSETTLE_COL_MARGIN,profitKrw);
          updated++;
        } else {
          const orderDate = r[1] instanceof Date ? r[1].toISOString().slice(0,10) : String(r[1]||'');
          // ★ 버그 수정(v1.9.5): 구 "💰 주문정산" H열은 원화(priceKrw)인데, 그걸 그대로
          //   "표시결제금액(¥)" 열에 썼었다(단위 변환 없음) — 사장님이 실제 시트에서 발견.
          //   엔화로 되돌리려면 매출환율로 나눠야 한다. 수량(D열)도 구 시트엔 아예 없던 데이터라
          //   0을 지어내지 않고 빈 값으로 남긴다(0개 주문했다는 뜻으로 오해되는 걸 방지).
          const exRate = _getConfigExchangeRate(ss) || 9.7;
          const displayJpy = Math.round(priceKrw / exRate);
          s.appendRow([ orderDate, key, goodsName, '', '', displayJpy, '', '', '', '', '', '가주문',
                        '', '', String(itemCode), costKrw, profitKrw, now ]);
          map[key] = { row:s.getLastRow(), display:displayJpy, status:'가주문' };
          added++;
        }
      });
    }
    const archiveName = '🗄️ (통합됨)주문정산_구';
    if (!ss.getSheetByName(archiveName)) old.setName(archiveName);
    return { ok:true, added, updated, skipped, archived:archiveName };
  } catch (e) { return { ok:false, error:'주문정산 이관 실패: '+e.message }; }
}

/* ════════════════════════════════════════════════════════
   일일정산 (2단계 정산) v1.9.0
   - 1단계: 주문 감지 시 '가주문' 즉시기록 (주문번호 UNIQUE)
   - 2단계: 정산CSV로 주문번호 매칭 → 실정산/할인/수수료/정산일자/원가/마진/오차 갱신 + '확정'
   - 마진·오차 등 계산값은 확장(QM 정본)이 넘겨준 값을 그대로 저장(GAS는 공식 무관)
   ════════════════════════════════════════════════════════ */
// ★ O열 '상품코드'(1-1): 마진계산불가 행을 어느 상품인지 특정하는 키. 이게 없으면 소싱가를
//   Items 시트에 되돌려 반영할 수 없고, 불가원인(Items 미존재 vs 소싱가 빈값)도 구분 못 한다.
var DSETTLE_HEADERS = ['구매일','주문번호','상품명','수량','옵션정보','표시결제금액(¥)','실정산금액(¥)',
  '판매자할인(¥)','Qoo10할인(¥)','실수수료(¥)','정산일자','상태','오차(¥)','배송비(¥)','상품코드','구입원가(₩)','마진(₩)','등록일시'];
var DSETTLE_COL_CODE = 15, DSETTLE_COL_COST = 16, DSETTLE_COL_MARGIN = 17;   // 1-based
function _dailySettleSheet(ss){
  let s = ss.getSheetByName('일일정산');
  if(!s){
    s = ss.insertSheet('일일정산');
    s.appendRow(DSETTLE_HEADERS);
    s.getRange(1,1,1,DSETTLE_HEADERS.length).setBackground('#22223a').setFontColor('#fff').setFontWeight('bold');
    s.setFrozenRows(1);
    return s;
  }
  _dsettleMigrateCodeCol(s);
  return s;
}
// ── 1-1 마이그레이션: 구(17열) 시트에 '상품코드' 열을 O열로 삽입 (멱등) ──
//   구 레이아웃은 O=구입원가. 헤더로 판별해 1회만 삽입하고, 기존 원가/마진 값은 오른쪽으로 밀려 보존된다.
function _dsettleMigrateCodeCol(s){
  const width = s.getLastColumn();
  if(width < 15) return;                                    // 헤더조차 없는 빈 시트
  const hdr = s.getRange(1,1,1,width).getValues()[0].map(h=>String(h||'').trim());
  if(hdr[DSETTLE_COL_CODE-1] === '상품코드') return;          // 이미 이관됨
  if(hdr.indexOf('상품코드') !== -1) return;                  // 다른 위치에 있으면 손대지 않음(수동 확인 대상)
  _clearSheetFilter(s);                                     // 필터 걸린 채 열 삽입 방지
  s.insertColumnBefore(DSETTLE_COL_CODE);
  s.getRange(1,DSETTLE_COL_CODE).setValue('상품코드')
    .setBackground('#22223a').setFontColor('#fff').setFontWeight('bold');
}
// 주문번호(B열) → {행번호, 표시결제금액(F열), 상태(L열)} 맵
function _dsettleOrderMap(s){
  const last = s.getLastRow(), map = {};
  if(last>1){
    const v = s.getRange(2,2,last-1,11).getValues();   // B..L: 주문번호..상태
    v.forEach((r,i)=>{ if(r[0]) map[String(r[0]).trim()] = { row:i+2, display:+r[4]||0, status:String(r[10]||'').trim() }; });
  }
  return map;
}
// ── 1단계: 가주문 즉시기록 (주문번호 UNIQUE — 이미 있으면 skip) ──
function lensDailySettleAdd(ss, orders){
  try{
    const s = _dailySettleSheet(ss);
    _clearSheetFilter(s);   // ★ 대량쓰기 전 필터 해제 (숨은 행 쓰기 누락 방지)
    const map = _dsettleOrderMap(s);
    const now = new Date().toLocaleString('ko-KR');
    let added=0, skipped=0;
    (orders||[]).forEach(o=>{
      const key = String(o.orderNo||'').trim();
      if(!key){ skipped++; return; }
      if(map[key]){ skipped++; return; }   // 중복 방지
      s.appendRow([ o.buyDate||'', key, o.goodsName||'', +o.qty||0, o.option||'',
        +o.displayAmt||0, '', '', '', '', '', '가주문', '', '', String(o.itemCode||''), '', '', now ]);
      map[key] = { row:s.getLastRow(), display:+o.displayAmt||0 }; added++;
    });
    return { ok:true, added, skipped };
  }catch(e){ return { ok:false, error:'일일정산 기록 실패: '+e.message }; }
}
// ── 대시보드 "손익계산(2차)" 추정치 upsert (v1.9.3) ──
//   rows[i] = { orderNo, buyDate, goodsName, qty, option, displayAmt, itemCode, costKrw, marginKrw }
//   이미 있는 주문번호는 구입원가(P)/마진(Q)만 갱신(상태는 안 건드림), 단 상태='확정'이면 실측치
//   보존을 위해 스킵한다. 없는 주문번호는 '가주문'으로 새로 추가(배경폴링이 아직 못 만든 경우 대비).
function lensDailySettleEstimate(ss, rows){
  try{
    const s = _dailySettleSheet(ss);
    _clearSheetFilter(s);
    const map = _dsettleOrderMap(s);
    const now = new Date().toLocaleString('ko-KR');
    let added=0, updated=0, skipped=0;
    (rows||[]).forEach(r=>{
      const key = String(r.orderNo||'').trim();
      if(!key){ skipped++; return; }
      const m = map[key];
      if(m){
        if(m.status === '확정'){ skipped++; return; }   // 실측 정산 데이터 보존
        const row = m.row;
        // ★ v1.9.6: 예전 확장 버그(priceKrw를 엔화 열에 그대로 저장)로 F열(표시결제금액)이
        //   원화 크기로 잘못 박혀 있던 '가주문' 행을, 확장이 이제 올바른 엔화(r.displayAmt)를
        //   보내주므로 여기서 같이 고쳐 쓴다. '확정'행은 위에서 이미 skip되어 실측 보존됨.
        if(+r.displayAmt>0) _setCell(s,row,6,+r.displayAmt);
        if(r.itemCode) _setCell(s,row,DSETTLE_COL_CODE,String(r.itemCode));
        _setCell(s,row,DSETTLE_COL_COST  ,+r.costKrw||0);
        _setCell(s,row,DSETTLE_COL_MARGIN,+r.marginKrw||0);
        updated++;
      } else {
        s.appendRow([ r.buyDate||'', key, r.goodsName||'', +r.qty||0, r.option||'',
          +r.displayAmt||0, '', '', '', '', '', '가주문', '', '', String(r.itemCode||''),
          +r.costKrw||0, +r.marginKrw||0, now ]);
        map[key] = { row:s.getLastRow(), display:+r.displayAmt||0, status:'가주문' };
        added++;
      }
    });
    return { ok:true, added, updated, skipped };
  }catch(e){ return { ok:false, error:'일일정산 추정치 저장 실패: '+e.message }; }
}

// ── 2단계: 정산CSV 대조 확정 ──
//   rows[i] = { orderNo, settleAmt, sellerDiscount, qoo10Discount, realFee, settleDate, errorYen, shipFee, costKrw, marginKrw }
//   (계산값은 확장이 QM 정본으로 산출해 전달)
function lensDailySettleReconcile(ss, rows){
  try{
    const s = _dailySettleSheet(ss);
    _clearSheetFilter(s);
    const map = _dsettleOrderMap(s);
    let confirmed=0; const unmatched=[];
    (rows||[]).forEach(r=>{
      const key = String(r.orderNo||'').trim();
      if(!key) return;
      const m = map[key];
      if(!m){ unmatched.push(key); return; }   // 가주문에 없는 정산건 → 별도 보고
      const row = m.row;
      const errorYen = (+m.display||0) - (+r.productPay||0);   // 오차 = 표시결제금액(1단계) − CSV 상품결제금
      _setCell(s,row,7 ,+r.settleAmt||0);       // G 실정산금액
      _setCell(s,row,8 ,+r.sellerDiscount||0);  // H 판매자할인
      _setCell(s,row,9 ,+r.qoo10Discount||0);   // I Qoo10할인
      _setCell(s,row,10,+r.realFee||0);         // J 실수수료
      _setCell(s,row,11,r.settleDate||'');      // K 정산일자
      _setCell(s,row,12,'확정');                 // L 상태
      _setCell(s,row,13,errorYen);              // M 오차 (표시가 vs 상품결제금 불일치)
      _setCell(s,row,14,+r.shipFee||0);         // N 배송비(배대지¥ 참고)
      if(r.itemCode) _setCell(s,row,DSETTLE_COL_CODE,String(r.itemCode));   // O 상품코드(있을 때만 — 기존 값 지우지 않음)
      _setCell(s,row,DSETTLE_COL_COST  ,+r.costKrw||0);     // P 구입원가(₩)
      _setCell(s,row,DSETTLE_COL_MARGIN,+r.marginKrw||0);   // Q 마진(₩)
      confirmed++;
    });
    return { ok:true, confirmed, unmatched };
  }catch(e){ return { ok:false, error:'일일정산 대조 실패: '+e.message }; }
}

// ── 과거 CSV 소급 (건A): 미존재=확정 삽입 / 기존 가주문=확정 갱신 / 이미 확정=스킵 ──
//   rows[i] = { orderNo, buyDate, goodsName, qty, option, settleAmt, sellerDiscount,
//               qoo10Discount, realFee, settleDate, productPay, shipFee, costKrw, marginKrw, marginNA }
//   상품 미매칭/소싱가 없음(marginNA=true) → 구입원가·마진 컬럼에 '마진계산불가' 문자열(조용한 스킵 없음)
function lensDailySettleBackfill(ss, rows){
  try{
    const s = _dailySettleSheet(ss);
    _clearSheetFilter(s);   // ★ 대량쓰기 전 필터 해제
    const map = _dsettleOrderMap(s);
    const now = new Date().toLocaleString('ko-KR');
    let inserted=0, confirmed=0, skipped=0, marginNA=0;
    const inserts = [];
    (rows||[]).forEach(r=>{
      const key = String(r.orderNo||'').trim();
      if(!key) return;
      const na = !!r.marginNA;
      if(na) marginNA++;
      const costCell   = na ? '마진계산불가' : (+r.costKrw||0);
      const marginCell = na ? '마진계산불가' : (+r.marginKrw||0);
      const m = map[key];
      if(m){
        if(m.status === '확정'){ skipped++; return; }   // 이미 확정 → 스킵
        // 기존 가주문 → 확정 갱신 (오차 = 시트 표시결제금액 − CSV 상품결제금)
        const row = m.row, errorYen = (+m.display||0) - (+r.productPay||0);
        _setCell(s,row,7 ,+r.settleAmt||0);      _setCell(s,row,8 ,+r.sellerDiscount||0);
        _setCell(s,row,9 ,+r.qoo10Discount||0);  _setCell(s,row,10,+r.realFee||0);
        _setCell(s,row,11,r.settleDate||'');     _setCell(s,row,12,'확정');
        _setCell(s,row,13,errorYen);             _setCell(s,row,14,+r.shipFee||0);
        if(r.itemCode) _setCell(s,row,DSETTLE_COL_CODE,String(r.itemCode));
        _setCell(s,row,DSETTLE_COL_COST,costCell);
        _setCell(s,row,DSETTLE_COL_MARGIN,marginCell);
        confirmed++;
      } else {
        // 미존재 → 신규 확정 삽입 (표시결제금액=상품결제금 → 오차 0)
        inserts.push([ r.buyDate||'', key, r.goodsName||'', +r.qty||0, r.option||'',
          +r.productPay||0, +r.settleAmt||0, +r.sellerDiscount||0, +r.qoo10Discount||0,
          +r.realFee||0, r.settleDate||'', '확정', 0, +r.shipFee||0,
          String(r.itemCode||''), costCell, marginCell, now ]);
        map[key] = { row:-1, display:+r.productPay||0, status:'확정' };   // 같은 CSV 내 중복 방지
        inserted++;
      }
    });
    if(inserts.length){   // ★ 삽입은 setValues 1회 배치 (append 루프 N+1 회피)
      s.getRange(s.getLastRow()+1, 1, inserts.length, DSETTLE_HEADERS.length).setValues(inserts);
    }
    return { ok:true, inserted, confirmed, skipped, marginNA };
  }catch(e){ return { ok:false, error:'소급 채우기 실패: '+e.message }; }
}

// ── 년/월 정산액 조회 (건B): 정산일자 기준, 상태='확정'만 집계 ──
//   year만 → 월별 12개 + yearTotal / year+month → 일별 + monthTotal
//   avgMarginRate = 총마진₩ / 총구입원가₩ × 100 (금액 가중, 단순 산술평균 아님)
//   일/월/년 전부 같은 acc()/fin()을 통과한다 — 마진율 정의를 두 벌로 만들지 말 것.
//   totalCostKrw = 원가를 아는 행만 누적. 0이면 '마진계산불가'(실제 0% 아님) → UI가 '—'로 구분 표시.
function lensDailySettleSummary(ss, year, month){
  try{
    const s = _dailySettleSheet(ss);
    const last = s.getLastRow();
    const vals = last >= 2 ? s.getRange(2,1,last-1,DSETTLE_HEADERS.length).getValues() : [];
    const Y = +year, M = month ? +month : 0;
    const parseDate = v => {
      if(v instanceof Date) return v;
      const m = String(v||'').match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
      return m ? new Date(+m[1], +m[2]-1, +m[3]) : null;
    };
    const num = v => (typeof v === 'number' && isFinite(v)) ? v : (v!=='' && isFinite(+v) ? +v : null);
    const acc = () => ({ orderCount:0, totalSettleJpy:0, totalDiscountJpy:0, totalFeeJpy:0, totalMarginKrw:0, _cost:0 });
    const fin = a => ({ orderCount:a.orderCount, totalSettleJpy:a.totalSettleJpy, totalDiscountJpy:a.totalDiscountJpy,
      totalFeeJpy:a.totalFeeJpy, totalMarginKrw:a.totalMarginKrw, totalCostKrw:a._cost,
      avgMarginRate: a._cost>0 ? Math.round(a.totalMarginKrw/a._cost*1000)/10 : 0 });
    const add = (a, settle, sd, qd, fee, cost, margin) => {
      a.orderCount++; a.totalSettleJpy += settle; a.totalDiscountJpy += sd+qd; a.totalFeeJpy += fee; a.totalMarginKrw += (margin||0);
      if(cost!==null && margin!==null) a._cost += cost;
    };

    if(M){
      const dim = new Date(Y, M, 0).getDate();
      // 1-2: 일별도 월/년과 같은 acc()/fin() 경로 → 마진율 정의(금액 가중)가 한 곳에만 존재
      const days = []; for(let d=1; d<=dim; d++) days.push(Object.assign({day:d}, acc()));
      const tot = acc();
      vals.forEach(r=>{
        if(String(r[11]||'').trim() !== '확정') return;                // L 상태
        const dt = parseDate(r[10]); if(!dt || dt.getFullYear()!==Y || dt.getMonth()+1!==M) return;   // K 정산일자
        const settle=num(r[6])||0, sd=num(r[7])||0, qd=num(r[8])||0, fee=num(r[9])||0, cost=num(r[DSETTLE_COL_COST-1]), margin=num(r[DSETTLE_COL_MARGIN-1]);
        add(days[dt.getDate()-1], settle, sd, qd, fee, cost, margin);
        add(tot, settle, sd, qd, fee, cost, margin);
      });
      return { ok:true, year:Y, month:M, days: days.map(d => Object.assign({day:d.day}, fin(d))), monthTotal: fin(tot) };
    } else {
      const months = []; for(let m=1;m<=12;m++) months.push(Object.assign({month:m}, acc()));
      const ytot = acc();
      vals.forEach(r=>{
        if(String(r[11]||'').trim() !== '확정') return;
        const dt = parseDate(r[10]); if(!dt || dt.getFullYear()!==Y) return;
        const settle=num(r[6])||0, sd=num(r[7])||0, qd=num(r[8])||0, fee=num(r[9])||0, cost=num(r[DSETTLE_COL_COST-1]), margin=num(r[DSETTLE_COL_MARGIN-1]);
        add(months[dt.getMonth()], settle, sd, qd, fee, cost, margin);
        add(ytot, settle, sd, qd, fee, cost, margin);
      });
      return { ok:true, year:Y, months: months.map(m => Object.assign({month:m.month}, fin(m))), yearTotal: fin(ytot) };
    }
  }catch(e){ return { ok:false, error:'정산 요약 실패: '+e.message }; }
}

/* ══ 1-1b: 마진계산불가 정리 ══════════════════════════════════════════════
   조회(NA_LIST) → 확장이 QM 정본으로 계산 → 기록(NA_APPLY).
   GAS는 여기서도 공식을 모른다 — 계산값은 확장이 넘겨준 것을 그대로 저장한다.
   불가원인 3종을 구분해 돌려준다(뭉뚱그리면 사용자가 뭘 입력해야 할지 알 수 없음):
     NO_CODE       상품코드 자체가 없음(1-1a 마이그레이션 전 행) → BACKFILL 재실행으로 채워야 함
     NOT_IN_ITEMS  코드는 있으나 Items에 없는 상품 → 소싱가+무게+배송사를 전부 받아야 함
     NO_SOURCE_PRICE Items엔 있으나 소싱가가 빈값 → 소싱가만 받으면 됨(무게·배송사는 시트 값 사용)
   ═════════════════════════════════════════════════════════════════════ */
function _dsettleItemsMap(ss){
  const it = ss.getSheetByName('📦 상품관리');
  const map = {};
  if(!it) return map;
  const last = it.getLastRow();
  if(last < 2) return map;
  // A=코드 G=소싱가 H=무게 J=배송사 → A..J 한 번에 읽어 N+1 회피
  it.getRange(2,1,last-1,10).getValues().forEach((r,i)=>{
    const code = String(r[0]||'').trim();
    if(code) map[code] = { row:i+2, sourcePrice:+r[6]||0, weight:+r[7]||0, carrier:String(r[9]||'').trim() };
  });
  return map;
}
function lensDsettleNaList(ss){
  try{
    const s = _dailySettleSheet(ss);
    const last = s.getLastRow();
    if(last < 2) return { ok:true, items:[], counts:{} };
    const vals = s.getRange(2,1,last-1,DSETTLE_HEADERS.length).getValues();
    const imap = _dsettleItemsMap(ss);
    const items = [], counts = { NO_CODE:0, NOT_IN_ITEMS:0, NO_SOURCE_PRICE:0 };
    vals.forEach((r,i)=>{
      if(String(r[DSETTLE_COL_COST-1]||'').trim() !== '마진계산불가') return;
      const code = String(r[DSETTLE_COL_CODE-1]||'').trim();
      const hit  = code ? imap[code] : null;
      let cause;
      if(!code)                    cause = 'NO_CODE';
      else if(!hit)                cause = 'NOT_IN_ITEMS';
      else if(!(hit.sourcePrice>0))cause = 'NO_SOURCE_PRICE';
      else                         cause = 'NO_SOURCE_PRICE';   // Items엔 값이 생겼는데 시트가 안 고쳐진 경우도 여기로(재계산하면 풀림)
      counts[cause]++;
      items.push({
        row: i+2, orderNo: String(r[1]||'').trim(), goodsName: String(r[2]||''),
        qty: +r[3]||0, option: String(r[4]||''), settleAmt: +r[6]||0,
        settleDate: (r[10] instanceof Date) ? Utilities.formatDate(r[10], 'Asia/Seoul', 'yyyy-MM-dd') : String(r[10]||''),
        itemCode: code, cause,
        known: hit ? { sourcePrice:hit.sourcePrice, weight:hit.weight, carrier:hit.carrier } : null,
      });
    });
    return { ok:true, items, counts };
  }catch(e){ return { ok:false, error:'마진계산불가 조회 실패: '+e.message }; }
}
// rows[i] = { row, orderNo, costKrw, marginKrw, itemCode?, sourcePriceKrw?, weightKg?, carrier? }
//   costKrw/marginKrw = 확장이 QM으로 산출한 값. sourcePriceKrw가 있으면 Items G열에도 반영.
function lensDsettleNaApply(ss, rows){
  try{
    const s = _dailySettleSheet(ss);
    _clearSheetFilter(s);
    const it = ss.getSheetByName('📦 상품관리');
    const imap = _dsettleItemsMap(ss);
    let updated=0, itemsUpdated=0; const mismatched=[], itemsMissing=[];
    (rows||[]).forEach(r=>{
      const row = +r.row||0;
      if(row < 2) return;
      // ★ 행 대조: 조회 이후 시트가 바뀌었으면 엉뚱한 행을 덮어쓴다. 주문번호가 다르면 건너뛴다.
      const actual = String(s.getRange(row,2).getValue()||'').trim();
      if(actual !== String(r.orderNo||'').trim()){ mismatched.push({row, expected:r.orderNo, actual}); return; }
      _setCell(s,row,DSETTLE_COL_COST  ,+r.costKrw||0);
      _setCell(s,row,DSETTLE_COL_MARGIN,+r.marginKrw||0);
      if(r.itemCode) _setCell(s,row,DSETTLE_COL_CODE,String(r.itemCode));
      updated++;
      // Items 반영 — 있는 상품만. 없는 상품을 새로 만들지는 않는다(Items 신규등록은 별도 경로).
      const code = String(r.itemCode||'').trim(), sp = +r.sourcePriceKrw||0;
      if(code && sp>0 && it){
        const hit = imap[code];
        if(hit){
          it.getRange(hit.row,7).setValue(sp);                                  // G 소싱가
          if(+r.weightKg>0) it.getRange(hit.row,8).setValue(+r.weightKg);       // H 무게
          if(r.carrier)     it.getRange(hit.row,10).setValue(String(r.carrier));// J 배송사
          it.getRange(hit.row,25).setValue(new Date().toLocaleString('ko-KR')); // Y 갱신시각
          itemsUpdated++;
        } else if(itemsMissing.indexOf(code)===-1){ itemsMissing.push(code); }
      }
    });
    return { ok:true, updated, itemsUpdated, mismatched, itemsMissing };
  }catch(e){ return { ok:false, error:'마진계산불가 반영 실패: '+e.message }; }
}

// ── 세금계산서 ──
function lensTaxLoad(ss) {
  try {
    const s = _taxSheet(ss);
    const last = s.getLastRow();
    if (last < 2) return { ok:true, invoices: [] };
    const vals = s.getRange(2,1,last-1,10).getValues();
    const invoices = vals.filter(r=>r[0]).map(r=>({
      id:r[0], date: r[1] instanceof Date ? r[1].toISOString().slice(0,10):String(r[1]),
      month:r[2], vendor:r[3], type:r[4],
      supply:+r[5]||0, vat:+r[6]||0, total:+r[7]||0, item:r[8]||'', memo:r[9]||''
    }));
    return { ok:true, invoices };
  } catch (e) { return { ok:false, error:'세금계산서 로드 실패: '+e.message }; }
}
function lensTaxSave(ss, inv) {
  try {
    const s = _taxSheet(ss);
    const id = inv.id || ('TAX'+Date.now());
    const month = (inv.date||'').slice(0,7);
    const supply = +inv.supply||0;
    const vat = inv.vat!=null ? +inv.vat : Math.round(supply*0.1);
    const total = inv.total!=null ? +inv.total : supply+vat;
    const row = [id, inv.date||'', month, inv.vendor||'', inv.type||'배송대행',
                 supply, vat, total, inv.item||'', inv.memo||''];
    // 기존 ID 있으면 업데이트
    const last = s.getLastRow();
    let found = 0;
    if (last>1) {
      const ids = s.getRange(2,1,last-1,1).getValues();
      ids.forEach((v,i)=>{ if(String(v[0])===String(id)) found=i+2; });
    }
    if (found) s.getRange(found,1,1,10).setValues([row]);
    else s.appendRow(row);
    return { ok:true, id };
  } catch (e) { return { ok:false, error:'세금계산서 저장 실패: '+e.message }; }
}
function lensTaxDelete(ss, id) {
  try {
    const s = _taxSheet(ss);
    const last = s.getLastRow();
    if (last<2) return { ok:true };
    const ids = s.getRange(2,1,last-1,1).getValues();
    for (let i=0;i<ids.length;i++){
      if (String(ids[i][0])===String(id)) { s.deleteRow(i+2); return { ok:true, deleted:id }; }
    }
    return { ok:true, deleted:null };
  } catch (e) { return { ok:false, error:'삭제 실패: '+e.message }; }
}


/* ════════════════════════════════════════════════════════
   정산 시트 수동 초기화 (GAS 편집기에서 직접 실행용)
   → script.google.com 에서 이 함수 선택 후 ▶ 실행
   ════════════════════════════════════════════════════════ */
function 정산시트_생성() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  _taxSheet(ss);          // 🧾 세금계산서
  _agencyRateSheet(ss);   // 📋 대행요율 (기본 요율 포함)
  Logger.log('✅ 정산 시트 2개 생성 완료: 🧾 세금계산서, 📋 대행요율 (💰 주문정산은 일일정산으로 통합됨)');
  return '정산 시트 2개 생성 완료';
}

// ★ v1.9.3: 구 "💰 주문정산" 이관용 수동 실행 래퍼 — script.google.com에서 이 함수 선택 후 ▶ 실행
//   (또는 LENS_MIGRATE_SETTLE_TO_DAILY 액션). 재배포 후 딱 한 번만 돌리면 된다. 멱등적이라
//   여러 번 실행해도 이미 옮겨진 행은 건드리지 않는다(주문번호로 매칭).
function 주문정산_일일정산으로_이관() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const r = lensMigrateSettleToDaily(ss);
  Logger.log(JSON.stringify(r));
  return r;
}

/* ════════════════════════════════════════════════════════
   ★ v1.9.2: 시트 탭 이름을 한글로 변경 (1회성 마이그레이션)
   → script.google.com 에서 이 함수 선택 후 ▶ 실행 (또는 LENS_RENAME_SHEETS_KO 액션)

   ⚠️ setName()만 호출한다 — 셀 내용·수식·서식은 전혀 안 건드린다. 데이터 손실 위험 없음.
   ⚠️ lensInitSheets()에 넣지 않은 이유: lensInitSheets는 Config를 clear()하고 기본값으로
      재작성한다(기존 관행) — 이름만 바꾸려는 작업에 그 부작용을 끼워 넣으면 안 된다.
   ★ 멱등적: 이미 새 이름이거나 옛 이름 시트가 없으면 조용히 건너뛴다. 여러 번 실행해도 안전.
   ★ 반드시 GAS 재배포(v1.9.2) 후에 실행할 것 — 그래야 이후 코드가 새 이름으로 찾는다.
   ════════════════════════════════════════════════════════ */
var SHEET_NAME_MIGRATIONS_KO = [
  ['QSM_Lens_Items',       '📦 상품관리'],
  ['QSM_Lens_Config',      '⚙️ 설정'],
  ['QSM_Lens_ShipRates',   '🚚 배송비요율'],
  ['QSM_Lens_Bundles',     '🎁 기획세트'],
  ['QSM_Lens_Keywords',    '🔑 키워드'],
  ['QSM_Lens_Settle',      '💰 주문정산'],
  ['QSM_Lens_Tax',         '🧾 세금계산서'],
  ['QSM_Lens_AgencyRate',  '📋 대행요율'],
];
function lensRenameSheetsKorean(ss) {
  const renamed = [], skipped = [];
  SHEET_NAME_MIGRATIONS_KO.forEach(([oldName, newName]) => {
    try {
      const already = ss.getSheetByName(newName);
      if (already) { skipped.push(newName + '(이미 완료)'); return; }
      const old = ss.getSheetByName(oldName);
      if (!old) { skipped.push(oldName + '(시트 없음)'); return; }
      old.setName(newName);
      renamed.push(oldName + ' → ' + newName);
    } catch (e) { skipped.push(oldName + '(실패: ' + e.message + ')'); }
  });
  return { ok: true, renamed, skipped };
}
function 시트이름_한글로_변경() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const r = lensRenameSheetsKorean(ss);
  Logger.log('✅ 이름 변경: ' + JSON.stringify(r.renamed));
  Logger.log('⏭️ 건너뜀: ' + JSON.stringify(r.skipped));
  return r;
}
