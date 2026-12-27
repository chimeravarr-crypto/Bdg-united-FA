/**
 * ============================================================================
 * BADUNG UNITED FOOTBALL ACADEMY — GOOGLE APPS SCRIPT v2 (TURBO + DRIVE HD)
 * ============================================================================
 * FITUR UTAMA v2:
 * 1. Memindahkan semua foto siswa & pendaftar (100% ASLI TANPA KOMPRESI) ke
 *    folder Google Drive: "Badung United FA - Foto Siswa HD".
 *    -> Ukuran data di Google Sheets turun dari ~29 MB menjadi ~20 KB!
 *    -> Waktu buka aplikasi & ajukan izin turun dari 60 detik menjadi ~1 detik!
 * 2. Jalur ringan khusus Portal Siswa (?mode=portal) & Submit Izin instan
 *    (action: "submit_leave" — kirim 0.3 KB saja, tidak kirim ulang seluruh DB).
 * 3. Jalur Submit Pendaftaran instan (action: "submit_registration") yang
 *    langsung simpan foto asli HD pendaftar ke Google Drive.
 * 4. Jalur ?mode=photo&id=... agar "Unduh Foto Asli" & "Kartu Member HD PNG"
 *    tetap 100% tajam tanpa kompresi & bebas error CORS.
 * 5. Cache RAM (CacheService) + Kunci antrean (LockService) agar aman dipakai
 *    banyak siswa/pelatih bersamaan tanpa saling timpa.
 * 6. Tetap mendukung penuh sheet SPP & Kas (spp_paid, kas_add, kas_edit,
 *    kas_delete, finance_reset).
 *
 * CARA PASANG (URL /exec TETAP SAMA, TIDAK PERLU UBAH LINK WEBSITE):
 * 1. Buka Google Sheets akademi -> Ekstensi -> Apps Script.
 * 2. Hapus kode lama, tempel SELURUH kode ini, lalu klik Simpan (Ctrl+S).
 * 3. Pilih fungsi "AKTIFKAN_DAN_PERCEPAT_SEKARANG" di dropdown atas, klik Jalankan (Run).
 *    - Saat diminta izin akses Google Drive & Sheets, klik Tinjau Izin -> Izinkan.
 *    - Tunggu ~10-20 detik hingga log menampilkan "SELESAI! Migrasi sukses".
 * 4. Klik Terapkan (Deploy) -> Kelola deployment -> klik ikon pensil (Edit) ->
 *    Versi: pilih "Versi baru" -> klik Terapkan (Deploy).
 *    Selesai! URL /exec tetap sama dan website langsung ngebut!
 * ============================================================================
 */

var BUFA_API_VERSION = 2;
var STATE_SHEET_V2 = '_BUFA_STATE_V2';
var DRIVE_FOLDER_NAME = 'Badung United FA - Foto Siswa HD';
var CACHE_KEY_STATE = 'BUFA_STATE_V2_JSON';
var CACHE_TTL_SEC = 300; // 5 menit di RAM Google
var CHUNK_SIZE = 45000;  // Aman di bawah batas 50.000 karakter/sel Google Sheets

/**
 * JALANKAN FUNGSI INI 1 KALI SAJA SETELAH TEMPEL KODE!
 * Fungsi ini akan:
 * - Meminta izin Google Drive secara otomatis
 * - Membaca seluruh data lama dari Google Sheets (tanpa menghapus sheet lama!)
 * - Memindahkan semua foto HD asli (0% kompresi) ke Google Drive
 * - Menyimpan database ringan (~20 KB) ke sheet _BUFA_STATE_V2
 */
