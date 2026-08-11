const DP_KEY = 'Q10AutoSecKey2024';

function safeB64Encode(str) {
  try { return btoa(unescape(encodeURIComponent(str))); }
  catch { return btoa(str.replace(/[^\x00-\x7F]/g, '?')); }
}
function safeB64Decode(str) {
  try { return decodeURIComponent(escape(atob(str))); }
  catch { try { return atob(str); } catch { return ''; } }
}
function encrypt(text) {
  if (!text) return '';
  let r = '';
  for (let i = 0; i < text.length; i++)
    r += String.fromCharCode(text.charCodeAt(i) ^ DP_KEY.charCodeAt(i % DP_KEY.length));
  return safeB64Encode(r);
}
function decrypt(enc) {
  if (!enc) return '';
  try {
    const t = safeB64Decode(enc);
    let r = '';
    for (let i = 0; i < t.length; i++)
      r += String.fromCharCode(t.charCodeAt(i) ^ DP_KEY.charCodeAt(i % DP_KEY.length));
    return r;
  } catch(e) { return ''; }
}

const plainKeys = ['deepl_api_key','removebg_api_key','bgRemoveMethod',
                   'qsmApiKey','qsmUserId',
                   'sheetsWebhookUrl',   // 🔗 Qooto 통합 시스템 URL (v4에서 masterSheetUrl 흡수 통합)
                   'detailHeader','detailFooter','detailBanner',
                   // 📝 헤드라인 고정값 (한국어 7개 + 일본어 7개)
                   'hl_pain_ko','hl_benefits_ko','hl_ingredients_ko','hl_texture_ko','hl_howto_ko','hl_cautions_ko','hl_reviews_ko',
                   'hl_pain_ja','hl_benefits_ja','hl_ingredients_ja','hl_texture_ja','hl_howto_ja','hl_cautions_ja','hl_reviews_ja',
                   'default_ai','detailPrompt',
                   'ai_priority_2','ai_priority_3','ai_priority_4','ai_priority_5'];
const encKeys   = ['dpApiKey_gemini','dpApiKey_gemini_paid','dpApiKey_groq','dpApiKey_claude','dpApiKey_chatgpt','dpApiKey_openrouter',
                   'qsmPassword'];  // QSM 비밀번호도 암호화
const boolKeys  = ['sheetsEnabled'];  // 체크박스
const allKeys   = [...plainKeys, ...encKeys, ...boolKeys];

function showToast(msg, ok) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.background  = ok ? '#1c1c2e' : '#2a1010';
  t.style.borderColor = ok ? '#1fd96a' : '#ff3b3b';
  t.style.color       = ok ? '#1fd96a' : '#ff3b3b';
  t.style.display = 'block';
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.style.display = 'none'; }, 3000);
}

