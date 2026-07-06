# QLens (큐렌즈) CHANGELOG — Qooto Unified

## Unreleased · `feature/ui-upgrade-v2` — 마우스 인터랙션 & 외부 UI (v1 위 브랜치)

### 🎈 플로팅 미니 스캐너 위젯 (`content/scanner.js` + `background/service_worker.js`)
- 소싱처(쿠팡/올리브영/무신사/다이소) 최상위 프레임 우측 하단에 고정(fixed) 둥근 버튼 주입 — `z-index:2147483647`, 호버 시 확대 + "스캐너 열기" 툴팁.
- 클릭 → `chrome.runtime.sendMessage({type:'OPEN_SIDE_PANEL'})` → background가 사용자 제스처 컨텍스트에서 `chrome.sidePanel.open({windowId})`(실패 시 tabId 폴백). 중복 주입/iframe 주입 방지.

### 🎁 드래그앤드롭 기획 세트 빌더 (`qlens/item_manager.html`/`item_manager.js`)
- 테이블 상단에 점선 테두리 **[🎁 기획 세트 조립 상자]** 드롭존 추가(그라데이션 배경, dragover 시 하이라이트).
- 상품 행 `draggable="true"` + `mainTbody` 이벤트 위임 `dragstart`(입력/버튼에서 시작 시 취소) → 드롭존 `dragover`(기본동작 방지)/`drop`.
- 드롭 시 상품이 A·B·C 라벨 칩으로 쌓임(브랜드·상품명·제거 ×). 2개 이상 → **[✨ 이 구성으로 AI 세트 생성하기]** 활성 → 기존 `buildSetDetailPrompt`+`showAiSetPromptModal` 재사용.

## Unreleased · `feature/ui-upgrade-v1` — UI 디벨롭 (main 보존 브랜치)

### 👯 1+1 세트(동일 상품 2개) 패스트트랙 (`popup.js`/`popup.html`/`sidepanel.html`)
- **3단 토글**: 스캔 탭 `[📦 단품 | 👯 1+1 세트 | 🎁 A+B 기획]` 라디오형. `_scanBundleType`에 `'1plus1'` 상태 추가, `_setScanType` 3-way 하이라이트.
- **논스톱 스캔**: 1+1 모드는 카트/컨펌 없이 1회 스캔 → `_finish1plus1Fasttrack()`가 콤보 엔진 extras에 **자기 자신(A==B)** 1개 주입 → `applyComboCost/Weight`로 **구입가·무게 자동 ×2** → 즉시 상세&디자인 탭 인계. 콤보 title은 `mode==='1plus1'`이면 `"[상품명] 1+1 세트/1+1セット"`로 표기.
- **상세 AI 분기**: `_generateAIHtml`에서 1+1이면 시너지 대신 **가성비·나눠쓰기·쟁여두기·대용량** 강조 전용 프롬프트.
- **최종 상품명 분기**: `generateComboJaTitle`에서 1+1이면 `[1+1 超特価/大容量 후킹멘트]+[정확한 상품명]+[키워드]` 100자 공식.
- **시트 기록**: 1+1도 `itemType:'bundle'`(Z열=기획)로 기록, 세부는 `기획_단품`=`'1+1세트'`.

### 📋 Ctrl+V 클립보드 이미지 붙여넣기 (`popup.js`)
- `document` paste 리스너 — 상세 결과창(`aiHtmlResult`)이 보일 때 클립보드 이미지를 `getAsFile()`→`FileReader`(DataURL)→기존 업로드 파이프라인(`_processAiImageFile`)으로 삽입. 텍스트 입력창 포커스 시 제외. 성공 토스트 `✅ 클립보드 이미지가 추가되었습니다`.

### UI 디벨롭 1단계

### ① 마진율 시각화 스택 바 (등록 탭 · `popup.html`/`sidepanel.html`/`popup.js`)
- 마진 카드(mc4) 하단에 1줄 가로 스택 바 `#marginBarWrap` 추가 — **[매입가(회색)]+[배송·포장(파랑)]+[Qoo10 수수료(노랑)]+[순이익(초록/적자 빨강)]**.
- `renderMarginBar(r)`가 `setCard4`(구입가기준 카드1) 렌더 시마다 구역별 너비(%)·`title` 툴팁(원화 금액) 갱신. 매출 대비 비율 정규화(적자도 안전 표시).

