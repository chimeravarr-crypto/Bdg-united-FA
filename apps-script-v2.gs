/**
 * ============================================================================
 * BADUNG UNITED FOOTBALL ACADEMY — GOOGLE APPS SCRIPT v3 (AMAN + TURBO + DRIVE HD)
 * ============================================================================
 * FITUR UTAMA v3:
 * 1. KEAMANAN SERVER PENUH:
 *    - Login diverifikasi di server menggunakan hash SHA-256 + salt (PIN asli
 *      TIDAK PERNAH dikirim ke browser atau tampil di respons publik).
 *    - Semua akses baca/ubah data Admin & Pelatih wajib membawa token sesi valid.
 *    - Portal Siswa diverifikasi di server (Kode Member + Tanggal Lahir),
 *      hanya mengirim data siswa tersebut & daftar nama tim (tanpa tgl lahir/HP anak lain).
 *    - Pengambilan foto (?mode=photo / action: "get_photo") wajib token valid dan
 *      dibatasi HANYA file gambar di dalam folder "Badung United FA - Foto Siswa HD".
 *    - Aksi sensitif/hapus (hapus siswa, hapus user, ubah SPP, hapus kas, reset keuangan,
 *      hapus izin/turnamen, impor backup) diverifikasi dengan kata sandi otorisasi Admin di server.
 * 2. ANTI DATA HILANG & ANTI TIMPA:
 *    - Perubahan dikirim per-operasi (action: "apply_ops") dan digabung atomik di server
 *      dalam LockService dengan bypass cache, sehingga 2 pelatih bisa absen bersamaan tanpa saling timpa.
 *    - Cadangan otomatis bergulir di sheet _BUFA_BACKUP_V3 (5 versi terakhir) & blokir hapus massal.
 *    - Kode Member baru dibuat berurutan & dijamin unik oleh server (kode lama tetap utuh).
 * 3. FOTO HD ASLI TANPA KOMPRESI + KECEPATAN TURBO:
 *    - Foto siswa & pendaftar tetap 100% asli (0% kompresi) di Google Drive.
 *    - Cek duplikat pendaftar dilakukan SEBELUM upload foto ke Drive + batas anti-spam.
 *    - Cache RAM memeriksa ukuran byte UTF-8 aktual & selalu dibersihkan sebelum tulis baru.
 *
 * CARA PASANG (URL /exec TETAP SAMA, TIDAK PERLU UBAH LINK WEBSITE):
 * 1. Buka Google Sheets akademi -> Ekstensi -> Apps Script.
 * 2. Hapus kode lama, tempel SELURUH kode ini, lalu klik Simpan (Ctrl+S).
 * 3. Pilih fungsi "AKTIFKAN_DAN_PERCEPAT_SEKARANG" di dropdown atas, klik Jalankan (Run).
 *    - Tunggu ~10 detik hingga log menampilkan "SELESAI! Upgrade v3 sukses".
 * 4. Klik Terapkan (Deploy) -> Kelola deployment -> klik ikon pensil (Edit) ->
 *    Versi: pilih "Versi baru" -> klik Terapkan (Deploy).
 * ============================================================================
 */

var BUFA_API_VERSION = 3;
var STATE_SHEET_V2 = '_BUFA_STATE_V2';
var BACKUP_SHEET_V3 = '_BUFA_BACKUP_V3';
var DRIVE_FOLDER_NAME = 'Badung United FA - Foto Siswa HD';
var CACHE_KEY_STATE = 'BUFA_STATE_V3_JSON';
var CACHE_TTL_SEC = 300;
var CHUNK_SIZE = 45000;
var MAX_CACHE_BYTES = 90000;
var MAX_BACKUP_VERSIONS = 5;
var SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;       // 14 hari untuk Admin/Pelatih
var PORTAL_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 hari untuk Portal Siswa ("Ingat di HP ini")
var MAX_STAFF_SESSIONS = 40;
var MAX_PORTAL_SESSIONS = 200;
var ACTION_GUARD_SALT = 'BUFA_GUARD_v3::';
var DEFAULT_ACTION_GUARD_HASH = 'fddfbd594b7d9a5b6fa245ce93055fa5aad9ed11553465eed4727137bd6bb944';
var MAX_PENDING_REGISTRATIONS = 150;
var MAX_REG_PHOTO_B64_CHARS = 20 * 1024 * 1024; // ~15 MB foto asli tanpa kompresi

/**
 * JALANKAN FUNGSI INI 1 KALI SETELAH TEMPEL KODE v3!
 * - Memindahkan sisa foto base64 ke Google Drive HD (0% kompresi)
 * - Mengubah PIN user lama menjadi hash SHA-256 tersamar (PIN tetap sama saat login!)
 * - Menyiapkan nomor urut Kode Member unik (kode lama tidak berubah)
 * - Membuat cadangan awal di _BUFA_BACKUP_V3
 */
function AKTIFKAN_DAN_PERCEPAT_SEKARANG() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var state = loadStateObject_(true);
    if (!state || !Array.isArray(state.students)) {
      Logger.log('PERHATIAN: Belum ditemukan data siswa di Sheets.');
      return 'NO_EXISTING_DATA';
    }

    var beforeBytes = getUtf8ByteLength_(JSON.stringify(state));
    var migration = offloadBase64PhotosToDrive_(state);
    var hashedUsers = migratePlaintextPins_(state);
    ensureMemberSequence_(state);
    state.apiVersion = BUFA_API_VERSION;
    state._rev = (Number(state._rev) || 0) + 1;

    saveBackupSnapshot_(state, 'Aktivasi v3');
    saveStateObject_(state);
    var afterBytes = getUtf8ByteLength_(JSON.stringify(state));

    var msg = 'SELESAI! Upgrade v3 sukses.\n'
      + '• Jumlah siswa: ' + (state.students || []).length + '\n'
      + '• Akun diamankan (hash SHA-256): ' + hashedUsers + ' akun\n'
      + '• Foto HD dipindahkan ke Drive: ' + migration.migratedCount + ' foto\n'
      + '• Ukuran database Google Sheets: ' + formatBytes_(beforeBytes) + ' -> ' + formatBytes_(afterBytes) + '\n'
      + 'Sekarang klik Terapkan (Deploy) -> Kelola deployment -> Edit -> Versi baru -> Terapkan!';
    Logger.log(msg);
    return msg;
  } finally {
    lock.releaseLock();
  }
}

/* =========================== HTTP GET HANDLER =========================== */
function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    var mode = String(params.mode || '').toLowerCase();

    // 1. Ping ringan (tanpa data pribadi)
    if (mode === 'ping') {
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        status: 'turbo_ready',
        authRequired: true
      });
    }

    // 2. Info publik aman (nama akademi, logo, profil singkat, galeri prestasi, WA admin, hari sesi — nol data anak/PIN)
    if (mode === 'public_info' || mode === 'auth') {
      var stPub = loadStateObject_(false);
      var setPub = (stPub && stPub.settings) ? stPub.settings : {};
      var pubName = setPub.academyName || 'Badung United Football Academy';
      var pubWa = setPub.adminWaPhone || '62895386867457';
      var pubDays = Array.isArray(setPub.sessionDays) && setPub.sessionDays.length === 3
        ? setPub.sessionDays
        : ['Selasa', 'Kamis', 'Sabtu'];
      var pubLogo = isAllowedPhotoUrl_(setPub.customLogo) ? setPub.customLogo : '';
      var pubProfile = {
        tagline: String(setPub.profileTagline || 'Membentuk Karakter & Prestasi Pesepakbola Muda Badung').trim(),
        founded: String(setPub.profileFounded || 'Akademi Sepak Bola Badung, Bali').trim(),
        location: String(setPub.profileLocation || 'Lapangan Umum Mengwi, Badung').trim(),
        description: String(setPub.profileDescription || 'Badung United Football Academy membina talenta sepak bola usia dini mulai KU-6 hingga KU-20 dengan kurikulum latihan terukur, evaluasi performa berkala, dan pengalaman bertanding di turnamen resmi se-Bali.').trim()
      };
      var pubAchievements = (stPub && Array.isArray(stPub.achievements) ? stPub.achievements : [])
        .filter(function(a) { return a && a.title; })
        .map(function(a) {
          return {
            id: String(a.id || ''),
            rank: String(a.rank || 'Juara 1'),
            title: String(a.title || ''),
            ku: String(a.ku || 'Semua KU'),
            date: String(a.date || ''),
            caption: String(a.caption || ''),
            photo: isAllowedPhotoUrl_(a.photo) ? a.photo : '',
            photoDriveId: String(a.photoDriveId || '')
          };
        });
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        authMode: 'server',
        academyName: pubName,
        adminWaPhone: pubWa,
        sessionDays: pubDays,
        customLogo: pubLogo,
        profile: pubProfile,
        achievements: pubAchievements,
        settings: {
          academyName: pubName,
          adminWaPhone: pubWa,
          sessionDays: pubDays,
          customLogo: pubLogo,
          profileTagline: pubProfile.tagline,
          profileFounded: pubProfile.founded,
          profileLocation: pubProfile.location,
          profileDescription: pubProfile.description
        }
      });
    }

    // 3. Ambil 1 file foto HD asli dari folder khusus (WAJIB token valid & cek folder!)
    if (mode === 'photo') {
      var fileId = String(params.id || '').trim();
      var token = String(params.token || '').trim();
      return handleAuthorizedPhotoFetch_(fileId, token);
    }

    // 4. Semua mode lain (termasuk bare GET & ?mode=portal lama) DITOLAK tanpa autentikasi
    return jsonResponse_({
      ok: false,
      apiVersion: BUFA_API_VERSION,
      authRequired: true,
      error: 'Silakan masuk terlebih dahulu.'
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      apiVersion: BUFA_API_VERSION,
      error: 'Terjadi gangguan pada server. Silakan coba lagi.'
    });
  }
}

