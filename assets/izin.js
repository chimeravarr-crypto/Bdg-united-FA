/* ==========================================================================
   Badung United Football Academy — Portal Siswa (v3 Aman & Ramah Anak)
   - Verifikasi server-side (POST action: 'portal_verify') + portalToken
   - 3 Cara Isi Kode Member: Kamera QR/Barcode, Pilih Foto Kartu dari Galeri HP,
     atau Ketik Manual (+ auto-isi dari URL ?code=BUFA-XXXXXX)
   - 3 Pilihan Besar Tanggal Lahir (Tanggal / Bulan / Tahun)
   - Tanggal WITA (Asia/Makassar) + Tombol Cepat Hari Ini / Besok
   - Riwayat Izin Saya (Menunggu / Tercatat di Absensi)
   ========================================================================== */

const LEAVE_CONFIG = {
  ACADEMY_NAME: 'Badung United Football Academy',
  SYNC_URL: 'https://script.google.com/macros/s/AKfycbw8lsDu7RW93wUvQaHfSeuE6ZuZUZKi8O5EcW6pPvqnOyfZYZ4-7ut5kuHdhKj-mgSqhA/exec',
  ADMIN_WA_FALLBACK: '62895386867457',
  TOKEN_KEY: 'bufa_portal_token_v3',
  LEGACY_REMEMBER_KEY: 'bufa_portal_member_v1'
};

const PORTAL_LIB_URLS = {
  jsqr: 'assets/vendor/jsqr.js',
  html5qrcode: 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js'
};

const _portalLibPromises = {};
let activeAdminWa = LEAVE_CONFIG.ADMIN_WA_FALLBACK;
let activePortalToken = '';
let portalSessionRemembered = false;
let verifiedStudent = null;
let portalTournaments = [];
let portalMyLeaves = [];
let sessionDays = ['Selasa', 'Kamis', 'Sabtu'];
let lastSubmittedLeave = null;
let activePortalTab = 'jadwal';
let showAllKuTournaments = false;
let toastTimer = null;
let portalQrScanner = null;

/* ---------------- Helpers ---------------- */
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safePhotoUrlRaw(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('https://lh3.googleusercontent.com/') ||
      s.startsWith('https://drive.google.com/') ||
      /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(s) ||
      s.startsWith('assets/')) {
    return s;
  }
  return '';
}

function safePhotoUrl(url) {
  const raw = safePhotoUrlRaw(url);
  return raw ? escapeHtml(raw) : '';
}

function getLocalYmd(dateObj = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Makassar',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(dateObj);
  } catch (e) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}

function getLocalYear(dateObj = new Date()) {
  return Number(getLocalYmd(dateObj).slice(0, 4)) || new Date().getFullYear();
}

function addDaysYmd(ymd, deltaDays) {
  const p = String(ymd || '').split('-').map(Number);
  if (p.length !== 3 || p.some(Number.isNaN)) return getLocalYmd();
  const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + deltaDays));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function ensurePortalLib(key) {
  if (key === 'jsqr' && window.jsQR) return Promise.resolve(true);
  if (key === 'html5qrcode' && window.Html5Qrcode) return Promise.resolve(true);
  if (_portalLibPromises[key]) return _portalLibPromises[key];
  const src = PORTAL_LIB_URLS[key];
  if (!src) return Promise.resolve(false);
  _portalLibPromises[key] = new Promise(resolve => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve(true);
    s.onerror = () => { delete _portalLibPromises[key]; resolve(false); };
    document.head.appendChild(s);
  });
  return _portalLibPromises[key];
}

function normalizeWaNumber(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return '62' + digits.slice(1);
  if (digits.startsWith('62')) return digits;
  return '62' + digits;
}

function formatWaDisplay(raw) {
  const norm = normalizeWaNumber(raw);
  if (!norm) return '';
  return '+' + norm.replace(/^(\d{2})(\d{3})(\d{4})(\d+)$/, '$1 $2-$3-$4');
}

function normalizeMemberCode(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!clean) return '';
  if (/^\d+$/.test(clean)) return `BUFA-${clean}`;
  if (clean.startsWith('BUFA') && !clean.startsWith('BUFA-')) {
    return 'BUFA-' + clean.slice(4).replace(/^-+/, '');
  }
  return clean;
}

function extractMemberCodeFromScan(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return '';
  const m = s.match(/BUFA-[A-Z0-9]{3,12}/i);
  if (m) return m[0].toUpperCase();
  try {
    const u = new URL(s);
    const param = u.searchParams.get('code') || u.searchParams.get('member');
    if (param) return normalizeMemberCode(param);
  } catch (e) {}
  return normalizeMemberCode(s);
}

function formatDateId(dateStr) {
  if (!dateStr) return '-';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return dateStr;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const mIdx = Number(parts[1]) - 1;
  return `${Number(parts[2])} ${months[mIdx] || parts[1]} ${parts[0]}`;
}

function getDayNameId(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return '';
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const names = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  return names[d.getDay()] || '';
}

function friendlyError(err, fallback) {
  const m = String((err && err.message) || err || '').toLowerCase();
  if (m.includes('abort') || m.includes('timeout')) return 'Koneksi internet agak lambat. Coba ulangi sebentar lagi ya.';
  if (m.includes('failed to fetch') || m.includes('network') || m.includes('load failed')) return 'Sinyal internet terputus. Cek paket data atau Wi-Fi dulu ya.';
  return fallback || 'Ada gangguan sementara. Silakan coba lagi ya.';
}

function showToast(msg) {
  const el = document.getElementById('toastBar');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 3600);
}