document.addEventListener('DOMContentLoaded', () => {

  // 🔄 구 masterSheetUrl → 통합 sheetsWebhookUrl 마이그레이션은
  //   service_worker.js onInstalled(_migrateMasterSheetUrl)에서 처리한다.

  // ── 로드 ──
  chrome.storage.local.get(allKeys, d => {
    if (chrome.runtime.lastError) {
      showToast('❌ 로드 실패: ' + chrome.runtime.lastError.message, false);
      return;
    }
    plainKeys.forEach(k => {
      const el = document.getElementById(k);
      if (el && d[k] != null) el.value = d[k];
    });
    encKeys.forEach(k => {
      const el = document.getElementById(k);
      if (el && d[k]) {
        const dec = decrypt(d[k]);
        if (dec) el.value = dec;
      }
    });
    boolKeys.forEach(k => {
      const el = document.getElementById(k);
      if (el) el.checked = !!d[k];
    });
  });

  // ── Gemini 연결 테스트 ──
  document.getElementById('testGemini')?.addEventListener('click', async () => {
    const keyInput = document.getElementById('dpApiKey_gemini');
    const resultEl = document.getElementById('geminiTestResult');
    const key = keyInput?.value?.trim();
    if (!key) { resultEl.textContent = '❌ API 키를 먼저 입력해주세요'; resultEl.style.color = '#ff3b3b'; return; }

    const btn = document.getElementById('testGemini');
    btn.textContent = '테스트 중...'; btn.disabled = true;
    resultEl.textContent = ''; resultEl.style.color = '#8888aa';

    const models = ['gemini-2.5-flash-lite','gemini-2.5-flash','gemini-2.5-pro'];
    let success = false;
    for (const model of models) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: '안녕하세요. 테스트입니다. "OK"라고만 답해주세요.' }] }], generationConfig: { maxOutputTokens: 10 } })
        });
        const d = await res.json();
        if (d.error) {
          const msg = d.error.message || '';
          if (/QUOTA|429|RESOURCE_EXHAUSTED/i.test(msg)) {
            resultEl.textContent = `⚠️ ${model}: 할당량 초과 (키는 유효)`;
            resultEl.style.color = '#ff7a2f'; success = true; break;
          }
          if (/API key not valid|INVALID_API_KEY/i.test(msg)) {
            resultEl.textContent = '❌ API 키가 유효하지 않습니다. AI Studio에서 재발급 필요';
            resultEl.style.color = '#ff3b3b'; break;
          }
          resultEl.textContent = `❌ ${model} 오류: ${msg.slice(0,100)}`;
          resultEl.style.color = '#ff3b3b'; continue;
        }
        const text = d.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          resultEl.textContent = `✅ ${model} 정상 작동! 응답: "${text.slice(0,30)}"`;
          resultEl.style.color = '#1fd96a'; success = true; break;
        }
      } catch(e) {
        resultEl.textContent = `❌ 네트워크 오류: ${e.message.slice(0,80)}`;
        resultEl.style.color = '#ff3b3b'; break;
      }
    }
    if (!success && !resultEl.textContent) {
      resultEl.textContent = '❌ 모든 모델 응답 없음. 키를 확인해주세요.';
      resultEl.style.color = '#ff3b3b';
    }
    btn.textContent = '🧪 연결 테스트'; btn.disabled = false;
  });

  // ── ⭐ v2.5.57: Gemini 유료 연결 테스트 ──
  //   무료와 동일한 API 엔드포인트지만 키 종류와 결제 계정이 다름.
  //   테스트 로직은 동일하지만 별도 메시지로 분리해서 사용자 혼동 방지.
  document.getElementById('testGeminiPaid')?.addEventListener('click', async () => {
    const keyInput = document.getElementById('dpApiKey_gemini_paid');
    const resultEl = document.getElementById('geminiPaidTestResult');
    const key = keyInput?.value?.trim();
    if (!key) { resultEl.textContent = '❌ API 키를 먼저 입력해주세요'; resultEl.style.color = '#ff3b3b'; return; }

    const btn = document.getElementById('testGeminiPaid');
    btn.textContent = '테스트 중...'; btn.disabled = true;
    resultEl.textContent = ''; resultEl.style.color = '#8888aa';

    const models = ['gemini-2.5-flash-lite','gemini-2.5-flash','gemini-2.5-pro'];
    let success = false;
    for (const model of models) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: '테스트입니다. "OK"라고만 답해주세요.' }] }], generationConfig: { maxOutputTokens: 10 } })
        });
        const d = await res.json();
        if (d.error) {
          const msg = d.error.message || '';
          if (/QUOTA|429|RESOURCE_EXHAUSTED/i.test(msg)) {
            // 유료에서 할당량 초과는 매우 드물지만 발생 가능 (Tier 1 한도)
            resultEl.textContent = `⚠️ ${model}: 할당량 초과 — Cloud Console에서 quota 확인`;
            resultEl.style.color = '#ff7a2f'; success = true; break;
          }
          if (/API key not valid|INVALID_API_KEY/i.test(msg)) {
            resultEl.textContent = '❌ API 키가 유효하지 않습니다. Cloud Console에서 재발급';
            resultEl.style.color = '#ff3b3b'; break;
          }
          // 결제 계정 미연결 케이스
          if (/billing|payment|disabled/i.test(msg)) {
            resultEl.textContent = '❌ Cloud Billing 미연결 — 프로젝트에 결제 계정을 연결하세요';
            resultEl.style.color = '#ff3b3b'; break;
          }
          // API 미활성화
          if (/PERMISSION_DENIED|API.*not.*enabled|disabled.*API/i.test(msg)) {
            resultEl.textContent = '❌ Generative Language API 미활성화 — Cloud Console에서 활성화';
            resultEl.style.color = '#ff3b3b'; break;
          }
          resultEl.textContent = `❌ ${model} 오류: ${msg.slice(0,100)}`;
          resultEl.style.color = '#ff3b3b'; continue;
        }
        const text = d.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          resultEl.textContent = `✅ ${model} 유료 정상 작동! 응답: "${text.slice(0,30)}"`;
          resultEl.style.color = '#1fd96a'; success = true; break;
        }
      } catch(e) {
        resultEl.textContent = `❌ 네트워크 오류: ${e.message.slice(0,80)}`;
        resultEl.style.color = '#ff3b3b'; break;
      }
    }
    if (!success && !resultEl.textContent) {
      resultEl.textContent = '❌ 모든 모델 응답 없음. 키와 결제 설정을 확인해주세요.';
      resultEl.style.color = '#ff3b3b';
    }
    btn.textContent = '🧪 연결 테스트'; btn.disabled = false;
  });

  // ── ⭐ v2.5.17: Groq 연결 테스트 ──
  document.getElementById('testGroq')?.addEventListener('click', async () => {
    const key = document.getElementById('dpApiKey_groq')?.value?.trim();
    const resultEl = document.getElementById('groqTestResult');
    const btn = document.getElementById('testGroq');
    if (!key) { resultEl.textContent = '❌ API 키를 먼저 입력해주세요'; resultEl.style.color = '#ff3b3b'; return; }
    btn.textContent = '테스트 중...'; btn.disabled = true; resultEl.textContent = '';
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          messages: [{ role: 'user', content: 'Reply with just "OK"' }],
          max_tokens: 10
        })
      });
      const d = await res.json();
      if (d.error) {
        const msg = d.error.message || d.error.type || '';
        if (/invalid_api_key|invalid_request/i.test(msg) || res.status === 401) {
          resultEl.textContent = '❌ API 키가 유효하지 않습니다 (console.groq.com에서 재발급)';
          resultEl.style.color = '#ff3b3b';
        } else if (res.status === 429 || /rate_limit/i.test(msg)) {
          resultEl.textContent = '⚠️ 할당량 초과 (키는 유효, 일일 한도 도달)';
          resultEl.style.color = '#ff7a2f';
        } else {
          resultEl.textContent = `❌ 오류: ${msg.slice(0, 100)}`;
          resultEl.style.color = '#ff3b3b';
        }
      } else {
        const text = d.choices?.[0]?.message?.content?.trim() || '';
        resultEl.textContent = `✅ llama-3.3-70b 정상 작동! 응답: "${text.slice(0, 30)}"`;
        resultEl.style.color = '#1fd96a';
      }
    } catch (e) {
      resultEl.textContent = `❌ 네트워크 오류: ${e.message.slice(0, 80)}`;
      resultEl.style.color = '#ff3b3b';
    }
    btn.textContent = '🧪 연결 테스트'; btn.disabled = false;
  });

  // ── ⭐ v2.5.17: Claude 연결 테스트 ──
  document.getElementById('testClaude')?.addEventListener('click', async () => {
    const key = document.getElementById('dpApiKey_claude')?.value?.trim();
    const resultEl = document.getElementById('claudeTestResult');
    const btn = document.getElementById('testClaude');
    if (!key) { resultEl.textContent = '❌ API 키를 먼저 입력해주세요'; resultEl.style.color = '#ff3b3b'; return; }
    btn.textContent = '테스트 중...'; btn.disabled = true; resultEl.textContent = '';
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',  // 가장 저렴한 모델로 테스트
          max_tokens: 10,
          messages: [{ role: 'user', content: 'Reply with just "OK"' }]
        })
      });
      const d = await res.json();
      if (d.error) {
        const msg = d.error.message || d.error.type || '';
        const errType = d.error.type || '';
        if (res.status === 401 || /invalid_api_key|authentication/i.test(errType)) {
          resultEl.textContent = '❌ API 키가 유효하지 않습니다 (console.anthropic.com에서 재발급)';
          resultEl.style.color = '#ff3b3b';
        } else if (res.status === 404 || errType === 'not_found_error') {
          resultEl.textContent = '⚠️ 키는 유효하나 모델 접근 불가 (계정 티어/결제 설정 필요) → 당장은 OpenRouter 사용 권장';
          resultEl.style.color = '#ff7a2f';
        } else if (res.status === 429) {
          resultEl.textContent = '⚠️ 할당량 초과';
          resultEl.style.color = '#ff7a2f';
        } else if (/credit|balance/i.test(msg)) {
          resultEl.textContent = '⚠️ 결제 잔액 부족 (키는 유효)';
          resultEl.style.color = '#ff7a2f';
        } else {
          resultEl.textContent = `❌ 오류: ${msg.slice(0, 100)}`;
          resultEl.style.color = '#ff3b3b';
        }
      } else {
        const text = d.content?.[0]?.text?.trim() || '';
        resultEl.textContent = `✅ Claude 정상 작동! 응답: "${text.slice(0, 30)}"`;
        resultEl.style.color = '#1fd96a';
      }
    } catch (e) {
      resultEl.textContent = `❌ 네트워크 오류: ${e.message.slice(0, 80)}`;
      resultEl.style.color = '#ff3b3b';
    }
    btn.textContent = '🧪 연결 테스트'; btn.disabled = false;
  });

  // ── ⭐ v2.5.17: ChatGPT 연결 테스트 ──
  document.getElementById('testChatgpt')?.addEventListener('click', async () => {
    const key = document.getElementById('dpApiKey_chatgpt')?.value?.trim();
    const resultEl = document.getElementById('chatgptTestResult');
    const btn = document.getElementById('testChatgpt');
    if (!key) { resultEl.textContent = '❌ API 키를 먼저 입력해주세요'; resultEl.style.color = '#ff3b3b'; return; }
    btn.textContent = '테스트 중...'; btn.disabled = true; resultEl.textContent = '';
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Reply with just "OK"' }],
          max_tokens: 10
        })
      });
      const d = await res.json();
      if (d.error) {
        const msg = d.error.message || d.error.code || '';
        if (res.status === 401 || /invalid_api_key/i.test(msg)) {
          resultEl.textContent = '❌ API 키가 유효하지 않습니다 (platform.openai.com에서 재발급)';
          resultEl.style.color = '#ff3b3b';
        } else if (res.status === 429 || /quota|insufficient/i.test(msg)) {
          resultEl.textContent = '⚠️ 할당량/잔액 부족 (키는 유효)';
          resultEl.style.color = '#ff7a2f';
        } else {
          resultEl.textContent = `❌ 오류: ${msg.slice(0, 100)}`;
          resultEl.style.color = '#ff3b3b';
        }
      } else {
        const text = d.choices?.[0]?.message?.content?.trim() || '';
        resultEl.textContent = `✅ gpt-4o-mini 정상 작동! 응답: "${text.slice(0, 30)}"`;
        resultEl.style.color = '#1fd96a';
      }
    } catch (e) {
      resultEl.textContent = `❌ 네트워크 오류: ${e.message.slice(0, 80)}`;
      resultEl.style.color = '#ff3b3b';
    }
    btn.textContent = '🧪 연결 테스트'; btn.disabled = false;
  });

  // ── OpenRouter 연결 테스트 ──
  document.getElementById('testOpenrouter')?.addEventListener('click', async () => {
    const key = document.getElementById('dpApiKey_openrouter')?.value?.trim();
    const resultEl = document.getElementById('openrouterTestResult');
    const btn = document.getElementById('testOpenrouter');
    if (!key) { resultEl.textContent = '❌ API 키를 먼저 입력해주세요'; resultEl.style.color = '#ff3b3b'; return; }
    btn.textContent = '테스트 중...'; btn.disabled = true; resultEl.textContent = '';
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`,
          'HTTP-Referer': 'https://quto.lumora.jp',
          'X-Title': 'Q10 Auto'
        },
        body: JSON.stringify({
          model: 'anthropic/claude-haiku-4-5-20251001',
          messages: [{ role: 'user', content: 'Reply with just "OK"' }],
          max_tokens: 10
        })
      });
      const d = await res.json();
      if (d.error) {
        const msg = d.error.message || d.error.code || '';
        if (res.status === 401 || /invalid|unauthorized/i.test(msg)) {
          resultEl.textContent = '❌ API 키가 유효하지 않습니다 (openrouter.ai에서 재발급)';
          resultEl.style.color = '#ff3b3b';
        } else if (res.status === 402 || /credit|insufficient/i.test(msg)) {
          resultEl.textContent = '⚠️ 크레딧 부족 (키는 유효)';
          resultEl.style.color = '#ff7a2f';
        } else {
          resultEl.textContent = `❌ 오류: ${msg.slice(0, 100)}`;
          resultEl.style.color = '#ff3b3b';
        }
      } else {
        const text = d.choices?.[0]?.message?.content?.trim() || '';
        resultEl.textContent = `✅ Claude 3.5 Haiku 정상 작동! 응답: "${text.slice(0, 30)}"`;
        resultEl.style.color = '#1fd96a';
      }
    } catch (e) {
      resultEl.textContent = `❌ 네트워크 오류: ${e.message.slice(0, 80)}`;
      resultEl.style.color = '#ff3b3b';
    }
    btn.textContent = '🧪 연결 테스트'; btn.disabled = false;
  });

  // ── DeepL 연결 테스트 ──
  // DeepL API는 두 가지 엔드포인트가 있음:
  //   - Free: https://api-free.deepl.com/v2/...   (키 끝 ":fx")
  //   - Pro:  https://api.deepl.com/v2/...        (키 끝 ":pro" 또는 일반)
  // 키 형식으로 자동 라우팅
  document.getElementById('btnTestDeepL')?.addEventListener('click', async () => {
    const keyInput = document.getElementById('deepl_api_key');
    const statusEl = document.getElementById('deeplStatus');
    const key = keyInput?.value?.trim();
    if (!key) {
      statusEl.innerHTML = '❌ <span style="color:#ff3b3b">API 키를 먼저 입력해주세요</span>';
      return;
    }

    const btn = document.getElementById('btnTestDeepL');
    const orig = btn.textContent;
    btn.textContent = '⏳ 테스트 중...'; btn.disabled = true;
    statusEl.innerHTML = '🔄 <span style="color:#8888aa">DeepL 서버 연결 중...</span>';

    // 무료/유료 자동 감지
    const isFreeKey = key.endsWith(':fx');
    const baseUrl = isFreeKey ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
    const planLabel = isFreeKey ? '무료 (Free)' : '유료 (Pro)';

    // ── 429 재시도 헬퍼 (지수 백오프) ──
    async function fetchWithRetry(url, options, maxRetries = 3) {
      let lastErr = null;
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          const res = await fetch(url, options);
          if (res.status !== 429) return res;
          // 429 = 잠시 후 재시도
          const retryAfter = parseInt(res.headers.get('retry-after') || '0', 10);
          // Retry-After 헤더가 있으면 그만큼 대기, 없으면 지수 백오프 (1s, 2s, 4s)
          const wait = retryAfter > 0 ? retryAfter * 1000 : Math.pow(2, attempt) * 1000;
          if (attempt < maxRetries - 1) {
            statusEl.innerHTML = `⏳ <span style="color:#ff7a2f">DeepL 서버 혼잡 — ${Math.round(wait / 1000)}초 후 재시도... (${attempt + 1}/${maxRetries})</span>`;
            await new Promise(r => setTimeout(r, wait + Math.random() * 500));  // jitter 추가
          } else {
            return res;  // 마지막 시도면 그대로 반환
          }
        } catch (e) {
          lastErr = e;
          if (attempt < maxRetries - 1) {
            await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
          }
        }
      }
      if (lastErr) throw lastErr;
      throw new Error('재시도 한계 초과');
    }

    try {
      // ⭐ 가벼운 1회 호출만 (사용량 조회 = 글자 차감 없음, 번역 테스트 생략)
      const usageRes = await fetchWithRetry(`${baseUrl}/v2/usage`, {
        method: 'GET',
        headers: { 'Authorization': `DeepL-Auth-Key ${key}` }
      });

      if (usageRes.status === 403) {
        statusEl.innerHTML = `
          ❌ <span style="color:#ff3b3b">API 키가 유효하지 않습니다.</span><br>
          <span style="color:var(--text3);font-size:11px">DeepL에서 키를 재발급 받아주세요. 키 끝이 <code>:fx</code>(무료) 또는 <code>:pro</code>(유료)인지 확인하세요.</span>
        `;
        btn.textContent = orig; btn.disabled = false;
        return;
      }
      if (usageRes.status === 429) {
        statusEl.innerHTML = `
          ⚠️ <span style="color:#ff7a2f;font-weight:600">HTTP 429 — DeepL 서버가 너무 혼잡합니다</span><br>
          <span style="color:var(--text3);font-size:11px;line-height:1.6">
          <strong>이건 일시적인 현상이며, API 키는 정상일 가능성이 높습니다.</strong><br>
          • 1~3분 후 다시 ⏱️ "연결 테스트" 클릭<br>
          • 무료 플랜은 분당 요청 제한이 있어 자주 발생합니다<br>
          • 실제 사용 시에는 자동 재시도가 적용됩니다 (걱정 안 해도 됨)<br>
          • 자주 발생하면 DeepL Pro 또는 Gemini로 자동 폴백
          </span>
        `;
        btn.textContent = orig; btn.disabled = false;
        return;
      }
      if (usageRes.status === 456) {
        statusEl.innerHTML = '⚠️ <span style="color:#ff7a2f">월 할당량 초과! (다음 달 1일 리셋)</span>';
        btn.textContent = orig; btn.disabled = false;
        return;
      }
      if (!usageRes.ok) {
        statusEl.innerHTML = `❌ <span style="color:#ff3b3b">HTTP ${usageRes.status}: ${usageRes.statusText}</span>`;
        btn.textContent = orig; btn.disabled = false;
        return;
      }

      const usage = await usageRes.json();
      // usage = { character_count: 12345, character_limit: 500000 }
      const used = usage.character_count || 0;
      const limit = usage.character_limit || 500000;
      const usedPct = Math.round((used / limit) * 100);
      const remaining = limit - used;
      const productsRemaining = Math.floor(remaining / 1880);  // 상품당 약 1,880자

      // 성공!
      const usageColor = usedPct < 50 ? '#1fd96a' : usedPct < 80 ? '#ff7a2f' : '#ff3b3b';
      statusEl.innerHTML = `
        ✅ <span style="color:#1fd96a;font-weight:600">DeepL ${planLabel} 정상 작동!</span><br>
        <span style="color:${usageColor};font-size:11px;margin-top:4px;display:inline-block">📊 사용량: <strong>${used.toLocaleString()}</strong> / ${limit.toLocaleString()} 자 (${usedPct}%) · 남은 한도로 약 <strong>${productsRemaining}개 상품</strong> 등록 가능</span><br>
        <span style="color:var(--text3);font-size:11px">💡 번역 테스트는 생략 (글자 차감 절약)</span>
      `;
    } catch (e) {
      // "Failed to fetch"는 보통 CORS 차단 또는 네트워크 단절
      const isFetchFail = /failed to fetch|networkerror|load failed/i.test(e.message || '');
      if (isFetchFail) {
        statusEl.innerHTML = `
          ❌ <span style="color:#ff3b3b">네트워크 오류: 서버에 연결할 수 없습니다</span><br>
          <span style="color:var(--text3);font-size:11px;line-height:1.6">
          가능한 원인:<br>
          1. 확장 프로그램을 새로고침하세요 (chrome://extensions → 새로고침 ↻ 버튼)<br>
          2. 인터넷 연결을 확인하세요<br>
          3. VPN/프록시 사용 시 끄고 시도해보세요<br>
          4. 키 형식 확인 (예: <code>1a2b3c4d-xxxx-xxxx-xxxx:fx</code>)
          </span>
        `;
      } else {
        statusEl.innerHTML = `❌ <span style="color:#ff3b3b">오류: ${e.message.slice(0, 100)}</span>`;
      }
    } finally {
      btn.textContent = orig; btn.disabled = false;
    }
  });

  // ❌ Photoroom + Figma 연결 테스트 — v2.4.0 제거됨
  //   사용자 요청으로 두 통합 모두 제거. 관련 키/UI/핸들러 전부 삭제.

  document.getElementById('promptReset')?.addEventListener('click', () => {
    if (confirm('작성한 프롬프트를 초기화할까요?')) {
      document.getElementById('detailPrompt').value = '';
      showToast('🗑️ 프롬프트 초기화됨', true);
    }
  });

  // ── 프롬프트 미리보기 버튼 ──
  document.getElementById('promptPreview')?.addEventListener('click', () => {
    const val = document.getElementById('detailPrompt')?.value?.trim();
    alert(val ? `📝 현재 프롬프트:\n\n${val}` : '작성된 프롬프트가 없습니다.\n기본 설정으로 생성됩니다.');
  });

  // ── 저장 ──
  document.getElementById('saveBtn').addEventListener('click', async () => {
    const btn = document.getElementById('saveBtn');
    btn.disabled = true;
    btn.textContent = '저장 중...';

    const obj = {};

    // 평문 값
    plainKeys.forEach(k => {
      const el = document.getElementById(k);
      const v  = el ? String(el.value ?? '').trim() : '';
      if (v) obj[k] = v;
    });

    // AI 우선순위 — 빈 값("없음")도 명시적으로 저장 (이전 값 덮어쓰기)
    ['ai_priority_2','ai_priority_3','ai_priority_4','ai_priority_5'].forEach(k => {
      const el = document.getElementById(k);
      obj[k] = el ? String(el.value ?? '') : '';
    });

    // 암호화 값
    encKeys.forEach(k => {
      const el = document.getElementById(k);
      const v  = el ? String(el.value ?? '').trim() : '';
      if (v.length > 5) {
        const enc = encrypt(v);
        if (enc) obj[k] = enc;
      }
    });

    // 체크박스 (boolean) 값
    boolKeys.forEach(k => {
      const el = document.getElementById(k);
      if (el) obj[k] = !!el.checked;
    });

    // ⚠️ calcSettings 는 '마진 계산 설정' 섹션(setCalcSaveBtn)이 소유한다.
    //   settings.html 에 calc_* 입력이 존재하지 않으므로, 예전처럼 여기서 무조건 쓰면
    //   저장 버튼을 누를 때마다 사용자가 저장한 환율·수수료율이 기본값으로 초기화된다.
    //   → 존재하는 입력만 골라 기존 값 위에 병합한다.
    const calcIds = {
      shippingCost:   'calc_shipping',    packCost:     'calc_pack',
      packAgentCost:  'calc_pack_agent',  exportDeclCost:'calc_export_decl',
      marginRate:     'calc_margin',      qFeeRate:     'calc_fee',
      exchangeRate:   'calc_rate',
    };
    const calcPartial = {};
    for (const [key, id] of Object.entries(calcIds)) {
      const el = document.getElementById(id);
      const v = el ? parseFloat(el.value) : NaN;
      if (isFinite(v)) calcPartial[key] = v;
    }
    if (Object.keys(calcPartial).length) {
      const prev = await new Promise(r =>
        chrome.storage.local.get(['calcSettings'], d => {
          if (chrome.runtime.lastError) { console.warn('[Settings]', chrome.runtime.lastError.message); return r({}); }
          r(d.calcSettings || {});
        }));
      obj.calcSettings = { ...prev, ...calcPartial };
    }

    console.log('[Settings] Saving:', Object.keys(obj));

    // 저장 실행
    chrome.storage.local.set(obj, () => {
      btn.disabled = false;
      btn.textContent = '💾 저장하기';
      if (chrome.runtime.lastError) {
        console.error('[Settings] Save error:', chrome.runtime.lastError);
        showToast('❌ 저장 실패: ' + chrome.runtime.lastError.message, false);
        return;
      }
      console.log('[Settings] Saved successfully');
      showToast('✅ 저장 완료!', true);
    });
  });

  // ═══════════════════════════════════════════
  // 로고/문구 즐겨찾기 라이브러리
  // ═══════════════════════════════════════════
  const logoListEl = document.getElementById('logoLibList');
  const phraseListEl = document.getElementById('phraseLibList');
  const logoUploadInput = document.getElementById('logoUploadInput');
  const phraseInput = document.getElementById('phraseInput');
  const phraseAddBtn = document.getElementById('phraseAddBtn');

  // 라이브러리 로드
  function loadLibrary() {
    chrome.storage.local.get(['logoLibrary', 'phraseLibrary'], d => {
      renderLogoList(d.logoLibrary || []);
      renderPhraseList(d.phraseLibrary || []);
    });
  }

  // 로고 그리드 렌더
  function renderLogoList(logos) {
    if (!logoListEl) return;
    logoListEl.innerHTML = '';
    if (logos.length === 0) {
      logoListEl.innerHTML = '<span style="font-size:11px;color:var(--text3);padding:8px 0">등록된 로고가 없습니다</span>';
      return;
    }
    logos.forEach((logo, i) => {
      const item = document.createElement('div');
      item.style.cssText = 'position:relative;width:60px;height:60px;border-radius:8px;border:1.5px solid var(--border);overflow:hidden;background:#fff';
      item.innerHTML = `
        <img src="${logo.dataUrl}" style="width:100%;height:100%;object-fit:contain">
        <button class="logo-del" data-i="${i}" style="position:absolute;top:2px;right:2px;width:18px;height:18px;background:rgba(255,59,59,.85);color:#fff;border:none;border-radius:50%;font-size:10px;cursor:pointer;font-weight:900">✕</button>`;
      item.querySelector('.logo-del').addEventListener('click', () => deleteLogo(i));
      logoListEl.appendChild(item);
    });
  }

  // 문구 태그 렌더
  function renderPhraseList(phrases) {
    if (!phraseListEl) return;
    phraseListEl.innerHTML = '';
    if (phrases.length === 0) {
      phraseListEl.innerHTML = '<span style="font-size:11px;color:var(--text3);padding:6px 0">등록된 문구가 없습니다</span>';
      return;
    }
    phrases.forEach((phrase, i) => {
      const tag = document.createElement('span');
      tag.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:5px 10px;background:rgba(255,122,47,.12);color:var(--orange);border:1px solid rgba(255,122,47,.3);border-radius:14px;font-size:11px;font-weight:600;font-family:"Noto Sans KR",sans-serif';
      tag.innerHTML = `<span>${phrase}</span><button class="phrase-del" data-i="${i}" style="background:none;border:none;color:var(--orange);cursor:pointer;font-size:11px;padding:0;line-height:1">✕</button>`;
      tag.querySelector('.phrase-del').addEventListener('click', () => deletePhrase(i));
      phraseListEl.appendChild(tag);
    });
  }

  // 로고 추가 (파일 업로드 → base64)
  logoUploadInput?.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1024 * 1024) {
      showToast('❌ 1MB 이하 이미지만 가능합니다', false);
      return;
    }
    const reader = new FileReader();
    reader.onload = ev => {
      chrome.storage.local.get(['logoLibrary'], d => {
        const list = d.logoLibrary || [];
        list.push({ dataUrl: ev.target.result, name: file.name, addedAt: Date.now() });
        chrome.storage.local.set({ logoLibrary: list }, () => {
          renderLogoList(list);
          showToast('✅ 로고 추가됨', true);
          logoUploadInput.value = '';
        });
      });
    };
    reader.readAsDataURL(file);
  });

  function deleteLogo(idx) {
    chrome.storage.local.get(['logoLibrary'], d => {
      const list = d.logoLibrary || [];
      list.splice(idx, 1);
      chrome.storage.local.set({ logoLibrary: list }, () => {
        renderLogoList(list);
        showToast('🗑️ 삭제됨', true);
      });
    });
  }

  // 문구 추가
  phraseAddBtn?.addEventListener('click', () => {
    const v = phraseInput?.value?.trim();
    if (!v) return;
    chrome.storage.local.get(['phraseLibrary'], d => {
      const list = d.phraseLibrary || [];
      if (list.includes(v)) { showToast('⚠️ 이미 등록된 문구', false); return; }
      list.push(v);
      chrome.storage.local.set({ phraseLibrary: list }, () => {
        renderPhraseList(list);
        phraseInput.value = '';
        showToast('✅ 문구 추가됨', true);
      });
    });
  });

  phraseInput?.addEventListener('keypress', e => {
    if (e.key === 'Enter') phraseAddBtn?.click();
  });

  function deletePhrase(idx) {
    chrome.storage.local.get(['phraseLibrary'], d => {
      const list = d.phraseLibrary || [];
      list.splice(idx, 1);
      chrome.storage.local.set({ phraseLibrary: list }, () => renderPhraseList(list));
    });
  }

  loadLibrary();

  // 🔒 비밀번호 표시/가리기 토글
  const qsmPwToggle = document.getElementById('qsmPwToggle');
  if (qsmPwToggle) {
    qsmPwToggle.addEventListener('click', () => {
      const inp = document.getElementById('qsmPassword');
      if (!inp) return;
      if (inp.type === 'password') {
        inp.type = 'text';
        qsmPwToggle.textContent = '🙈';
      } else {
        inp.type = 'password';
        qsmPwToggle.textContent = '👁️';
      }
    });
  }

  // ─── 🛒 Qoo10 QSM 인증서 발급 테스트 ───────────
  const qsmTestBtn = document.getElementById('qsmTestBtn');
  if (qsmTestBtn) {
    qsmTestBtn.addEventListener('click', async () => {
      const apiKey = document.getElementById('qsmApiKey')?.value?.trim();
      const userId = document.getElementById('qsmUserId')?.value?.trim();
      const password = document.getElementById('qsmPassword')?.value?.trim();
      const resultEl = document.getElementById('qsmTestResult');

      if (!apiKey || !userId || !password) {
        resultEl.innerHTML = '<span style="color:#ff3b3b">❌ 3개 필드를 모두 입력해주세요</span>';
        return;
      }

      resultEl.innerHTML = '<span style="color:#888aaa">⏳ 인증서 발급 시도 중...</span>';

      try {
        // service_worker 통해 호출 (CORS 안전)
        const result = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage(
            { type: 'QSM_CREATE_CERT', apiKey, userId, password },
            r => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
              } else {
                resolve(r);
              }
            }
          );
        });

        if (result?.ok && result.certKey) {
          // certKey 캐시 (4시간 유효)
          chrome.storage.local.set({
            qsmCertKey: result.certKey,
            qsmCertKeyTime: Date.now()
          }, () => {
            resultEl.innerHTML = `<span style="color:#1fd96a">✅ 인증서 발급 성공! (${result.certKey.slice(0, 12)}...) 4시간 유효<br>
              <small style="color:#888aaa">엔드포인트: ${result.endpoint || '?'}</small></span>`;
          });
        } else {
          const code = result?.code ? ` [${result.code}]` : '';
          let attemptsHtml = '';
          if (result?.attempts?.length) {
            attemptsHtml = '<br><br><small style="color:#888aaa;display:block;line-height:1.7">시도 결과:<br>'
              + result.attempts.map(a =>
                  `• ${a.label}: ${a.error ? `❌ ${a.error}` : `HTTP ${a.status} ${a.code ? `[${a.code}]` : ''} ${a.msg || ''}`}`
                ).join('<br>')
              + '</small>';
          }
          resultEl.innerHTML = `<span style="color:#ff3b3b">❌ 인증 실패${code}: ${result?.error || 'Unknown error'}<br>
            <small style="color:#888aaa">API Key·ID·비밀번호 모두 정확한지 확인해주세요</small>${attemptsHtml}</span>`;
        }
      } catch (e) {
        resultEl.innerHTML = `<span style="color:#ff3b3b">❌ 네트워크 오류: ${e.message}</span>`;
      }
    });
  }

  // ─── 📥 Apps Script .gs 파일 다운로드 ───────────
  document.getElementById('btnDownloadGs')?.addEventListener('click', (e) => {
    e.preventDefault();
    const a = document.createElement('a');
    a.href = chrome.runtime.getURL('Q10Auto_QSMLens_v1.7.0.gs');
    a.download = 'Q10Auto_QSMLens_v1.7.0.gs';
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  // ─── 📘 Apps Script 설정 가이드 ───────────
  document.getElementById('btnOpenGsGuide')?.addEventListener('click', () => {
    alert(
      '📘 Apps Script 설정 가이드\n\n' +
      '1️⃣ 📥 .gs 파일 다운로드 버튼 클릭\n' +
      '2️⃣ 새 Google Sheets 만들기 (sheets.google.com)\n' +
      '3️⃣ 확장 프로그램 → Apps Script\n' +
      '4️⃣ 에디터 코드 전체 선택(Ctrl+A) → 삭제\n' +
      '5️⃣ 다운로드한 .gs 파일 내용 전체 붙여넣기\n' +
      '6️⃣ YOUR_SHEET_ID_HERE → 스프레드시트 ID로 교체\n' +
      '   (URL의 /d/ 와 /edit 사이 문자열)\n' +
      '7️⃣ 💾 저장 (Ctrl+S)\n' +
      '8️⃣ 배포 → 새 배포 → 유형: 웹 앱\n' +
      '9️⃣ 액세스: "모든 사용자" → 배포\n' +
      '🔟 표시된 URL을 웹앱 URL 입력칸에 붙여넣고 저장\n' +
      '   → 🧪 연결 테스트 → ✅ 확인'
    );
  });

  // ─── 📋 배송요율표 양식 CSV 다운로드 ───────────
  document.getElementById('btnDownloadRatesTemplate')?.addEventListener('click', () => {
    const BOM = '\uFEFF';
    // ★ 양식은 **정본 요율표(QS.RATES)에서 생성**한다. 손으로 적어두지 말 것.
    //   예전엔 이 표가 손으로 박혀 있었는데 공식표와 딴판이었다:
    //     · KSE 1kg을 820¥로 적음 (공식 750¥)
    //     · 존재하지 않는 배송사 'MIR SLIM' 안내
    //   이 양식을 그대로 올리면 공식 요율표가 틀린 값으로 덮어써진다.
    const head = [
      '방식,KG_LIMIT,요금(JPY)',
      '# 방식: ' + QS.CANONICAL.join(' / ') + ' (이 5종만 인식)',
      '# KG_LIMIT: 해당 구간의 최대 무게 (kg)',
      '# 요금(JPY): 배송비 **엔화** 금액. 원화로 적지 말 것.',
      '#   원화 환산은 툴이 정본 환율(' + QM.DEFAULTS.costRate + ')로 자동 처리한다.',
      '# ---',
      '# 아래는 현재 적용 중인 요율. 계약단가가 다른 배송사만 값을 고쳐 올리면 된다.',
    ];
    const body = [];
    QS.CANONICAL.forEach(c => {
      (QS.RATES[c] || []).forEach(([kg, jpy]) => body.push(c + ',' + kg + ',' + jpy));
    });
    const csv = head.concat(body).join('\n');
    const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = 'Q10Auto_ShippingRates_template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  // ─── 📊 Sheets 연결 테스트 ───────────
  const sheetsTestBtn = document.getElementById('testSheets');
  if (sheetsTestBtn) {
    sheetsTestBtn.addEventListener('click', () => {
      const url = document.getElementById('sheetsWebhookUrl')?.value?.trim();
      const resultEl = document.getElementById('sheetsTestResult');
      if (!url) {
        resultEl.innerHTML = '<span style="color:#ff3b3b">❌ Apps Script URL을 먼저 입력하세요</span>';
        return;
      }
      if (!url.includes('script.google.com')) {
        resultEl.innerHTML = '<span style="color:#ff3b3b">❌ 올바른 Google Apps Script URL이 아닙니다</span>';
        return;
      }

      resultEl.innerHTML = '<span style="color:#888aaa">⏳ 테스트 행 추가 중...</span>';

      const testItem = {
        registeredAtKr: new Date().toLocaleString('ko-KR'),
        registeredAt:   new Date().toISOString(),
        title:          '🧪 [테스트] Q10 Auto 연동 확인',
        jaTitle:        '🧪 [テスト] Q10 Auto 接続確認',
        brand:          'Q10 Auto',
        productCode:    'TEST-' + Date.now(),
        priceKrw:       1000,
        priceJpy:       '¥100',
        profit:         '+₩100',
        margin:         '10.0%',
        categoryQ10:    '테스트 > 카테고리',
        categoryCodeQ10:'000000000',
        site:           '연결 테스트',
        url:            'https://example.com',
        thumbnail:      ''
      };

      // background로 위임 — settings 페이지에서 직접 fetch 시 CORS로 막힘
      chrome.runtime.sendMessage(
        { type: 'SHEETS_APPEND', url, data: testItem },
        res => {
          if (chrome.runtime.lastError) {
            resultEl.innerHTML = `<span style="color:#ff3b3b">❌ 통신 오류: ${chrome.runtime.lastError.message}</span>`;
            return;
          }
          if (!res) {
            resultEl.innerHTML = '<span style="color:#ff3b3b">❌ background 응답 없음 — 확장을 새로고침해주세요</span>';
            return;
          }
          if (res.ok) {
            if (res.json?.duplicate) {
              resultEl.innerHTML = '<span style="color:#3d9eff">ℹ️ 연결됨 (중복: 이미 등록된 상품 — 시트에 추가하지 않음)</span>';
            } else {
              resultEl.innerHTML = '<span style="color:#1fd96a">✅ 연결 성공! 스프레드시트에 테스트 행이 추가되었습니다</span>';
            }
          } else {
            const detail = res.error || `HTTP ${res.status || '?'}`;
            const sample = res.text ? `<br><small style="color:var(--text3)">응답: ${res.text.slice(0, 100).replace(/</g,'&lt;')}</small>` : '';
            resultEl.innerHTML = `<span style="color:#ff3b3b">❌ ${detail}</span>${sample}`;
          }
        }
      );
    });
  }

  // (통합 v4: QSM Lens 외부 연동 제거 — 큐토·큐렌즈가 한 확장으로 통합되어 연결 테스트 불필요)

  // ─── 🎀 헤더/푸터 미리보기 ──────────────
  const previewBtn = document.getElementById('btnPreviewHeaderFooter');
  if (previewBtn) {
    previewBtn.addEventListener('click', () => {
      const header = document.getElementById('detailHeader')?.value || '';
      const footer = document.getElementById('detailFooter')?.value || '';
      if (!header && !footer) {
        showToast('❌ 헤더 또는 푸터를 먼저 입력하세요', false);
        return;
      }
      const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>헤더/푸터 미리보기</title>
<style>
body{margin:0;padding:0;background:#222;font-family:'Noto Sans KR','Noto Sans JP',sans-serif}
.q10-preview-wrap{max-width:1080px;margin:20px auto;background:#fff;box-shadow:0 0 30px rgba(0,0,0,.5)}
.q10-preview-label{background:#1fd96a;color:#000;padding:6px 14px;font-weight:700;font-size:13px}
.q10-preview-body{background:#fff;padding:50px 30px;text-align:center;color:#888;font-size:18px;border-top:1px dashed #ccc;border-bottom:1px dashed #ccc;min-height:200px}
</style></head><body>
<div class="q10-preview-wrap">
  ${header ? `<div class="q10-preview-label">📌 헤더 영역</div>${header}` : '<div class="q10-preview-label" style="background:#888">헤더 (비어있음)</div>'}
  <div class="q10-preview-body">📦 여기에 상세페이지 본문이 표시됩니다 (상품 이미지/설명/리뷰 등)</div>
  ${footer ? `<div class="q10-preview-label">📋 푸터 영역</div>${footer}` : '<div class="q10-preview-label" style="background:#888">푸터 (비어있음)</div>'}
</div></body></html>`;
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'width=1200,height=800');
    });
  }

  // ══════════════════════════════════════════
  //  🖼️ 헤더/푸터 이미지 직접 업로드
  // ══════════════════════════════════════════
  // 사용자가 PNG/JPG 파일 선택 → base64로 변환 → <img> 태그로 textarea에 삽입
  function handleImageUpload(inputEl, targetId) {
    if (!inputEl) return;
    inputEl.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      // 5MB 제한 (chrome.storage 제약)
      if (file.size > 5 * 1024 * 1024) {
        showToast('❌ 이미지 크기가 5MB를 넘습니다 — 압축 후 업로드해주세요', false);
        inputEl.value = '';
        return;
      }
      if (!file.type.startsWith('image/')) {
        showToast('❌ 이미지 파일만 업로드 가능합니다', false);
        inputEl.value = '';
        return;
      }

      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = ev.target.result;
        const ta = document.getElementById(targetId);
        if (!ta) return;
        const imgTag = `<div style="text-align:center;background:#fff"><img src="${dataUrl}" style="max-width:1080px;width:100%;display:block;margin:0 auto" alt=""></div>`;
        if (ta.value.trim()) {
          if (confirm('현재 입력된 내용에 이미지를 추가하시겠습니까?\n[취소] 누르면 덮어쓰기')) {
            ta.value = (ta.value + '\n' + imgTag).trim();
          } else {
            ta.value = imgTag;
          }
        } else {
          ta.value = imgTag;
        }
        showToast(`✅ 이미지 업로드 완료 (${(file.size / 1024).toFixed(0)}KB)`, true);
      };
      reader.onerror = () => {
        showToast('❌ 이미지 읽기 실패', false);
      };
      reader.readAsDataURL(file);
      // 같은 파일 재선택 가능하도록 리셋
      inputEl.value = '';
    });
  }

  handleImageUpload(document.getElementById('headerImgUpload'), 'detailHeader');
  handleImageUpload(document.getElementById('footerImgUpload'), 'detailFooter');
  handleImageUpload(document.getElementById('bannerImgUpload'), 'detailBanner');

  // ══════════════════════════════════════════
  //  ✨ AI 디자인 모달 (헤더/푸터 공용)
  // ══════════════════════════════════════════
  let _aiTargetId = null;  // 'detailHeader' 또는 'detailFooter'
  const aiModal      = document.getElementById('aiDesignModal');
  const aiTitle      = document.getElementById('aiDesignTitle');
  const aiInput      = document.getElementById('aiDesignInput');
  const aiProgress   = document.getElementById('aiDesignProgress');
  const aiCloseBtn   = document.getElementById('aiDesignClose');
  const aiCancelBtn  = document.getElementById('aiDesignCancel');
  const aiGenBtn     = document.getElementById('aiDesignGenerate');

  function openAiModal(targetId, label) {
    _aiTargetId = targetId;
    if (aiTitle) aiTitle.textContent = `✨ AI ${label} 디자인`;
    if (aiInput) aiInput.value = '';
    if (aiProgress) { aiProgress.style.display = 'none'; aiProgress.textContent = ''; }
    if (aiModal) aiModal.style.display = 'block';
  }
  function closeAiModal() {
    if (aiModal) aiModal.style.display = 'none';
    _aiTargetId = null;
  }
  document.getElementById('btnAiDesignHeader')?.addEventListener('click', () => openAiModal('detailHeader', '헤더'));
  document.getElementById('btnAiDesignFooter')?.addEventListener('click', () => openAiModal('detailFooter', '푸터'));
  if (aiCloseBtn)  aiCloseBtn.addEventListener('click', closeAiModal);
  if (aiCancelBtn) aiCancelBtn.addEventListener('click', closeAiModal);
  if (aiModal) aiModal.addEventListener('click', e => { if (e.target === aiModal) closeAiModal(); });

  if (aiGenBtn) {
    aiGenBtn.addEventListener('click', async () => {
      const userText = aiInput?.value?.trim();
      if (!userText) {
        if (aiProgress) {
          aiProgress.style.display = 'block';
          aiProgress.style.color = '#ff3b3b';
          aiProgress.textContent = '❌ 내용을 입력해주세요';
        }
        showToast('❌ 내용을 입력해주세요', false);
        return;
      }
      const lang = document.querySelector('input[name="aiDesignLang"]:checked')?.value || 'ja';
      const isHeader = _aiTargetId === 'detailHeader';

      aiGenBtn.disabled = true;
      const origText = aiGenBtn.textContent;
      aiGenBtn.textContent = '⏳ 생성 중...';
      aiProgress.style.display = 'block';
      aiProgress.style.color = '#a78bfa';
      aiProgress.textContent = '🤖 AI에게 디자인 요청 중...';

      // ✅ helper: 에러 표시 + spinner 풀기
      const showAiError = (msg, hint = '') => {
        console.error('[Q10-AiDesign]', msg, hint);
        aiProgress.style.display = 'block';
        aiProgress.style.color = '#ff3b3b';
        aiProgress.innerHTML = `❌ <strong>${msg}</strong>${hint ? `<br><small style="color:var(--text2);font-weight:400">${hint}</small>` : ''}`;
        aiGenBtn.disabled = false;
        aiGenBtn.textContent = origText;
      };

      try {
        // 1. 어떤 AI를 쓸지 결정
        aiProgress.textContent = '⚙️ 설정에서 AI 키 확인 중...';
        const d = await chrome.storage.local.get([
          'default_ai',
          'dpApiKey_gemini','dpApiKey_groq','dpApiKey_claude','dpApiKey_chatgpt','dpApiKey_openrouter'
        ]);
        const ai = d.default_ai || 'gemini';
        const encKey = d['dpApiKey_' + ai];

        // ★ 키가 아예 없는 경우 — 어떤 AI라도 설정된 게 있는지 폴백 시도
        if (!encKey) {
          const aiOrder = ['gemini','groq','claude','chatgpt','openrouter'];
          const fallback = aiOrder.find(a => d['dpApiKey_' + a]);
          if (!fallback) {
            showAiError(
              `AI API 키가 하나도 설정되지 않았습니다`,
              `이 페이지 위쪽 "🤖 AI 설정" 섹션에서 Gemini / Claude / ChatGPT / Groq 중 하나의 키를 입력하고 <b>💾 저장하기</b> 버튼을 누르세요.`
            );
            return;
          }
          // 폴백 AI 사용
          console.log('[Q10-AiDesign] default_ai 미설정 → 폴백:', fallback);
          aiProgress.textContent = `⚠️ default_ai 미설정 → ${fallback}로 자동 시도`;
          await new Promise(r => setTimeout(r, 600));
          const fbKey = decrypt(d['dpApiKey_' + fallback]);
          if (!fbKey) {
            showAiError(
              `${fallback} API 키 복호화 실패`,
              `설정 페이지에서 키를 다시 입력하고 <b>💾 저장하기</b>를 눌러주세요.`
            );
            return;
          }
          return await runAiDesign(fallback, fbKey, userText, lang, isHeader, origText, showAiError);
        }

        const apiKey = decrypt(encKey);
        if (!apiKey) {
          showAiError(
            `${ai} API 키 복호화 실패`,
            `이 페이지 위쪽 "🤖 AI 설정" 섹션에서 ${ai} 키를 다시 입력하고 <b>💾 저장하기</b>를 눌러주세요.`
          );
          return;
        }

        return await runAiDesign(ai, apiKey, userText, lang, isHeader, origText, showAiError);
      } catch (e) {
        showAiError(
          'AI 디자인 생성 실패',
          (e.message || String(e)) + '<br>(F12 콘솔에서 상세 오류 확인 가능)'
        );
      }
    });
  }

  // 실제 AI 호출 + 결과 처리 — 위에서 분리 (코드 가독성)
  async function runAiDesign(ai, apiKey, userText, lang, isHeader, origText, showAiError) {
    const aiProgress = document.getElementById('aiDesignProgress');
    const aiGenBtn = document.getElementById('aiDesignGenerate');

    // 2. 프롬프트 생성
    const langInstr = lang === 'ja'
      ? '입력된 한국어 내용을 자연스러운 일본어로 번역하면서, 일본 MZ 세대가 친근하게 느낄 만한 톤으로 재구성하세요.'
      : '한국어 그대로 사용하세요.';
    const sectionInstr = isHeader
      ? `이것은 상품 상세페이지의 **헤더(최상단)**입니다. 매장 로고/공지/짧은 환영 메시지가 들어갑니다. 너무 길지 않게(높이 100~200px 정도) 깔끔하게 디자인하세요.`
      : `이것은 상품 상세페이지의 **푸터(최하단)**입니다. 보통 배송 안내, 교환/반품 정책, 매장 SNS, 주의사항이 들어갑니다. 정보를 카테고리별로 명확하게 구분하세요.`;

    const prompt = `당신은 큐텐재팬 상점 운영자를 위한 HTML/CSS 디자인 전문가입니다.

${sectionInstr}

[입력된 내용]
${userText}

[작성 규칙 — 매우 중요]
1. ${langInstr}
2. 출력은 **HTML 코드만** 반환 (설명 텍스트 없이, 마크다운 코드펜스 없이)
3. 외부 CSS·JS·폰트 로드 금지 — 모든 스타일은 인라인(style 속성)으로
4. 폰트는 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Noto Sans JP', sans-serif 사용 (시스템 폰트만)
5. 최대 폭 1080px (큐텐재팬 표준)
6. **이모지(🌸✨💝 등) 사용 금지** — 큐텐재팬 페이지에서 깨질 수 있음. 대신 ★ ◆ ● ▶ 등 단순 글리프나 박스/구분선 활용
7. 이미지 src 사용 금지 (실제 이미지가 없음)
8. 배경색·테두리·여백을 활용해 시각적으로 매력적으로
9. 일본 EC 사이트 느낌 (깔끔, 정돈, 신뢰감)
10. 색상은 매장 분위기(파스텔/민트/네이비 등 사용자가 지정한 것)에 맞춤

지금 바로 HTML만 출력하세요:`;

    try {
      // 3. AI 호출 (30초 타임아웃)
      aiProgress.textContent = `🤖 ${ai.toUpperCase()} 호출 중... (${userText.length}자 입력 / 최대 30초 대기)`;
      const html = await Promise.race([
        callAiTextOnly(ai, apiKey, prompt),
        new Promise((_, rej) => setTimeout(() => rej(new Error('AI 응답 30초 초과 (다시 시도하거나 다른 AI로 변경)')), 30000))
      ]);
      if (!html || html.length < 30) throw new Error('AI 응답이 비어있거나 너무 짧습니다');

      // 4. 마크다운 코드펜스 제거 + 정리
      let cleaned = html.replace(/^```(?:html)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
      cleaned = cleaned.replace(/<\/?(?:html|head|body)[^>]*>/gi, '').trim();

      // 5. textarea에 삽입
      const ta = document.getElementById(_aiTargetId);
      if (ta) {
        if (ta.value.trim() && !confirm(`기존 ${isHeader ? '헤더' : '푸터'} 내용을 새 디자인으로 덮어쓸까요?\n\n취소 = 기존 내용 + 새 디자인 추가`)) {
          ta.value = (ta.value + '\n' + cleaned).trim();
        } else {
          ta.value = cleaned;
        }
      }

      aiProgress.style.display = 'none';
      showToast(`✅ AI 디자인 완료! (${cleaned.length}자, ${ai} 사용)`, true);
      closeAiModal();
    } catch (e) {
      // 친절한 에러 힌트
      let hint = '';
      if (/quota|exceeded|429|rate.?limit/i.test(e.message)) {
        hint = `${ai} API 한도 초과입니다. "🤖 AI 설정"에서 다른 AI를 기본값으로 변경 후 다시 시도하세요.`;
      } else if (/401|403|invalid|unauthorized/i.test(e.message)) {
        hint = `${ai} API 키가 잘못됐거나 만료됐습니다. 키 발급 페이지에서 다시 발급 후 입력하세요.`;
      } else if (/network|failed to fetch|timeout|30초/i.test(e.message.toLowerCase())) {
        hint = `네트워크/타임아웃 오류입니다. 인터넷 연결 확인 후 다시 시도하세요.`;
      } else {
        hint = `F12 콘솔에서 상세 오류 확인 가능 / 다른 AI로 변경해 시도해보세요.`;
      }
      showAiError(e.message || 'AI 호출 실패', hint);
    } finally {
      aiGenBtn.disabled = false;
      aiGenBtn.textContent = origText;
    }
  }

      // ── AI 텍스트 호출 (Gemini/Claude/ChatGPT/Groq 지원) ──
  async function callAiTextOnly(ai, apiKey, prompt) {
    if (ai === 'gemini') {
      // ⭐ v2.5.21: gemini-2.0-flash는 2026-06-01 deprecated 예정 → 2.5-flash-lite로 교체
      const models = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'];
      for (const model of models) {
        try {
          const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { temperature: 0.7, maxOutputTokens: 4096 }
            })
          });
          if (!r.ok) {
            const text = await r.text();
            if (/quota|exceeded|429/i.test(text)) continue;  // 다음 모델로
            throw new Error(`Gemini ${model}: HTTP ${r.status}`);
          }
          const j = await r.json();
          return j.candidates?.[0]?.content?.parts?.[0]?.text || '';
        } catch (e) {
          console.warn(`[AI] ${model} 실패:`, e.message);
          if (model === models[models.length - 1]) throw e;
        }
      }
    } else if (ai === 'claude') {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model: 'claude-sonnet-5',
          max_tokens: 4096,
          thinking: { type: 'disabled' },
          messages: [{ role: 'user', content: prompt }]
        })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || `Claude HTTP ${r.status}`);
      return j.content?.[0]?.text || '';
    } else if (ai === 'chatgpt') {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.7,
          max_tokens: 4096
        })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || `ChatGPT HTTP ${r.status}`);
      return j.choices?.[0]?.message?.content || '';
    } else if (ai === 'groq') {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.7
        })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || `Groq HTTP ${r.status}`);
      return j.choices?.[0]?.message?.content || '';
    } else if (ai === 'openrouter') {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://quto.lumora.jp',
          'X-Title': 'Q10 Auto'
        },
        body: JSON.stringify({
          model: 'anthropic/claude-sonnet-5',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 4096
        })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || `OpenRouter HTTP ${r.status}`);
      return j.choices?.[0]?.message?.content || '';
    }
    throw new Error(`지원하지 않는 AI: ${ai}`);
  }
});

// ════════════════════════════════════════════════
//  🚚 배송요율표 CSV 업로드 + 파싱
// ════════════════════════════════════════════════
//  CSV 형식 (예시):
//    방식,KG_LIMIT,요금(JPY),환율,최종 금액(KRW)
//    KSE,0.1kg,490,9.55,4886
//    KSE,0.25kg,560,9.55,5863
//    ...
//  ★ 읽는 건 방식·KG_LIMIT·요금(JPY) 세 개뿐. 환율·최종금액 컬럼은 있어도 무시한다.
//    원화 환산은 정본 환율(QM.DEFAULTS.costRate)로 계산 시점에 한 번만 한다.
//  ★ 저장은 정본 오버라이드 키(lensShipRatesV2) → QS.setOverride.
//    예전엔 qsmShippingRates라는 별도 키에 9.55로 환산한 ₩까지 넣어 저장했고,
//    popup의 시트 기록 경로가 그 ₩를 그대로 I열에 썼다(요율표가 통째로 둘이었다).
//  허용 헤더 별칭:
//    방식|배송사|carrier
//    KG_LIMIT|무게|weight|kg
//    요금(JPY)|요금|jpy|fee
// ════════════════════════════════════════════════
function _parseShippingCsv(csvText) {
  const lines = csvText.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) throw new Error('CSV에 데이터 행이 없습니다');

  // 헤더 정규화 (한국어/영어 모두 매칭)
  const headerLine = lines[0].split(',').map(h => h.trim().toLowerCase());
  const findIdx = (...aliases) => {
    for (const a of aliases) {
      const i = headerLine.findIndex(h => h === a.toLowerCase() || h.includes(a.toLowerCase()));
      if (i !== -1) return i;
    }
    return -1;
  };
  const idx = {
    carrier: findIdx('방식', '배송사', 'carrier'),
    weight:  findIdx('kg_limit', '무게', 'weight', 'kg'),
    jpy:     findIdx('요금(jpy)', '요금', 'jpy', 'fee'),
    rate:    findIdx('환율', 'exchange', 'rate'),
    krw:     findIdx('최종 금액(krw)', '요금_원', 'krw', 'price', '금액'),
  };

  if (idx.carrier === -1 || idx.weight === -1) {
    throw new Error('필수 컬럼 누락: "방식"(또는 "배송사"), "KG_LIMIT"(또는 "무게")');
  }

  const result = {};   // { 'KSE': [{weightKg, priceJpy, exchangeRate, priceKrw}, ...], ... }
  let parsed = 0, skipped = 0;
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map(c => c.trim().replace(/^["']|["']$/g, ''));
    if (cols.length < 2) continue;

    // ★ 배송사명은 반드시 QS.normCarrier 경유 — 요율표에 없는 배송사(MIR ECO·EMS 등)는
    //   ''를 돌려주므로 건너뛴다. 손으로 만든 배송사가 조용히 0원 요율이 되는 걸 막는다.
    const carrier = QS.normCarrier(cols[idx.carrier] || '');
    if (!carrier) { skipped++; continue; }

    // 무게 파싱: "0.5kg" → 0.5
    const weightStr = cols[idx.weight] || '';
    const weightKg = parseFloat(weightStr.replace(/[^\d.]/g, ''));
    if (!weightKg || isNaN(weightKg)) { skipped++; continue; }

    // ★ 요금은 **¥(JPY)만** 읽는다. CSV의 환율·최종금액(KRW) 컬럼은 무시한다.
    //   예전엔 환율 컬럼이 없으면 9.55를 기본값으로 써서 원화를 만들어냈고, 그 원화가
    //   시트 I열(배대지비용)에 기록됐다. 원화 환산은 정본 환율(QM.DEFAULTS.costRate)로
    //   계산 시점에 한 번만 한다 — CSV가 환율을 들고 다니면 정본이 둘이 된다.
    const priceJpy = idx.jpy >= 0 ? parseFloat((cols[idx.jpy] || '').replace(/[^\d.]/g, '')) : 0;
    if (!priceJpy || isNaN(priceJpy)) { skipped++; continue; }

    if (!result[carrier]) result[carrier] = [];
    result[carrier].push({ weightKg, priceJpy });
    parsed++;
  }

  // 무게 오름차순 정렬
  for (const c in result) {
    result[c].sort((a, b) => a.weightKg - b.weightKg);
  }

  return { rates: result, parsed, skipped };
}

function _renderShippingRatesPreview(rates) {
  const preview = document.getElementById('shippingRatesPreview');
  const table = document.getElementById('shippingRatesTable');
  if (!preview || !table) return;

  if (!rates || Object.keys(rates).length === 0) {
    preview.style.display = 'none';
    return;
  }

  let html = '';
  for (const carrier in rates) {
    const items = rates[carrier];
    html += `<div style="margin-bottom:12px"><strong style="color:#3d9eff">${carrier}</strong> <span style="color:var(--text3)">(${items.length}구간)</span><br>`;
    // ★ 원화는 CSV 값이 아니라 **정본 환율로 지금 환산한 참고값**이다 (저장되지 않는다).
    html += `<table style="width:100%;border-collapse:collapse;margin-top:4px"><thead><tr style="background:var(--bg3)"><th style="padding:4px;text-align:left;border:1px solid var(--border)">무게(kg)</th><th style="padding:4px;text-align:right;border:1px solid var(--border)">요금(¥)</th><th style="padding:4px;text-align:right;border:1px solid var(--border)">₩ (×${QM.DEFAULTS.costRate} 참고)</th></tr></thead><tbody>`;
    items.slice(0, 30).forEach(it => {
      const krw = Math.round(it.priceJpy * QM.DEFAULTS.costRate);
      html += `<tr><td style="padding:3px 6px;border:1px solid var(--border)">${it.weightKg}</td><td style="padding:3px 6px;text-align:right;border:1px solid var(--border)">¥${it.priceJpy.toLocaleString()}</td><td style="padding:3px 6px;text-align:right;border:1px solid var(--border);color:var(--text3)">₩${krw.toLocaleString()}</td></tr>`;
    });
    if (items.length > 30) html += `<tr><td colspan="3" style="padding:4px;text-align:center;color:var(--text3)">… 외 ${items.length - 30}구간</td></tr>`;
    html += '</tbody></table></div>';
  }

  table.innerHTML = html;
  preview.style.display = '';
}

document.getElementById('shippingRatesParseBtn')?.addEventListener('click', async () => {
  const fileEl = document.getElementById('shippingRatesFile');
  const file = fileEl?.files?.[0];
  if (!file) { showToast('❌ CSV 파일을 선택하세요'); return; }

  try {
    const text = await file.text();
    const { rates, parsed, skipped } = _parseShippingCsv(text);
    if (parsed === 0) { showToast('❌ 파싱된 데이터가 없습니다'); return; }

    // ★ 정본 오버라이드 키(lensShipRatesV2)로 저장 — 큐토·큐렌즈가 읽는 그 키다.
    //   형식: { 정본배송사명: [[무게상한kg, 요금¥], ...] }  ← QS.setOverride 형식
    const override = {};
    for (const c in rates) override[c] = rates[c].map(it => [it.weightKg, it.priceJpy]);
    QS.setOverride(override);

    chrome.storage.local.set({ lensShipRatesV2: override }, () => {
      if (chrome.runtime.lastError) {
        showToast('❌ 저장 실패: ' + chrome.runtime.lastError.message);
        return;
      }
      showToast(`✅ ${parsed}개 요율 저장됨${skipped ? ` (${skipped}개 건너뜀)` : ''}`);
      _renderShippingRatesPreview(rates);
    });
  } catch (err) {
    showToast('❌ 파싱 실패: ' + err.message);
    console.error('[Q10-CSV] 파싱 오류:', err);
  }
});

document.getElementById('shippingRatesClearBtn')?.addEventListener('click', () => {
  if (!confirm('계약단가를 삭제하고 공식 요율표로 되돌리시겠습니까?')) return;
  QS.clearOverride();
  chrome.storage.local.remove('lensShipRatesV2', () => {
    showToast('🗑️ 계약단가 삭제됨 — 공식 요율표 사용');
    _renderShippingRatesPreview(null);
  });
});

// 페이지 로드 시 기존 계약단가 복원 (정본 키)
chrome.storage.local.get(['lensShipRatesV2'], d => {
  if (!d.lensShipRatesV2) return;
  const rates = {};
  for (const c in d.lensShipRatesV2) {
    rates[c] = d.lensShipRatesV2[c].map(([weightKg, priceJpy]) => ({ weightKg, priceJpy }));
  }
  _renderShippingRatesPreview(rates);
});

// ════════════════════════════════════════════════
//  ⛽ 유류할증료 — 시트가 정본 (읽기 전용 + 갱신)
// ════════════════════════════════════════════════
//  ★ SSOT = 시트 🚚 배송비요율!B1 (항공 유류할증 ₩/kg).
//    예전엔 이 화면이 chrome.storage(fuelSurchargeLatest)에 단가를 따로 저장했다.
//    시트 B1도 사용자가 손으로 갱신해야 해서 **입력처가 둘**이었고, 한쪽만 고치면
//    큐토가 보여주는 마진과 시트가 기록하는 마진이 조용히 갈라졌다.
//    → 입력은 시트 한 곳. 확장은 읽어서 캐시만 한다 (common/ship_config.js · QC).
//
//  ★ 단위 선택(¥/kg · %)도 제거했다. 시트 B1은 ₩/kg 하나로 정의돼 있고,
//    GAS(_loadShipRateTable)도 ROUND(KG상한 × B1)로만 계산한다. 확장에만 있던
//    단위 개념은 시트에 대응물이 없어 애초에 시트와 맞출 수 없는 값이었다.

function _renderFuelSurchargeStatus() {
  const el = document.getElementById('fuelSurchargeStatus');
  if (!el) return;

  if (!QC.ready()) {
    el.innerHTML = '<span style="color:var(--red);font-weight:700">⚠️ 불러오지 못함</span> '
                 + '<span style="color:var(--text3)">— [🔄 시트에서 갱신]을 눌러 주세요. '
                 + '임의의 기본값으로 계산하지 않습니다.</span>';
    return;
  }
  const c = QC.get();
  const when = c.fetchedAt ? new Date(c.fetchedAt).toLocaleString('ko-KR') : '';
  const mis = QC.costRateMismatch();
  el.innerHTML =
    `현재 적용: <strong style="color:var(--orange)">${c.fscAirKrwPerKg.toLocaleString()}원/kg</strong> (항공)`
    + ` · 원가환율 <strong>${c.costRate}</strong>`
    + `<br><span style="color:var(--text3);font-size:11px">시트에서 읽음: ${when}</span>`
    + (mis ? `<br><span style="color:var(--red);font-weight:700">${QC.mismatchText('원가환율', 'ShipRates!F1', mis)}</span>` : '');
}

async function _refreshFuelSurcharge() {
  const d = await new Promise(r => chrome.storage.local.get(['sheetsWebhookUrl'], r));
  const url = d.sheetsWebhookUrl;
  if (!url) { showToast('❌ 시트 웹훅 URL을 먼저 설정하세요'); return; }

  const post = (action) => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: 'LENS_WEBHOOK_PROXY', url, body: { action } }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(res);
    });
  });

  const r = await QC.refresh(post);
  if (!r.ok) {
    showToast('❌ ' + r.error);
  } else {
    showToast(`✅ 유류할증 ${r.config.fscAirKrwPerKg.toLocaleString()}원/kg · 원가환율 ${r.config.costRate}`);
  }
  _renderFuelSurchargeStatus();
  const ex  = document.getElementById('setDefaultExchange');
  const fee = document.getElementById('setQFeeRate');
  if (ex)  ex.value  = QC.exchangeRate();
  if (fee) fee.value = QC.feeRatePct();
  _syncCostFieldsFromSheet();
}

/* ★ v1.9.2: 포장비·국내배송비·포장대행비·수출신고비 — 시트 Config!B8/B12/B13/B14가 정본.
   예전엔 이 입력칸에 손으로 넣은 값이 calcSettings에 저장돼 GAS 시트 수식(하드코딩 상수/B8)과
   서로 다른 저장소가 됐고, 그 격차만큼 큐렌즈 화면 총원가와 시트 저장 총원가가 갈렸다.
   이제 화면은 읽기 전용이고, QC(시트) 값을 calcSettings에도 함께 적어 둔다 —
   popup.js(큐토)는 여전히 calcSettings에서 프리필하므로 이 미러링이 없으면 그 화면만 옛값에 멈춘다. */
function _syncCostFieldsFromSheet() {
  // ⭐ v5.13.63: 사장님 보고 — "시트 수정했는데 갱신 눌러도 반영 안 됨"(포장비 1500 고정 표시,
  //   시트 B8=500인데 안 바뀜). 확인해보니 국내배송비·포장대행비·수출신고비 3개는 정상 갱신됐고
  //   포장비 1개만 QM.DEFAULTS.packCostKrw(코드 폴백값, 우연히 1500)로 조용히 떨어져 있었다 —
  //   GAS가 해당 필드를 못 돌려주면(배포 버전이 최신이 아니거나 응답 누락) 화면은 "정상처럼 보이는
  //   숫자"를 계속 보여줘서 사장님이 눈으로는 원인을 알 방법이 없었다. 이제 시트 원본값이 아니라
  //   코드 폴백값이 표시 중이면 빨간 테두리 + 경고 문구로 즉시 드러낸다(값 자체는 안 바꾼다 —
  //   폴백은 기존과 동일하게 계산에 계속 쓰인다. 단지 "이건 시트값이 아니다"를 눈에 보이게 할 뿐).
  const raw = QC.get() || {};
  const set = (id, v, isFallback) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = v; el.readOnly = true;
    if (isFallback) {
      el.title = '⚠️ 시트에서 이 값을 못 읽어 코드 기본값(폴백)을 표시 중입니다 — 시트 값이 아닙니다. GAS 배포가 최신인지 확인 후 [🔄 시트에서 갱신]을 다시 눌러보세요.';
      el.style.borderColor = 'var(--red)';
      el.style.color = 'var(--red)';
    } else {
      el.title = '시트 Config 셀이 정본입니다. 시트에서 고치고 [🔄 시트에서 갱신]을 누르세요.';
      el.style.borderColor = '';
      el.style.color = '';
    }
  };
  set('setDomesticShipping', QC.domesticShipKrw(),  !(QC.ready() && raw.domesticShipKrw > 0));
  set('setPackCost',         QC.packCostKrw(),       !(QC.ready() && raw.packCostKrw > 0));
  set('setPackAgentCost',    QC.packAgentCostKrw(),  !(QC.ready() && raw.packAgentCostKrw > 0));
  set('setExportDeclCost',   QC.exportDeclCostKrw(), !(QC.ready() && raw.exportDeclCostKrw != null));

  // ★ calcSettings에도 미러링 — popup.js(큐토)가 여기서 프리필을 읽는다.
  chrome.storage.local.get(['calcSettings'], d => {
    const cur = d.calcSettings || {};
    const next = Object.assign({}, cur, {
      shippingCost:   QC.domesticShipKrw(),
      packCost:       QC.packCostKrw(),
      packAgentCost:  QC.packAgentCostKrw(),
      exportDeclCost: QC.exportDeclCostKrw(),
    });
    chrome.storage.local.set({ calcSettings: next });
  });
}

document.getElementById('fuelSurchargeRefreshBtn')?.addEventListener('click', _refreshFuelSurcharge);

// 초기 로드 — 캐시된 값 표시 (없으면 경고)
QC.loadFromStorage().then(() => {
  _renderFuelSurchargeStatus();
  // ★ 캐시를 복원했으니 환율·수수료율 표시를 시트 정본으로 다시 그린다.
  const ex  = document.getElementById('setDefaultExchange');
  const fee = document.getElementById('setQFeeRate');
  if (ex)  ex.value  = QC.exchangeRate();
  if (fee) fee.value = QC.feeRatePct();
  _syncCostFieldsFromSheet();
});

// ════════════════════════════════════════════════
//  📊 마진 계산 기본 설정 저장
// ════════════════════════════════════════════════
document.getElementById('setCalcSaveBtn')?.addEventListener('click', () => {
  const getNum = id => parseFloat(document.getElementById(id)?.value);
  // ★ 기본값은 common/margin.js 의 QM.DEFAULTS 를 **참조**한다 (베껴 적지 말 것 —
  //    베끼면 정본이 바뀌어도 여기가 안 따라와서 3곳이 어긋난다)
  const calc = {
    // ★ exchangeRate / qFeeRate는 저장하지 않는다 — 시트(Config!B2 / B3)가 정본이다.
    //   확장에도 저장해 두면 두 값이 갈라져 큐토·큐렌즈 마진과 시트 마진이 안 맞는다
    //   (유류할증에서 겪은 이중출처 문제와 같다). 화면 입력칸은 읽기 전용 표시다.
    // ★ v1.9.2: shippingCost/packCost/packAgentCost/exportDeclCost도 같은 이유로 화면에서는
    //   더 이상 편집하지 않는다 — 시트 Config!B8/B12/B13/B14가 정본이다. 다만 이 저장 버튼은
    //   calcSettings 전체를 덮어쓰므로(merge 아님), 여기서 빼면 저장할 때마다 값이 지워져
    //   popup.js(큐토) 프리필이 깨진다. 그래서 QC 값을 그대로 다시 적어 넣는다(입력칸은 읽기전용
    //   이라 어차피 QC 값과 같다) — 손으로 바꾼 값이 저장될 여지는 없다.
    shippingCost:    QC.domesticShipKrw(),
    packCost:        QC.packCostKrw(),
    packAgentCost:   QC.packAgentCostKrw(),
    exportDeclCost:  QC.exportDeclCostKrw(),
    // ⚠️ 소비세는 큐텐 표기 수수료율에 이미 포함됨(정산서 실측). 0 이외 값 금지.
    consumptionTaxRate: 0,
    defaultCarrier:  document.getElementById('setDefaultCarrier')?.value || 'KSE',
    megaponRate:           getNum('setMegaponRate') || 10,          // 메가포 포인트 적립률
    megawariRate:          getNum('setMegawariRate') || 20,         // 메가와리 고객 할인율
    megawariSellerRate:    getNum('setMegawariSellerRate') || 10,   // ⭐ v2.5.41: 셀러 부담률
    megawariEventFee:      getNum('setMegawariEventFee') || 13,     // ⭐ v2.5.41: 행사 수수료
  };

  chrome.storage.local.set({ calcSettings: calc }, () => {
    if (chrome.runtime.lastError) { showToast('❌ 저장 실패'); return; }
    showToast('✅ 마진 계산 설정 저장됨');
  });
});

// 초기 로드
chrome.storage.local.get(['calcSettings'], d => {
  const s = d.calcSettings || {};
  const setVal = (id, v) => { const e = document.getElementById(id); if (e && v !== undefined && v !== null) e.value = v; };
  // ★ 환율·수수료율은 **시트가 정본**(Config!B2 / B3). 여기선 읽기 전용으로 보여만 준다.
  //   QC 캐시가 없으면 코드 정본(QM.DEFAULTS)으로 폴백한다.
  {
    const ex  = document.getElementById('setDefaultExchange');
    const fee = document.getElementById('setQFeeRate');
    if (ex)  { ex.value  = QC.exchangeRate(); ex.readOnly  = true;
               ex.title  = '시트 Config!B2가 정본입니다. 시트에서 고치고 [🔄 시트에서 갱신]을 누르세요.'; }
    if (fee) { fee.value = QC.feeRatePct();   fee.readOnly = true;
               fee.title = '시트 Config!B3이 정본입니다. 시트에서 고치고 [🔄 시트에서 갱신]을 누르세요.'; }
  }
  // ★ v1.9.2: 국내배송비·포장비·포장대행비·수출신고비는 시트 Config!B8/B12/B13/B14가 정본이라
  //   calcSettings(s.shippingCost 등)로 채우지 않는다 — _syncCostFieldsFromSheet()가 QC 값으로
  //   읽기 전용 표시한다(이 콜백보다 먼저/나중에 실행되든 상관없이 항상 QC 값으로 수렴).
  _syncCostFieldsFromSheet();
  setVal('setConsumptionTaxRate', s.consumptionTaxRate);
  if (s.defaultCarrier) document.getElementById('setDefaultCarrier').value = s.defaultCarrier;
  setVal('setMegaponRate', s.megaponRate);
  setVal('setMegawariRate', s.megawariRate);
  setVal('setMegawariSellerRate', s.megawariSellerRate);  // ⭐ v2.5.41
  setVal('setMegawariEventFee', s.megawariEventFee);       // ⭐ v2.5.41
});

// ════════════════════════════════════════════════
//  🚚 QSM 배송 템플릿 번호 저장
// ════════════════════════════════════════════════
document.getElementById('qsmDefaultShippingNo')?.addEventListener('change', e => {
  chrome.storage.local.set({ qsmDefaultShippingNo: e.target.value.trim() }, () => {
    showToast('✅ ShippingNo 저장됨');
  });
});
chrome.storage.local.get(['qsmDefaultShippingNo'], d => {
  const e = document.getElementById('qsmDefaultShippingNo');
  if (e && d.qsmDefaultShippingNo) e.value = d.qsmDefaultShippingNo;
});

// ════════════════════════════════════════════════
//  📁 Google Drive 이미지 호스팅 설정
// ════════════════════════════════════════════════

// 확장 프로그램 redirect URI 표시 (OAuth 등록 시 필요)
const _redirectUri = chrome.identity.getRedirectURL();
const redirectUriEl = document.getElementById('redirectUriShow');
if (redirectUriEl) redirectUriEl.textContent = _redirectUri;
const redirectUriElGuide = document.getElementById('redirectUriShowGuide');
if (redirectUriElGuide) redirectUriElGuide.textContent = _redirectUri;

document.getElementById('btnCopyRedirectUri')?.addEventListener('click', () => {
  navigator.clipboard.writeText(_redirectUri).then(() => showToast('📋 Redirect URI 복사됨'));
});
document.getElementById('btnCopyRedirectUriGuide')?.addEventListener('click', () => {
  navigator.clipboard.writeText(_redirectUri).then(() => showToast('📋 Redirect URI 복사됨'));
});

// OAuth Client ID 저장
const oauthIdInput = document.getElementById('googleOAuthClientId');
oauthIdInput?.addEventListener('change', e => {
  const val = e.target.value.trim();
  chrome.storage.local.set({ googleOAuthClientId: val }, () => {
    showToast('✅ OAuth Client ID 저장됨');
  });
});
chrome.storage.local.get(['googleOAuthClientId'], d => {
  if (oauthIdInput && d.googleOAuthClientId) oauthIdInput.value = d.googleOAuthClientId;
});

// Drive 인증 상태 표시
function _updateGdriveAuthStatus() {
  const statusEl = document.getElementById('gdriveAuthStatus');
  if (!statusEl) return;
  chrome.storage.local.get(['googleAuthToken','googleAuthTokenExp'], d => {
    if (d.googleAuthToken && d.googleAuthTokenExp && Date.now() < d.googleAuthTokenExp) {
      const minLeft = Math.floor((d.googleAuthTokenExp - Date.now()) / 60000);
      statusEl.textContent = `✅ 인증됨 (${minLeft}분 후 만료)`;
      statusEl.style.color = 'var(--green)';
    } else {
      statusEl.textContent = '🔒 인증되지 않음';
      statusEl.style.color = 'var(--text3)';
    }
  });
}
_updateGdriveAuthStatus();

// 인증 버튼
document.getElementById('btnGdriveAuth')?.addEventListener('click', () => {
  const statusEl = document.getElementById('gdriveAuthStatus');
  statusEl.textContent = '🔄 인증 중...';
  statusEl.style.color = 'var(--text3)';

  chrome.runtime.sendMessage({ type: 'GDRIVE_AUTH', interactive: true }, res => {
    if (!res?.ok) {
      statusEl.textContent = '❌ ' + (res?.error || '인증 실패').slice(0, 80);
      statusEl.style.color = 'var(--red)';
      // OAuth Client ID 미설정이면 친절한 안내
      if ((res?.error || '').includes('OAuth')) {
        showToast('⚠️ OAuth Client ID를 먼저 입력하고 확장 재로드 후 다시 시도');
      }
      return;
    }
    statusEl.textContent = '✅ 인증 완료 (Drive 업로드 준비됨)';
    statusEl.style.color = 'var(--green)';
    showToast('✅ Google 계정 인증 완료');
  });
});

// 로그아웃
document.getElementById('btnGdriveRevoke')?.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'GDRIVE_REVOKE' }, () => {
    showToast('🔒 로그아웃 완료');
    _updateGdriveAuthStatus();
  });
});

// 호스팅 제공자 라디오
document.querySelectorAll('input[name="imageHostingProvider"]').forEach(r => {
  r.addEventListener('change', e => {
    chrome.storage.local.set({ imageHostingProvider: e.target.value }, () => {
      showToast('✅ 호스팅 제공자: ' + (e.target.value === 'drive' ? 'Google Drive' : 'imgBB'));
    });
  });
});
chrome.storage.local.get(['imageHostingProvider'], d => {
  if (d.imageHostingProvider) {
    const r = document.querySelector(`input[name="imageHostingProvider"][value="${d.imageHostingProvider}"]`);
    if (r) r.checked = true;
  }
});

// imgBB API 키
document.getElementById('imgbbApiKey')?.addEventListener('change', e => {
  chrome.storage.local.set({ imgbbApiKey: e.target.value.trim() }, () => {
    showToast('✅ imgBB API 키 저장됨');
  });
});
chrome.storage.local.get(['imgbbApiKey'], d => {
  const e = document.getElementById('imgbbApiKey');
  if (e && d.imgbbApiKey) e.value = d.imgbbApiKey;
});

// 업로드 테스트 — 작은 테스트 이미지(빨간 사각형)를 만들어서 업로드
document.getElementById('btnGdriveTest')?.addEventListener('click', async () => {
  const resEl = document.getElementById('gdriveTestResult');
  resEl.textContent = '🔄 테스트 중...';
  resEl.style.color = 'var(--text3)';

  // 테스트 이미지 생성 (200x200 컬러풀 캔버스)
  const canvas = document.createElement('canvas');
  canvas.width = 200; canvas.height = 200;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 200, 200);
  grad.addColorStop(0, '#3d9eff');
  grad.addColorStop(1, '#1fd96a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 200, 200);
  ctx.fillStyle = 'white';
  ctx.font = 'bold 24px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Q10 Auto', 100, 90);
  ctx.font = '14px sans-serif';
  ctx.fillText('테스트', 100, 120);
  ctx.fillText(new Date().toLocaleTimeString('ko-KR'), 100, 145);

  const dataUrl = canvas.toDataURL('image/png');
  chrome.runtime.sendMessage({
    type: 'GDRIVE_UPLOAD_IMAGE',
    dataUrl,
    fileName: `test_${Date.now()}.png`,
    rootFolder: 'Q10 Auto',
    subFolder: 'test'
  }, res => {
    if (!res?.ok) {
      resEl.textContent = '❌ 실패: ' + (res?.error || '알 수 없는 오류').slice(0, 200);
      resEl.style.color = 'var(--red)';
      return;
    }
    resEl.innerHTML = `✅ 업로드 성공! <a href="${res.viewUrl}" target="_blank" style="color:var(--blue)">파일 보기</a><br><span style="color:var(--text3);font-size:10px">URL: ${res.hotlinkUrl}</span>`;
    resEl.style.color = 'var(--green)';
  });
});

// ════════════════════════════════════════════════
//  📋 스프레드시트 컬럼 헤더 편집기
// ════════════════════════════════════════════════
//   기본 25컬럼 + 사용자가 자유롭게 편집 가능
//   저장 후, "🧪 연결 테스트"에서 새 시트에 헤더 자동 생성됨
// ════════════════════════════════════════════════

const _DEFAULT_SHEET_HEADERS = [
  '썸네일','브랜드명','브랜드코드','기획/단품','상품명','일본어 상품명',
  '소싱처','소싱처 링크',
  '공식판매가(원)','소싱판매가(원)','판매가(엔)','고객배송비(엔)',
  '매출(원)','상품원가(원)','배송사','총중량(kg)','국제배송비(원)','큐텐수수료(원)','국내배송비(원)','총비용(원)',
  '부가세환급(9%)','이익(원)','마진율(%)',
  'QSM코드','등록일시'
];

let _userHeaders = [..._DEFAULT_SHEET_HEADERS];

function _renderColumnEditor() {
  const wrap = document.getElementById('columnEditor');
  if (!wrap) return;
  if (_userHeaders.length === 0) {
    wrap.innerHTML = '<div style="text-align:center;color:var(--text3);font-size:12px;padding:20px">컬럼이 없습니다. + 컬럼 추가 버튼으로 시작하세요</div>';
    return;
  }
  wrap.innerHTML = _userHeaders.map((h, i) => `
    <div class="col-row" data-idx="${i}" style="display:flex;align-items:center;gap:6px;padding:5px 0;border-bottom:1px solid var(--border)">
      <span style="font-size:10px;color:var(--text3);width:24px;text-align:center;flex:0 0 auto">${i + 1}</span>
      <input type="text" class="col-input" data-idx="${i}" value="${(h || '').replace(/"/g, '&quot;')}"
        style="flex:1;background:var(--bg3);color:var(--text);border:1px solid var(--border);border-radius:5px;padding:4px 8px;font-size:12px">
      <button type="button" class="col-up" data-idx="${i}" title="위로" style="background:var(--bg3);border:1px solid var(--border);color:var(--text2);width:24px;height:24px;border-radius:4px;cursor:pointer;font-size:11px;${i === 0 ? 'opacity:.3;cursor:not-allowed' : ''}">↑</button>
      <button type="button" class="col-down" data-idx="${i}" title="아래로" style="background:var(--bg3);border:1px solid var(--border);color:var(--text2);width:24px;height:24px;border-radius:4px;cursor:pointer;font-size:11px;${i === _userHeaders.length - 1 ? 'opacity:.3;cursor:not-allowed' : ''}">↓</button>
      <button type="button" class="col-del" data-idx="${i}" title="삭제" style="background:rgba(255,59,59,.15);border:1px solid rgba(255,59,59,.4);color:var(--red);width:24px;height:24px;border-radius:4px;cursor:pointer;font-size:11px">✕</button>
    </div>
  `).join('');

  // 이름 입력
  wrap.querySelectorAll('.col-input').forEach(el => {
    el.addEventListener('change', e => {
      const idx = parseInt(e.target.dataset.idx);
      _userHeaders[idx] = e.target.value.trim();
    });
  });
  // 위로
  wrap.querySelectorAll('.col-up').forEach(el => {
    el.addEventListener('click', e => {
      const idx = parseInt(e.target.dataset.idx);
      if (idx <= 0) return;
      [_userHeaders[idx - 1], _userHeaders[idx]] = [_userHeaders[idx], _userHeaders[idx - 1]];
      _renderColumnEditor();
    });
  });
  // 아래로
  wrap.querySelectorAll('.col-down').forEach(el => {
    el.addEventListener('click', e => {
      const idx = parseInt(e.target.dataset.idx);
      if (idx >= _userHeaders.length - 1) return;
      [_userHeaders[idx + 1], _userHeaders[idx]] = [_userHeaders[idx], _userHeaders[idx + 1]];
      _renderColumnEditor();
    });
  });
  // 삭제
  wrap.querySelectorAll('.col-del').forEach(el => {
    el.addEventListener('click', e => {
      const idx = parseInt(e.target.dataset.idx);
      if (!confirm(`"${_userHeaders[idx]}" 컬럼을 삭제할까요?`)) return;
      _userHeaders.splice(idx, 1);
      _renderColumnEditor();
    });
  });
}

document.getElementById('btnColAdd')?.addEventListener('click', () => {
  const name = prompt('새 컬럼 이름을 입력하세요:', '새 컬럼');
  if (!name?.trim()) return;
  _userHeaders.push(name.trim());
  _renderColumnEditor();
});

document.getElementById('btnColReset')?.addEventListener('click', () => {
  if (!confirm('기본 25개 컬럼으로 되돌릴까요? 현재 편집 내용은 사라집니다.')) return;
  _userHeaders = [..._DEFAULT_SHEET_HEADERS];
  _renderColumnEditor();
  showToast('🔄 기본값으로 복원됨 (저장 버튼을 눌러 적용)');
});

document.getElementById('btnColSave')?.addEventListener('click', () => {
  // 빈 헤더 제거
  _userHeaders = _userHeaders.map(h => (h || '').trim()).filter(h => h);
  chrome.storage.local.set({ userSpreadsheetColumns: _userHeaders }, () => {
    if (chrome.runtime.lastError) { showToast('❌ 저장 실패'); return; }
    showToast(`✅ ${_userHeaders.length}개 컬럼 저장됨`);
    _renderColumnEditor();
  });
});

// 초기 로드
chrome.storage.local.get(['userSpreadsheetColumns'], d => {
  if (d.userSpreadsheetColumns && Array.isArray(d.userSpreadsheetColumns) && d.userSpreadsheetColumns.length > 0) {
    _userHeaders = [...d.userSpreadsheetColumns];
  }
  _renderColumnEditor();
});