/* =========================== HTTP POST HANDLER =========================== */
function doPost(e) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var payload = JSON.parse(rawBody || '{}');
    var action = payload && payload.action ? String(payload.action) : '';

    // -------- A. AUTENTIKASI STAFF (ADMIN / KEPSEK / PELATIH) --------
    if (action === 'login') {
      var uname = String(payload.username || '').trim().toLowerCase();
      var pin = String(payload.pin || '').trim();
      if (!uname || !pin) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Masukkan username dan PIN terlebih dahulu.' });
      }
      if (isRateLimited_('login_' + uname, 12, 600)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Terlalu banyak percobaan gagal. Coba lagi 10 menit lagi.' });
      }

      lock.waitLock(25000);
      locked = true;
      var stLogin = loadStateObject_(true);
      if (!stLogin || !Array.isArray(stLogin.users) || stLogin.users.length === 0) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Daftar akun akademi belum tersedia di server.' });
      }
      var migrated = migratePlaintextPins_(stLogin);
      if (migrated > 0) {
        saveStateObject_(stLogin);
      }

      var foundUser = null;
      for (var i = 0; i < stLogin.users.length; i++) {
        var u = stLogin.users[i];
        if (u && String(u.username || '').trim().toLowerCase() === uname) {
          if (verifyUserPin_(u, pin)) {
            foundUser = u;
          }
          break;
        }
      }
      if (!foundUser) {
        recordRateLimitHit_('login_' + uname, 600);
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Username atau PIN salah.' });
      }

      clearRateLimit_('login_' + uname);
      var newToken = createStaffSession_(foundUser);
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        token: newToken,
        user: sanitizeUser_(foundUser),
        state: sanitizeStateForRole_(stLogin, foundUser.role)
      });
    }

    if (action === 'logout') {
      revokeStaffSession_(String(payload.token || ''));
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION });
    }

    if (action === 'get_state') {
      var sessRead = verifyStaffSession_(String(payload.token || ''));
      if (!sessRead) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, authExpired: true, error: 'Sesi sudah berakhir. Silakan masuk lagi.' });
      }
      var stRead = loadStateObject_(false);
      if (!stRead || !Array.isArray(stRead.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Data akademi belum tersedia.' });
      }
      // Pastikan user masih ada di state
      var liveUser = findUserById_(stRead, sessRead.userId);
      if (!liveUser) {
        revokeStaffSession_(String(payload.token || ''));
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, authExpired: true, error: 'Akun sudah tidak aktif. Silakan masuk lagi.' });
      }
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        user: sanitizeUser_(liveUser),
        state: sanitizeStateForRole_(stRead, liveUser.role)
      });
    }

    if (action === 'get_photo') {
      return handleAuthorizedPhotoFetch_(String(payload.id || '').trim(), String(payload.token || payload.portalToken || '').trim());
    }

    // -------- B. PORTAL SISWA (VERIFIKASI SERVER-SIDE + DATA TERBATAS) --------
    if (action === 'portal_verify') {
      var stPortal = loadStateObject_(false);
      if (!stPortal || !Array.isArray(stPortal.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Data akademi belum siap. Coba sebentar lagi.' });
      }

      var verifiedSt = null;
      var activePortalToken = String(payload.portalToken || '').trim();

      if (activePortalToken) {
        var pSess = verifyPortalSession_(activePortalToken);
        if (pSess) {
          verifiedSt = findActiveStudentById_(stPortal, pSess.studentId);
        }
        if (!verifiedSt) {
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, portalExpired: true, error: 'Sesi kartu member perlu masuk ulang.' });
        }
      } else {
        var normCode = normalizeMemberCode_(payload.memberNo);
        var dob = String(payload.dob || '').trim();
        if (!normCode || normCode.length < 5) {
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Masukkan Kode Member sesuai Kartu Member (contoh: BUFA-104821).' });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Pilih Tanggal Lahir anak dengan lengkap.' });
        }
        if (isRateLimited_('portal_' + normCode, 15, 600)) {
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Terlalu banyak percobaan. Tunggu 10 menit atau hubungi Admin.' });
        }

        var matchRes = matchStudentByCode_(stPortal.students, normCode);
        if (!matchRes.ok) {
          recordRateLimitHit_('portal_' + normCode, 600);
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: matchRes.error });
        }
        var cand = matchRes.student;
        if (!cand.tglLahir) {
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Tanggal lahir siswa ini belum terisi di data akademi. Hubungi Admin lewat WhatsApp ya.' });
        }
        if (String(cand.tglLahir).trim() !== dob) {
          recordRateLimitHit_('portal_' + normCode, 600);
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Tanggal lahir tidak cocok dengan Kode Member ini. Coba periksa lagi ya.' });
        }
        clearRateLimit_('portal_' + normCode);
        verifiedSt = cand;
        activePortalToken = createPortalSession_(verifiedSt.id);
      }

      return jsonResponse_(buildPortalResponse_(stPortal, verifiedSt, activePortalToken));
    }

    if (action === 'portal_logout') {
      revokePortalSession_(String(payload.portalToken || ''));
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION });
    }

    // -------- C. SUBMIT IZIN SISWA (VERIFIKASI SERVER, WHITELIST FIELD, STATUS PENDING) --------
    if (action === 'submit_leave') {
      lock.waitLock(25000);
      locked = true;
      var stLeave = loadStateObject_(true);
      if (!stLeave || !Array.isArray(stLeave.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum siap.' });
      }

      var leaveStudent = null;
      var pTok = String(payload.portalToken || '').trim();
      if (pTok) {
        var ps = verifyPortalSession_(pTok);
        if (ps) leaveStudent = findActiveStudentById_(stLeave, ps.studentId);
      }
      if (!leaveStudent && payload.memberNo && payload.dob) {
        var normFallback = normalizeMemberCode_(payload.memberNo);
        if (isRateLimited_('portal_' + normFallback, 15, 600)) {
          return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Terlalu banyak percobaan verifikasi. Tunggu beberapa menit lalu coba lagi.' });
        }
        var mRes = matchStudentByCode_(stLeave.students, normFallback);
        if (mRes.ok && mRes.student.tglLahir && String(mRes.student.tglLahir).trim() === String(payload.dob).trim()) {
          clearRateLimit_('portal_' + normFallback);
          leaveStudent = mRes.student;
        } else {
          recordRateLimitHit_('portal_' + normFallback, 600);
        }
      }
      if (!leaveStudent) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, portalExpired: true, error: 'Verifikasi member diperlukan ulang. Silakan masuk lagi.' });
      }

      var rawLeave = payload.leave || payload;
      var lType = String(rawLeave.type || '').toUpperCase();
      if (lType !== 'I' && lType !== 'S') {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Pilih jenis ketidakhadiran: Izin atau Sakit.' });
      }
      var lDate = String(rawLeave.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(lDate)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Tanggal latihan tidak valid.' });
      }
      var lSessIdx = Math.max(1, Math.min(3, Number(rawLeave.sessionIndex) || 1));
      var lReason = String(rawLeave.reason || '').trim().substring(0, 300);
      if (lReason.length < 3) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Tuliskan alasan singkat minimal 3 huruf.' });
      }
      if (isRateLimited_('leave_' + leaveStudent.id, 10, 900)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Terlalu banyak pengiriman izin dalam waktu singkat. Coba sebentar lagi.' });
      }
      recordRateLimitHit_('leave_' + leaveStudent.id, 900);

      var sDays = (stLeave.settings && Array.isArray(stLeave.settings.sessionDays) && stLeave.settings.sessionDays.length === 3)
        ? stLeave.settings.sessionDays
        : ['Selasa', 'Kamis', 'Sabtu'];
      var stKu = computeKuServer_(leaveStudent.tglLahir) || leaveStudent.ku || 'KU-12';
      var lCode = 'IZIN-' + getWitaYear_() + '-' + String(Math.floor(1000 + Math.random() * 9000));
      var cleanLeave = {
        id: 'izin_' + Date.now() + '_' + randomHex_(4),
        leaveCode: lCode,
        studentId: leaveStudent.id,
        memberNo: leaveStudent.memberNo || '',
        nama: leaveStudent.nama || '',
        ku: stKu,
        posisi: leaveStudent.posisi || '',
        no: leaveStudent.no || '',
        type: lType,
        typeLabel: lType === 'S' ? 'Sakit' : 'Izin',
        date: lDate,
        sessionIndex: lSessIdx,
        sessionDay: sDays[lSessIdx - 1] || ('Sesi ' + lSessIdx),
        reason: lReason,
        status: 'pending',
        submittedAt: new Date().toISOString()
      };

      if (!Array.isArray(stLeave.leaveRequests)) stLeave.leaveRequests = [];
      var existingDupLeave = null;
      for (var dl = 0; dl < stLeave.leaveRequests.length; dl++) {
        var item = stLeave.leaveRequests[dl];
        if (item && item.status === 'pending'
          && item.studentId === cleanLeave.studentId
          && item.date === cleanLeave.date
          && item.type === cleanLeave.type) {
          existingDupLeave = item;
          break;
        }
      }
      if (!existingDupLeave) {
        stLeave.leaveRequests.unshift(cleanLeave);
        if (stLeave.leaveRequests.length > 250) {
          stLeave.leaveRequests = stLeave.leaveRequests.slice(0, 250);
        }
        prependActivityLog_(stLeave, 'Pengajuan Izin Siswa',
          cleanLeave.typeLabel + ': ' + cleanLeave.nama + ' (' + cleanLeave.ku + ' • ' + cleanLeave.memberNo + ') tgl ' + cleanLeave.date);
        stLeave._rev = (Number(stLeave._rev) || 0) + 1;
        saveStateObject_(stLeave);
      }

      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        action: 'submit_leave',
        duplicate: Boolean(existingDupLeave),
        leave: existingDupLeave || cleanLeave
      });
    }

    // -------- C2. UPDATE UKURAN BAJU / JERSEY DARI PORTAL SISWA (TERVERIFIKASI TOKEN) --------
    if (action === 'portal_update_jersey') {
      lock.waitLock(25000);
      locked = true;
      var stJer = loadStateObject_(true);
      if (!stJer || !Array.isArray(stJer.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum siap.' });
      }
      var jerTok = String(payload.portalToken || '').trim();
      var jerSess = jerTok ? verifyPortalSession_(jerTok) : null;
      var jerStu = jerSess ? findActiveStudentById_(stJer, jerSess.studentId) : null;
      if (!jerStu) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, portalExpired: true, error: 'Verifikasi member diperlukan ulang. Silakan masuk lagi.' });
      }
      if (isRateLimited_('jersey_' + jerStu.id, 15, 900)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Terlalu sering mengubah ukuran dalam waktu singkat. Coba sebentar lagi.' });
      }
      var cleanJerSize = sanitizeJerseySize_(payload.ukuranBaju);
      if (!cleanJerSize) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Pilih ukuran baju yang valid (S Anak s/d XXL).' });
      }
      recordRateLimitHit_('jersey_' + jerStu.id, 900);
      jerStu.ukuranBaju = cleanJerSize;
      prependActivityLog_(stJer, 'Portal Siswa',
        'Update ukuran jersey: ' + (jerStu.nama || '-') + ' (' + (jerStu.memberNo || '-') + ') -> ' + cleanJerSize);
      stJer._rev = (Number(stJer._rev) || 0) + 1;
      saveStateObject_(stJer);
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        action: 'portal_update_jersey',
        ukuranBaju: cleanJerSize
      });
    }

    // -------- D. SUBMIT PENDAFTARAN ONLINE (VALIDASI + ANTI-SPAM + CEK DUPLIKAT SEBELUM DRIVE) --------
    if (action === 'submit_registration' && payload.registration) {
      var rawReg = payload.registration;
      var rNama = String(rawReg.nama || '').trim().substring(0, 100);
      var rDob = String(rawReg.tglLahir || '').trim();
      var rPosShort = String(rawReg.posisiSingkat || '').trim();
      var rUkuranBaju = sanitizeJerseySize_(rawReg.ukuranBaju);
      var rHpOrtu = String(rawReg.hpOrtu || '').trim().substring(0, 25);
      var rHpSiswa = String(rawReg.hpSiswa || '').trim().substring(0, 25);
      var rConsent = rawReg.parentConsent === true;
      var posMap = {
        'Kiper': 'Penjaga Gawang (Kiper)',
        'Bek': 'Bek (Defender)',
        'Gelandang': 'Gelandang (Midfielder)',
        'Penyerang': 'Penyerang (Striker)'
      };

      if (rNama.length < 2) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Nama lengkap anak minimal 2 huruf.' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rDob)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Tanggal lahir tidak valid.' });
      }
      var rKu = computeKuServer_(rDob);
      var rAge = getWitaYear_() - Number(rDob.split('-')[0]);
      if (!rKu || rAge < 6 || rAge > 20) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Usia pendaftaran harus antara KU-6 sampai KU-20.' });
      }
      if (!posMap[rPosShort]) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Pilih posisi bermain: Kiper, Bek, Gelandang, atau Penyerang.' });
      }
      var ortuDigits = rHpOrtu.replace(/\D/g, '');
      var siswaDigits = rHpSiswa.replace(/\D/g, '');
      if (ortuDigits.length < 9 || ortuDigits.length > 15 || siswaDigits.length < 9 || siswaDigits.length > 15) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Nomor WhatsApp / telepon belum valid.' });
      }
      if (!rConsent) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Persetujuan orang tua/wali wajib dicentang terlebih dahulu.' });
      }
      if (!rawReg.foto || !isBase64Image_(rawReg.foto)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Foto wajah pendaftar wajib berupa file gambar yang valid.' });
      }
      if (String(rawReg.foto).length > MAX_REG_PHOTO_B64_CHARS) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Ukuran foto terlalu besar (maksimal ~15 MB). Coba pilih foto lain.' });
      }
      if (isRateLimited_('reg_' + ortuDigits, 5, 900)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Terlalu banyak pendaftaran dari nomor ini. Coba lagi 15 menit lagi atau chat Admin.' });
      }

      lock.waitLock(25000);
      locked = true;
      var stReg = loadStateObject_(true);
      if (!stReg || !Array.isArray(stReg.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum siap.' });
      }
      if (!Array.isArray(stReg.pendingRegistrations)) stReg.pendingRegistrations = [];
      if (stReg.pendingRegistrations.length >= MAX_PENDING_REGISTRATIONS) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Antrean pendaftaran sedang penuh. Silakan hubungi Admin via WhatsApp.' });
      }

      // CEK DUPLIKAT SEBELUM UPLOAD KE DRIVE (cegah file yatim di Google Drive!)
      var existingDup = null;
      for (var d = 0; d < stReg.pendingRegistrations.length; d++) {
        var it = stReg.pendingRegistrations[d];
        if (it
          && String(it.nama || '').trim().toLowerCase() === rNama.toLowerCase()
          && it.tglLahir === rDob
          && String(it.hpOrtu || '').replace(/\D/g, '') === ortuDigits) {
          existingDup = it;
          break;
        }
      }
      if (existingDup) {
        return jsonResponse_({
          ok: true,
          apiVersion: BUFA_API_VERSION,
          action: 'submit_registration',
          duplicate: true,
          regCode: existingDup.regCode || '',
          fotoDriveId: existingDup.fotoDriveId || ''
        });
      }

      recordRateLimitHit_('reg_' + ortuDigits, 900);

      // Upload foto ASLI TANPA KOMPRESI ke Google Drive
      var uploaded = saveBase64PhotoToDrive_(rawReg.foto, 'reg_' + rNama, rawReg.fotoMeta);
      if (!uploaded) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Gagal menyimpan foto ke Google Drive. Coba kirim ulang ya.' });
      }

      var regCode = 'REG-' + getWitaYear_() + '-' + String(Math.floor(1000 + Math.random() * 9000));
      var cleanReg = {
        id: 'reg_' + Date.now() + '_' + randomHex_(4),
        regCode: regCode,
        nama: rNama,
        tglLahir: rDob,
        ku: rKu,
        posisi: posMap[rPosShort],
        posisiSingkat: rPosShort,
        ukuranBaju: rUkuranBaju,
        hpSiswa: rHpSiswa,
        hpOrtu: rHpOrtu,
        foto: uploaded.viewUrl,
        fotoDriveId: uploaded.fileId,
        fotoDownloadUrl: uploaded.downloadUrl,
        fotoMeta: sanitizeFotoMeta_(rawReg.fotoMeta),
        parentConsent: true,
        parentConsentAt: new Date().toISOString(),
        status: 'pending',
        submittedAt: new Date().toISOString()
      };

      stReg.pendingRegistrations.unshift(cleanReg);
      prependActivityLog_(stReg, 'Pendaftaran Online',
        'Pendaftar baru: ' + cleanReg.nama + ' (' + cleanReg.ku + ' • ' + cleanReg.posisiSingkat + (rUkuranBaju ? ' • Baju ' + rUkuranBaju : '') + ') — Menunggu ACC');
      stReg._rev = (Number(stReg._rev) || 0) + 1;
      saveStateObject_(stReg);

      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        action: 'submit_registration',
        duplicate: false,
        regCode: regCode,
        fotoDriveId: uploaded.fileId
      });
    }

    // -------- E. OPERASI TERAUTENTIKASI STAFF (APPLY_OPS ATOMIC PER-PERUBAHAN) --------
    if (action === 'apply_ops') {
      var staffSess = verifyStaffSession_(String(payload.token || ''));
      if (!staffSess) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, authExpired: true, error: 'Sesi sudah berakhir. Silakan masuk lagi.' });
      }
      var ops = Array.isArray(payload.ops) ? payload.ops : [];
      if (ops.length === 0) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Tidak ada perubahan untuk disimpan.' });
      }

      lock.waitLock(25000);
      locked = true;
      var st = loadStateObject_(true); // Selalu bypass cache di dalam lock!
      if (!st || !Array.isArray(st.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum siap.' });
      }
      var actor = findUserById_(st, staffSess.userId);
      if (!actor) {
        revokeStaffSession_(String(payload.token || ''));
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, authExpired: true, error: 'Akun sudah tidak aktif.' });
      }

      ensureStateShape_(st);
      var needsBackup = false;
      var destructiveTypes = {
        delete_student: true, delete_user: true, finance_reset: true,
        import_state: true, clear_log: true, kas_delete: true
      };
      for (var k = 0; k < ops.length; k++) {
        if (ops[k] && destructiveTypes[ops[k].type]) {
          needsBackup = true;
          break;
        }
      }
      if (needsBackup) {
        saveBackupSnapshot_(st, actor.nama + ' (' + ops.map(function(o) { return o && o.type; }).join(',') + ')');
      }

      var appliedOpIds = [];
      var photoUpdates = { students: {}, pendingRegistrations: {}, achievements: {} };
      var deferredSheetOps = [];
      var actionPass = String(payload.actionPassword || '');
      var callerToken = String(payload.token || '');

      for (var oi = 0; oi < ops.length; oi++) {
        var op = ops[oi];
        if (!op || !op.type) continue;
        var opId = String(op.opId || '');
        if (opId && st._appliedOpIds.indexOf(opId) !== -1) {
          appliedOpIds.push(opId);
          continue; // Idempotent: sudah pernah dijalankan sebelumnya
        }
        var resOp = applySingleOp_(st, actor, op, actionPass, photoUpdates, deferredSheetOps, callerToken);
        if (!resOp.ok) {
          return jsonResponse_({
            ok: false,
            apiVersion: BUFA_API_VERSION,
            error: resOp.error || 'Gagal menyimpan perubahan.',
            authActionError: Boolean(resOp.authActionError),
            failedOpId: opId
          });
        }
        if (opId) {
          st._appliedOpIds.unshift(opId);
          if (st._appliedOpIds.length > 300) st._appliedOpIds = st._appliedOpIds.slice(0, 300);
          appliedOpIds.push(opId);
        }
      }

      st.apiVersion = BUFA_API_VERSION;
      st._rev = (Number(st._rev) || 0) + 1;
      saveStateObject_(st);

      // Jalankan sinkronisasi tab laporan SPP / Kas HANYA setelah state JSON berhasil disimpan!
      for (var ds = 0; ds < deferredSheetOps.length; ds++) {
        try { deferredSheetOps[ds](); } catch (sheetErr) { Logger.log('Sheet sync warning: ' + sheetErr); }
      }

      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        rev: st._rev,
        appliedOpIds: appliedOpIds,
        photoUpdates: photoUpdates,
        state: sanitizeStateForRole_(st, actor.role)
      });
    }

    // -------- F. MIGRASI FOTO KE DRIVE (KHUSUS ADMIN) --------
    if (action === 'migrate_photos') {
      var admToken = String(payload.token || '');
      var admSess = verifyStaffSession_(admToken);
      if (!admSess || admSess.role !== 'Admin') {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Hanya Admin yang dapat menjalankan migrasi foto.' });
      }
      lock.waitLock(25000);
      locked = true;
      var stMig = loadStateObject_(true);
      if (!stMig || !Array.isArray(stMig.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum tersedia.' });
      }
      var liveAdmin = findUserById_(stMig, admSess.userId);
      if (!liveAdmin || liveAdmin.role !== 'Admin') {
        revokeStaffSession_(admToken);
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, authExpired: true, error: 'Akses Admin tidak lagi aktif.' });
      }
      var resMig = offloadBase64PhotosToDrive_(stMig);
      stMig._rev = (Number(stMig._rev) || 0) + 1;
      saveStateObject_(stMig);
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        action: 'migrate_photos',
        migratedCount: resMig.migratedCount,
        totalBytesAfter: getUtf8ByteLength_(JSON.stringify(stMig))
      });
    }

    // -------- G. TOLAK SEMUA POST TANPA AUTENTIKASI / PAYLOAD TAK DIKENAL --------
    return jsonResponse_({
      ok: false,
      apiVersion: BUFA_API_VERSION,
      authRequired: true,
      error: 'Akses ditolak. Perbarui halaman dan masuk terlebih dahulu.'
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      apiVersion: BUFA_API_VERSION,
      error: 'Server sedang sibuk atau terjadi kesalahan. Coba kirim ulang sebentar lagi.'
    });
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (e) {}
    }
  }
}

