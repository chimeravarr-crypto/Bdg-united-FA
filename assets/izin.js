/* ==========================================================================
   Badung United Football Academy — Formulir Pengajuan Izin Latihan
   Verifikasi Kode Member (BUFA-XXXXXX) + Tanggal Lahir -> Terhubung ke Pelatih
   ========================================================================== */

const LEAVE_CONFIG = {
  ACADEMY_NAME: 'Badung United Football Academy',
  SYNC_URL: 'https://script.google.com/macros/s/AKfycbx4o4Xtf_55s9CG3OjEFPxfmwVfwWbXXTtHmDDpqks-TzCVTldsJZtddhgNorfERd_IhA/exec',
  ADMIN_WA_FALLBACK: '62895386867457'
};

let activeAdminWa = LEAVE_CONFIG.ADMIN_WA_FALLBACK;
let cachedCloudState = null;
let verifiedStudent = null;
let sessionDays = ['Selasa', 'Kamis', 'Sabtu'];
let lastSubmittedLeave = null;
let toastTimer = null;

/* ---------------- Helpers ---------------- */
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

function computeKuFromDob(dobStr, refYear = new Date().getFullYear()) {
  if (!dobStr) return null;
  const birthYear = Number(String(dobStr).split('-')[0]);
  if (!birthYear || Number.isNaN(birthYear)) return null;
  const age = refYear - birthYear;
  if (age <= 4) return 'KU-4';
  if (age >= 21) return 'KU-21';
  return `KU-${age}`;
}