function AKTIFKAN_DAN_PERCEPAT_SEKARANG() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var state = loadStateObject_(true);
    if (!state || !Array.isArray(state.students)) {
      Logger.log('PERHATIAN: Belum ditemukan data siswa di Sheets. Jika ini sheet baru, buka aplikasi Admin lalu klik "Kirim ke Cloud" sekali.');
      return 'NO_EXISTING_DATA';
    }

    var beforeBytes = JSON.stringify(state).length;
    var migration = offloadBase64PhotosToDrive_(state);
    saveStateObject_(state);
    var afterBytes = JSON.stringify(state).length;

    var msg = 'SELESAI! Migrasi sukses.\n'
      + '• Jumlah siswa: ' + (state.students || []).length + '\n'
      + '• Foto HD dipindahkan ke Google Drive ("' + DRIVE_FOLDER_NAME + '"): ' + migration.migratedCount + ' foto\n'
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

    // 1. Ping super cepat untuk deteksi API v2 (~35 byte)
    if (mode === 'ping') {
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION, status: 'turbo_ready' });
    }

    // 2. Ambil 1 file foto asli HD dari Google Drive (untuk Kartu Member PNG & Unduh Foto Asli)
    if (mode === 'photo') {
      var fileId = String(params.id || '').trim();
      if (!fileId) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Missing photo id' });
      }
      var file = DriveApp.getFileById(fileId);
      var blob = file.getBlob();
      var mimeType = blob.getContentType() || 'image/jpeg';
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

    // Ambil state (otomatis dari RAM cache bila tersedia -> ~0.3 detik!)
    var state = loadStateObject_(false);
    if (!state || typeof state !== 'object') {
      return jsonResponse_({ apiVersion: BUFA_API_VERSION });
    }

    // 3. Jalur ringan khusus cek login (?mode=auth)
    if (mode === 'auth') {
      return jsonResponse_({
        apiVersion: BUFA_API_VERSION,
        mode: 'auth',
        users: Array.isArray(state.users) ? state.users : [],
        settings: state.settings || {}
      });
    }

    // 4. Jalur super ringan khusus Portal Siswa (?mode=portal) — TANPA base64 foto berat!
    if (mode === 'portal') {
      var lightStudents = (Array.isArray(state.students) ? state.students : []).map(function(s) {
        var safeFoto = (s && typeof s.foto === 'string' && s.foto.indexOf('https://') === 0) ? s.foto : '';
        return {
          id: s.id,
          nama: s.nama,
          no: s.no,
          memberNo: s.memberNo,
          tglLahir: s.tglLahir || '',
          ku: s.ku || '',
          posisi: s.posisi || '',
          lulus: Boolean(s.lulus),
          foto: safeFoto
        };
      });
      var stSettings = state.settings || {};
      return jsonResponse_({
        apiVersion: BUFA_API_VERSION,
        mode: 'portal',
        settings: {
          academyName: stSettings.academyName || 'Badung United Football Academy',
          adminWaPhone: stSettings.adminWaPhone || '62895386867457',
          sessionDays: Array.isArray(stSettings.sessionDays) ? stSettings.sessionDays : ['Selasa', 'Kamis', 'Sabtu']
        },
        students: lightStudents,
        tournaments: Array.isArray(state.tournaments) ? state.tournaments : []
      });
    }

    // 5. Default: Full state (sudah ~20 KB setelah foto dipindahkan ke Drive!)
    state.apiVersion = BUFA_API_VERSION;
    return jsonResponse_(state);
  } catch (err) {
    return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: String(err && err.message ? err.message : err) });
  }
}

