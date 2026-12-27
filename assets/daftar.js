/* ==========================================================================
   Badung United Football Academy — Formulir Pendaftaran Online
   Terhubung langsung dengan aplikasi utama Bdg-united-FA (Google Apps Script)
   ========================================================================== */

const CONFIG = {
  // Nama resmi akademi
  ACADEMY_NAME: 'Badung United Football Academy',

  // URL Google Apps Script yang sama dengan aplikasi utama (index.html)
  SYNC_URL: 'https://script.google.com/macros/s/AKfycbw8lsDu7RW93wUvQaHfSeuE6ZuZUZKi8O5EcW6pPvqnOyfZYZ4-7ut5kuHdhKj-mgSqhA/exec',

  // Nomor WhatsApp Admin untuk tombol bantuan & konfirmasi
  ADMIN_WA_FALLBACK: '62895386867457',
  ADMIN_WA_LABEL_PLACEHOLDER: '+62 895-3868-67457',

  // Rentang Kelompok Usia (KU-6 s/d KU-20, termasuk usia ganjil)
  KU_MIN: 6,
  KU_MAX: 20,

  // Pemetaan posisi sederhana -> format resmi aplikasi Bdg-united-FA
  POSITION_MAP: {
    'Kiper': 'Penjaga Gawang (Kiper)',
    'Bek': 'Bek (Defender)',
    'Gelandang': 'Gelandang (Midfielder)',
    'Penyerang': 'Penyerang (Striker)'
  }
};

/* ---------------- State Halaman Pendaftaran ---------------- */
let activeAdminWa = CONFIG.ADMIN_WA_FALLBACK;
let croppedPhotoDataUrl = '';
let uploadedPhotoMeta = null;
let cloudStatus = 'checking'; // 'checking' | 'connected' | 'offline'
let lastSubmittedRecord = null;
let toastTimer = null;

/* ---------------- Utility Helpers ---------------- */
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

/**
 * Menghitung Kelompok Usia (KU-6 s/d KU-20, termasuk usia ganjil: KU-6, KU-7, KU-8, dst.)
 * berdasarkan tahun berjalan dikurangi tahun lahir — otomatis menyesuaikan setiap pergantian tahun.
 */
function calculateKuInfo(dobStr, refYear = new Date().getFullYear()) {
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
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 3200);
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

function openAdminWhatsApp(customMessage) {
  const waNum = normalizeWaNumber(activeAdminWa);
  if (!waNum) {
    showToast('Nomor WhatsApp Admin belum diatur (placeholder). Hubungi pengurus Badung United secara langsung atau tunggu pembaruan nomor.');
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
  if (waNum) {
    noteEl.textContent = `WhatsApp Admin: ${formatWaDisplay(waNum)}`;
  } else {
    noteEl.textContent = `Kontak Admin: ${CONFIG.ADMIN_WA_LABEL_PLACEHOLDER}`;
  }
}

function setCloudChip(status, text) {
  cloudStatus = status;
  const chip = document.getElementById('cloudStatusChip');
  if (!chip) return;
  if (status === 'connected') {
    chip.className = 'cloud-status-chip';
    chip.textContent = text || 'Terhubung ke Sistem Akademi';
  } else if (status === 'offline') {
    chip.className = 'cloud-status-chip is-warn';
    chip.textContent = text || 'Koneksi Sistem Terbatas';
  } else {
    chip.className = 'cloud-status-chip';
    chip.textContent = text || 'Memeriksa Koneksi...';
  }
}

/* ---------------- Status Siap Formulir (Tanpa Tarik Database Berat di Awal) ---------------- */
function initCloudConnection() {
  // Hindari mengunduh seluruh database + foto siswa saat halaman baru dibuka agar formulir langsung cepat.
  // Sinkronisasi Cloud terbaru tetap dijalankan secara aman tepat saat tombol Kirim ditekan.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    setCloudChip('offline', 'Offline — Cek Internet');
    return;
  }
  setCloudChip('connected', 'Siap Mengirim ke Sistem Akademi');
}

