/* ==========================================================================
   Badung United Football Academy — Formulir Pendaftaran Online (v3)
   - 3 Pilihan Besar Tanggal Lahir (Tanggal / Bulan / Tahun) + KU-6..KU-20 WITA
   - Persetujuan Orang Tua / Wali (UU PDP) wajib dicentang
   - Deteksi ramah foto HEIC iPhone; 0% kompresi untuk JPG/PNG/WEBP (100% HD!)
   - Progress Bar Unggah Real-Time (XMLHttpRequest) & Validasi JSON Ketat
   ========================================================================== */

const CONFIG = {
  ACADEMY_NAME: 'Badung United Football Academy',
  SYNC_URL: 'https://script.google.com/macros/s/AKfycbw8lsDu7RW93wUvQaHfSeuE6ZuZUZKi8O5EcW6pPvqnOyfZYZ4-7ut5kuHdhKj-mgSqhA/exec',
  ADMIN_WA_FALLBACK: '62895386867457',
  ADMIN_WA_LABEL_PLACEHOLDER: '+62 895-3868-67457',
  KU_MIN: 6,
  KU_MAX: 20,
  MAX_RAW_PHOTO_BYTES: Math.floor(14.5 * 1024 * 1024), // ~14.5 MB agar base64 aman di bawah batas 20 MB server
  POSITION_MAP: {
    'Kiper': 'Penjaga Gawang (Kiper)',
    'Bek': 'Bek (Defender)',
    'Gelandang': 'Gelandang (Midfielder)',
    'Penyerang': 'Penyerang (Striker)'
  },
  JERSEY_SIZES: ['S Anak', 'M Anak', 'L Anak', 'XL Anak', 'S', 'M', 'L', 'XL', 'XXL']
};

const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

/* ---------------- State Halaman Pendaftaran ---------------- */
let activeAdminWa = CONFIG.ADMIN_WA_FALLBACK;
let croppedPhotoDataUrl = '';
let uploadedPhotoMeta = null;
let lastSubmittedRecord = null;
let toastTimer = null;

/* ---------------- Utility Helpers ---------------- */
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

function formatFileSize(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isValidIndoPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 9 && digits.length <= 15;
}

function formatDobIndonesia(dobStr) {
  if (!dobStr) return '—';
  const parts = String(dobStr).split('-');
  if (parts.length !== 3) return dobStr;
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MEI', 'JUN', 'JUL', 'AGU', 'SEP', 'OKT', 'NOV', 'DES'];
  const mIdx = Number(parts[1]) - 1;
  return `${Number(parts[2])} ${months[mIdx] || parts[1]} ${parts[0]}`;
}

function calculateKuInfo(dobStr, refYear = getLocalYear()) {
  if (!dobStr) {
    return { valid: false, empty: true, age: null, ku: null, birthYear: null, refYear };
  }
  const parts = String(dobStr).split('-');
  const birthYear = Number(parts[0]);
  if (!birthYear || Number.isNaN(birthYear) || birthYear < 1990 || birthYear > refYear) {
    return { valid: false, empty: false, age: null, ku: null, birthYear: null, refYear, reason: 'invalid_date' };
  }
  const age = refYear - birthYear;
  if (age < CONFIG.KU_MIN) {
    return { valid: false, empty: false, age, ku: `KU-${age}`, birthYear, refYear, reason: 'too_young' };
  }
  if (age > CONFIG.KU_MAX) {
    return { valid: false, empty: false, age, ku: `KU-${age}`, birthYear, refYear, reason: 'too_old' };
  }
  return { valid: true, empty: false, age, ku: `KU-${age}`, birthYear, refYear, reason: null };
}

function showToast(msg) {
  const el = document.getElementById('toastBar');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 3600);
}

function showFormAlert(message, type = 'error') {
  const box = document.getElementById('formAlertBox');
  if (!box) return;
  if (!message) {
    box.classList.add('is-hidden');
    box.textContent = '';
    return;
  }
  box.className = `form-alert ${type === 'info' ? 'is-info' : 'is-error'}`;
  box.textContent = message;
  box.classList.remove('is-hidden');
}

function setUploadProgress(visible, pct = 0, label = '') {
  const wrap = document.getElementById('uploadProgressWrap');
  const fill = document.getElementById('uploadProgressFill');
  const lblEl = document.getElementById('uploadProgressLabel');
  const pctEl = document.getElementById('uploadProgressPct');
  if (!wrap) return;
  wrap.classList.toggle('is-hidden', !visible);
  if (visible) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (fill) fill.style.width = `${clamped}%`;
    if (pctEl) pctEl.textContent = `${clamped}%`;
    if (lblEl && label) lblEl.textContent = label;
  }
}