### ④ AI 다이렉트 API 렌더링 (상세 프롬프트 모달 · `item_manager.js`)
- `showAiSetPromptModal`에 [📋 프롬프트 복사하기] 옆 **[✨ AI로 바로 생성하기(API)]** 버튼 + 결과창(`#aiSetResultWrap`) 추가.
- 통신 뼈대 `_callAiDirect(prompt)` — 설정 `default_ai` 키로 Claude/ChatGPT/Gemini 즉시 호출(popup.js `callAI` 엔드포인트/모델 규약 미러링). 로딩 상태·에러·글자수·결과 복사 UI 포함.


## Qooto Unified v5.10.0 — 2026-07-06 · 🎁 기획상품(Bundle) 연속 스캔 파이프라인

> 스캔 단계에서 장바구니처럼 A·B·C를 연속으로 담아 하나의 기획 세트로 병합 → 등록/상세/상품명까지 AI 자동화.

### ① 연속 스캔 카트 (`popup.js`) — 팝업 닫혀도 유지
- `chrome.storage.local`의 **`tempBundleCart`** 배열. 🎁 기획 토글 ON에서 스캔할 때마다 상품을 담고, `confirm()`으로 "추가 스캔? / 종료"를 물음. 재오픈 시 카트 감지 → 스캔 버튼이 "🎁 [N번째] 추가 스캔하기"로.
- **종료 시 병합** — 카트를 기존 콤보 엔진(`S.bundle.combo`)에 주입(A=메인, B·C=extras) → 상세&디자인 탭 이동 → 카트 비움.
- **풀스펙 보강** — `_extractProductFeatTxt`로 B/C 상품의 **주요 성분·카테고리·피부타입·용량·사용시점·특장점**을 extras에 담아 AI 시너지 카피 재료로 사용.

### ② 등록 탭 단품/기획 바인딩 분기 (`popup.js` — `updateRegProductSummary`)
- 기획이면 **합성 상품명(A + B 세트)**, **A·B 분할 썸네일**, **합산 구입가(N종 합산)**, **합산 무게** 표시.
- `costPrice` 입력란 = 합산 총액(`_syncComboCostInput`), `calcPrices`의 콤보 재합산 제거로 **이중합산 방지**.

### ③ 상세페이지 AI 빌더 분기 (`popup.js` — `_generateAIHtml`)
- 기획이면 역할="Qoo10 JP 뷰티 카피라이터 + 시너지 세트", `[세트 구성]`에 A·B·C 풀스펙 주입, 각 구성품 역할·결합 시너지 섹션 필수.
- **메인 배너 = 컨셉 타이틀 강제**(개별 상품명 단독 노출 금지).

### ④ 기획 전용 최종 일본어 상품명 + 키워드 AI 생성 (`popup.js` — `generateComboJaTitle`)
- 등록 탭 [🎁 AI 세트명 생성] 버튼(기획일 때만 노출, 팝업·사이드패널 양쪽). 공식=**[후킹멘트]+[브랜드·A·B명]+[유입 키워드 2~3]**, **JS `slice(0,100)` 100자 방어**.
- AI가 **유입 키워드 10개**를 함께 출력 → `[외부 유입 검색 키워드]`(`q10FinalTitleInput`)에 쉼표 구분 자동 바인딩 + `S.product._seoKeywords` 저장.


## Qooto Unified v5.9.0 — 2026-07-05 · ✨ 기획 세트 파이프라인 (스캐너 분류 + 상품관리 AI 프롬프트)

> **분업화(시나리오 2)** — 스캐너는 단품/기획 **분류만**, AI 상세 프롬프트는 여러 상품 시너지가 필요하므로 **상품관리 화면**에서 담당.