/* =========================== HTTP POST HANDLER =========================== */
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var payload = JSON.parse(rawBody || '{}');
    var action = payload && payload.action ? String(payload.action) : '';

    // 1. ATOMIC SUBMIT IZIN SISWA (kirim 0.3 KB saja -> < 1 detik!)
    if (action === 'submit_leave' && payload.leave) {
      var stateLeave = loadStateObject_(false);
      if (!stateLeave || !Array.isArray(stateLeave.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum siap.' });
      }
      if (!Array.isArray(stateLeave.leaveRequests)) stateLeave.leaveRequests = [];
      if (!Array.isArray(stateLeave.activityLog)) stateLeave.activityLog = [];

      var rec = payload.leave;
      var dupLeave = stateLeave.leaveRequests.some(function(item) {
        return item && item.status === 'pending'
          && item.studentId === rec.studentId
          && item.date === rec.date
          && item.type === rec.type;
      });
      if (!dupLeave) {
        stateLeave.leaveRequests.unshift(rec);
        prependActivityLog_(stateLeave, 'Pengajuan Izin Siswa',
          (rec.typeLabel || 'Izin') + ': ' + (rec.nama || '-') + ' (' + (rec.ku || '-') + ' • ' + (rec.memberNo || '-') + ') tgl ' + (rec.date || '-'));
      }
      saveStateObject_(stateLeave);
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION, action: 'submit_leave', duplicate: dupLeave });
    }

    // 2. ATOMIC SUBMIT PENDAFTARAN SISWA BARU (upload 1 foto saja langsung ke Drive HD!)
    if (action === 'submit_registration' && payload.registration) {
      var stateReg = loadStateObject_(false);
      if (!stateReg || !Array.isArray(stateReg.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum siap.' });
      }
      if (!Array.isArray(stateReg.pendingRegistrations)) stateReg.pendingRegistrations = [];
      if (!Array.isArray(stateReg.activityLog)) stateReg.activityLog = [];

      var reg = payload.registration;
      // Simpan foto asli pendaftar (0% kompresi) langsung ke Google Drive!
      if (reg.foto && isBase64Image_(reg.foto)) {
        var uploaded = saveBase64PhotoToDrive_(reg.foto, 'reg_' + (reg.nama || 'pendaftar'), reg.fotoMeta);
        if (uploaded) {
          reg.foto = uploaded.viewUrl;
          reg.fotoDriveId = uploaded.fileId;
          reg.fotoDownloadUrl = uploaded.downloadUrl;
        }
      }

      var dupReg = stateReg.pendingRegistrations.some(function(item) {
        return item
          && String(item.nama || '').trim().toLowerCase() === String(reg.nama || '').trim().toLowerCase()
          && item.tglLahir === reg.tglLahir
          && item.hpOrtu === reg.hpOrtu;
      });
      if (!dupReg) {
        stateReg.pendingRegistrations.unshift(reg);
        prependActivityLog_(stateReg, 'Pendaftaran Online',
          'Pendaftar baru: ' + (reg.nama || '-') + ' (' + (reg.ku || '-') + ' • ' + (reg.posisiSingkat || reg.posisi || '-') + ') — Menunggu ACC');
      }
      saveStateObject_(stateReg);
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        action: 'submit_registration',
        duplicate: dupReg,
        fotoDriveId: reg.fotoDriveId || ''
      });
    }

    // 3. MIGRASI FOTO KE DRIVE (bisa dipanggil 1-klik dari tombol Admin di Pengaturan)
    if (action === 'migrate_photos') {
      var stateMig = loadStateObject_(false);
      if (!stateMig || !Array.isArray(stateMig.students)) {
        return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Database belum tersedia.' });
      }
      var resMig = offloadBase64PhotosToDrive_(stateMig);
      saveStateObject_(stateMig);
      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        action: 'migrate_photos',
        migratedCount: resMig.migratedCount,
        totalBytesAfter: JSON.stringify(stateMig).length
      });
    }

    // 4. AKSI KEUANGAN GOOGLE SHEETS (SPP & KAS — tetap 100% kompatibel!)
    if (action === 'spp_paid') {
      handleSppPaidSheet_(payload);
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION, action: 'spp_paid' });
    }
    if (action === 'kas_add') {
      handleKasAddSheet_(payload);
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION, action: 'kas_add' });
    }
    if (action === 'kas_edit') {
      handleKasEditSheet_(payload);
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION, action: 'kas_edit' });
    }
    if (action === 'kas_delete') {
      handleKasDeleteSheet_(payload);
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION, action: 'kas_delete' });
    }
    if (action === 'finance_reset') {
      handleFinanceResetSheet_();
      return jsonResponse_({ ok: true, apiVersion: BUFA_API_VERSION, action: 'finance_reset' });
    }

    // 5. SIMPAN FULL STATE DARI APLIKASI ADMIN/PELATIH
    if (payload && Array.isArray(payload.students)) {
      // Gabungkan pendaftar/izin baru yang mungkin masuk detik sebelumnya agar tidak tertimpa
      var existing = loadStateObject_(false);
      if (existing && typeof existing === 'object') {
        mergePendingItems_(payload, existing);
      }

      // Otomatis pindahkan foto base64 baru ke Google Drive HD (0% kompresi!)
      var offload = offloadBase64PhotosToDrive_(payload);
      payload.apiVersion = BUFA_API_VERSION;
      saveStateObject_(payload);

      return jsonResponse_({
        ok: true,
        apiVersion: BUFA_API_VERSION,
        migratedPhotos: offload.migratedCount,
        photoUpdates: offload.photoUpdates,
        savedBytes: JSON.stringify(payload).length
      });
    }

    return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: 'Payload tidak dikenali.' });
  } catch (err) {
    return jsonResponse_({ ok: false, apiVersion: BUFA_API_VERSION, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/* =========================== GOOGLE DRIVE HD PHOTO ENGINE =========================== */
function isBase64Image_(str) {
  return typeof str === 'string' && str.indexOf('data:image/') === 0 && str.indexOf(';base64,') > 10;
}

function getOrCreatePhotoFolder_() {
  var iter = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  if (iter.hasNext()) {
    return iter.next();
  }
  var folder = DriveApp.createFolder(DRIVE_FOLDER_NAME);
  return folder;
}

function saveBase64PhotoToDrive_(dataUrl, baseLabel, meta) {
  try {
    var commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    var header = dataUrl.substring(0, commaIdx);
    var b64 = dataUrl.substring(commaIdx + 1);
    var mimeMatch = header.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64$/);
    var mimeType = (meta && meta.fileType) || (mimeMatch ? mimeMatch[1] : 'image/jpeg');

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

    // Set akses lihat-lewat-link agar langsung tampil cepat di Kartu Member & HP Pelatih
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
  var photoUpdates = { students: {}, pendingRegistrations: {} };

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
            photoUpdates.students[st.id] = {
              foto: st.foto,
              fotoDriveId: st.fotoDriveId,
              fotoDownloadUrl: st.fotoDownloadUrl
            };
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
            photoUpdates.pendingRegistrations[reg.id] = {
              foto: reg.foto,
              fotoDriveId: reg.fotoDriveId,
              fotoDownloadUrl: reg.fotoDownloadUrl
            };
          }
        }
      }
    });
  }

  return { migratedCount: migratedCount, photoUpdates: photoUpdates };
}

