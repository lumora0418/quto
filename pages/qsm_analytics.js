/**
 * QSM Analytics — pages/qsm_analytics.js
 * 데이터 흐름:
 *   1) 페이지 로드 → loadConfig() → checkRetention() → loadCachedData()
 *   2) 새로고침 버튼 → fetchLiveData() → saveSnapshot() → evictOldCache()
 *   3) 보존기간 초과 시 배너 표시 → 사용자 확인 → cleanByPeriod()
 *
 * 저장 키 목록:
 *   qsmAnalyticsConfig   — 설정 (보존기간, 마지막 정리 알림)
 *   qsmAnalyticsSnapshots — 일별 스냅샷 배열 (숫자만, ~200B/개)
 *   qsmAnalyticsProductCache — 상품 목록 캐시 (TTL 1h)
 *   qsmAnalyticsOrderCache   — 주문 목록 캐시 (TTL 1h)
 */

'use strict';

/* ─────────────────────────────────────────
   0. 상수
───────────────────────────────────────── */
const CACHE_TTL_MS       = 60 * 60 * 1000;   // 1시간
const RETENTION_DAYS     = { '1month': 30, '6months': 180, '1year': 365 };
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024; // 10MB 한도
const ITEMS_PER_PAGE     = 15;
const QSM_CERT_TTL_MS    = 4 * 60 * 60 * 1000;

/* ─────────────────────────────────────────
   1. 암호화 (popup.js 동일 방식)
───────────────────────────────────────── */
const DP_KEY = 'Q10AutoSecKey2024';
function safeB64Decode(s) { try { return decodeURIComponent(escape(atob(s))); } catch { return ''; } }
function decryptKey(enc) {
  if (!enc) return '';
  try {
    const raw = safeB64Decode(enc);
    let r = '';
    for (let i = 0; i < raw.length; i++)
      r += String.fromCharCode(raw.charCodeAt(i) ^ DP_KEY.charCodeAt(i % DP_KEY.length));
    return r;
  } catch { return ''; }
}

/* ─────────────────────────────────────────
   2. 유틸
───────────────────────────────────────── */
function today() { return new Date().toISOString().slice(0, 10); }
function tsToDate(ts) { return new Date(ts).toISOString().slice(0, 10); }
function fmtNum(n) { return typeof n === 'number' ? n.toLocaleString('ja-JP') : '-'; }
function fmtJPY(n) { return typeof n === 'number' ? '¥' + n.toLocaleString('ja-JP') : '-'; }
function fmtBytes(b) {
  if (b === 0) return '0 B';
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(2) + ' MB';
}
function storageGet(keys) { return new Promise(r => chrome.storage.local.get(keys, r)); }
function storageSet(obj)  { return new Promise(r => chrome.storage.local.set(obj, r)); }
function storageRemove(k) { return new Promise(r => chrome.storage.local.remove(k, r)); }
function sendBg(msg) {
  return new Promise(r => chrome.runtime.sendMessage(msg, res => {
    if (chrome.runtime.lastError) r({ ok: false, error: chrome.runtime.lastError.message });
    else r(res || { ok: false, error: '응답 없음' });
  }));
}