### ① 스캐너 — [📦 단품 / 🎁 기획] 토글 + 시트 플래그 (`popup/popup.js` · `popup.html` · `sidepanel.html`)
- 스캔 패널 상단에 **[📦 단품 / 🎁 기획(세트)] 토글**(기본 단품, `_scanBundleType`/`_setScanType`). *(스캐너 내 AI 프롬프트 버튼·모달은 제외 — 개별 상품 정보만 알아 시너지 카피 불가.)*
- **시트 저장 플래그** — `syncToSpreadsheet` payload에 **`itemType: 'single'|'bundle'`** 추가 + `기획_단품`을 토글값('기획세트'/'단품')으로 기록. → GAS `_handleQ10ToLensItems`가 **이미** `data.itemType`을 읽어 **Z열(상품종류)에 '기획'/'단품' 기록**(기존 로직, **GAS 수정 불필요**). item_manager도 Z열을 그대로 역매핑.

### ② 상품관리 — 다중 상품 AI 기획 세트 프롬프트 (`qlens/item_manager.js` · `item_manager.html`)
- 툴바(📦 기획 전환 옆)에 **[✨ AI 기획 세트 상세생성]** 버튼. **체크박스 2개 이상 선택 시 활성화**(`updateBulkBar` `n>=2`).
- **`buildSetDetailPrompt(items)`** — 선택 상품들의 한국어명/일본어명/브랜드/소싱처/소싱가(₩)/현재판매가(¥)/URL을 구성품 A·B·C…로 합쳐 마스터 프롬프트 생성. 필수 5구조: ①후킹 메인카피 ②세트 시너지(A+B) ③솔직한 단점 고지·상호 보완 방어 ④구성품별 핵심 스펙 ⑤아침/밤 스킨케어 루틴. 역할=Qoo10 JP 뷰티/라이프 수석 카피라이터, 출력=일본어.
- **`showAiSetPromptModal`** — 중앙 모달 + textarea(`.value` 주입, XSS 안전) + **[📋 복사하기]**(`clipboard.writeText`, execCommand 폴백) + 미리캔버스 안내. ESC·배경클릭·✕ 닫기.
- ⚠️ **API 직접 연동 전 단계** — 프롬프트를 ChatGPT Pro/Claude Pro에 수동 붙여넣는 방식. (CSP 준수: 인라인 onclick 없음 / 팝업·사이드패널 양쪽 반영)

---

## Qooto Unified v5.8.0 — 2026-07-02 · 재고 안전장치 + 주문조회 "0건" 버그 수정

### 🛡️ 재고 업데이트 철벽 방어 (`item_manager.js` — `setPriceAndQty`)
- `skipBlocked` 옵션 신설. **대량 시트 동기화(QSM 가격/재고 푸시) 시** 품절/단종/판매중지 상품은 재고·가격 API를 아예 **태우지 않고 스킵**.
  - 차단 조건: `S3(단종)` / `S1(판매중지·품절대기)` / `S2 & 재고 0(품절)`. **정상 '판매중(S2, 재고>0)'만 통과.**
  - 스킵 로그: `[Inventory Skip] ItemCode: {code} - 상태({품절/단종/판매중지})로 인해 재고 수정 제외`.
  - 결과 토스트/로그에 스킵 건수 표기.
- ⚠️ **품절 처리·재입고 같은 '의도적 단일 조작'은 `skipBlocked` 없이 호출**하므로 영향 없음 (재입고는 거래가능 전환 후 수량 세팅이라 정상 동작). 안전장치는 대량 동기화 경로에만 opt-in.

### 🐞 주문관리 "조회된 주문 내역이 없습니다" 버그 수정 (`popup.js` — `mirrorQsmOrders`)
- 기존 `ShippingStat` **1·2만** 조회 → 배송요청/배송준비 건 누락으로 "0건" 표시되던 문제.
- **상태 1·2·3 전부 `Promise.all` 병렬 조회**로 확장 (1=신규주문 / 2=배송요청 / 3=배송준비). 중복은 OrderNo로 제거.
- 상태 매핑·UI 게이팅 재정렬: **[배송준비 전환]**(발송예정일)은 **배송요청(2)** 행에, **[발송 처리]**(택배사·송장)는 **배송준비(3)** 행에만 노출.
- ⚠️ 이전 v5.6 노트의 "3=발송완료 제외"를 **본 릴리즈에서 반전**(3=배송준비로 취급). 라이브 3건 대조로 검증 필요.

---