/* =========================== ATOMIC OP EXECUTOR =========================== */
function applySingleOp_(st, actor, op, actionPass, photoUpdates, deferredSheetOps, callerToken) {
  var t = String(op.type || '');
  var p = op.payload || {};
  var role = actor.role || 'Pelatih';
  var isAdminRole = role === 'Admin';
  var isFinanceRole = role === 'Admin' || role === 'Kepala Sekolah';
  var sheetQueue = Array.isArray(deferredSheetOps) ? deferredSheetOps : [];

  // 1. Absensi (Pelatih / Kepsek / Admin)
  if (t === 'set_attendance') {
    var key = String(p.key || '');
    var sid = String(p.studentId || '');
    var val = String(p.value || '');
    if (!key || !sid) return { ok: false, error: 'Data absensi tidak lengkap.' };
    if (val && ['H', 'I', 'S', 'A'].indexOf(val) === -1) return { ok: false, error: 'Kode absensi tidak valid.' };
    if (!st.attendance[key]) st.attendance[key] = {};
    if (!st.attendanceMeta[key]) st.attendanceMeta[key] = {};
    if (!val) {
      delete st.attendance[key][sid];
      delete st.attendanceMeta[key][sid];
    } else {
      st.attendance[key][sid] = val;
      st.attendanceMeta[key][sid] = {
        by: actor.nama,
        at: getWitaShortTimestamp_()
      };
    }
    var stObj = findStudentById_(st, sid);
    prependActivityLog_(st, actor.nama, 'Absensi ' + (stObj ? stObj.nama : sid) + ' (' + key + '): ' + (val || 'Kosong'));
    return { ok: true };
  }

  // 1b. Absensi Massal ("Tandai Hadir Semua")
  if (t === 'set_attendance_bulk') {
    var bKey = String(p.key || '');
    var bIds = Array.isArray(p.studentIds) ? p.studentIds.map(String) : [];
    var bVal = String(p.value || 'H');
    if (!bKey || bIds.length === 0) return { ok: false, error: 'Data absensi massal tidak lengkap.' };
    if (['H', 'I', 'S', 'A'].indexOf(bVal) === -1) return { ok: false, error: 'Kode absensi tidak valid.' };
    if (!st.attendance[bKey]) st.attendance[bKey] = {};
    if (!st.attendanceMeta[bKey]) st.attendanceMeta[bKey] = {};
    var tsNow = getWitaShortTimestamp_();
    bIds.forEach(function(id) {
      st.attendance[bKey][id] = bVal;
      st.attendanceMeta[bKey][id] = { by: actor.nama, at: tsNow };
    });
    prependActivityLog_(st, actor.nama, 'Tandai ' + bVal + ' massal (' + bIds.length + ' siswa) pada ' + bKey);
    return { ok: true };
  }

  // 1c. Catatan Aktivitas Ringan
  if (t === 'log_activity') {
    var aText = String(p.text || '').trim().substring(0, 200);
    if (aText) prependActivityLog_(st, actor.nama, aText);
    return { ok: true };
  }

  // 2. Materi latihan sesi
  if (t === 'set_session_topic') {
    var tKey = String(p.key || '');
    if (!tKey) return { ok: false, error: 'Sesi tidak valid.' };
    st.sessionTopics[tKey] = String(p.topic || '').trim().substring(0, 200);
    return { ok: true };
  }

  // 3. Nilai performa & catatan
  if (t === 'set_performance') {
    var pSid = String(p.studentId || '');
    if (!pSid) return { ok: false, error: 'Siswa tidak ditemukan.' };
    var cleanScores = sanitizePerfObj_(p.scores || {});
    if (p.monthKey) {
      var mKey = String(p.monthKey);
      if (!st.performanceMonthly[pSid]) st.performanceMonthly[pSid] = {};
      st.performanceMonthly[pSid][mKey] = cleanScores;
    }
    if (p.latestScores) {
      st.performance[pSid] = sanitizePerfObj_(p.latestScores);
    } else {
      st.performance[pSid] = cleanScores;
    }
    var pSt = findStudentById_(st, pSid);
    prependActivityLog_(st, actor.nama, 'Simpan nilai performa: ' + (pSt ? pSt.nama : pSid) + (p.monthKey ? ' (' + p.monthKey + ')' : ''));
    return { ok: true };
  }

  // 4. Tambah / Edit Siswa (Admin / Kepsek)
  if (t === 'upsert_student') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat mengubah data siswa.' };
    var stuIn = p.student || {};
    var sNama = String(stuIn.nama || '').trim().substring(0, 100);
    if (!sNama) return { ok: false, error: 'Nama siswa wajib diisi.' };

    var existingIdx = -1;
    if (stuIn.id) {
      for (var i = 0; i < st.students.length; i++) {
        if (st.students[i] && st.students[i].id === stuIn.id) { existingIdx = i; break; }
      }
    }
    var existingSt = existingIdx >= 0 ? st.students[existingIdx] : null;
    var finalId = existingSt ? existingSt.id : (stuIn.id || ('s_' + Date.now() + '_' + randomHex_(3)));
    var finalMemberNo = (existingSt && existingSt.memberNo) ? existingSt.memberNo : nextUniqueMemberNo_(st);

    var fotoVal = existingSt ? (existingSt.foto || '') : '';
    var fotoDriveId = existingSt ? (existingSt.fotoDriveId || '') : '';
    var fotoDownloadUrl = existingSt ? (existingSt.fotoDownloadUrl || '') : '';

    if (stuIn.foto === '') {
      fotoVal = '';
      fotoDriveId = '';
      fotoDownloadUrl = '';
    } else if (isBase64Image_(stuIn.foto)) {
      var up = saveBase64PhotoToDrive_(stuIn.foto, 'siswa_' + finalMemberNo + '_' + sNama, stuIn.fotoMeta);
      if (!up) {
        return { ok: false, error: 'Gagal mengunggah foto siswa ke Google Drive. Coba lagi.' };
      }
      fotoVal = up.viewUrl;
      fotoDriveId = up.fileId;
      fotoDownloadUrl = up.downloadUrl;
      photoUpdates.students[finalId] = { foto: fotoVal, fotoDriveId: fotoDriveId, fotoDownloadUrl: fotoDownloadUrl };
    } else if (isAllowedPhotoUrl_(stuIn.foto)) {
      fotoVal = stuIn.foto;
      if (stuIn.fotoDriveId) fotoDriveId = String(stuIn.fotoDriveId);
      if (stuIn.fotoDownloadUrl) fotoDownloadUrl = String(stuIn.fotoDownloadUrl);
    }

    var dobClean = String(stuIn.tglLahir || '').trim();
    var kuClean = dobClean ? (computeKuServer_(dobClean) || String(stuIn.ku || 'KU-12')) : String(stuIn.ku || 'KU-12');
    var startMonthClean = (existingSt && existingSt.sppStartMonth)
      ? String(existingSt.sppStartMonth)
      : (/^\d{4}-\d{2}$/.test(String(stuIn.sppStartMonth || '')) ? String(stuIn.sppStartMonth) : (existingSt ? '' : getWitaYmd_().slice(0, 7)));
    var merged = {
      id: finalId,
      memberNo: finalMemberNo,
      nama: sNama,
      tglLahir: dobClean,
      ku: kuClean,
      posisi: String(stuIn.posisi || 'Gelandang (Midfielder)').substring(0, 60),
      no: Math.max(0, Math.min(999, Number(stuIn.no) || 0)),
      ukuranBaju: sanitizeJerseySize_(stuIn.ukuranBaju !== undefined ? stuIn.ukuranBaju : (existingSt ? existingSt.ukuranBaju : '')),
      jerseyDone: stuIn.jerseyDone !== undefined ? Boolean(stuIn.jerseyDone) : Boolean(existingSt && existingSt.jerseyDone),
      alamat: String(stuIn.alamat || '').trim().substring(0, 200),
      hpOrtu: String(stuIn.hpOrtu || '').trim().substring(0, 25),
      hpSiswa: String(stuIn.hpSiswa || '').trim().substring(0, 25),
      sppCustom: stuIn.sppCustom === '' || stuIn.sppCustom === undefined ? '' : Math.max(0, Number(stuIn.sppCustom) || 0),
      sppStartMonth: startMonthClean || undefined,
      lulus: existingSt ? Boolean(existingSt.lulus) : false,
      tglLulus: existingSt && existingSt.tglLulus ? existingSt.tglLulus : undefined,
      foto: fotoVal,
      fotoDriveId: fotoDriveId,
      fotoDownloadUrl: fotoDownloadUrl
    };
    if (!merged.sppStartMonth) delete merged.sppStartMonth;
    if (!merged.tglLulus) delete merged.tglLulus;

    if (existingIdx >= 0) {
      st.students[existingIdx] = merged;
      prependActivityLog_(st, actor.nama, 'Edit data siswa: ' + sNama);
    } else {
      st.students.push(merged);
      prependActivityLog_(st, actor.nama, 'Tambah siswa baru: ' + sNama + ' (' + finalMemberNo + ')');
    }
    return { ok: true };
  }

  // 4b. Update Ukuran Baju / Status Jersey Cepat (Khusus Admin & Kepala Sekolah)
  if (t === 'update_student_jersey') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat mengubah data jersey.' };
    var jKind = String(p.targetKind || 'student');
    var jId = String(p.targetId || '');
    var cleanSize = sanitizeJerseySize_(p.ukuranBaju);
    if (jKind === 'reg') {
      var rTarget = null;
      for (var jr = 0; jr < st.pendingRegistrations.length; jr++) {
        if (st.pendingRegistrations[jr] && st.pendingRegistrations[jr].id === jId) { rTarget = st.pendingRegistrations[jr]; break; }
      }
      if (!rTarget) return { ok: false, error: 'Data pendaftar tidak ditemukan.' };
      rTarget.ukuranBaju = cleanSize;
      prependActivityLog_(st, actor.nama, 'Update ukuran baju pendaftar: ' + (rTarget.nama || jId) + ' -> ' + (cleanSize || 'Kosong'));
      return { ok: true };
    }
    var sTarget = findStudentById_(st, jId);
    if (!sTarget) return { ok: false, error: 'Data siswa tidak ditemukan.' };
    if (p.ukuranBaju !== undefined) sTarget.ukuranBaju = cleanSize;
    if (p.jerseyDone !== undefined) sTarget.jerseyDone = Boolean(p.jerseyDone);
    prependActivityLog_(st, actor.nama, 'Update jersey ' + (sTarget.nama || jId) + ': ' + (sTarget.ukuranBaju || 'Kosong') + (sTarget.jerseyDone ? ' (Sudah diterima)' : ''));
    return { ok: true };
  }

  // 5. Hapus Siswa (Admin + Password Rahasia — bersihkan semua data terkait!)
  if (t === 'delete_student') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat menghapus siswa.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var delId = String(p.studentId || '');
    var delSt = findStudentById_(st, delId);
    if (!delSt) return { ok: true }; // sudah terhapus

    st.students = st.students.filter(function(x) { return x && x.id !== delId; });
    // Bersihkan data yatim di absensi, performa, SPP, dan skuad turnamen
    Object.keys(st.attendance || {}).forEach(function(k) {
      if (st.attendance[k]) delete st.attendance[k][delId];
    });
    Object.keys(st.attendanceMeta || {}).forEach(function(k) {
      if (st.attendanceMeta[k]) delete st.attendanceMeta[k][delId];
    });
    if (st.performance) delete st.performance[delId];
    if (st.performanceMonthly) delete st.performanceMonthly[delId];
    Object.keys(st.sppPayments || {}).forEach(function(m) {
      if (st.sppPayments[m]) delete st.sppPayments[m][delId];
    });
    (st.tournaments || []).forEach(function(trn) {
      if (trn && Array.isArray(trn.squadIds)) {
        trn.squadIds = trn.squadIds.filter(function(id) { return id !== delId; });
      }
      if (trn && trn.squadRoles) {
        delete trn.squadRoles[delId];
      }
    });
    st.leaveRequests = (st.leaveRequests || []).filter(function(r) {
      return r && r.studentId !== delId;
    });
    prependActivityLog_(st, actor.nama, 'Hapus siswa: ' + delSt.nama + ' (' + (delSt.memberNo || '') + ')');
    return { ok: true };
  }

  // 6. Luluskan / Batalkan Lulus Siswa (Admin / Kepsek)
  if (t === 'graduate_student') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat mengubah status kelulusan.' };
    var gSt = findStudentById_(st, String(p.studentId || ''));
    if (!gSt) return { ok: false, error: 'Siswa tidak ditemukan.' };
    gSt.lulus = Boolean(p.lulus);
    if (gSt.lulus) {
      gSt.tglLulus = String(p.tglLulus || getWitaYmd_());
      prependActivityLog_(st, actor.nama, 'Luluskan siswa: ' + gSt.nama);
    } else {
      delete gSt.tglLulus;
      prependActivityLog_(st, actor.nama, 'Batalkan kelulusan: ' + gSt.nama);
    }
    return { ok: true };
  }

  // 7. ACC Pendaftar Baru -> Siswa Aktif (Kode Member Urut Unik dari Server!)
  if (t === 'approve_reg') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat meng-ACC pendaftar.' };
    var regId = String(p.regId || '');
    var regIdx = -1;
    for (var ri = 0; ri < st.pendingRegistrations.length; ri++) {
      if (st.pendingRegistrations[ri] && st.pendingRegistrations[ri].id === regId) { regIdx = ri; break; }
    }
    if (regIdx === -1) return { ok: true }; // sudah di-ACC sebelumnya
    var reg = st.pendingRegistrations[regIdx];
    var computedKu = reg.tglLahir ? (computeKuServer_(reg.tglLahir) || reg.ku || 'KU-12') : (reg.ku || 'KU-12');
    var newStuId = String(p.studentId || ('s_' + Date.now() + '_' + randomHex_(3)));
    var memberNo = nextUniqueMemberNo_(st);

    var rFoto = isAllowedPhotoUrl_(reg.foto) ? reg.foto : '';
    var rFotoDriveId = reg.fotoDriveId || '';
    var rFotoDl = reg.fotoDownloadUrl || '';
    if (isBase64Image_(reg.foto)) {
      var upReg = saveBase64PhotoToDrive_(reg.foto, 'siswa_' + memberNo + '_' + (reg.nama || ''), reg.fotoMeta);
      if (!upReg) {
        return { ok: false, error: 'Gagal mengunggah foto pendaftar ke Google Drive. Coba lagi.' };
      }
      rFoto = upReg.viewUrl;
      rFotoDriveId = upReg.fileId;
      rFotoDl = upReg.downloadUrl;
    }

    st.students.push({
      id: newStuId,
      memberNo: memberNo,
      nama: String(reg.nama || '').trim().substring(0, 100),
      tglLahir: String(reg.tglLahir || '').trim(),
      ku: computedKu,
      posisi: String(reg.posisi || 'Gelandang (Midfielder)').substring(0, 60),
      no: Math.max(1, Math.min(99, Number(p.jerseyNo) || 10)),
      ukuranBaju: sanitizeJerseySize_(p.ukuranBaju || reg.ukuranBaju || ''),
      jerseyDone: false,
      alamat: String(p.address || reg.alamat || '').trim().substring(0, 200),
      hpOrtu: String(reg.hpOrtu || '').trim().substring(0, 25),
      hpSiswa: String(reg.hpSiswa || '').trim().substring(0, 25),
      sppCustom: '',
      sppStartMonth: getWitaYmd_().slice(0, 7),
      foto: rFoto,
      fotoMeta: reg.fotoMeta || null,
      fotoDriveId: rFotoDriveId,
      fotoDownloadUrl: rFotoDl
    });
    st.pendingRegistrations.splice(regIdx, 1);
    st.handledRegistrationIds.unshift(reg.id);
    if (st.handledRegistrationIds.length > 200) st.handledRegistrationIds = st.handledRegistrationIds.slice(0, 200);
    prependActivityLog_(st, actor.nama, 'ACC pendaftar baru: ' + reg.nama + ' (' + computedKu + ' • ' + memberNo + ')');
    return { ok: true };
  }

  // 8. Tolak / Hapus Pendaftar (Admin/Kepsek + Password Rahasia)
  if (t === 'reject_reg') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat menolak pendaftar.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var rjId = String(p.regId || '');
    var rjIdx = -1;
    for (var j = 0; j < st.pendingRegistrations.length; j++) {
      if (st.pendingRegistrations[j] && st.pendingRegistrations[j].id === rjId) { rjIdx = j; break; }
    }
    if (rjIdx === -1) return { ok: true };
    var rjReg = st.pendingRegistrations[rjIdx];
    st.pendingRegistrations.splice(rjIdx, 1);
    st.handledRegistrationIds.unshift(rjReg.id);
    if (st.handledRegistrationIds.length > 200) st.handledRegistrationIds = st.handledRegistrationIds.slice(0, 200);
    prependActivityLog_(st, actor.nama, 'Tolak pendaftar online: ' + (rjReg.nama || rjId));
    return { ok: true };
  }

  // 9. ACC Pengajuan Izin -> Absensi (Semua Staff)
  if (t === 'approve_leave') {
    var lId = String(p.reqId || '');
    var lReq = null;
    for (var li = 0; li < st.leaveRequests.length; li++) {
      if (st.leaveRequests[li] && st.leaveRequests[li].id === lId) { lReq = st.leaveRequests[li]; break; }
    }
    if (!lReq) return { ok: true };
    var lStu = findStudentById_(st, lReq.studentId) || findStudentByCode_(st, lReq.memberNo);
    if (!lStu) return { ok: false, error: 'Data siswa untuk izin ini tidak ditemukan.' };
    var w = Math.max(1, Math.min(24, Number(p.weekNum) || 1));
    var s = Math.max(1, Math.min(3, Number(p.sessionNum) || 1));
    var aKey = 'W' + w + '-S' + s;
    var code = lReq.type === 'S' ? 'S' : 'I';
    if (!st.attendance[aKey]) st.attendance[aKey] = {};
    if (!st.attendanceMeta[aKey]) st.attendanceMeta[aKey] = {};
    st.attendance[aKey][lStu.id] = code;
    st.attendanceMeta[aKey][lStu.id] = { by: actor.nama, at: getWitaShortTimestamp_() };
    lReq.status = 'approved';
    lReq.approvedWeek = w;
    lReq.approvedSession = s;
    lReq.approvedBy = actor.nama;
    lReq.approvedAt = new Date().toISOString();
    prependActivityLog_(st, actor.nama, 'ACC ' + (code === 'S' ? 'Sakit' : 'Izin') + ': ' + lStu.nama + ' -> M' + w + '-S' + s);
    return { ok: true };
  }

  // 10. Hapus Pengajuan Izin (Staff + Password Rahasia)
  if (t === 'reject_leave') {
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var dlId = String(p.reqId || '');
    var dlIdx = -1;
    for (var dli = 0; dli < st.leaveRequests.length; dli++) {
      if (st.leaveRequests[dli] && st.leaveRequests[dli].id === dlId) { dlIdx = dli; break; }
    }
    if (dlIdx === -1) return { ok: true };
    var dlReq = st.leaveRequests[dlIdx];
    st.leaveRequests.splice(dlIdx, 1);
    st.handledLeaveIds.unshift(dlReq.id);
    if (st.handledLeaveIds.length > 200) st.handledLeaveIds = st.handledLeaveIds.slice(0, 200);
    prependActivityLog_(st, actor.nama, 'Hapus pengajuan izin: ' + (dlReq.nama || dlId));
    return { ok: true };
  }

  // 11. Tambah / Edit Turnamen & Sparing (Semua Staff)
  if (t === 'upsert_tournament') {
    var trnIn = p.tournament || {};
    var trnTitle = String(trnIn.title || '').trim().substring(0, 120);
    if (!trnTitle) return { ok: false, error: 'Judul turnamen/sparing wajib diisi.' };
    var trnId = String(trnIn.id || ('trn_' + Date.now() + '_' + randomHex_(3)));
    var squadIds = Array.isArray(trnIn.squadIds) ? trnIn.squadIds.map(String) : [];
    var squadRoles = {};
    if (trnIn.squadRoles && typeof trnIn.squadRoles === 'object') {
      squadIds.forEach(function(id) {
        squadRoles[id] = trnIn.squadRoles[id] === 'cadangan' ? 'cadangan' : 'inti';
      });
    }
    var rawKus = Array.isArray(trnIn.kus)
      ? trnIn.kus.map(function(k) { return String(k || '').trim().toUpperCase().substring(0, 10); }).filter(Boolean).slice(0, 16)
      : [];
    var cleanTrn = {
      id: trnId,
      type: trnIn.type === 'Sparing' ? 'Sparing' : 'Turnamen',
      title: trnTitle,
      ku: String(trnIn.ku || 'ALL').trim().substring(0, 80),
      kus: rawKus,
      date: String(trnIn.date || '').trim(),
      time: String(trnIn.time || '').trim().substring(0, 40),
      location: String(trnIn.location || '').trim().substring(0, 160),
      notes: String(trnIn.notes || '').trim().substring(0, 400),
      squadIds: squadIds,
      squadRoles: squadRoles,
      updatedAt: new Date().toISOString()
    };
    var trnIdx = -1;
    for (var ti = 0; ti < st.tournaments.length; ti++) {
      if (st.tournaments[ti] && st.tournaments[ti].id === trnId) { trnIdx = ti; break; }
    }
    if (trnIdx >= 0) {
      cleanTrn.createdAt = st.tournaments[trnIdx].createdAt || cleanTrn.updatedAt;
      st.tournaments[trnIdx] = cleanTrn;
      prependActivityLog_(st, actor.nama, 'Perbarui ' + cleanTrn.type + ': ' + cleanTrn.title);
    } else {
      cleanTrn.createdAt = cleanTrn.updatedAt;
      st.tournaments.unshift(cleanTrn);
      prependActivityLog_(st, actor.nama, 'Buat ' + cleanTrn.type + ': ' + cleanTrn.title + ' (' + cleanTrn.ku + ' • ' + squadIds.length + ' pemain)');
    }
    return { ok: true };
  }

  // 12. Hapus Turnamen (Staff + Password Rahasia)
  if (t === 'delete_tournament') {
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var dtId = String(p.trnId || '');
    var foundTrn = null;
    st.tournaments = st.tournaments.filter(function(x) {
      if (x && x.id === dtId) { foundTrn = x; return false; }
      return true;
    });
    if (foundTrn) prependActivityLog_(st, actor.nama, 'Hapus jadwal ' + (foundTrn.type || 'Turnamen') + ': ' + foundTrn.title);
    return { ok: true };
  }

  // 12b. Tambah / Edit Prestasi & Foto Bukti Juara (Khusus Admin & Kepala Sekolah)
  if (t === 'upsert_achievement') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat mengelola prestasi akademi.' };
    if (!Array.isArray(st.achievements)) st.achievements = [];
    var achIn = p.achievement || {};
    var achTitle = String(achIn.title || '').trim().substring(0, 120);
    if (!achTitle) return { ok: false, error: 'Nama turnamen / prestasi wajib diisi.' };
    var allowedRanks = { 'Juara 1': true, 'Juara 2': true, 'Juara 3': true, 'Penghargaan': true };
    var achRank = allowedRanks[String(achIn.rank || '').trim()] ? String(achIn.rank).trim() : 'Juara 1';
    var achId = String(achIn.id || ('ach_' + Date.now() + '_' + randomHex_(3)));

    var existingAchIdx = -1;
    for (var ai = 0; ai < st.achievements.length; ai++) {
      if (st.achievements[ai] && st.achievements[ai].id === achId) { existingAchIdx = ai; break; }
    }
    var existingAch = existingAchIdx >= 0 ? st.achievements[existingAchIdx] : null;

    var achPhoto = existingAch ? (existingAch.photo || '') : '';
    var achPhotoDriveId = existingAch ? (existingAch.photoDriveId || '') : '';
    var achPhotoDl = existingAch ? (existingAch.photoDownloadUrl || '') : '';

    if (achIn.photo === '') {
      achPhoto = '';
      achPhotoDriveId = '';
      achPhotoDl = '';
    } else if (isBase64Image_(achIn.photo)) {
      var upAch = saveBase64PhotoToDrive_(achIn.photo, 'prestasi_' + achTitle, achIn.photoMeta || null);
      if (!upAch) {
        return { ok: false, error: 'Gagal mengunggah foto bukti juara ke Google Drive. Coba lagi.' };
      }
      achPhoto = upAch.viewUrl;
      achPhotoDriveId = upAch.fileId;
      achPhotoDl = upAch.downloadUrl;
      if (photoUpdates && photoUpdates.achievements) {
        photoUpdates.achievements[achId] = { photo: achPhoto, photoDriveId: achPhotoDriveId, photoDownloadUrl: achPhotoDl };
      }
    } else if (isAllowedPhotoUrl_(achIn.photo)) {
      achPhoto = achIn.photo;
      if (achIn.photoDriveId) achPhotoDriveId = String(achIn.photoDriveId);
      if (achIn.photoDownloadUrl) achPhotoDl = String(achIn.photoDownloadUrl);
    }

    var cleanAch = {
      id: achId,
      rank: achRank,
      title: achTitle,
      ku: String(achIn.ku || 'Semua KU').trim().substring(0, 60),
      date: String(achIn.date || '').trim().substring(0, 20),
      caption: String(achIn.caption || '').trim().substring(0, 280),
      tournamentId: String(achIn.tournamentId || '').trim().substring(0, 60),
      photo: achPhoto,
      photoDriveId: achPhotoDriveId,
      photoDownloadUrl: achPhotoDl,
      updatedBy: actor.nama,
      updatedAt: new Date().toISOString()
    };

    if (existingAchIdx >= 0) {
      cleanAch.createdAt = existingAch.createdAt || cleanAch.updatedAt;
      st.achievements[existingAchIdx] = cleanAch;
      prependActivityLog_(st, actor.nama, 'Edit prestasi: ' + achRank + ' - ' + achTitle);
    } else {
      cleanAch.createdAt = cleanAch.updatedAt;
      st.achievements.unshift(cleanAch);
      if (st.achievements.length > 100) st.achievements = st.achievements.slice(0, 100);
      prependActivityLog_(st, actor.nama, 'Tambah prestasi: ' + achRank + ' - ' + achTitle + ' (' + cleanAch.ku + ')');
    }
    return { ok: true };
  }

  // 12c. Hapus Prestasi (Admin/Kepsek + Password Rahasia)
  if (t === 'delete_achievement') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat menghapus prestasi.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var daId = String(p.achId || '');
    var foundAch = null;
    st.achievements = (st.achievements || []).filter(function(x) {
      if (x && x.id === daId) { foundAch = x; return false; }
      return true;
    });
    if (foundAch) prependActivityLog_(st, actor.nama, 'Hapus prestasi: ' + foundAch.title);
    return { ok: true };
  }

  // 12d. Simpan Profil Singkat Akademi di Halaman Pendaftaran (Admin & Kepala Sekolah)
  if (t === 'save_academy_profile') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat mengubah profil akademi.' };
    if (!st.settings) st.settings = {};
    var pr = p.profile || {};
    if (pr.tagline !== undefined) st.settings.profileTagline = String(pr.tagline || '').trim().substring(0, 160);
    if (pr.founded !== undefined) st.settings.profileFounded = String(pr.founded || '').trim().substring(0, 80);
    if (pr.location !== undefined) st.settings.profileLocation = String(pr.location || '').trim().substring(0, 140);
    if (pr.description !== undefined) st.settings.profileDescription = String(pr.description || '').trim().substring(0, 600);
    prependActivityLog_(st, actor.nama, 'Perbarui profil singkat halaman pendaftaran');
    return { ok: true };
  }

  // 13. Ubah Status SPP (Admin/Kepsek + Password Rahasia + Sinkron Sheet SPP)
  if (t === 'spp_toggle') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat mengubah status SPP.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var ym = String(p.monthKey || '');
    var spSid = String(p.studentId || '');
    if (!ym || !spSid) return { ok: false, error: 'Data SPP tidak lengkap.' };
    if (!st.sppPayments[ym]) st.sppPayments[ym] = {};
    var spSt = findStudentById_(st, spSid);
    var paidNow = Boolean(p.paid);
    var nom = Math.max(0, Number(p.nominal) || 0);
    var tgl = String(p.tanggal || getWitaYmd_());
    var wkt = String(p.waktu || getWitaTime_());
    if (paidNow) {
      st.sppPayments[ym][spSid] = {
        paid: true,
        date: tgl,
        time: wkt,
        amount: nom,
        recordedBy: actor.nama
      };
    } else {
      delete st.sppPayments[ym][spSid];
    }
    var statusLabel = paidNow ? 'Lunas' : 'Batal Lunas';
    var sppSheetRow = {
      tanggal: tgl,
      waktu: wkt,
      bulan: ym,
      bulanLabel: p.bulanLabel || ym,
      namaSiswa: spSt ? spSt.nama : (p.namaSiswa || ''),
      ku: spSt ? (computeKuServer_(spSt.tglLahir) || spSt.ku || '') : (p.ku || ''),
      nominal: nom,
      status: statusLabel,
      dicatatOleh: actor.nama
    };
    sheetQueue.push(function() { handleSppPaidSheet_(sppSheetRow); });
    prependActivityLog_(st, actor.nama, 'SPP ' + (p.bulanLabel || ym) + ' ' + (spSt ? spSt.nama : spSid) + ': ' + statusLabel);
    return { ok: true };
  }

  // 14. Buku Kas (Tambah / Edit / Hapus)
  if (t === 'kas_add' || t === 'kas_edit') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat mencatat kas.' };
    var tx = p.tx || {};
    var kId = String(tx.id || ('kas_' + Date.now()));
    var cleanTx = {
      id: kId,
      type: tx.type === 'Pengeluaran' ? 'Pengeluaran' : 'Pemasukan',
      date: String(tx.date || getWitaYmd_()),
      time: String(tx.time || getWitaTime_()),
      category: String(tx.category || 'Lainnya').substring(0, 60),
      amount: Math.max(0, Number(tx.amount) || 0),
      note: String(tx.note || '').trim().substring(0, 200),
      recordedBy: actor.nama
    };
    if (!cleanTx.amount || !cleanTx.note) return { ok: false, error: 'Nominal dan keterangan kas wajib diisi.' };
    var kIdx = -1;
    for (var ki = 0; ki < st.kasTransactions.length; ki++) {
      if (st.kasTransactions[ki] && st.kasTransactions[ki].id === kId) { kIdx = ki; break; }
    }
    var kasSheetRow = {
      id: cleanTx.id, tanggal: cleanTx.date, waktu: cleanTx.time, jenis: cleanTx.type,
      kategori: cleanTx.category, keterangan: cleanTx.note, nominal: cleanTx.amount, dicatatOleh: actor.nama
    };
    if (kIdx >= 0) {
      st.kasTransactions[kIdx] = cleanTx;
      sheetQueue.push(function() { handleKasEditSheet_(kasSheetRow); });
      prependActivityLog_(st, actor.nama, 'Edit Kas (' + cleanTx.type + '): ' + cleanTx.note);
    } else {
      st.kasTransactions.push(cleanTx);
      sheetQueue.push(function() { handleKasAddSheet_(kasSheetRow); });
      prependActivityLog_(st, actor.nama, 'Kas ' + cleanTx.type + ': ' + cleanTx.note);
    }
    return { ok: true };
  }

  if (t === 'kas_delete') {
    if (!isFinanceRole) return { ok: false, error: 'Hanya Admin/Kepala Sekolah yang dapat menghapus kas.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var delKasId = String(p.id || '');
    var delTx = null;
    st.kasTransactions = st.kasTransactions.filter(function(x) {
      if (x && x.id === delKasId) { delTx = x; return false; }
      return true;
    });
    sheetQueue.push(function() { handleKasDeleteSheet_({ id: delKasId }); });
    if (delTx) prependActivityLog_(st, actor.nama, 'Hapus Kas: ' + delTx.note);
    return { ok: true };
  }

  // 15. Reset Keuangan (Admin + Password Rahasia)
  if (t === 'finance_reset') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat mereset keuangan.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    st.sppPayments = {};
    st.kasTransactions = [];
    sheetQueue.push(function() { handleFinanceResetSheet_(); });
    prependActivityLog_(st, actor.nama, 'Reset semua data keuangan (SPP & Kas) ke Rp 0');
    return { ok: true };
  }

  // 16. Pengaturan Umum (Admin)
  if (t === 'save_settings') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat mengubah pengaturan.' };
    var setIn = p.settings || {};
    var allowedKeys = ['academyName', 'semesterName', 'semesterStartDate', 'defaultCoach', 'sppAmount', 'adminWaPhone', 'bankName', 'bankAccount', 'bankOwner', 'syncUrl', 'sessionDays'];
    allowedKeys.forEach(function(k) {
      if (setIn[k] !== undefined) st.settings[k] = setIn[k];
    });
    if (setIn.customLogo !== undefined) {
      if (setIn.customLogo === '') {
        st.settings.customLogo = '';
        st.settings.customLogoDriveId = '';
      } else if (isBase64Image_(setIn.customLogo)) {
        if (String(setIn.customLogo).length > MAX_REG_PHOTO_B64_CHARS) {
          return { ok: false, error: 'Ukuran file logo terlalu besar (maksimal 15 MB).' };
        }
        var upLogo = saveBase64PhotoToDrive_(setIn.customLogo, 'logo_akademi_' + Date.now(), null);
        if (!upLogo) {
          return { ok: false, error: 'Gagal mengunggah logo ke Google Drive. Coba lagi.' };
        }
        st.settings.customLogo = upLogo.viewUrl;
        st.settings.customLogoDriveId = upLogo.fileId;
      } else if (isAllowedPhotoUrl_(setIn.customLogo)) {
        st.settings.customLogo = setIn.customLogo;
      }
    }
    prependActivityLog_(st, actor.nama, 'Perbarui pengaturan akademi');
    return { ok: true };
  }

  // 17. Manajemen User (Admin — PIN di-hash di server!)
  if (t === 'add_user') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat menambah akun.' };
    var uNama = String(p.nama || '').trim().substring(0, 80);
    var uName = String(p.username || '').trim().toLowerCase().replace(/\s+/g, '').substring(0, 40);
    var uPin = String(p.pin || '').trim();
    var uRole = (p.role === 'Admin' || p.role === 'Kepala Sekolah') ? p.role : 'Pelatih';
    if (!uNama || !uName || uPin.length < 4) return { ok: false, error: 'Nama, username, dan PIN (min. 4 karakter) wajib diisi.' };
    if (st.users.some(function(u) { return u && String(u.username || '').toLowerCase() === uName; })) {
      return { ok: false, error: 'Username sudah dipakai, pilih yang lain.' };
    }
    var salt = randomHex_(12);
    st.users.push({
      id: 'u_' + Date.now() + '_' + randomHex_(3),
      nama: uNama,
      username: uName,
      role: uRole,
      pinSalt: salt,
      pinHash: sha256Hex_(salt + ':' + uPin)
    });
    prependActivityLog_(st, actor.nama, 'Tambah user ' + uRole + ': ' + uNama + ' (' + uName + ')');
    return { ok: true };
  }

  if (t === 'reset_user_pin') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat mengganti PIN.' };
    var targetU = findUserById_(st, String(p.userId || ''));
    var nextPin = String(p.newPin || '').trim();
    if (!targetU) return { ok: false, error: 'Akun tidak ditemukan.' };
    if (nextPin.length < 4) return { ok: false, error: 'PIN baru minimal 4 karakter.' };
    var newSalt = randomHex_(12);
    targetU.pinSalt = newSalt;
    targetU.pinHash = sha256Hex_(newSalt + ':' + nextPin);
    delete targetU.pin;
    revokeSessionsForUser_(targetU.id, targetU.id === actor.id ? callerToken : null);
    prependActivityLog_(st, actor.nama, 'Ganti PIN user: ' + targetU.username);
    return { ok: true };
  }

  if (t === 'delete_user') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat menghapus akun.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var delUid = String(p.userId || '');
    if (delUid === actor.id) return { ok: false, error: 'Tidak bisa menghapus akun yang sedang dipakai.' };
    var delU = findUserById_(st, delUid);
    if (!delU) return { ok: true };
    var adminCnt = st.users.filter(function(u) { return u && u.role === 'Admin'; }).length;
    if (delU.role === 'Admin' && adminCnt <= 1) return { ok: false, error: 'Minimal harus ada 1 akun Admin.' };
    st.users = st.users.filter(function(u) { return u && u.id !== delUid; });
    revokeSessionsForUser_(delUid);
    prependActivityLog_(st, actor.nama, 'Hapus akun: ' + delU.nama + ' (' + delU.username + ')');
    return { ok: true };
  }

  // 18. Bersihkan Riwayat (Admin + Password Rahasia)
  if (t === 'clear_log') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat membersihkan riwayat.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    st.activityLog = [];
    prependActivityLog_(st, actor.nama, 'Riwayat perubahan dibersihkan oleh Admin');
    return { ok: true };
  }

  // 19. Impor Backup JSON (Admin + Password Rahasia + Backup Otomatis)
  if (t === 'import_state') {
    if (!isAdminRole) return { ok: false, error: 'Hanya Admin yang dapat mengimpor backup.' };
    if (!verifyActionGuardPassword_(actionPass)) return { ok: false, authActionError: true, error: 'Kata sandi otorisasi tidak sesuai.' };
    var imp = p.state;
    if (!imp || !Array.isArray(imp.students)) return { ok: false, error: 'File backup tidak valid.' };
    // Jaga akun aktif & hash PIN agar impor backup tidak pernah mengunci Admin keluar
    var preservedUsers = JSON.parse(JSON.stringify(Array.isArray(st.users) ? st.users : []));
    var preservedSyncUrl = (st.settings && st.settings.syncUrl) || '';
    Object.keys(st).forEach(function(k) { delete st[k]; });
    Object.keys(imp).forEach(function(k) { st[k] = imp[k]; });
    ensureStateShape_(st);
    if (!Array.isArray(st.users) || st.users.length === 0) {
      st.users = preservedUsers;
    } else {
      st.users = st.users.filter(function(u) { return u && typeof u === 'object'; });
      // Pastikan user tanpa pinHash maupun pin mendapat hash dari preservedUsers (cocokkan id ATAU username)
      st.users.forEach(function(u) {
        if (!u.pinHash && !u.pin) {
          var uLower = String(u.username || '').trim().toLowerCase();
          var prev = preservedUsers.filter(function(pu) {
            return pu && (pu.id === u.id || (uLower && String(pu.username || '').trim().toLowerCase() === uLower));
          })[0];
          if (prev && prev.pinHash) {
            u.pinSalt = prev.pinSalt;
            u.pinHash = prev.pinHash;
          }
        }
      });
      migratePlaintextPins_(st);
      // Hapus user dari backup yang sama sekali tidak punya hash PIN valid
      st.users = st.users.filter(function(u) { return u && u.pinHash && u.pinSalt; });
      // Pastikan akun Admin yang sedang melakukan impor tetap ada dan berstatus Admin dengan hash valid
      var actorPreserved = preservedUsers.filter(function(pu) { return pu && pu.id === actor.id; })[0];
      var actorInImported = st.users.filter(function(u) { return u && u.id === actor.id; })[0];
      if (!actorInImported && actorPreserved && actorPreserved.pinHash) {
        st.users.unshift(actorPreserved);
      } else if (actorInImported) {
        actorInImported.role = 'Admin';
      }
      if (!st.users.some(function(u) { return u && u.role === 'Admin' && u.pinHash; })) {
        st.users = preservedUsers;
      }
    }
    // Cabut sesi user yang tidak lagi ada setelah impor
    var activeUserIds = {};
    st.users.forEach(function(u) { if (u && u.id) activeUserIds[u.id] = true; });
    preservedUsers.forEach(function(pu) {
      if (pu && pu.id && !activeUserIds[pu.id]) {
        revokeSessionsForUser_(pu.id);
      }
    });
    if (preservedSyncUrl && (!st.settings.syncUrl || !String(st.settings.syncUrl).trim())) {
      st.settings.syncUrl = preservedSyncUrl;
    }
    offloadBase64PhotosToDrive_(st);
    ensureMemberSequence_(st);
    prependActivityLog_(st, actor.nama, 'Pulihkan data dari file backup JSON');
    return { ok: true };
  }

  return { ok: false, error: 'Operasi tidak dikenal: ' + t };
}