let _toastTimer;
function toast(msg, type = '') {
  const el = document.getElementById('toast');
  el.textContent = msg; el.className = 'toast show ' + type;
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function showLoading(text, sub = '') {
  document.getElementById('loadingText').textContent = text;
  document.getElementById('loadingSub').textContent = sub;
  document.getElementById('loadingOverlay').classList.add('show');
}
function hideLoading() { document.getElementById('loadingOverlay').classList.remove('show'); }

/* ─────────────────────────────────────────
   3. 설정 & 상태
───────────────────────────────────────── */
let config = { retentionPeriod: '1month', lastCleanupNotice: 0 };
let snapshots = [];            // 일별 스냅샷 배열
let cachedProducts = [];       // 현재 세션 상품 목록
let cachedOrders   = [];       // 현재 세션 주문 목록
let currentPeriod  = '1month'; // 차트 표시 기간

// 페이지네이션
let productPage = 1, productTotal = 0, filteredProducts = [];
let orderPage   = 1, orderTotal   = 0, filteredOrders   = [];

/* ─────────────────────────────────────────
   4. QSM 인증서 가져오기
───────────────────────────────────────── */
async function getQsmCertKey(forceRefresh = false) {
  const d = await storageGet(['qsmApiKey','qsmUserId','qsmPassword','qsmCertKey','qsmCertKeyTime']);
  if (!d.qsmApiKey || !d.qsmUserId || !d.qsmPassword) {
    throw new Error('설정에서 Qoo10 QSM API 정보를 입력해주세요');
  }
  if (!forceRefresh && d.qsmCertKey && d.qsmCertKeyTime && (Date.now() - d.qsmCertKeyTime < QSM_CERT_TTL_MS)) {
    return d.qsmCertKey;
  }
  const password = decryptKey(d.qsmPassword) || d.qsmPassword;
  const res = await sendBg({ type: 'QSM_CREATE_CERT', apiKey: d.qsmApiKey, userId: d.qsmUserId, password });
  if (!res.ok) throw new Error(res.error || '인증서 발급 실패');
  await storageSet({ qsmCertKey: res.certKey, qsmCertKeyTime: Date.now() });
  return res.certKey;
}

async function qsmCall(method, params = {}, version = '1.0') {
  let certKey = await getQsmCertKey();
  let res = await sendBg({ type: 'QSM_API_CALL', method, certKey, params, version });
  if (!res.ok && (res.code === -110 || res.code === -130 || /key|cert|auth/i.test(res.msg || ''))) {
    certKey = await getQsmCertKey(true);
    res = await sendBg({ type: 'QSM_API_CALL', method, certKey, params, version });
  }
  return res;
}

/* ─────────────────────────────────────────
   5. 데이터 수집 (QSM API)
───────────────────────────────────────── */
async function fetchProducts() {
  // GoodsService.ItemsLookup — 상품 전체 목록
  // 응답: ResultObject = [ { GoodsCode, GoodsName, Price, Stock, Status, ... } ]
  const res = await qsmCall('GoodsService.ItemsLookup', {
    Page:      '1',
    PageSize:  '100',
    SortType:  '0'
  }, '1.0');
  if (!res.ok) throw new Error(res.msg || res.error || '상품 목록 조회 실패');
  const items = Array.isArray(res.result) ? res.result : [];
  return items;
}

async function fetchOrders() {
  // OrderService.OrderNewslookup — 최근 주문
  const endDate   = today();
  const startDate = tsToDate(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const res = await qsmCall('OrderService.OrderNewslookup', {
    start_date: startDate.replace(/-/g, '/'),
    end_date:   endDate.replace(/-/g, '/')
  }, '1.0');
  if (!res.ok) throw new Error(res.msg || res.error || '주문 조회 실패');
  const orders = Array.isArray(res.result) ? res.result : [];
  return orders;
}

/* ─────────────────────────────────────────
   6. 라이브 데이터 새로고침 (버튼 클릭)
───────────────────────────────────────── */
async function fetchLiveData() {
  showLoading('QSM 데이터 로드 중...', '상품 목록을 가져오는 중');
  try {
    // 상품 목록
    document.getElementById('loadingSub').textContent = '📦 상품 목록 수집 중...';
    const products = await fetchProducts();

    document.getElementById('loadingSub').textContent = '🛒 주문 내역 수집 중...';
    const orders = await fetchOrders();

    // 캐시에 저장 (TTL 1h)
    await storageSet({
      qsmAnalyticsProductCache: { ts: Date.now(), items: products },
      qsmAnalyticsOrderCache:   { ts: Date.now(), orders }
    });

    cachedProducts = products;
    cachedOrders   = orders;

    // 스냅샷 저장 (오늘 데이터, 중복 방지)
    await saveSnapshot(products, orders);

    // 렌더링
    renderKPI(products, orders);
    renderProductTable(products);
    renderOrderTable(orders);
    renderChart();
    updateLastFetch();
    await measureStorage();
    toast('✅ 데이터 새로고침 완료', 'ok');

  } catch (e) {
    toast('❌ ' + e.message, 'err');
    console.error('[QSM Analytics] fetchLiveData 오류:', e);
  } finally {
    hideLoading();
  }
}

/* ─────────────────────────────────────────
   7. 스냅샷 저장
───────────────────────────────────────── */
async function saveSnapshot(products, orders) {
  const todayStr = today();
  const onSale    = products.filter(p => p.Status === 'S2' || p.ItemStatus === 'S2').length;
  const stopped   = products.filter(p => p.Status === 'S1' || p.ItemStatus === 'S1').length;
  const pending   = products.filter(p => p.Status === 'S3' || p.ItemStatus === 'S3').length;
  const newOrders = orders.filter(o =>
    ['1', '11', 'new', 'NEW', 'OrderNew'].includes(String(o.OrderStatus || o.StatusCode || ''))
  ).length;
  const totalRevenue = orders.reduce((sum, o) => {
    return sum + (parseFloat(o.OrderPrice || o.Price || 0));
  }, 0);

  // 오늘 스냅샷이 이미 있으면 업데이트
  const existIdx = snapshots.findIndex(s => s.date === todayStr);
  const snap = {
    date: todayStr, ts: Date.now(),
    products: { total: products.length, onSale, stopped, pending },
    orders: { newCount: newOrders, total: orders.length },
    revenue: { monthlyJPY: Math.round(totalRevenue) }
  };
  if (existIdx >= 0) snapshots[existIdx] = snap;
  else snapshots.push(snap);

  // 보존 기간 외 데이터는 저장 안 함 (자동 트리밍)
  snapshots = trimSnapshotsByPeriod(snapshots, config.retentionPeriod);
  await storageSet({ qsmAnalyticsSnapshots: snapshots });
}

/* ─────────────────────────────────────────
   8. 캐시 로드 (1h TTL)
───────────────────────────────────────── */
async function loadCachedData() {
  const d = await storageGet(['qsmAnalyticsProductCache','qsmAnalyticsOrderCache']);
  const now = Date.now();
  let hasData = false;

  if (d.qsmAnalyticsProductCache && (now - d.qsmAnalyticsProductCache.ts) < CACHE_TTL_MS) {
    cachedProducts = d.qsmAnalyticsProductCache.items || [];
    hasData = true;
  }
  if (d.qsmAnalyticsOrderCache && (now - d.qsmAnalyticsOrderCache.ts) < CACHE_TTL_MS) {
    cachedOrders = d.qsmAnalyticsOrderCache.orders || [];
    hasData = true;
  }

  if (hasData) {
    renderKPI(cachedProducts, cachedOrders);
    renderProductTable(cachedProducts);
    renderOrderTable(cachedOrders);
    renderChart();
    updateLastFetch(d.qsmAnalyticsProductCache?.ts);
  }

  // 만료된 캐시 자동 삭제
  const expired = [];
  if (d.qsmAnalyticsProductCache && (now - d.qsmAnalyticsProductCache.ts) >= CACHE_TTL_MS) {
    expired.push('qsmAnalyticsProductCache');
  }
  if (d.qsmAnalyticsOrderCache && (now - d.qsmAnalyticsOrderCache.ts) >= CACHE_TTL_MS) {
    expired.push('qsmAnalyticsOrderCache');
  }
  if (expired.length) await storageRemove(expired);
}

/* ─────────────────────────────────────────
   9. 보존 기간 체크 & 배너 표시
───────────────────────────────────────── */
function trimSnapshotsByPeriod(snaps, period) {
  const days = RETENTION_DAYS[period] || 30;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return snaps.filter(s => s.ts >= cutoff);
}

async function checkRetention() {
  if (!snapshots.length) return;
  const days   = RETENTION_DAYS[config.retentionPeriod] || 30;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const old    = snapshots.filter(s => s.ts < cutoff);
  if (!old.length) return;

  // 마지막 알림으로부터 1일 이상 지났을 때만 표시
  const sinceLastNotice = Date.now() - (config.lastCleanupNotice || 0);
  if (sinceLastNotice < 24 * 60 * 60 * 1000) return;

  const banner = document.getElementById('retentionBanner');
  document.getElementById('retentionBannerMsg').innerHTML =
    `<strong>데이터 정리 시기입니다.</strong> 보존 기간(${config.retentionPeriod === '1month' ? '1개월' : config.retentionPeriod === '6months' ? '6개월' : '1년'})을 초과한 스냅샷이 <strong>${old.length}개</strong> 있습니다.`;
  banner.classList.add('show');

  // 알림 시각 업데이트
  config.lastCleanupNotice = Date.now();
  await storageSet({ qsmAnalyticsConfig: config });
}

/* ─────────────────────────────────────────
   10. KPI 렌더링
───────────────────────────────────────── */
function renderKPI(products, orders) {
  const onSale  = products.filter(p => p.Status === 'S2' || p.ItemStatus === 'S2').length;
  const stopped = products.filter(p => p.Status === 'S1' || p.ItemStatus === 'S1').length;
  const total   = products.length;
  const newOrd  = orders.filter(o =>
    ['1','11','new','NEW','OrderNew'].includes(String(o.OrderStatus || o.StatusCode || ''))
  ).length;
  const revenue = orders.reduce((s, o) => s + parseFloat(o.OrderPrice || o.Price || 0), 0);

  document.getElementById('kpiOnSale').textContent  = fmtNum(onSale);
  document.getElementById('kpiOnSaleSub').textContent = `전체 ${total}개 중`;

  document.getElementById('kpiNewOrders').textContent  = fmtNum(newOrd);
  document.getElementById('kpiNewOrdersSub').textContent = `최근 30일 총 ${orders.length}건`;

  document.getElementById('kpiRevenue').textContent  = fmtJPY(Math.round(revenue));
  document.getElementById('kpiRevenueSub').textContent = '최근 30일 주문 합산';

  document.getElementById('kpiStopped').textContent  = fmtNum(stopped);
  document.getElementById('kpiStoppedSub').textContent = stopped > 0 ? `⚠️ 재활성화 검토 필요` : '✅ 없음';

  // 헤더 상태
  document.getElementById('statusDot').classList.toggle('on', total > 0);
  document.getElementById('hdrBadge').textContent = `상품 ${total}개 · 주문 ${orders.length}건`;
}

/* ─────────────────────────────────────────
   11. 차트 렌더링 (Canvas)
───────────────────────────────────────── */
function renderChart() {
  const canvas = document.getElementById('salesChart');
  const empty  = document.getElementById('chartEmpty');

  const days = RETENTION_DAYS[currentPeriod] || 30;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const data = snapshots
    .filter(s => s.ts >= cutoff)
    .sort((a, b) => a.ts - b.ts);

  if (data.length < 2) {
    canvas.style.display = 'none';
    empty.style.display  = 'flex';
    return;
  }

  canvas.style.display = 'block';
  empty.style.display  = 'none';

  const W = canvas.parentElement.clientWidth || 600;
  const H = 220;
  canvas.width  = W;
  canvas.height = H;

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  const PAD = { t: 20, r: 20, b: 36, l: 44 };
  const cW = W - PAD.l - PAD.r;
  const cH = H - PAD.t - PAD.b;

  // 그리드 배경
  ctx.fillStyle = 'rgba(28,28,46,.4)';
  ctx.roundRect(PAD.l - 4, PAD.t - 4, cW + 8, cH + 8, 8);
  ctx.fill();

  // y축 최대값
  const orders  = data.map(d => d.orders?.total || 0);
  const onSales = data.map(d => d.products?.onSale || 0);
  const maxY = Math.max(...orders, ...onSales, 1);

  // 그리드 선 (수평 4개)
  ctx.strokeStyle = 'rgba(46,46,69,.7)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = PAD.t + (cH / 4) * i;
    ctx.beginPath(); ctx.moveTo(PAD.l, y); ctx.lineTo(PAD.l + cW, y); ctx.stroke();
    const val = Math.round(maxY * (1 - i / 4));
    ctx.fillStyle = 'rgba(136,136,170,.7)';
    ctx.font = '10px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(val, PAD.l - 6, y + 3);
  }

  // x축 레이블 (날짜, 최대 8개)
  const step = Math.max(1, Math.floor(data.length / 8));
  ctx.fillStyle = 'rgba(136,136,170,.7)';
  ctx.font = '10px monospace';
  ctx.textAlign = 'center';
  data.forEach((d, i) => {
    if (i % step !== 0 && i !== data.length - 1) return;
    const x = PAD.l + (i / (data.length - 1)) * cW;
    const label = d.date.slice(5); // MM-DD
    ctx.fillText(label, x, H - PAD.b + 14);
  });

  // 라인 그리기 헬퍼
  function drawLine(vals, color, fillColor) {
    if (vals.length < 2) return;
    ctx.beginPath();
    vals.forEach((v, i) => {
      const x = PAD.l + (i / (vals.length - 1)) * cW;
      const y = PAD.t + cH - (v / maxY) * cH;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // 채우기 (그라데이션)
    ctx.lineTo(PAD.l + cW, PAD.t + cH);
    ctx.lineTo(PAD.l, PAD.t + cH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, PAD.t, 0, PAD.t + cH);
    grad.addColorStop(0, fillColor);
    grad.addColorStop(1, 'transparent');
    ctx.fillStyle = grad;
    ctx.fill();

    // 데이터 포인트 (많으면 생략)
    if (vals.length <= 30) {
      vals.forEach((v, i) => {
        const x = PAD.l + (i / (vals.length - 1)) * cW;
        const y = PAD.t + cH - (v / maxY) * cH;
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      });
    }
  }

  drawLine(onSales, '#1fd96a', 'rgba(31,217,106,.12)');
  drawLine(orders,  '#3d9eff', 'rgba(61,158,255,.12)');
}

/* ─────────────────────────────────────────
   12. 상품 테이블 렌더링
───────────────────────────────────────── */
function getStatusBadge(status) {
  const s = String(status || '');
  if (['S2','onsale','1'].includes(s)) return '<span class="badge badge-on">판매 중</span>';
  if (['S1','stopped','0'].includes(s)) return '<span class="badge badge-off">중지</span>';
  if (['S3','audit'].includes(s))       return '<span class="badge badge-pend">검수 중</span>';
  return `<span class="badge badge-off">${s || '-'}</span>`;
}

function renderProductTable(products) {
  const search = (document.getElementById('productSearch')?.value || '').toLowerCase();
  const filter = document.getElementById('productFilter')?.value || 'all';

  filteredProducts = products.filter(p => {
    const name = (p.GoodsName || p.ItemName || '').toLowerCase();
    const st   = p.Status || p.ItemStatus || '';
    const matchSearch = !search || name.includes(search);
    const matchFilter = filter === 'all' || st === filter;
    return matchSearch && matchFilter;
  });

  productTotal = filteredProducts.length;
  document.getElementById('productCountBadge').textContent = filteredProducts.length + '개';

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / ITEMS_PER_PAGE));
  if (productPage > totalPages) productPage = 1;
  const slice = filteredProducts.slice((productPage - 1) * ITEMS_PER_PAGE, productPage * ITEMS_PER_PAGE);

  const tbody = document.getElementById('productTbody');
  if (!slice.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="tbl-empty"><div class="tbl-empty-icon">📭</div>${search ? '검색 결과 없음' : '상품 없음'}</td></tr>`;
  } else {
    tbody.innerHTML = slice.map(p => {
      const name  = p.GoodsName || p.ItemName || '-';
      const code  = p.GoodsCode || p.ItemCode || '';
      const price = parseFloat(p.Price || p.StandardPrice || 0);
      const stock = p.StockQuantity ?? p.Quantity ?? '-';
      const status = p.Status || p.ItemStatus || '';
      const url  = code ? `https://www.qoo10.jp/si/${code}` : '#';
      return `<tr>
        <td class="td-name"><a href="${url}" target="_blank" title="${name}">${name}</a></td>
        <td class="td-mono">${price ? fmtJPY(price) : '-'}</td>
        <td class="td-mono">${fmtNum(typeof stock === 'number' ? stock : parseInt(stock) || 0)}</td>
        <td>${getStatusBadge(status)}</td>
      </tr>`;
    }).join('');
  }

  // 페이지네이션
  const pg = document.getElementById('productPagination');
  pg.style.display = totalPages > 1 ? 'flex' : 'none';
  document.getElementById('productPageInfo').textContent = `${productPage} / ${totalPages}`;
  document.getElementById('productPrev').disabled = productPage <= 1;
  document.getElementById('productNext').disabled = productPage >= totalPages;
}