function getStudentKu(st) {
  if (st && st.tglLahir) {
    const autoKu = computeKuFromDob(st.tglLahir);
    if (autoKu) return autoKu;
  }
  return (st && st.ku) ? st.ku : 'KU-12';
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

function showToast(msg) {
  const el = document.getElementById('toastBar');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 3200);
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
    chip.textContent = text || 'Terhubung ke Aplikasi';
  } else if (status === 'offline') {
    chip.className = 'cloud-status-chip is-warn';
    chip.textContent = text || 'Koneksi Terbatas';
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
  const msg = customMessage || `Halo Admin ${LEAVE_CONFIG.ACADEMY_NAME}, saya butuh bantuan terkait pengajuan izin latihan / Kode Member.`;
  window.open(`https://wa.me/${waNum}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
}

function populateSessionOptions() {
  const sel = document.getElementById('inputLeaveSession');
  if (!sel) return;
  sel.innerHTML = sessionDays.map((day, idx) =>
    `<option value="${idx + 1}">Sesi ${idx + 1} (${day})</option>`
  ).join('');
  autoMatchSessionByDate(document.getElementById('inputLeaveDate').value);
}

function autoMatchSessionByDate(dateStr) {
  const sel = document.getElementById('inputLeaveSession');
  if (!sel || !dateStr) return;
  const dayName = getDayNameId(dateStr).toLowerCase();
  if (!dayName) return;
  const idx = sessionDays.findIndex(d => String(d || '').trim().toLowerCase() === dayName);
  if (idx !== -1) {
    sel.value = String(idx + 1);
  }
}

/* ---------------- Cloud Fetch ---------------- */
async function fetchCloudState() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(LEAVE_CONFIG.SYNC_URL, { redirect: 'follow', signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const data = JSON.parse(text || '{}');
    if (!data || !Array.isArray(data.students)) {
      throw new Error('Data akademi belum tersedia di server.');
    }
    cachedCloudState = data;
    if (data.settings) {
      if (data.settings.adminWaPhone && normalizeWaNumber(data.settings.adminWaPhone)) {
        activeAdminWa = data.settings.adminWaPhone;
      }
      if (Array.isArray(data.settings.sessionDays) && data.settings.sessionDays.length > 0) {
        sessionDays = data.settings.sessionDays;
        populateSessionOptions();
      }
    }
    setCloudChip('connected', 'Terhubung ke Aplikasi Badung United');
    const waLabel = document.getElementById('adminWaInlineText');
    if (waLabel) waLabel.textContent = formatWaDisplay(activeAdminWa);
    return data;
  } catch (err) {
    clearTimeout(timer);
    setCloudChip('offline', 'Cek Koneksi Internet');
    throw err;
  }
}

/* ---------------- Verifikasi Kode Member + Tanggal Lahir ---------------- */
function showVerifiedStudentUI(st) {
  verifiedStudent = st;
  const ku = getStudentKu(st);

  document.getElementById('verifyStepCard').classList.add('is-hidden');
  document.getElementById('leaveFormStepWrap').classList.remove('is-hidden');

  const avatarInner = document.getElementById('verifiedAvatarInner');
  if (st.foto) {
    avatarInner.innerHTML = `<img src="${st.foto}" alt="${st.nama}" />`;
  } else {
    avatarInner.textContent = `#${st.no || 'BU'}`;
  }

  document.getElementById('verifiedName').textContent = st.nama;
  document.getElementById('verifiedKuPos').textContent = `${ku} • ${st.posisi || 'Pemain'}`;
  document.getElementById('verifiedCode').textContent = st.memberNo;

  setLeaveAlert('');
  populateSessionOptions();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetToVerifyStep() {
  verifiedStudent = null;
  document.getElementById('leaveForm').reset();
  const today = new Date().toISOString().slice(0, 10);
  document.getElementById('inputLeaveDate').value = today;
  autoMatchSessionByDate(today);
  setVerifyAlert('');
  setLeaveAlert('');
  document.getElementById('leaveFormStepWrap').classList.add('is-hidden');
  document.getElementById('successSection').classList.add('is-hidden');
  document.getElementById('verifyStepCard').classList.remove('is-hidden');
  document.getElementById('leaveMainSection').classList.remove('is-hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- Submit Izin ke Cloud (Aman Tanpa Menimpa Data) ---------------- */
async function submitLeaveToCloud(leaveRecord) {
  const cloudState = await fetchCloudState();

  // SAFETY GUARD: Pastikan data aplikasi valid sebelum POST
  if (!cloudState || !Array.isArray(cloudState.students) || !cloudState.settings) {
    throw new Error('Database aplikasi belum siap menerima pengajuan izin.');
  }

  if (!Array.isArray(cloudState.leaveRequests)) {
    cloudState.leaveRequests = [];
  }
  if (!Array.isArray(cloudState.activityLog)) {
    cloudState.activityLog = [];
  }

  // Cegah duplikat identik pada hari & siswa yang sama saat masih pending
  const isDuplicate = cloudState.leaveRequests.some(item =>
    item.status === 'pending' &&
    item.studentId === leaveRecord.studentId &&
    item.date === leaveRecord.date &&
    item.type === leaveRecord.type
  );
  if (!isDuplicate) {
    cloudState.leaveRequests.unshift(leaveRecord);
  }

  const now = new Date();
  const ts = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  cloudState.activityLog.unshift({
    time: ts,
    user: 'Pengajuan Izin Siswa',
    action: `${leaveRecord.typeLabel}: ${leaveRecord.nama} (${leaveRecord.ku} • ${leaveRecord.memberNo}) tgl ${formatDateId(leaveRecord.date)}`
  });
  if (cloudState.activityLog.length > 50) {
    cloudState.activityLog = cloudState.activityLog.slice(0, 50);
  }

  const payload = JSON.stringify(cloudState);
  try {
    const res = await fetch(LEAVE_CONFIG.SYNC_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: payload
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
  } catch (postErr) {
    await fetch(LEAVE_CONFIG.SYNC_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: payload
    });
  }

  return true;
}

function renderSuccessScreen(rec) {
  lastSubmittedLeave = rec;
  document.getElementById('leaveMainSection').classList.add('is-hidden');
  document.getElementById('successSection').classList.remove('is-hidden');

  document.getElementById('successLeaveCode').textContent = rec.leaveCode;
  document.getElementById('successLeaveNama').textContent = `${rec.nama} (${rec.ku})`;
  document.getElementById('successLeaveMemberNo').textContent = rec.memberNo;
  document.getElementById('successLeaveType').textContent = rec.typeLabel;
  document.getElementById('successLeaveDate').textContent = `${formatDateId(rec.date)} • Sesi ${rec.sessionIndex} (${rec.sessionDay})`;
  document.getElementById('successLeaveReason').textContent = rec.reason;

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- Init & Event Listeners ---------------- */
document.addEventListener('DOMContentLoaded', () => {
  const footerYear = document.getElementById('footerYear');
  if (footerYear) footerYear.textContent = String(new Date().getFullYear());

  const today = new Date().toISOString().slice(0, 10);
  const dateInput = document.getElementById('inputLeaveDate');
  if (dateInput) {
    dateInput.value = today;
    dateInput.addEventListener('change', e => autoMatchSessionByDate(e.target.value));
  }

  populateSessionOptions();

  // Muat data siswa di latar belakang agar verifikasi instan
  fetchCloudState().catch(() => {});

  // Form Step 1: Verifikasi Kode Member + Tanggal Lahir
  const verifyForm = document.getElementById('verifyMemberForm');
  const btnVerify = document.getElementById('btnVerifyMember');

  verifyForm.addEventListener('submit', async e => {
    e.preventDefault();
    setVerifyAlert('');

    const rawCode = document.getElementById('inputMemberCode').value;
    const normCode = normalizeMemberCode(rawCode);
    const dob = document.getElementById('inputMemberDob').value;

    if (!normCode || normCode.length < 5) {
      setVerifyAlert('Mohon masukkan Kode Member yang tertera pada Kartu Member (contoh: BUFA-104821).');
      document.getElementById('inputMemberCode').focus();
      return;
    }

    if (!dob) {
      setVerifyAlert('Mohon masukkan Tanggal Lahir siswa untuk verifikasi keamanan.');
      document.getElementById('inputMemberDob').focus();
      return;
    }

    const origText = btnVerify.textContent;
    btnVerify.disabled = true;
    btnVerify.textContent = 'Memeriksa Data Member...';

    try {
      const data = cachedCloudState || await fetchCloudState();
      const activeStudents = (data.students || []).filter(s => !s.lulus);
      const codeDigits = normCode.replace(/\D/g, '');

      const matchedByCode = activeStudents.find(s => {
        const sCode = normalizeMemberCode(s.memberNo);
        if (sCode === normCode) return true;
        // Cocokkan jika user hanya memasukkan angka akhir yang unik
        if (codeDigits && codeDigits.length >= 4 && sCode.endsWith(codeDigits)) return true;
        return false;
      });

      if (!matchedByCode) {
        setVerifyAlert(`Kode Member "${normCode}" tidak ditemukan di daftar siswa aktif. Pastikan penulisan sesuai Kartu Member atau hubungi Admin.`);
        return;
      }

      if (!matchedByCode.tglLahir) {
        setVerifyAlert('Tanggal lahir untuk member ini belum dilengkapi di data akademi. Silakan hubungi Admin via WhatsApp agar dilengkapi terlebih dahulu.');
        return;
      }

      if (String(matchedByCode.tglLahir).trim() !== String(dob).trim()) {
        setVerifyAlert('Tanggal lahir tidak cocok dengan Kode Member tersebut. Periksa kembali tanggal lahir sesuai pendaftaran.');
        return;
      }

      showVerifiedStudentUI(matchedByCode);
      showToast(`Terverifikasi: ${matchedByCode.nama}`);
    } catch (err) {
      setVerifyAlert(`Gagal terhubung ke server akademi (${err.message || 'koneksi terputus'}). Coba beberapa saat lagi atau hubungi Admin via WhatsApp.`);
    } finally {
      btnVerify.disabled = false;
      btnVerify.textContent = origText;
    }
  });

  document.getElementById('btnChangeMember').addEventListener('click', resetToVerifyStep);

  // Form Step 2: Kirim Pengajuan Izin
  const leaveForm = document.getElementById('leaveForm');
  const btnSubmitLeave = document.getElementById('btnSubmitLeave');

  leaveForm.addEventListener('submit', async e => {
    e.preventDefault();
    setLeaveAlert('');

    if (!verifiedStudent) {
      resetToVerifyStep();
      return;
    }

    const typeRadio = document.querySelector('input[name="leaveType"]:checked');
    const typeVal = typeRadio ? typeRadio.value : '';
    const dateVal = document.getElementById('inputLeaveDate').value;
    const sessVal = Number(document.getElementById('inputLeaveSession').value) || 1;
    const reasonVal = document.getElementById('inputLeaveReason').value.trim();

    if (typeVal !== 'I' && typeVal !== 'S') {
      setLeaveAlert('Mohon pilih jenis ketidakhadiran: Izin atau Sakit.');
      return;
    }

    if (!dateVal) {
      setLeaveAlert('Mohon pilih tanggal latihan yang tidak dapat diikuti.');
      document.getElementById('inputLeaveDate').focus();
      return;
    }

    if (reasonVal.length < 3) {
      setLeaveAlert('Mohon tuliskan alasan singkat ketidakhadiran (minimal 3 karakter).');
      document.getElementById('inputLeaveReason').focus();
      return;
    }

    const leaveCode = `IZIN-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`;
    const leaveRecord = {
      id: 'izin_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      leaveCode,
      studentId: verifiedStudent.id,
      memberNo: verifiedStudent.memberNo,
      nama: verifiedStudent.nama,
      ku: getStudentKu(verifiedStudent),
      posisi: verifiedStudent.posisi || '',
      no: verifiedStudent.no || '',
      type: typeVal,
      typeLabel: typeVal === 'S' ? 'Sakit' : 'Izin',
      date: dateVal,
      sessionIndex: sessVal,
      sessionDay: sessionDays[sessVal - 1] || `Sesi ${sessVal}`,
      reason: reasonVal,
      status: 'pending',
      submittedAt: new Date().toISOString()
    };

    const origHtml = btnSubmitLeave.innerHTML;
    btnSubmitLeave.disabled = true;
    btnSubmitLeave.textContent = 'Mengirim Pengajuan Izin ke Pelatih...';

    try {
      await submitLeaveToCloud(leaveRecord);
      renderSuccessScreen(leaveRecord);
      showToast('Pengajuan izin berhasil dikirim ke Pelatih!');
    } catch (err) {
      setLeaveAlert(`Pengajuan belum berhasil dikirim (${err.message || 'koneksi terputus'}). Silakan coba kirim ulang atau kabari Admin via WhatsApp.`);
    } finally {
      btnSubmitLeave.disabled = false;
      btnSubmitLeave.innerHTML = origHtml;
    }
  });

  // Tombol WhatsApp & Reset
  document.querySelectorAll('[data-wa-help]').forEach(btn => {
    btn.addEventListener('click', () => openAdminWhatsApp());
  });

  document.getElementById('btnSendLeaveWa').addEventListener('click', () => {
    if (!lastSubmittedLeave) {
      openAdminWhatsApp();
      return;
    }
    const r = lastSubmittedLeave;
    const msg = `Halo Admin / Pelatih ${LEAVE_CONFIG.ACADEMY_NAME},\nSaya baru saja mengirim pengajuan *${r.typeLabel}* melalui website:\n\n• Kode Izin: *${r.leaveCode}*\n• Nama: *${r.nama}* (${r.ku})\n• Member ID: *${r.memberNo}*\n• Tanggal Latihan: ${formatDateId(r.date)} (Sesi ${r.sessionIndex} - ${r.sessionDay})\n• Alasan: ${r.reason}\n\nTerima kasih.`;
    openAdminWhatsApp(msg);
  });

  document.getElementById('btnSubmitAnotherLeave').addEventListener('click', resetToVerifyStep);
});