/* =========================== AUTHORIZED PHOTO ENDPOINT =========================== */
function handleAuthorizedPhotoFetch_(fileId, token) {
  if (!fileId || !/^[a-zA-Z0-9_-]{10,80}$/.test(fileId)) {
    return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'ID foto tidak valid.' });
  }
  if (!token) {
    return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, authRequired: true, error: 'Silakan masuk terlebih dahulu.' });
  }
  var staffSess = verifyStaffSession_(token);
  if (!staffSess) {
    var pSess = verifyPortalSession_(token);
    if (!pSess) {
      return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, authRequired: true, error: 'Sesi foto tidak valid.' });
    }
    // Portal siswa hanya boleh mengunduh foto miliknya sendiri
    var stCheck = loadStateObject_(false);
    var ownSt = stCheck ? findActiveStudentById_(stCheck, pSess.studentId) : null;
    if (!ownSt || ownSt.fotoDriveId !== fileId) {
      return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Akses foto tidak diizinkan.' });
    }
  }

  var file = DriveApp.getFileById(fileId);
  if (!isFileInPhotoFolder_(file)) {
    return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'File tidak berada di folder foto akademi.' });
  }
  var blob = file.getBlob();
  var mimeType = String(blob.getContentType() || '');
  if (mimeType.indexOf('image/') !== 0) {
    return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'File bukan gambar.' });
  }
  var b64 = Utilities.base64Encode(blob.getBytes());
  return jsonResponse_({
    ok: true,
    apiVersion: BUFA_API_VERSION,
    id: fileId,
    fileName: file.getName(),
    mimeType: mimeType,
    dataUrl: 'data:' + mimeType + ';base64,' + b64
  });
}

