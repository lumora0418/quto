# libs/ — 오프라인 배경 제거(누끼) 로컬 번들

MV3 CSP(원격 스크립트 차단)를 완전히 회피하기 위해, transformers.js와 RMBG-1.4 모델을
**외부 CDN이 아닌 확장 프로그램 내부(libs/)** 에서만 로드하도록 전환했습니다.
아래 파일들을 여기에 배치하면 `_removeImageBackground` → `removeBgViaLocalAI`가 완전 오프라인으로 동작합니다.

코드에서 참조하는 경로 (popup.js):
- 라이브러리   : `chrome.runtime.getURL('libs/transformers/transformers.min.js')` (ESM 동적 import)
- ONNX WASM    : `env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('libs/transformers/')`
- 로컬 모델    : `env.localModelPath = chrome.runtime.getURL('libs/models/')` → `libs/models/briaai/RMBG-1.4/**`

## 1) libs/transformers/  (라이브러리 + ONNX 런타임 WASM)

@huggingface/transformers@3.0.2 의 `dist/` 에서 아래 파일들을 복사:

```
libs/transformers/
├── transformers.min.js            # ESM 빌드 (import 대상)
├── ort-wasm-simd-threaded.wasm    # onnxruntime-web WASM (SIMD)
├── ort-wasm-simd-threaded.jsep.wasm   # (WebGPU/JSEP 사용 시)
└── ort-wasm-simd-threaded.mjs     # WASM 로더 glue (배포본에 포함된 것 그대로)
```

받는 방법(예시):
```bash
# npm 패키지에서 추출
npm pack @huggingface/transformers@3.0.2
tar -xzf huggingface-transformers-3.0.2.tgz
cp package/dist/transformers.min.js            libs/transformers/
cp package/dist/*.wasm                          libs/transformers/
cp package/dist/*.mjs                            libs/transformers/
```

> ⚠️ 반드시 **ESM(`transformers.min.js`)** 을 사용하세요. UMD는 `import()`로 로드되지 않습니다.
> `numThreads=1`로 강제하므로 SharedArrayBuffer/COOP·COEP 없이도 동작합니다.

## 2) libs/models/briaai/RMBG-1.4/  (모델 가중치 + 설정)

Hugging Face `briaai/RMBG-1.4` 저장소에서 아래 파일을 그대로 내려받아 배치:

```
libs/models/briaai/RMBG-1.4/
├── config.json
├── preprocessor_config.json
└── onnx/
    └── model.onnx            # (또는 model_quantized.onnx — dtype에 맞춰 배치)
```

받는 방법(예시):
```bash
git lfs install
git clone https://huggingface.co/briaai/RMBG-1.4 _rmbg_tmp
mkdir -p libs/models/briaai/RMBG-1.4/onnx
cp _rmbg_tmp/config.json _rmbg_tmp/preprocessor_config.json libs/models/briaai/RMBG-1.4/
cp _rmbg_tmp/onnx/model.onnx                                  libs/models/briaai/RMBG-1.4/onnx/
```

## 3) 검증

1. 위 파일 배치 후 확장 새로고침(chrome://extensions → 새로고침).
2. 스캔 → 썸네일 [✨ 누끼] 클릭.
3. DevTools 콘솔에 다음 로그가 순서대로 찍히면 정상:
   ```
   [Q10-Nuki][LocalAI] Loading local transformers.js module: chrome-extension://.../libs/transformers/transformers.min.js
   [Q10-Nuki][LocalAI] transformers.js ready. localModelPath=... wasmPaths=...
   [Q10-Nuki][LocalAI] Loading local model...
   [Q10-Nuki][LocalAI] Compute device: WASM (또는 WEBGPU)
   [Q10-Nuki][LocalAI] Processing image... (inference start)
   ```
4. `manifest.json` → `content_security_policy.extension_pages` 에 `wasm-unsafe-eval` 부여됨(WASM 구동 필수).

> 네트워크 탭에 jsdelivr/huggingface.co 로의 외부 요청이 **전혀 없어야** 합니다(완전 오프라인).

## 4) libs/xlsx.full.min.js — 🩺 샵 진단 xlsx 파싱 (SheetJS)

`qlens/shop_diagnosis.js`(사이드패널 "🩺 샵진단" 탭)가 업로드된 거래/트래픽/상품정보 엑셀을
브라우저 안에서만 파싱하는 데 쓴다. CDN(cdn.jsdelivr.net/npm/xlsx 등)은 MV3 CSP(`script-src 'self'`)에
막혀 로드가 안 되므로, npm 패키지에서 추출한 단일 파일을 여기 둔다.

```
libs/xlsx.full.min.js   # SheetJS(xlsx) 0.18.5 정식 배포본 dist/xlsx.full.min.js
```

받는 방법(예시):
```bash
npm pack xlsx@0.18.5   # 또는 npm install xlsx@0.18.5 후 node_modules/xlsx/dist/에서 추출
tar -xzf xlsx-0.18.5.tgz
cp package/dist/xlsx.full.min.js libs/xlsx.full.min.js
```

> eval/new Function 미사용 확인됨(MV3 strict CSP 안전). `window.XLSX` 전역으로 노출되므로
> `<script src="libs/xlsx.full.min.js">`를 shop_diagnosis.js보다 먼저 로드하면 된다.