/* ---------------- Update KU Otomatis (Read-Only) ---------------- */
function refreshKuField() {
  const dobInput = document.getElementById('inputDob');
  const kuBox = document.getElementById('kuLockedBox');
  const kuDisplay = document.getElementById('kuDisplayText');
  const kuHidden = document.getElementById('inputKuAuto');
  const kuHint = document.getElementById('kuHintText');

  const info = calculateKuInfo(dobInput.value);

  if (info.empty) {
    kuBox.className = 'ku-locked-box';
    kuDisplay.textContent = 'Otomatis dari Tanggal Lahir';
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
      kuHint.textContent = 'Mohon masukkan tanggal lahir yang valid.';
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

/* ---------------- Baca Foto Asli Tanpa Kompresi (Kualitas Penuh untuk ID Card) ---------------- */
function processCloseUpPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('File yang dipilih harus berupa gambar (JPG/PNG/WEBP).'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file foto.'));
    reader.onload = ev => {
      const originalDataUrl = ev.target.result;
      // Validasi bahwa file benar-benar gambar valid tanpa mengubah atau mengompresi piksel aslinya
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak didukung atau rusak.'));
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

  if (croppedPhotoDataUrl) {
    uploadBox.classList.add('has-photo');
    thumbFrame.innerHTML = `<img src="${croppedPhotoDataUrl}" alt="Pratinjau foto close-up pendaftar" />`;
    btnRemove.classList.remove('is-hidden');
    cardPhotoBox.innerHTML = `<img src="${croppedPhotoDataUrl}" alt="Foto ID Card" />`;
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

function updateLiveCardPreview() {
  const nameVal = document.getElementById('inputNama').value.trim();
  const dobVal = document.getElementById('inputDob').value;
  const kuInfo = calculateKuInfo(dobVal);
  const posShort = getSelectedPositionShort();

  document.getElementById('previewCardYear').textContent = String(Math.max(2026, new Date().getFullYear()));
  document.getElementById('previewCardName').textContent = nameVal ? nameVal.toUpperCase() : 'NAMA PENDAFTAR';
  document.getElementById('previewCardKu').textContent = kuInfo.valid ? kuInfo.ku : 'KU-?';
  document.getElementById('previewCardPos').textContent = posShort ? posShort.toUpperCase() : 'PILIH POSISI';
  document.getElementById('previewCardDob').textContent = dobVal ? formatDobIndonesia(dobVal) : '—';
}

/* ---------------- Submit Pendaftaran ke Cloud (Turbo v2 Atomic + Fallback v1 Aman) ---------------- */
async function submitRegistrationToCloud(regObj) {
  // Langkah 1: Ping cepat (?mode=ping) untuk cek apakah Apps Script sudah v2 Turbo.
  // - Jika sudah v2: respons cuma ~35 byte (< 0.5 detik) -> langsung kirim atomic 1 foto saja!
  // - Jika masih v1: v1 mengabaikan ?mode=ping dan mengembalikan state penuh -> langsung kita pakai ulang (tidak 2x GET!).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  let getRes;
  try {
    getRes = await fetch(`${CONFIG.SYNC_URL}?mode=ping`, { redirect: 'follow', cache: 'no-store', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!getRes.ok) {
    throw new Error(`Server belum merespons (HTTP ${getRes.status}).`);
  }
  const rawText = await getRes.text();
  let cloudState = null;
  try {
    cloudState = JSON.parse(rawText || '{}');
  } catch (e) {
    throw new Error('Respons server tidak valid.');
  }

  // JALUR TURBO v2: Kirim HANYA 1 data pendaftar + 1 foto asli (langsung disimpan ke Google Drive HD oleh server!)
  if (cloudState && Number(cloudState.apiVersion) >= 2) {
    const atomicPayload = JSON.stringify({
      action: 'submit_registration',
      registration: regObj
    });
    try {
      const postRes = await fetch(CONFIG.SYNC_URL, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: atomicPayload
      });
      if (!postRes.ok) throw new Error('HTTP ' + postRes.status);
      const resJson = JSON.parse((await postRes.text()) || '{}');
      if (resJson && resJson.ok === false) {
        throw new Error(resJson.error || 'Gagal menyimpan pendaftaran di server.');
      }
    } catch (postErr) {
      if (postErr && String(postErr.message || '').includes('Gagal menyimpan')) throw postErr;
      await fetch(CONFIG.SYNC_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: atomicPayload
      });
    }
    return true;
  }

  // FALLBACK v1 AMAN: Pastikan state yang ditarik benar-benar data aplikasi (memiliki array students)
  if (!cloudState || !Array.isArray(cloudState.students) || !cloudState.settings) {
    throw new Error('Database aplikasi belum siap menerima pendaftaran online.');
  }

  if (!Array.isArray(cloudState.pendingRegistrations)) {
    cloudState.pendingRegistrations = [];
  }
  if (!Array.isArray(cloudState.activityLog)) {
    cloudState.activityLog = [];
  }

  // Cegah duplikat identik jika tombol terklik dua kali
  const isDuplicate = cloudState.pendingRegistrations.some(item =>
    String(item.nama || '').trim().toLowerCase() === regObj.nama.toLowerCase() &&
    item.tglLahir === regObj.tglLahir &&
    item.hpOrtu === regObj.hpOrtu
  );
  if (!isDuplicate) {
    cloudState.pendingRegistrations.unshift(regObj);
  }

  const now = new Date();
  const timeStamp = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  cloudState.activityLog.unshift({
    time: timeStamp,
    user: 'Pendaftaran Online',
    action: `Pendaftar baru: ${regObj.nama} (${regObj.ku} • ${regObj.posisiSingkat}) — Menunggu ACC`
  });
  if (cloudState.activityLog.length > 50) {
    cloudState.activityLog = cloudState.activityLog.slice(0, 50);
  }

  // Langkah 2 (v1): Kirim kembali state yang sudah ditambahkan pendaftar pending
  const payload = JSON.stringify(cloudState);
  try {
    const postRes = await fetch(CONFIG.SYNC_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: payload
    });
    if (!postRes.ok) throw new Error('HTTP ' + postRes.status);
  } catch (postErr) {
    // Fallback no-cors (sesuai mekanisme aplikasi utama index.html)
    await fetch(CONFIG.SYNC_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: payload
    });
  }

  return true;
}

function renderSuccessScreen(reg) {
  lastSubmittedRecord = reg;
  document.getElementById('registrationMainSection').classList.add('is-hidden');
  const panel = document.getElementById('successSection');
  panel.classList.remove('is-hidden');

  document.getElementById('successRegCode').textContent = reg.regCode;
  document.getElementById('successNama').textContent = reg.nama;
  document.getElementById('successKu').textContent = `${reg.ku} (${formatDobIndonesia(reg.tglLahir)})`;
  document.getElementById('successPosisi').textContent = reg.posisi;
  document.getElementById('successHpSiswa').textContent = reg.hpSiswa || '-';
  document.getElementById('successHpOrtu').textContent = reg.hpOrtu;

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetRegistrationForm() {
  document.getElementById('registrationForm').reset();
  croppedPhotoDataUrl = '';
  uploadedPhotoMeta = null;
  document.getElementById('inputPhoto').value = '';
  document.getElementById('sameAsParentPhone').checked = false;
  document.getElementById('inputHpSiswa').readOnly = false;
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
  // Set batasan tanggal wajar di date picker (tetap validasi ketat lewat JS)
  const currentYear = new Date().getFullYear();
  const dobEl = document.getElementById('inputDob');
  dobEl.min = `${currentYear - CONFIG.KU_MAX}-01-01`;
  dobEl.max = `${currentYear - CONFIG.KU_MIN}-12-31`;

  // Footer tahun
  const footerYear = document.getElementById('footerYear');
  if (footerYear) footerYear.textContent = String(currentYear);

  // Live updates
  document.getElementById('inputNama').addEventListener('input', updateLiveCardPreview);
  dobEl.addEventListener('input', () => {
    refreshKuField();
    updateLiveCardPreview();
  });
  dobEl.addEventListener('change', () => {
    refreshKuField();
    updateLiveCardPreview();
  });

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
    if (samePhoneCheckbox.checked) {
      hpSiswaInput.value = hpOrtuInput.value;
    }
  });

  // Upload Foto Close-Up (klik atau drag-and-drop) — tanpa kompresi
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
      showToast(`Foto asli dimuat tanpa kompresi (${meta.width}×${meta.height} px).`);
    } catch (err) {
      showFormAlert(err.message || 'Gagal memproses foto. Coba pilih foto lain.');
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
    const msg = `Halo Admin ${CONFIG.ACADEMY_NAME},\nSaya baru saja mengisi formulir pendaftaran online:\n\n• Kode: *${r.regCode}*\n• Nama: *${r.nama}*\n• Tanggal Lahir / KU: ${formatDobIndonesia(r.tglLahir)} (*${r.ku}*)\n• Posisi: ${r.posisi}\n• No. Telp Anak: ${r.hpSiswa}\n• No. WA Orang Tua: ${r.hpOrtu}\n\nMohon info proses verifikasi / ACC pendaftaran. Terima kasih!`;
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
    const tglLahir = dobEl.value;
    const kuInfo = refreshKuField();
    const posShort = getSelectedPositionShort();
    const hpOrtu = hpOrtuInput.value.trim();
    const hpSiswa = hpSiswaInput.value.trim();

    if (nama.length < 2) {
      showFormAlert('Mohon masukkan nama lengkap pendaftar terlebih dahulu.');
      document.getElementById('inputNama').focus();
      return;
    }

    if (!tglLahir || !kuInfo.valid) {
      showFormAlert(`Tanggal lahir harus berada dalam rentang KU-${CONFIG.KU_MIN} s/d KU-${CONFIG.KU_MAX}. Jika usia di luar rentang tersebut, silakan hubungi Admin via WhatsApp.`);
      dobEl.focus();
      return;
    }

    if (!posShort || !CONFIG.POSITION_MAP[posShort]) {
      showFormAlert('Mohon pilih posisi bermain yang diinginkan di tim (Kiper, Bek, Gelandang, atau Penyerang).');
      return;
    }

    if (!isValidIndoPhone(hpOrtu)) {
      showFormAlert('Mohon masukkan nomor WhatsApp Orang Tua / Wali yang valid (contoh: 0812xxxxxxxx).');
      hpOrtuInput.focus();
      return;
    }

    if (!isValidIndoPhone(hpSiswa)) {
      showFormAlert('Mohon masukkan nomor telepon pendaftar (atau centang "Sama dengan No. WA Orang Tua" jika anak belum memiliki HP).');
      hpSiswaInput.focus();
      return;
    }

    if (!croppedPhotoDataUrl) {
      showFormAlert('Mohon unggah foto close-up wajah pendaftar terlebih dahulu untuk pembuatan Kartu Member / ID Card.');
      uploadArea.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const regCode = `REG-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`;
    const regRecord = {
      id: 'reg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      regCode,
      nama,
      tglLahir,
      ku: kuInfo.ku,
      posisi: CONFIG.POSITION_MAP[posShort],
      posisiSingkat: posShort,
      hpSiswa,
      hpOrtu,
      foto: croppedPhotoDataUrl,
      fotoMeta: uploadedPhotoMeta,
      status: 'pending',
      submittedAt: new Date().toISOString()
    };

    const originalBtnHtml = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Mengirim Pendaftaran ke Sistem Badung United...';

    try {
      await submitRegistrationToCloud(regRecord);
      setCloudChip('connected', 'Data Terkirim ke Aplikasi');
      renderSuccessScreen(regRecord);
      showToast('Pendaftaran berhasil dikirim! Menunggu ACC Admin.');
    } catch (err) {
      showFormAlert(
        `Pendaftaran belum berhasil dikirim ke server (${err.message || 'koneksi terputus'}). Silakan periksa internet Anda dan coba klik kirim lagi, atau hubungi Admin via WhatsApp.`
      );
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHtml;
    }
  });

  // Inisialisasi awal
  updateAdminWaUI();
  refreshKuField();
  updatePhotoUI();
  updateLiveCardPreview();
  initCloudConnection();
});
