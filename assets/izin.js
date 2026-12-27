/* ==========================================================================
   Badung United Football Academy — Portal Siswa (Satu Pintu)
   Verifikasi Kode Member (BUFA-XXXXXX) + Tanggal Lahir (+ Ingat di HP Ini)
   -> Tab 1: Jadwal Turnamen & Sparing + Daftar Skuad Terpilih per KU
   -> Tab 2: Ajukan Izin Latihan (otomatis terhubung ke Absensi Pelatih)
   ========================================================================== */

const LEAVE_CONFIG = {
  ACADEMY_NAME: 'Badung United Football Academy',
  SYNC_URL: 'https://script.google.com/macros/s/AKfycbw8lsDu7RW93wUvQaHfSeuE6ZuZUZKi8O5EcW6pPvqnOyfZYZ4-7ut5kuHdhKj-mgSqhA/exec',
  ADMIN_WA_FALLBACK: '62895386867457',
  REMEMBER_KEY: 'bufa_portal_member_v1'
};

let activeAdminWa = LEAVE_CONFIG.ADMIN_WA_FALLBACK;
let cachedCloudState = null;
let verifiedStudent = null;
let sessionDays = ['Selasa', 'Kamis', 'Sabtu'];
let lastSubmittedLeave = null;
let activePortalTab = 'jadwal'; // 'jadwal' | 'izin'
let showAllKuTournaments = false;
let toastTimer = null;