/* ─────────────────────────────────────────
   13. 주문 테이블 렌더링
───────────────────────────────────────── */
function getOrderStatusBadge(code) {
  const s = String(code || '');
  if (['1','11','OrderNew','new','NEW'].includes(s))    return '<span class="badge badge-new">신규</span>';
  if (['2','21','shipping','Shipped'].includes(s))       return '<span class="badge badge-ship">배송 중</span>';
  if (['3','31','done','Done','Complete'].includes(s))   return '<span class="badge badge-done">완료</span>';
  if (['9','cancel','Cancel','Canceled'].includes(s))   return '<span class="badge badge-cancel">취소</span>';
  return `<span class="badge badge-off">${s || '-'}</span>`;
}

function renderOrderTable(orders) {
  const filter = document.getElementById('orderStatusFilter')?.value || 'all';
  const statusMap = {
    new: ['1','11','OrderNew','new','NEW'],
    shipping: ['2','21','shipping','Shipped'],
    done: ['3','31','done','Done','Complete'],
    cancel: ['9','cancel','Cancel','Canceled']
  };

  filteredOrders = orders.filter(o => {
    if (filter === 'all') return true;
    const s = String(o.OrderStatus || o.StatusCode || '');
    return (statusMap[filter] || []).includes(s);
  });

  orderTotal = filteredOrders.length;
  document.getElementById('orderCountBadge').textContent = filteredOrders.length + '건';

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / ITEMS_PER_PAGE));
  if (orderPage > totalPages) orderPage = 1;
  const slice = filteredOrders.slice((orderPage - 1) * ITEMS_PER_PAGE, orderPage * ITEMS_PER_PAGE);

  const tbody = document.getElementById('orderTbody');
  if (!slice.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="tbl-empty"><div class="tbl-empty-icon">🛒</div>주문 없음</td></tr>`;
  } else {
    tbody.innerHTML = slice.map(o => {
      const name   = o.GoodsName || o.ItemName || '-';
      const price  = parseFloat(o.OrderPrice || o.Price || 0);
      const date   = (o.OrderDate || o.RegDate || '').slice(0, 10);
      const status = o.OrderStatus || o.StatusCode || '';
      return `<tr>
        <td class="td-name" title="${name}">${name}</td>
        <td class="td-mono">${price ? fmtJPY(price) : '-'}</td>
        <td class="td-mono">${date}</td>
        <td>${getOrderStatusBadge(status)}</td>
      </tr>`;
    }).join('');
  }

  const pg = document.getElementById('orderPagination');
  pg.style.display = totalPages > 1 ? 'flex' : 'none';
  document.getElementById('orderPageInfo').textContent = `${orderPage} / ${totalPages}`;
  document.getElementById('orderPrev').disabled = orderPage <= 1;
  document.getElementById('orderNext').disabled = orderPage >= totalPages;
}

/* ─────────────────────────────────────────
   14. 마지막 새로고침 시각
───────────────────────────────────────── */
function updateLastFetch(ts) {
  const el = document.getElementById('lastFetch');
  const t  = ts || Date.now();
  const d  = new Date(t);
  el.textContent = '마지막 업데이트: ' + d.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/* ─────────────────────────────────────────
   15. 저장 용량 측정
───────────────────────────────────────── */
async function measureStorage() {
  try {
    const all = await storageGet(null);
    const snapsKey = JSON.stringify(all.qsmAnalyticsSnapshots || []);
    const prodKey  = JSON.stringify(all.qsmAnalyticsProductCache || {});
    const ordKey   = JSON.stringify(all.qsmAnalyticsOrderCache   || {});
    const totalStr = JSON.stringify(all);

    const snapBytes  = new TextEncoder().encode(snapsKey).length;
    const cacheBytes = new TextEncoder().encode(prodKey + ordKey).length;
    const totalBytes = new TextEncoder().encode(totalStr).length;
    const MAX = 10 * 1024 * 1024;

    document.getElementById('snapshotSize').textContent = fmtBytes(snapBytes);
    document.getElementById('snapshotFill').style.width = Math.min(100, snapBytes / MAX * 100).toFixed(1) + '%';
    document.getElementById('snapshotCount').textContent = `스냅샷 ${snapshots.length}개`;

    document.getElementById('cacheSize').textContent = fmtBytes(cacheBytes);
    document.getElementById('cacheFill').style.width  = Math.min(100, cacheBytes / MAX * 100).toFixed(1) + '%';
    document.getElementById('cacheFill').classList.toggle('warn', cacheBytes > 2 * 1024 * 1024);

    document.getElementById('totalSize').textContent = fmtBytes(totalBytes);
    const pct = totalBytes / MAX * 100;
    document.getElementById('totalFill').style.width = Math.min(100, pct).toFixed(1) + '%';
    document.getElementById('totalFill').classList.toggle('warn', pct > 70);

    // 용량 80% 초과 경고
    if (pct > 80) {
      document.getElementById('storageBannerMsg').textContent =
        `저장 용량이 ${pct.toFixed(0)}% 사용 중입니다. 오래된 데이터를 정리해주세요.`;
      document.getElementById('storageBanner').style.display = 'flex';
    }
  } catch (e) {
    console.warn('[QSM Analytics] 용량 측정 실패:', e.message);
  }
}

/* ─────────────────────────────────────────
   16. 데이터 정리 함수들
───────────────────────────────────────── */
async function cleanByPeriod() {
  const before = snapshots.length;
  snapshots = trimSnapshotsByPeriod(snapshots, config.retentionPeriod);
  await storageSet({ qsmAnalyticsSnapshots: snapshots });
  const removed = before - snapshots.length;
  renderChart();
  await measureStorage();
  toast(`✅ 스냅샷 ${removed}개 삭제 완료 (${snapshots.length}개 유지)`, 'ok');
  document.getElementById('retentionBanner').classList.remove('show');
}

async function cleanCache() {
  await storageRemove(['qsmAnalyticsProductCache','qsmAnalyticsOrderCache']);
  cachedProducts = [];
  cachedOrders   = [];
  await measureStorage();
  toast('✅ 캐시 삭제 완료', 'ok');
}

async function cleanAll() {
  snapshots = [];
  cachedProducts = [];
  cachedOrders   = [];
  await storageRemove(['qsmAnalyticsSnapshots','qsmAnalyticsProductCache','qsmAnalyticsOrderCache']);
  renderKPI([], []);
  renderProductTable([]);
  renderOrderTable([]);
  renderChart();
  await measureStorage();
  document.getElementById('retentionBanner').classList.remove('show');
  toast('✅ 모든 분석 데이터 삭제 완료', 'ok');
}

/* ─────────────────────────────────────────
   17. 확인 모달
───────────────────────────────────────── */
let _confirmResolve = null;
function showConfirm({ icon, title, desc, detail, confirmText = '삭제', confirmClass = 'primary' }) {
  return new Promise(resolve => {
    _confirmResolve = resolve;
    document.getElementById('modalIcon').textContent = icon || '⚠️';
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalDesc').textContent  = desc;
    const detailEl = document.getElementById('modalDetail');
    if (detail) { detailEl.innerHTML = detail; detailEl.style.display = 'block'; }
    else { detailEl.style.display = 'none'; }
    document.getElementById('modalConfirm').textContent = confirmText;
    document.getElementById('modalConfirm').className = 'modal-btn ' + confirmClass;
    document.getElementById('confirmModal').classList.add('show');
  });
}

/* ─────────────────────────────────────────
   18. 보존 기간 UI 동기화
───────────────────────────────────────── */
function syncRetentionUI() {
  document.querySelectorAll('.retention-opt').forEach(el => {
    const period = el.dataset.period;
    el.classList.toggle('selected', period === config.retentionPeriod);
  });
}

/* ─────────────────────────────────────────
   19. 초기화
───────────────────────────────────────── */
async function init() {
  // API 키 확인
  const creds = await storageGet(['qsmApiKey','qsmUserId','qsmPassword']);
  if (!creds.qsmApiKey || !creds.qsmUserId) {
    document.getElementById('mainPage').style.display = 'none';
    document.getElementById('emptyPage').style.display = 'flex';
    return;
  }

  // config 로드
  const d = await storageGet(['qsmAnalyticsConfig','qsmAnalyticsSnapshots']);
  config    = Object.assign({ retentionPeriod: '1month', lastCleanupNotice: 0 }, d.qsmAnalyticsConfig || {});
  snapshots = Array.isArray(d.qsmAnalyticsSnapshots) ? d.qsmAnalyticsSnapshots : [];

  syncRetentionUI();
  await loadCachedData();
  await checkRetention();
  await measureStorage();
}

/* ─────────────────────────────────────────
   20. 이벤트 바인딩
───────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  init().catch(e => { console.error('[QSM Analytics] 초기화 오류:', e); toast('초기화 오류: ' + e.message, 'err'); });

  // 새로고침 버튼
  document.getElementById('btnFetch').addEventListener('click', fetchLiveData);

  // 설정 버튼
  document.getElementById('btnSettings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage?.() ||
    chrome.tabs.create({ url: chrome.runtime.getURL('pages/settings.html') });
  });

  // 빈 화면 → 설정
  document.getElementById('btnGoSettings')?.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('pages/settings.html') });
  });

  // 기간 버튼
  document.querySelectorAll('.period-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentPeriod = btn.dataset.period;
      renderChart();
    });
  });

  // 상품 검색 / 필터
  document.getElementById('productSearch').addEventListener('input', () => { productPage = 1; renderProductTable(cachedProducts); });
  document.getElementById('productFilter').addEventListener('change', () => { productPage = 1; renderProductTable(cachedProducts); });

  // 주문 필터
  document.getElementById('orderStatusFilter').addEventListener('change', () => { orderPage = 1; renderOrderTable(cachedOrders); });

  // 상품 페이지네이션
  document.getElementById('productPrev').addEventListener('click', () => { if (productPage > 1) { productPage--; renderProductTable(cachedProducts); } });
  document.getElementById('productNext').addEventListener('click', () => {
    const tp = Math.ceil(filteredProducts.length / ITEMS_PER_PAGE);
    if (productPage < tp) { productPage++; renderProductTable(cachedProducts); }
  });

  // 주문 페이지네이션
  document.getElementById('orderPrev').addEventListener('click', () => { if (orderPage > 1) { orderPage--; renderOrderTable(cachedOrders); } });
  document.getElementById('orderNext').addEventListener('click', () => {
    const tp = Math.ceil(filteredOrders.length / ITEMS_PER_PAGE);
    if (orderPage < tp) { orderPage++; renderOrderTable(cachedOrders); }
  });

  // 보존 기간 선택
  document.querySelectorAll('.retention-opt').forEach(el => {
    el.addEventListener('click', async () => {
      const period = el.dataset.period;
      config.retentionPeriod = period;
      await storageSet({ qsmAnalyticsConfig: config });
      syncRetentionUI();
      toast('✅ 보존 기간 변경됨: ' + { '1month': '1개월', '6months': '6개월', '1year': '1년' }[period], 'ok');
      await checkRetention();
    });
  });

  // 배너 dismiss
  document.getElementById('btnRetentionDismiss').addEventListener('click', () => {
    document.getElementById('retentionBanner').classList.remove('show');
  });
  document.getElementById('btnStorageDismiss').addEventListener('click', () => {
    document.getElementById('storageBanner').style.display = 'none';
  });

  // 보존기간 외 데이터 삭제 (배너 버튼)
  document.getElementById('btnRetentionCleanup').addEventListener('click', async () => {
    const days  = RETENTION_DAYS[config.retentionPeriod] || 30;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const old   = snapshots.filter(s => s.ts < cutoff);
    const ok = await showConfirm({
      icon: '🧹', title: '데이터 정리',
      desc: `보존 기간(${days}일)을 초과한 오래된 스냅샷을 삭제합니다.`,
      detail: `<strong>삭제 대상: ${old.length}개</strong> 스냅샷<br>유지 데이터: ${snapshots.length - old.length}개<br><br>이 작업은 되돌릴 수 없습니다.`,
      confirmText: '삭제하기'
    });
    if (ok) await cleanByPeriod();
  });

  // 버튼: 보존기간 외 삭제 (데이터 관리 섹션)
  document.getElementById('btnCleanByPeriod').addEventListener('click', async () => {
    const days   = RETENTION_DAYS[config.retentionPeriod] || 30;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const old    = snapshots.filter(s => s.ts < cutoff);
    if (!old.length) { toast('삭제할 데이터가 없습니다 (기간 내 데이터만 있음)', 'ok'); return; }
    const ok = await showConfirm({
      icon: '📅', title: '기간 외 데이터 삭제',
      desc: `보존 기간(${days}일) 이전의 스냅샷 ${old.length}개를 삭제합니다.`,
      detail: `유지 데이터: ${snapshots.length - old.length}개`,
      confirmText: '삭제'
    });
    if (ok) await cleanByPeriod();
  });

  // 버튼: 캐시 삭제
  document.getElementById('btnCleanCache').addEventListener('click', async () => {
    const ok = await showConfirm({
      icon: '🗑️', title: '캐시 삭제',
      desc: '상품 목록과 주문 내역 캐시를 삭제합니다. 다음 새로고침 시 다시 받아옵니다.',
      confirmText: '삭제', confirmClass: 'ghost'
    });
    if (ok) await cleanCache();
  });

  // 버튼: 전체 삭제
  document.getElementById('btnCleanAll').addEventListener('click', async () => {
    const ok = await showConfirm({
      icon: '⚠️', title: '모든 분석 데이터 삭제',
      desc: '스냅샷 데이터와 캐시를 전부 삭제합니다. 이 작업은 되돌릴 수 없습니다.',
      detail: `<strong style="color:#ff7a2f">삭제 대상:</strong> 스냅샷 ${snapshots.length}개 + 상품/주문 캐시`,
      confirmText: '⚠️ 전체 삭제', confirmClass: 'primary'
    });
    if (ok) await cleanAll();
  });

  // 용량 다시 측정
  document.getElementById('btnRefreshStorage').addEventListener('click', async () => {
    await measureStorage();
    toast('용량 측정 완료', 'ok');
  });

  // 확인 모달 버튼
  document.getElementById('modalConfirm').addEventListener('click', () => {
    document.getElementById('confirmModal').classList.remove('show');
    if (_confirmResolve) { _confirmResolve(true); _confirmResolve = null; }
  });
  document.getElementById('modalCancel').addEventListener('click', () => {
    document.getElementById('confirmModal').classList.remove('show');
    if (_confirmResolve) { _confirmResolve(false); _confirmResolve = null; }
  });

  // 윈도우 리사이즈 → 차트 재렌더
  window.addEventListener('resize', () => {
    if (snapshots.length) renderChart();
  });
});