/* =========================== FAST STATE STORAGE & V1 AUTO-MIGRATION =========================== */
function loadStateObject_(bypassCache) {
  var cache = CacheService.getScriptCache();
  if (!bypassCache) {
    try {
      var cached = cache.get(CACHE_KEY_STATE);
      if (cached) {
        var parsedCache = JSON.parse(cached);
        if (parsedCache && Array.isArray(parsedCache.students)) {
          return parsedCache;
        }
      }
    } catch (e) {}
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1. Cek sheet v2 terlebih dahulu (cepat, biasanya hanya 1 sel ~20 KB!)
  var v2Sheet = ss.getSheetByName(STATE_SHEET_V2);
  if (v2Sheet && v2Sheet.getLastRow() >= 1) {
    var objV2 = readJsonChunksFromSheet_(v2Sheet);
    if (objV2 && Array.isArray(objV2.students)) {
      cacheStateIfSmall_(cache, JSON.stringify(objV2));
      return objV2;
    }
  }

  // 2. Fallback otomatis: pindai sheet lama (v1) agar data & akun lama langsung terbaca utuh
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var sh = sheets[i];
    var name = sh.getName();
    if (name === STATE_SHEET_V2 || name === 'SPP' || name === 'Kas') continue;
    var objOld = readJsonChunksFromSheet_(sh);
    if (objOld && Array.isArray(objOld.students)) {
      return objOld;
    }
  }

  // 3. Fallback tambahan: cek PropertiesService jika v1 pernah menyimpan di sana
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

  // Cek kolom A (format standar chunking baris)
  var colA = sheet.getRange(1, 1, lastRow, 1).getValues();
  var joinedA = '';
  for (var r = 0; r < colA.length; r++) {
    var val = colA[r][0];
    if (val !== null && val !== undefined && val !== '') {
      var s = String(val);
      // Lewati header teks seperti "chunk" / "data" di baris 1 jika baris 2 dimulai dengan '{'
      if (r === 0 && s.trim().charAt(0) !== '{' && colA.length > 1 && String(colA[1][0] || '').trim().charAt(0) === '{') {
        continue;
      }
      joinedA += s;
    }
  }
  var parsedA = tryParseStateJson_(joinedA);
  if (parsedA) return parsedA;

  // Jika bukan di kolom A, cek semua sel secara berurutan (format multi-kolom)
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
    if (obj && typeof obj === 'object' && Array.isArray(obj.students)) {
      return obj;
    }
  } catch (e) {}
  return null;
}