## Qooto Unified v5.7.0 — 2026-07-02 · 발송 2단계 원스톱 (예정일 → 송장 처리)

> 통합 확장 `5.6.0 → 5.7.0`. 주문관리 탭에서 **발주부터 최종 발송까지 한 화면**에서 처리.

### 🚚 주문관리 '발송 처리' 컬럼 — 상태별 2단계 워크플로 (`popup.js`)
- **1단계 · 신규(`_stat==='1'`)** → `<input type="date">` + **[배송준비 전환]** 버튼.
  클릭 → `yyyyMMdd` 변환 → confirm → **`ShippingBasic.SetSellerCheckYN_V2`**(`OrderNo`, `EstShipDt`) → 배송준비 전환.
- **2단계 · 배송준비(`_stat==='2'`)** → **택배사** 입력 + **송장번호** 입력 + **[발송 처리]** 버튼.
  클릭 → confirm → **`ShippingBasic.SetSendingInfo`**(`OrderNo`, `ShippingCorp`, `TrackingNo`) → 발송 완료 처리.
- 두 버튼 모두 **이벤트 위임**(컨테이너 1회 부착)으로 재렌더에도 유실 없음. 성공 시 목록 자동 새로고침 → 상태 갱신.
- 라이브 주문 변경이라 각 단계 **confirm() 방어**. 기존 QAPI 인증키 로직(`_qsmCall`) 그대로 활용.

> ⚠️ `SetSendingInfo`의 파라미터명(`ShippingCorp`/`TrackingNo`)은 사장님 지시 기준. 큐텐 응답이 파라미터 오류(-10001 등)를 내면 실제 QSM 스펙에 맞춰 필드명(예: `DeliveryCorp`/`ShippingCorpCd`) 조정 필요.

---

## Qooto Unified v5.6.0 — 2026-07-01 · 주문관리 원스톱 + UI 3단 개편 (세션 종합)

> 통합 확장 버전 `5.0.0 → 5.6.0` (manifest). 이번 세션 전체 변경 종합.

### 📦 주문관리 탭 고도화 (`popup.js` — 팝업/사이드패널 공용)
- **신규 주문 OS 알림** — `mirrorQsmOrders()`가 이전 대비 신규주문(`_stat==='1'`) 증가를 감지하면 `chrome.notifications`로 "🎉 신규 주문 도착!" OS 알림. *첫 로드는 기준선만 저장해 오알림 방지, 직전 카운트는 `_prevNewOrderCount`로 영속.*
- **소싱처 직결 링크** — 주문 조회 시 큐렌즈 시트를 1회 패치(`LENS_WEBHOOK_PROXY`)해 **ItemCode→sourceUrl 맵** 구성. 주문표에 `[🔗 발주가기]`(새창) 노출. 매칭 없으면 큐텐 상품페이지(`qoo10.jp/g/ItemCode`)로 폴백.
- **발송예정일 입력 + API 전송** — 신규/배송준비 행에 `<input type="date">` + `[적용]` 버튼. 클릭 → `confirm()` 후 **`ShippingBasic.SetSellerCheckYN_V2`**(`OrderNo`, `EstShipDt=yyyyMMdd`, v1.0)로 큐텐 서버 즉시 반영 → 주문이 '배송준비'로 전환 + 성공 토스트 + 목록 새로고침. *[적용]은 이벤트 위임으로 재렌더에도 유실 없음.*
- 발송완료(`ShippingStat='3'`) 조회 제외 유지, 상태 텍스트는 `_stat` 최우선.

### 🎨 UI 3대 그룹화 (`sidepanel.html` 주력 + `popup.html`)
- 상단 탭 3그룹 + 세로 구분선(`.tab-sep`): **①상품등록**(스캔·상세&디자인·등록) ｜ **②판매운영**(분석뷰어·주문관리) ｜ **③아이템발굴**(소싱·키워드).
- 잉여 탭 **[저장목록]·[상품수정] 제거** (분석뷰어와 중복, 패널 DOM/JS는 dormant 유지), QLens 뷰어 **'📦 상품 가격관리' 헤더 삭제**.

### (하위 큐렌즈 로직 — v1.9.32, 아래 상세)

## v1.9.32 — 2026-07-01 · 통합버전 UX 고도화 + 레거시 버그 일괄 수정