function isFileInPhotoFolder_(file) {
  try {
    var targetFolder = getOrCreatePhotoFolder_();
    var targetId = targetFolder.getId();
    var parents = file.getParents();
    while (parents.hasNext()) {
      if (parents.next().getId() === targetId) return true;
    }
  } catch (e) {}
  return false;
}

/* =========================== PORTAL RESPONSE BUILDER =========================== */
function buildPortalResponse_(stateObj, student, portalToken) {
  var allStudents = Array.isArray(stateObj.students) ? stateObj.students : [];
  var stuMap = {};
  allStudents.forEach(function(s) {
    if (s && s.id) {
      stuMap[s.id] = {
        id: s.id,
        nama: s.nama || '',
        no: s.no || '',
        ku: computeKuServer_(s.tglLahir) || s.ku || 'KU-12',
        posisi: s.posisi || ''
      };
    }
  });

  var safeTournaments = (Array.isArray(stateObj.tournaments) ? stateObj.tournaments : []).map(function(trn) {
    var sqIds = Array.isArray(trn.squadIds) ? trn.squadIds : [];
    var roles = (trn.squadRoles && typeof trn.squadRoles === 'object') ? trn.squadRoles : {};
    var squad = [];
    sqIds.forEach(function(id) {
      if (stuMap[id]) {
        squad.push({
          id: stuMap[id].id,
          nama: stuMap[id].nama,
          no: stuMap[id].no,
          ku: stuMap[id].ku,
          posisi: stuMap[id].posisi,
          role: roles[id] === 'cadangan' ? 'cadangan' : 'inti'
        });
      }
    });
    return {
      id: trn.id,
      type: trn.type || 'Turnamen',
      title: trn.title || '',
      ku: trn.ku || 'ALL',
      kus: Array.isArray(trn.kus) ? trn.kus : [],
      date: trn.date || '',
      time: trn.time || '',
      location: trn.location || '',
      notes: trn.notes || '',
      squad: squad
    };
  });

  var myLeaves = (Array.isArray(stateObj.leaveRequests) ? stateObj.leaveRequests : [])
    .filter(function(r) { return r && r.studentId === student.id; })
    .slice(0, 10)
    .map(function(r) {
      return {
        id: r.id,
        leaveCode: r.leaveCode || '',
        type: r.type || 'I',
        typeLabel: r.typeLabel || (r.type === 'S' ? 'Sakit' : 'Izin'),
        date: r.date || '',
        sessionIndex: r.sessionIndex || 1,
        sessionDay: r.sessionDay || '',
        reason: r.reason || '',
        status: r.status || 'pending',
        approvedWeek: r.approvedWeek || null,
        approvedSession: r.approvedSession || null,
        submittedAt: r.submittedAt || ''
      };
    });

  var stSet = stateObj.settings || {};
  return {
    ok: true,
    apiVersion: BUFA_API_VERSION,
    portalToken: portalToken,
    student: {
      id: student.id,
      nama: student.nama || '',
      no: student.no || '',
      memberNo: student.memberNo || '',
      ku: computeKuServer_(student.tglLahir) || student.ku || 'KU-12',
      posisi: student.posisi || '',
      ukuranBaju: sanitizeJerseySize_(student.ukuranBaju),
      jerseyDone: Boolean(student.jerseyDone),
      foto: isAllowedPhotoUrl_(student.foto) ? student.foto : '',
      fotoDriveId: student.fotoDriveId || ''
    },
    settings: {
      academyName: stSet.academyName || 'Badung United Football Academy',
      adminWaPhone: stSet.adminWaPhone || '62895386867457',
      customLogo: isAllowedPhotoUrl_(stSet.customLogo) ? stSet.customLogo : '',
      sessionDays: Array.isArray(stSet.sessionDays) && stSet.sessionDays.length === 3
        ? stSet.sessionDays
        : ['Selasa', 'Kamis', 'Sabtu']
    },
    tournaments: safeTournaments,
    myLeaves: myLeaves
  };
}