/* ---------------- Helpers ---------------- */
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
  const msg = customMessage || `Halo Admin ${LEAVE_CONFIG.ACADEMY_NAME}, saya butuh bantuan terkait Portal Siswa / Kode Member / Jadwal Turnamen.`;
  window.open(`https://wa.me/${waNum}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
}

function populateSessionOptions() {
  const sel = document.getElementById('inputLeaveSession');
  if (!sel) return;
  sel.innerHTML = sessionDays.map((day, idx) =>
    `<option value="${idx + 1}">Sesi ${idx + 1} (${escapeHtml(day)})</option>`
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

/* ---------------- Remember Me di HP (1x Masuk) ---------------- */
function saveRememberedMember(memberNo, dob) {
  try {
    localStorage.setItem(LEAVE_CONFIG.REMEMBER_KEY, JSON.stringify({ memberNo, dob }));
  } catch (e) {}
}

function loadRememberedMember() {
  try {
    const raw = localStorage.getItem(LEAVE_CONFIG.REMEMBER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.memberNo && parsed.dob) return parsed;
  } catch (e) {}
  return null;
}

function clearRememberedMember() {
  try {
    localStorage.removeItem(LEAVE_CONFIG.REMEMBER_KEY);
  } catch (e) {}
}

/* ---------------- Cloud Fetch (Turbo v2 ?mode=portal + Fallback v1 Aman) ---------------- */
let serverApiVersion = 1;

async function fetchCloudState(forceFull = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const reqUrl = forceFull
      ? LEAVE_CONFIG.SYNC_URL
      : `${LEAVE_CONFIG.SYNC_URL}?mode=portal`;
    const res = await fetch(reqUrl, { redirect: 'follow', cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const data = JSON.parse(text || '{}');
    if (!data || !Array.isArray(data.students)) {
      throw new Error('Data akademi belum tersedia di server.');
    }
    if (Number(data.apiVersion) >= 2) {
      serverApiVersion = Number(data.apiVersion);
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
    setCloudChip('connected', serverApiVersion >= 2 ? 'Terhubung Cepat (Turbo v2)' : 'Terhubung ke Aplikasi Badung United');
    const waLabel = document.getElementById('adminWaInlineText');
    if (waLabel) waLabel.textContent = formatWaDisplay(activeAdminWa);
    return data;
  } catch (err) {
    clearTimeout(timer);
    setCloudChip('offline', 'Cek Koneksi Internet');
    throw err;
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
  }
}

/* ---------------- Render Jadwal Turnamen & Sparing + Skuad ---------------- */
function getPositionGroupOrder(pos) {
  const p = String(pos || '').toLowerCase();
  if (p.includes('kiper') || p.includes('gawang')) return { idx: 1, label: 'Kiper' };
  if (p.includes('bek') || p.includes('defender')) return { idx: 2, label: 'Bek' };
  if (p.includes('gelandang') || p.includes('midfielder')) return { idx: 3, label: 'Gelandang' };
  if (p.includes('penyerang') || p.includes('striker')) return { idx: 4, label: 'Penyerang' };
  return { idx: 5, label: 'Pemain' };
}

function getTournamentPlayerRole(trn, studentId) {
  if (trn && trn.squadRoles && trn.squadRoles[studentId] === 'cadangan') return 'cadangan';
  return 'inti';
}

function sortPlayersByPosAndName(players) {
  return [...players].sort((a, b) => {
    const posDiff = getPositionGroupOrder(a.posisi).idx - getPositionGroupOrder(b.posisi).idx;
    if (posDiff !== 0) return posDiff;
    return String(a.nama || '').localeCompare(String(b.nama || ''), 'id');
  });
}

function renderPortalTournaments() {
  if (!verifiedStudent || !cachedCloudState) return;
  const myKu = getStudentKu(verifiedStudent);
  const allTournaments = Array.isArray(cachedCloudState.tournaments) ? cachedCloudState.tournaments : [];
  const allStudents = Array.isArray(cachedCloudState.students) ? cachedCloudState.students : [];
  const todayStr = new Date().toISOString().slice(0, 10);

  // Urutkan jadwal terdekat dulu, lalu yang sudah lewat
  const sorted = [...allTournaments].sort((a, b) => {
    const aPast = a.date && a.date < todayStr ? 1 : 0;
    const bPast = b.date && b.date < todayStr ? 1 : 0;
    if (aPast !== bPast) return aPast - bPast;
    return String(a.date || '').localeCompare(String(b.date || ''));
  });

  const myKuEvents = sorted.filter(t => t && (t.ku === myKu || t.ku === 'ALL'));
  const visibleEvents = showAllKuTournaments ? sorted : myKuEvents;

  // Update count badge & scope buttons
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
        <p class="trn-empty-desc">Begitu pelatih merilis jadwal turnamen atau sparing untuk ${escapeHtml(myKu)}, jadwal dan daftar lengkap tim (Pemain Inti &amp; Cadangan) akan otomatis muncul di sini.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = visibleEvents.map(trn => {
    const squadIds = Array.isArray(trn.squadIds) ? trn.squadIds : [];
    const isMeInSquad = squadIds.includes(verifiedStudent.id);
    const myRole = isMeInSquad ? getTournamentPlayerRole(trn, verifiedStudent.id) : '';
    const hasSquadList = squadIds.length > 0;
    const isSparing = trn.type === 'Sparing';
    const isPast = trn.date && trn.date < todayStr;
    const kuLabel = trn.ku === 'ALL' ? 'Semua KU' : trn.ku;
    const dayName = getDayNameId(trn.date);

    let bannerClass = 'is-tbd';
    let bannerText = 'Daftar tim pertandingan segera diumumkan pelatih';
    if (isMeInSquad && myRole === 'cadangan') {
      bannerClass = 'is-in-reserve';
      bannerText = '★ KAMU MASUK TIM — PEMAIN CADANGAN!';
    } else if (isMeInSquad) {
      bannerClass = 'is-in';
      bannerText = '★ KAMU MASUK TIM — PEMAIN INTI!';
    } else if (hasSquadList && (trn.ku === myKu || trn.ku === 'ALL')) {
      bannerClass = 'is-out';
      bannerText = 'Belum masuk daftar tim kali ini — Tetap semangat latihan!';
    } else if (hasSquadList) {
      bannerClass = 'is-out';
      bannerText = `Jadwal khusus ${kuLabel}`;
    }

    // Kumpulkan semua anggota tim & pisahkan Pemain Inti vs Cadangan
    const squadEntries = squadIds
      .map(id => {
        const st = allStudents.find(s => s.id === id);
        if (!st) return null;
        return { student: st, role: getTournamentPlayerRole(trn, id) };
      })
      .filter(Boolean);

    const intiPlayers = sortPlayersByPosAndName(
      squadEntries.filter(x => x.role !== 'cadangan').map(x => x.student)
    );
    const cadanganPlayers = sortPlayersByPosAndName(
      squadEntries.filter(x => x.role === 'cadangan').map(x => x.student)
    );

    const renderPlayerChip = (st, roleType) => {
      const isMe = st.id === verifiedStudent.id;
      const posShort = getPositionGroupOrder(st.posisi).label;
      const roleLabel = roleType === 'cadangan' ? 'Cadangan' : 'Inti';
      const roleClass = roleType === 'cadangan' ? 'is-cadangan' : 'is-inti';
      return `
        <div class="trn-player-chip ${roleClass} ${isMe ? 'is-me' : ''}">
          <span class="chip-no">#${escapeHtml(st.no)}</span>
          <span class="chip-name">${isMe ? '★ ' : ''}${escapeHtml(st.nama)}</span>
          <span class="chip-pos">${escapeHtml(posShort)}</span>
          <span class="chip-role-badge ${roleClass}">${roleLabel}</span>
          ${isMe ? '<span class="chip-me-badge">KAMU</span>' : ''}
        </div>
      `;
    };

    let squadHtml = `<p class="field-hint">Daftar pemain yang berangkat sedang disiapkan oleh pelatih.</p>`;
    if (squadEntries.length > 0) {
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
      ? `Daftar Lengkap Tim Kamu (${squadEntries.length} Pemain • ${intiPlayers.length} Inti, ${cadanganPlayers.length} Cadangan)`
      : `Daftar Lengkap Tim Pertandingan (${squadEntries.length} Pemain${squadEntries.length > 0 ? ` • ${intiPlayers.length} Inti, ${cadanganPlayers.length} Cadangan` : ''})`;

    return `
      <article class="trn-card ${isMeInSquad ? 'is-selected-me' : ''}">
        <div class="trn-status-banner ${bannerClass}">
          <span>${escapeHtml(bannerText)}</span>
          ${isPast ? '<span style="opacity:0.8;font-size:0.7rem;">SELESAI</span>' : ''}
        </div>
        <div class="trn-card-body">
          <div class="trn-card-badges">
            <span class="trn-pill ${isSparing ? 'is-sparing' : 'is-turnamen'}">${escapeHtml(trn.type || 'Turnamen')}</span>
            <span class="trn-pill is-ku">${escapeHtml(kuLabel)}</span>
          </div>

          <h3 class="trn-card-title">${escapeHtml(trn.title)}</h3>

          <div class="trn-meta-box">
            <div class="trn-meta-row"><strong>Tanggal:</strong> <span>${dayName ? escapeHtml(dayName) + ', ' : ''}${escapeHtml(formatDateId(trn.date))}${trn.time ? ' • ' + escapeHtml(trn.time) : ''}</span></div>
            <div class="trn-meta-row"><strong>Lokasi:</strong> <span>${escapeHtml(trn.location || '-')}</span></div>
            ${trn.notes ? `<div class="trn-meta-row"><strong>Catatan:</strong> <span>${escapeHtml(trn.notes)}</span></div>` : ''}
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

/* ---------------- Verifikasi Kode Member + Tanggal Lahir ---------------- */
function findVerifiedStudentInData(data, rawCode, dob) {
  const normCode = normalizeMemberCode(rawCode);
  const activeStudents = (data.students || []).filter(s => !s.lulus);
  const codeDigits = normCode.replace(/\D/g, '');

  const matchedByCode = activeStudents.find(s => {
    const sCode = normalizeMemberCode(s.memberNo);
    if (sCode === normCode) return true;
    if (codeDigits && codeDigits.length >= 4 && sCode.endsWith(codeDigits)) return true;
    return false;
  });

  if (!matchedByCode) {
    return { ok: false, error: `Kode Member "${normCode}" tidak ditemukan di daftar siswa aktif. Pastikan penulisan sesuai Kartu Member atau hubungi Admin.` };
  }
  if (!matchedByCode.tglLahir) {
    return { ok: false, error: 'Tanggal lahir untuk member ini belum dilengkapi di data akademi. Silakan hubungi Admin via WhatsApp agar dilengkapi terlebih dahulu.' };
  }
  if (String(matchedByCode.tglLahir).trim() !== String(dob).trim()) {
    return { ok: false, error: 'Tanggal lahir tidak cocok dengan Kode Member tersebut. Periksa kembali tanggal lahir sesuai pendaftaran.' };
  }
  return { ok: true, student: matchedByCode };
}

function showVerifiedStudentUI(st) {
  verifiedStudent = st;
  const ku = getStudentKu(st);

  document.getElementById('verifyStepCard').classList.add('is-hidden');
  document.getElementById('leaveFormStepWrap').classList.remove('is-hidden');

  const avatarInner = document.getElementById('verifiedAvatarInner');
  if (st.foto) {
    avatarInner.innerHTML = `<img src="${st.foto}" alt="${escapeHtml(st.nama)}" />`;
  } else {
    avatarInner.textContent = `#${st.no || 'BU'}`;
  }

  document.getElementById('verifiedName').textContent = st.nama;
  document.getElementById('verifiedKuPos').textContent = `${ku} • ${st.posisi || 'Pemain'}`;
  document.getElementById('verifiedCode').textContent = st.memberNo;

  setLeaveAlert('');
  populateSessionOptions();
  renderPortalTournaments();
  switchPortalTab(activePortalTab);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetToVerifyStep(clearSaved = true) {
  verifiedStudent = null;
  if (clearSaved) clearRememberedMember();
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

/* ---------------- Submit Izin ke Cloud (Turbo v2 Atomic 0.3KB + Fallback v1 Aman) ---------------- */
async function submitLeaveToCloud(leaveRecord) {
  // JALUR TURBO v2: Kirim HANYA 0.3 KB data izin langsung ke server (< 1 detik!) tanpa unduh ulang seluruh database!
  if (serverApiVersion >= 2) {
    const atomicPayload = JSON.stringify({
      action: 'submit_leave',
      leave: leaveRecord
    });
    try {
      const res = await fetch(LEAVE_CONFIG.SYNC_URL, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: atomicPayload
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const resJson = JSON.parse((await res.text()) || '{}');
      if (resJson && resJson.ok === false) {
        throw new Error(resJson.error || 'Gagal menyimpan pengajuan izin di server.');
      }
    } catch (postErr) {
      if (postErr && String(postErr.message || '').includes('Gagal menyimpan')) throw postErr;
      await fetch(LEAVE_CONFIG.SYNC_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: atomicPayload
      });
    }
    return true;
  }

  // FALLBACK v1 AMAN (sebelum Apps Script diperbarui ke v2)
  const cloudState = await fetchCloudState(true);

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
document.addEventListener('DOMContentLoaded', async () => {
  const footerYear = document.getElementById('footerYear');
  if (footerYear) footerYear.textContent = String(new Date().getFullYear());

  // Baca parameter tab awal dari URL (?tab=izin atau ?tab=jadwal)
  try {
    const params = new URLSearchParams(window.location.search);
    const tabParam = (params.get('tab') || '').toLowerCase();
    if (tabParam === 'izin') activePortalTab = 'izin';
    else activePortalTab = 'jadwal';
  } catch (e) {
    activePortalTab = 'jadwal';
  }

  const today = new Date().toISOString().slice(0, 10);
  const dateInput = document.getElementById('inputLeaveDate');
  if (dateInput) {
    dateInput.value = today;
    dateInput.addEventListener('change', e => autoMatchSessionByDate(e.target.value));
  }

  populateSessionOptions();

  // Bind portal tab switcher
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
    showToast('Memuat jadwal terbaru...');
    try {
      await fetchCloudState();
      if (verifiedStudent) {
        const refreshed = (cachedCloudState.students || []).find(s => s.id === verifiedStudent.id);
        if (refreshed) verifiedStudent = refreshed;
        renderPortalTournaments();
      }
      showToast('Jadwal & skuad terbaru berhasil dimuat!');
    } catch (e) {
      showToast('Gagal memuat ulang, cek koneksi internet.');
    }
  });

  // Muat data siswa di latar belakang + auto-masuk jika sebelumnya mencentang "Ingat di HP ini"
  const remembered = loadRememberedMember();
  fetchCloudState()
    .then(data => {
      if (remembered && !verifiedStudent) {
        const res = findVerifiedStudentInData(data, remembered.memberNo, remembered.dob);
        if (res.ok) {
          showVerifiedStudentUI(res.student);
        }
      }
    })
    .catch(() => {});

  // Form Step 1: Verifikasi Kode Member + Tanggal Lahir
  const verifyForm = document.getElementById('verifyMemberForm');
  const btnVerify = document.getElementById('btnVerifyMember');

  verifyForm.addEventListener('submit', async e => {
    e.preventDefault();
    setVerifyAlert('');

    const rawCode = document.getElementById('inputMemberCode').value;
    const normCode = normalizeMemberCode(rawCode);
    const dob = document.getElementById('inputMemberDob').value;
    const rememberChecked = document.getElementById('chkRememberMember')?.checked;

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
      const result = findVerifiedStudentInData(data, normCode, dob);
      if (!result.ok) {
        setVerifyAlert(result.error);
        return;
      }

      if (rememberChecked) {
        saveRememberedMember(result.student.memberNo, dob);
      } else {
        clearRememberedMember();
      }

      showVerifiedStudentUI(result.student);
      showToast(`Selamat datang, ${result.student.nama}!`);
    } catch (err) {
      setVerifyAlert(`Gagal terhubung ke server akademi (${err.message || 'koneksi terputus'}). Coba beberapa saat lagi atau hubungi Admin via WhatsApp.`);
    } finally {
      btnVerify.disabled = false;
      btnVerify.textContent = origText;
    }
  });

  document.getElementById('btnChangeMember').addEventListener('click', () => resetToVerifyStep(true));

  // Form Step 2: Kirim Pengajuan Izin
  const leaveForm = document.getElementById('leaveForm');
  const btnSubmitLeave = document.getElementById('btnSubmitLeave');

  leaveForm.addEventListener('submit', async e => {
    e.preventDefault();
    setLeaveAlert('');

    if (!verifiedStudent) {
      resetToVerifyStep(false);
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
    document.getElementById('inputLeaveDate').value = new Date().toISOString().slice(0, 10);
    autoMatchSessionByDate(document.getElementById('inputLeaveDate').value);
    document.getElementById('successSection').classList.add('is-hidden');
    document.getElementById('leaveMainSection').classList.remove('is-hidden');
    switchPortalTab('jadwal');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});