### ✨ 신규 (표준 소싱코드 · 데이터 보호)
- **표준 소싱코드 신설** — `generateSourceCode(brand, url)` 추가. URL을 파싱해 `[브랜드]_[플랫폼약어]_[상품ID]` 형태의 코드를 **새 전용 필드 `p.sourceCode`** 에 저장.
  - 플랫폼 약어: OY(올리브영)/CP(쿠팡)/NV(네이버)/MS(무신사)/KL(컬리)/DS(다이소)/11/GM/ETC.
  - ⚠️ **한국어 상품명(`p.sellerCode`)은 절대 미변경** — 덮어쓰기 요구를 별도 필드로 분리해 데이터 파괴 방지.
  - 소싱처 열에 소싱코드를 작은 모노 텍스트/툴팁으로 노출 (기존 레이아웃 유지).

### 🔌 배선 직결 (공회전 해결)
- `openUrlEditModal`(URL 수동입력) / `applyCsvImport`(CSV 병합) / `loadFromSheet`(시트 로드) 실행 시
  `sourceUrl`·`sourcePrice`를 뷰어에 **1순위 즉시 바인딩** + `sourceCode` 재생성 + `_dirty` 등록 + `renderTable()` 즉시 반영.
- 매칭 Primary Key는 항상 **ItemCode(`p.code`)** 유지 (합성코드는 표시·추적용, 매칭키 아님).

### 🐞 버그 수정
- **[Bug③] 시트 병합 후 마진 먹통** — 렌더가 `base = it.basePrice || calc(...)` 구조라 stale `basePrice`가 남으면 새 소싱가로 재계산되지 않던 문제.
  `loadFromSheet` 병합 루프에서 `sourcePrice > 0` 행의 `basePrice`를 **강제 재계산**(수동값 보존 위해 조건부) → 마진율 새로고침 없이 즉시 갱신. 추적 로그 `[Q10-Merge]` 추가.
- **[Bug④] 상세수정 버튼 이벤트 유실** — 재렌더 시 리스너가 날아가던 문제를 **이벤트 위임**(`tbody`에 1회 부착 + `_detailDelegBound` 가드)으로 해결. 정렬/필터 후에도 100% 동작.

### 🔄 상세수정 내부 직결 (통합버전)
- 외부 확장 `chrome.runtime.sendMessage(extId, ...)` + "확장 ID를 먼저 연결해주세요" 에러 **완전 폐기**.
- 대신 `q10PendingUpdate`를 `chrome.storage.local`에 스테이징 후,
  - iframe(분석뷰어 탭) → 부모(큐토) `applyPendingUpdateRequest()` **직접 호출** → 등록 탭 수정모드 즉시 진입.
  - 전체화면 독립 탭 → 요청만 저장, 큐토 팝업/사이드패널 열 때 자동 진입 (에러 없음).

### 🎨 UI 재편 (3대 그룹화)
- 상단 탭을 3개 논리 그룹 + 옅은 세로 구분선(`.tab-sep`)으로 재배치:
  - **① 상품 등록**: 스캔 · 상세&디자인 · 등록
  - **② 판매 운영**: 분석뷰어 · 주문관리
  - **③ 아이템 발굴**: 소싱 · 키워드
- 잉여 탭 **[저장목록]·[상품수정] 제거** (분석뷰어와 기능 중복). *패널 DOM·JS는 다른 참조 보호를 위해 dormant 유지, 탭 진입 경로만 제거.*
- QLens 뷰어 상단 **'📦 상품 가격관리' 헤더 텍스트 삭제** (중복 정리).
- sidepanel.html(주력 UI)·popup.html 양쪽 반영. *popup.html은 소싱 탭 미보유 → 3그룹은 키워드만.*

### 📝 참고
- CSV 가져오기 헤더 매칭은 이미 `_guessCol`+`_csvNorm` fuzzy 방식(`소싱가(원)` 등 괄호 헤더 정상 매핑, 값은 `parseInt(replace(/[^\d]/g,''))`)이라 별도 변경 없음.
- 통합 확장 실제 UI = 사이드패널(`manifest.side_panel.default_path = sidepanel.html`, `default_popup` 없음).