function sanitizeJerseySize_(raw) {
  var allowed = {
    'S Anak': true, 'M Anak': true, 'L Anak': true, 'XL Anak': true,
    'S': true, 'M': true, 'L': true, 'XL': true, 'XXL': true
  };
  var val = String(raw || '').trim();
  return allowed[val] ? val : '';
}

/* =========================== SECURITY, HASHING & SESSIONS =========================== */
function sha256Hex_(text) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text || ''), Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < raw.length; i++) {
    var b = (raw[i] + 256) % 256;
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

function randomHex_(byteLen) {
  var seed = Utilities.getUuid() + ':' + Date.now() + ':' + Math.random();
  return sha256Hex_(seed).substring(0, (byteLen || 16) * 2);
}

function verifyActionGuardPassword_(plainPassword) {
  var trimmed = String(plainPassword || '').trim();
  if (!trimmed) return false;
  var customHash = '';
  try {
    customHash = PropertiesService.getScriptProperties().getProperty('ADMIN_ACTION_HASH') || '';
  } catch (e) {}
  var expected = customHash || DEFAULT_ACTION_GUARD_HASH;
  return sha256Hex_(ACTION_GUARD_SALT + trimmed) === expected;
}

function migratePlaintextPins_(stateObj) {
  if (!stateObj || !Array.isArray(stateObj.users)) return 0;
  var count = 0;
  stateObj.users.forEach(function(u) {
    if (u && u.pin !== undefined && u.pin !== null && String(u.pin).trim() !== '') {
      if (!u.pinHash) {
        var salt = randomHex_(12);
        u.pinSalt = salt;
        u.pinHash = sha256Hex_(salt + ':' + String(u.pin).trim());
      }
      delete u.pin;
      count++;
    }
  });
  return count;
}

function verifyUserPin_(userObj, plainPin) {
  if (!userObj) return false;
  var p = String(plainPin || '').trim();
  if (userObj.pinHash && userObj.pinSalt) {
    return sha256Hex_(userObj.pinSalt + ':' + p) === userObj.pinHash;
  }
  if (userObj.pin !== undefined && userObj.pin !== null) {
    return String(userObj.pin).trim() === p;
  }
  return false;
}

function sanitizeUser_(u) {
  if (!u) return null;
  return {
    id: u.id,
    nama: u.nama || '',
    username: u.username || '',
    role: u.role || 'Pelatih'
  };
}

function sanitizeStateForRole_(stateObj, role) {
  var copy = JSON.parse(JSON.stringify(stateObj));
  copy.apiVersion = BUFA_API_VERSION;
  // JANGAN PERNAH kirim pin / pinHash / pinSalt ke browser!
  copy.users = (Array.isArray(copy.users) ? copy.users : []).map(sanitizeUser_);
  delete copy._appliedOpIds;
  // Minimisasi data keuangan untuk role Pelatih
  if (role !== 'Admin' && role !== 'Kepala Sekolah') {
    copy.sppPayments = {};
    copy.kasTransactions = [];
    if (copy.settings) {
      delete copy.settings.bankName;
      delete copy.settings.bankAccount;
      delete copy.settings.bankOwner;
    }
  }
  return copy;
}

function loadSessionMap_(propKey) {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(propKey);
    if (raw) {
      var map = JSON.parse(raw);
      if (map && typeof map === 'object') return map;
    }
  } catch (e) {}
  return {};
}

function saveSessionMap_(propKey, map, maxEntries) {
  var now = Date.now();
  var entries = [];
  Object.keys(map).forEach(function(tok) {
    var s = map[tok];
    if (s && s.exp > now) entries.push({ tok: tok, s: s });
  });
  entries.sort(function(a, b) { return (b.s.iat || 0) - (a.s.iat || 0); });
  if (entries.length > maxEntries) entries = entries.slice(0, maxEntries);
  var pruned = {};
  entries.forEach(function(e) { pruned[e.tok] = e.s; });
  try {
    if (entries.length === 0) {
      PropertiesService.getScriptProperties().deleteProperty(propKey);
    } else {
      PropertiesService.getScriptProperties().setProperty(propKey, JSON.stringify(pruned));
    }
  } catch (e) {}
}

function cleanupExpiredPerTokenSessions_(prefix, maxKeep) {
  try {
    var props = PropertiesService.getScriptProperties();
    var all = props.getProperties();
    var now = Date.now();
    var active = [];
    Object.keys(all).forEach(function(k) {
      if (k.indexOf(prefix) !== 0) return;
      try {
        var obj = JSON.parse(all[k]);
        if (!obj || !obj.exp || obj.exp <= now) {
          props.deleteProperty(k);
        } else {
          active.push({ key: k, iat: Number(obj.iat || 0) });
        }
      } catch (e) {
        props.deleteProperty(k);
      }
    });
    if (maxKeep && active.length > maxKeep) {
      active.sort(function(a, b) { return b.iat - a.iat; });
      for (var i = maxKeep; i < active.length; i++) {
        props.deleteProperty(active[i].key);
      }
    }
  } catch (e) {}
}

function createStaffSession_(user) {
  var token = 'st_' + randomHex_(24);
  var now = Date.now();
  var sess = { userId: user.id, username: user.username, nama: user.nama, role: user.role, iat: now, exp: now + SESSION_TTL_MS };
  var serialized = JSON.stringify(sess);
  try {
    PropertiesService.getScriptProperties().setProperty('ssess_' + token, serialized);
  } catch (e) {}
  try { CacheService.getScriptCache().put('sess_' + token, serialized, 21600); } catch (e) {}
  if (Math.random() < 0.12) cleanupExpiredPerTokenSessions_('ssess_', MAX_STAFF_SESSIONS);
  return token;
}