function setVerifyAlert(msg) {
  const box = document.getElementById('verifyAlertBox');
  if (!box) return;
  if (!msg) {
    box.classList.add('is-hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('is-hidden');
}

function setScanFeedback(tone, msg) {
  const box = document.getElementById('scanFeedbackBox');
  if (!box) return;
  if (!msg) {
    box.className = 'scan-feedback-box is-hidden';
    box.textContent = '';
    return;
  }
  box.className = `scan-feedback-box is-${tone || 'info'}`;
  box.textContent = msg;
}

function setLeaveAlert(msg) {
  const box = document.getElementById('leaveAlertBox');
  if (!box) return;
  if (!msg) {
    box.classList.add('is-hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('is-hidden');
}

function setCloudChip(status, text) {
  const chip = document.getElementById('cloudStatusChip');
  if (!chip) return;
  if (status === 'connected') {
    chip.className = 'cloud-status-chip';
    chip.textContent = text || '✓ Siap Digunakan';
  } else if (status === 'offline') {
    chip.className = 'cloud-status-chip is-warn';
    chip.textContent = text || 'Cek Internet';
  } else {
    chip.className = 'cloud-status-chip';
    chip.textContent = text || 'Menghubungkan...';
  }
}

function openAdminWhatsApp(customMessage) {
  const waNum = normalizeWaNumber(activeAdminWa);
  if (!waNum) {
    showToast('Nomor WhatsApp Admin belum tersedia.');
    return;
  }
  const msg = customMessage || `Halo Admin ${LEAVE_CONFIG.ACADEMY_NAME}, saya butuh bantuan terkait Portal Siswa / Kode Member / Jadwal Turnamen.`;
  window.open(`https://wa.me/${waNum}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
}

/* ---------------- 3 Big Dropdowns untuk Tanggal Lahir ---------------- */
const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

function initDobDropdowns() {
  const daySel = document.getElementById('dobDay');
  const monthSel = document.getElementById('dobMonth');
  const yearSel = document.getElementById('dobYear');
  if (!daySel || !monthSel || !yearSel) return;

  const curYear = getLocalYear();
  monthSel.innerHTML = '<option value="">Bulan</option>' +
    MONTH_NAMES_ID.map((m, idx) => `<option value="${String(idx + 1).padStart(2, '0')}">${m}</option>`).join('');

  const minYear = curYear - 25;
  const maxYear = curYear - 4;
  let yHtml = '<option value="">Tahun</option>';
  for (let y = maxYear; y >= minYear; y--) {
    yHtml += `<option value="${y}">${y}</option>`;
  }
  yearSel.innerHTML = yHtml;

  const refreshDays = () => {
    const prev = daySel.value;
    const m = Number(monthSel.value) || 1;
    const y = Number(yearSel.value) || 2016;
    const maxDay = new Date(y, m, 0).getDate();
    let dHtml = '<option value="">Tgl</option>';
    for (let d = 1; d <= maxDay; d++) {
      const ds = String(d).padStart(2, '0');
      dHtml += `<option value="${ds}" ${prev === ds ? 'selected' : ''}>${d}</option>`;
    }
    daySel.innerHTML = dHtml;
  };

  refreshDays();
  monthSel.addEventListener('change', refreshDays);
  yearSel.addEventListener('change', refreshDays);
}

function getSelectedDobYmd() {
  const d = document.getElementById('dobDay')?.value || '';
  const m = document.getElementById('dobMonth')?.value || '';
  const y = document.getElementById('dobYear')?.value || '';
  if (!d || !m || !y) return '';
  return `${y}-${m}-${d}`;
}

/* ---------------- Sesi & Quick Date Chips ---------------- */
function populateSessionOptions() {
  const sel = document.getElementById('inputLeaveSession');
  if (!sel) return;
  sel.innerHTML = sessionDays.map((day, idx) =>
    `<option value="${idx + 1}">Sesi ${idx + 1} (${escapeHtml(day)})</option>`
  ).join('');
  autoMatchSessionByDate(document.getElementById('inputLeaveDate')?.value || '');
}

function autoMatchSessionByDate(dateStr) {
  const sel = document.getElementById('inputLeaveSession');
  if (!sel || !dateStr) return;
  const dayName = getDayNameId(dateStr).toLowerCase();
  if (!dayName) return;
  const idx = sessionDays.findIndex(d => String(d || '').trim().toLowerCase() === dayName);
  if (idx !== -1) sel.value = String(idx + 1);
}

function syncQuickDateChips(dateVal) {
  const today = getLocalYmd();
  const tomorrow = addDaysYmd(today, 1);
  const bToday = document.getElementById('btnDateToday');
  const bTom = document.getElementById('btnDateTomorrow');
  const bCust = document.getElementById('btnDateCustom');
  if (bToday) bToday.classList.toggle('is-active', dateVal === today);
  if (bTom) bTom.classList.toggle('is-active', dateVal === tomorrow);
  if (bCust) bCust.classList.toggle('is-active', dateVal !== today && dateVal !== tomorrow);
}

/* ---------------- Portal Token Storage (Tanpa Simpan Tanggal Lahir!) ---------------- */
function savePortalToken(token) {
  activePortalToken = token || '';
  try {
    localStorage.removeItem(LEAVE_CONFIG.LEGACY_REMEMBER_KEY);
    if (token) localStorage.setItem(LEAVE_CONFIG.TOKEN_KEY, token);
    else localStorage.removeItem(LEAVE_CONFIG.TOKEN_KEY);
  } catch (e) {}
}

function loadSavedPortalToken() {
  try {
    localStorage.removeItem(LEAVE_CONFIG.LEGACY_REMEMBER_KEY);
    return localStorage.getItem(LEAVE_CONFIG.TOKEN_KEY) || '';
  } catch (e) {
    return '';
  }
}

/* ---------------- Server API (Strict JSON, Zero Fake Success) ---------------- */
async function portalApiPost(bodyObj, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(LEAVE_CONFIG.SYNC_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(bodyObj),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text || '{}'); } catch (e) { throw new Error('Respons server tidak terbaca.'); }
    return json;
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function fetchPublicInfo() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(`${LEAVE_CONFIG.SYNC_URL}?mode=public_info`, {
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return;
    const data = JSON.parse((await res.text()) || '{}');
    if (data && data.settings) {
      applyPortalSettings(data.settings);
    }
    setCloudChip('connected', '✓ Terhubung');
  } catch (e) {
    setCloudChip('offline', 'Cek Internet');
  }
}

function applyPortalSettings(stSet) {
  if (!stSet) return;
  if (stSet.adminWaPhone && normalizeWaNumber(stSet.adminWaPhone)) {
    activeAdminWa = stSet.adminWaPhone;
    const waLabel = document.getElementById('adminWaInlineText');
    if (waLabel) waLabel.textContent = formatWaDisplay(activeAdminWa);
  }
  if (Array.isArray(stSet.sessionDays) && stSet.sessionDays.length === 3) {
    sessionDays = stSet.sessionDays;
    populateSessionOptions();
  }
  if (stSet.customLogo) {
    const safeLogo = safePhotoUrlRaw(stSet.customLogo);
    if (safeLogo) {
      document.querySelectorAll('.brand-crest').forEach(img => { img.src = safeLogo; });
    }
  }
}

/* ---------------- Scan Kartu Member (Kamera & Galeri HP) ---------------- */
function stopPortalCamera() {
  if (portalQrScanner) {
    try {
      portalQrScanner.stop().then(() => portalQrScanner.clear()).catch(() => {});
    } catch (e) {}
    portalQrScanner = null;
  }
}

function closePortalScannerModal() {
  stopPortalCamera();
  const modal = document.getElementById('portalScannerModal');
  if (modal) modal.classList.add('is-hidden');
}

function applyDecodedMemberCode(rawText, sourceLabel) {
  const code = extractMemberCodeFromScan(rawText);
  if (!code || code.length < 5) {
    setScanFeedback('warn', 'Kode di kartu belum terbaca dengan benar. Coba foto kartu yang lebih jelas atau ketik kodenya di kolom bawah ya.');
    return false;
  }
  const inp = document.getElementById('inputMemberCode');
  if (inp) inp.value = code;
  setVerifyAlert('');
  setScanFeedback('success', `✓ Kode Member ${code} berhasil terbaca dari ${sourceLabel}! Sekarang tinggal pilih Tanggal Lahir lalu tekan Masuk.`);
  showToast(`✓ Kode ${code} otomatis terisi!`);
  const daySel = document.getElementById('dobDay');
  if (daySel && !daySel.value) {
    daySel.focus();
  }
  return true;
}

async function openPortalCameraScanner() {
  const modal = document.getElementById('portalScannerModal');
  const box = document.getElementById('portalQrReaderBox');
  if (!modal || !box) return;
  modal.classList.remove('is-hidden');
  box.innerHTML = '<span>Menyiapkan kamera...</span>';

  await ensurePortalLib('html5qrcode');
  if (!window.Html5Qrcode) {
    box.innerHTML = '<div style="padding:16px;color:#fde68a;">Kamera belum siap dimuat. Gunakan tombol <strong>Pilih Foto Kartu dari Galeri HP</strong> di bawah ya.</div>';
    return;
  }

  box.innerHTML = '<div id="portalQrReaderInner" style="width:100%;"></div>';
  try {
    const formats = window.Html5QrcodeSupportedFormats ? [
      Html5QrcodeSupportedFormats.QR_CODE,
      Html5QrcodeSupportedFormats.CODE_128,
      Html5QrcodeSupportedFormats.CODE_39,
      Html5QrcodeSupportedFormats.EAN_13
    ] : undefined;
    portalQrScanner = new Html5Qrcode('portalQrReaderInner', {
      formatsToSupport: formats,
      experimentalFeatures: { useBarCodeDetectorIfSupported: true },
      verbose: false
    });
    await portalQrScanner.start(
      { facingMode: 'environment' },
      {
        fps: 15,
        qrbox: (vw, vh) => {
          const w = Math.max(180, Math.min(Math.floor(vw * 0.85), 320));
          const h = Math.max(150, Math.min(Math.floor(vh * 0.65), 240));
          return { width: w, height: h };
        },
        videoConstraints: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
      },
      decodedText => {
        closePortalScannerModal();
        applyDecodedMemberCode(decodedText, 'Kamera');
      },
      () => {}
    );
  } catch (err) {
    box.innerHTML = '<div style="padding:16px;color:#fde68a;">Kamera tidak bisa dibuka di browser ini (pastikan izin kamera aktif). Coba pakai tombol <strong>Pilih Foto Kartu dari Galeri HP</strong> di bawah!</div>';
  }
}

async function tryNativeDetectorPortal(source) {
  if (!('BarcodeDetector' in window)) return null;
  try {
    const det = new BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] });
    const res = await det.detect(source);
    if (res && res.length > 0 && res[0].rawValue) return res[0].rawValue;
  } catch (e) {}
  return null;
}

function tryJsQrPortal(canvas) {
  if (!window.jsQR || !canvas) return null;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const hit = window.jsQR(imgData.data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
    if (hit && hit.data) return hit.data;
  } catch (e) {}
  return null;
}

function canvasToPngFilePortal(canvas, name) {
  return new Promise(resolve => {
    canvas.toBlob(blob => resolve(blob ? new File([blob], name, { type: 'image/png' }) : null), 'image/png');
  });
}

async function decodeMemberCardFromGalleryFile(file) {
  const fname = String(file && file.name || '').toLowerCase();
  const ftype = String(file && file.type || '').toLowerCase();
  if (fname.endsWith('.heic') || fname.endsWith('.heif') || ftype.includes('heic') || ftype.includes('heif')) {
    throw new Error('HEIC_UNSUPPORTED');
  }

  await ensurePortalLib('jsqr');

  let bitmap = null;
  try {
    if (window.createImageBitmap) bitmap = await createImageBitmap(file);
  } catch (e) {}

  try {
    if (bitmap) {
      const nativeHit = await tryNativeDetectorPortal(bitmap);
      if (nativeHit) return nativeHit;
    }

    const img = bitmap || await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('IMAGE_LOAD_FAILED')); };
      im.src = url;
    });

    const iw = img.width || img.naturalWidth;
    const ih = img.height || img.naturalHeight;

    const makeCropCanvas = (sx, sy, sw, sh, maxDim, bwBoost) => {
      const scale = Math.min(1.5, maxDim / Math.max(1, sw, sh));
      const cw = Math.max(80, Math.round(sw * scale));
      const ch = Math.max(80, Math.round(sh * scale));
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.imageSmoothingEnabled = !bwBoost;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
      if (bwBoost) {
        const idata = ctx.getImageData(0, 0, cw, ch);
        const d = idata.data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const thresh = (sum / (d.length / 4)) * 0.88;
        for (let i = 0; i < d.length; i += 4) {
          const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const v = g < thresh ? 0 : 255;
          d[i] = d[i + 1] = d[i + 2] = v;
          d[i + 3] = 255;
        }
        ctx.putImageData(idata, 0, 0);
      }
      return c;
    };

    // Multi-stage crops tailored for Badung United HD Member Card (QR di kanan bawah) + screenshot / foto biasa
    const crops = [
      { c: makeCropCanvas(Math.floor(iw * 0.58), Math.floor(ih * 0.72), Math.ceil(iw * 0.42), Math.ceil(ih * 0.28), 800, false), name: 'qr_br.png' },
      { c: makeCropCanvas(0, Math.floor(ih * 0.72), iw, Math.ceil(ih * 0.28), 1400, false), name: 'bottom_strip.png' },
      { c: makeCropCanvas(0, 0, iw, ih, 1100, false), name: 'full_1100.png' },
      { c: makeCropCanvas(0, 0, iw, ih, 680, false), name: 'full_680.png' },
      { c: makeCropCanvas(Math.floor(iw * 0.1), Math.floor(ih * 0.18), Math.ceil(iw * 0.8), Math.ceil(ih * 0.64), 1000, false), name: 'center.png' },
      { c: makeCropCanvas(Math.floor(iw * 0.58), Math.floor(ih * 0.72), Math.ceil(iw * 0.42), Math.ceil(ih * 0.28), 800, true), name: 'qr_br_bw.png' },
      { c: makeCropCanvas(0, Math.floor(ih * 0.72), iw, Math.ceil(ih * 0.28), 1400, true), name: 'bottom_bw.png' }
    ];

    // Stage 1: Bundled local jsQR (instant, works identically on iOS Safari & Android Chrome)
    for (const item of crops) {
      const qrHit = tryJsQrPortal(item.c);
      if (qrHit) return qrHit;
    }

    // Stage 2: Native hardware BarcodeDetector on crops
    for (const item of crops) {
      const detHit = await tryNativeDetectorPortal(item.c);
      if (detHit) return detHit;
    }

    // Stage 3: Fallback ke Html5Qrcode untuk Kartu Member lama yang hanya punya Barcode garis (tanpa QR)
    await ensurePortalLib('html5qrcode');
    if (window.Html5Qrcode) {
      let hiddenHost = document.getElementById('portalHiddenDecoderHost');
      if (!hiddenHost) {
        hiddenHost = document.createElement('div');
        hiddenHost.id = 'portalHiddenDecoderHost';
        hiddenHost.style.display = 'none';
        document.body.appendChild(hiddenHost);
      }
      const formats = window.Html5QrcodeSupportedFormats ? [
        Html5QrcodeSupportedFormats.QR_CODE,
        Html5QrcodeSupportedFormats.CODE_128,
        Html5QrcodeSupportedFormats.CODE_39,
        Html5QrcodeSupportedFormats.EAN_13
      ] : undefined;
      const scanner = new Html5Qrcode('portalHiddenDecoderHost', {
        formatsToSupport: formats,
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false
      });
      try {
        try { return await scanner.scanFile(file, false); } catch (e) {}
        for (const item of crops.slice(0, 4)) {
          const pngFile = await canvasToPngFilePortal(item.c, item.name);
          if (!pngFile) continue;
          try { return await scanner.scanFile(pngFile, false); } catch (e) {}
        }
      } finally {
        try { await scanner.clear(); } catch (e) {}
      }
    }

    throw new Error('NOT_FOUND');
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      try { bitmap.close(); } catch (e) {}
    }
  }
}

async function handleGalleryPhotoPick(file) {
  if (!file) return;
  closePortalScannerModal();
  setVerifyAlert('');
  setScanFeedback('info', '⏳ Sedang membaca kode dari foto Kartu Member...');
  try {
    const decoded = await decodeMemberCardFromGalleryFile(file);
    applyDecodedMemberCode(decoded, 'Foto Kartu di Galeri');
  } catch (err) {
    if (err && err.message === 'HEIC_UNSUPPORTED') {
      setScanFeedback('warn', 'Foto format HEIC (iPhone) belum terbaca langsung. Coba screenshot Kartu Member-nya lalu pilih gambar screenshot tersebut, atau ketik kodenya di bawah ya.');
    } else {
      setScanFeedback('warn', 'Kode QR / Barcode belum terbaca dari foto ini. Pastikan foto Kartu Member terang & tidak terpotong di bagian bawah, atau ketik kodenya di bawah ya.');
    }
  }
}

/* ---------------- Portal Tabs (Jadwal & Skuad vs Ajukan Izin) ---------------- */
function switchPortalTab(tab) {
  activePortalTab = tab === 'izin' ? 'izin' : 'jadwal';
  const btnJadwal = document.getElementById('btnPortalTabJadwal');
  const btnIzin = document.getElementById('btnPortalTabIzin');
  const secJadwal = document.getElementById('portalTabJadwal');
  const secIzin = document.getElementById('portalTabIzin');

  if (btnJadwal) btnJadwal.classList.toggle('is-active', activePortalTab === 'jadwal');
  if (btnIzin) btnIzin.classList.toggle('is-active', activePortalTab === 'izin');
  if (secJadwal) secJadwal.classList.toggle('is-hidden', activePortalTab !== 'jadwal');
  if (secIzin) secIzin.classList.toggle('is-hidden', activePortalTab !== 'izin');

  if (activePortalTab === 'jadwal' && verifiedStudent) {
    renderPortalTournaments();
  } else if (activePortalTab === 'izin' && verifiedStudent) {
    renderMyLeaves();
  }
}

/* ---------------- Render Jadwal Turnamen & Skuad ---------------- */
function getPositionGroupOrder(pos) {
  const p = String(pos || '').toLowerCase();
  if (p.includes('kiper') || p.includes('gawang')) return { idx: 1, label: 'Kiper' };
  if (p.includes('bek') || p.includes('defender')) return { idx: 2, label: 'Bek' };
  if (p.includes('gelandang') || p.includes('midfielder')) return { idx: 3, label: 'Gelandang' };
  if (p.includes('penyerang') || p.includes('striker')) return { idx: 4, label: 'Penyerang' };
  return { idx: 5, label: 'Pemain' };
}

function sortPlayersByPosAndName(players) {
  return [...players].sort((a, b) => {
    const posDiff = getPositionGroupOrder(a.posisi).idx - getPositionGroupOrder(b.posisi).idx;
    if (posDiff !== 0) return posDiff;
    return String(a.nama || '').localeCompare(String(b.nama || ''), 'id');
  });
}

function extractPortalKuNum(kuStr) {
  const m = String(kuStr || '').match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 99;
}

function parseTournamentKus(trn) {
  const rawKus = trn && Array.isArray(trn.kus) && trn.kus.length > 0 ? trn.kus : null;
  const found = new Set();
  let isAll = false;

  const parseToken = token => {
    const t = String(token || '').trim().toUpperCase();
    if (!t) return;
    if (t === 'ALL' || t === 'SEMUA' || t === 'SEMUA KU') {
      isAll = true;
      return;
    }
    const cleaned = t.replace(/^KU[-\s]*/i, '');
    const rangeMatch = cleaned.match(/^(\d+)\s*(?:-|–|—|S\/D|SD)\s*(?:KU[-\s]*)?(\d+)$/i);
    if (rangeMatch) {
      let a = parseInt(rangeMatch[1], 10);
      let b = parseInt(rangeMatch[2], 10);
      if (a > b) { const tmp = a; a = b; b = tmp; }
      const lo = Math.max(6, a);
      const hi = Math.min(20, b);
      for (let n = lo; n <= hi; n++) found.add('KU-' + n);
      return;
    }
    const singleMatch = cleaned.match(/^(\d+)$/);
    if (singleMatch) {
      const n = parseInt(singleMatch[1], 10);
      if (n >= 6 && n <= 20) found.add('KU-' + n);
    }
  };

  if (rawKus) {
    rawKus.forEach(parseToken);
  } else {
    const kuRaw = String((trn && trn.ku) || 'ALL').trim();
    if (!kuRaw || kuRaw.toUpperCase() === 'ALL') {
      isAll = true;
    } else {
      kuRaw.split(/[,;&]+/).forEach(parseToken);
    }
  }

  if (isAll || found.size === 0 || found.size >= 15) return ['ALL'];
  return [...found].sort((a, b) => extractPortalKuNum(a) - extractPortalKuNum(b));
}

function formatTournamentKuDisplay(trnOrKus) {
  const kus = Array.isArray(trnOrKus) ? parseTournamentKus({ kus: trnOrKus }) : parseTournamentKus(trnOrKus);
  if (kus.includes('ALL')) return 'Semua KU';
  if (kus.length === 1) return kus[0];
  if (kus.length === 2) return `${kus[0]} & ${kus[1]}`;
  const nums = kus.map(extractPortalKuNum).sort((a, b) => a - b);
  const runs = [];
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  if (runs.length === 1) return `KU-${runs[0][0]} s/d KU-${runs[0][1]}`;
  return runs.map(([a, b]) => (a === b ? `KU-${a}` : (b - a === 1 ? `KU-${a}, KU-${b}` : `KU-${a}–${b}`))).join(', ');
}

function tournamentMatchesKu(trn, ku) {
  if (!ku || ku === 'ALL') return true;
  const kus = parseTournamentKus(trn);
  return kus.includes('ALL') || kus.includes(ku);
}

function renderPortalTournaments() {
  if (!verifiedStudent) return;
  const myKu = verifiedStudent.ku || 'KU-12';
  const allTournaments = Array.isArray(portalTournaments) ? portalTournaments : [];
  const todayStr = getLocalYmd();

  const sorted = [...allTournaments].sort((a, b) => {
    const aPast = a.date && a.date < todayStr ? 1 : 0;
    const bPast = b.date && b.date < todayStr ? 1 : 0;
    if (aPast !== bPast) return aPast - bPast;
    return String(a.date || '').localeCompare(String(b.date || ''));
  });

  const myKuEvents = sorted.filter(t => t && tournamentMatchesKu(t, myKu));
  const visibleEvents = showAllKuTournaments ? sorted : myKuEvents;

  const countBadge = document.getElementById('portalTabJadwalCount');
  if (countBadge) {
    const upcomingMyKu = myKuEvents.filter(t => !t.date || t.date >= todayStr).length;
    countBadge.textContent = String(upcomingMyKu);
  }
  const btnMyKu = document.getElementById('btnScopeMyKu');
  const btnAllKu = document.getElementById('btnScopeAllKu');
  if (btnMyKu) {
    btnMyKu.textContent = `Khusus ${myKu}`;
    btnMyKu.classList.toggle('is-active', !showAllKuTournaments);
  }
  if (btnAllKu) {
    btnAllKu.classList.toggle('is-active', showAllKuTournaments);
  }

  const listEl = document.getElementById('portalTournamentList');
  if (!listEl) return;

  if (visibleEvents.length === 0) {
    listEl.innerHTML = `
      <div class="trn-empty-box">
        <div class="trn-empty-title">Belum Ada Jadwal Turnamen / Sparing untuk ${escapeHtml(showAllKuTournaments ? 'Semua KU' : myKu)}</div>
        <p class="trn-empty-desc">Begitu pelatih mengumumkan jadwal turnamen atau sparing untuk ${escapeHtml(myKu)}, daftar lengkap tim (Pemain Inti &amp; Cadangan) langsung muncul di sini.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = visibleEvents.map(trn => {
    const squadList = Array.isArray(trn.squad) ? trn.squad : [];
    const myEntry = squadList.find(p => p && p.id === verifiedStudent.id);
    const isMeInSquad = Boolean(myEntry);
    const myRole = myEntry ? myEntry.role : '';
    const hasSquadList = squadList.length > 0;
    const isSparing = trn.type === 'Sparing';
    const isPast = trn.date && trn.date < todayStr;
    const kus = parseTournamentKus(trn);
    const isMultiKu = kus.includes('ALL') || kus.length > 1;
    const matchesMyKu = tournamentMatchesKu(trn, myKu);
    const kuLabel = formatTournamentKuDisplay(kus);
    const kuPillsHtml = (!kus.includes('ALL') && kus.length <= 4)
      ? kus.map(k => `<span class="trn-pill is-ku">${escapeHtml(k)}</span>`).join('')
      : `<span class="trn-pill is-ku">${escapeHtml(kuLabel)}</span>`;
    const dayName = getDayNameId(trn.date);

    let bannerClass = 'is-tbd';
    let bannerText = 'Daftar tim pertandingan segera diumumkan pelatih';
    if (isMeInSquad && myRole === 'cadangan') {
      bannerClass = 'is-in-reserve';
      bannerText = '★ KAMU MASUK TIM — PEMAIN CADANGAN!';
    } else if (isMeInSquad) {
      bannerClass = 'is-in';
      bannerText = '★ KAMU MASUK TIM — PEMAIN INTI!';
    } else if (hasSquadList && matchesMyKu) {
      bannerClass = 'is-out';
      bannerText = 'Belum masuk daftar tim kali ini — Tetap semangat latihan ya!';
    } else if (hasSquadList) {
      bannerClass = 'is-out';
      bannerText = `Jadwal khusus ${kuLabel}`;
    }

    const intiPlayers = sortPlayersByPosAndName(squadList.filter(p => p && p.role !== 'cadangan'));
    const cadanganPlayers = sortPlayersByPosAndName(squadList.filter(p => p && p.role === 'cadangan'));

    const renderPlayerChip = (st, roleType) => {
      const isMe = st.id === verifiedStudent.id;
      const posShort = getPositionGroupOrder(st.posisi).label;
      const roleLabel = roleType === 'cadangan' ? 'Cadangan' : 'Inti';
      const roleClass = roleType === 'cadangan' ? 'is-cadangan' : 'is-inti';
      const metaLabel = isMultiKu && st.ku ? `${st.ku} • ${posShort}` : posShort;
      return `
        <div class="trn-player-chip ${roleClass} ${isMe ? 'is-me' : ''}">
          <span class="chip-no">#${escapeHtml(st.no)}</span>
          <span class="chip-name">${isMe ? '★ ' : ''}${escapeHtml(st.nama)}</span>
          <span class="chip-pos">${escapeHtml(metaLabel)}</span>
          <span class="chip-role-badge ${roleClass}">${roleLabel}</span>
          ${isMe ? '<span class="chip-me-badge">KAMU</span>' : ''}
        </div>
      `;
    };

    let squadHtml = `<p class="field-hint">Daftar pemain yang berangkat sedang disiapkan oleh pelatih.</p>`;
    if (squadList.length > 0) {
      const sections = [];
      if (intiPlayers.length > 0) {
        sections.push(`
          <div class="trn-role-section is-inti">
            <div class="trn-role-header">
              <span class="trn-role-pill is-inti">Pemain Inti</span>
              <span class="trn-role-count">${intiPlayers.length} Pemain</span>
            </div>
            <div class="trn-player-chips">
              ${intiPlayers.map(st => renderPlayerChip(st, 'inti')).join('')}
            </div>
          </div>
        `);
      }
      if (cadanganPlayers.length > 0) {
        sections.push(`
          <div class="trn-role-section is-cadangan">
            <div class="trn-role-header">
              <span class="trn-role-pill is-cadangan">Cadangan</span>
              <span class="trn-role-count">${cadanganPlayers.length} Pemain</span>
            </div>
            <div class="trn-player-chips">
              ${cadanganPlayers.map(st => renderPlayerChip(st, 'cadangan')).join('')}
            </div>
          </div>
        `);
      }
      squadHtml = sections.join('');
    }

    const teamHeadingText = isMeInSquad
      ? `Daftar Lengkap Tim Kamu (${squadList.length} Pemain • ${intiPlayers.length} Inti, ${cadanganPlayers.length} Cadangan)`
      : `Daftar Lengkap Tim Pertandingan (${squadList.length} Pemain${squadList.length > 0 ? ` • ${intiPlayers.length} Inti, ${cadanganPlayers.length} Cadangan` : ''})`;

    return `
      <article class="trn-card ${isMeInSquad ? 'is-selected-me' : ''}">
        <div class="trn-status-banner ${bannerClass}">
          <span>${escapeHtml(bannerText)}</span>
          ${isPast ? '<span style="opacity:0.85;font-size:0.75rem;">SELESAI</span>' : ''}
        </div>
        <div class="trn-card-body">
          <div class="trn-card-badges">
            <span class="trn-pill ${isSparing ? 'is-sparing' : 'is-turnamen'}">${escapeHtml(trn.type || 'Turnamen')}</span>
            ${kuPillsHtml}
          </div>

          <h3 class="trn-card-title">${escapeHtml(trn.title)}</h3>

          <div class="trn-meta-box">
            <div class="trn-meta-row"><strong>📅 Tanggal:</strong> <span>${dayName ? escapeHtml(dayName) + ', ' : ''}${escapeHtml(formatDateId(trn.date))}${trn.time ? ' • ' + escapeHtml(trn.time) : ''}</span></div>
            <div class="trn-meta-row"><strong>📍 Lokasi:</strong> <span>${escapeHtml(trn.location || '-')}</span></div>
            ${trn.notes ? `<div class="trn-meta-row"><strong>📝 Catatan:</strong> <span>${escapeHtml(trn.notes)}</span></div>` : ''}
          </div>

          <div class="trn-squad-block">
            <div class="trn-squad-heading">${escapeHtml(teamHeadingText)}</div>
            ${squadHtml}
          </div>
        </div>
      </article>
    `;
  }).join('');
}

/* ---------------- Render Riwayat Izin Saya ---------------- */
function renderMyLeaves() {
  const listEl = document.getElementById('portalMyLeavesList');
  if (!listEl) return;
  if (!Array.isArray(portalMyLeaves) || portalMyLeaves.length === 0) {
    listEl.innerHTML = `<p class="field-hint" style="margin:0;">Belum ada riwayat pengajuan izin yang terkirim.</p>`;
    return;
  }
  listEl.innerHTML = portalMyLeaves.map(r => {
    const isApproved = r.status === 'approved';
    const badgeText = isApproved
      ? `✅ Tercatat di Absensi${r.approvedWeek ? ` (Minggu ke-${r.approvedWeek} • Sesi ${r.approvedSession || 1})` : ''}`
      : '⏳ Menunggu Dibaca Pelatih';
    const icon = r.type === 'S' ? '🤒' : '✋';
    return `
      <div class="my-leave-item ${isApproved ? 'is-approved' : ''}">
        <div class="my-leave-top">
          <span class="my-leave-meta">${icon} ${escapeHtml(r.typeLabel || 'Izin')} • ${escapeHtml(formatDateId(r.date))} (${escapeHtml(r.sessionDay || ('Sesi ' + (r.sessionIndex || 1)))})</span>
          <span class="my-leave-status ${isApproved ? 'is-approved' : 'is-pending'}">${escapeHtml(badgeText)}</span>
        </div>
        <p class="my-leave-reason">"${escapeHtml(r.reason || '-')}"</p>
      </div>
    `;
  }).join('');
}

const PORTAL_JERSEY_SIZES = ['S Anak', 'M Anak', 'L Anak', 'XL Anak', 'S', 'M', 'L', 'XL', 'XXL'];
let portalJerseyEditorOpen = false;

function renderPortalJerseyCard() {
  const card = document.getElementById('portalJerseyCard');
  const pill = document.getElementById('portalJerseySizePill');
  const statusEl = document.getElementById('portalJerseyStatusText');
  const toggleBtn = document.getElementById('btnTogglePortalJersey');
  const editor = document.getElementById('portalJerseyEditor');
  if (!card || !verifiedStudent) return;

  const curSize = String(verifiedStudent.ukuranBaju || '').trim();
  const isDone = Boolean(verifiedStudent.jerseyDone);
  const hasSize = Boolean(curSize);

  card.classList.toggle('is-empty', !hasSize);
  if (pill) {
    pill.textContent = hasSize ? curSize : 'Belum Diisi';
    pill.classList.toggle('is-empty', !hasSize);
  }
  if (statusEl) {
    if (!hasSize) {
      statusEl.textContent = 'Pilih ukuran baju kamu supaya Admin tahu ukuran jersey yang harus dicetak.';
    } else if (isDone) {
      statusEl.textContent = '✅ Status jersey: Sudah diterima. Bisa diperbarui bila ukuran bertambah.';
    } else {
      statusEl.textContent = '📋 Tercatat untuk pendataan cetak jersey Badung United.';
    }
  }
  if (toggleBtn) {
    toggleBtn.textContent = portalJerseyEditorOpen
      ? 'Tutup'
      : (hasSize ? 'Ubah Ukuran' : '👕 Pilih Ukuran');
  }
  if (editor) {
    editor.classList.toggle('is-hidden', !portalJerseyEditorOpen);
    editor.querySelectorAll('input[name="portalUkuranBaju"]').forEach(radio => {
      radio.checked = radio.value === curSize;
    });
  }
}

/* ---------------- Tampilkan Portal Terverifikasi ---------------- */
function applyVerifiedPortalPayload(res, rememberMe) {
  verifiedStudent = res.student;
  portalTournaments = Array.isArray(res.tournaments) ? res.tournaments : [];
  portalMyLeaves = Array.isArray(res.myLeaves) ? res.myLeaves : [];
  if (res.settings) applyPortalSettings(res.settings);

  portalSessionRemembered = Boolean(rememberMe);
  if (res.portalToken) {
    if (portalSessionRemembered) savePortalToken(res.portalToken);
    else activePortalToken = res.portalToken;
  }

  document.getElementById('verifyStepCard').classList.add('is-hidden');
  document.getElementById('leaveFormStepWrap').classList.remove('is-hidden');

  const avatarInner = document.getElementById('verifiedAvatarInner');
  const safeFoto = safePhotoUrl(verifiedStudent.foto);
  if (safeFoto) {
    avatarInner.innerHTML = `<img src="${safeFoto}" alt="${escapeHtml(verifiedStudent.nama)}" />`;
  } else {
    avatarInner.textContent = `#${verifiedStudent.no || 'BU'}`;
  }

  document.getElementById('verifiedName').textContent = verifiedStudent.nama || '-';
  document.getElementById('verifiedKuPos').textContent = `${verifiedStudent.ku || 'KU-12'} • ${verifiedStudent.posisi || 'Pemain'}`;
  document.getElementById('verifiedCode').textContent = verifiedStudent.memberNo || '-';

  portalJerseyEditorOpen = false;
  renderPortalJerseyCard();
  setCloudChip('connected', '✓ Terhubung');
  setLeaveAlert('');
  populateSessionOptions();
  renderPortalTournaments();
  renderMyLeaves();
  switchPortalTab(activePortalTab);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetToVerifyStep(clearSaved = true) {
  const prevTok = activePortalToken;
  verifiedStudent = null;
  portalTournaments = [];
  portalMyLeaves = [];
  portalSessionRemembered = false;
  showAllKuTournaments = false;
  if (clearSaved) {
    if (prevTok) portalApiPost({ action: 'portal_logout', portalToken: prevTok }, 8000).catch(() => {});
    savePortalToken('');
  } else {
    activePortalToken = '';
  }
  const verifyFormEl = document.getElementById('verifyMemberForm');
  if (verifyFormEl) verifyFormEl.reset();
  setScanFeedback('', '');
  document.getElementById('leaveForm').reset();
  const today = getLocalYmd();
  const dateInp = document.getElementById('inputLeaveDate');
  if (dateInp) dateInp.value = today;
  syncQuickDateChips(today);
  autoMatchSessionByDate(today);
  setVerifyAlert('');
  setLeaveAlert('');
  document.getElementById('leaveFormStepWrap').classList.add('is-hidden');
  document.getElementById('successSection').classList.add('is-hidden');
  document.getElementById('verifyStepCard').classList.remove('is-hidden');
  document.getElementById('leaveMainSection').classList.remove('is-hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderSuccessScreen(rec) {
  lastSubmittedLeave = rec;
  document.getElementById('leaveMainSection').classList.add('is-hidden');
  document.getElementById('successSection').classList.remove('is-hidden');

  document.getElementById('successLeaveCode').textContent = rec.leaveCode || '-';
  document.getElementById('successLeaveNama').textContent = `${rec.nama} (${rec.ku})`;
  document.getElementById('successLeaveMemberNo').textContent = rec.memberNo;
  document.getElementById('successLeaveType').textContent = rec.typeLabel;
  document.getElementById('successLeaveDate').textContent = `${formatDateId(rec.date)} • Sesi ${rec.sessionIndex} (${rec.sessionDay})`;
  document.getElementById('successLeaveReason').textContent = rec.reason;

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- Init & Event Listeners ---------------- */
document.addEventListener('DOMContentLoaded', async () => {
  const footerYear = document.getElementById('footerYear');
  if (footerYear) footerYear.textContent = String(getLocalYear());

  initDobDropdowns();

  // Baca parameter URL (?tab=izin|jadwal dan ?code=BUFA-XXXXXX dari scan QR Kartu Member!)
  let urlCode = '';
  try {
    const params = new URLSearchParams(window.location.search);
    const tabParam = (params.get('tab') || '').toLowerCase();
    if (tabParam === 'izin') activePortalTab = 'izin';
    else activePortalTab = 'jadwal';
    urlCode = extractMemberCodeFromScan(params.get('code') || params.get('member') || '');
  } catch (e) {
    activePortalTab = 'jadwal';
  }

  if (urlCode) {
    const codeInp = document.getElementById('inputMemberCode');
    if (codeInp) codeInp.value = urlCode;
    setScanFeedback('success', `✨ Kode Member ${urlCode} otomatis terisi dari QR Kartu Member! Tinggal pilih Tanggal Lahir ya.`);
  }

  const today = getLocalYmd();
  const dateInput = document.getElementById('inputLeaveDate');
  if (dateInput) {
    dateInput.value = today;
    syncQuickDateChips(today);
    dateInput.addEventListener('change', e => {
      syncQuickDateChips(e.target.value);
      autoMatchSessionByDate(e.target.value);
    });
  }

  // Tombol Cepat Tanggal Latihan (Hari Ini / Besok / Pilih Tanggal Lain)
  document.getElementById('btnDateToday')?.addEventListener('click', () => {
    const t = getLocalYmd();
    if (dateInput) dateInput.value = t;
    syncQuickDateChips(t);
    autoMatchSessionByDate(t);
  });
  document.getElementById('btnDateTomorrow')?.addEventListener('click', () => {
    const tm = addDaysYmd(getLocalYmd(), 1);
    if (dateInput) dateInput.value = tm;
    syncQuickDateChips(tm);
    autoMatchSessionByDate(tm);
  });
  document.getElementById('btnDateCustom')?.addEventListener('click', () => {
    if (dateInput) {
      dateInput.focus();
      if (typeof dateInput.showPicker === 'function') {
        try { dateInput.showPicker(); } catch (e) {}
      }
    }
  });

  populateSessionOptions();

  // Scan Kamera & Pilih Foto Kartu dari Galeri HP
  document.getElementById('btnScanCardCamera')?.addEventListener('click', openPortalCameraScanner);
  document.getElementById('btnClosePortalScanner')?.addEventListener('click', closePortalScannerModal);
  document.getElementById('btnCancelPortalScanner')?.addEventListener('click', closePortalScannerModal);

  ['portalCardPhotoInput', 'portalCardPhotoInputModal'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) await handleGalleryPhotoPick(file);
    });
  });

  // Tab Switcher & Scope Filter
  document.getElementById('btnPortalTabJadwal').addEventListener('click', () => switchPortalTab('jadwal'));
  document.getElementById('btnPortalTabIzin').addEventListener('click', () => switchPortalTab('izin'));
  document.getElementById('btnScopeMyKu').addEventListener('click', () => {
    showAllKuTournaments = false;
    renderPortalTournaments();
  });
  document.getElementById('btnScopeAllKu').addEventListener('click', () => {
    showAllKuTournaments = true;
    renderPortalTournaments();
  });

  document.getElementById('btnRefreshPortalData').addEventListener('click', async () => {
    if (!activePortalToken) {
      showToast('Masuk ulang terlebih dahulu untuk menyegarkan data.');
      return;
    }
    showToast('Memuat jadwal & status izin terbaru...');
    try {
      const res = await portalApiPost({ action: 'portal_verify', portalToken: activePortalToken }, 35000);
      if (res && res.ok === true && res.student) {
        applyVerifiedPortalPayload(res, portalSessionRemembered);
        showToast('Jadwal & skuad terbaru berhasil dimuat!');
      } else if (res && res.portalExpired) {
        resetToVerifyStep(portalSessionRemembered);
        setVerifyAlert('Sesi Anda sudah berakhir. Silakan masuk lagi dengan Kartu Member & Tanggal Lahir.');
      } else {
        showToast((res && res.error) || 'Gagal memuat ulang data.');
      }
    } catch (e) {
      showToast(friendlyError(e, 'Gagal memuat ulang, cek koneksi internet ya.'));
    }
  });

  // Muat info publik ringan (WA Admin & hari latihan) + Auto-Masuk jika ada portalToken tersimpan
  fetchPublicInfo();
  const savedToken = loadSavedPortalToken();
  if (savedToken && !urlCode) {
    setCloudChip('loading', 'Masuk otomatis...');
    portalApiPost({ action: 'portal_verify', portalToken: savedToken }, 30000)
      .then(res => {
        if (res && res.ok === true && res.student && !verifiedStudent) {
          applyVerifiedPortalPayload(res, true);
        } else if (res && res.portalExpired) {
          savePortalToken('');
          setCloudChip('connected', '✓ Siap');
        } else {
          setCloudChip('connected', '✓ Siap');
        }
      })
      .catch(() => setCloudChip('offline', 'Cek Internet'));
  }

  // Form Step 1: Verifikasi Server-Side (Kode Member + Tanggal Lahir)
  const verifyForm = document.getElementById('verifyMemberForm');
  const btnVerify = document.getElementById('btnVerifyMember');

  verifyForm.addEventListener('submit', async e => {
    e.preventDefault();
    setVerifyAlert('');

    const rawCode = document.getElementById('inputMemberCode').value;
    const normCode = normalizeMemberCode(rawCode);
    const dob = getSelectedDobYmd();
    const rememberChecked = Boolean(document.getElementById('chkRememberMember')?.checked);

    if (!normCode || normCode.length < 5) {
      setVerifyAlert('Masukkan Kode Member dari Kartu Member (atau scan / pilih foto kartunya di atas) ya.');
      document.getElementById('inputMemberCode').focus();
      return;
    }

    if (!dob) {
      setVerifyAlert('Pilih Tanggal, Bulan, dan Tahun Lahir anak dengan lengkap dulu ya.');
      const firstEmpty = !document.getElementById('dobDay').value ? 'dobDay'
        : (!document.getElementById('dobMonth').value ? 'dobMonth' : 'dobYear');
      document.getElementById(firstEmpty)?.focus();
      return;
    }

    const origText = btnVerify.textContent;
    btnVerify.disabled = true;
    btnVerify.textContent = '⏳ Memeriksa Kartu Member...';

    try {
      const res = await portalApiPost({
        action: 'portal_verify',
        memberNo: normCode,
        dob
      }, 40000);

      if (res && res.ok === true && res.student) {
        applyVerifiedPortalPayload(res, rememberChecked);
        showToast(`Selamat datang, ${res.student.nama}! ⚽`);
        return;
      }

      const rawErr = (res && res.error) ? String(res.error) : '';
      if (rawErr.toLowerCase().includes('payload tidak dikenali')) {
        setVerifyAlert('Server akademi sedang diperbarui oleh Admin. Hubungi Admin lewat WhatsApp jika kendala berlanjut.');
      } else {
        setVerifyAlert(rawErr || 'Kode Member atau Tanggal Lahir belum cocok. Coba periksa lagi ya.');
      }
    } catch (err) {
      setVerifyAlert(friendlyError(err, 'Belum bisa tersambung ke server akademi. Periksa sinyal internet lalu coba lagi ya.'));
    } finally {
      btnVerify.disabled = false;
      btnVerify.textContent = origText;
    }
  });

  document.getElementById('btnChangeMember').addEventListener('click', () => resetToVerifyStep(portalSessionRemembered));

  // Form Step 2: Kirim Pengajuan Izin (Strict JSON — Zero Fake Success!)
  const leaveForm = document.getElementById('leaveForm');
  const btnSubmitLeave = document.getElementById('btnSubmitLeave');

  leaveForm.addEventListener('submit', async e => {
    e.preventDefault();
    setLeaveAlert('');

    if (!verifiedStudent || !activePortalToken) {
      resetToVerifyStep(false);
      return;
    }

    const typeRadio = document.querySelector('input[name="leaveType"]:checked');
    const typeVal = typeRadio ? typeRadio.value : '';
    const dateVal = document.getElementById('inputLeaveDate').value;
    const sessVal = Number(document.getElementById('inputLeaveSession').value) || 1;
    const reasonVal = document.getElementById('inputLeaveReason').value.trim();

    if (typeVal !== 'I' && typeVal !== 'S') {
      setLeaveAlert('Pilih dulu jenis ketidakhadiran: Izin atau Sakit.');
      return;
    }

    if (!dateVal) {
      setLeaveAlert('Pilih tanggal latihan yang tidak bisa diikuti.');
      document.getElementById('inputLeaveDate').focus();
      return;
    }

    if (reasonVal.length < 3) {
      setLeaveAlert('Tulis alasan singkat minimal 3 huruf ya.');
      document.getElementById('inputLeaveReason').focus();
      return;
    }

    const origHtml = btnSubmitLeave.innerHTML;
    btnSubmitLeave.disabled = true;
    btnSubmitLeave.textContent = '⏳ Mengirim ke Pelatih...';

    try {
      const res = await portalApiPost({
        action: 'submit_leave',
        portalToken: activePortalToken,
        leave: {
          type: typeVal,
          date: dateVal,
          sessionIndex: sessVal,
          reason: reasonVal
        }
      }, 40000);

      if (res && res.portalExpired) {
        resetToVerifyStep(portalSessionRemembered);
        setVerifyAlert('Sesi Anda sudah berakhir. Silakan masuk ulang lalu kirim izin lagi ya.');
        return;
      }

      if (!res || res.ok !== true || !res.leave) {
        setLeaveAlert((res && res.error) || 'Pengajuan izin belum berhasil tersimpan. Coba kirim ulang ya.');
        return;
      }

      const savedLeave = res.leave;
      if (!res.duplicate) {
        portalMyLeaves.unshift(savedLeave);
      }
      renderMyLeaves();
      renderSuccessScreen(savedLeave);
      showToast(res.duplicate
        ? 'Izin untuk tanggal & jenis ini sudah tercatat sebelumnya.'
        : 'Pengajuan izin berhasil diterima Pelatih! ✓');
    } catch (err) {
      setLeaveAlert(friendlyError(err, 'Pengajuan izin belum terkirim karena koneksi terputus. Coba kirim lagi saat sinyal stabil ya.'));
    } finally {
      btnSubmitLeave.disabled = false;
      btnSubmitLeave.innerHTML = origHtml;
    }
  });

  // Edit & Simpan Ukuran Baju / Jersey dari Portal Siswa
  const btnToggleJersey = document.getElementById('btnTogglePortalJersey');
  const btnCancelJersey = document.getElementById('btnCancelPortalJersey');
  const btnSaveJersey = document.getElementById('btnSavePortalJersey');
  const jerseyAlertEl = document.getElementById('portalJerseyAlert');

  const setPortalJerseyAlert = msg => {
    if (!jerseyAlertEl) return;
    if (!msg) {
      jerseyAlertEl.textContent = '';
      jerseyAlertEl.classList.add('is-hidden');
    } else {
      jerseyAlertEl.textContent = msg;
      jerseyAlertEl.classList.remove('is-hidden');
    }
  };

  if (btnToggleJersey) {
    btnToggleJersey.addEventListener('click', () => {
      portalJerseyEditorOpen = !portalJerseyEditorOpen;
      setPortalJerseyAlert('');
      renderPortalJerseyCard();
    });
  }
  if (btnCancelJersey) {
    btnCancelJersey.addEventListener('click', () => {
      portalJerseyEditorOpen = false;
      setPortalJerseyAlert('');
      renderPortalJerseyCard();
    });
  }
  if (btnSaveJersey) {
    btnSaveJersey.addEventListener('click', async () => {
      if (!verifiedStudent || !activePortalToken) return;
      setPortalJerseyAlert('');
      const picked = document.querySelector('input[name="portalUkuranBaju"]:checked');
      const ukuranBaju = picked ? picked.value : '';
      if (!ukuranBaju || !PORTAL_JERSEY_SIZES.includes(ukuranBaju)) {
        setPortalJerseyAlert('Pilih salah satu ukuran baju terlebih dahulu ya.');
        return;
      }

      const origText = btnSaveJersey.textContent;
      btnSaveJersey.disabled = true;
      btnSaveJersey.textContent = '⏳ Menyimpan...';
      try {
        const res = await portalApiPost({
          action: 'portal_update_jersey',
          portalToken: activePortalToken,
          ukuranBaju
        }, 30000);

        if (res && res.portalExpired) {
          resetToVerifyStep(true);
          setVerifyAlert('Sesi Anda sudah berakhir. Silakan masuk ulang untuk menyimpan ukuran baju ya.');
          return;
        }
        if (!res || res.ok !== true) {
          setPortalJerseyAlert((res && res.error) || 'Ukuran baju belum berhasil disimpan. Coba lagi ya.');
          return;
        }

        verifiedStudent.ukuranBaju = res.ukuranBaju || ukuranBaju;
        portalJerseyEditorOpen = false;
        renderPortalJerseyCard();
        showToast(`Ukuran baju "${verifiedStudent.ukuranBaju}" berhasil disimpan! 👕`);
      } catch (err) {
        setPortalJerseyAlert(friendlyError(err, 'Gagal menyimpan karena sinyal terputus. Coba tekan simpan lagi ya.'));
      } finally {
        btnSaveJersey.disabled = false;
        btnSaveJersey.textContent = origText;
      }
    });
  }

  // Tombol WhatsApp & Kembali ke Portal
  document.querySelectorAll('[data-wa-help]').forEach(btn => {
    btn.addEventListener('click', () => openAdminWhatsApp());
  });

  document.getElementById('btnSendLeaveWa').addEventListener('click', () => {
    if (!lastSubmittedLeave) {
      openAdminWhatsApp();
      return;
    }
    const r = lastSubmittedLeave;
    const msg = `Halo Admin / Pelatih ${LEAVE_CONFIG.ACADEMY_NAME},\nSaya baru saja mengirim pengajuan *${r.typeLabel}* melalui Portal Siswa:\n\n• Kode Izin: *${r.leaveCode}*\n• Nama: *${r.nama}* (${r.ku})\n• Member ID: *${r.memberNo}*\n• Tanggal Latihan: ${formatDateId(r.date)} (Sesi ${r.sessionIndex} - ${r.sessionDay})\n• Alasan: ${r.reason}\n\nTerima kasih.`;
    openAdminWhatsApp(msg);
  });

  document.getElementById('btnBackToPortalFromSuccess').addEventListener('click', () => {
    document.getElementById('leaveForm').reset();
    const t = getLocalYmd();
    document.getElementById('inputLeaveDate').value = t;
    syncQuickDateChips(t);
    autoMatchSessionByDate(t);
    document.getElementById('successSection').classList.add('is-hidden');
    document.getElementById('leaveMainSection').classList.remove('is-hidden');
    switchPortalTab('izin');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});
