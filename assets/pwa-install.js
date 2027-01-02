/* ==========================================================================
   Badung United Football Academy — PWA Service Worker & Pasang di Layar Utama
   Mendukung Android (1-ketuk native install) & iPhone Safari (panduan 2 langkah)
   ========================================================================== */
(function () {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    });
  }

  var deferredPrompt = null;
  var DISMISS_KEY = 'bufa_pwa_banner_dismissed_until';

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
      || window.navigator.standalone === true
      || document.referrer.indexOf('android-app://') === 0;
  }

  function isIosDevice() {
    var ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isMobileDevice() {
    var ua = navigator.userAgent || '';
    return isIosDevice() || /Android|webOS|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
  }

  function isDismissedRecently() {
    try {
      var until = Number(localStorage.getItem(DISMISS_KEY) || 0);
      return until > Date.now();
    } catch (e) {
      return false;
    }
  }

  function dismissBannerForDays(days) {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now() + (days || 7) * 86400000));
    } catch (e) {}
  }

  function ensureGuideModal() {
    var existing = document.getElementById('bufaPwaGuideModal');
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.id = 'bufaPwaGuideModal';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(2,24,16,0.72);display:none;align-items:center;justify-content:center;padding:16px;font-family:Inter,Plus Jakarta Sans,system-ui,sans-serif;';
    wrap.innerHTML = [
      '<div style="background:#fff;border-radius:22px;max-width:390px;width:100%;padding:22px;box-shadow:0 24px 60px rgba(0,0,0,0.35);color:#0f172a;">',
      '  <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">',
      '    <img src="assets/icons/icon-192.png" alt="Badung United" style="width:52px;height:52px;border-radius:14px;flex-shrink:0;" />',
      '    <div>',
      '      <div style="font-weight:800;font-size:17px;color:#064e3b;">Pasang Aplikasi Badung United</div>',
      '      <div style="font-size:13px;color:#475569;">Buka lebih cepat 1 ketuk tanpa cari link lagi</div>',
      '    </div>',
      '  </div>',
      '  <div id="bufaPwaGuideSteps" style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:14px;padding:14px;font-size:14px;line-height:1.55;color:#14532d;margin-bottom:16px;"></div>',
      '  <button type="button" id="bufaPwaGuideClose" style="width:100%;min-height:48px;border:none;border-radius:14px;background:#065f46;color:#fff;font-weight:800;font-size:15px;cursor:pointer;">Mengerti, Tutup</button>',
      '</div>'
    ].join('');
    document.body.appendChild(wrap);
    wrap.addEventListener('click', function (ev) {
      if (ev.target === wrap) wrap.style.display = 'none';
    });
    wrap.querySelector('#bufaPwaGuideClose').addEventListener('click', function () {
      wrap.style.display = 'none';
    });
    return wrap;
  }

  function showManualInstallGuide() {
    var modal = ensureGuideModal();
    var stepsEl = modal.querySelector('#bufaPwaGuideSteps');
    if (isIosDevice()) {
      stepsEl.innerHTML = [
        '<strong>Untuk iPhone / iPad (Safari):</strong>',
        '<ol style="margin:8px 0 0 18px;padding:0;">',
        '  <li style="margin-bottom:6px;">Ketuk tombol <strong>Bagikan</strong> (kotak dengan panah ke atas <strong>⬆️</strong>) di bagian bawah layar.</li>',
        '  <li style="margin-bottom:6px;">Geser ke bawah lalu pilih <strong>"Tambahkan ke Layar Utama"</strong> (<em>Add to Home Screen</em>).</li>',
        '  <li>Ketuk <strong>Tambah</strong> di pojok kanan atas. Ikon Badung United langsung muncul di HP!</li>',
        '</ol>'
      ].join('');
    } else if (isMobileDevice()) {
      stepsEl.innerHTML = [
        '<strong>Untuk Android (Chrome / Browser HP):</strong>',
        '<ol style="margin:8px 0 0 18px;padding:0;">',
        '  <li style="margin-bottom:6px;">Ketuk ikon <strong>titik tiga (⋮)</strong> di pojok kanan atas browser.</li>',
        '  <li style="margin-bottom:6px;">Pilih <strong>"Tambahkan ke layar utama"</strong> atau <strong>"Pasang aplikasi"</strong>.</li>',
        '  <li>Ketuk <strong>Pasang / Tambah</strong>. Ikon Badung United langsung muncul di HP!</li>',
        '</ol>'
      ].join('');
    } else {
      stepsEl.innerHTML = [
        '<strong>Untuk Laptop / Komputer (Chrome / Edge):</strong>',
        '<ol style="margin:8px 0 0 18px;padding:0;">',
        '  <li style="margin-bottom:6px;">Klik ikon <strong>Install / Layar dengan panah</strong> di ujung kanan kolom alamat browser.</li>',
        '  <li>Atau buka menu <strong>⋮</strong> &rarr; <strong>Simpan dan bagikan</strong> &rarr; <strong>Pasang sebagai aplikasi</strong>.</li>',
        '</ol>'
      ].join('');
    }
    modal.style.display = 'flex';
  }

  async function triggerInstall() {
    if (isStandalone()) return;
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        var choice = await deferredPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          hideAllInstallUI();
        }
      } catch (e) {
        showManualInstallGuide();
      }
      deferredPrompt = null;
    } else {
      showManualInstallGuide();
    }
  }

  function hideAllInstallUI() {
    document.querySelectorAll('[data-pwa-install-banner]').forEach(function (el) {
      el.style.display = 'none';
    });
    document.querySelectorAll('[data-pwa-install-btn]').forEach(function (el) {
      el.style.display = 'none';
    });
  }

  function revealInstallUI() {
    if (isStandalone()) {
      hideAllInstallUI();
      return;
    }
    document.querySelectorAll('[data-pwa-install-btn]').forEach(function (el) {
      el.classList.remove('hidden', 'is-hidden');
      el.style.display = '';
    });
    if (!isDismissedRecently()) {
      document.querySelectorAll('[data-pwa-install-banner]').forEach(function (el) {
        el.classList.remove('hidden', 'is-hidden');
        el.style.display = '';
      });
    }
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    revealInstallUI();
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    hideAllInstallUI();
  });

  document.addEventListener('DOMContentLoaded', function () {
    if (isStandalone()) {
      hideAllInstallUI();
      return;
    }
    // Di mobile tampilkan selalu; di desktop tampilkan hanya bila browser mendukung native install (beforeinstallprompt)
    if (isMobileDevice() || deferredPrompt) {
      revealInstallUI();
    } else {
      hideAllInstallUI();
    }

    document.querySelectorAll('[data-pwa-install-btn]').forEach(function (btn) {
      btn.addEventListener('click', triggerInstall);
    });
    document.querySelectorAll('[data-pwa-dismiss-btn], [data-pwa-dismiss]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        dismissBannerForDays(7);
        document.querySelectorAll('[data-pwa-install-banner]').forEach(function (el) {
          el.style.display = 'none';
        });
      });
    });
  });

  window.BUFA_PWA = { triggerInstall: triggerInstall, isStandalone: isStandalone };
})();