function saveStateObject_(stateObj) {
  var jsonStr = JSON.stringify(stateObj);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(STATE_SHEET_V2);
  if (!sheet) {
    sheet = ss.insertSheet(STATE_SHEET_V2);
  }

  var chunks = [];
  for (var i = 0; i < jsonStr.length; i += CHUNK_SIZE) {
    chunks.push([jsonStr.substring(i, i + CHUNK_SIZE)]);
  }
  if (chunks.length === 0) chunks.push(['{}']);

  var prevRows = sheet.getLastRow();
  sheet.getRange(1, 1, chunks.length, 1).setValues(chunks);
  if (prevRows > chunks.length) {
    sheet.getRange(chunks.length + 1, 1, prevRows - chunks.length, 1).clearContent();
  }

  // Simpan ke RAM cache (jika < 95 KB) agar GET berikutnya hanya ~0.3 detik!
  cacheStateIfSmall_(CacheService.getScriptCache(), jsonStr);
}

function cacheStateIfSmall_(cache, jsonStr) {
  try {
    if (jsonStr && jsonStr.length < 95000) {
      cache.put(CACHE_KEY_STATE, jsonStr, CACHE_TTL_SEC);
    } else {
      cache.remove(CACHE_KEY_STATE);
    }
  } catch (e) {}
}

function mergePendingItems_(incoming, existing) {
  // 1. Gabungkan pendaftar baru online yang belum diproses
  if (Array.isArray(existing.pendingRegistrations)) {
    if (!Array.isArray(incoming.pendingRegistrations)) incoming.pendingRegistrations = [];
    var handledReg = {};
    (incoming.handledRegistrationIds || []).forEach(function(id) { handledReg[id] = true; });
    var presentReg = {};
    incoming.pendingRegistrations.forEach(function(r) { if (r && r.id) presentReg[r.id] = true; });
    existing.pendingRegistrations.forEach(function(r) {
      if (r && r.id && !presentReg[r.id] && !handledReg[r.id]) {
        incoming.pendingRegistrations.unshift(r);
        presentReg[r.id] = true;
      }
    });
  }

  // 2. Gabungkan pengajuan izin siswa online yang belum diproses
  if (Array.isArray(existing.leaveRequests)) {
    if (!Array.isArray(incoming.leaveRequests)) incoming.leaveRequests = [];
    var handledLeave = {};
    (incoming.handledLeaveIds || []).forEach(function(id) { handledLeave[id] = true; });
    var presentLeave = {};
    incoming.leaveRequests.forEach(function(r) { if (r && r.id) presentLeave[r.id] = true; });
    existing.leaveRequests.forEach(function(r) {
      if (r && r.id && !presentLeave[r.id] && !handledLeave[r.id]) {
        incoming.leaveRequests.unshift(r);
        presentLeave[r.id] = true;
      }
    });
  }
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
    p.tanggal || '',
    p.waktu || '',
    p.bulanLabel || p.bulan || '',
    p.namaSiswa || '',
    p.ku || '',
    Number(p.nominal || 0),
    p.status || '',
    p.dicatatOleh || ''
  ]);
}

function handleKasAddSheet_(p) {
  var sh = getOrCreateSheetWithHeader_('Kas', ['ID', 'Tanggal', 'Waktu', 'Jenis', 'Kategori', 'Keterangan', 'Nominal', 'Dicatat Oleh']);
  sh.appendRow([
    p.id || '',
    p.tanggal || '',
    p.waktu || '',
    p.jenis || '',
    p.kategori || '',
    p.keterangan || '',
    Number(p.nominal || 0),
    p.dicatatOleh || ''
  ]);
}

function handleKasEditSheet_(p) {
  var sh = getOrCreateSheetWithHeader_('Kas', ['ID', 'Tanggal', 'Waktu', 'Jenis', 'Kategori', 'Keterangan', 'Nominal', 'Dicatat Oleh']);
  var lastRow = sh.getLastRow();
  if (lastRow < 2 || !p.id) return;
  var ids = sh.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(p.id)) {
      sh.getRange(i + 2, 1, 1, 8).setValues([[
        p.id,
        p.tanggal || '',
        p.waktu || '',
        p.jenis || '',
        p.kategori || '',
        p.keterangan || '',
        Number(p.nominal || 0),
        p.dicatatOleh || ''
      ]]);
      return;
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
  var now = new Date();
  var ts = Utilities.formatDate(now, Session.getScriptTimeZone() || 'Asia/Makassar', 'dd/MM HH:mm');
  stateObj.activityLog.unshift({ time: ts, user: user, action: actionText });
  if (stateObj.activityLog.length > 50) {
    stateObj.activityLog = stateObj.activityLog.slice(0, 50);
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