function verifyStaffSession_(token) {
  if (!token || token.indexOf('st_') !== 0) return null;
  var now = Date.now();
  try {
    var cached = CacheService.getScriptCache().get('sess_' + token);
    if (cached) {
      var parsed = JSON.parse(cached);
      if (parsed && parsed.exp > now) return parsed;
    }
  } catch (e) {}
  try {
    var perTokRaw = PropertiesService.getScriptProperties().getProperty('ssess_' + token);
    if (perTokRaw) {
      var sTok = JSON.parse(perTokRaw);
      if (sTok && sTok.exp > now) {
        try { CacheService.getScriptCache().put('sess_' + token, perTokRaw, 21600); } catch (e) {}
        return sTok;
      }
      PropertiesService.getScriptProperties().deleteProperty('ssess_' + token);
      return null;
    }
  } catch (e) {}
  // Fallback kompatibilitas sesi lama sebelum migrasi per-token
  var map = loadSessionMap_('BUFA_SESSIONS_V3');
  var s = map[token];
  if (s && s.exp > now) {
    try { CacheService.getScriptCache().put('sess_' + token, JSON.stringify(s), 21600); } catch (e) {}
    return s;
  }
  return null;
}

function revokeStaffSession_(token) {
  if (!token) return;
  try { CacheService.getScriptCache().remove('sess_' + token); } catch (e) {}
  try { PropertiesService.getScriptProperties().deleteProperty('ssess_' + token); } catch (e) {}
  var map = loadSessionMap_('BUFA_SESSIONS_V3');
  if (map[token]) {
    delete map[token];
    saveSessionMap_('BUFA_SESSIONS_V3', map, MAX_STAFF_SESSIONS);
  }
}

function revokeSessionsForUser_(userId, exceptToken) {
  try {
    var props = PropertiesService.getScriptProperties();
    var all = props.getProperties();
    Object.keys(all).forEach(function(k) {
      if (k.indexOf('ssess_') !== 0) return;
      var tok = k.substring(6);
      if (exceptToken && tok === exceptToken) return;
      try {
        var s = JSON.parse(all[k]);
        if (s && s.userId === userId) {
          try { CacheService.getScriptCache().remove('sess_' + tok); } catch (e) {}
          props.deleteProperty(k);
        }
      } catch (e) {}
    });
  } catch (e) {}
  var map = loadSessionMap_('BUFA_SESSIONS_V3');
  var changed = false;
  Object.keys(map).forEach(function(tok) {
    if (exceptToken && tok === exceptToken) return;
    if (map[tok] && map[tok].userId === userId) {
      try { CacheService.getScriptCache().remove('sess_' + tok); } catch (e) {}
      delete map[tok];
      changed = true;
    }
  });
  if (changed) saveSessionMap_('BUFA_SESSIONS_V3', map, MAX_STAFF_SESSIONS);
}

function createPortalSession_(studentId) {
  var token = 'pt_' + randomHex_(24);
  var now = Date.now();
  var sess = { studentId: studentId, iat: now, exp: now + PORTAL_SESSION_TTL_MS };
  var serialized = JSON.stringify(sess);
  try {
    PropertiesService.getScriptProperties().setProperty('psess_' + token, serialized);
  } catch (e) {}
  try { CacheService.getScriptCache().put('psess_' + token, serialized, 21600); } catch (e) {}
  if (Math.random() < 0.08) cleanupExpiredPerTokenSessions_('psess_', Math.max(MAX_PORTAL_SESSIONS, 400));
  return token;
}

function verifyPortalSession_(token) {
  if (!token || token.indexOf('pt_') !== 0) return null;
  var now = Date.now();
  try {
    var cached = CacheService.getScriptCache().get('psess_' + token);
    if (cached) {
      var parsed = JSON.parse(cached);
      if (parsed && parsed.exp > now) return parsed;
    }
  } catch (e) {}
  try {
    var perTokRaw = PropertiesService.getScriptProperties().getProperty('psess_' + token);
    if (perTokRaw) {
      var sTok = JSON.parse(perTokRaw);
      if (sTok && sTok.exp > now) {
        try { CacheService.getScriptCache().put('psess_' + token, perTokRaw, 21600); } catch (e) {}
        return sTok;
      }
      PropertiesService.getScriptProperties().deleteProperty('psess_' + token);
      return null;
    }
  } catch (e) {}
  // Fallback kompatibilitas sesi portal lama
  var map = loadSessionMap_('BUFA_PORTAL_V3');
  var s = map[token];
  if (s && s.exp > now) {
    try { CacheService.getScriptCache().put('psess_' + token, JSON.stringify(s), 21600); } catch (e) {}
    return s;
  }
  return null;
}

function revokePortalSession_(token) {
  if (!token) return;
  try { CacheService.getScriptCache().remove('psess_' + token); } catch (e) {}
  try { PropertiesService.getScriptProperties().deleteProperty('psess_' + token); } catch (e) {}
  var map = loadSessionMap_('BUFA_PORTAL_V3');
  if (map[token]) {
    delete map[token];
    saveSessionMap_('BUFA_PORTAL_V3', map, MAX_PORTAL_SESSIONS);
  }
}

/* =========================== RATE LIMITING =========================== */
function isRateLimited_(key, maxHits, ttlSec) {
  try {
    var v = Number(CacheService.getScriptCache().get('rl_' + key) || 0);
    return v >= maxHits;
  } catch (e) {
    return false;
  }
}

function recordRateLimitHit_(key, ttlSec) {
  try {
    var cache = CacheService.getScriptCache();
    var v = Number(cache.get('rl_' + key) || 0) + 1;
    cache.put('rl_' + key, String(v), ttlSec || 600);
  } catch (e) {}
}

function clearRateLimit_(key) {
  try { CacheService.getScriptCache().remove('rl_' + key); } catch (e) {}
}

/* =========================== GOOGLE DRIVE HD PHOTO ENGINE =========================== */
function isBase64Image_(str) {
  return typeof str === 'string' && /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(str);
}

function isAllowedPhotoUrl_(str) {
  return typeof str === 'string' && (
    str.indexOf('https://lh3.googleusercontent.com/') === 0 ||
    str.indexOf('https://drive.google.com/') === 0
  );
}

function sanitizeFotoMeta_(meta) {
  if (!meta || typeof meta !== 'object') return null;
  return {
    fileName: String(meta.fileName || '').substring(0, 120),
    fileType: String(meta.fileType || '').substring(0, 40),
    width: Number(meta.width) || 0,
    height: Number(meta.height) || 0,
    sizeBytes: Number(meta.sizeBytes) || 0
  };
}

function getOrCreatePhotoFolder_() {
  var iter = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  if (iter.hasNext()) return iter.next();
  return DriveApp.createFolder(DRIVE_FOLDER_NAME);
}

function saveBase64PhotoToDrive_(dataUrl, baseLabel, meta) {
  try {
    var commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    var header = dataUrl.substring(0, commaIdx);
    var b64 = dataUrl.substring(commaIdx + 1);
    var mimeMatch = header.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64$/i);
    if (!mimeMatch) return null;
    var mimeType = mimeMatch[1].toLowerCase();
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';

    var ext = 'jpg';
    if (mimeType.indexOf('png') !== -1) ext = 'png';
    else if (mimeType.indexOf('webp') !== -1) ext = 'webp';
    else if (mimeType.indexOf('gif') !== -1) ext = 'gif';

    var safeName = String(baseLabel || 'siswa').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    var fileName = safeName + '_' + Date.now() + '.' + ext;

    // Decode exact original bytes — ZERO compression, ZERO resize!
    var bytes = Utilities.base64Decode(b64);
    var blob = Utilities.newBlob(bytes, mimeType, fileName);
    var folder = getOrCreatePhotoFolder_();
    var file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    var fileId = file.getId();

    return {
      fileId: fileId,
      viewUrl: 'https://lh3.googleusercontent.com/d/' + fileId + '=s0',
      downloadUrl: 'https://drive.google.com/uc?export=download&id=' + fileId
    };
  } catch (err) {
    Logger.log('Gagal simpan foto ke Drive: ' + err);
    return null;
  }
}

function offloadBase64PhotosToDrive_(stateObj) {
  var migratedCount = 0;
  var photoUpdates = { students: {}, pendingRegistrations: {}, achievements: {} };

  if (Array.isArray(stateObj.students)) {
    stateObj.students.forEach(function(st) {
      if (st && isBase64Image_(st.foto)) {
        var uploaded = saveBase64PhotoToDrive_(st.foto, 'siswa_' + (st.memberNo || st.no || '') + '_' + (st.nama || ''), st.fotoMeta);
        if (uploaded) {
          st.foto = uploaded.viewUrl;
          st.fotoDriveId = uploaded.fileId;
          st.fotoDownloadUrl = uploaded.downloadUrl;
          migratedCount++;
          if (st.id) {
            photoUpdates.students[st.id] = { foto: st.foto, fotoDriveId: st.fotoDriveId, fotoDownloadUrl: st.fotoDownloadUrl };
          }
        }
      }
    });
  }

  if (Array.isArray(stateObj.pendingRegistrations)) {
    stateObj.pendingRegistrations.forEach(function(reg) {
      if (reg && isBase64Image_(reg.foto)) {
        var uploaded = saveBase64PhotoToDrive_(reg.foto, 'reg_' + (reg.regCode || '') + '_' + (reg.nama || ''), reg.fotoMeta);
        if (uploaded) {
          reg.foto = uploaded.viewUrl;
          reg.fotoDriveId = uploaded.fileId;
          reg.fotoDownloadUrl = uploaded.downloadUrl;
          migratedCount++;
          if (reg.id) {
            photoUpdates.pendingRegistrations[reg.id] = { foto: reg.foto, fotoDriveId: reg.fotoDriveId, fotoDownloadUrl: reg.fotoDownloadUrl };
          }
        }
      }
    });
  }

  if (Array.isArray(stateObj.achievements)) {
    stateObj.achievements.forEach(function(ach) {
      if (ach && isBase64Image_(ach.photo)) {
        var uploadedAch = saveBase64PhotoToDrive_(ach.photo, 'prestasi_' + (ach.title || 'juara'), ach.photoMeta || null);
        if (uploadedAch) {
          ach.photo = uploadedAch.viewUrl;
          ach.photoDriveId = uploadedAch.fileId;
          ach.photoDownloadUrl = uploadedAch.downloadUrl;
          migratedCount++;
          if (ach.id) {
            photoUpdates.achievements[ach.id] = { photo: ach.photo, photoDriveId: ach.photoDriveId, photoDownloadUrl: ach.photoDownloadUrl };
          }
        }
      }
    });
  }

  if (stateObj.settings && isBase64Image_(stateObj.settings.customLogo)) {
    var uploadedLogo = saveBase64PhotoToDrive_(stateObj.settings.customLogo, 'logo_akademi_' + Date.now(), null);
    if (uploadedLogo) {
      stateObj.settings.customLogo = uploadedLogo.viewUrl;
      stateObj.settings.customLogoDriveId = uploadedLogo.fileId;
      migratedCount++;
    }
  }

  return { migratedCount: migratedCount, photoUpdates: photoUpdates };
}

/* =========================== STORAGE, CACHE & ROLLING BACKUP =========================== */
function loadStateObject_(bypassCache) {
  var cache = CacheService.getScriptCache();
  if (!bypassCache) {
    try {
      var cached = cache.get(CACHE_KEY_STATE);
      if (cached) {
        var parsedCache = JSON.parse(cached);
        if (parsedCache && Array.isArray(parsedCache.students)) return parsedCache;
      }
    } catch (e) {}
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var v2Sheet = ss.getSheetByName(STATE_SHEET_V2);
  if (v2Sheet && v2Sheet.getLastRow() >= 1) {
    var objV2 = readJsonChunksFromSheet_(v2Sheet);
    if (objV2 && Array.isArray(objV2.students)) {
      cacheStateIfSmall_(cache, JSON.stringify(objV2));
      return objV2;
    }
  }

  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var sh = sheets[i];
    var name = sh.getName();
    if (name === STATE_SHEET_V2 || name === BACKUP_SHEET_V3 || name === 'SPP' || name === 'Kas') continue;
    var objOld = readJsonChunksFromSheet_(sh);
    if (objOld && Array.isArray(objOld.students)) return objOld;
  }

  try {
    var propStr = PropertiesService.getScriptProperties().getProperty('APP_STATE')
      || PropertiesService.getScriptProperties().getProperty('state');
    if (propStr) {
      var objProp = JSON.parse(propStr);
      if (objProp && Array.isArray(objProp.students)) return objProp;
    }
  } catch (e) {}

  return null;
}

function readJsonChunksFromSheet_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return null;

  var colA = sheet.getRange(1, 1, lastRow, 1).getValues();
  var joinedA = '';
  for (var r = 0; r < colA.length; r++) {
    var val = colA[r][0];
    if (val !== null && val !== undefined && val !== '') {
      var s = String(val);
      if (r === 0 && s.trim().charAt(0) !== '{' && colA.length > 1 && String(colA[1][0] || '').trim().charAt(0) === '{') {
        continue;
      }
      joinedA += s;
    }
  }
  var parsedA = tryParseStateJson_(joinedA);
  if (parsedA) return parsedA;

  if (lastCol > 1 && lastRow * lastCol <= 5000) {
    var allVals = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    var joinedAll = '';
    for (var rr = 0; rr < allVals.length; rr++) {
      for (var cc = 0; cc < allVals[rr].length; cc++) {
        var v = allVals[rr][cc];
        if (v !== null && v !== undefined && v !== '') {
          var sv = String(v);
          if (!joinedAll && sv.trim().charAt(0) !== '{') continue;
          joinedAll += sv;
        }
      }
    }
    var parsedAll = tryParseStateJson_(joinedAll);
    if (parsedAll) return parsedAll;
  }

  return null;
}

