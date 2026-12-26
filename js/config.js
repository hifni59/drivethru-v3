// js/config.js — Konfigurasi DriveThru v3 (Zero-Knowledge Google Drive Storage)
window.DRV_CONFIG = {
    // OAuth Client ID (publik untuk browser SPA — dari proyek Google Cloud Anda)
    CLIENT_ID: '904306612207-42a8mc2j9qehag6vsq2rdaa2bhga60o4.apps.googleusercontent.com',

    // Lebih aman: 'drive.file' (hanya akses file/folder buatan aplikasi ini).
    // Jika ingin membuka .zip yang di-upload manual langsung lewat web Google Drive,
    // ubah ke: 'https://www.googleapis.com/auth/drive'
    OAUTH_SCOPE: 'https://www.googleapis.com/auth/drive.file',

    // Nama folder khusus di Google Drive Anda
    DRIVE_FOLDER_NAME: 'drivethru_v3',

    // Standar keamanan kriptografi (OWASP 2023+ PBKDF2-HMAC-SHA256)
    PBKDF2_ITERATIONS: 310000,

    // Ambang batas switch ke Google Drive Resumable Upload (5 MB)
    RESUMABLE_THRESHOLD_BYTES: 5 * 1024 * 1024,

    // Auto-lock sesi dekripsi jika tidak ada aktivitas (menit)
    AUTO_LOCK_MINUTES: 15,

    // Kompresi gambar opsional ke WebP sebelum dienkripsi (0 = nonaktif default)
    WEBP_QUALITY: 0.82,
    MAX_IMAGE_DIM: 2560,

    // Mode penyamaran (Stealth) — jika true, klik footer 5x untuk memunculkan tombol login
    STEALTH_ENABLED: false,
};
