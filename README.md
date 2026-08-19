# Qooto Unified — 큐텐재팬(Qoo10 Japan) 셀러 자동화 크롬 확장

한국 쇼핑몰(올리브영·쿠팡·무신사·다이소·네이버 등) 상품을 스캔 → AI로 일본어 상세페이지 생성 →
큐텐재팬 QSM에 등록하고, 판매·정산·주문관리까지 한 확장에서 처리합니다.

> **⚠️ 이 저장소에는 어떠한 비밀값도 들어있지 않습니다.**
> 봇 토큰·웹앱 URL·스프레드시트 ID는 모두 Apps Script **스크립트 속성**에서 읽습니다.
> 소스에 하드코딩하지 마세요(아래 [설정](#설정) 참고).

---

## 구성

| 영역 | 설명 |
|---|---|
| **큐토** | 상품 스캔, AI 상세페이지 생성, 마진 계산, QSM 등록/주문관리 |
| **큐렌즈** | 판매 분석 대시보드, 정산 추적, CSV 손익 분석, 재고/가격 시트 동기화 |
| **GAS 백엔드** | 확장과 Google 스프레드시트를 잇는 웹앱 (Apps Script) |

## 파일 구조

```
manifest.json               Chrome 확장 (Manifest V3)
common/
  margin.js                 ★ 마진 계산 정본 (QM) — 총원가·판매가 역산·행사가
  ship_rates.js             ★ 배대지 요율표 163행 (QS) — 배송사 정규화 포함
  ship_config.js            시트 정본 설정 캐시 (QC) — 환율·수수료율·유류할증
popup/
  popup.html / popup.js     메인 UI + 전체 로직 (팝업·사이드패널 공용)
sidepanel.html              사이드패널 — popup.js를 공유하지만 마크업은 별개 파일
background/service_worker.js  QSM API 호출, CORS 우회, Drive 업로드
content/scanner.js          소싱처 페이지 스캔 (콘텐츠 스크립트)
qlens/
  item_manager.html / .js   상품관리(분석뷰어) — 가격·배송비 QSM 반영
  dashboard.js              판매·정산 대시보드
  shop_diagnosis.js         샵 진단
pages/                      설정 · 등록완료 · QSM 애널리틱스
data/                       브랜드 목록, 카테고리, 일본어 키워드 사전
QSM_Lens_GAS_*.gs           GAS 백엔드 본체 (시트 읽기/쓰기·마진 수식)
telegram.gs                 텔레그램 주문 알림
mobile.gs                   큐토 모바일(PWA) 백엔드
```

### 계산 정본 원칙

마진·요율 계산은 **`common/` 아래 한 곳**에만 둡니다. 과거 `item_manager.js`에 요율표 사본이
따로 존재해 공식표와 어긋난 적이 있어(배대지 1/4 과소계상), 사본 생성을 금지합니다.

단 **GAS는 스크립트 import가 불가**해 `.gs` 안에 같은 로직의 사본을 둡니다.
→ **한쪽만 고치면 즉시 어긋나므로 반드시 양쪽을 동시에 수정해야 합니다.**

---

## 설정

### 1. 확장 설치
`chrome://extensions` → 개발자 모드 → "압축해제된 확장 프로그램을 로드" → 이 폴더 선택

### 2. GAS 백엔드 배포
1. [Apps Script](https://script.google.com) 새 프로젝트 생성
2. `QSM_Lens_GAS_*.gs`, `telegram.gs`, `mobile.gs` 붙여넣기
3. **⚙️ 프로젝트 설정 → 스크립트 속성**에 아래 추가

   | 속성 | 값 | 필수 |
   |---|---|:--:|
   | `SHEET_ID` | 상품관리 스프레드시트 ID | ✅ |
   | `GAS_WEB_APP_URL` | 배포된 웹앱 `/exec` URL | 텔레그램 사용 시 |
   | `TELEGRAM_BOT_TOKEN` | BotFather 발급 토큰 | 텔레그램 사용 시 |

4. **배포 → 새 배포 → 웹 앱** / 액세스 권한 **모든 사용자**
5. 확장 설정 화면에 배포된 `/exec` URL 입력

> 💡 코드 수정 후에는 **배포 관리 → 기존 배포 편집 → 새 버전**으로 배포하세요.
> "새 배포"를 쓰면 URL이 바뀌어 확장과 연결이 끊깁니다.

### 3. API 키 (선택)
설정 화면에서 입력하며 `chrome.storage`에 암호화 저장됩니다 — 소스에 넣지 마세요.
Gemini / Groq / OpenRouter / Claude / ChatGPT / DeepL / imgBB / Remove.bg

---

## 개발 규칙

1. **인라인 script 금지** — CSP 정책상 외부 JS만 (`addEventListener`로 바인딩)
2. **`popup.html`과 `sidepanel.html`은 별개 파일** — UI 수정은 **양쪽 모두** 반영
3. JS 수정 후 `node --check <파일>` 로 문법 검증 (`.gs`는 `.js`로 복사 후 검사)
4. 모든 `chrome.*` 호출 뒤 `chrome.runtime.lastError` 확인
5. **"ok:true"를 실제 반영으로 믿지 말 것** — QSM API가 성공을 반환하고도 값을 무시하는
   사례가 실측 확인됨. 가격처럼 돈과 직결된 필드는 쓰기 후 재조회로 검증
   (`_pushPriceToQsm` / `_verifyQsmPrice` 패턴 참고)
6. 마진·계산식 변경은 **실제 정산 CSV로 검증 후** 반영

## 기술 스택

Vanilla JS · Chrome Extension Manifest V3 · Google Apps Script · Qoo10 QAPI

## 라이선스

개인 프로젝트 — 자유롭게 참고하시되 무단 재배포는 삼가주세요.