function tryParseStateJson_(raw) {
  if (!raw) return null;
  var trimmed = raw.trim();
  if (trimmed.charAt(0) !== '{') return null;
  try {
    var obj = JSON.parse(trimmed);
    if (obj && typeof obj === 'object' && Array.isArray(obj.students)) return obj;
  } catch (e) {}
  return null;
}

function saveStateObject_(stateObj) {
  var cache = CacheService.getScriptCache();
  // SELALU hapus cache lama dulu agar tidak pernah basi jika penulisan cache baru gagal
  try { cache.remove(CACHE_KEY_STATE); } catch (e) {}

  var jsonStr = JSON.stringify(stateObj);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(STATE_SHEET_V2);
  if (!sheet) sheet = ss.insertSheet(STATE_SHEET_V2);

  var chunks = [];
  for (var i = 0; i < jsonStr.length; i += CHUNK_SIZE) {
    chunks.push([jsonStr.substring(i, i + CHUNK_SIZE)]);
  }
  if (chunks.length === 0) chunks.push(['{}']);

  var prevRows = sheet.getLastRow();
  sheet.getRange(1, 1, chunks.length, 1).setNumberFormat('@').setValues(chunks);
  if (prevRows > chunks.length) {
    sheet.getRange(chunks.length + 1, 1, prevRows - chunks.length, 1).clearContent();
  }

  cacheStateIfSmall_(cache, jsonStr);
}

function saveBackupSnapshot_(stateObj, reason) {
  try {
    var jsonStr = JSON.stringify(stateObj);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName(BACKUP_SHEET_V3);
    var chunkParts = [];
    for (var ci = 0; ci < jsonStr.length; ci += CHUNK_SIZE) {
      chunkParts.push(jsonStr.substring(ci, ci + CHUNK_SIZE));
    }
    if (chunkParts.length === 0) chunkParts.push('{}');
    var minChunks = Math.max(3, chunkParts.length);
    if (!sh) {
      sh = ss.insertSheet(BACKUP_SHEET_V3);
      var initHeaders = ['Waktu', 'Keterangan', 'Jumlah Siswa'];
      for (var h = 1; h <= minChunks; h++) initHeaders.push('Chunk' + h);
      sh.appendRow(initHeaders);
    } else {
      var curCols = Math.max(sh.getLastColumn(), 3);
      var neededCols = 3 + minChunks;
      if (neededCols > curCols) {
        var extraHeaders = [];
        for (var eh = curCols - 2; eh <= minChunks; eh++) {
          extraHeaders.push('Chunk' + eh);
        }
        sh.getRange(1, curCols + 1, 1, extraHeaders.length).setValues([extraHeaders]);
      }
    }
    var rowData = [
      getWitaShortTimestamp_(),
      String(reason || 'Backup otomatis').substring(0, 100),
      Array.isArray(stateObj.students) ? stateObj.students.length : 0
    ];
    for (var k = 0; k < minChunks; k++) {
      rowData.push(chunkParts[k] || '');
    }
    sh.insertRowBefore(2);
    sh.getRange(2, 4, 1, minChunks).setNumberFormat('@');
    sh.getRange(2, 1, 1, rowData.length).setValues([rowData]);
    var totalRows = sh.getLastRow();
    if (totalRows > MAX_BACKUP_VERSIONS + 1) {
      sh.deleteRows(MAX_BACKUP_VERSIONS + 2, totalRows - (MAX_BACKUP_VERSIONS + 1));
    }
  } catch (e) {
    Logger.log('Backup warning: ' + e);
  }
}

function getUtf8ByteLength_(str) {
  try {
    return Utilities.newBlob(String(str || ''), 'text/plain').getBytes().length;
  } catch (e) {
    return String(str || '').length * 2;
  }
}

function cacheStateIfSmall_(cache, jsonStr) {
  try {
    if (jsonStr && getUtf8ByteLength_(jsonStr) < MAX_CACHE_BYTES) {
      cache.put(CACHE_KEY_STATE, jsonStr, CACHE_TTL_SEC);
    } else {
      cache.remove(CACHE_KEY_STATE);
    }
  } catch (e) {
    try { cache.remove(CACHE_KEY_STATE); } catch (e2) {}
  }
}

/* =========================== HELPERS & MEMBER SEQUENCE =========================== */
function ensureStateShape_(st) {
  if (!st.settings) st.settings = {};
  if (!st.attendance) st.attendance = {};
  if (!st.attendanceMeta) st.attendanceMeta = {};
  if (!st.sessionTopics) st.sessionTopics = {};
  if (!st.performance) st.performance = {};
  if (!st.performanceMonthly) st.performanceMonthly = {};
  if (!st.sppPayments) st.sppPayments = {};
  if (!Array.isArray(st.kasTransactions)) st.kasTransactions = [];
  if (!Array.isArray(st.pendingRegistrations)) st.pendingRegistrations = [];
  if (!Array.isArray(st.handledRegistrationIds)) st.handledRegistrationIds = [];
  if (!Array.isArray(st.leaveRequests)) st.leaveRequests = [];
  if (!Array.isArray(st.handledLeaveIds)) st.handledLeaveIds = [];
  if (!Array.isArray(st.tournaments)) st.tournaments = [];
  if (!Array.isArray(st.achievements)) st.achievements = [];
  if (!Array.isArray(st.users)) st.users = [];
  if (!Array.isArray(st.activityLog)) st.activityLog = [];
  if (!Array.isArray(st._appliedOpIds)) st._appliedOpIds = [];
  ensureMemberSequence_(st);
}

function ensureMemberSequence_(st) {
  var maxSeq = Number(st.nextMemberSeq) || 100000;
  var existingCodes = {};
  (st.students || []).forEach(function(s) {
    if (s && s.memberNo) {
      var m = String(s.memberNo).match(/(\d+)$/);
      if (m) {
        var n = Number(m[1]);
        if (n >= maxSeq && n < 9999999) maxSeq = n + 1;
      }
      existingCodes[String(s.memberNo).toUpperCase()] = true;
    }
  });
  st.nextMemberSeq = Math.max(100001, maxSeq);
  // Isi hanya siswa yang belum punya memberNo sama sekali (kode lama tetap utuh)
  (st.students || []).forEach(function(s) {
    if (s && !s.memberNo) {
      var candidate = 'BUFA-' + String(st.nextMemberSeq);
      while (existingCodes[candidate]) {
        st.nextMemberSeq++;
        candidate = 'BUFA-' + String(st.nextMemberSeq);
      }
      s.memberNo = candidate;
      existingCodes[candidate] = true;
      st.nextMemberSeq++;
    }
  });
}

function nextUniqueMemberNo_(st) {
  ensureMemberSequence_(st);
  var used = {};
  (st.students || []).forEach(function(s) {
    if (s && s.memberNo) used[String(s.memberNo).toUpperCase()] = true;
  });
  var seq = Number(st.nextMemberSeq) || 100001;
  var code = 'BUFA-' + String(seq);
  while (used[code]) {
    seq++;
    code = 'BUFA-' + String(seq);
  }
  st.nextMemberSeq = seq + 1;
  return code;
}

function normalizeMemberCode_(raw) {
  var clean = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!clean) return '';
  if (/^\d+$/.test(clean)) return 'BUFA-' + clean;
  if (clean.indexOf('BUFA') === 0 && clean.indexOf('BUFA-') !== 0) {
    return 'BUFA-' + clean.slice(4).replace(/^-+/, '');
  }
  return clean;
}

function matchStudentByCode_(students, normCode) {
  var active = (students || []).filter(function(s) { return s && !s.lulus; });
  for (var i = 0; i < active.length; i++) {
    if (normalizeMemberCode_(active[i].memberNo) === normCode) {
      return { ok: true, student: active[i] };
    }
  }
  var digits = normCode.replace(/\D/g, '');
  if (digits.length >= 4) {
    var suffixMatches = active.filter(function(s) {
      var sc = normalizeMemberCode_(s.memberNo);
      return sc.slice(-digits.length) === digits;
    });
    if (suffixMatches.length === 1) return { ok: true, student: suffixMatches[0] };
    if (suffixMatches.length > 1) {
      return { ok: false, error: 'Ada lebih dari satu siswa dengan angka belakang itu. Ketik lengkap kode BUFA-XXXXXX ya.' };
    }
  }
  return { ok: false, error: 'Kode Member "' + normCode + '" tidak ditemukan. Periksa Kartu Member atau hubungi Admin.' };
}

function findStudentById_(st, id) {
  if (!id || !Array.isArray(st.students)) return null;
  for (var i = 0; i < st.students.length; i++) {
    if (st.students[i] && st.students[i].id === id) return st.students[i];
  }
  return null;
}

function findActiveStudentById_(st, id) {
  var s = findStudentById_(st, id);
  return (s && !s.lulus) ? s : null;
}

function findStudentByCode_(st, code) {
  var norm = normalizeMemberCode_(code);
  if (!norm || !Array.isArray(st.students)) return null;
  for (var i = 0; i < st.students.length; i++) {
    if (st.students[i] && normalizeMemberCode_(st.students[i].memberNo) === norm) return st.students[i];
  }
  return null;
}

function findUserById_(st, uid) {
  if (!uid || !Array.isArray(st.users)) return null;
  for (var i = 0; i < st.users.length; i++) {
    if (st.users[i] && st.users[i].id === uid) return st.users[i];
  }
  return null;
}

function sanitizePerfObj_(obj) {
  var out = {};
  var numKeys = ['teknik', 'fisik', 'taktik', 'mental'];
  numKeys.forEach(function(k) {
    out[k] = Math.max(0, Math.min(100, Number(obj[k] !== undefined ? obj[k] : 75) || 0));
  });
  out.coach = String(obj.coach || '').substring(0, 80);
  out.updatedBy = String(obj.updatedBy || '').substring(0, 80);
  out.updatedAt = String(obj.updatedAt || getWitaShortTimestamp_()).substring(0, 40);
  out.strength = String(obj.strength || '').substring(0, 600);
  out.improve = String(obj.improve || '').substring(0, 600);
  out.note = String(obj.note || '').substring(0, 800);
  return out;
}

function getWitaYear_() {
  return Number(Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyy'));
}

function getWitaYmd_() {
  return Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyy-MM-dd');
}

function getWitaTime_() {
  return Utilities.formatDate(new Date(), 'Asia/Makassar', 'HH:mm');
}

function getWitaShortTimestamp_() {
  return Utilities.formatDate(new Date(), 'Asia/Makassar', 'dd/MM HH:mm');
}

function computeKuServer_(dobStr) {
  if (!dobStr) return null;
  var birthYear = Number(String(dobStr).split('-')[0]);
  var refYear = getWitaYear_();
  if (!birthYear || isNaN(birthYear) || birthYear < 1990 || birthYear > refYear) return null;
  var age = refYear - birthYear;
  if (age < 4 || age > 25) return null;
  if (age < 6) return 'KU-6';
  if (age > 20) return 'KU-20';
  return 'KU-' + age;
}

/* =========================== FINANCE SHEETS (SPP & KAS) =========================== */
function getOrCreateSheetWithHeader_(name, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
  } else if (sh.getLastRow() === 0) {
    sh.appendRow(headers);
  }
  return sh;
}

function handleSppPaidSheet_(p) {
  var sh = getOrCreateSheetWithHeader_('SPP', ['Tanggal', 'Waktu', 'Bulan', 'Nama Siswa', 'KU', 'Nominal', 'Status', 'Dicatat Oleh']);
  sh.appendRow([
    p.tanggal || '', p.waktu || '', p.bulanLabel || p.bulan || '',
    p.namaSiswa || '', p.ku || '', Number(p.nominal || 0), p.status || '', p.dicatatOleh || ''
  ]);
}

function handleKasAddSheet_(p) {
  var sh = getOrCreateSheetWithHeader_('Kas', ['ID', 'Tanggal', 'Waktu', 'Jenis', 'Kategori', 'Keterangan', 'Nominal', 'Dicatat Oleh']);
  sh.appendRow([
    p.id || '', p.tanggal || '', p.waktu || '', p.jenis || '',
    p.kategori || '', p.keterangan || '', Number(p.nominal || 0), p.dicatatOleh || ''
  ]);
}

function handleKasEditSheet_(p) {
  if (!p || !p.id) return;
  var sh = getOrCreateSheetWithHeader_('Kas', ['ID', 'Tanggal', 'Waktu', 'Jenis', 'Kategori', 'Keterangan', 'Nominal', 'Dicatat Oleh']);
  var lastRow = sh.getLastRow();
  if (lastRow >= 2) {
    var ids = sh.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === String(p.id)) {
        sh.getRange(i + 2, 1, 1, 8).setValues([[
          p.id, p.tanggal || '', p.waktu || '', p.jenis || '',
          p.kategori || '', p.keterangan || '', Number(p.nominal || 0), p.dicatatOleh || ''
        ]]);
        return;
      }
    }
  }
  handleKasAddSheet_(p);
}

function handleKasDeleteSheet_(p) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Kas');
  if (!sh || sh.getLastRow() < 2 || !p.id) return;
  var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) === String(p.id)) {
      sh.deleteRow(i + 2);
      return;
    }
  }
}

function handleFinanceResetSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ['SPP', 'Kas'].forEach(function(name) {
    var sh = ss.getSheetByName(name);
    if (sh && sh.getLastRow() > 1) {
      sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
    }
  });
}

/* =========================== UTILS =========================== */
function prependActivityLog_(stateObj, user, actionText) {
  if (!Array.isArray(stateObj.activityLog)) stateObj.activityLog = [];
  stateObj.activityLog.unshift({ time: getWitaShortTimestamp_(), user: user, action: actionText });
  if (stateObj.activityLog.length > 80) {
    stateObj.activityLog = stateObj.activityLog.slice(0, 80);
  }
}

function formatBytes_(bytes) {
  if (!bytes || bytes < 1024) return (bytes || 0) + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