function openAdminWhatsApp(customMessage) {
  const waNum = normalizeWaNumber(activeAdminWa);
  if (!waNum) {
    showToast('Nomor WhatsApp Admin belum diatur.');
    return;
  }
  const defaultMsg = `Halo Admin ${CONFIG.ACADEMY_NAME}, saya ingin bertanya mengenai pendaftaran siswa baru.`;
  const url = `https://wa.me/${waNum}?text=${encodeURIComponent(customMessage || defaultMsg)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function updateAdminWaUI() {
  const noteEl = document.getElementById('adminPhoneNote');
  const waNum = normalizeWaNumber(activeAdminWa);
  if (!noteEl) return;
  if (waNum) noteEl.textContent = `WhatsApp Admin: ${formatWaDisplay(waNum)}`;
  else noteEl.textContent = `Kontak Admin: ${CONFIG.ADMIN_WA_LABEL_PLACEHOLDER}`;
}

function setCloudChip(status, text) {
  const chip = document.getElementById('cloudStatusChip');
  if (!chip) return;
  if (status === 'connected') {
    chip.className = 'cloud-status-chip';
    chip.textContent = text || '✓ Siap Mendaftar';
  } else if (status === 'offline') {
    chip.className = 'cloud-status-chip is-warn';
    chip.textContent = text || 'Offline — Cek Internet';
  } else {
    chip.className = 'cloud-status-chip';
    chip.textContent = text || 'Menghubungkan...';
  }
}

let publicProfileData = {
  tagline: 'Bergabung Bersama Badung United Football Academy',
  founded: 'Akademi Sepak Bola Badung, Bali',
  location: 'Lapangan Umum Mengwi, Badung',
  description: 'Badung United Football Academy membina talenta sepak bola usia dini mulai KU-6 hingga KU-20 dengan kurikulum latihan terukur, evaluasi performa berkala, dan pengalaman bertanding di turnamen resmi se-Bali.',
  sessionDays: ['Selasa', 'Kamis', 'Sabtu']
};
let publicAchievementsList = [];
let activePublicAchFilter = 'ALL';

function escapeHtmlPublic(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safePublicPhotoUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('https://lh3.googleusercontent.com/') || s.startsWith('https://drive.google.com/')) return s;
  return '';
}

function renderPublicProfile() {
  const heroTitle = document.getElementById('heroProfileTagline');
  const foundedEl = document.getElementById('pubProfileFounded');
  const descEl = document.getElementById('pubProfileDesc');
  const schedEl = document.getElementById('pubProfileSchedule');
  const locEl = document.getElementById('pubProfileLocation');
  const countStatEl = document.getElementById('pubProfileTrophyStat');
  const heroCountEl = document.getElementById('heroTrophyCount');

  if (heroTitle && publicProfileData.tagline) heroTitle.textContent = publicProfileData.tagline;
  if (foundedEl) foundedEl.textContent = publicProfileData.founded || 'Badung, Bali';
  if (descEl) descEl.textContent = publicProfileData.description || '';
  if (schedEl) schedEl.textContent = (publicProfileData.sessionDays || ['Selasa', 'Kamis', 'Sabtu']).join(' • ');
  if (locEl) locEl.textContent = publicProfileData.location || 'Badung, Bali';
  const totalAch = publicAchievementsList.length;
  if (countStatEl) countStatEl.textContent = totalAch > 0 ? `${totalAch} Prestasi` : 'Aktif Bertanding';
  if (heroCountEl) heroCountEl.textContent = String(totalAch);
}

function openPublicAchLightbox(achId) {
  const item = publicAchievementsList.find(a => a && a.id === achId);
  const modal = document.getElementById('achPhotoLightbox');
  if (!item || !modal) return;
  const safeImg = safePublicPhotoUrl(item.photo);
  if (!safeImg) return;
  document.getElementById('achLightboxTitle').textContent = `${item.rank || 'Prestasi'} — ${item.title || ''}${item.ku ? ' (' + item.ku + ')' : ''}`;
  document.getElementById('achLightboxImg').src = safeImg;
  const dateText = item.date ? formatDobIndonesia(item.date) : '';
  document.getElementById('achLightboxCaption').textContent = [dateText, item.caption].filter(Boolean).join(' • ');
  modal.classList.remove('is-hidden');
}

function closePublicAchLightbox() {
  const modal = document.getElementById('achPhotoLightbox');
  if (modal) modal.classList.add('is-hidden');
}

function renderPublicAchievements() {
  const grid = document.getElementById('pubAchievementsGrid');
  const filterBar = document.getElementById('pubAchFilterBar');
  if (!grid) return;

  if (filterBar) {
    filterBar.querySelectorAll('button[data-ach-filter]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.achFilter === activePublicAchFilter);
    });
    filterBar.classList.toggle('is-hidden', publicAchievementsList.length === 0);
  }

  if (publicAchievementsList.length === 0) {
    grid.innerHTML = `<div class="trophy-empty-box">🏆 Dokumentasi prestasi &amp; piala terbaru Badung United akan segera ditampilkan di sini.</div>`;
    return;
  }

  const filtered = activePublicAchFilter === 'ALL'
    ? publicAchievementsList
    : publicAchievementsList.filter(a => a && a.rank === activePublicAchFilter);

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="trophy-empty-box">Belum ada prestasi pada kategori <strong>${escapeHtmlPublic(activePublicAchFilter)}</strong>.</div>`;
    return;
  }

  const rankBadge = rank => {
    if (rank === 'Juara 1') return '<span class="trophy-rank-pill is-gold">🏆 Juara 1</span>';
    if (rank === 'Juara 2') return '<span class="trophy-rank-pill is-silver">🥈 Juara 2</span>';
    if (rank === 'Juara 3') return '<span class="trophy-rank-pill is-bronze">🥉 Juara 3</span>';
    return '<span class="trophy-rank-pill is-special">⭐ Penghargaan</span>';
  };

  grid.innerHTML = filtered.map(a => {
    const safeImg = safePublicPhotoUrl(a.photo);
    const dateLabel = a.date ? formatDobIndonesia(a.date) : '';
    return `
      <article class="trophy-card">
        <button type="button" ${safeImg ? `data-zoom-public-ach="${escapeHtmlPublic(a.id)}"` : 'disabled'} class="trophy-photo-btn" aria-label="Perbesar foto prestasi ${escapeHtmlPublic(a.title)}">
          ${safeImg
            ? `<img src="${safeImg}" alt="${escapeHtmlPublic(a.title)}" loading="lazy" /><span class="trophy-zoom-tag">🔍 Perbesar Foto</span>`
            : `<div class="trophy-photo-placeholder"><span style="font-size:2rem;">🏆</span><span>${escapeHtmlPublic((a.rank || 'PRESTASI').toUpperCase())}</span></div>`
          }
        </button>
        <div class="trophy-card-body">
          <div>
            <div class="trophy-badges">
              ${rankBadge(a.rank)}
              ${a.ku ? `<span class="trophy-ku-pill">${escapeHtmlPublic(a.ku)}</span>` : ''}
            </div>
            <h4 class="trophy-card-title">${escapeHtmlPublic(a.title)}</h4>
            ${a.caption ? `<p class="trophy-card-caption">${escapeHtmlPublic(a.caption)}</p>` : ''}
          </div>
          ${dateLabel ? `<div class="trophy-card-date">📅 ${escapeHtmlPublic(dateLabel)}</div>` : ''}
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('button[data-zoom-public-ach]').forEach(btn => {
    btn.addEventListener('click', () => openPublicAchLightbox(btn.dataset.zoomPublicAch));
  });
}

async function fetchPublicAdminInfo() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    setCloudChip('offline', 'Offline — Cek Internet');
    renderPublicProfile();
    renderPublicAchievements();
    return;
  }
  setCloudChip('connected', '✓ Siap Mendaftar');
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(`${CONFIG.SYNC_URL}?mode=public_info&t=${Date.now()}`, {
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal
    });
    clearTimeout(t);
    if (!res.ok) {
      renderPublicProfile();
      renderPublicAchievements();
      return;
    }
    const data = JSON.parse((await res.text()) || '{}');
    const stSet = (data && data.settings) ? data.settings : data;
    if (stSet && stSet.adminWaPhone && normalizeWaNumber(stSet.adminWaPhone)) {
      activeAdminWa = stSet.adminWaPhone;
      updateAdminWaUI();
    }
    const rawLogo = stSet && stSet.customLogo ? String(stSet.customLogo).trim() : '';
    if (rawLogo && (rawLogo.startsWith('https://lh3.googleusercontent.com/') || rawLogo.startsWith('https://drive.google.com/'))) {
      document.querySelectorAll('.brand-crest, .id-card-crest').forEach(img => { img.src = rawLogo; });
    }
    const prof = (data && data.profile) ? data.profile : {};
    publicProfileData = {
      tagline: prof.tagline || (stSet && stSet.profileTagline) || publicProfileData.tagline,
      founded: prof.founded || (stSet && stSet.profileFounded) || publicProfileData.founded,
      location: prof.location || (stSet && stSet.profileLocation) || publicProfileData.location,
      description: prof.description || (stSet && stSet.profileDescription) || publicProfileData.description,
      sessionDays: Array.isArray(data && data.sessionDays) && data.sessionDays.length === 3
        ? data.sessionDays
        : (Array.isArray(stSet && stSet.sessionDays) && stSet.sessionDays.length === 3 ? stSet.sessionDays : publicProfileData.sessionDays)
    };
    if (data && Array.isArray(data.achievements)) {
      publicAchievementsList = data.achievements;
    }
    renderPublicProfile();
    renderPublicAchievements();
  } catch (e) {
    renderPublicProfile();
    renderPublicAchievements();
  }
}

/* ---------------- 3 Big Dropdowns untuk Tanggal Lahir ---------------- */
function initRegDobDropdowns() {
  const daySel = document.getElementById('regDobDay');
  const monthSel = document.getElementById('regDobMonth');
  const yearSel = document.getElementById('regDobYear');
  if (!daySel || !monthSel || !yearSel) return;

  const curYear = getLocalYear();
  monthSel.innerHTML = '<option value="">Bulan</option>' +
    MONTH_NAMES_ID.map((m, idx) => `<option value="${String(idx + 1).padStart(2, '0')}">${m}</option>`).join('');

  const minYear = curYear - CONFIG.KU_MAX - 2;
  const maxYear = curYear - CONFIG.KU_MIN + 2;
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

  const onDobChange = () => {
    refreshKuField();
    updateLiveCardPreview();
  };

  daySel.addEventListener('change', onDobChange);
  monthSel.addEventListener('change', () => { refreshDays(); onDobChange(); });
  yearSel.addEventListener('change', () => { refreshDays(); onDobChange(); });
}

function getRegDobYmd() {
  const d = document.getElementById('regDobDay')?.value || '';
  const m = document.getElementById('regDobMonth')?.value || '';
  const y = document.getElementById('regDobYear')?.value || '';
  if (!d || !m || !y) return '';
  return `${y}-${m}-${d}`;
}

/* ---------------- Update KU Otomatis (Read-Only) ---------------- */
function refreshKuField() {
  const dobVal = getRegDobYmd();
  const kuBox = document.getElementById('kuLockedBox');
  const kuDisplay = document.getElementById('kuDisplayText');
  const kuHidden = document.getElementById('inputKuAuto');
  const kuHint = document.getElementById('kuHintText');

  const info = calculateKuInfo(dobVal);

  if (info.empty) {
    kuBox.className = 'ku-locked-box';
    kuDisplay.textContent = 'Otomatis setelah pilih Tanggal Lahir';
    kuHidden.value = '';
    kuHint.className = 'field-hint';
    kuHint.textContent = `Rentang KU-${CONFIG.KU_MIN} s/d KU-${CONFIG.KU_MAX} (termasuk usia ganjil) — otomatis menyesuaikan setiap pergantian tahun.`;
    return info;
  }

  if (!info.valid) {
    kuBox.className = 'ku-locked-box is-error';
    kuDisplay.textContent = info.ku ? `${info.ku} (Di luar KU-${CONFIG.KU_MIN}–KU-${CONFIG.KU_MAX})` : 'Tanggal lahir tidak valid';
    kuHidden.value = '';
    kuHint.className = 'field-hint is-error';
    if (info.reason === 'too_young') {
      kuHint.textContent = `Usia berdasarkan tahun lahir (${info.age} thn di ${info.refYear}) di bawah minimal KU-${CONFIG.KU_MIN}. Hubungi Admin jika butuh konsultasi.`;
    } else if (info.reason === 'too_old') {
      kuHint.textContent = `Usia berdasarkan tahun lahir (${info.age} thn di ${info.refYear}) melebihi batas KU-${CONFIG.KU_MAX}. Hubungi Admin untuk informasi kelas lanjutan.`;
    } else {
      kuHint.textContent = 'Mohon pilih tanggal lahir yang valid.';
    }
    return info;
  }

  kuBox.className = 'ku-locked-box is-ready';
  kuDisplay.textContent = info.ku;
  kuHidden.value = info.ku;
  kuHint.className = 'field-hint is-success';
  const nextKuNote = info.age < CONFIG.KU_MAX ? ` • otomatis naik ke KU-${info.age + 1} di ${info.refYear + 1}` : '';
  kuHint.textContent = `Terintegrasi otomatis: ${info.ku} (kelahiran ${info.birthYear}, usia ${info.age} thn di ${info.refYear}${nextKuNote}).`;
  return info;
}

/* ---------------- Baca Foto Asli 100% Tanpa Kompresi + Deteksi HEIC iPhone ---------------- */
function processCloseUpPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('Belum ada foto yang dipilih.'));
      return;
    }
    const fname = String(file.name || '').toLowerCase();
    const ftype = String(file.type || '').toLowerCase();
    if (fname.endsWith('.heic') || fname.endsWith('.heif') || ftype.includes('heic') || ftype.includes('heif')) {
      reject(new Error('Foto iPhone ini berformat HEIC yang belum didukung browser. Caranya mudah: buka foto di Galeri → ambil Screenshot (atau kirim lewat WA lalu simpan) → pilih foto hasil tersebut ya!'));
      return;
    }
    const allowedMime = /^image\/(jpeg|jpg|png|webp|gif)$/.test(ftype);
    const allowedExt = /\.(jpe?g|png|webp|gif)$/.test(fname);
    if (!allowedMime && !(ftype === '' && allowedExt)) {
      reject(new Error('Format foto harus JPG, PNG, WEBP, atau GIF. Format SVG/BMP/TIFF tidak didukung untuk ID Card.'));
      return;
    }
    if (file.size > CONFIG.MAX_RAW_PHOTO_BYTES) {
      reject(new Error(`Ukuran foto (${formatFileSize(file.size)}) melebihi batas 14,5 MB. Silakan pilih foto lain yang ukurannya lebih kecil ya.`));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file foto. Coba pilih ulang ya.'));
    reader.onload = ev => {
      const originalDataUrl = String(ev.target.result || '');
      if (!/^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(originalDataUrl)) {
        reject(new Error('Format foto harus JPG, PNG, WEBP, atau GIF. Jika memakai iPhone, ambil screenshot foto terlebih dahulu ya.'));
        return;
      }
      if (originalDataUrl.length > 20 * 1024 * 1024) {
        reject(new Error('Ukuran data foto melebihi batas unggah server (maksimal ~14,5 MB). Silakan pilih foto lain ya.'));
        return;
      }
      // Validasi gambar tanpa mengompresi atau mengubah 1 piksel pun!
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak terbaca. Jika memakai iPhone (HEIC), coba screenshot fotonya lalu pilih hasil screenshot tersebut ya.'));
      img.onload = () => {
        resolve({
          dataUrl: originalDataUrl,
          fileName: file.name || 'foto_pendaftar.jpg',
          fileType: file.type || 'image/jpeg',
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          sizeBytes: file.size || 0
        });
      };
      img.src = originalDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function updatePhotoUI() {
  const uploadBox = document.getElementById('photoUploadArea');
  const thumbFrame = document.getElementById('photoThumbFrame');
  const btnRemove = document.getElementById('btnRemovePhoto');
  const cardPhotoBox = document.getElementById('previewCardPhoto');
  const metaText = document.getElementById('photoMetaText');

  if (croppedPhotoDataUrl) {
    uploadBox.classList.add('has-photo');
    thumbFrame.innerHTML = `<img src="${croppedPhotoDataUrl}" alt="Pratinjau foto close-up pendaftar" />`;
    btnRemove.classList.remove('is-hidden');
    cardPhotoBox.innerHTML = `<img src="${croppedPhotoDataUrl}" alt="Foto ID Card" />`;
    if (metaText && uploadedPhotoMeta) {
      metaText.textContent = `✓ Foto asli siap dikirim: ${uploadedPhotoMeta.width}×${uploadedPhotoMeta.height} px • ${formatFileSize(uploadedPhotoMeta.sizeBytes)} (0% kompresi)`;
      metaText.className = 'field-hint is-success';
    }
  } else {
    uploadBox.classList.remove('has-photo');
    thumbFrame.innerHTML = `
      <div class="photo-thumb-placeholder">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/>
          <circle cx="12" cy="7" r="4"/>
        </svg>
        <span>3:4 FACE</span>
      </div>`;
    btnRemove.classList.add('is-hidden');
    if (metaText) {
      metaText.textContent = '';
      metaText.className = 'field-hint is-hidden';
    }
    cardPhotoBox.innerHTML = `
      <svg width="46" height="46" viewBox="0 0 64 64" fill="currentColor" style="opacity:0.75" aria-hidden="true">
        <circle cx="32" cy="22" r="12"/>
        <path d="M12 56c0-11 9-18 20-18s20 7 20 18z"/>
      </svg>
      <span style="font-size:9px;font-weight:800;letter-spacing:0.08em;margin-top:4px;opacity:0.85;">FOTO WAJAH</span>`;
  }
}

/* ---------------- Update Live Pratinjau ID Card ---------------- */
function getSelectedPositionShort() {
  const checked = document.querySelector('input[name="posisi"]:checked');
  return checked ? checked.value : '';
}

function getSelectedJerseySize() {
  const checked = document.querySelector('input[name="ukuranBaju"]:checked');
  return checked ? checked.value : '';
}

function updateLiveCardPreview() {
  const nameVal = document.getElementById('inputNama').value.trim();
  const dobVal = getRegDobYmd();
  const kuInfo = calculateKuInfo(dobVal);
  const posShort = getSelectedPositionShort();

  document.getElementById('previewCardYear').textContent = String(Math.max(2026, getLocalYear()));
  document.getElementById('previewCardName').textContent = nameVal ? nameVal.toUpperCase() : 'NAMA PENDAFTAR';
  document.getElementById('previewCardKu').textContent = kuInfo.valid ? kuInfo.ku : 'KU-?';
  document.getElementById('previewCardPos').textContent = posShort ? posShort.toUpperCase() : 'PILIH POSISI';
  document.getElementById('previewCardDob').textContent = dobVal ? formatDobIndonesia(dobVal) : '—';
}

/* ---------------- Submit Pendaftaran via CORS-Simple fetch() + Progress Bar ----------------
   PENTING: Jangan pakai xhr.upload.onprogress untuk Google Apps Script karena
   event listener pada xhr.upload memicu CORS preflight OPTIONS yang ditolak Apps Script. */
async function postRegistrationWithProgress(payloadStr, onProgress) {
  let pct = 12;
  if (typeof onProgress === 'function') {
    onProgress(pct, '📤 Mengunggah data & foto asli HD...');
  }

  const progressTimer = setInterval(() => {
    if (pct < 45) {
      pct += 9;
      if (typeof onProgress === 'function') onProgress(pct, '📤 Mengunggah foto asli HD (tanpa kompresi)...');
    } else if (pct < 78) {
      pct += 5;
      if (typeof onProgress === 'function') onProgress(pct, '☁️ Menyimpan foto ke Google Drive...');
    } else if (pct < 90) {
      pct += 2;
      if (typeof onProgress === 'function') onProgress(pct, '📋 Memasukkan ke daftar ACC Admin...');
    }
  }, 550);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 120000);

  try {
    const res = await fetch(CONFIG.SYNC_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: payloadStr,
      signal: controller.signal
    });

    if (!res.ok) {
      throw new Error(`Server mengembalikan status HTTP ${res.status}.`);
    }

    const rawText = await res.text();
    let json = {};
    try {
      json = JSON.parse(rawText || '{}');
    } catch (e) {
      throw new Error('Respons server tidak dapat dibaca.');
    }

    if (!json || json.ok !== true) {
      throw new Error((json && json.error) ? json.error : 'Pendaftaran gagal disimpan di server.');
    }

    if (typeof onProgress === 'function') onProgress(100, '✅ Pendaftaran berhasil diterima!');
    return json;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Waktu kirim habis karena koneksi lambat. Coba kirim ulang saat sinyal lebih kuat.');
    }
    const msg = String((err && err.message) || '');
    if (msg.toLowerCase().includes('failed to fetch') || msg.toLowerCase().includes('load failed') || msg.toLowerCase().includes('networkerror')) {
      throw new Error('Sinyal internet terputus saat mengirim. Pastikan paket data/Wi-Fi stabil lalu coba kirim lagi.');
    }
    throw err;
  } finally {
    clearInterval(progressTimer);
    clearTimeout(timeoutId);
  }
}

function renderSuccessScreen(reg) {
  lastSubmittedRecord = reg;
  document.getElementById('registrationMainSection').classList.add('is-hidden');
  const panel = document.getElementById('successSection');
  panel.classList.remove('is-hidden');

  document.getElementById('successRegCode').textContent = reg.regCode;
  document.getElementById('successNama').textContent = reg.nama;
  document.getElementById('successKu').textContent = `${reg.ku} (${formatDobIndonesia(reg.tglLahir)})`;
  document.getElementById('successPosisi').textContent = `${reg.posisi}${reg.ukuranBaju ? ' • Baju ' + reg.ukuranBaju : ''}`;
  document.getElementById('successHpSiswa').textContent = reg.hpSiswa || '-';
  document.getElementById('successHpOrtu').textContent = reg.hpOrtu;

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetRegistrationForm() {
  document.getElementById('registrationForm').reset();
  const regDobMonth = document.getElementById('regDobMonth');
  if (regDobMonth) regDobMonth.dispatchEvent(new Event('change'));
  croppedPhotoDataUrl = '';
  uploadedPhotoMeta = null;
  document.getElementById('inputPhoto').value = '';
  document.getElementById('sameAsParentPhone').checked = false;
  document.getElementById('inputHpSiswa').readOnly = false;
  setUploadProgress(false);
  showFormAlert('');
  refreshKuField();
  updatePhotoUI();
  updateLiveCardPreview();
  document.getElementById('successSection').classList.add('is-hidden');
  document.getElementById('registrationMainSection').classList.remove('is-hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- Bind Event Listeners ---------------- */
document.addEventListener('DOMContentLoaded', () => {
  const currentYear = getLocalYear();
  const footerYear = document.getElementById('footerYear');
  if (footerYear) footerYear.textContent = String(currentYear);

  initRegDobDropdowns();

  // Live updates
  document.getElementById('inputNama').addEventListener('input', updateLiveCardPreview);
  document.querySelectorAll('input[name="posisi"]').forEach(radio => {
    radio.addEventListener('change', updateLiveCardPreview);
  });

  // Helper checkbox: Nomor anak sama dengan WA orang tua
  const samePhoneCheckbox = document.getElementById('sameAsParentPhone');
  const hpOrtuInput = document.getElementById('inputHpOrtu');
  const hpSiswaInput = document.getElementById('inputHpSiswa');

  samePhoneCheckbox.addEventListener('change', () => {
    if (samePhoneCheckbox.checked) {
      hpSiswaInput.value = hpOrtuInput.value;
      hpSiswaInput.readOnly = true;
    } else {
      hpSiswaInput.readOnly = false;
    }
  });

  hpOrtuInput.addEventListener('input', () => {
    if (samePhoneCheckbox.checked) hpSiswaInput.value = hpOrtuInput.value;
  });

  // Upload Foto Close-Up (klik atau drag-and-drop) — 100% tanpa kompresi
  const photoInput = document.getElementById('inputPhoto');
  const uploadArea = document.getElementById('photoUploadArea');

  async function handlePhotoFile(file) {
    if (!file) return;
    try {
      showFormAlert('');
      const meta = await processCloseUpPhoto(file);
      croppedPhotoDataUrl = meta.dataUrl;
      uploadedPhotoMeta = {
        fileName: meta.fileName,
        fileType: meta.fileType,
        width: meta.width,
        height: meta.height,
        sizeBytes: meta.sizeBytes
      };
      updatePhotoUI();
      showToast(`Foto asli dimuat tanpa kompresi (${meta.width}×${meta.height} px)!`);
    } catch (err) {
      showFormAlert(err.message || 'Gagal memproses foto. Coba pilih foto lain ya.');
      photoInput.value = '';
    }
  }

  photoInput.addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    handlePhotoFile(file);
  });

  uploadArea.addEventListener('dragover', e => {
    e.preventDefault();
    uploadArea.classList.add('is-dragover');
  });
  uploadArea.addEventListener('dragleave', () => {
    uploadArea.classList.remove('is-dragover');
  });
  uploadArea.addEventListener('drop', e => {
    e.preventDefault();
    uploadArea.classList.remove('is-dragover');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handlePhotoFile(file);
  });

  document.getElementById('btnRemovePhoto').addEventListener('click', () => {
    croppedPhotoDataUrl = '';
    uploadedPhotoMeta = null;
    photoInput.value = '';
    updatePhotoUI();
  });

  // Tombol bantuan WhatsApp Admin
  document.querySelectorAll('[data-wa-help]').forEach(btn => {
    btn.addEventListener('click', () => openAdminWhatsApp());
  });

  document.getElementById('btnConfirmWaSuccess').addEventListener('click', () => {
    if (!lastSubmittedRecord) {
      openAdminWhatsApp();
      return;
    }
    const r = lastSubmittedRecord;
    const msg = `Halo Admin ${CONFIG.ACADEMY_NAME},\nSaya baru saja mengisi formulir pendaftaran online:\n\n• Kode: *${r.regCode}*\n• Nama: *${r.nama}*\n• Tanggal Lahir / KU: ${formatDobIndonesia(r.tglLahir)} (*${r.ku}*)\n• Posisi: ${r.posisi}\n• Ukuran Baju / Jersey: *${r.ukuranBaju || '-'}*\n• No. Telp Anak: ${r.hpSiswa}\n• No. WA Orang Tua: ${r.hpOrtu}\n\nMohon info proses verifikasi / ACC pendaftaran. Terima kasih!`;
    openAdminWhatsApp(msg);
  });

  document.getElementById('btnRegisterAnother').addEventListener('click', resetRegistrationForm);

  // Submit Form
  const form = document.getElementById('registrationForm');
  const submitBtn = document.getElementById('btnSubmitRegistration');

  form.addEventListener('submit', async e => {
    e.preventDefault();
    showFormAlert('');

    const nama = document.getElementById('inputNama').value.trim();
    const tglLahir = getRegDobYmd();
    const kuInfo = refreshKuField();
    const posShort = getSelectedPositionShort();
    const ukuranBaju = getSelectedJerseySize();
    const hpOrtu = hpOrtuInput.value.trim();
    const hpSiswa = hpSiswaInput.value.trim();
    const consentChecked = Boolean(document.getElementById('chkParentConsent')?.checked);

    if (nama.length < 2) {
      showFormAlert('Mohon masukkan nama lengkap anak terlebih dahulu.');
      document.getElementById('inputNama').focus();
      return;
    }

    if (!tglLahir || !kuInfo.valid) {
      showFormAlert(`Pilih Tanggal, Bulan, dan Tahun Lahir anak (rentang KU-${CONFIG.KU_MIN} s/d KU-${CONFIG.KU_MAX}). Hubungi Admin via WhatsApp jika di luar rentang tersebut.`);
      const firstEmpty = !document.getElementById('regDobDay').value ? 'regDobDay'
        : (!document.getElementById('regDobMonth').value ? 'regDobMonth' : 'regDobYear');
      document.getElementById(firstEmpty)?.focus();
      return;
    }

    if (!posShort || !CONFIG.POSITION_MAP[posShort]) {
      showFormAlert('Mohon pilih posisi bermain yang diinginkan (Kiper, Bek, Gelandang, atau Penyerang).');
      return;
    }

    if (!ukuranBaju || !CONFIG.JERSEY_SIZES.includes(ukuranBaju)) {
      showFormAlert('Mohon pilih ukuran baju / jersey anak terlebih dahulu.');
      return;
    }

    if (!isValidIndoPhone(hpOrtu)) {
      showFormAlert('Mohon masukkan nomor WhatsApp Orang Tua / Wali yang valid (contoh: 0812xxxxxxxx).');
      hpOrtuInput.focus();
      return;
    }

    if (!isValidIndoPhone(hpSiswa)) {
      showFormAlert('Mohon masukkan nomor telepon anak (atau centang "Anak belum punya HP").');
      hpSiswaInput.focus();
      return;
    }

    if (!croppedPhotoDataUrl) {
      showFormAlert('Mohon unggah foto close-up wajah anak terlebih dahulu untuk Kartu Member / ID Card.');
      uploadArea.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    if (!consentChecked) {
      showFormAlert('Mohon centang kotak Persetujuan Orang Tua / Wali sebelum mengirim pendaftaran.');
      document.getElementById('chkParentConsent')?.focus();
      return;
    }

    const regRecord = {
      nama,
      tglLahir,
      ku: kuInfo.ku,
      posisi: CONFIG.POSITION_MAP[posShort],
      posisiSingkat: posShort,
      ukuranBaju,
      hpSiswa,
      hpOrtu,
      foto: croppedPhotoDataUrl,
      fotoMeta: uploadedPhotoMeta,
      parentConsent: true
    };

    const originalBtnHtml = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ Mengirim Pendaftaran...';
    setUploadProgress(true, 6, '⏳ Menyiapkan foto asli HD...');

    try {
      const payloadStr = JSON.stringify({
        action: 'submit_registration',
        registration: regRecord
      });
      const resJson = await postRegistrationWithProgress(payloadStr, (pct, lbl) => {
        setUploadProgress(true, pct, lbl);
      });

      const finalReg = {
        ...regRecord,
        regCode: resJson.regCode || `REG-${getLocalYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`
      };

      setCloudChip('connected', '✓ Data Terkirim');
      renderSuccessScreen(finalReg);
      showToast('Pendaftaran berhasil dikirim! Menunggu ACC Admin.');
    } catch (err) {
      setUploadProgress(false);
      showFormAlert(
        `Pendaftaran belum berhasil terkirim: ${err.message || 'koneksi terputus'}. Silakan coba kirim lagi atau chat Admin via WhatsApp.`
      );
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHtml;
    }
  });

  // Filter Prestasi & Lightbox Foto Bukti Juara
  const filterBar = document.getElementById('pubAchFilterBar');
  if (filterBar) {
    filterBar.querySelectorAll('button[data-ach-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        activePublicAchFilter = btn.dataset.achFilter || 'ALL';
        renderPublicAchievements();
      });
    });
  }
  const btnCloseLightbox = document.getElementById('btnCloseAchLightbox');
  if (btnCloseLightbox) btnCloseLightbox.addEventListener('click', closePublicAchLightbox);
  const lightboxModal = document.getElementById('achPhotoLightbox');
  if (lightboxModal) {
    lightboxModal.addEventListener('click', e => {
      if (e.target === lightboxModal) closePublicAchLightbox();
    });
  }

  // Inisialisasi awal
  updateAdminWaUI();
  refreshKuField();
  updatePhotoUI();
  updateLiveCardPreview();
  renderPublicProfile();
  fetchPublicAdminInfo();
});
